import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const FFMPEG_HINT =
  "ffmpeg was not found on your PATH. Install it: Ubuntu/Debian `sudo apt install ffmpeg`, " +
  "macOS `brew install ffmpeg`, Windows `winget install ffmpeg`. Then run the command again.";

export function hasFfmpeg(): boolean {
  return (
    spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0 &&
    spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0
  );
}

export function ensureFfmpeg(): void {
  if (!hasFfmpeg()) throw new Error(FFMPEG_HINT);
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e: NodeJS.ErrnoException) =>
      reject(new Error(e.code === "ENOENT" ? FFMPEG_HINT : `${cmd} failed to start: ${e.message}`)),
    );
    child.on("close", (code) =>
      code === 0 ? resolvePromise(out) : reject(new Error(`${cmd} exited with code ${code}: ${err.trim().slice(-400)}`)),
    );
  });
}

export const runFfmpeg = async (args: string[]): Promise<void> => {
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
};

export interface ProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
}

export async function probe(path: string): Promise<ProbeInfo> {
  const json = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,r_frame_rate:format=duration",
    "-of",
    "json",
    path,
  ]);
  const data = JSON.parse(json) as {
    streams?: { width?: number; height?: number; r_frame_rate?: string }[];
    format?: { duration?: string };
  };
  const s = data.streams?.[0];
  if (!s?.width || !s.height) throw new Error(`no video stream in ${path}`);
  const [num, den] = (s.r_frame_rate ?? "0/1").split("/").map(Number);
  return {
    duration: Number(data.format?.duration ?? 0),
    width: s.width,
    height: s.height,
    fps: den ? (num ?? 0) / den : 0,
  };
}

/** Frame size for an aspect string like "2.39:1" at a given width (even numbers only). */
export function frameSize(aspect: string, width: number): { width: number; height: number } {
  const [a, b] = aspect.split(":").map(Number);
  const ratio = a && b ? a / b : 16 / 9;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(width), height: even(width / ratio) };
}

/** ffmpeg filter for a named grade, or `lut:<file.cube>` for a LUT. */
export function gradeFilter(grade: string): string {
  const g = grade.trim().toLowerCase();
  if (g.startsWith("lut:")) {
    const file = grade.trim().slice(4).replace(/\\/g, "/").replace(/[':]/g, "\\$&");
    return `lut3d=file=${file}`;
  }
  if (g.includes("teal"))
    return "colorbalance=rs=-0.08:gs=-0.02:bs=0.10:rm=0.06:bm=-0.06:rh=0.10:gh=0.03:bh=-0.10,eq=contrast=1.06:saturation=1.10";
  if (g.includes("noir") || g.includes("mono") || g.includes("black")) return "hue=s=0,eq=contrast=1.20";
  if (g.includes("warm")) return "colorbalance=rm=0.08:bm=-0.08:rh=0.06:bh=-0.06,eq=saturation=1.05";
  if (g.includes("bleach")) return "eq=saturation=0.7:contrast=1.15";
  return "eq=contrast=1.03";
}

/** ffmpeg filter for film grain, or "" for none. */
export function grainFilter(grain: string): string {
  const g = grain.trim().toLowerCase();
  if (g === "" || g === "none") return "";
  const strength = g.includes("8mm") ? 28 : g.includes("16mm") ? 20 : g.includes("35mm") ? 12 : g.includes("65mm") ? 6 : 8;
  return `noise=alls=${strength}:allf=t+u`;
}

export interface FinishLook {
  width: number;
  height: number;
  fps: number;
  grade: string;
  grain: string;
}

/** Everything the pipeline needs from ffmpeg, behind one interface so tests can swap it. */
export interface Media {
  probe(path: string): Promise<ProbeInfo>;
  extractLastFrame(video: string, out: string): Promise<void>;
  finishClip(input: string, output: string, look: FinishLook): Promise<void>;
  concat(inputs: string[], output: string): Promise<void>;
  /** Mix an audio track into a silent video, producing a new file. */
  mixAudio(videoPath: string, audioPath: string, output: string): Promise<void>;
}

export const ffmpegMedia: Media = {
  probe,

  async extractLastFrame(video, out) {
    mkdirSync(dirname(out), { recursive: true });
    await runFfmpeg(["-sseof", "-0.1", "-i", video, "-update", "1", "-frames:v", "1", out]);
  },

  /** Upscale/crop to the target frame, grade, add grain, normalise fps and codec. Audio is dropped (Phase 5). */
  async finishClip(input, output, look) {
    mkdirSync(dirname(output), { recursive: true });
    const filters = [
      `scale=${look.width}:${look.height}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${look.width}:${look.height}`,
      gradeFilter(look.grade),
      grainFilter(look.grain),
      "format=yuv420p",
    ].filter(Boolean);
    await runFfmpeg([
      "-i",
      input,
      "-vf",
      filters.join(","),
      "-r",
      String(look.fps),
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      output,
    ]);
  },

  /** Join clips that share codec, size and fps (finishClip guarantees this) without re-encoding. */
  async concat(inputs, output) {
    if (inputs.length === 0) throw new Error("nothing to concatenate");
    mkdirSync(dirname(output), { recursive: true });
    const dir = mkdtempSync(join(tmpdir(), "film-concat-"));
    try {
      const list = join(dir, "list.txt");
      writeFileSync(list, inputs.map((f) => `file '${resolve(f).replace(/'/g, "'\\''")}'`).join("\n") + "\n");
      await runFfmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", output]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },

  /** Mix an external audio track into the video; trims/pads audio to match video duration. */
  async mixAudio(videoPath, audioPath, output) {
    mkdirSync(dirname(output), { recursive: true });
    await runFfmpeg([
      "-i", videoPath,
      "-i", audioPath,
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "192k",
      "-shortest",
      "-movflags", "+faststart",
      output,
    ]);
  },
};
