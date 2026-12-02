import { statSync } from "node:fs";
import { join } from "node:path";
import { frameSize, type Media } from "../local-tools/ffmpeg.js";
import type { ImageProvider, VideoProvider } from "../providers/index.js";
import { Checkpoint, type Stage } from "./checkpoint.js";
import type { FilmConfig } from "./config.js";
import { slugify } from "./plan.js";
import { runQueue, type Handler, type QueueOptions } from "./queue.js";
import { animateHandler, registerAnimate } from "./stages/animate.js";
import { ASSEMBLE_TASK, assembleHandler, chapterAssembleTask, registerAssemble } from "./stages/assemble.js";
import { loadBible } from "./stages/common.js";
import { finishingHandler, registerFinishing } from "./stages/finishing.js";
import { keyframesHandler, registerKeyframes } from "./stages/keyframes.js";
import {
  FINAL_PATH,
  chapterOfScene,
  chapterPath,
  loadShots,
  shotsInChapter,
  type RenderContext,
  type Shot,
} from "./stages/render-common.js";

export interface Cost {
  amount: number | null;
  currency: string;
}

export interface RenderEstimate {
  shots: number;
  images: Cost;
  video: Cost;
  seconds: number;
  /** Sum of image + video cost; amount is null if either price is unknown. */
  total: Cost;
}

function sumCosts(costs: Cost[], currency = "USD"): Cost {
  let total = 0;
  for (const c of costs) {
    if (c.amount === null) return { amount: null, currency };
    total += c.amount;
  }
  return { amount: total, currency };
}

/** Estimated provider spend for rendering these shots. Spends nothing. */
export function estimateRender(
  shots: Shot[],
  image: ImageProvider,
  video: VideoProvider,
  size: { width: number; height: number },
  fps: number,
): RenderEstimate {
  const images = sumCosts(
    shots.map((s) => image.estimateCost({ prompt: s.keyframe_prompt, width: size.width, height: size.height, outPath: "" })),
  );
  const videos = sumCosts(
    shots.map((s) =>
      video.estimateCost({
        imagePath: "",
        prompt: s.animate_prompt,
        durationSec: s.duration_sec,
        width: size.width,
        height: size.height,
        fps,
        outPath: "",
      }),
    ),
  );
  return {
    shots: shots.length,
    images,
    video: videos,
    seconds: shots.reduce((n, s) => n + s.duration_sec, 0),
    total: sumCosts([images, videos]),
  };
}

export interface RenderOptions {
  root: string;
  film: FilmConfig;
  image: ImageProvider;
  video: VideoProvider;
  media: Media;
  /** The person has reviewed the keyframes and accepts paid animation costs. */
  approved?: boolean;
  /** Run only these stages (default: keyframes, animate, finishing, qc_assemble). */
  stages?: Stage[];
  /** Render only shots in this 1-based chapter (groups of scenesPerChapter scenes). */
  chapter?: number;
  /** Scenes per chapter when --chapter is used (default 5). */
  scenesPerChapter?: number;
  /** Override max concurrent tasks for independent stages (keyframes, finishing). */
  concurrency?: number;
  log?: (message: string) => void;
  queue?: Pick<QueueOptions, "sleep" | "random" | "maxAttempts" | "maxWaitMs" | "maxRateLimitRetries" | "backoff">;
}

export type RenderResult =
  | { status: "complete"; final: string; durationSec: number; clips: number }
  | { status: "awaiting_approval"; keyframes: number; estimate: RenderEstimate; next: string }
  | { status: "paused" | "aborted"; reason: string; next: string }
  | { status: "failed"; failed: string[]; next: string };

const ALL_STAGES: Stage[] = ["keyframes", "animate", "finishing", "qc_assemble"];

/**
 * Shot list -> keyframes -> clips -> finished clips -> final.mp4, one stage at a
 * time, resumable at any point. Paid animation waits for explicit approval.
 */
