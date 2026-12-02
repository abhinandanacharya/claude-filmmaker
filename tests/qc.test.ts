import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Checkpoint } from "../pipeline/checkpoint.js";
import { qcCommand } from "../pipeline/qc-command.js";
import { runRender } from "../pipeline/render.js";
import { checkShotContinuity, loadQcReport, writeQcReport } from "../pipeline/stages/qc-vision.js";
import { failedShots } from "../pipeline/stages/qc-types.js";
import { runQcStage } from "../pipeline/stages/qc-stage.js";
import { invalidateShotsForRegen } from "../pipeline/stages/regen.js";
import { createLocalSilence } from "../providers/audio/local-silence.js";
import type { ModelClient, ModelResponse } from "../pipeline/claude-client.js";
import type { Shot } from "../pipeline/stages/render-common.js";
import { FakeImage, FakeMedia, FakeVideo, plannedProject } from "./render-fixtures.js";
import { tmpRoot } from "./helpers.js";
import { testModels } from "./fake-client.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function scriptedClient(reply: string): ModelClient {
  return {
    async complete(): Promise<ModelResponse> {
      return { text: reply, inputTokens: 10, outputTokens: 5 };
    },
  };
}

const PASS_REPLY = JSON.stringify({ passed: true });
const FAIL_REPLY = JSON.stringify({
  passed: false,
  issues: [{ kind: "wrong_character_appearance", description: "Hair colour is wrong." }],
});

const fakeShot: Shot = {
  id: "001-001",
  scene: 1,
  duration_sec: 6,
  location: "beacon-room",
  characters: ["mara"],
  summary: "Mara waits.",
  keyframe_prompt: "Wide shot of Mara in the beacon room.",
  animate_prompt: "Slow dolly in.",
};

const fakeBible = {
  characters: [{ id: "mara", name: "Mara Voss", short: "Lighthouse keeper.", appearance: "Short grey hair." }],
  locations: [{ id: "beacon-room", name: "Beacon Room", description: "Circular glass room." }],
  props: [],
  palette: { primary: ["#0b3c49"], secondary: ["#d98e04"] },
  look: { lens: "40mm", film_stock: "35mm", lighting: "low-key", style_guide: "Cold teal." },
};

// ─── QC vision unit tests ─────────────────────────────────────────────────────

describe("checkShotContinuity", () => {
  it("returns passed=true when the model replies with passed:true", async () => {
    const dir = tmpRoot();
    const kf = join(dir, "kf.png");
    writeFileSync(kf, Buffer.alloc(4, 0x89)); // fake PNG bytes
    const result = await checkShotContinuity(fakeShot, kf, fakeBible as never, {
      client: scriptedClient(PASS_REPLY),
      model: "test-model",
    });
    expect(result.passed).toBe(true);
    expect(result.id).toBe("001-001");
  });

  it("returns passed=false with issues when the model returns failures", async () => {
    const dir = tmpRoot();
    const kf = join(dir, "kf.png");
    writeFileSync(kf, Buffer.alloc(4, 0x89));
    const result = await checkShotContinuity(fakeShot, kf, fakeBible as never, {
      client: scriptedClient(FAIL_REPLY),
      model: "test-model",
    });
    expect(result.passed).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues?.[0]?.kind).toBe("wrong_character_appearance");
  });

  it("gracefully handles a missing keyframe file without throwing", async () => {
    const result = await checkShotContinuity(fakeShot, "/no/such/file.png", fakeBible as never, {
      client: scriptedClient(PASS_REPLY),
      model: "test-model",
    });
    expect(result.passed).toBe(false);
    expect(result.issues?.[0]?.kind).toBe("other");
    expect(result.issues?.[0]?.description).toContain("Could not read");
  });

  it("handles a model that returns non-JSON without throwing", async () => {
    const dir = tmpRoot();
    const kf = join(dir, "kf.png");
    writeFileSync(kf, Buffer.alloc(4, 0x89));
    const result = await checkShotContinuity(fakeShot, kf, fakeBible as never, {
      client: scriptedClient("Sorry, I cannot evaluate images."),
      model: "test-model",
    });
    expect(result.passed).toBe(false);
    expect(result.issues?.[0]?.kind).toBe("other");
  });

  it("handles a model call that throws without propagating", async () => {
    const dir = tmpRoot();
    const kf = join(dir, "kf.png");
    writeFileSync(kf, Buffer.alloc(4, 0x89));
    const errorClient: ModelClient = {
      async complete() {
        throw new Error("network failure");
      },
    };
    const result = await checkShotContinuity(fakeShot, kf, fakeBible as never, {
      client: errorClient,
      model: "test-model",
    });
    expect(result.passed).toBe(false);
    expect(result.issues?.[0]?.description).toContain("network failure");
  });
});

