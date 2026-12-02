import { RunwayClient, imageToDataUri, nearestRatio, statusOf } from "../runway/client.js";
import type { ImageProvider, ImageRequest, ImageResult } from "../types.js";

export interface RunwayImageOptions {
  client: RunwayClient;
  model: string;
  ratios: string[];
  creditsPerImage: number | null;
  usdPerCredit: number;
}

/** Text-to-image via POST /v1/text_to_image, with optional tagged reference images (@ref_1 ...). */
export function createRunwayImage(o: RunwayImageOptions): ImageProvider {
  return {
    name: "runway-image",
    paid: true,
    async generate(req: ImageRequest): Promise<ImageResult> {
      const refs = (req.referenceImages ?? []).slice(0, 3);
      const tags = refs.map((_, i) => `ref_${i + 1}`);
      const prompt = tags.length ? `${req.prompt} Keep the look of ${tags.map((t) => `@${t}`).join(" and ")}.` : req.prompt;
      const { id } = await o.client.createTask("/v1/text_to_image", {
        model: o.model,
        promptText: prompt.slice(0, 1000),
        ratio: nearestRatio(req.width, req.height, o.ratios),
        ...(refs.length ? { referenceImages: refs.map((p, i) => ({ uri: imageToDataUri(p), tag: tags[i] })) } : {}),
      });
      const task = await o.client.waitForTask(id);
      const url = task.output?.[0];
      if (!url) throw new Error(`Runway task ${id} succeeded but returned no output`);
      await o.client.download(url, req.outPath);
      return { path: req.outPath };
    },
    async status(jobId) {
      return statusOf((await o.client.getTask(jobId)).status);
    },
    estimateCost() {
      if (o.creditsPerImage === null) return { amount: null, currency: "USD" };
      return { amount: o.creditsPerImage * o.usdPerCredit, currency: "USD" };
    },
    limits: () => ({ concurrency: 1 }),
  };
}
