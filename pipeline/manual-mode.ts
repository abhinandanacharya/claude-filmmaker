import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { stripFences } from "../local-tools/json-extract.js";
import { proofread } from "../local-tools/proofread.js";
import { formatSceneFile, parseOutline, parseSceneFile, shotId } from "../local-tools/story.js";
import { TokenMeter, planSizes } from "./budget.js";
import { ContentCache } from "./cache.js";
import { Checkpoint, type Stage } from "./checkpoint.js";
import type { ModelClient } from "./claude-client.js";
import { loadBudgetsConfig, loadFilmConfig, loadModelsConfig, type BudgetsConfig, type FilmConfig } from "./config.js";
import { LlmRunner } from "./llm.js";
import { slugify } from "./plan.js";
import { biblePrompt, scenePrompt, shotsInstruction, systemFor, treatmentPrompt } from "./prompts.js";
import { TierAvailability } from "./router.js";
import { parseBible, registerBible } from "./stages/bible.js";
import {
  BIBLE_PATH,
  TREATMENT_PATH,
  batchesFor,
  loadBible,
  loadSchema,
  previousShotSummary,
  readText,
  scenePath,
  shotPath,
  shotsForScene,
  storySoFar,
  writeText,
  type StageContext,
} from "./stages/common.js";
import { parseScene, registerScenes } from "./stages/scenes.js";
import { batchSchema, parseShots, registerShots } from "./stages/shots.js";
import { registerTreatment } from "./stages/treatment.js";
import { buildShotContext, compactSchema, truncateWordsHead } from "./context-pack.js";

export const NEXT_PROMPT_PATH = "prompts/next.md";
export const PENDING_META_PATH = "prompts/pending.json";

export interface PendingManualTask {
  taskId: string;
  stage: Stage;
  promptPath: string;
}

export type ExportResult =
  | { status: "exported"; taskId: string; stage: Stage; promptPath: string }
  | { status: "complete" };

export interface IngestResult {
  taskId: string;
  stage: Stage;
  output: string;
  remaining: number;
}

const NO_API_CLIENT: ModelClient = {
  async complete() {
    throw new Error("API calls are disabled in manual mode.");
  },
};

function manualStageContext(root: string, film: FilmConfig, budgets: BudgetsConfig): StageContext {
  const models = loadModelsConfig();
  const llm = new LlmRunner({
    client: NO_API_CLIENT,
    models,
    preset: film.budget,
    cache: new ContentCache(join(root, ".cache")),
    meter: new TokenMeter(budgets.stage_token_caps),
    availability: new TierAvailability(),
  });
  return {
    root,
    film,
    budgets,
    sizes: planSizes(film.target_minutes, budgets.assumptions),
    llm,
  };
}

function nextPlanningTask(store: Checkpoint, ctx: StageContext): { id: string; stage: Stage } | null {
  const planningOrder: { stage: Stage; register: () => void }[] = [
    { stage: "treatment", register: () => registerTreatment(store, ctx) },
    { stage: "bible", register: () => registerBible(store, ctx) },
    { stage: "scenes", register: () => registerScenes(store, ctx) },
    { stage: "shots", register: () => registerShots(store, ctx) },
  ];

  for (const step of planningOrder) {
    step.register();
    const id = store.nextPending([step.stage]);
    if (id !== undefined) return { id, stage: step.stage };
  }
  return null;
}

function buildPromptForTask(ctx: StageContext, id: string, stage: Stage): { system: string; user: string } {
  if (stage === "treatment") {
    return {
      system: systemFor("treatment", ctx.film),
      user: treatmentPrompt(ctx.film, ctx.sizes.scenes),
    };
  }
  if (stage === "bible") {
    const treatment = readText(ctx.root, TREATMENT_PATH);
    return {
      system: systemFor("bible", ctx.film),
      user: biblePrompt(ctx.film, treatment, compactSchema(loadSchema("bible"))),
    };
  }
  if (stage === "scenes") {
    const n = Number(id.split("-")[1]);
    const outline = parseOutline(readText(ctx.root, TREATMENT_PATH), ctx.sizes.scenes);
    const line = outline[n - 1];
    if (line === undefined) throw new Error(`no outline entry for scene ${n}`);
    const bible = loadBible(ctx.root);
    return {
      system: systemFor("scenes", ctx.film),
      user: scenePrompt({
        number: n,
        total: ctx.sizes.scenes,
        outline: line,
        storySoFar: storySoFar(ctx.root, n, 300),
        cast: bible.characters.map((c) => `- ${c.id} (${c.name}): ${c.short}`).join("\n"),
        locations: bible.locations
          .map((l) => `- ${l.id} (${l.name}): ${truncateWordsHead(l.description, 20).text}`)
          .join("\n"),
      }),
    };
  }
  if (stage === "shots") {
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
    return {
      system: systemFor("shots", ctx.film),
      user: `${pack.text}\n\n${shotsInstruction({
        count: n,
        from: batch.from,
        to: batch.to,
        total: count,
        scene,
        location: meta.location,
      })}`,
    };
  }
  throw new Error(`Manual export is not supported for stage "${stage}".`);
}

