import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { PRESETS, loadFilmConfig, type FilmConfig, type Preset } from "./config.js";
import { findRepoRoot } from "../local-tools/paths.js";

export const TEMPLATES_DIR = join(findRepoRoot(), "templates");

export function availableGenres(): string[] {
  if (!existsSync(TEMPLATES_DIR)) return [];
  return readdirSync(TEMPLATES_DIR)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => basename(f, ".yaml"))
    .sort();
}

export interface InitOptions {
  dir: string;
  genre?: string;
  title?: string;
  idea?: string;
  minutes?: number;
  budget?: Preset;
  force?: boolean;
}

export function initProject(opts: InitOptions): { filmPath: string; genre: string; film: FilmConfig } {
  const genres = availableGenres();
  const genre = opts.genre ?? "sci-fi";
  if (!genres.includes(genre)) {
    throw new Error(`Unknown genre "${genre}". Available templates: ${genres.join(", ")}`);
  }

  const outPath = join(opts.dir, "film.yaml");
  if (existsSync(outPath) && !opts.force) {
    throw new Error(`${outPath} already exists (pass --force to overwrite).`);
  }

  const template = parseYaml(readFileSync(join(TEMPLATES_DIR, `${genre}.yaml`), "utf8")) as FilmConfig;
  const updated: FilmConfig = {
    ...template,
    ...(opts.title !== undefined ? { title: opts.title } : {}),
    ...(opts.idea !== undefined ? { idea: opts.idea } : {}),
    ...(opts.minutes !== undefined ? { target_minutes: opts.minutes } : {}),
    ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
  };

  mkdirSync(opts.dir, { recursive: true });
  writeFileSync(outPath, stringifyYaml(updated));
  const validated = loadFilmConfig(outPath);
  return { filmPath: outPath, genre, film: validated };
}

const USAGE = `Usage: film init [dir] [--genre name] [--title "..."] [--idea "..."] [--minutes N] [--budget preset] [--force]

Create a new film.yaml from a genre template.
Genres: ${availableGenres().join(", ") || "sci-fi"}

--genre name    Template to start from (default: sci-fi)
--title "..."   Override the film title
--idea "..."    Override the film idea/logline
--minutes N     Override target_minutes (0 < N <= 60)
--budget preset Override budget preset (${PRESETS.join("|")})
--force         Overwrite an existing film.yaml`;

export function initCommand(argv: string[], out: (line: string) => void): number {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        genre: { type: "string" },
        title: { type: "string" },
        idea: { type: "string" },
        minutes: { type: "string" },
        budget: { type: "string" },
        force: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }

  if (args.values.help) {
    out(USAGE);
    return 0;
  }

  const dir = args.positionals[0] ?? ".";
  const minutesRaw = args.values.minutes;
  const minutes = minutesRaw !== undefined ? Number(minutesRaw) : undefined;
  if (minutes !== undefined && (Number.isNaN(minutes) || minutes <= 0 || minutes > 60)) {
    out("--minutes must be a number between 0 and 60.");
    return 1;
  }

  const budget = args.values.budget;
  if (budget !== undefined && !PRESETS.includes(budget as Preset)) {
    out(`Unknown budget "${budget}". Use one of: ${PRESETS.join(", ")}.`);
    return 1;
  }

  try {
    const res = initProject({
      dir,
      ...(args.values.genre !== undefined ? { genre: args.values.genre } : {}),
      ...(args.values.title !== undefined ? { title: args.values.title } : {}),
      ...(args.values.idea !== undefined ? { idea: args.values.idea } : {}),
      ...(minutes !== undefined ? { minutes } : {}),
      ...(budget !== undefined ? { budget: budget as Preset } : {}),
      force: args.values.force === true,
    });
    out(`Created ${res.filmPath} (${res.genre} template: "${res.film.title}", ${res.film.target_minutes} min).`);
    out(`Next:`);
    out(`  film estimate ${res.filmPath}`);
    out(`  film plan ${res.filmPath}     # or: film export ${res.filmPath} (no API key needed)`);
    return 0;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
