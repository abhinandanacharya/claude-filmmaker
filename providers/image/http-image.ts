import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { RateLimitError } from "../../pipeline/errors.js";
import type { ImageProvider, ImageRequest, ImageResult } from "../types.js";

export interface HttpImageOptions {
  /** Base URL (or full /image endpoint) for a local/Colab image server. */
  url: string;
  fetchImpl?: typeof fetch;
}

/**
 * Self-hosted HTTP image provider (e.g. SDXL-Turbo running in a Google Colab / Jupyter notebook).
 * Expects POST JSON `{ prompt, width, height, label?, palette? }` and returns raw PNG bytes
 * or JSON `{ image_base64 }`.
 */
export function createHttpImage(opts: HttpImageOptions): ImageProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    name: "http-image",
    paid: false,
    async generate(req: ImageRequest): Promise<ImageResult> {
      const res = await fetchImpl(opts.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: req.prompt,
          width: req.width,
          height: req.height,
          ...(req.label ? { label: req.label } : {}),
          ...(req.palette ? { palette: req.palette } : {}),
        }),
      });
      if (res.status === 429) throw new RateLimitError("http-image rate-limited (429)");
      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(`http-image failed (${res.status}): ${msg.slice(0, 300)}`);
      }

      mkdirSync(dirname(req.outPath), { recursive: true });
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const json = (await res.json()) as { image_base64?: string };
        if (!json.image_base64) throw new Error("http-image JSON response missing image_base64");
        writeFileSync(req.outPath, Buffer.from(json.image_base64, "base64"));
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        writeFileSync(req.outPath, buf);
      }
      return { path: req.outPath };
    },
    async status() {
      return "done";
    },
    estimateCost: () => ({ amount: 0, currency: "USD" }),
    limits: () => ({ concurrency: 1 }),
  };
}
