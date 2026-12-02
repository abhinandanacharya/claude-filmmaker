import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ensureFfmpeg, ffmpegMedia, frameSize, type Media } from "../local-tools/ffmpeg.js";
import {
  createImageProvider,
  createVideoProvider,
  loadProvidersConfig,
  type ImageProvider,
  type VideoProvider,
} from "../providers/index.js";
import { loadFilmConfig } from "./config.js";
import { slugify } from "./plan.js";
import { estimateRender, runRender } from "./render.js";
import { loadShots, shotsInChapter } from "./stages/render-common.js";

const USAGE = `Usage: film render [film.yaml] [--dir folder] [--chapter N] [--concurrency N] [--approve] [--dry-run]
       film assemble [film.yaml] [--dir folder] [--chapter N]

render:        shot list -> keyframes -> clips -> graded clips -> final.mp4 (needs ffmpeg and a finished "film plan")
assemble:      re-run only finishing (grade, grain) and assembly from existing clips
--chapter N    render/assemble only chapter N (groups of 5 scenes) into chapters/chapter-NNN.mp4
--concurrency  max parallel tasks for independent stages (keyframes, finishing)
--approve      confirm you reviewed the keyframes and accept the cost of paid animation
--dry-run      print the provider cost estimate only
Providers are chosen in config/providers.yaml. The defaults are free local ones (an animatic, not AI imagery).`;

export interface RenderCommandDeps {
  env?: Record<string, string | undefined>;
  /** Test hooks. */
  media?: Media;
  image?: ImageProvider;
  video?: VideoProvider;
  sleep?: (ms: number) => Promise<void>;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      chapter: { type: "string" },
      concurrency: { type: "string" },
      approve: { type: "boolean" },
      "dry-run": { type: "boolean" },
      providers: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

const money = (c: { amount: number | null; currency: string }): string =>
  c.amount === null ? "unknown (set prices in config/providers.yaml)" : `${c.amount.toFixed(2)} ${c.currency}`;

/** `film render` and `film assemble`. Returns the process exit code. */
export async function renderCommand(
  argv: string[],
  out: (line: string) => void,
  mode: "render" | "assemble",
  deps: RenderCommandDeps = {},
): Promise<number> {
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
  if (!existsSync(filmPath)) {
    out(`Cannot find ${filmPath}. Pass the path to your film.yaml.\n\n${USAGE}`);
    return 1;
  }

  try {
    const film = loadFilmConfig(filmPath);
    const root = args.values.dir ?? join("projects", slugify(film.title));
    const shots = loadShots(root);
    if (shots.length === 0) {
      out(`No shot list found in ${join(root, "shots")}. Run film plan first (or pass --dir).`);
      return 1;
    }

    const chapterRaw = args.values.chapter;
    const chapter = chapterRaw !== undefined ? Number(chapterRaw) : undefined;
    if (chapter !== undefined && (!Number.isInteger(chapter) || chapter < 1)) {
      out("--chapter must be a positive integer (1, 2, …).");
      return 1;
    }

    const concRaw = args.values.concurrency;
    const concurrency = concRaw !== undefined ? Number(concRaw) : undefined;
    if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1)) {
      out("--concurrency must be a positive integer.");
      return 1;
    }

    const cfg = loadProvidersConfig(args.values.providers);
    const ctx = { env: deps.env ?? process.env };
    const image = deps.image ?? createImageProvider(cfg, ctx);
    const video = deps.video ?? createVideoProvider(cfg, ctx);

    if (args.values["dry-run"]) {
      const targetShots = chapter !== undefined ? shotsInChapter(shots, chapter) : shots;
      const size = frameSize(film.look.aspect, film.render?.width ?? 1280);
      const e = estimateRender(targetShots, image, video, size, film.render?.fps ?? 24);
      out(
        [
          `Render dry run: ${film.title}${chapter !== undefined ? ` (chapter ${chapter})` : ""}`,
          `${e.shots} shots, ${e.seconds}s of footage, ${size.width}x${size.height}`,
          `keyframes via ${image.name}: ${money(e.images)}`,
          `animation via ${video.name}: ${money(e.video)}`,
          `total provider cost: ${money(e.total)}`,
          "No calls were made.",
        ].join("\n"),
      );
      return 0;
    }

    if (!deps.media) ensureFfmpeg();
    const result = await runRender({
      root,
      film,
      image,
      video,
      media: deps.media ?? ffmpegMedia,
      approved: args.values.approve === true,
      ...(chapter !== undefined ? { chapter } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(mode === "assemble" ? { stages: ["finishing" as const, "qc_assemble" as const] } : {}),
      log: out,
      ...(deps.sleep ? { queue: { sleep: deps.sleep } } : {}),
    });

    if (result.status === "complete") {
      out(`\nDone: ${result.final} (${result.clips} clips${result.durationSec ? `, ${result.durationSec.toFixed(1)}s` : ""}).`);
      return 0;
    }
    if (result.status === "awaiting_approval") {
      out(
        `\nKeyframes are ready (${result.keyframes}). Paid animation is next, so approval is needed first.\n` +
          `Estimated animation cost: ${money(result.estimate.video)} for ${result.estimate.seconds}s of video.\n${result.next}`,
      );
      return 2;
    }
    if (result.status === "failed") out(`\nFailed tasks: ${result.failed.join(", ")}\n${result.next}`);
    else out(`\nStopped (${result.status}): ${result.reason}\n${result.next}`);
    return 1;
  } catch (err) {
    out(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