/**
 * Write the next pending planning task to `prompts/next.md` so a user without
 * an API key can paste it into claude.ai and ingest the reply later.
 */
export function exportNextPrompt(opts: { root: string; film: FilmConfig; budgets: BudgetsConfig }): ExportResult {
  mkdirSync(opts.root, { recursive: true });
  const store = new Checkpoint(opts.root, slugify(opts.film.title));
  store.retryFailed();
  const ctx = manualStageContext(opts.root, opts.film, opts.budgets);

  const next = nextPlanningTask(store, ctx);
  if (!next) return { status: "complete" };

  const { system, user } = buildPromptForTask(ctx, next.id, next.stage);
  const content = [
    `# AI Film Studio — Manual Prompt (${next.id})`,
    "",
    "Paste the **System** and **Prompt** sections below into claude.ai (or any Claude chat),",
    "save the full reply to a file (for example `prompts/reply.txt`), then run:",
    "",
    `    film ingest prompts/reply.txt --dir ${opts.root}`,
    "",
    "---",
    "",
    "## System",
    "",
    system,
    "",
    "---",
    "",
    "## Prompt",
    "",
    user,
    "",
  ].join("\n");

  const promptAbs = join(opts.root, NEXT_PROMPT_PATH);
  mkdirSync(join(opts.root, "prompts"), { recursive: true });
  writeFileSync(promptAbs, content);

  const meta: PendingManualTask = { taskId: next.id, stage: next.stage, promptPath: NEXT_PROMPT_PATH };
  writeFileSync(join(opts.root, PENDING_META_PATH), `${JSON.stringify(meta, null, 2)}\n`);

  return { status: "exported", taskId: next.id, stage: next.stage, promptPath: promptAbs };
}

/**
 * Validate and commit a manually pasted model reply for the pending task,
 * advancing the checkpoint exactly like API mode.
 */
