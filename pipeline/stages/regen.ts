import type { Checkpoint } from "../checkpoint.js";
import { hashInput } from "../hash.js";
import type { RenderContext } from "./render-common.js";
import { RENDER_VERSION } from "./render-common.js";

/**
 * Reset the keyframes, animate, finishing and qc_assemble tasks for the given
 * shot IDs to `pending`.  This forces them to re-render on the next `film render`
 * call without touching shots that passed QC.
 *
 * Returns the number of tasks that were actually invalidated.
 */
export function invalidateShotsForRegen(
  store: Checkpoint,
  ctx: RenderContext,
  shotIds: string[],
): number {
  if (shotIds.length === 0) return 0;
  let count = 0;

  for (const shotId of shotIds) {
    const shot = ctx.shots.find((s) => s.id === shotId);
    if (!shot) continue;

    // Build a new input hash that differs from the existing one so addTask
    // resets the task to pending even if it was previously done.
    const regenSuffix = { regenAt: new Date().toISOString() };

    // Keyframe
    const kfHash = hashInput({
      v: RENDER_VERSION,
      prompt: shot.keyframe_prompt,
      style: ctx.bible.look.style_guide ?? "",
      provider: ctx.image.name,
      size: ctx.size,
      ...regenSuffix,
    });
    if (store.has(`keyframes-${shotId}`)) {
      store.addTask(`keyframes-${shotId}`, "keyframes", kfHash);
      count++;
    }

    // Animate — depends on keyframe hash
    const animHash = hashInput({
      v: RENDER_VERSION,
      prompt: shot.animate_prompt,
      seconds: shot.duration_sec,
      provider: ctx.video.name,
      size: ctx.size,
      fps: ctx.fps,
      keyframe: kfHash,
      chainedAfter: shot.chain_from_previous ? "regen" : null,
      ...regenSuffix,
    });
    if (store.has(`animate-${shotId}`)) {
      store.addTask(`animate-${shotId}`, "animate", animHash);
      count++;
    }

    // Finishing — depends on animate hash
    const finHash = hashInput({
      v: RENDER_VERSION,
      animate: animHash,
      grade: ctx.film.look.grade,
      grain: ctx.film.look.grain,
      size: ctx.size,
      fps: ctx.fps,
      ...regenSuffix,
    });
    if (store.has(`finishing-${shotId}`)) {
      store.addTask(`finishing-${shotId}`, "finishing", finHash);
      count++;
    }
  }

  // Also invalidate the assembly task so the final.mp4 is rebuilt.
  if (count > 0 && store.has("assemble-final")) {
    store.addTask("assemble-final", "qc_assemble", hashInput({ regenAt: new Date().toISOString() }));
    count++;
  }

  return count;
}