// ─── QC report serialisation ──────────────────────────────────────────────────

describe("writeQcReport / loadQcReport", () => {
  it("round-trips a report to disk and validates the schema", () => {
    const root = tmpRoot();
    const report = {
      film_id: "test-film",
      checked_at: new Date().toISOString(),
      passed: false,
      shots: [
        { id: "001-001", passed: true },
        { id: "001-002", passed: false, issues: [{ kind: "wrong_palette" as const, description: "Too warm." }] },
      ],
    };
    writeQcReport(root, report);
    const loaded = loadQcReport(root);
    expect(loaded).not.toBeNull();
    expect(loaded?.passed).toBe(false);
    expect(loaded?.shots).toHaveLength(2);
  });

  it("returns null when no report exists", () => {
    expect(loadQcReport(tmpRoot())).toBeNull();
  });

  it("failedShots returns only the ids that failed", () => {
    const report = {
      film_id: "f",
      checked_at: new Date().toISOString(),
      passed: false,
      shots: [
        { id: "001-001", passed: true },
        { id: "001-002", passed: false, issues: [] },
        { id: "001-003", passed: false, issues: [] },
      ],
    };
    expect(failedShots(report)).toEqual(["001-002", "001-003"]);
  });
});

// ─── QC stage ─────────────────────────────────────────────────────────────────

describe("runQcStage", () => {
  it("skips shots whose keyframe file is missing and reports them as passed", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();
    const size = { width: 1280, height: 536 };
    const bible = fakeBible as never;
    const shots = Array.from({ length: 3 }, (_, i) => ({
      ...fakeShot,
      id: `001-00${i + 1}`,
      scene: 1,
    }));
    // No keyframes written to disk → all skipped → all "passed" by assumption
    const { report, toRegenerate } = await runQcStage({
      ctx: { root, film, bible, shots, image, video, media, size, fps: 24 },
      filmId: "test",
      client: scriptedClient(FAIL_REPLY), // would fail if called
      models: testModels(),
      preset: "balanced",
    });
    expect(report.passed).toBe(true);
    expect(toRegenerate).toHaveLength(0);
  });

  it("flags failing shots and returns their ids in toRegenerate", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);

    // Write fake keyframes for 3 shots
    mkdirSync(join(root, "keyframes"), { recursive: true });
    for (let i = 1; i <= 3; i++) {
      writeFileSync(join(root, `keyframes/001-00${i}.png`), Buffer.alloc(4, 0x89));
    }

    const shots = Array.from({ length: 3 }, (_, i) => ({
      ...fakeShot,
      id: `001-00${i + 1}`,
      scene: 1,
    }));

    // Shots 1 and 3 pass, shot 2 fails
    let call = 0;
    const alternatingClient: ModelClient = {
      async complete() {
        call++;
        return { text: call === 2 ? FAIL_REPLY : PASS_REPLY, inputTokens: 10, outputTokens: 5 };
      },
    };

    const { report, toRegenerate } = await runQcStage({
      ctx: {
        root,
        film,
        bible: fakeBible as never,
        shots,
        image: new FakeImage(),
        video: new FakeVideo(),
        media: new FakeMedia(),
        size: { width: 1280, height: 536 },
        fps: 24,
      },
      filmId: "test",
      client: alternatingClient,
      models: testModels(),
      preset: "balanced",
    });

    expect(report.passed).toBe(false);
    expect(toRegenerate).toEqual(["001-002"]);
    expect(report.shots.find((s) => s.id === "001-002")?.passed).toBe(false);
  });

  it("respects the sample rate and checks only a fraction of shots", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);

    // Write 10 fake keyframes
    mkdirSync(join(root, "keyframes"), { recursive: true });
    for (let i = 1; i <= 10; i++) {
      writeFileSync(join(root, `keyframes/001-${String(i).padStart(3, "0")}.png`), Buffer.alloc(4, 0x89));
    }

    const shots = Array.from({ length: 10 }, (_, i) => ({
      ...fakeShot,
      id: `001-${String(i + 1).padStart(3, "0")}`,
      scene: 1,
    }));

    let callCount = 0;
    const countingClient: ModelClient = {
      async complete() {
        callCount++;
        return { text: PASS_REPLY, inputTokens: 10, outputTokens: 5 };
      },
    };

    await runQcStage({
      ctx: {
        root,
        film,
        bible: fakeBible as never,
        shots,
        image: new FakeImage(),
        video: new FakeVideo(),
        media: new FakeMedia(),
        size: { width: 1280, height: 536 },
        fps: 24,
      },
      filmId: "test",
      client: countingClient,
      models: testModels(),
      preset: "balanced",
      sampleRate: 0.5, // should check ~5 of 10 shots
    });

    // With sampleRate=0.5 and 10 shots we expect 5 checks (every other shot)
    expect(callCount).toBe(5);
  });
});

