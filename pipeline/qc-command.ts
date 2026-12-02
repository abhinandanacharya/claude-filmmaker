import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AnthropicClient, type ModelClient } from "./claude-client.js";
import { LocalHttpClient } from "./local-llm-client.js";
import {
  PRESETS,
  assertModelsConfigured,
  loadFilmConfig,
  loadModelsConfig,
  type ModelsConfig,
  type Preset,
} from "./config.js";
import { ffmpegMedia, frameSize, type Media } from "../local-tools/ffmpeg.js";
import {
  createImageProvider,
  createVideoProvider,
  loadProvidersConfig,
  type ImageProvider,
  type VideoProvider,
} from "../providers/index.js";
import { slugify } from "./plan.js";
import { Checkpoint } from "./checkpoint.js";
import { loadBible } from "./stages/common.js";
import { loadShots, type RenderContext } from "./stages/render-common.js";
import { runQcStage } from "./stages/qc-stage.js";
import { invalidateShotsForRegen } from "./stages/regen.js";
import { failedShots, type QcReport } from "./stages/qc-types.js";
import { runRender } from "./render.js";

const USAGE = `Usage: film qc [film.yaml] [--dir folder] [--sample-rate 0-1] [--fix] [--model-config path]

Runs vision-based continuity QC on every keyframe, comparing it to the bible.
Writes qc/report.json with per-shot pass/fail results.

--sample-rate N  Check only N fraction of shots (default 1 = all). E.g. 0.5 = every other shot.
--fix            If any shots fail, automatically reset them for re-rendering and run film render.
--dry-run        Print what would be checked; make no calls.

Needs ANTHROPIC_API_KEY and real model names in config/models.yaml.`;

export interface QcCommandDeps {
  env?: Record<string, string | undefined>;
  client?: ModelClient;
  models?: ModelsConfig;
  image?: ImageProvider;
  video?: VideoProvider;
  media?: Media;
  sleep?: (ms: number) => Promise<void>;
}

function parseQcArgs(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      budget: { type: "string" },
      "model-config": { type: "string" },
      providers: { type: "string" },
      "sample-rate": { type: "string" },
      fix: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
}

function formatReport(report: QcReport, root: string): string {
  const lines: string[] = [];
  const failed = failedShots(report);
  lines.push(`QC report: ${report.passed ? "ALL PASSED" : `${failed.length} shot(s) failed`}`);
  for (const s of report.shots) {
    if (!s.passed) {
      lines.push(`  ✗ ${s.id}`);
      for (const issue of s.issues ?? []) {
        lines.push(`      [${issue.kind}] ${issue.description}`);
      }
    }
  }
  lines.push(`Full report: ${join(root, "qc", "report.json")}`);
  return lines.join("\n");
}

/** `film qc`. Returns the process exit code. */
export async function qcCommand(argv: string[], out: (line: string) => void, deps: QcCommandDeps = {}): Promise<number> {
  let args: ReturnType<typeof parseQcArgs>;
  try {
    args = parseQcArgs(argv);
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }
  if (args.values.help) {
    out(USAGE);
    return 0;
  }

  const filmPath = args.positionals[0] ?? "film.yaml";
  if (!existsSync(filmPath)) {
    out(`Cannot find ${filmPath}. Pass the path to your film.yaml.\n\n${USAGE}`);
    return 1;
  }

  const env = deps.env ?? process.env;

  try {
    const film = loadFilmConfig(filmPath);
    const root = args.values.dir ?? join("projects", slugify(film.title));

    const shots = loadShots(root);
    if (shots.length === 0) {
      out(`No shot list in ${join(root, "shots")}. Run film plan first.`);
      return 1;
    }

    if (args.values["dry-run"]) {
      const sampleRate = Number(args.values["sample-rate"] ?? 1);
      const count = Math.ceil(shots.length * Math.min(1, Math.max(0, sampleRate)));
      out(`QC dry run: would check ${count} of ${shots.length} shots.`);
      out("No calls will be made.");
      return 0;
    }

    // Set up client.
    let client = deps.client;
    if (!client) {
      const localUrl = env.LOCAL_LLM_URL;
      if (localUrl) {
        client = new LocalHttpClient(localUrl);
      } else {
        const key = env.ANTHROPIC_API_KEY;
        if (!key) {
          out("Neither ANTHROPIC_API_KEY nor LOCAL_LLM_URL is set. Set one to run vision QC.");
          return 1;
        }
        const models = loadModelsConfig(args.values["model-config"]);
        assertModelsConfigured(models);
        client = new AnthropicClient(key);
      }
    }

    const override = args.values.budget;
    if (override !== undefined && !PRESETS.includes(override as Preset)) {
      out(`Unknown budget "${override}". Use one of: ${PRESETS.join(", ")}.`);
      return 1;
    }

    const models = deps.models ?? loadModelsConfig(args.values["model-config"]);
    const preset: Preset = (override as Preset) ?? film.budget;
    const bible = loadBible(root);
    const size = frameSize(film.look.aspect, film.render?.width ?? 1280);
    const fps = film.render?.fps ?? 24;

    const cfg = loadProvidersConfig(args.values.providers);
    const ctxEnv = { env };
    const image = deps.image ?? createImageProvider(cfg, ctxEnv);
    const video = deps.video ?? createVideoProvider(cfg, ctxEnv);
    const media = deps.media ?? ffmpegMedia;

    const ctx: RenderContext = { root, film, bible, shots, image, video, media, size, fps };
    const filmId = slugify(film.title);

    const sampleRate = Number(args.values["sample-rate"] ?? "1");
    if (Number.isNaN(sampleRate) || sampleRate <= 0 || sampleRate > 1) {
      out("--sample-rate must be a number between 0 and 1.");
      return 1;
    }

    const { report, toRegenerate } = await runQcStage({
      ctx,
      filmId,
      client,
      models,
      preset,
      sampleRate,
      log: out,
    });

    out(formatReport(report, root));

    if (toRegenerate.length > 0 && args.values.fix) {
      out(`\nAuto-fixing ${toRegenerate.length} shot(s): ${toRegenerate.join(", ")}`);
      const store = new Checkpoint(root, filmId);
      const invalidated = invalidateShotsForRegen(store, ctx, toRegenerate);
      out(`Invalidated ${invalidated} tasks. Re-rendering…`);

      const renderResult = await runRender({
        root,
        film,
        image,
        video,
        media,
        approved: true, // keyframes already reviewed; re-render approved
        log: out,
        ...(deps.sleep ? { queue: { sleep: deps.sleep } } : {}),
      });

      if (renderResult.status === "complete") {
        out(`\nRe-render complete: ${renderResult.final}`);
        return 0;
      }
      out(`\nRe-render stopped (${renderResult.status}). Run: film render --approve`);
      return 1;
    }

    return report.passed ? 0 : 1;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
