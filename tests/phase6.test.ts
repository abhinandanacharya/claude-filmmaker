import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Checkpoint } from "../pipeline/checkpoint.js";
import { cleanupCommand, cleanupIntermediates } from "../pipeline/cleanup.js";
import { RateLimitError } from "../pipeline/errors.js";
import { exportCommand, exportNextPrompt, ingestCommand, ingestReply } from "../pipeline/manual-mode.js";
import { runPlan } from "../pipeline/plan.js";
import { runQueue } from "../pipeline/queue.js";
import { renderCommand } from "../pipeline/render-command.js";
import { runRender } from "../pipeline/render.js";
import { handleMcpRequest } from "../local-tools/mcp-server.js";
import { FakeClient, defaultReply, fakeBible, testBudgets, testFilm, testModels } from "./fake-client.js";
import { tmpRoot } from "./helpers.js";
import { FakeImage, FakeMedia, FakeVideo, plannedProject } from "./render-fixtures.js";

const touch = (path: string, text = "ok") => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

// ─── Queue concurrency ────────────────────────────────────────────────────────

describe("runQueue concurrency", () => {
  it("runs independent tasks concurrently up to the configured limit", async () => {
    const root = tmpRoot();
    const store = new Checkpoint(root, "conc-test");
    for (let i = 1; i <= 6; i++) {
      store.addTask(`t-${i}`, "keyframes", String(i).repeat(64));
    }

    let inFlight = 0;
    let peak = 0;
    const result = await runQueue(store, {
      concurrency: 3,
      handlers: {
        keyframes: async ({ id }) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight--;
          const rel = `keyframes/${id}.png`;
          touch(join(root, rel));
          return rel;
        },
      },
    });

    expect(result).toEqual({ status: "complete", done: 6, failed: [] });
    expect(peak).toBe(3);
  });
});

// ─── Chapter-based processing ─────────────────────────────────────────────────

describe("chapter-based rendering", () => {
  it("renders individual chapters and reuses them for final assembly", async () => {
    const root = tmpRoot();
    // 10 minutes -> multiple scenes -> multiple chapters (5 scenes per chapter)
    const film = await plannedProject(root, 10);
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();

    const ch1 = await runRender({
      root,
      film,
      image,
      video,
      media,
      chapter: 1,
      approved: true,
      queue: { sleep: async () => {} },
    });
    expect(ch1.status).toBe("complete");
    if (ch1.status === "complete") {
      expect(ch1.final).toContain("chapter-001.mp4");
      expect(existsSync(ch1.final)).toBe(true);
    }
    const afterCh1Images = image.requests.length;
    expect(afterCh1Images).toBeGreaterThan(0);

    const ch2 = await runRender({
      root,
      film,
      image,
      video,
      media,
      chapter: 2,
      approved: true,
      queue: { sleep: async () => {} },
    });
    expect(ch2.status).toBe("complete");
    const afterCh2Images = image.requests.length;
    expect(afterCh2Images).toBeGreaterThan(afterCh1Images);

    // Full render reuses already-done chapter 1 & 2 shots (0 duplicate image calls for them)
    const full = await runRender({
      root,
      film,
      image,
      video,
      media,
      approved: true,
      queue: { sleep: async () => {} },
    });
    expect(full.status).toBe("complete");
    if (full.status === "complete") {
      expect(full.final).toContain("final.mp4");
      expect(image.requests.length).toBe(full.clips);
    }
  });

  it("rejects invalid --chapter flags in renderCommand", async () => {
    const root = tmpRoot();
    await plannedProject(root, 1);
    const lines: string[] = [];
    const code = await renderCommand(["examples/film.yaml", "--dir", root, "--chapter", "0"], (l) => lines.push(l), "render");
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("--chapter must be a positive integer");
  });
});

// ─── Disk cleanup ─────────────────────────────────────────────────────────────

