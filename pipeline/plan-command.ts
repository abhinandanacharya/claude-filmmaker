import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AnthropicClient, type ModelClient } from "./claude-client.js";
import { LocalHttpClient } from "./local-llm-client.js";
import { PRESETS, assertModelsConfigured, loadBudgetsConfig, loadFilmConfig, loadModelsConfig, type Preset } from "./config.js";
import { estimateCommand } from "./estimate-command.js";
import { runPlan, slugify } from "./plan.js";

const USAGE = `Usage: film plan [film.yaml] [--dir folder] [--budget cheap|balanced|quality] [--dry-run]
       film resume [same options]

Turns the idea in film.yaml into story/treatment.md, story/bible.json, story/scenes/*.md
and shots/*.json. Needs ANTHROPIC_API_KEY and real model names in config/models.yaml.
--dry-run only prints the token/cost estimate. "film resume" continues an interrupted run.`;

export interface PlanCommandDeps {
  env?: Record<string, string | undefined>;
  /** Test hook: replaces the real API client. */
  client?: ModelClient;
  /** Test hook: avoid real waiting between retries. */
  sleep?: (ms: number) => Promise<void>;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      budget: { type: "string" },
      models: { type: "string" },
      budgets: { type: "string" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
}

/** `film plan` and `film resume`. Returns the process exit code. */
export async function planCommand(argv: string[], out: (line: string) => void, deps: PlanCommandDeps = {}): Promise<number> {
  let args: ReturnType<typeof parse>;
  try {
    args = parse(argv);
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }
  if (args.values.help) {
    out(USAGE);
    return 0;
  }

  const filmPath = args.positionals[0] ?? "film.yaml";
  if (args.values["dry-run"]) {
    const passthrough = [
      filmPath,
      ...(args.values.budget ? ["--budget", args.values.budget] : []),
      ...(args.values.models ? ["--models", args.values.models] : []),
      ...(args.values.budgets ? ["--budgets", args.values.budgets] : []),
    ];
    return estimateCommand(passthrough, out);
  }

  if (!existsSync(filmPath)) {
    out(`Cannot find ${filmPath}. Pass the path to your film.yaml.\n\n${USAGE}`);
    return 1;
  }
  const override = args.values.budget;
  if (override !== undefined && !PRESETS.includes(override as Preset)) {
    out(`Unknown budget "${override}". Use one of: ${PRESETS.join(", ")}.`);
    return 1;
  }

  try {
    const film = loadFilmConfig(filmPath);
    if (override) film.budget = override as Preset;
    const models = loadModelsConfig(args.values.models);
    const budgets = loadBudgetsConfig(args.values.budgets);

    let client = deps.client;
    if (!client) {
      const env = deps.env ?? process.env;
      const localUrl = env.LOCAL_LLM_URL;
      if (localUrl) {
        client = new LocalHttpClient(localUrl);
      } else {
        const key = env.ANTHROPIC_API_KEY;
        if (!key) {
          out(
            "Neither ANTHROPIC_API_KEY nor LOCAL_LLM_URL is set, so film plan cannot call a model.\n" +
              "Set ANTHROPIC_API_KEY (or LOCAL_LLM_URL for a local/Colab notebook), or use manual mode:\n" +
              "  film export && film ingest\n" +
              "You can also run: film plan --dry-run",
          );
          return 1;
        }
        assertModelsConfigured(models);
        client = new AnthropicClient(key);
      }
    }

    const root = args.values.dir ?? join("projects", slugify(film.title));
    const result = await runPlan({
      root,
      film,
      models,
      budgets,
      client,
      log: out,
      ...(deps.sleep ? { queue: { sleep: deps.sleep } } : {}),
    });

    if (result.status === "complete") {
      out(`\nPlan complete: ${result.shots} shots written to ${join(result.root, "shots")}.`);
      return 0;
    }
    if (result.status === "failed") out(`\nFailed tasks: ${result.failed.join(", ")}\n${result.next}`);
    else out(`\nStopped (${result.status}): ${result.reason}\n${result.next}`);
    return 1;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
