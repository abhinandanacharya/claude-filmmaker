import { countWords, estimateTokens } from "./tokens.js";

export interface BibleCharacterEntry {
  id: string;
  name: string;
  short: string;
}

export interface ShotContextInput {
  /** Only `characters` is read, and only the ones listed in `characterIds` reach the pack. */
  bible: { characters: BibleCharacterEntry[] };
  scene: { number: number; summary: string };
  characterIds: string[];
  previousShotSummary?: string;
  storySoFar?: string;
  /** JSON Schema the model's reply must satisfy. */
  outputSchema: object;
}

export interface ContextLimits {
  maxSceneWords: number;
  maxStoryWords: number;
  maxCharacters: number;
  maxTokens: number;
}

export const DEFAULT_LIMITS: ContextLimits = {
  maxSceneWords: 80,
  maxStoryWords: 300,
  maxCharacters: 3,
  maxTokens: 1500,
};

export interface ContextPack {
  text: string;
  tokens: number;
  characters: string[];
  truncated: { scene: boolean; story: boolean };
}

export class ContextTooLargeError extends Error {
  readonly tokens: number;
  readonly maxTokens: number;

  constructor(tokens: number, maxTokens: number) {
    super(`context pack is ${tokens} tokens, over the limit of ${maxTokens}`);
    this.name = "ContextTooLargeError";
    this.tokens = tokens;
    this.maxTokens = maxTokens;
  }
}

/** Keep the first `maxWords` words. */
export function truncateWordsHead(text: string, maxWords: number): { text: string; truncated: boolean } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return { text: words.join(" "), truncated: false };
  return { text: `${words.slice(0, maxWords).join(" ")}…`, truncated: true };
}

/** Keep the last `maxWords` words (the most recent story matters most). */
export function truncateWordsTail(text: string, maxWords: number): { text: string; truncated: boolean } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return { text: words.join(" "), truncated: false };
  if (maxWords <= 0) return { text: "", truncated: true };
  return { text: `…${words.slice(-maxWords).join(" ")}`, truncated: true };
}

const DROPPED_KEYS = new Set(["$schema", "$id", "title", "description", "default", "examples"]);

function strip(node: unknown, isNameMap = false): unknown {
  if (Array.isArray(node)) return node.map((n) => strip(n));
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      // In `properties` / `$defs`, keys are user-chosen names (a property may be called "description").
      if (!isNameMap && DROPPED_KEYS.has(key)) continue;
      out[key] = strip(value, !isNameMap && (key === "properties" || key === "$defs"));
    }
    return out;
  }
  return node;
}

/** Minified schema without documentation keywords, to save tokens on every call. */
export function compactSchema(schema: object): string {
  return JSON.stringify(strip(schema));
}

/**
 * Append a one-line summary to the rolling "story so far", dropping the oldest
 * sentences once it exceeds `maxWords`. Local and deterministic: zero tokens.
 */
export function appendStory(story: string, line: string, maxWords: number = DEFAULT_LIMITS.maxStoryWords): string {
  const combined = `${story.trim()} ${line.trim()}`.trim();
  const sentences = combined.split(/(?<=[.!?])\s+/).filter(Boolean);
  while (sentences.length > 1 && countWords(sentences.join(" ")) > maxWords) sentences.shift();
  return truncateWordsTail(sentences.join(" "), maxWords).text;
}

/**
 * Build the minimal context for one shot task: scene summary, the characters
 * present, the previous shot's one-liner, the rolling story and the output schema.
 * Never includes the full script or the full bible.
 */
export function buildShotContext(input: ShotContextInput, limits: Partial<ContextLimits> = {}): ContextPack {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (input.characterIds.length > lim.maxCharacters) {
    throw new Error(`too many characters in one shot (${input.characterIds.length}, max ${lim.maxCharacters})`);
  }
  const byId = new Map(input.bible.characters.map((c) => [c.id, c]));
  const characters = input.characterIds.map((id) => {
    const entry = byId.get(id);
    if (!entry) throw new Error(`character "${id}" is not in the bible`);
    return entry;
  });

  const scene = truncateWordsHead(input.scene.summary, lim.maxSceneWords);
  const story = truncateWordsTail(input.storySoFar ?? "", lim.maxStoryWords);
  const schemaText = compactSchema(input.outputSchema);
  const previous = input.previousShotSummary?.trim() ?? "";

  const render = (storyText: string): string =>
    [
      `SCENE ${input.scene.number}: ${scene.text}`,
      characters.length
        ? `CHARACTERS:\n${characters.map((c) => `- ${c.id} (${c.name}): ${c.short}`).join("\n")}`
        : "CHARACTERS: none",
      previous ? `PREVIOUS SHOT: ${previous}` : "",
      storyText ? `STORY SO FAR: ${storyText}` : "",
      `OUTPUT: JSON only, no prose, matching this schema: ${schemaText}`,
    ]
      .filter(Boolean)
      .join("\n");

  let storyWords = countWords(story.text);
  let storyText = story.text;
  let storyTruncated = story.truncated;
  let text = render(storyText);
  // Over budget: halve the story-so-far (oldest words first) until the pack fits.
  while (estimateTokens(text) > lim.maxTokens && storyWords > 0) {
    storyWords = Math.floor(storyWords / 2);
    storyText = truncateWordsTail(storyText, storyWords).text;
    storyTruncated = true;
    text = render(storyText);
  }
  const tokens = estimateTokens(text);
  if (tokens > lim.maxTokens) throw new ContextTooLargeError(tokens, lim.maxTokens);

  return {
    text,
    tokens,
    characters: characters.map((c) => c.id),
    truncated: { scene: scene.truncated, story: storyTruncated },
  };
}
