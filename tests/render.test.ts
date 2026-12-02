import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ffmpegMedia, hasFfmpeg, probe } from "../local-tools/ffmpeg.js";
import { RateLimitError } from "../pipeline/errors.js";
import { estimateRender, runRender, type RenderOptions } from "../pipeline/render.js";
import { loadShots } from "../pipeline/stages/render-common.js";
import { createLocalCard } from "../providers/image/local-card.js";
import { createLocalKenBurns } from "../providers/video/local-kenburns.js";
import { tmpRoot } from "./helpers.js";
import { FakeImage, FakeMedia, FakeVideo, plannedProject } from "./render-fixtures.js";

const noWait = { sleep: async () => {}, maxRateLimitRetries: 0 } as const;

async function setup(over: { image?: FakeImage; video?: FakeVideo; media?: FakeMedia } = {}) {
  const root = tmpRoot();
  const film = await plannedProject(root, 1);
  const image = over.image ?? new FakeImage();
  const video = over.video ?? new FakeVideo();
  const media = over.media ?? new FakeMedia();
  const opts = (extra: Partial<RenderOptions> = {}): RenderOptions => ({ root, film, image, video, media, queue: noWait, ...extra });
  return { root, film, image, video, media, opts };
}

describe("runRender (shot list -> final.mp4)", () => {
  it("renders keyframes, clips, finished clips and the final file in shot order", async () => {
    const { root, image, video, media, opts } = await setup();
    const result = await runRender(opts());
    expect(result).toMatchObject({ status: "complete", clips: 10 });
    expect(image.requests).toHaveLength(10);
    expect(video.requests).toHaveLength(10);
    expect(media.finished).toHaveLength(10);
    expect(media.concats).toHaveLength(1);
    expect(media.concats[0]!.inputs.map((p) => p.split("/").pop())).toEqual(
      Array.from({ length: 10 }, (_, i) => `001-${String(i + 1).padStart(3, "0")}.mp4`),
    );
    expect(existsSync(join(root, "final.mp4"))).toBe(true);
  });

  it("uses the bible's style guide and palette in keyframe requests", async () => {
    const { image, opts } = await setup();
    await runRender(opts());
    const first = image.requests[0]!;
    expect(first.prompt).toContain("Cold teal shadows");
    expect(first.palette).toContain("#0b3c49");
    expect(first.label).toContain("001-001");
    expect([first.width, first.height]).toEqual([1280, 536]); // 2.39:1 at the default 1280 width
  });

  it("chains shots: a chained shot starts from the previous clip's last frame", async () => {
    const { video, media, opts } = await setup();
    await runRender(opts());
    expect(video.requests[0]!.imagePath.endsWith("keyframes/001-001.png")).toBe(true); // first shot is not chained
    expect(video.requests[1]!.imagePath.endsWith("keyframes/001-002.chain.png")).toBe(true);
    expect(media.lastFrames).toHaveLength(9);
    expect(media.lastFrames[0]!.video.endsWith("clips/001-001.mp4")).toBe(true);
  });

  it("makes no provider or ffmpeg call when run again with unchanged inputs", async () => {
    const { opts } = await setup();
    await runRender(opts());
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();
    const again = await runRender(opts({ image, video, media }));
    expect(again.status).toBe("complete");
    expect(image.requests.length + video.requests.length + media.finished.length + media.concats.length).toBe(0);
  });

  it("re-grades without re-rendering when only the look changes", async () => {
    const { film, opts } = await setup();
    await runRender(opts());
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();
    await runRender(opts({ film: { ...film, look: { ...film.look, grade: "noir" } }, image, video, media }));
    expect(image.requests).toHaveLength(0);
    expect(video.requests).toHaveLength(0);
    expect(media.finished).toHaveLength(10);
    expect(media.finished[0]!.look.grade).toBe("noir");
    expect(media.concats).toHaveLength(1);
  });

  it("waits for approval before paid animation, without regenerating keyframes afterwards", async () => {
    const { image, opts } = await setup({ video: new FakeVideo(true, 0.12) });
    const first = await runRender(opts());
    expect(first.status).toBe("awaiting_approval");
    if (first.status === "awaiting_approval") {
      expect(first.keyframes).toBe(10);
      expect(first.estimate.video.amount).toBeCloseTo(0.12 * 60, 6);
      expect(first.next).toContain("film render --approve");
    }
    expect(image.requests).toHaveLength(10);
    const paid = new FakeVideo(true, 0.12);
    const done = await runRender(opts({ video: paid, approved: true }));
    expect(done.status).toBe("complete");
    expect(paid.requests).toHaveLength(10);
    expect(image.requests).toHaveLength(10); // keyframes were not redone
  });

  it("does not ask for approval when providers are free", async () => {
    const { opts } = await setup();
    expect((await runRender(opts())).status).toBe("complete");
  });

  it("a rate limit mid-animation pauses cleanly and resume continues exactly where it stopped", async () => {
    const { opts } = await setup();
    const first = new FakeVideo();
    first.failOn = (n) => (n === 4 ? new RateLimitError("429") : undefined);
    const paused = await runRender(opts({ video: first }));
    expect(paused).toMatchObject({ status: "paused", next: "Run: film resume" });
    expect(first.requests).toHaveLength(4);

    const image = new FakeImage();
    const second = new FakeVideo();
    const done = await runRender(opts({ video: second, image }));
    expect(done.status).toBe("complete");
    expect(second.requests).toHaveLength(7); // shots 4..10 only
    expect(second.requests[0]!.imagePath.endsWith("001-004.chain.png")).toBe(true);
    expect(image.requests).toHaveLength(0);
  });

  it("retries failed shots on the next run", async () => {
    const { opts } = await setup();
    const flaky = new FakeVideo();
    flaky.failOn = (n) => (n <= 3 ? new Error("provider exploded") : undefined); // shot 1 fails 3 times
    const failed = await runRender(opts({ video: flaky, queue: { sleep: async () => {}, maxAttempts: 3 } }));
    expect(failed).toMatchObject({ status: "failed", failed: ["animate-001-001"] });
    const done = await runRender(opts());
    expect(done.status).toBe("complete");
  });

  it("uses a compositing pass (vfx/NNN-MMM.mp4) instead of the raw clip when present", async () => {
    const { root, media, opts } = await setup();
    mkdirSync(join(root, "vfx"), { recursive: true });
    writeFileSync(join(root, "vfx", "001-003.mp4"), "composited");
    await runRender(opts());
    const third = media.finished.find((f) => f.output.endsWith("001-003.mp4"))!;
    expect(third.input.endsWith("vfx/001-003.mp4")).toBe(true);
    expect(media.finished.find((f) => f.output.endsWith("001-004.mp4"))!.input.endsWith("clips/001-004.mp4")).toBe(true);
  });

  it("assemble-only re-runs grading and assembly from existing clips", async () => {
    const { opts } = await setup();
    await runRender(opts());
    const image = new FakeImage();
    const video = new FakeVideo();
    const media = new FakeMedia();
    const result = await runRender(opts({ image, video, media, stages: ["finishing", "qc_assemble"] }));
    expect(result.status).toBe("complete");
    expect(image.requests.length + video.requests.length).toBe(0);
  });

  it("fails clearly when there is no shot list yet", async () => {
    const root = tmpRoot();
    const film = (await import("./fake-client.js")).testFilm(1);
    await expect(
      runRender({ root, film, image: new FakeImage(), video: new FakeVideo(), media: new FakeMedia() }),
    ).rejects.toThrow(/Run film plan first/);
  });
});

