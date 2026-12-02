import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { validate } from "../local-tools/validate.js";
import { RateLimitError } from "../pipeline/errors.js";
import { runPlan, slugify, type PlanOptions } from "../pipeline/plan.js";
import { FakeClient, defaultReply, testBudgets, testFilm, testModels } from "./fake-client.js";
import { tmpRoot } from "./helpers.js";

const noWait = { sleep: async () => {}, maxRateLimitRetries: 0 } as const;

function options(root: string, client: FakeClient, over: Partial<PlanOptions> = {}): PlanOptions {
  return { root, film: testFilm(2), models: testModels(), budgets: testBudgets(), client, queue: noWait, ...over };
}

const shotFiles = (root: string): string[] => readdirSync(join(root, "shots")).sort();

describe("runPlan (idea -> shot list)", () => {
  it("turns a short idea into a schema-valid shot list with no manual edits", async () => {
    const root = tmpRoot();
    const client = new FakeClient();
    const result = await runPlan(options(root, client));

    expect(result).toEqual({ status: "complete", shots: 20, root });
    expect(client.calls).toHaveLength(6); // treatment, bible, 2 scenes, 2 shot batches
    expect(client.callsFor("treatment")).toBe(1);
    expect(client.callsFor("shots")).toBe(2);

    const files = shotFiles(root);
    expect(files[0]).toBe("001-001.json");
    expect(files[9]).toBe("001-010.json");
    expect(files[10]).toBe("002-001.json");
    for (const f of files) {
      const shot = JSON.parse(readFileSync(join(root, "shots", f), "utf8"));
      expect(validate("shot", shot).errors).toEqual([]);
      expect(`${shot.id}.json`).toBe(f);
    }
    expect(existsSync(join(root, "story/bible.json"))).toBe(true);
    expect(existsSync(join(root, "story/scenes/002.md"))).toBe(true);
  });

  it("cleans generated text locally (no model call needed for typos)", async () => {
    const root = tmpRoot();
    await runPlan(options(root, new FakeClient()));
    const treatment = readFileSync(join(root, "story/treatment.md"), "utf8");
    expect(treatment).toContain("waits for the signal on the moon.");
    expect(treatment).not.toContain("the the");
  });

  it("makes no model call when run again with unchanged inputs", async () => {
    const root = tmpRoot();
    await runPlan(options(root, new FakeClient()));
    const second = new FakeClient();
    const result = await runPlan(options(root, second));
    expect(result.status).toBe("complete");
    expect(second.calls).toHaveLength(0);
  });

  it("still makes zero calls if the checkpoint is lost, thanks to the content cache", async () => {
    const root = tmpRoot();
    await runPlan(options(root, new FakeClient()));
    rmSync(join(root, "state.json"));
    rmSync(join(root, "shots"), { recursive: true });
    const second = new FakeClient();
    const result = await runPlan(options(root, second));
    expect(result).toMatchObject({ status: "complete", shots: 20 });
    expect(second.calls).toHaveLength(0);
  });

  it("a rate limit mid-run pauses cleanly and resume continues exactly where it stopped", async () => {
    const root = tmpRoot();
    const first = new FakeClient();
    first.failOn = (n) => (n === 4 ? new RateLimitError("429") : undefined); // second scene
    const paused = await runPlan(options(root, first));
    expect(paused).toMatchObject({ status: "paused", next: "Run: film resume" });
    expect(first.calls).toHaveLength(4);

    const second = new FakeClient();
    const done = await runPlan(options(root, second));
    expect(done).toMatchObject({ status: "complete", shots: 20 });
    expect(second.calls).toHaveLength(3); // scene 2 + two shot batches
    expect(second.callsFor("treatment")).toBe(0);
    expect(second.callsFor("bible")).toBe(0);
    expect(second.calls.some((c) => c.user.includes("SCENE_NUMBER: 1"))).toBe(false);
  });

  it("retries invalid replies, then reports a failed task; resume fixes it without redoing earlier work", async () => {
    const root = tmpRoot();
    const bad = new FakeClient();
    bad.replyOverride = (req) => (req.user.includes("TASK: bible") ? "I could not do that." : undefined);
    const failed = await runPlan(options(root, bad));
    expect(failed).toMatchObject({ status: "failed", failed: ["bible-main"] });
    expect(bad.callsFor("bible")).toBe(3);

    const good = new FakeClient();
    const done = await runPlan(options(root, good));
    expect(done.status).toBe("complete");
    expect(good.callsFor("bible")).toBe(1); // the invalid reply was never cached
    expect(good.callsFor("treatment")).toBe(0);
  });

  it("rejects shots that use characters from outside the scene", async () => {
    const root = tmpRoot();
    const client = new FakeClient();
    client.replyOverride = (req) => {
      if (!req.user.includes("TASK: shots")) return undefined;
      const reply = JSON.parse(defaultReply(req)) as { shots: { characters: string[] }[] };
      for (const shot of reply.shots) shot.characters = ["ghost"];
      return JSON.stringify(reply);
    };
    const result = await runPlan(options(root, client, { film: testFilm(1) }));
    expect(result).toMatchObject({ status: "failed", failed: ["shots-001-a"] });
    const state = JSON.parse(readFileSync(join(root, "state.json"), "utf8"));
    expect(state.tasks["shots-001-a"].error).toContain("not in this scene");
  });

  it("aborts a stage that exceeds its token cap, and resume then needs no new treatment call", async () => {
    const root = tmpRoot();
    const tight = testBudgets();
    tight.stage_token_caps = { treatment: 10 };
    const first = new FakeClient();
    const aborted = await runPlan(options(root, first, { budgets: tight }));
    expect(aborted.status).toBe("aborted");
    if (aborted.status === "aborted") {
      expect(aborted.reason).toContain("stage_token_caps.treatment");
      expect(aborted.next).toContain("film resume");
    }

    const second = new FakeClient();
    const done = await runPlan(options(root, second));
    expect(done.status).toBe("complete");
    expect(second.callsFor("treatment")).toBe(0); // paid reply was kept in the cache
  });

  it("splits a scene into several shot calls when it exceeds shots_per_call", async () => {
    const root = tmpRoot();
    const budgets = testBudgets();
    budgets.assumptions = { ...budgets.assumptions, shots_per_call: 4, shots_per_scene: 10 };
    const client = new FakeClient();
    const result = await runPlan(options(root, client, { film: testFilm(1), budgets }));
    expect(result).toMatchObject({ status: "complete", shots: 10 });
    expect(client.callsFor("shots")).toBe(3); // 4 + 4 + 2
    expect(shotFiles(root)).toHaveLength(10);
    const ids = shotFiles(root).map((f) => f.replace(".json", ""));
    expect(ids[0]).toBe("001-001");
    expect(ids[9]).toBe("001-010");
  });

  it("never sends the whole project to the model: shot prompts stay small", async () => {
    const root = tmpRoot();
    const client = new FakeClient();
    await runPlan(options(root, client, { film: testFilm(10) }));
    const shotCalls = client.calls.filter((c) => c.user.includes("TASK: shots"));
    expect(shotCalls.length).toBeGreaterThan(0);
    for (const c of shotCalls) expect(c.user.length + c.system.length).toBeLessThan(6000);
    expect(shotCalls.some((c) => c.user.includes("TREATMENT:"))).toBe(false);
  });
});

describe("slugify", () => {
  it("makes a safe folder/film id", () => {
    expect(slugify("Last Signal!")).toBe("last-signal");
    expect(slugify("  --  ")).toBe("film");
  });
});
