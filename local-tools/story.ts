import { parse } from "yaml";

export interface BibleCharacter {
  id: string;
  name: string;
  short: string;
  appearance?: string;
  likeness_consent?: boolean;
  reference_images?: string[];
}
export interface BibleLocation {
  id: string;
  name: string;
  description: string;
}
export interface Bible {
  characters: BibleCharacter[];
  locations: BibleLocation[];
  props: { id: string; name: string; description: string }[];
  palette: unknown;
  look: { lens: string; film_stock: string; lighting: string; style_guide?: string };
}

export interface SceneMeta {
  scene: number;
  location: string;
  characters: string[];
  summary: string;
}

export const pad3 = (n: number): string => String(n).padStart(3, "0");
export const shotId = (scene: number, shot: number): string => `${pad3(scene)}-${pad3(shot)}`;

/** Extract the numbered lines under "## Scene outline"; throw unless there are exactly `expected`. */
export function parseOutline(markdown: string, expected: number): string[] {
  const m = markdown.match(/^##[ \t]*scene outline[ \t]*$/im);
  if (!m || m.index === undefined) throw new Error('treatment has no "## Scene outline" section');
  const lines = markdown
    .slice(m.index + m[0].length)
    .split("\n")
    .map((l) => l.match(/^\s*(\d+)[.)]\s+(.+?)\s*$/))
    .filter((x): x is RegExpMatchArray => x !== null);
  if (lines.length !== expected) {
    throw new Error(`scene outline has ${lines.length} scenes, expected exactly ${expected}`);
  }
  lines.forEach((l, i) => {
    if (Number(l[1]) !== i + 1) throw new Error(`scene outline is not numbered 1..${expected} in order`);
  });
  return lines.map((l) => l[2] ?? "");
}

/** Scene file = small YAML header (JSON-style values) + the script as Markdown. */
export function formatSceneFile(meta: SceneMeta, script: string): string {
  return [
    "---",
    `scene: ${meta.scene}`,
    `location: ${meta.location}`,
    `characters: ${JSON.stringify(meta.characters)}`,
    `summary: ${JSON.stringify(meta.summary)}`,
    "---",
    "",
    script.trim(),
    "",
  ].join("\n");
}

export function parseSceneFile(text: string): { meta: SceneMeta; script: string } {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error("scene file has no header");
  const meta = parse(m[1] ?? "") as Partial<SceneMeta> | null;
  if (!meta || typeof meta.scene !== "number" || typeof meta.location !== "string" || !Array.isArray(meta.characters) || typeof meta.summary !== "string") {
    throw new Error("scene file header is missing scene, location, characters or summary");
  }
  return { meta: meta as SceneMeta, script: (m[2] ?? "").trim() };
}

const dupes = (ids: string[]): string[] => ids.filter((id, i) => ids.indexOf(id) !== i);

/** Checks the schema cannot express: unique ids, at least one character and location, consent. */
export function validateBibleSemantics(bible: Bible): string[] {
  const errors: string[] = [];
  if (bible.characters.length === 0) errors.push("bible has no characters");
  if (bible.locations.length === 0) errors.push("bible has no locations");
  for (const [kind, list] of [
    ["character", bible.characters],
    ["location", bible.locations],
    ["prop", bible.props],
  ] as const) {
    for (const id of new Set(dupes(list.map((x) => x.id)))) errors.push(`duplicate ${kind} id "${id}"`);
  }
  for (const c of bible.characters) {
    if (c.likeness_consent === false) errors.push(`character "${c.id}" is based on a real person without consent`);
  }
  return errors;
}

/** A scene may only use locations and characters that exist in the bible. */
export function validateSceneRefs(scene: { location: string; characters: string[] }, bible: Bible): string[] {
  const errors: string[] = [];
  if (!bible.locations.some((l) => l.id === scene.location)) errors.push(`unknown location "${scene.location}"`);
  for (const c of scene.characters) {
    if (!bible.characters.some((b) => b.id === c)) errors.push(`unknown character "${c}"`);
  }
  return errors;
}

/** A shot may only use the scene's characters and a bible location. */
export function validateShotRefs(
  shot: { id: string; location: string; characters: string[] },
  bible: Bible,
  scene: { characters: string[] },
): string[] {
  const errors: string[] = [];
  if (!bible.locations.some((l) => l.id === shot.location)) errors.push(`shot ${shot.id}: unknown location "${shot.location}"`);
  for (const c of shot.characters) {
    if (!scene.characters.includes(c)) errors.push(`shot ${shot.id}: character "${c}" is not in this scene`);
  }
  return errors;
}
