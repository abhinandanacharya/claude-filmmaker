import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ffmpegMedia, frameSize, gradeFilter, grainFilter, hasFfmpeg, probe } from "../local-tools/ffmpeg.js";
import { createLocalCard } from "../providers/image/local-card.js";
import { chooseMove, createLocalKenBurns } from "../providers/video/local-kenburns.js";
import { tmpRoot } from "./helpers.js";

describe("frameSize", () => {
  it("derives even dimensions from an aspect ratio", () => {
    expect(frameSize("2.39:1", 1280)).toEqual({ width: 1280, height: 536 });
    expect(frameSize("16:9", 1920)).toEqual({ width: 1920, height: 1080 });
    expect(frameSize("1:1", 321)).toEqual({ width: 322, height: 322 });
  });
  it("falls back to 16:9 for a malformed aspect", () => {
    expect(frameSize("wide", 1280).height).toBe(720);
  });
});

describe("gradeFilter / grainFilter", () => {
  it("maps named grades to ffmpeg filters", () => {
    expect(gradeFilter("teal-orange")).toContain("colorbalance");
    expect(gradeFilter("Noir")).toContain("hue=s=0");
    expect(gradeFilter("something unknown")).toBe("eq=contrast=1.03");
  });
  it("supports a LUT file", () => {
    expect(gradeFilter("lut:grades/look.cube")).toBe("lut3d=file=grades/look.cube");
  });
  it("maps film stock names to grain strength, and none to nothing", () => {
    expect(grainFilter("35mm")).toBe("noise=alls=12:allf=t+u");
    expect(grainFilter("16mm")).toContain("alls=20");
    expect(grainFilter("none")).toBe("");
  });
});

describe("chooseMove", () => {
  it("picks a camera move from the motion prompt", () => {
    expect(chooseMove("Slow dolly-out from the window")).toBe("out");
    expect(chooseMove("camera pans left across the room")).toBe("left");
    expect(chooseMove("tracking shot follows Mara")).toBe("right");
    expect(chooseMove("slow dolly in")).toBe("in");
  });
});

describe.skipIf(!hasFfmpeg())("ffmpeg tools (real ffmpeg)", () => {
  it("local-card writes a keyframe of the requested size", async () => {
    const out = join(tmpRoot(), "kf.png");
    await createLocalCard().generate({
      prompt: "p",
      width: 640,
      height: 268,
      outPath: out,
      label: "001-001 Mara waits",
      palette: ["#0b3c49", "#d98e04"],
    });
    const info = await probe(out);
    expect([info.width, info.height]).toEqual([640, 268]);
  }, 30_000);

  it("local-kenburns makes a clip of the requested size, fps and length", async () => {
    const dir = tmpRoot();
    const kf = join(dir, "kf.png");
    await createLocalCard().generate({ prompt: "p", width: 640, height: 268, outPath: kf });
    const out = join(dir, "clip.mp4");
    await createLocalKenBurns().generate({
      imagePath: kf,
      prompt: "slow dolly in",
      durationSec: 2,
      width: 320,
      height: 134,
      fps: 12,
      outPath: out,
    });
    const info = await probe(out);
    expect([info.width, info.height]).toEqual([320, 134]);
    expect(info.fps).toBeCloseTo(12, 0);
    expect(info.duration).toBeGreaterThan(1.8);
    expect(info.duration).toBeLessThan(2.3);
  }, 60_000);

  it("extracts the last frame, finishes (grade+grain+crop) and concatenates clips", async () => {
    const dir = tmpRoot();
    const kf = join(dir, "kf.png");
    await createLocalCard().generate({ prompt: "p", width: 640, height: 360, outPath: kf });
    const clip = join(dir, "clip.mp4");
    await createLocalKenBurns().generate({
      imagePath: kf,
      prompt: "pan right",
      durationSec: 1,
      width: 640,
      height: 360,
      fps: 12,
      outPath: clip,
    });

    const frame = join(dir, "last.png");
    await ffmpegMedia.extractLastFrame(clip, frame);
    expect(existsSync(frame)).toBe(true);

    const look = { width: 320, height: 134, fps: 24, grade: "teal-orange", grain: "35mm" };
    const a = join(dir, "a.mp4");
    const b = join(dir, "b.mp4");
    await ffmpegMedia.finishClip(clip, a, look);
    await ffmpegMedia.finishClip(clip, b, look);
    const fin = await probe(a);
    expect([fin.width, fin.height]).toEqual([320, 134]);
    expect(fin.fps).toBeCloseTo(24, 0);

    const joined = join(dir, "joined.mp4");
    await ffmpegMedia.concat([a, b], joined);
    const total = await probe(joined);
    expect(total.duration).toBeGreaterThan(1.8);
    expect(total.duration).toBeLessThan(2.3);
  }, 90_000);

  it("concat refuses an empty list", async () => {
    await expect(ffmpegMedia.concat([], join(tmpRoot(), "x.mp4"))).rejects.toThrow(/nothing to concatenate/);
  });
});
