import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { FinishLook, Media, ProbeInfo } from "../local-tools/ffmpeg.js";
import type { FilmConfig } from "../pipeline/config.js";
import { runPlan } from "../pipeline/plan.js";
import type { Cost } from "../pipeline/render.js";
import type { ImageProvider, ImageRequest, VideoProvider, VideoRequest } from "../providers/index.js";
import { FakeClient, testBudgets, testFilm, testModels } from "./fake-client.js";

const touch = (path: string, text = "x"): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

export class FakeMedia implements Media {
  readonly lastFrames: { video: string; out: string }[] = [];
  readonly finished: { input: string; output: string; look: FinishLook }[] = [];
  readonly concats: { inputs: string[]; output: string }[] = [];
  readonly audioMixes: { video: string; audio: string; output: string }[] = [];

  async probe(): Promise<ProbeInfo> {
    return { duration: 60, width: 1280, height: 536, fps: 24 };
  }
  async extractLastFrame(video: string, out: string): Promise<void> {
    this.lastFrames.push({ video, out });
    touch(out, "frame");
  }
  async finishClip(input: string, output: string, look: FinishLook): Promise<void> {
    this.finished.push({ input, output, look });
    touch(output, "finished");
  }
  async concat(inputs: string[], output: string): Promise<void> {
    this.concats.push({ inputs, output });
    touch(output, "final");
  }
  async mixAudio(video: string, audio: string, output: string): Promise<void> {
    this.audioMixes.push({ video, audio, output });
    touch(output, "mixed");
  }
}

export class FakeImage implements ImageProvider {
  readonly name = "fake-image";
  readonly requests: ImageRequest[] = [];
  failOn?: (n: number) => Error | undefined;
  readonly paid: boolean;
  private readonly price: number | null;
  constructor(paid = false, price: number | null = 0) {
    this.paid = paid;
    this.price = price;
  }
  async generate(req: ImageRequest) {
    this.requests.push(req);
    const err = this.failOn?.(this.requests.length);
    if (err) throw err;
    touch(req.outPath, "png");
    return { path: req.outPath };
  }
  async status() {
    return "done" as const;
  }
  estimateCost(): Cost {
    return { amount: this.price, currency: "USD" };
  }
  limits() {
    return {};
  }
}

export class FakeVideo implements VideoProvider {
  readonly name = "fake-video";
  readonly requests: VideoRequest[] = [];
  failOn?: (n: number) => Error | undefined;
  readonly paid: boolean;
  private readonly pricePerSecond: number | null;
  constructor(paid = false, pricePerSecond: number | null = 0) {
    this.paid = paid;
    this.pricePerSecond = pricePerSecond;
  }
  async generate(req: VideoRequest) {
    this.requests.push(req);
    const err = this.failOn?.(this.requests.length);
    if (err) throw err;
    touch(req.outPath, "mp4");
    return { path: req.outPath, durationSec: req.durationSec };
  }
  async status() {
    return "done" as const;
  }
  estimateCost(req: VideoRequest): Cost {
    return { amount: this.pricePerSecond === null ? null : this.pricePerSecond * req.durationSec, currency: "USD" };
  }
  limits() {
    return {};
  }
}

/** Run the writing stages with the scripted model so there is a real shot list to render. */
export async function plannedProject(root: string, minutes = 1): Promise<FilmConfig> {
  const film = testFilm(minutes);
  const result = await runPlan({
    root,
    film,
    models: testModels(),
    budgets: testBudgets(),
    client: new FakeClient(),
    queue: { sleep: async () => {} },
  });
  if (result.status !== "complete") throw new Error(`test project planning failed: ${JSON.stringify(result)}`);
  return film;
}
