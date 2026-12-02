import { TIER_ORDER, type ModelsConfig, type Preset, type Tier } from "./config.js";

export interface Candidate {
  tier: Tier;
  model: string;
}

/** Move a tier up or down the small/medium/large ladder, clamped at both ends. */
export function shiftTier(tier: Tier, shift: number): Tier {
  const index = TIER_ORDER.indexOf(tier) + shift;
  const clamped = Math.min(TIER_ORDER.length - 1, Math.max(0, index));
  return TIER_ORDER[clamped] ?? tier;
}

/**
 * Ordered models to try for a task: the preset-shifted tier first, then the
 * configured fallbacks (unshifted), without duplicates.
 */
export function routeChain(cfg: ModelsConfig, task: string, preset: Preset): Candidate[] {
  const rule = cfg.routing[task];
  if (!rule) throw new Error(`unknown task "${task}" (not in config/models.yaml routing)`);
  const ordered = [shiftTier(rule.tier, cfg.presets[preset].shift), ...(rule.fallback ?? [])];
  const unique = ordered.filter((tier, i) => ordered.indexOf(tier) === i);
  return unique.map((tier) => ({ tier, model: cfg.tiers[tier].model }));
}

/**
 * The first model in the chain whose tier is not rate-limited, or null when
 * every option is limited (the caller should queue the task and pause).
 */
export function selectModel(
  cfg: ModelsConfig,
  task: string,
  preset: Preset,
  unavailable: ReadonlySet<Tier> = new Set(),
): Candidate | null {
  return routeChain(cfg, task, preset).find((c) => !unavailable.has(c.tier)) ?? null;
}

/** True when deterministic local tooling should handle this task before any model call. */
export function prefersLocal(cfg: ModelsConfig, task: string): boolean {
  const rule = cfg.routing[task];
  if (!rule) throw new Error(`unknown task "${task}" (not in config/models.yaml routing)`);
  return rule.prefer_local === true;
}

/** Tracks which tiers are currently rate-limited so the router can fall back. */
export class TierAvailability {
  private readonly until = new Map<Tier, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  markLimited(tier: Tier, retryAfterMs: number): void {
    this.until.set(tier, this.now() + retryAfterMs);
  }

  isAvailable(tier: Tier): boolean {
    const until = this.until.get(tier);
    if (until === undefined) return true;
    if (this.now() >= until) {
      this.until.delete(tier);
      return true;
    }
    return false;
  }

  unavailable(): Set<Tier> {
    return new Set(TIER_ORDER.filter((t) => !this.isAvailable(t)));
  }
}