describe("cleanupIntermediates", () => {
  it("refuses to delete intermediates before final.mp4 exists unless forced", () => {
    const root = tmpRoot();
    touch(join(root, "keyframes/001-001.png"), "png");
    expect(() => cleanupIntermediates({ root })).toThrow(/does not exist/);
    expect(existsSync(join(root, "keyframes/001-001.png"))).toBe(true);
  });

  it("supports dryRun and deletes only intermediate render directories", () => {
    const root = tmpRoot();
    touch(join(root, "final.mp4"), "movie");
    touch(join(root, "keyframes/001-001.png"), "png");
    touch(join(root, "clips/001-001.mp4"), "mp4");
    touch(join(root, "final-clips/001-001.mp4"), "mp4");
    touch(join(root, "chapters/chapter-001.mp4"), "mp4");
    touch(join(root, "story/treatment.md"), "# Story");
    touch(join(root, "shots/001-001.json"), "{}");
    touch(join(root, "state.json"), "{}");

    const dry = cleanupIntermediates({ root, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.filesRemoved).toBe(4);
    expect(existsSync(join(root, "keyframes/001-001.png"))).toBe(true);

    const real = cleanupIntermediates({ root });
    expect(real.dryRun).toBe(false);
    expect(real.filesRemoved).toBe(4);
    expect(existsSync(join(root, "keyframes"))).toBe(false);
    expect(existsSync(join(root, "clips"))).toBe(false);
    expect(existsSync(join(root, "final-clips"))).toBe(false);
    expect(existsSync(join(root, "chapters"))).toBe(false);

    // Essential files are preserved
    expect(existsSync(join(root, "final.mp4"))).toBe(true);
    expect(existsSync(join(root, "story/treatment.md"))).toBe(true);
    expect(existsSync(join(root, "shots/001-001.json"))).toBe(true);
    expect(existsSync(join(root, "state.json"))).toBe(true);
  });

  it("cleanupCommand runs via CLI args", () => {
    const root = tmpRoot();
    touch(join(root, "final.mp4"), "movie");
    touch(join(root, "clips/001-001.mp4"), "mp4");
    const lines: string[] = [];
    const code = cleanupCommand(["examples/film.yaml", "--dir", root], (l) => lines.push(l));
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("Removed 1 file(s)");
  });
});

// ─── Manual mode (export / ingest) ───────────────────────────────────────────

describe("manual mode (export / ingest)", () => {
  it("completes a 1-minute film plan via exportNextPrompt and ingestReply without API calls", () => {
    const root = tmpRoot();
    const film = testFilm(1);
    const budgets = testBudgets();

    let steps = 0;
    while (steps < 20) {
      const exp = exportNextPrompt({ root, film, budgets });
      if (exp.status === "complete") break;
      steps++;
      expect(existsSync(exp.promptPath)).toBe(true);

      // Synthesize the reply directly from the exported prompts/next.md
      const promptContent = readFileSync(exp.promptPath, "utf8");
      const reply =
        exp.stage === "bible"
          ? JSON.stringify(fakeBible)
          : defaultReply({
              model: "test",
              system: "",
              user:
                exp.stage === "treatment"
                  ? `TASK: treatment\n${promptContent}`
                  : exp.stage === "scenes"
                    ? `TASK: scene\nSCENE_NUMBER: ${Number(exp.taskId.split("-")[1])}`
                    : `TASK: shots\n${promptContent}`,
              maxTokens: 100,
            });

      const ing = ingestReply({ root, film, budgets, replyText: reply });
      expect(ing.taskId).toBe(exp.taskId);
    }

    expect(steps).toBe(4); // treatment, bible, scene 1, shots batch 1
    expect(exportNextPrompt({ root, film, budgets })).toEqual({ status: "complete" });
    expect(existsSync(join(root, "story/treatment.md"))).toBe(true);
    expect(existsSync(join(root, "story/bible.json"))).toBe(true);
    expect(existsSync(join(root, "story/scenes/001.md"))).toBe(true);
    expect(existsSync(join(root, "shots/001-001.json"))).toBe(true);
  });

  it("supports exportCommand and ingestCommand CLI wrappers", () => {
    const root = tmpRoot();
    const expLines: string[] = [];
    expect(exportCommand(["examples/film.yaml", "--dir", root], (l) => expLines.push(l))).toBe(0);
    expect(expLines.join("\n")).toContain("Exported treatment-main");

    const exportedPrompt = readFileSync(join(root, "prompts/next.md"), "utf8");
    const replyFile = join(root, "reply.txt");
    writeFileSync(
      replyFile,
      defaultReply({ model: "test", system: "", user: `TASK: treatment\n${exportedPrompt}`, maxTokens: 100 }),
    );
    const ingLines: string[] = [];
    expect(ingestCommand([replyFile, "examples/film.yaml", "--dir", root], (l) => ingLines.push(l))).toBe(0);
    expect(ingLines.join("\n")).toContain("Ingested treatment-main");
  });
});

// ─── MCP server ───────────────────────────────────────────────────────────────

describe("MCP server", () => {
  it("handles initialize, tools/list, and tools/call", () => {
    const init = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect((init?.result as { serverInfo?: { name: string } })?.serverInfo?.name).toBe("ai-film-studio");

    const list = handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (list?.result as { tools: { name: string }[] })?.tools ?? [];
    expect(tools.map((t) => t.name)).toContain("film_status");
    expect(tools.map((t) => t.name)).toContain("film_export");

    const est = handleMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "film_estimate", arguments: { film: "examples/film.yaml" } },
    });
    const content = (est?.result as { content: { text: string }[] })?.content[0]?.text ?? "";
    expect(content).toContain("Last Signal");
  });
});

