import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { runFfmpeg } from "../../local-tools/ffmpeg.js";
import type { AudioProvider, AudioRequest, AudioResult } from "./types.js";

/**
 * Free local audio stub: generates a silent audio track of the requested length.
 * Does not synthesise speech or music. Use it to test the full pipeline at zero cost.
 */
export function createLocalSilence(): AudioProvider {
  return {
    name: "local-silence",
    paid: false,
    async generate(req: AudioRequest): Promise<AudioResult> {
      mkdirSync(dirname(req.outPath), { recursive: true });
      // Generate a silent audio file (stereo, 48 kHz) exactly as long as the video.
      await runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        `anullsrc=channel_layout=stereo:sample_rate=48000`,
        "-t",
        String(req.durationSec),
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        req.outPath,
      ]);
      return { path: req.outPath, durationSec: req.durationSec };
    },
    estimateCost: () => ({ amount: 0, currency: "USD" }),
    limits: () => ({ concurrency: 2 }),
  };
}
