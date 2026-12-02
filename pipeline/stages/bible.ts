import { extractJson } from "../../local-tools/json-extract.js";
import { validate } from "../../local-tools/validate.js";
import { validateBibleSemantics, type Bible } from "../../local-tools/story.js";
import type { Checkpoint } from "../checkpoint.js";
import { compactSchema } from "../context-pack.js";
import { hashInput } from "../hash.js";
import { PROMPT_VERSION, biblePrompt, systemFor } from "../prompts.js";
import type { Handler } from "../queue.js";
import { BIBLE_PATH, TREATMENT_PATH, loadSchema, readText, sha, writeText, type StageContext } from "./common.js";

export const BIBLE_TASK = "bible-main";

export function registerBible(store: Checkpoint, ctx: StageContext): void {
  store.addTask(
    BIBLE_TASK,
    "bible",
    hashInput({ v: PROMPT_VERSION, film: ctx.film, treatment: sha(readText(ctx.root, TREATMENT_PATH)) }),
  );
}

export function parseBible(reply: string): Bible {
  const data = extractJson(reply);
  const result = validate("bible", data);
  if (!result.valid) throw new Error(`bible failed schema validation: ${result.errors.join("; ")}`);
  const bible = data as Bible;
  const problems = validateBibleSemantics(bible);
  if (problems.length) throw new Error(`bible is inconsistent: ${problems.join("; ")}`);
  return bible;
}

export function bibleHandler(ctx: StageContext): Handler {
  return async () => {
    const treatment = readText(ctx.root, TREATMENT_PATH);
    const { value } = await ctx.llm.run({
      task: "treatment_and_bible",
      stage: "bible",
      system: systemFor("bible", ctx.film),
      user: biblePrompt(ctx.film, treatment, compactSchema(loadSchema("bible"))),
      maxTokens: 4096,
      parse: parseBible,
    });
    writeText(ctx.root, BIBLE_PATH, `${JSON.stringify(value, null, 2)}\n`);
    return BIBLE_PATH;
  };
}
