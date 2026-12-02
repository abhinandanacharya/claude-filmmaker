import { existsSync } from "node:fs";
import type { Checkpoint } from "../checkpoint.js";
import { hashInput } from "../hash.js";
import type { Handler } from "../queue.js";
import { FINAL_PATH, RENDER_VERSION, abs, chapterPath, finalClipPath, type RenderContext } from "./render-common.js";

export const ASSEMBLE_TASK = "assemble-final";
export const chapterAssembleTask = (chapter: number): string => `assemble-chapter-${String(chapter).padStart(3, "0")}`;

export function registerAssemble(store: Checkpoint, ctx: RenderContext, chapter?: number): void {
  const id = chapter !== undefined ? chapterAssembleTask(chapter) : ASSEMBLE_TASK;
  store.addTask(
    id,
    "qc_assemble",
    hashInput({
      v: RENDER_VERSION,
      ...(chapter !== undefined ? { chapter } : {}),
      clips: ctx.shots.map((s) => store.get(`finishing-${s.id}`).input_hash),
    }),
  );
}

/** Join all finished clips, in shot order, into final.mp4 (or chapter-NNN.mp4). */
export function assembleHandler(ctx: RenderContext, chapter?: number): Handler {
  return async () => {
    const outRel = chapter !== undefined ? chapterPath(chapter) : FINAL_PATH;
    const inputs = ctx.shots.map((s) => abs(ctx, finalClipPath(s.id)));
    const missing = inputs.filter((p) => !existsSync(p));
    if (missing.length) throw new Error(`${missing.length} finished clip(s) are missing; run film render first`);
    await ctx.media.concat(inputs, abs(ctx, outRel));
    return outRel;
  };
}