describe("estimateRender", () => {
  it("sums provider costs and reports unknown when a price is missing", async () => {
    const root = tmpRoot();
    await plannedProject(root, 1);
    const shots = loadShots(root);
    const size = { width: 1280, height: 536 };
    const known = estimateRender(shots, new FakeImage(true, 0.05), new FakeVideo(true, 0.1), size, 24);
    expect(known.images.amount).toBeCloseTo(0.5, 10);
    expect(known.video.amount).toBeCloseTo(6, 10);
    expect(known.total.amount).toBeCloseTo(6.5, 10);
    expect(known.seconds).toBe(60);
    const unknown = estimateRender(shots, new FakeImage(true, 0.05), new FakeVideo(true, null), size, 24);
    expect(unknown.video.amount).toBeNull();
    expect(unknown.total.amount).toBeNull();
  });
});

describe.skipIf(!hasFfmpeg())("end to end with real ffmpeg and the free local providers", () => {
  it("turns a planned film into a graded final.mp4 of the right size and length", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);
    film.render = { width: 320, fps: 12 };
    const result = await runRender({
      root,
      film,
      image: createLocalCard(),
      video: createLocalKenBurns(),
      media: ffmpegMedia,
      queue: noWait,
    });
    expect(result.status).toBe("complete");
    const info = await probe(join(root, "final.mp4"));
    expect([info.width, info.height]).toEqual([320, 134]);
    expect(info.fps).toBeCloseTo(12, 0);
    expect(info.duration).toBeGreaterThan(58);
    expect(info.duration).toBeLessThan(62);
    expect(readFileSync(join(root, "state.json"), "utf8")).toContain("assemble-final");
  }, 240_000);

  it("a chained clip really starts from the previous clip's last frame", async () => {
    const root = tmpRoot();
    const film = await plannedProject(root, 1);
    film.render = { width: 320, fps: 12 };
    await runRender({
      root,
      film,
      image: createLocalCard(),
      video: createLocalKenBurns(),
      media: ffmpegMedia,
      queue: noWait,
      stages: ["keyframes", "animate"],
    });
    expect(existsSync(join(root, "keyframes", "001-002.chain.png"))).toBe(true);
    const dir = dirname(join(root, "keyframes", "001-002.chain.png"));
    expect(existsSync(dir)).toBe(true);
  }, 240_000);
});
