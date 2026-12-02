import { STAGES, type Stage } from "./checkpoint.js";
import type { Assumptions, BudgetsConfig, ModelsConfig, Preset, Tier } from "./config.js";
import { AbortQueueError } from "./errors.js";
import { selectModel } from "./router.js";

export interface StageEstimate {
  stage: Stage;
  /** Routing task used for this stage's Claude calls; null for stages with none. */
  task: string | null;
  tier: Tier | null;
  model: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Cost in the configured currency; null when the tier's price is unknown. */
  cost: number | null;
  /** Token cap for this stage, if one is configured. */
  cap: number | null;
  overCap: boolean;
  note: string;
}

export interface FilmEstimate {
  shots: number;
  scenes: number;
  currency: string;
  stages: StageEstimate[];
  totals: { calls: number; inputTokens: number; outputTokens: number; cost: number | null };
  /** False when any stage that uses Claude has no known price. */
  costComplete: boolean;
}

export interface EstimateInput {
  target_minutes: number;
  budget: Preset;
}

interface ClaudeCalls {
  task: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

const STAGE_NOTES: Partial<Record<Stage, string>> = {
  vfx: "plus compositing via local tools/provider (Phase 4+)",
  qc_assemble: "plus local ffmpeg assembly",
};

/** How many shots and scenes a film of this length needs. */
export function planSizes(minutes: number, a: Assumptions): { shots: number; scenes: number } {
  const shots = Math.max(1, Math.ceil((minutes * 60) / a.avg_clip_seconds));
  const scenes = Math.max(1, Math.ceil(shots / a.shots_per_scene));
  return { shots, scenes };
}

/**
 * Estimate Claude token use and cost per stage from the planning assumptions in
 * config/budgets.yaml. Provider stages (images, video, audio) are listed with
 * their unit counts but no cost until adapters report one (Phase 4+).
 */
export function estimateFilm(film: EstimateInput, models: ModelsConfig, budgets: BudgetsConfig): FilmEstimate {
  const a = budgets.assumptions;
  const { shots, scenes } = planSizes(film.target_minutes, a);
  const shotsPerScene = Math.ceil(shots / scenes);
  const callsPerScene = Math.ceil(shotsPerScene / a.shots_per_call);
  const shotCalls = scenes * callsPerScene;
  const qcShots = Math.max(1, Math.ceil(shots * a.qc_sample_rate));

  const claude: Partial<Record<Stage, ClaudeCalls>> = {
    treatment: {
      task: "treatment_and_bible",
      calls: 1,
      inputTokens: a.treatment_in_tokens,
      outputTokens: a.treatment_out_tokens,
    },
    bible: {
      task: "treatment_and_bible",
      calls: 1,
      inputTokens: a.bible_in_tokens,
      outputTokens: a.bible_out_tokens,
    },
    scenes: {
      task: "scene_writing",
      calls: scenes,
      inputTokens: scenes * a.scene_in_tokens,
      outputTokens: scenes * a.scene_out_tokens,
    },
    shots: {
      task: "shot_expansion",
      calls: shotCalls,
      inputTokens: shotCalls * a.shot_call_in_tokens,
      outputTokens: shots * a.out_tokens_per_shot,
    },
    vfx: {
      task: "vfx_breakdown",
      calls: scenes,
      inputTokens: scenes * a.vfx_in_tokens,
      outputTokens: scenes * a.vfx_out_tokens,
    },
    qc_assemble: {
      task: "continuity_qc",
      calls: qcShots,
      inputTokens: qcShots * a.qc_in_tokens_per_shot,
      outputTokens: qcShots * a.qc_out_tokens_per_shot,
    },
  };

  const providerNotes: Partial<Record<Stage, string>> = {
    keyframes: `${shots} images via image provider (cost unknown until an adapter is configured)`,
    animate: `${shots} clips, ~${Math.round(film.target_minutes * 60)}s of video via video provider (cost unknown until an adapter is configured)`,
    finishing: "local ffmpeg and tools, no tokens",
    audio: `~${film.target_minutes} min of audio via audio providers (cost unknown until an adapter is configured)`,
  };

  const stages: StageEstimate[] = STAGES.map((stage) => {
    const cap = budgets.stage_token_caps[stage] ?? null;
    const c = claude[stage];
    if (!c) {
      return {
        stage,
        task: null,
        tier: null,
        model: null,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cost: null,
        cap,
        overCap: false,
        note: providerNotes[stage] ?? "",
      };
    }
    const pick = selectModel(models, c.task, film.budget);
    if (!pick) throw new Error(`no model available for task "${c.task}"`);
    const price = models.tiers[pick.tier].price_per_mtok;
    const cost =
      price && price.input !== null && price.output !== null
        ? (c.inputTokens * price.input + c.outputTokens * price.output) / 1_000_000
        : null;
    return {
      stage,
      task: c.task,
      tier: pick.tier,
      model: pick.model,
      calls: c.calls,
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      cost,
      cap,
      overCap: cap !== null && c.inputTokens + c.outputTokens > cap,
      note: STAGE_NOTES[stage] ?? "",
    };
  });

  const claudeStages = stages.filter((s) => s.task !== null);
  const known = claudeStages.filter((s) => s.cost !== null);
  return {
    shots,
    scenes,
    currency: models.currency ?? "USD",
    stages,
    totals: {
      calls: stages.reduce((n, s) => n + s.calls, 0),
      inputTokens: stages.reduce((n, s) => n + s.inputTokens, 0),
      outputTokens: stages.reduce((n, s) => n + s.outputTokens, 0),
      cost: known.length ? known.reduce((n, s) => n + (s.cost ?? 0), 0) : null,
    },
    costComplete: known.length === claudeStages.length,
  };
}

export class BudgetExceededError extends AbortQueueError {
  readonly stage: Stage;
  readonly used: number;
  readonly cap: number;

