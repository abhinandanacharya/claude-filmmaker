import { describe, expect, it } from "vitest";
import { Checkpoint } from "../pipeline/checkpoint.js";
import { AbortQueueError, RateLimitError } from "../pipeline/errors.js";
import { hashInput } from "../pipeline/hash.js";
import { RESUME_HINT, backoffMs, runQueue, type Handler } from "../pipeline/queue.js";
import { tmpRoot, writeOutput } from "./helpers.js";

const ids = ["shot-001-001", "shot-001-002", "shot-001-003", "shot-001-004", "shot-001-005"];
const noSleep = async () => {};

function seed(root: string): Checkpoint {
  const cp = new Checkpoint(root, "film");
  ids.forEach((id, i) => cp.addTask(id, "animate", hashInput({ i })));
  return cp;
}

const clipFor = (id: string) => `clips/${id.replace("shot-", "")}.mp4`;

describe("backoffMs", () => {
  it("grows exponentially with equal jitter", () => {
    expect(backoffMs(1, { baseMs: 1000 }, () => 0)).toBe(500);
    expect(backoffMs(1, { baseMs: 1000 }, () => 1)).toBe(1000);
    expect(backoffMs(3, { baseMs: 1000 }, () => 1)).toBe(4000);
  });
  it("is capped at maxMs", () => {
    expect(backoffMs(20, { baseMs: 1000, maxMs: 8000 }, () => 1)).toBe(8000);
  });
});

