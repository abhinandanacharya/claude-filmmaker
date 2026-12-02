import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RateLimitError } from "../pipeline/errors.js";
import { createRunwayImage } from "../providers/image/runway-image.js";
import {
  RUNWAY_API_VERSION,
  RunwayClient,
  RunwayTaskFailedError,
  imageToDataUri,
  nearestRatio,
  statusOf,
} from "../providers/runway/client.js";
import { createRunwayVideo } from "../providers/video/runway-video.js";
import { tmpRoot } from "./helpers.js";

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

type Reply = Response | ((seen: Seen) => Response);

/** Fake fetch: replies are consumed in order per "METHOD url-substring" route. */
function fakeRunway(routes: Record<string, Reply[]>) {
  const seen: Seen[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const entry: Seen = {
      method,
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}),
    };
    seen.push(entry);
    const key = Object.keys(routes).find((k) => `${method} ${url}`.includes(k));
    const reply = key ? routes[key]?.shift() : undefined;
    if (!reply) return new Response("no fake route", { status: 599 });
    return typeof reply === "function" ? reply(entry) : reply;
  }) as unknown as typeof fetch;
  return { fetchFn, seen };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function keyframe(): string {
  const p = join(tmpRoot(), "kf.png");
  writeFileSync(p, "PNGDATA");
  return p;
}

function videoProvider(fetchFn: typeof fetch, sleeps: number[] = [], over: { creditsPerSecond?: number | null } = {}) {
  const client = new RunwayClient("rw-secret-key", { fetch: fetchFn, sleep: async (ms) => void sleeps.push(ms) });
  return createRunwayVideo({
    client,
    model: "gen4.5",
    ratios: ["1280:720", "720:1280", "1104:832", "960:960", "832:1104", "1584:672"],
    minSeconds: 2,
    maxSeconds: 10,
    creditsPerSecond: over.creditsPerSecond ?? null,
    usdPerCredit: 0.01,
  });
}

const vreq = (over: Partial<Parameters<ReturnType<typeof videoProvider>["generate"]>[0]> = {}) => ({
  imagePath: keyframe(),
  prompt: "slow dolly in",
  durationSec: 6,
  width: 1280,
  height: 720,
  fps: 24,
  outPath: join(tmpRoot(), "out", "clip.mp4"),
  ...over,
});