// ─── Phase 6 acceptance: 10-minute film with forced interruption + resume ─────

describe("Phase 6 acceptance: 10-minute film interruption and resume", () => {
  it("completes a 10-minute film after forced interruptions during plan and render", async () => {
    const root = tmpRoot();
    const film = testFilm(10);
    const models = testModels();
    const budgets = testBudgets();

    // 1. Plan with a forced rate-limit interruption mid-run
    const client = new FakeClient();
    client.failOn = (n) => (n === 5 ? new RateLimitError("simulated 429", { retryAfterMs: 60 * 60_000 }) : undefined);

    const interruptedPlan = await runPlan({
      root,
      film,
      models,
      budgets,
      client,
      queue: { sleep: async () => {}, maxWaitMs: 1000 },
    });
    expect(interruptedPlan.status).toBe("paused");

    // 2. Resume planning — completes without repeating finished tasks
    client.failOn = undefined;
    const resumedPlan = await runPlan({
      root,
      film,
      models,
      budgets,
      client,
      queue: { sleep: async () => {} },
    });
    expect(resumedPlan.status).toBe("complete");
    if (resumedPlan.status === "complete") {
      expect(resumedPlan.shots).toBeGreaterThanOrEqual(50);
    }

    // 3. Render with a forced interruption mid-animation
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();
    video.failOn = (n) => (n === 10 ? new RateLimitError("simulated video 429", { retryAfterMs: 60 * 60_000 }) : undefined);

    const interruptedRender = await runRender({
      root,
      film,
      image,
      video,
      media,
      approved: true,
      concurrency: 3,
      queue: { sleep: async () => {}, maxWaitMs: 1000 },
    });
    expect(interruptedRender.status).toBe("paused");

    // 4. Resume render — finishes all remaining clips and assembles final.mp4
    video.failOn = undefined;
    const resumedRender = await runRender({
      root,
      film,
      image,
      video,
      media,
      approved: true,
      concurrency: 3,
      queue: { sleep: async () => {} },
    });
    expect(resumedRender.status).toBe("complete");
    if (resumedRender.status === "complete") {
      expect(existsSync(resumedRender.final)).toBe(true);
      expect(resumedRender.clips).toBeGreaterThanOrEqual(50);
      // Keyframes were not re-generated on resume
      expect(image.requests.length).toBe(resumedRender.clips);
    }
  });
});