// ─── Auto-regeneration ────────────────────────────────────────────────────────

describe("invalidateShotsForRegen", () => {
  it("resets keyframe, animate, finishing and assemble tasks for failed shots", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);
    const size = { width: 1280, height: 536 };

    // Set up a minimal checkpoint with the tasks we expect to exist post-render.
    const store = new Checkpoint(root, "last-signal");
    const shot1 = { ...fakeShot, id: "001-001" };
    const shot2 = { ...fakeShot, id: "001-002" };

    // Register tasks as done with valid 64-char hex hashes
    const h = (ch: string) => ch.repeat(64);
    const outFile = (rel: string) => {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), "ok");
      return rel;
    };
    store.addTask("keyframes-001-001", "keyframes", h("a"));
    store.markDone("keyframes-001-001", outFile("keyframes/001-001.png"));
    store.addTask("animate-001-001", "animate", h("b"));
    store.markDone("animate-001-001", outFile("clips/001-001.mp4"));
    store.addTask("finishing-001-001", "finishing", h("c"));
    store.markDone("finishing-001-001", outFile("final-clips/001-001.mp4"));
    store.addTask("keyframes-001-002", "keyframes", h("d"));
    store.markDone("keyframes-001-002", outFile("keyframes/001-002.png"));
    store.addTask("animate-001-002", "animate", h("e"));
    store.markDone("animate-001-002", outFile("clips/001-002.mp4"));
    store.addTask("finishing-001-002", "finishing", h("f"));
    store.markDone("finishing-001-002", outFile("final-clips/001-002.mp4"));
    store.addTask("assemble-final", "qc_assemble", h("0"));
    store.markDone("assemble-final", outFile("final.mp4"));

    const ctx = {
      root,
      film,
      bible: fakeBible as never,
      shots: [shot1, shot2],
      image: new FakeImage(),
      video: new FakeVideo(),
      media: new FakeMedia(),
      size,
      fps: 24,
    };

    // Only invalidate shot 001-001
    const count = invalidateShotsForRegen(store, ctx as never, ["001-001"]);
    expect(count).toBeGreaterThanOrEqual(4); // keyframe + animate + finishing + assemble

    // 001-001 tasks should be pending (hash changed)
    expect(store.get("keyframes-001-001").status).toBe("pending");
    expect(store.get("animate-001-001").status).toBe("pending");
    expect(store.get("finishing-001-001").status).toBe("pending");
    expect(store.get("assemble-final").status).toBe("pending");

    // 001-002 tasks should remain done
    expect(store.get("keyframes-001-002").status).toBe("done");
    expect(store.get("animate-001-002").status).toBe("done");
    expect(store.get("finishing-001-002").status).toBe("done");
  });

  it("returns 0 when given an empty list", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);
    const store = new Checkpoint(root, "last-signal");
    const ctx = {
      root,
      film,
      bible: fakeBible as never,
      shots: [],
      image: new FakeImage(),
      video: new FakeVideo(),
      media: new FakeMedia(),
      size: { width: 1280, height: 536 },
      fps: 24,
    };
    expect(invalidateShotsForRegen(store, ctx as never, [])).toBe(0);
  });
});

