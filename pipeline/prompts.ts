import type { FilmConfig } from "./config.js";

/** Bump when any prompt changes so cached replies and task hashes are not reused. */
export const PROMPT_VERSION = 1;

const BASE = `You are the writer, director and continuity supervisor of an AI film pipeline.
Reply with exactly the requested content: no preamble, no commentary, no code fences.
Use only the ids (characters, locations) you are given; never invent new ones.
Keep continuity of names, wardrobe, props, palette and time of day.`;

const SHOT_TEMPLATE = `{"duration_sec":6,"camera":{"size":"wide","lens_mm":35,"movement":"dolly-in","angle":"eye-level"},"location":"<location id>","characters":["<character id>"],"action":"<what happens>","summary":"<one line>","keyframe_prompt":"<still image prompt incl. look>","animate_prompt":"<motion prompt>","chain_from_previous":false}`;

function look(film: FilmConfig): string {
  const l = film.look;
  return `Look: ${l.aspect} aspect, ${l.lens} lenses, ${l.grade} grade, ${l.grain} grain. Genre: ${film.genre}.`;
}

/** Stable per-film system prompt (also what prompt caching keys on). */
export function systemFor(stage: "treatment" | "bible" | "scenes" | "shots", film: FilmConfig): string {
  const rules: Record<typeof stage, string> = {
    treatment: "Write a cinematic treatment in Markdown. Strong visual storytelling, clear three-act shape.",
    bible: "Produce the production bible as strict JSON matching the given schema. Ids are lowercase letters, digits and hyphens.",
    scenes: "Write one scene as strict JSON. The script is Markdown: sluglines, action lines, short dialogue.",
    shots: `Expand a scene into shots as strict JSON. Each shot is a single 4-8 second image-to-video clip.\nUse this shape (one object per shot): ${SHOT_TEMPLATE}`,
  };
  return `${BASE}\n${look(film)}\n${rules[stage]}`;
}

export function treatmentPrompt(film: FilmConfig, scenes: number): string {
  const words = Math.min(1500, 350 + Math.round(film.target_minutes * 20));
  return [
    "TASK: treatment",
    `Title: ${film.title}`,
    `Idea: ${film.idea}`,
    `Length: about ${film.target_minutes} minute(s).`,
    `Write a treatment of about ${words} words in Markdown.`,
    `End with a section titled exactly "## Scene outline" containing exactly ${scenes} scenes, one per line, numbered "1." to "${scenes}.", each a single sentence.`,
  ].join("\n");
}

export function biblePrompt(film: FilmConfig, treatment: string, schemaText: string): string {
  return [
    "TASK: bible",
    "Build the production bible for this film from the treatment below.",
    "Include only characters and locations that appear in the scene outline. Each character's \"short\" entry is at most 40 words.",
    `Set look.lens, look.film_stock and look.lighting to fit: ${look(film)}`,
    'Put one reusable sentence describing the visual style in look.style_guide.',
    `Reply with JSON matching this schema: ${schemaText}`,
    "",
    "TREATMENT:",
    treatment,
  ].join("\n");
}

export function scenePrompt(args: {
  number: number;
  total: number;
  outline: string;
  storySoFar: string;
  cast: string;
  locations: string;
}): string {
  return [
    "TASK: scene",
    `SCENE_NUMBER: ${args.number}`,
    `Write scene ${args.number} of ${args.total}: ${args.outline}`,
    args.storySoFar ? `STORY SO FAR: ${args.storySoFar}` : "",
    `CAST (use these ids):\n${args.cast}`,
    `LOCATIONS (use one id):\n${args.locations}`,
    'Reply as JSON: {"location": id, "characters": [at most 3 ids present in the scene], "summary": "at most 80 words with the key beats", "script": "markdown scene"}.',
  ]
    .filter(Boolean)
    .join("\n");
}

export function shotsInstruction(args: {
  count: number;
  from: number;
  to: number;
  total: number;
  scene: number;
  location: string;
}): string {
  return [
    "TASK: shots",
    `Write exactly ${args.count} shots numbered ${args.from}-${args.to} of ${args.total} for scene ${args.scene}.`,
    'Reply as JSON: {"shots": [ ... ]}. Do not include "id" or "scene".',
    `Use only the characters listed above and the location "${args.location}".`,
    "Set chain_from_previous to true when a shot continues the previous shot's action.",
  ].join("\n");
}
