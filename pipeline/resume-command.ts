import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadFilmConfig } from "./config.js";
import { planCommand, type PlanCommandDeps } from "./plan-command.js";
import { slugify } from "./plan.js";
import { renderCommand, type RenderCommandDeps } from "./render-command.js";
import { loadShots } from "./stages/render-common.js";

const USAGE = `Usage: film resume [film.yaml] [--dir folder] [--budget preset] [--approve]

Continues an interrupted run from the first unfinished task, never repeating finished work:
the writing stages first (when ANTHROPIC_API_KEY is set or no shot list exists yet), then rendering.`;

export interface ResumeDeps {
  env?: Record<string, string | undefined>;
  plan?: PlanCommandDeps;
  render?: RenderCommandDeps;
}

/** `film resume`: plan (if needed) then render. Returns the process exit code. */
export async function resumeCommand(argv: string[], out: (line: string) => void, deps: ResumeDeps = {}): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { dir: { type: "string" }, budget: { type: "string" }, approve: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }
  if (args.values.help) {
    out(USAGE);
    return 0;
  }

  const filmPath = args.positionals[0] ?? "film.yaml";
  let root = args.values.dir;
  if (!root) {
    try {
      root = join("projects", slugify(loadFilmConfig(filmPath).title));
    } catch (err) {
      out(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }
  const env = deps.env ?? process.env;
  const common = [filmPath, "--dir", root];

  const hasShots = (() => {
    try {
      return loadShots(root).length > 0;
    } catch {
      return false;
    }
  })();

  if (env.ANTHROPIC_API_KEY || !hasShots) {
    const code = await planCommand([...common, ...(args.values.budget ? ["--budget", args.values.budget] : [])], out, {
      ...(deps.plan ?? {}),
      env,
    });
    if (code !== 0) return code;
  }
  return renderCommand([...common, ...(args.values.approve ? ["--approve"] : [])], out, "render", { ...(deps.render ?? {}), env });
}