// ─── Audio adapter & CLI integration ─────────────────────────────────────────

describe("createLocalSilence", () => {
  it("exposes free local audio metadata and zero cost", () => {
    const audio = createLocalSilence();
    expect(audio.name).toBe("local-silence");
    expect(audio.paid).toBe(false);
    expect(audio.estimateCost({ videoPath: "/tmp/in.mp4", durationSec: 5, outPath: "/tmp/out.m4a", mood: "ambient" })).toEqual({
      amount: 0,
      currency: "USD",
    });
    expect(audio.limits()).toEqual({ concurrency: 2 });
  });
});

describe("qcCommand (end-to-end)", () => {
  it("supports --dry-run without making model calls", async () => {
    const root = tmpRoot();
    await plannedProject(root, 1);
    const lines: string[] = [];
    const code = await qcCommand(["examples/film.yaml", "--dir", root, "--dry-run", "--sample-rate", "0.5"], (l) =>
      lines.push(l),
    );
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("QC dry run: would check");
  });

  it("detects and fixes a deliberately seeded continuity error via --fix", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();

    const initialRender = await runRender({
      root,
      film,
      image,
      video,
      media,
      approved: true,
      queue: { sleep: async () => {} },
    });
    expect(initialRender.status).toBe("complete");
    const countAfterRender = image.requests.length;

    // Seed a continuity error in shot 001-002's keyframe
    const corruptedB64 = Buffer.from("CORRUPTED_CONTINUITY").toString("base64");
    writeFileSync(join(root, "keyframes/001-002.png"), "CORRUPTED_CONTINUITY");

    // Vision client fails any shot whose base64 image matches the corrupted bytes
    const visionClient: ModelClient = {
      async complete(req): Promise<ModelResponse> {
        const isCorrupted = req.user.includes(corruptedB64);
        return { text: isCorrupted ? FAIL_REPLY : PASS_REPLY, inputTokens: 10, outputTokens: 5 };
      },
    };

    const lines: string[] = [];
    const fixCode = await qcCommand(
      ["examples/film.yaml", "--dir", root, "--fix"],
      (l) => lines.push(l),
      {
        client: visionClient,
        models: testModels(),
        image,
        video,
        media,
        sleep: async () => {},
      },
    );

    expect(fixCode).toBe(0);
    expect(lines.join("\n")).toContain("Auto-fixing 1 shot(s): 001-002");
    // Only the failing shot (001-002) should have been regenerated
    expect(image.requests.length).toBe(countAfterRender + 1);
    expect(image.requests.at(-1)?.outPath).toContain("001-002.png");
    expect(readFileSync(join(root, "keyframes/001-002.png"), "utf8")).toBe("png");

    // Re-running QC without --fix should now pass cleanly
    const recheckCode = await qcCommand(
      ["examples/film.yaml", "--dir", root],
      () => {},
      {
        client: visionClient,
        models: testModels(),
        image,
        video,
        media,
        sleep: async () => {},
      },
    );
    expect(recheckCode).toBe(0);
    expect(loadQcReport(root)?.passed).toBe(true);
  });
});
