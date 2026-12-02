import { extractJson } from "../../local-tools/json-extract.js";
import { proofread } from "../../local-tools/proofread.js";
import { formatSceneFile, pad3, parseOutline, validateSceneRefs, type Bible } from "../../local-tools/story.js";
import { validate } from "../../local-tools/validate.js";
import type { Checkpoint } from "../checkpoint.js";
import { truncateWordsHead } from "../context-pack.js";
import { hashInput } from "../hash.js";
import { PROMPT_VERSION, scenePrompt, systemFor } from "../prompts.js";
import type { Handler } from "../queue.js";
import {
  BIBLE_PATH,
  TREATMENT_PATH,
  loadBible,
  readText,
  scenePath,
  sha,
  storySoFar,
  writeText,
  type StageContext,
} from "./common.js";

export const sceneTaskId = (n: number): string => `scenes-${pad3(n)}`;

export function registerScenes(store: Checkpoint, ctx: StageContext): void {
  const outline = parseOutline(readText(ctx.root, TREATMENT_PATH), ctx.sizes.scenes);
  const bibleHash = sha(readText(ctx.root, BIBLE_PATH));
  outline.forEach((line, i) => {
    store.addTask(
      sceneTaskId(i + 1),
      "scenes",
      hashInput({ v: PROMPT_VERSION, line, before: outline.slice(0, i), bibleHash }),
    );
  });
}

interface SceneReply {
  location: string;
  characters: string[];
  summary: string;
  script: string;
}

export function parseScene(reply: string, bible: Bible): SceneReply {
  const data = extractJson(reply);
  const result = validate("scene", data);
  if (!result.valid) throw new Error(`scene failed schema validation: ${result.errors.join("; ")}`);
  const scene = data as SceneReply;
  const problems = validateSceneRefs(scene, bible);
  if (problems.length) throw new Error(`scene uses ids not in the bible: ${problems.join("; ")}`);
  return scene;
}

export function scenesHandler(ctx: StageContext): Handler {
  return async ({ id }) => {
    const n = Number(id.split("-")[1]);
    const outline = parseOutline(readText(ctx.root, TREATMENT_PATH), ctx.sizes.scenes);
    const line = outline[n - 1];
    if (line === undefined) throw new Error(`no outline entry for scene ${n}`);
    const bible = loadBible(ctx.root);
    const user = scenePrompt({
      number: n,
      total: ctx.sizes.scenes,
      outline: line,
      storySoFar: storySoFar(ctx.root, n, 300),
      cast: bible.characters.map((c) => `- ${c.id} (${c.name}): ${c.short}`).join("\n"),
      locations: bible.locations
        .map((l) => `- ${l.id} (${l.name}): ${truncateWordsHead(l.description, 20).text}`)
        .join("\n"),
    });
    const { value } = await ctx.llm.run({
      task: "scene_writing",
      stage: "scenes",
      system: systemFor("scenes", ctx.film),
      user,
      maxTokens: 3000,
      parse: (reply) => parseScene(reply, bible),
    });
    const file = formatSceneFile(
      {
        scene: n,
        location: value.location,
        characters: value.characters,
        summary: truncateWordsHead(value.summary, 80).text,
      },
      proofread(value.script).text,
    );
    writeText(ctx.root, scenePath(n), file);
    return scenePath(n);
  };
}
