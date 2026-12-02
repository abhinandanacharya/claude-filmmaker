import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { findRepoRoot } from "../local-tools/paths.js";
import { validate, type SchemaName } from "../local-tools/validate.js";
import type { Stage } from "./checkpoint.js";

export const TIER_ORDER = ["small", "medium", "large"] as const;
export type Tier = (typeof TIER_ORDER)[number];
export type Preset = "cheap" | "balanced" | "quality";
export const PRESETS: readonly Preset[] = ["cheap", "balanced", "quality"];

export interface TierConfig {
  model: string;
  price_per_mtok?: { input: number | null; output: number | null };
}

export interface RouteRule {
  tier: Tier;
  fallback?: Tier[];
  prefer_local?: boolean;
  vision?: boolean;
}

export interface ModelsConfig {
  currency?: string;
  tiers: Record<Tier, TierConfig>;
  routing: Record<string, RouteRule>;
  presets: Record<Preset, { shift: number }>;
}

export interface Assumptions {
  avg_clip_seconds: number;
  shots_per_scene: number;
  shots_per_call: number;
  out_tokens_per_shot: number;
  shot_call_in_tokens: number;
  treatment_in_tokens: number;
  treatment_out_tokens: number;
  bible_in_tokens: number;
  bible_out_tokens: number;
  scene_in_tokens: number;
  scene_out_tokens: number;
  vfx_in_tokens: number;
  vfx_out_tokens: number;
  qc_sample_rate: number;
  qc_in_tokens_per_shot: number;
  qc_out_tokens_per_shot: number;
}

export interface BudgetsConfig {
  stage_token_caps: Partial<Record<Stage, number>>;
  assumptions: Assumptions;
}

function loadYaml<T>(path: string, schema: SchemaName): T {
  let parsed: unknown;
  try {
    parsed = parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = validate(schema, parsed);
  if (!result.valid) throw new Error(`${path} is invalid: ${result.errors.join("; ")}`);
  return parsed as T;
}

export function loadModelsConfig(path: string = join(findRepoRoot(), "config", "models.yaml")): ModelsConfig {
  return loadYaml<ModelsConfig>(path, "models");
}

export function loadBudgetsConfig(path: string = join(findRepoRoot(), "config", "budgets.yaml")): BudgetsConfig {
  return loadYaml<BudgetsConfig>(path, "budgets");
}

export interface FilmConfig {
  title: string;
  idea: string;
  target_minutes: number;
  genre: string;
  look: { aspect: string; lens: string; grade: string; grain: string };
  budget: Preset;
  render?: { width?: number; fps?: number };
}

export function loadFilmConfig(path: string): FilmConfig {
  return loadYaml<FilmConfig>(path, "film");
}

/** Refuse to make real calls while any tier still has the placeholder model name. */
export function assertModelsConfigured(models: ModelsConfig): void {
  const unset = TIER_ORDER.filter((t) => {
    const name = models.tiers[t].model.trim();
    return name === "" || name.startsWith("<");
  });
  if (unset.length) {
    throw new Error(
      `Model names are not set for tier(s): ${unset.join(", ")}. ` +
        "Set them in config/models.yaml (verify current names in the provider's official docs).",
    );
  }
}
