import { mkdirSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { TokenMeter, planSizes } from "./budget.js";
import { ContentCache } from "./cache.js";
import { Checkpoint, type Stage } from "./checkpoint.js";
import type { ModelClient } from "./claude-client.js";
import type { BudgetsConfig, FilmConfig, ModelsConfig } from "./config.js";
import { LlmRunner } from "./llm.js";
import { runQueue, type Handler, type QueueOptions } from "./queue.js";
import { TierAvailability } from "./router.js";
import { bibleHandler, registerBible } from "./stages/bible.js";
import type { StageContext } from "./stages/common.js";
import { registerScenes, scenesHandler } from "./stages/scenes.js";
import { registerShots, shotsHandler } from "./stages/shots.js";
import { registerTreatment, treatmentHandler } from "./stages/treatment.js";

export interface PlanOptions {
  /** Project folder for this film. */
  root: string;
  film: FilmConfig;
  models: ModelsConfig;
  budgets: BudgetsConfig;
  client: ModelClient;
  log?: (message: string) => void;
  /** Passed through to the queue (tests use these to avoid real waiting). */
  queue?: Pick<QueueOptions, "sleep" | "random" | "maxAttempts" | "maxWaitMs" | "maxRateLimitRetries" | "backoff">;
}

export type PlanResult =
  | { status: "complete"; shots: number; root: string }
  | { status: "paused" | "aborted"; reason: string; next: string }
  | { status: "failed"; failed: string[]; next: string };

export function slugify(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "film";
}

function countShotFiles(root: string): number {
  const dir = join(root, "shots");
  return existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{3}-\d{3}\.json$/.test(f)).length : 0;
}

/**
 * Idea -> treatment -> bible -> scenes -> shot list, one stage at a time.
 * Safe to run again at any point: finished tasks are skipped, failed tasks are
 * retried, and identical model requests are answered from the cache.
 */
export async function runPlan(opts: PlanOptions): Promise<PlanResult> {
  mkdirSync(opts.root, { recursive: true });
  const store = new Checkpoint(opts.root, slugify(opts.film.title));
  store.retryFailed();

  const llm = new LlmRunner({
    client: opts.client,
    models: opts.models,
    preset: opts.film.budget,
    cache: new ContentCache(join(opts.root, ".cache")),
    meter: new TokenMeter(opts.budgets.stage_token_caps),
    availability: new TierAvailability(),
  });
  const ctx: StageContext = {
    root: opts.root,
    film: opts.film,
    budgets: opts.budgets,
    sizes: planSizes(opts.film.target_minutes, opts.budgets.assumptions),
    llm,
  };

  const stages: { stage: Stage; register: () => void; handler: Handler }[] = [
    { stage: "treatment", register: () => registerTreatment(store, ctx), handler: treatmentHandler(ctx) },
    { stage: "bible", register: () => registerBible(store, ctx), handler: bibleHandler(ctx) },
    { stage: "scenes", register: () => registerScenes(store, ctx), handler: scenesHandler(ctx) },
    { stage: "shots", register: () => registerShots(store, ctx), handler: shotsHandler(ctx) },
  ];

  for (const { stage, register, handler } of stages) {
    register();
    const result = await runQueue(store, {
      ...opts.queue,
      handlers: { [stage]: handler },
      stages: [stage],
      ...(opts.log ? { log: opts.log } : {}),
    });
    if (result.status === "paused") return { status: "paused", reason: result.reason, next: "Run: film resume" };
    if (result.status === "aborted") {
      return {
        status: "aborted",
        reason: result.reason,
        next: "Raise the cap in config/budgets.yaml, then run: film resume",
      };
    }
    if (result.failed.length > 0) {
      return { status: "failed", failed: result.failed, next: "Fix the cause, then run: film resume (failed tasks are retried)" };
    }
  }
  return { status: "complete", shots: countShotFiles(opts.root), root: opts.root };
}
