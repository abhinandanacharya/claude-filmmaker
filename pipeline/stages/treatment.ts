import { stripFences } from "../../local-tools/json-extract.js";
import { proofread } from "../../local-tools/proofread.js";
import { parseOutline } from "../../local-tools/story.js";
import type { Checkpoint } from "../checkpoint.js";
import { hashInput } from "../hash.js";
import { PROMPT_VERSION, systemFor, treatmentPrompt } from "../prompts.js";
import type { Handler } from "../queue.js";
import { TREATMENT_PATH, writeText, type StageContext } from "./common.js";

export const TREATMENT_TASK = "treatment-main";

export function registerTreatment(store: Checkpoint, ctx: StageContext): void {
  store.addTask(
    TREATMENT_TASK,
    "treatment",
    hashInput({ v: PROMPT_VERSION, film: ctx.film, scenes: ctx.sizes.scenes }),
  );
}

export function treatmentHandler(ctx: StageContext): Handler {
  return async () => {
    const { value } = await ctx.llm.run({
      task: "treatment_and_bible",
      stage: "treatment",
      system: systemFor("treatment", ctx.film),
      user: treatmentPrompt(ctx.film, ctx.sizes.scenes),
      maxTokens: 4096,
      parse: (reply) => {
        const markdown = stripFences(reply);
        parseOutline(markdown, ctx.sizes.scenes); // throws unless the outline is exactly right
        return proofread(markdown).text;
      },
    });
    writeText(ctx.root, TREATMENT_PATH, value);
    return TREATMENT_PATH;
  };
}