  constructor(stage: Stage, used: number, cap: number) {
    super(
      `Stage "${stage}" exceeded its token budget (${used} used, cap ${cap}). ` +
        `Raise stage_token_caps.${stage} in config/budgets.yaml to continue.`,
    );
    this.name = "BudgetExceededError";
    this.stage = stage;
    this.used = used;
    this.cap = cap;
  }
}

/** Counts real token use per stage and aborts the stage once its cap is exceeded. */
export class TokenMeter {
  private readonly caps: Partial<Record<Stage, number>>;
  private readonly usedByStage = new Map<Stage, number>();

  constructor(caps: Partial<Record<Stage, number>>) {
    this.caps = caps;
  }

  record(stage: Stage, inputTokens: number, outputTokens: number): void {
    const used = (this.usedByStage.get(stage) ?? 0) + inputTokens + outputTokens;
    this.usedByStage.set(stage, used);
    const cap = this.caps[stage];
    if (cap !== undefined && used > cap) throw new BudgetExceededError(stage, used, cap);
  }

  used(stage: Stage): number {
    return this.usedByStage.get(stage) ?? 0;
  }
}

const n = (x: number): string => Math.round(x).toLocaleString("en-US");

/** Plain-text table for the CLI. */
export function formatEstimate(est: FilmEstimate, film: { title?: string; target_minutes: number; budget: Preset }): string {
  const header = ["Stage", "Tier", "Calls", "Input tok", "Output tok", `Cost (${est.currency})`];
  const rows = est.stages.map((s) => [
    s.stage,
    s.tier ?? "-",
    s.calls ? n(s.calls) : "-",
    s.calls ? n(s.inputTokens) : "-",
    s.calls ? n(s.outputTokens) : "-",
    s.task === null ? "n/a" : s.cost === null ? "unknown" : s.cost.toFixed(4),
  ]);
  rows.push([
    "TOTAL (Claude)",
    "",
    n(est.totals.calls),
    n(est.totals.inputTokens),
    n(est.totals.outputTokens),
    est.totals.cost === null ? "unknown" : `${est.totals.cost.toFixed(4)}${est.costComplete ? "" : "+"}`,
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells.map((c, i) => (i < 2 ? c.padEnd(widths[i] ?? 0) : c.padStart(widths[i] ?? 0))).join("  ");

  const out: string[] = [
    `Dry run: ${film.title ?? "film"}, ${film.target_minutes} min, budget "${film.budget}"`,
    `~${est.shots} shots in ~${est.scenes} scenes`,
    "",
    line(header),
    line(widths.map((w) => "-".repeat(w))),
    ...rows.map(line),
    "",
  ];
  for (const s of est.stages) {
    if (s.overCap) out.push(`WARNING: stage "${s.stage}" is estimated over its token cap of ${n(s.cap ?? 0)}.`);
  }
  for (const s of est.stages) if (s.note) out.push(`${s.stage}: ${s.note}`);
  if (!est.costComplete) {
    out.push("", "Cost is unknown for some tiers: set price_per_mtok in config/models.yaml (verify prices in the provider's official docs).");
  }
  out.push("", "Token counts are planning estimates from config/budgets.yaml, not measurements. No calls were made.");
  return out.join("\n");
}