export function ingestReply(opts: {
  root: string;
  film: FilmConfig;
  budgets: BudgetsConfig;
  replyText: string;
}): IngestResult {
  const store = new Checkpoint(opts.root, slugify(opts.film.title));
  const ctx = manualStageContext(opts.root, opts.film, opts.budgets);

  const metaPath = join(opts.root, PENDING_META_PATH);
  let target: { id: string; stage: Stage } | null = null;
  if (existsSync(metaPath)) {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as PendingManualTask;
    if (store.has(meta.taskId) && store.get(meta.taskId).status !== "done") {
      target = { id: meta.taskId, stage: meta.stage };
    }
  }
  if (!target) target = nextPlanningTask(store, ctx);
  if (!target) throw new Error("No pending planning tasks to ingest.");

  store.markRunning(target.id);
  let output: string;

  try {
    if (target.stage === "treatment") {
      const markdown = stripFences(opts.replyText);
      parseOutline(markdown, ctx.sizes.scenes);
      writeText(ctx.root, TREATMENT_PATH, proofread(markdown).text);
      output = TREATMENT_PATH;
    } else if (target.stage === "bible") {
      const bible = parseBible(opts.replyText);
      writeText(ctx.root, BIBLE_PATH, `${JSON.stringify(bible, null, 2)}\n`);
      output = BIBLE_PATH;
    } else if (target.stage === "scenes") {
      const n = Number(target.id.split("-")[1]);
      const bible = loadBible(ctx.root);
      const scene = parseScene(opts.replyText, bible);
      const file = formatSceneFile(
        {
          scene: n,
          location: scene.location,
          characters: scene.characters,
          summary: truncateWordsHead(scene.summary, 80).text,
        },
        proofread(scene.script).text,
      );
      output = scenePath(n);
      writeText(ctx.root, output, file);
    } else if (target.stage === "shots") {
      const [, sceneText, letter] = target.id.split("-");
      const scene = Number(sceneText);
      const batchIndex = (letter ?? "a").charCodeAt(0) - 97;
      const count = shotsForScene(scene - 1, ctx.sizes.scenes, ctx.sizes.shots);
      const batch = batchesFor(count, ctx.budgets.assumptions.shots_per_call)[batchIndex];
      if (!batch) throw new Error(`no shot batch ${letter ?? "?"} for scene ${scene}`);
      const n = batch.to - batch.from + 1;
      const bible = loadBible(ctx.root);
      const { meta } = parseSceneFile(readText(ctx.root, scenePath(scene)));
      const shots = parseShots(opts.replyText, { scene, from: batch.from, count: n }, bible, meta);
      for (const shot of shots) {
        const num = Number(shot.id.split("-")[1]);
        writeText(ctx.root, shotPath(scene, num), `${JSON.stringify(shot, null, 2)}\n`);
      }
      output = shotPath(scene, batch.from);
    } else {
      throw new Error(`Manual ingest is not supported for stage "${target.stage}".`);
    }

    store.markDone(target.id, output);
    if (existsSync(metaPath)) rmSync(metaPath, { force: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    store.markPending(target.id, msg, { refundAttempt: true });
    throw err;
  }

  return {
    taskId: target.id,
    stage: target.stage,
    output,
    remaining: store.summary().pending,
  };
}

const EXPORT_USAGE = `Usage: film export [film.yaml] [--dir folder] [--budget preset]

Writes the next pending planning task to prompts/next.md for manual use in claude.ai (no API key needed).`;

const INGEST_USAGE = `Usage: film ingest <reply-file> [film.yaml] [--dir folder]

Validates and commits a reply saved from claude.ai for the current exported task.`;

export function exportCommand(argv: string[], out: (line: string) => void): number {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { dir: { type: "string" }, budget: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${EXPORT_USAGE}`);
    return 1;
  }
  if (args.values.help) {
    out(EXPORT_USAGE);
    return 0;
  }
  const filmPath = args.positionals[0] ?? "film.yaml";
  if (!existsSync(filmPath)) {
    out(`Cannot find ${filmPath}.\n\n${EXPORT_USAGE}`);
    return 1;
  }
  try {
    const film = loadFilmConfig(filmPath);
    const root = args.values.dir ?? join("projects", slugify(film.title));
    const budgets = loadBudgetsConfig();
    const res = exportNextPrompt({ root, film, budgets });
    if (res.status === "complete") {
      out(`All planning stages are already complete in ${root}. Run: film render ${filmPath} --dir ${root}`);
      return 0;
    }
    out(`Exported ${res.taskId} (${res.stage}) -> ${res.promptPath}`);
    out(`Paste it into claude.ai, save the reply, and run: film ingest <reply-file> ${filmPath} --dir ${root}`);
    return 0;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

export function ingestCommand(argv: string[], out: (line: string) => void): number {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { dir: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${INGEST_USAGE}`);
    return 1;
  }
  if (args.values.help) {
    out(INGEST_USAGE);
    return 0;
  }
  const replyFile = args.positionals[0];
  if (!replyFile) {
    out(`Missing <reply-file>.\n\n${INGEST_USAGE}`);
    return 1;
  }
  if (!existsSync(replyFile)) {
    out(`Cannot find reply file: ${replyFile}`);
    return 1;
  }
  const filmPath = args.positionals[1] ?? "film.yaml";
  if (!existsSync(filmPath)) {
    out(`Cannot find ${filmPath}.\n\n${INGEST_USAGE}`);
    return 1;
  }
  try {
    const film = loadFilmConfig(filmPath);
    const root = args.values.dir ?? join("projects", slugify(film.title));
    const budgets = loadBudgetsConfig();
    const replyText = readFileSync(replyFile, "utf8");
    const res = ingestReply({ root, film, budgets, replyText });
    out(`Ingested ${res.taskId} -> ${res.output}`);
    out(`Next: run \`film export ${filmPath} --dir ${root}\` to get the next prompt (or \`film render\` when all stages are done).`);
    return 0;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
