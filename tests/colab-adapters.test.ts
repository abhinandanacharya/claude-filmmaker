import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RateLimitError } from "../pipeline/errors.js";
import { LocalHttpClient } from "../pipeline/local-llm-client.js";
import { createImageProvider, createVideoProvider, loadProvidersConfig } from "../providers/index.js";
import { createHttpImage } from "../providers/image/http-image.js";
import { createHttpVideo } from "../providers/video/http-video.js";
import { tmpRoot } from "./helpers.js";

describe("LocalHttpClient", () => {
  it("sends prompt JSON and returns text + token counts", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ text: "hello", inputTokens: 12, outputTokens: 5 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const client = new LocalHttpClient("http://127.0.0.1:8787/llm", fakeFetch);
    const res = await client.complete({ model: "qwen", system: "sys", user: "usr", maxTokens: 100 });
    expect(res).toEqual({ text: "hello", inputTokens: 12, outputTokens: 5 });
  });

  it("maps HTTP 429 to RateLimitError", async () => {
    const fakeFetch: typeof fetch = async () => new Response("busy", { status: 429 });
    const client = new LocalHttpClient("http://127.0.0.1:8787/llm", fakeFetch);
    await expect(client.complete({ model: "qwen", system: "s", user: "u", maxTokens: 10 })).rejects.toBeInstanceOf(
      RateLimitError,
    );
  });
});

describe("http-image and http-video providers", () => {
  it("createHttpImage writes PNG bytes from binary response", async () => {
    const dir = tmpRoot();
    const outPath = join(dir, "frame.png");
    const fakeFetch: typeof fetch = async () =>
      new Response(Buffer.from("PNGDATA"), { status: 200, headers: { "content-type": "image/png" } });
    const img = createHttpImage({ url: "http://127.0.0.1:8787/image", fetchImpl: fakeFetch });
    expect(img.paid).toBe(false);
    await img.generate({ prompt: "test", width: 512, height: 512, outPath });
    expect(readFileSync(outPath, "utf8")).toBe("PNGDATA");
  });

  it("createHttpVideo writes MP4 bytes from JSON base64 response", async () => {
    const dir = tmpRoot();
    const inImg = join(dir, "in.png");
    const outPath = join(dir, "clip.mp4");
    writeFileSync(inImg, "PNG");
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ video_base64: Buffer.from("MP4DATA").toString("base64") }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const vid = createHttpVideo({ url: "http://127.0.0.1:8787/video", fetchImpl: fakeFetch });
    expect(vid.paid).toBe(false);
    const res = await vid.generate({
      imagePath: inImg,
      prompt: "pan",
      durationSec: 4,
      width: 512,
      height: 512,
      fps: 24,
      outPath,
    });
    expect(res.durationSec).toBe(4);
    expect(readFileSync(outPath, "utf8")).toBe("MP4DATA");
  });

  it("loads config/colab-providers.yaml via provider factory", () => {
    const cfg = loadProvidersConfig("config/colab-providers.yaml");
    const img = createImageProvider(cfg, { env: {} });
    const vid = createVideoProvider(cfg, { env: {} });
    expect(img.name).toBe("http-image");
    expect(vid.name).toBe("http-video");
  });
});
