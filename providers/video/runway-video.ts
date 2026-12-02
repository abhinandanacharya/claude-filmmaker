import { RunwayClient, imageToDataUri, nearestRatio, statusOf } from "../runway/client.js";
import type { VideoProvider, VideoRequest, VideoResult } from "../types.js";

export interface RunwayVideoOptions {
  client: RunwayClient;
  /** From config/providers.yaml (model names change; verify in the Runway docs). */
  model: string;
  ratios: string[];
  minSeconds: number;
  maxSeconds: number;
  creditsPerSecond: number | null;
  usdPerCredit: number;
}

/** Image-to-video via POST /v1/image_to_video (first-frame keyframe, text prompt). */
export function createRunwayVideo(o: RunwayVideoOptions): VideoProvider {
  const clampSeconds = (s: number) => Math.min(o.maxSeconds, Math.max(o.minSeconds, Math.round(s)));
  return {
    name: "runway-video",
    paid: true,
    async generate(req: VideoRequest): Promise<VideoResult> {
      const durationSec = clampSeconds(req.durationSec);
      const { id } = await o.client.createTask("/v1/image_to_video", {
        model: o.model,
        promptImage: [{ uri: imageToDataUri(req.imagePath), position: "first" }],
        promptText: req.prompt.slice(0, 1000) || "Subtle natural camera movement.",
        ratio: nearestRatio(req.width, req.height, o.ratios),
        duration: durationSec,
      });
      const task = await o.client.waitForTask(id);
      const url = task.output?.[0];
      if (!url) throw new Error(`Runway task ${id} succeeded but returned no output`);
      await o.client.download(url, req.outPath);
      return { path: req.outPath, durationSec };
    },
    async status(jobId) {
      return statusOf((await o.client.getTask(jobId)).status);
    },
    estimateCost(req) {
      if (o.creditsPerSecond === null) return { amount: null, currency: "USD" };
      return { amount: clampSeconds(req.durationSec) * o.creditsPerSecond * o.usdPerCredit, currency: "USD" };
    },
    limits: () => ({ maxClipSeconds: o.maxSeconds, concurrency: 1 }),
  };
}
