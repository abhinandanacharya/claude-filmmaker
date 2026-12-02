import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { runFfmpeg } from "../../local-tools/ffmpeg.js";
import type { VideoProvider, VideoRequest, VideoResult } from "../types.js";

type Move = "in" | "out" | "left" | "right";

/** Pick a camera move from the motion prompt. */
export function chooseMove(prompt: string): Move {
  const p = prompt.toLowerCase();
  if (/dolly[- ]out|pull(ing)? (back|out)|zoom(ing)? out/.test(p)) return "out";
  if (/pan(s|ning)? left|track(s|ing)? left/.test(p)) return "left";
  if (/pan(s|ning)? right|track(s|ing)? right|\btrack/.test(p)) return "right";
  return "in";
}

function zoompan(move: Move, frames: number, w: number, h: number, fps: number): string {
  const step = (0.12 / frames).toFixed(6);
  const centre = "x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'";
  const common = `d=${frames}:s=${w}x${h}:fps=${fps}`;
  if (move === "out") return `zoompan=z='if(eq(on,1),1.12,max(zoom-${step},1.0))':${centre}:${common}`;
  if (move === "left" || move === "right") {
    const x = move === "right" ? `(iw-iw/zoom)*on/${frames}` : `(iw-iw/zoom)*(1-on/${frames})`;
    return `zoompan=z='1.12':x='${x}':y='ih/2-(ih/zoom/2)':${common}`;
  }
  return `zoompan=z='min(zoom+${step},1.12)':${centre}:${common}`;
}

/**
 * Free "animatic" video provider: a slow camera move over the keyframe with ffmpeg.
 * It does not animate the scene. Use it to test the pipeline and to preview pacing.
 */
export function createLocalKenBurns(): VideoProvider {
  return {
    name: "local-kenburns",
    paid: false,
    async generate(req: VideoRequest): Promise<VideoResult> {
      mkdirSync(dirname(req.outPath), { recursive: true });
      const frames = Math.max(1, Math.round(req.durationSec * req.fps));
      const filters = [
        `scale=${req.width * 2}:${req.height * 2}:force_original_aspect_ratio=increase`,
        `crop=${req.width * 2}:${req.height * 2}`,
        zoompan(chooseMove(req.prompt), frames, req.width, req.height, req.fps),
        "format=yuv420p",
      ].join(",");
      await runFfmpeg([
        "-i",
        req.imagePath,
        "-vf",
        filters,
        "-frames:v",
        String(frames),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-an",
        req.outPath,
      ]);
      return { path: req.outPath, durationSec: req.durationSec };
    },
    async status() {
      return "done";
    },
    estimateCost: () => ({ amount: 0, currency: "USD" }),
    limits: () => ({ concurrency: 2 }),
  };
}
