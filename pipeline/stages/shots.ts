import { extractJson } from "../../local-tools/json-extract.js";
import { proofread } from "../../local-tools/proofread.js";
import { parseSceneFile, pad3, shotId, validateShotRefs, type Bible } from "../../local-tools/story.js";
import { validate } from "../../local-tools/validate.js";
import type { Checkpoint } from "../checkpoint.js";
import { buildShotContext } from "../context-pack.js";
import { hashInput } from "../hash.js";
import { PROMPT_VERSION, shotsInstruction, systemFor } from "../prompts.js";
import type { Handler } from "../queue.js";
import {
  BIBLE_PATH,
  batchLetter,
  batchesFor,
  loadBible,
  loadSchema,
  previousShotSummary,
  readText,
  scenePath,
  sha,
  shotPath,
  shotsForScene,
  storySoFar,
  writeText,
  type StageContext,
} from "./common.js";

export const shotTaskId = (scene: number, batchIndex: number): string => `shots-${pad3(scene)}-${batchLetter(batchIndex)}`;

export function registerShots(store: Checkpoint, ctx: StageContext): void {
  const perCall = ctx.budgets.assumptions.shots_per_call;
  const bibleHash = sha(readText(ctx.root, BIBLE_PATH));
  for (let scene = 1; scene <= ctx.sizes.scenes; scene++) {
    const count = shotsForScene(scene - 1, ctx.sizes.scenes, ctx.sizes.shots);
    const sceneHash = sha(readText(ctx.root, scenePath(scene)));
    const story = storySoFar(ctx.root, scene, 300);
    for (const b of batchesFor(count, perCall)) {
      store.addTask(
        shotTaskId(scene, b.index),
        "shots",
        hashInput({ v: PROMPT_VERSION, bibleHash, sceneHash, story, count, b }),
      );
    }
  }
}

/** Output schema shown to the model: {"shots": [shot minus id/scene] x n}. */
export function batchSchema(n: number): object {
  const shot = structuredClone(loadSchema("shot")) as {
    properties: Record<string, unknown>;
    required: string[];
  };
  delete shot.properties.id;
  delete shot.properties.scene;
  shot.required = shot.required.filter((r) => r !== "id" && r !== "scene");
  return {
    type: "object",
    required: ["shots"],
    properties: { shots: { type: "array", minItems: n, maxItems: n, items: shot } },
  };
}

type ShotRecord = { id: string; scene: number; location: string; characters: string[]; [k: string]: unknown };

export function parseShots(reply: string, args: { scene: number; from: number; count: number }, bible: Bible, sceneMeta: { characters: string[] }): ShotRecord[] {
  const data = extractJson(reply) as { shots?: unknown } | null;
  if (!data || !Array.isArray(data.shots)) throw new Error('reply must be {"shots": [...]}');
  if (data.shots.length !== args.count) throw new Error(`expected ${args.count} shots, got ${data.shots.length}`);
  return data.shots.map((raw, i) => {
    const shot = { ...(raw as object), id: shotId(args.scene, args.from + i), scene: args.scene } as ShotRecord;
    for (const key of ["action", "summary"]) {
      const v = shot[key];
      if (typeof v === "string") shot[key] = proofread(v).text.trim();
    }
    const result = validate("shot", shot);
    if (!result.valid) throw new Error(`shot ${shot.id} is invalid: ${result.errors.join("; ")}`);
    const problems = validateShotRefs(shot, bible, sceneMeta);
    if (problems.length) throw new Error(problems.join("; "));
    return shot;
  });
}

export function shotsHandler(ctx: StageContext): Handler {
  return async ({ id }) => {
    const [, sceneText, letter] = id.split("-");
    const scene = Number(sceneText);
    const batchIndex = (letter ?? "a").charCodeAt(0) - 97;
    const count = shotsForScene(scene - 1, ctx.sizes.scenes, ctx.sizes.shots);
    const batch = batchesFor(count, ctx.budgets.assumptions.shots_per_call)[batchIndex];
    if (!batch) throw new Error(`no shot batch ${letter ?? "?"} for scene ${scene}`);
    const n = batch.to - batch.from + 1;

    const bible = loadBible(ctx.root);
    const { meta } = parseSceneFile(readText(ctx.root, scenePath(scene)));
    const previous = previousShotSummary(ctx.root, shotId(scene, batch.from));
    const pack = buildShotContext({
      bible,
      scene: { number: scene, summary: meta.summary },
      characterIds: meta.characters,
      ...(previous !== undefined ? { previousShotSummary: previous } : {}),
      storySoFar: storySoFar(ctx.root, scene, 300),
      outputSchema: batchSchema(n),
    });
    const user = `${pack.text}\n\n${shotsInstruction({
      count: n,
      from: batch.from,
      to: batch.to,
      total: count,
      scene,
      location: meta.location,
    })}`;

    const { value } = await ctx.llm.run({
      task: "shot_expansion",
      stage: "shots",
      system: systemFor("shots", ctx.film),
      user,
      maxTokens: Math.min(8192, n * 400 + 600),
      parse: (reply) => parseShots(reply, { scene, from: batch.from, count: n }, bible, meta),
    });
    for (const shot of value) {
      const num = Number(shot.id.split("-")[1]);
      writeText(ctx.root, shotPath(scene, num), `${JSON.stringify(shot, null, 2)}\n`);
    }
    return shotPath(scene, batch.from);
  };
}
