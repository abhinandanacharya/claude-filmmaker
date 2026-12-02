import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadFilmConfig } from "./config.js";
import { slugify } from "./plan.js";
import { FINAL_PATH } from "./stages/render-common.js";

const INTERMEDIATE_DIRS = ["keyframes", "clips", "vfx", "final-clips", "chapters"] as const;

export interface CleanupOptions {
  root: string;
  /** Also remove `.cache/` (LLM response cache). Default false. */
  includeCache?: boolean;
  /** Report what would be deleted without deleting anything. */
  dryRun?: boolean;
  /** Allow cleanup even if final.mp4 does not exist yet. Default false. */
  force?: boolean;
}

export interface CleanupReport {
  removedDirs: string[];
  filesRemoved: number;
  bytesFreed: number;
  dryRun: boolean;
}

function dirStats(dir: string): { files: number; bytes: number } {
  if (!existsSync(dir)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = dirStats(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += statSync(full).size;
    }
  }
  return { files, bytes };
}

/**
 * Remove intermediate render directories (`keyframes/`, `clips/`, `vfx/`,
 * `final-clips/`, `chapters/`, and optionally `.cache/`) after `final.mp4` is
 * built. Never deletes `story/`, `shots/`, `qc/`, `state.json`, or `final.mp4`.
 */
export function cleanupIntermediates(opts: CleanupOptions): CleanupReport {
  const finalFile = join(opts.root, FINAL_PATH);
  if (!opts.force && (!existsSync(finalFile) || statSync(finalFile).size === 0)) {
    throw new Error(`Refusing to clean intermediates: ${finalFile} does not exist (pass --force to override).`);
  }

  const targets: string[] = [...INTERMEDIATE_DIRS];
  if (opts.includeCache) targets.push(".cache");

  const removedDirs: string[] = [];
  let filesRemoved = 0;
  let bytesFreed = 0;

  for (const rel of targets) {
    const abs = join(opts.root, rel);
    if (!existsSync(abs)) continue;
    const stats = dirStats(abs);
    removedDirs.push(rel);
    filesRemoved += stats.files;
    bytesFreed += stats.bytes;
    if (!opts.dryRun) {
      rmSync(abs, { recursive: true, force: true });
    }
  }

  return { removedDirs, filesRemoved, bytesFreed, dryRun: opts.dryRun === true };
}

const USAGE = `Usage: film cleanup [film.yaml] [--dir folder] [--include-cache] [--dry-run] [--force]

Removes intermediate render folders (keyframes/, clips/, vfx/, final-clips/, chapters/)
once final.mp4 is built. Preserves story/, shots/, qc/, state.json, and final.mp4.

--include-cache  also remove .cache/ (LLM response cache)
--dry-run        print what would be removed without deleting anything
--force          clean even if final.mp4 does not exist yet`;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function cleanupCommand(argv: string[], out: (line: string) => void): number {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        "include-cache": { type: "boolean" },
        "dry-run": { type: "boolean" },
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

  const filmPath = args.positionals[0] ?? "film.yaml";
  let root = args.values.dir;
  if (!root) {
    if (!existsSync(filmPath)) {
      out(`Cannot find ${filmPath}. Pass film.yaml or --dir.\n\n${USAGE}`);
      return 1;
    }
    root = join("projects", slugify(loadFilmConfig(filmPath).title));
  }

  try {
    const report = cleanupIntermediates({
      root,
      includeCache: args.values["include-cache"] === true,
      dryRun: args.values["dry-run"] === true,
      force: args.values.force === true,
    });
    if (report.removedDirs.length === 0) {
      out(`Nothing to clean in ${root}.`);
      return 0;
    }
    const verb = report.dryRun ? "Would remove" : "Removed";
    out(`${verb} ${report.filesRemoved} file(s) (${formatBytes(report.bytesFreed)}) from: ${report.removedDirs.join(", ")}`);
    return 0;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
