import { existsSync } from "node:fs";
import type { Checkpoint } from "../checkpoint.js";
import { hashInput } from "../hash.js";
import type { Handler } from "../queue.js";
import { RENDER_VERSION, abs, chainFramePath, clipPath, keyframePath, taskShot, type RenderContext } from "./render-common.js";

const PREFIX = "animate-";

export function registerAnimate(store: Checkpoint, ctx: RenderContext): void {
  let previous = "";
  for (const shot of ctx.shots) {
    const hash = hashInput({
      v: RENDER_VERSION,
      prompt: shot.animate_prompt,
      seconds: shot.duration_sec,
      provider: ctx.video.name,
      size: ctx.size,
      fps: ctx.fps,
      keyframe: store.get(`keyframes-${shot.id}`).input_hash,
      // A chained shot depends on the previous clip, so a change upstream re-renders it.
      chainedAfter: shot.chain_from_previous ? previous : null,
    });
    store.addTask(`${PREFIX}${shot.id}`, "animate", hash);
    previous = hash;
  }
}

export function animateHandler(ctx: RenderContext): Handler {
  return async ({ id }) => {
    const { shot, index } = taskShot(ctx, id, PREFIX);
    let imagePath = abs(ctx, keyframePath(shot.id));

    // Last-frame chaining: continue from where the previous clip ended.
    const before = ctx.shots[index - 1];
    if (shot.chain_from_previous && before) {
      const previousClip = abs(ctx, clipPath(before.id));
      if (existsSync(previousClip)) {
        const frame = abs(ctx, chainFramePath(shot.id));
        await ctx.media.extractLastFrame(previousClip, frame);
        imagePath = frame;
      }
    }

    await ctx.video.generate({
      imagePath,
      prompt: shot.animate_prompt,
      durationSec: shot.duration_sec,
      width: ctx.size.width,
      height: ctx.size.height,
      fps: ctx.fps,
      outPath: abs(ctx, clipPath(shot.id)),
    });
    return clipPath(shot.id);
  };
}
