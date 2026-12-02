import { existsSync } from "node:fs";
import type { Checkpoint } from "../checkpoint.js";
import { hashInput } from "../hash.js";
import type { Handler } from "../queue.js";
import { RENDER_VERSION, abs, clipPath, finalClipPath, taskShot, vfxPath, type RenderContext } from "./render-common.js";

const PREFIX = "finishing-";

export function registerFinishing(store: Checkpoint, ctx: RenderContext): void {
  for (const shot of ctx.shots) {
    store.addTask(
      `${PREFIX}${shot.id}`,
      "finishing",
      hashInput({
        v: RENDER_VERSION,
        animate: store.get(`animate-${shot.id}`).input_hash,
        grade: ctx.film.look.grade,
        grain: ctx.film.look.grain,
        size: ctx.size,
        fps: ctx.fps,
      }),
    );
  }
}

/** Upscale/crop, grade and grain one clip. A compositing pass (vfx/NNN-MMM.mp4), if present, is used instead of the raw clip. */
export function finishingHandler(ctx: RenderContext): Handler {
  return async ({ id }) => {
    const { shot } = taskShot(ctx, id, PREFIX);
    const vfx = abs(ctx, vfxPath(shot.id));
    const input = existsSync(vfx) ? vfx : abs(ctx, clipPath(shot.id));
    if (!existsSync(input)) throw new Error(`no clip to finish for shot ${shot.id}; run film render first`);
    await ctx.media.finishClip(input, abs(ctx, finalClipPath(shot.id)), {
      ...ctx.size,
      fps: ctx.fps,
      grade: ctx.film.look.grade,
      grain: ctx.film.look.grain,
    });
    return finalClipPath(shot.id);
  };
}