describe("Runway video adapter", () => {
  it("creates a task, polls until it succeeds, and downloads the clip", async () => {
    const sleeps: number[] = [];
    const { fetchFn, seen } = fakeRunway({
      "POST https://api.dev.runwayml.com/v1/image_to_video": [json({ id: "task-1", estimatedCost: { credits: 72 } })],
      "GET https://api.dev.runwayml.com/v1/tasks/task-1": [
        json({ id: "task-1", status: "PENDING" }),
        json({ id: "task-1", status: "THROTTLED" }),
        json({ id: "task-1", status: "RUNNING", progress: 0.4 }),
        json({ id: "task-1", status: "SUCCEEDED", output: ["https://cdn.example/clip.mp4"] }),
      ],
      "GET https://cdn.example/clip.mp4": [new Response("VIDEOBYTES")],
    });
    const req = vreq();
    const result = await videoProvider(fetchFn, sleeps).generate(req);

    expect(result).toEqual({ path: req.outPath, durationSec: 6 });
    expect(readFileSync(req.outPath, "utf8")).toBe("VIDEOBYTES");
    expect(sleeps).toEqual([5000, 5000, 5000]); // never polls faster than every 5 s

    const create = seen[0]!;
    expect(create.headers.authorization).toBe("Bearer rw-secret-key");
    expect(create.headers["x-runway-version"]).toBe(RUNWAY_API_VERSION);
    expect(create.body).toMatchObject({ model: "gen4.5", ratio: "1280:720", duration: 6, promptText: "slow dolly in" });
    const image = (create.body?.promptImage as { uri: string; position: string }[])[0]!;
    expect(image.position).toBe("first");
    expect(image.uri.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("clamps the duration into the model's supported range and picks the nearest ratio", async () => {
    const mk = () =>
      fakeRunway({
        "POST https://api.dev.runwayml.com/v1/image_to_video": [json({ id: "t" })],
        "GET https://api.dev.runwayml.com/v1/tasks/t": [json({ id: "t", status: "SUCCEEDED", output: ["https://cdn.example/c.mp4"] })],
        "GET https://cdn.example/c.mp4": [new Response("v")],
      });
    const long = mk();
    const r1 = await videoProvider(long.fetchFn).generate(vreq({ durationSec: 15, width: 720, height: 1280 }));
    expect(r1.durationSec).toBe(10);
    expect(long.seen[0]?.body).toMatchObject({ duration: 10, ratio: "720:1280" });
    const short = mk();
    await videoProvider(short.fetchFn).generate(vreq({ durationSec: 0.4, width: 1280, height: 536 }));
    expect(short.seen[0]?.body).toMatchObject({ duration: 2, ratio: "1584:672" });
  });

  it("raises a task error with the failure reason when generation fails", async () => {
    const { fetchFn } = fakeRunway({
      "POST https://api.dev.runwayml.com/v1/image_to_video": [json({ id: "t" })],
      "GET https://api.dev.runwayml.com/v1/tasks/t": [
        json({ id: "t", status: "FAILED", failure: "content moderation", failureCode: "SAFETY.INPUT" }),
      ],
    });
    const err = (await videoProvider(fetchFn).generate(vreq()).catch((e: unknown) => e)) as RunwayTaskFailedError;
    expect(err).toBeInstanceOf(RunwayTaskFailedError);
    expect(err.message).toContain("content moderation");
    expect(err.failureCode).toBe("SAFETY.INPUT");
  });

  it("gives up waiting after the timeout instead of polling forever", async () => {
    const { fetchFn } = fakeRunway({
      "POST https://api.dev.runwayml.com/v1/image_to_video": [json({ id: "t" })],
      "GET https://api.dev.runwayml.com/v1/tasks/t": Array.from({ length: 5 }, () => json({ id: "t", status: "RUNNING" })),
    });
    const client = new RunwayClient("k", { fetch: fetchFn, sleep: async () => {}, timeoutMs: 10_000 });
    const provider = createRunwayVideo({
      client,
      model: "gen4.5",
      ratios: ["1280:720"],
      minSeconds: 2,
      maxSeconds: 10,
      creditsPerSecond: null,
      usdPerCredit: 0.01,
    });
    await expect(provider.generate(vreq())).rejects.toThrow(/did not finish/);
  });

  it("maps 429 to RateLimitError with retry-after, and other errors to plain errors without the key", async () => {
    const limited = fakeRunway({
      "POST https://api.dev.runwayml.com/v1/image_to_video": [
        new Response("slow down", { status: 429, headers: { "retry-after": "20" } }),
      ],
    });
    const err = await videoProvider(limited.fetchFn).generate(vreq()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterMs).toBe(20_000);

    const bad = fakeRunway({
      "POST https://api.dev.runwayml.com/v1/image_to_video": [new Response('{"error":"invalid ratio"}', { status: 400 })],
    });
    const e2 = (await videoProvider(bad.fetchFn).generate(vreq()).catch((e: unknown) => e)) as Error;
    expect(e2).not.toBeInstanceOf(RateLimitError);
    expect(e2.message).toContain("400");
    expect(e2.message).not.toContain("rw-secret-key");
  });

  it("estimates cost from configured credits, or reports unknown", () => {
    const { fetchFn } = fakeRunway({});
    expect(videoProvider(fetchFn).estimateCost(vreq())).toEqual({ amount: null, currency: "USD" });
    const priced = videoProvider(fetchFn, [], { creditsPerSecond: 12 });
    expect(priced.estimateCost(vreq({ durationSec: 6 })).amount).toBeCloseTo(0.72, 10); // 6 s * 12 credits * $0.01
    expect(priced.limits()).toMatchObject({ maxClipSeconds: 10 });
    expect(priced.paid).toBe(true);
  });
});

describe("Runway image adapter", () => {
  it("generates a keyframe with tagged reference images and downloads it", async () => {
    const { fetchFn, seen } = fakeRunway({
      "POST https://api.dev.runwayml.com/v1/text_to_image": [json({ id: "img-1" })],
      "GET https://api.dev.runwayml.com/v1/tasks/img-1": [json({ id: "img-1", status: "SUCCEEDED", output: ["https://cdn.example/i.png"] })],
      "GET https://cdn.example/i.png": [new Response("IMG")],
    });
    const client = new RunwayClient("k", { fetch: fetchFn, sleep: async () => {} });
    const provider = createRunwayImage({
      client,
      model: "gen4_image",
      ratios: ["1920:1080", "1360:768", "1024:1024"],
      creditsPerImage: 5,
      usdPerCredit: 0.01,
    });
    const out = join(tmpRoot(), "kf.png");
    await provider.generate({ prompt: "Mara at the window", width: 1280, height: 536, outPath: out, referenceImages: [keyframe()] });

    expect(readFileSync(out, "utf8")).toBe("IMG");
    const body = seen[0]!.body!;
    expect(body).toMatchObject({ model: "gen4_image", ratio: "1920:1080" });
    expect(String(body.promptText)).toContain("@ref_1");
    expect((body.referenceImages as { tag: string }[])[0]?.tag).toBe("ref_1");
    expect(provider.estimateCost({ prompt: "", width: 1, height: 1, outPath: "" }).amount).toBeCloseTo(0.05, 10);
  });
});

describe("Runway helpers", () => {
  it("maps task statuses", () => {
    expect(statusOf("SUCCEEDED")).toBe("done");
    expect(statusOf("FAILED")).toBe("failed");
    expect(statusOf("CANCELLED")).toBe("failed");
    expect(statusOf("RUNNING")).toBe("running");
    expect(statusOf("PENDING")).toBe("queued");
    expect(statusOf("THROTTLED")).toBe("queued");
  });
  it("picks the nearest supported ratio by aspect", () => {
    const ratios = ["1280:720", "720:1280", "960:960"];
    expect(nearestRatio(1920, 1080, ratios)).toBe("1280:720");
    expect(nearestRatio(1000, 1000, ratios)).toBe("960:960");
    expect(nearestRatio(1080, 1920, ratios)).toBe("720:1280");
  });
  it("refuses images too large for a data URI", () => {
    const big = join(tmpRoot(), "big.png");
    writeFileSync(big, Buffer.alloc(4_000_000, 1));
    expect(() => imageToDataUri(big)).toThrow(/too large/);
  });
  it("refuses an empty API key", () => {
    expect(() => new RunwayClient("")).toThrow(/empty/);
  });
});
