import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { RateLimitError } from "../../pipeline/errors.js";
import type { VideoProvider, VideoRequest, VideoResult } from "../types.js";

export interface HttpVideoOptions {
  /** Full /video endpoint URL for a local/Colab video server. */
  url: string;
  fetchImpl?: typeof fetch;
}

/**
 * Self-hosted HTTP video provider (e.g. Stable Video Diffusion or GPU ffmpeg in Colab/Jupyter).
 * Expects POST JSON `{ image_base64, prompt, durationSec, width, height, fps }` and returns
 * raw MP4 bytes or JSON `{ video_base64 }`.
 */
export function createHttpVideo(opts: HttpVideoOptions): VideoProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    name: "http-video",
    paid: false,
    async generate(req: VideoRequest): Promise<VideoResult> {
      const imageBase64 = readFileSync(req.imagePath).toString("base64");
      const res = await fetchImpl(opts.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          image_base64: imageBase64,
          prompt: req.prompt,
          durationSec: req.durationSec,
          width: req.width,
          height: req.height,
          fps: req.fps,
        }),
      });
      if (res.status === 429) throw new RateLimitError("http-video rate-limited (429)");
      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(`http-video failed (${res.status}): ${msg.slice(0, 300)}`);
      }

      mkdirSync(dirname(req.outPath), { recursive: true });
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const json = (await res.json()) as { video_base64?: string };
        if (!json.video_base64) throw new Error("http-video JSON response missing video_base64");
        writeFileSync(req.outPath, Buffer.from(json.video_base64, "base64"));
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        writeFileSync(req.outPath, buf);
      }
      return { path: req.outPath, durationSec: req.durationSec };
    },
    async status() {
      return "done";
    },
    estimateCost: () => ({ amount: 0, currency: "USD" }),
    limits: () => ({ concurrency: 1 }),
  };
}
