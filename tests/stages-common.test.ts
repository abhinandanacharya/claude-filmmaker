import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatSceneFile } from "../local-tools/story.js";
import {
  batchLetter,
  batchesFor,
  previousShotSummary,
  shotsForScene,
  storySoFar,
} from "../pipeline/stages/common.js";
import { tmpRoot } from "./helpers.js";

describe("shotsForScene", () => {
  it("always adds up to the total, with no empty scene", () => {
    for (const [scenes, total] of [[1, 10], [2, 20], [3, 25], [7, 100], [60, 600], [6, 59]] as const) {
      const counts = Array.from({ length: scenes }, (_, i) => shotsForScene(i, scenes, total));
      expect(counts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.min(...counts)).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("batchesFor", () => {
  it("uses one call when the scene fits", () => {
    expect(batchesFor(10, 15)).toEqual([{ index: 0, from: 1, to: 10 }]);
  });
  it("splits large scenes into batches of at most perCall", () => {
    expect(batchesFor(40, 15)).toEqual([
      { index: 0, from: 1, to: 15 },
      { index: 1, from: 16, to: 30 },
      { index: 2, from: 31, to: 40 },
    ]);
  });
  it("labels batches a, b, c...", () => {
    expect(batchLetter(0)).toBe("a");
    expect(batchLetter(2)).toBe("c");
    expect(() => batchLetter(26)).toThrow();
  });
});

describe("storySoFar", () => {
  it("builds a rolling summary from earlier scene files only", () => {
    const root = tmpRoot();
    mkdirSync(join(root, "story/scenes"), { recursive: true });
    for (const n of [1, 2, 3]) {
      writeFileSync(
        join(root, `story/scenes/00${n}.md`),
        formatSceneFile({ scene: n, location: "a", characters: [], summary: `Event ${n} happened.` }, "script"),
      );
    }
    expect(storySoFar(root, 1, 300)).toBe("");
    expect(storySoFar(root, 3, 300)).toBe("Event 1 happened. Event 2 happened.");
  });
});

describe("previousShotSummary", () => {
  it("returns the summary of the closest earlier shot, even from the previous scene", () => {
    const root = tmpRoot();
    expect(previousShotSummary(root, "001-001")).toBeUndefined();
    mkdirSync(join(root, "shots"));
    writeFileSync(join(root, "shots/001-009.json"), JSON.stringify({ summary: "nine" }));
    writeFileSync(join(root, "shots/001-010.json"), JSON.stringify({ summary: "ten" }));
    expect(previousShotSummary(root, "002-001")).toBe("ten");
    expect(previousShotSummary(root, "001-010")).toBe("nine");
    expect(previousShotSummary(root, "001-009")).toBeUndefined();
  });
});
