import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { findRepoRoot } from "../../local-tools/paths.js";
import { parseSceneFile, pad3, shotId, type Bible } from "../../local-tools/story.js";
import { atomicWriteFile } from "../checkpoint.js";
import type { BudgetsConfig, FilmConfig } from "../config.js";
import { appendStory } from "../context-pack.js";
import { hashInput } from "../hash.js";
import type { LlmRunner } from "../llm.js";

export interface StageContext {
  /** Film project folder (holds state.json, story/, shots/ ...). */
  root: string;
  film: FilmConfig;
  budgets: BudgetsConfig;
  sizes: { shots: number; scenes: number };
  llm: LlmRunner;
}

export const TREATMENT_PATH = "story/treatment.md";
export const BIBLE_PATH = "story/bible.json";
export const scenePath = (n: number): string => `story/scenes/${pad3(n)}.md`;
export const shotPath = (scene: number, shot: number): string => `shots/${shotId(scene, shot)}.json`;

export const readText = (root: string, rel: string): string => readFileSync(join(root, rel), "utf8");
export const writeText = (root: string, rel: string, text: string): void =>
  atomicWriteFile(join(root, rel), text);
export const sha = (text: string): string => hashInput(text);

export function loadBible(root: string): Bible {
  return JSON.parse(readText(root, BIBLE_PATH)) as Bible;
}

export function loadSchema(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(findRepoRoot(), "schemas", `${name}.schema.json`), "utf8")) as Record<string, unknown>;
}

/** Spread `total` shots over `scenes` scenes so the counts always add up exactly. */
export function shotsForScene(sceneIndex: number, scenes: number, total: number): number {
  return Math.floor((total * (sceneIndex + 1)) / scenes) - Math.floor((total * sceneIndex) / scenes);
}

export interface Batch {
  index: number;
  /** 1-based shot numbers within the scene. */
  from: number;
  to: number;
}

/** Split a scene's shots into calls of at most `perCall`. */
export function batchesFor(count: number, perCall: number): Batch[] {
  const batches: Batch[] = [];
  for (let from = 1, index = 0; from <= count; from += perCall, index++) {
    batches.push({ index, from, to: Math.min(count, from + perCall - 1) });
  }
  return batches;
}

export const batchLetter = (index: number): string => {
  if (index > 25) throw new Error("too many shot batches in one scene; raise shots_per_call");
  return String.fromCharCode(97 + index);
};

/** Rolling summary of every scene before `scene`, built locally from the scene files. */
export function storySoFar(root: string, scene: number, maxWords: number): string {
  let story = "";
  for (let n = 1; n < scene; n++) {
    const file = join(root, scenePath(n));
    if (!existsSync(file)) break;
    story = appendStory(story, parseSceneFile(readFileSync(file, "utf8")).meta.summary, maxWords);
  }
  return story;
}

/** One-line summary of the shot that comes right before `nextShot` (e.g. "003-001"), if any. */
export function previousShotSummary(root: string, nextShot: string): string | undefined {
  const dir = join(root, "shots");
  if (!existsSync(dir)) return undefined;
  const before = readdirSync(dir)
    .filter((f) => /^\d{3}-\d{3}\.json$/.test(f) && f < `${nextShot}.json`)
    .sort();
  const last = before[before.length - 1];
  if (!last) return undefined;
  return (JSON.parse(readFileSync(join(dir, last), "utf8")) as { summary?: string }).summary;
}
