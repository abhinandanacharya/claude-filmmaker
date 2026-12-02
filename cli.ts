#!/usr/bin/env node
import { estimateCommand } from "./pipeline/estimate-command.js";
import { initCommand } from "./pipeline/init-command.js";
import { planCommand } from "./pipeline/plan-command.js";
import { renderCommand } from "./pipeline/render-command.js";
import { resumeCommand } from "./pipeline/resume-command.js";
import { qcCommand } from "./pipeline/qc-command.js";
import { cleanupCommand } from "./pipeline/cleanup.js";
import { exportCommand, ingestCommand } from "./pipeline/manual-mode.js";

const USAGE = `film: AI Film Studio

Commands:
  init [dir] [--genre name]                Create a new film.yaml from a genre template
  estimate [film.yaml] [--budget preset]   Dry run: estimated tokens and cost
  plan [film.yaml] [--dir folder]          Idea -> treatment, bible, scenes, shot list (needs ANTHROPIC_API_KEY)
  export [film.yaml] [--dir folder]        Write next pending prompt to prompts/next.md (no API key needed)
  ingest <reply> [film.yaml] [--dir]       Validate and commit a manual reply from claude.ai
  render [film.yaml] [--dir folder]        Keyframes -> clips -> graded clips -> final.mp4 (supports --chapter N)
  assemble [film.yaml] [--dir folder]      Re-run grading and assembly only (supports --chapter N)
  qc [film.yaml] [--dir folder] [--fix]    Vision-based continuity QC; --fix auto-regenerates failures
  cleanup [film.yaml] [--dir folder]       Remove intermediate render files once final.mp4 exists
  resume [film.yaml] [--dir folder]        Continue an interrupted plan/render run`;

const [command, ...rest] = process.argv.slice(2);
const print = (line: string) => console.log(line);

if (command === undefined || command === "help" || command === "--help" || command === "-h") {
  print(USAGE);
} else if (command === "init") {
  process.exitCode = initCommand(rest, print);
} else if (command === "estimate") {
  process.exitCode = estimateCommand(rest, print);
} else if (command === "export") {
  process.exitCode = exportCommand(rest, print);
} else if (command === "ingest") {
  process.exitCode = ingestCommand(rest, print);
} else if (command === "cleanup") {
  process.exitCode = cleanupCommand(rest, print);
} else if (command === "render" || command === "assemble") {
  process.exitCode = await renderCommand(rest, print, command);
} else if (command === "qc") {
  process.exitCode = await qcCommand(rest, print);
} else if (command === "resume") {
  process.exitCode = await resumeCommand(rest, print);
} else if (command === "plan") {
  process.exitCode = await planCommand(rest, print);
} else {
  print(`Unknown command "${command}".\n\n${USAGE}`);
  process.exitCode = 1;
}