describe("runQueue", () => {
  it("runs every pending task once and reports completion", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const calls: string[] = [];
    const handler: Handler = async (ctx) => {
      calls.push(ctx.id);
      return writeOutput(root, clipFor(ctx.id));
    };
    const result = await runQueue(store, { handlers: { animate: handler }, sleep: noSleep });
    expect(result).toEqual({ status: "complete", done: 5, failed: [] });
    expect(calls).toEqual(ids);
  });

  it("a simulated 429 mid-run resumes exactly where it stopped (integration)", async () => {
    const root = tmpRoot();

    // Run 1: the third shot hits a rate limit with no retry-after, so we exit cleanly.
    let store = seed(root);
    const calls1: string[] = [];
    const logs: string[] = [];
    const handler1: Handler = async (ctx) => {
      calls1.push(ctx.id);
      if (ctx.id === "shot-001-003") throw new RateLimitError("429 too many requests");
      return writeOutput(root, clipFor(ctx.id));
    };
    const r1 = await runQueue(store, {
      handlers: { animate: handler1 },
      sleep: noSleep,
      maxRateLimitRetries: 0,
      log: (m) => logs.push(m),
    });
    expect(r1).toMatchObject({ status: "paused", resume: RESUME_HINT, pending: 3 });
    expect(logs.join("\n")).toContain("Run: film resume");
    expect(calls1).toEqual(["shot-001-001", "shot-001-002", "shot-001-003"]);

    // Run 2: a brand-new process reloads state.json and continues.
    store = seed(root);
    expect(store.get("shot-001-001").status).toBe("done");
    expect(store.get("shot-001-002").status).toBe("done");
    expect(store.get("shot-001-003").status).toBe("pending");
    const calls2: string[] = [];
    const handler2: Handler = async (ctx) => {
      calls2.push(ctx.id);
      return writeOutput(root, clipFor(ctx.id));
    };
    const r2 = await runQueue(store, { handlers: { animate: handler2 }, sleep: noSleep });
    expect(r2).toEqual({ status: "complete", done: 5, failed: [] });
    expect(calls2).toEqual(["shot-001-003", "shot-001-004", "shot-001-005"]); // 001 and 002 never repeated
  });

  it("recovers from a hard crash (task left `running`) and does not repeat done tasks", async () => {
    const root = tmpRoot();
    let store = seed(root);
    writeOutput(root, clipFor(ids[0]!));
    store.markRunning(ids[0]!);
    store.markDone(ids[0]!, clipFor(ids[0]!));
    store.markRunning(ids[1]!); // process dies here
    store = seed(root);
    const calls: string[] = [];
    await runQueue(store, {
      handlers: {
        animate: async (ctx) => {
          calls.push(ctx.id);
          return writeOutput(root, clipFor(ctx.id));
        },
      },
      sleep: noSleep,
    });
    expect(calls).toEqual(ids.slice(1));
  });

  it("honors retry-after: waits that long, then retries the same task", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const waits: number[] = [];
    let limited = false;
    const result = await runQueue(store, {
      handlers: {
        animate: async (ctx) => {
          if (ctx.id === "shot-001-002" && !limited) {
            limited = true;
            throw new RateLimitError("429", { retryAfterMs: 12_000 });
          }
          return writeOutput(root, clipFor(ctx.id));
        },
      },
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(waits).toEqual([12_000]);
    expect(result.status).toBe("complete");
  });

  it("exits cleanly instead of waiting when the reset is longer than maxWaitMs", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const waits: number[] = [];
    const result = await runQueue(store, {
      handlers: {
        animate: async () => {
          throw new RateLimitError("usage limit", { retryAfterMs: 3 * 3600_000 });
        },
      },
      maxWaitMs: 60_000,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(result.status).toBe("paused");
    expect(waits).toEqual([]);
  });

  it("backs off with jitter when no retry-after is given, then pauses after repeated limits", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const waits: number[] = [];
    const result = await runQueue(store, {
      handlers: {
        animate: async () => {
          throw new RateLimitError("429");
        },
      },
      maxRateLimitRetries: 3,
      backoff: { baseMs: 1000 },
      random: () => 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(result.status).toBe("paused");
  });

  it("does not spend attempts on rate limits and keeps the task pending", async () => {
    const root = tmpRoot();
    const store = seed(root);
    await runQueue(store, {
      handlers: {
        animate: async () => {
          throw new RateLimitError("429");
        },
      },
      maxRateLimitRetries: 0,
      sleep: noSleep,
    });
    expect(store.get(ids[0]!)).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("recognises SDK-style 429 errors thrown by handlers", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const result = await runQueue(store, {
      handlers: {
        animate: async () => {
          throw Object.assign(new Error("rate_limit_error"), { status: 429, headers: { "retry-after": "999999" } });
        },
      },
      maxWaitMs: 1000,
      sleep: noSleep,
    });
    expect(result.status).toBe("paused");
  });

  it("retries ordinary errors up to maxAttempts, then marks failed and moves on", async () => {
    const root = tmpRoot();
    const store = seed(root);
    let badCalls = 0;
    const result = await runQueue(store, {
      handlers: {
        animate: async (ctx) => {
          if (ctx.id === "shot-001-002") {
            badCalls++;
            throw new Error("provider exploded");
          }
          return writeOutput(root, clipFor(ctx.id));
        },
      },
      maxAttempts: 3,
      sleep: noSleep,
    });
    expect(badCalls).toBe(3);
    expect(result).toEqual({ status: "complete", done: 4, failed: ["shot-001-002"] });
    expect(store.get("shot-001-002").error).toBe("provider exploded");
  });

  it("does not mark a task done when the handler returns a path that does not exist", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const result = await runQueue(store, {
      handlers: { animate: async () => "clips/ghost.mp4" },
      maxAttempts: 1,
      sleep: noSleep,
    });
    expect(result).toMatchObject({ status: "complete", done: 0 });
    expect(store.get(ids[0]!).status).toBe("failed");
  });

  it("fails tasks whose stage has no handler instead of looping", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const result = await runQueue(store, { handlers: {}, sleep: noSleep });
    expect(result).toMatchObject({ status: "complete", done: 0 });
    expect(store.summary().failed).toBe(5);
  });

  it("stops with status aborted on an AbortQueueError, leaving the task pending with its attempt refunded", async () => {
    const root = tmpRoot();
    const store = seed(root);
    const result = await runQueue(store, {
      handlers: {
        animate: async (ctx) => {
          if (ctx.id === "shot-001-002") throw new AbortQueueError("budget exceeded");
          return writeOutput(root, clipFor(ctx.id));
        },
      },
      sleep: noSleep,
    });
    expect(result).toMatchObject({ status: "aborted", reason: "budget exceeded", pending: 4 });
    expect(store.get("shot-001-001").status).toBe("done");
    expect(store.get("shot-001-002")).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("only runs tasks of the requested stages", async () => {
    const root = tmpRoot();
    const store = seed(root);
    store.addTask("scenes-001", "scenes", hashInput({ scene: 1 }));
    const calls: string[] = [];
    const result = await runQueue(store, {
      stages: ["scenes"],
      handlers: {
        scenes: async (ctx) => {
          calls.push(ctx.id);
          return writeOutput(root, "story/scenes/001.md");
        },
      },
      sleep: noSleep,
    });
    expect(result).toMatchObject({ status: "complete", done: 1 });
    expect(calls).toEqual(["scenes-001"]);
    expect(store.get("shot-001-001").status).toBe("pending"); // other stage untouched, not failed
  });
});
