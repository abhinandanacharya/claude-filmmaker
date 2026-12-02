import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { formatEstimate, estimateFilm } from "./budget.js";
import { PRESETS, loadBudgetsConfig, loadFilmConfig, loadModelsConfig, type Preset } from "./config.js";

const USAGE = `Usage: film estimate [film.yaml] [--budget cheap|balanced|quality]

Prints estimated tokens and cost per stage. Makes no API calls and spends nothing.`;

function parseEstimateArgs(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      budget: { type: "string" },
      models: { type: "string" },
      budgets: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

/** `film estimate` (alias of --dry-run). Returns the process exit code. */
export function estimateCommand(argv: string[], out: (line: string) => void): number {
  let parsed: ReturnType<typeof parseEstimateArgs>;
  try {
    parsed = parseEstimateArgs(argv);
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }
  if (parsed.values.help) {
    out(USAGE);
    return 0;
  }

  const filmPath = parsed.positionals[0] ?? "film.yaml";
  if (!existsSync(filmPath)) {
    out(`Cannot find ${filmPath}. Pass the path to your film.yaml.\n\n${USAGE}`);
    return 1;
  }

  try {
    const film = loadFilmConfig(filmPath);
    const override = parsed.values.budget;
    if (override !== undefined && !PRESETS.includes(override as Preset)) {
      out(`Unknown budget "${override}". Use one of: ${PRESETS.join(", ")}.`);
      return 1;
    }
    const budget = (override as Preset | undefined) ?? film.budget;
    const models = loadModelsConfig(parsed.values.models);
    const budgets = loadBudgetsConfig(parsed.values.budgets);
    const estimate = estimateFilm({ target_minutes: film.target_minutes, budget }, models, budgets);
    out(formatEstimate(estimate, { title: film.title, target_minutes: film.target_minutes, budget }));
    return 0;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
