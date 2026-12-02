import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Checkpoint } from "../checkpoint.js";
import { hashInput } from "../hash.js";
import type { Handler } from "../queue.js";
import { RENDER_VERSION, abs, keyframePath, taskShot, type RenderContext, type Shot } from "./render-common.js";

const PREFIX = "keyframes-";

const styleOf = (ctx: RenderContext): string => ctx.bible.look.style_guide ?? "";

export function registerKeyframes(store: Checkpoint, ctx: RenderContext): void {
  for (const shot of ctx.shots) {
    store.addTask(
      `${PREFIX}${shot.id}`,
      "keyframes",
      hashInput({
        v: RENDER_VERSION,
        prompt: shot.keyframe_prompt,
        style: styleOf(ctx),
        provider: ctx.image.name,
        size: ctx.size,
      }),
    );
  }
}

function referenceImages(ctx: RenderContext, shot: Shot): string[] {
  return shot.characters
    .flatMap((id) => ctx.bible.characters.find((c) => c.id === id)?.reference_images ?? [])
    .map((p) => resolve(ctx.root, p))
    .filter((p) => existsSync(p));
}

function palette(ctx: RenderContext): string[] {
  const p = ctx.bible.palette as { primary?: string[]; secondary?: string[] };
  return [...(p.primary ?? []), ...(p.secondary ?? [])];
}

export function keyframesHandler(ctx: RenderContext): Handler {
  return async ({ id }) => {
    const { shot } = taskShot(ctx, id, PREFIX);
    const refs = referenceImages(ctx, shot);
    await ctx.image.generate({
      prompt: `${shot.keyframe_prompt} ${styleOf(ctx)}`.trim(),
      width: ctx.size.width,
      height: ctx.size.height,
      outPath: abs(ctx, keyframePath(shot.id)),
      label: `${shot.id} ${shot.summary}`,
      palette: palette(ctx),
      ...(refs.length ? { referenceImages: refs } : {}),
    });
    return keyframePath(shot.id);
  };
}
