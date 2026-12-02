import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { runFfmpeg } from "../../local-tools/ffmpeg.js";
import type { ImageProvider, ImageRequest, ImageResult } from "../types.js";

const safeText = (s: string): string => s.replace(/[^A-Za-z0-9 .,-]/g, "").slice(0, 70).trim();

function pickColour(req: ImageRequest): string {
  const palette = req.palette?.length ? req.palette : ["#0b3c49"];
  let h = 0;
  for (const c of req.label ?? req.prompt) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (palette[h % palette.length] ?? "#0b3c49").replace("#", "0x");
}

/**
 * Free placeholder keyframes: a palette-coloured, vignetted card with the shot
 * label. Not AI imagery. It lets the full pipeline run (and be tested) at zero cost.
 */
export function createLocalCard(): ImageProvider {
  return {
    name: "local-card",
    paid: false,
    async generate(req: ImageRequest): Promise<ImageResult> {
      mkdirSync(dirname(req.outPath), { recursive: true });
      const base = `color=c=${pickColour(req)}:s=${req.width}x${req.height}:d=1,vignette=angle=PI/3`;
      const text = safeText(req.label ?? "");
      const size = Math.max(14, Math.round(req.height / 18));
      const withText = text
        ? `${base},drawtext=text='${text}':fontcolor=white@0.85:fontsize=${size}:x=(w-text_w)/2:y=(h-text_h)/2`
        : base;
      try {
        await runFfmpeg(["-f", "lavfi", "-i", withText, "-frames:v", "1", req.outPath]);
      } catch {
        // drawtext needs a usable font on some systems; fall back to a plain card
        await runFfmpeg(["-f", "lavfi", "-i", base, "-frames:v", "1", req.outPath]);
      }
      return { path: req.outPath };
    },
    async status() {
      return "done";
    },
    estimateCost: () => ({ amount: 0, currency: "USD" }),
    limits: () => ({ concurrency: 2 }),
  };
}
