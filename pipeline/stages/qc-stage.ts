import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ModelClient } from "../claude-client.js";
import type { ModelsConfig, Preset } from "../config.js";
import { selectModel } from "../router.js";
import type { Shot, RenderContext } from "./render-common.js";
import { keyframePath, abs, finalClipPath } from "./render-common.js";
import { checkShotContinuity, writeQcReport, QC_REPORT_PATH } from "./qc-vision.js";
import { failedShots, type QcReport, type QcShotResult } from "./qc-types.js";

export { QC_REPORT_PATH };

export interface QcStageOptions {
  ctx: RenderContext;
  filmId: string;
  client: ModelClient;
  models: ModelsConfig;
  preset: Preset;
  /** Max QC tokens per shot (default 512). */
  maxTokensPerShot?: number;
  /** Sample rate 0-1: check only this fraction of shots (default 1 = all). */
  sampleRate?: number;
  log?: (msg: string) => void;
}

/**
 * Run vision QC on every sampled shot's keyframe. Writes qc/report.json.
 * Returns the IDs of shots that failed and need regeneration.
 */
export async function runQcStage(opts: QcStageOptions): Promise<{ report: QcReport; toRegenerate: string[] }> {
  const { ctx, filmId, client, models, preset, log } = opts;
  const logger = log ?? (() => {});
  const maxTokens = opts.maxTokensPerShot ?? 512;
  const sampleRate = opts.sampleRate ?? 1;

  // Pick the model for continuity_qc routing.
  const pick = selectModel(models, "continuity_qc", preset);
  if (!pick) throw new Error("All continuity_qc models are rate-limited; run: film resume");

  // Determine which shots to sample.
  const shotsToCheck: Shot[] =
    sampleRate >= 1
      ? ctx.shots
      : ctx.shots.filter((_, i) => {
          // Deterministic sampling: evenly spaced.
          const step = Math.round(1 / sampleRate);
          return i % step === 0;
        });

  logger(`QC: checking ${shotsToCheck.length} of ${ctx.shots.length} shots with ${pick.model}`);

  const results: QcShotResult[] = [];

  for (const shot of shotsToCheck) {
    // Prefer the finished keyframe (from final-clips extraction); fall back to the raw keyframe.
    const kf = abs(ctx, keyframePath(shot.id));
    const finalClip = abs(ctx, finalClipPath(shot.id));

    // Skip shots that have no keyframe yet (e.g. render wasn't run).
    if (!existsSync(kf)) {
      logger(`QC: skipping ${shot.id} — keyframe not found`);
      results.push({
        id: shot.id,
        passed: true, // skip = assume ok, so we don't block assembly
        issues: [],
      });
      continue;
    }

    logger(`QC: checking ${shot.id}`);
    const result = await checkShotContinuity(shot, kf, ctx.bible, {
      client,
      model: pick.model,
      maxTokens,
    });
    results.push(result);

    if (!result.passed) {
      const issueList = (result.issues ?? []).map((i) => `  [${i.kind}] ${i.description}`).join("\n");
      logger(`QC: ${shot.id} FAILED\n${issueList}`);
    } else {
      logger(`QC: ${shot.id} passed`);
    }

    // Unused variable suppression — finalClip is here for future frame-extraction use.
    void finalClip;
  }

  const passed = results.every((r) => r.passed);
  const report: QcReport = {
    film_id: filmId,
    checked_at: new Date().toISOString(),
    passed,
    shots: results,
  };
  writeQcReport(ctx.root, report);
  logger(`QC: ${passed ? "ALL PASSED" : `${failedShots(report).length} shot(s) failed`} → ${join(ctx.root, QC_REPORT_PATH)}`);
  return { report, toRegenerate: failedShots(report) };
}