export async function runRender(opts: RenderOptions): Promise<RenderResult> {
  const allShots = loadShots(opts.root);
  if (allShots.length === 0) throw new Error(`No shot list found in ${join(opts.root, "shots")}. Run film plan first.`);

  const shots =
    opts.chapter !== undefined ? shotsInChapter(allShots, opts.chapter, opts.scenesPerChapter) : allShots;
  if (opts.chapter !== undefined && shots.length === 0) {
    const maxChap = Math.max(...allShots.map((s) => chapterOfScene(s.scene, opts.scenesPerChapter)));
    throw new Error(`No shots found in chapter ${opts.chapter} (valid chapters: 1..${maxChap}).`);
  }

  const store = new Checkpoint(opts.root, slugify(opts.film.title));
  store.retryFailed();
  const ctx: RenderContext = {
    root: opts.root,
    film: opts.film,
    bible: loadBible(opts.root),
    shots,
    image: opts.image,
    video: opts.video,
    media: opts.media,
    size: frameSize(opts.film.look.aspect, opts.film.render?.width ?? 1280),
    fps: opts.film.render?.fps ?? 24,
  };

  const wanted = opts.stages ?? ALL_STAGES;
  const stageConcurrency = (stage: Stage): number => {
    if (stage === "keyframes") return opts.concurrency ?? ctx.image.limits().concurrency ?? 1;
    if (stage === "finishing") return opts.concurrency ?? 2;
    return 1; // animate (chained) & qc_assemble run sequentially
  };
  const plan: { stage: Stage; register: () => void; handler: Handler }[] = [
    { stage: "keyframes", register: () => registerKeyframes(store, ctx), handler: keyframesHandler(ctx) },
    { stage: "animate", register: () => registerAnimate(store, ctx), handler: animateHandler(ctx) },
    { stage: "finishing", register: () => registerFinishing(store, ctx), handler: finishingHandler(ctx) },
    {
      stage: "qc_assemble",
      register: () => registerAssemble(store, ctx, opts.chapter),
      handler: assembleHandler(ctx, opts.chapter),
    },
  ];

  // Registration of later stages reads earlier tasks' hashes, so register what is skipped too.
  for (const step of plan) {
    if (!wanted.includes(step.stage)) {
      step.register();
      continue;
    }
    if (step.stage === "animate" && ctx.video.paid && !opts.approved) {
      return {
        status: "awaiting_approval",
        keyframes: shots.length,
        estimate: estimateRender(shots, ctx.image, ctx.video, ctx.size, ctx.fps),
        next: `Review the keyframes in ${join(opts.root, "keyframes")}, then run: film render --approve`,
      };
    }
    step.register();
    const result = await runQueue(store, {
      ...opts.queue,
      concurrency: stageConcurrency(step.stage),
      handlers: { [step.stage]: step.handler },
      stages: [step.stage],
      checkOutput: (_stage, file) => {
        if (statSync(file).size === 0) throw new Error("provider produced an empty file");
      },
      ...(opts.log ? { log: opts.log } : {}),
    });
    if (result.status === "paused") return { status: "paused", reason: result.reason, next: "Run: film resume" };
    if (result.status === "aborted") return { status: "aborted", reason: result.reason, next: "Fix the cause, then run: film resume" };
    if (result.failed.length > 0) {
      return { status: "failed", failed: result.failed, next: "Fix the cause, then run: film render (failed tasks are retried)" };
    }
  }

  const outRel = opts.chapter !== undefined ? chapterPath(opts.chapter) : FINAL_PATH;
  if (!wanted.includes("qc_assemble")) {
    return { status: "complete", final: join(opts.root, outRel), durationSec: 0, clips: shots.length };
  }
  const assembleId = opts.chapter !== undefined ? chapterAssembleTask(opts.chapter) : ASSEMBLE_TASK;
  const final = join(opts.root, store.get(assembleId).output ?? outRel);
  const info = await opts.media.probe(final);
  return { status: "complete", final, durationSec: info.duration, clips: shots.length };
}
