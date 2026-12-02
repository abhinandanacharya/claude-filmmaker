import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ContextTooLargeError,
  appendStory,
  buildShotContext,
  compactSchema,
  truncateWordsHead,
  truncateWordsTail,
  type ShotContextInput,
} from "../pipeline/context-pack.js";
import { countWords, estimateTokens } from "../pipeline/tokens.js";

const shotSchema = JSON.parse(readFileSync("schemas/shot.schema.json", "utf8")) as object;

const characters = [
  { id: "mara", name: "Mara Voss", short: "Weathered lighthouse keeper in her 50s, calm, guarded." },
  { id: "joel", name: "Joel Reyes", short: "Young relay engineer, nervous, quick-witted." },
  { id: "unit-7", name: "Unit 7", short: "Maintenance robot with a cracked optic." },
  { id: "warden", name: "The Warden", short: "Station AI, soft-spoken, evasive." },
];

const words = (n: number, w = "word") => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");

function input(over: Partial<ShotContextInput> = {}): ShotContextInput {
  return {
    bible: { characters },
    scene: { number: 3, summary: "Mara finds the signal on the old radio." },
    characterIds: ["mara", "unit-7"],
    previousShotSummary: "Mara enters the beacon room.",
    storySoFar: "Mara keeps the light alone. A message arrived last night.",
    outputSchema: shotSchema,
    ...over,
  };
}

describe("buildShotContext", () => {
  it("includes the scene, present characters, previous shot, story and schema", () => {
    const pack = buildShotContext(input());
    expect(pack.text).toContain("SCENE 3: Mara finds the signal");
    expect(pack.text).toContain("- mara (Mara Voss): Weathered lighthouse keeper");
    expect(pack.text).toContain("- unit-7 (Unit 7)");
    expect(pack.text).toContain("PREVIOUS SHOT: Mara enters the beacon room.");
    expect(pack.text).toContain("STORY SO FAR: Mara keeps the light alone.");
    expect(pack.text).toContain("keyframe_prompt");
    expect(pack.characters).toEqual(["mara", "unit-7"]);
  });

  it("leaves out characters who are not in the shot", () => {
    const pack = buildShotContext(input());
    expect(pack.text).not.toContain("joel");
    expect(pack.text).not.toContain("warden");
  });

  it("does not grow when the bible grows (the full bible never leaks in)", () => {
    const small = buildShotContext(input());
    const huge = Array.from({ length: 500 }, (_, i) => ({
      id: `extra-${i}`,
      name: `Extra ${i}`,
      short: words(40),
    }));
    const big = buildShotContext(input({ bible: { characters: [...characters, ...huge] } }));
    expect(big.text).toBe(small.text);
  });

  it("truncates a long scene summary to 80 words", () => {
    const pack = buildShotContext(input({ scene: { number: 1, summary: words(200, "s") } }));
    const sceneLine = pack.text.split("\n")[0] ?? "";
    expect(countWords(sceneLine.replace("SCENE 1:", ""))).toBeLessThanOrEqual(80);
    expect(pack.truncated.scene).toBe(true);
  });

  it("keeps the most recent 300 words of story so far", () => {
    const pack = buildShotContext(input({ storySoFar: words(900, "t") }));
    expect(pack.text).toContain("t899");
    expect(pack.text).not.toContain("t0 ");
    expect(pack.truncated.story).toBe(true);
  });

  it("stays under the token limit by trimming the story, oldest first", () => {
    const pack = buildShotContext(input({ storySoFar: words(300, "t") }), { maxTokens: 900 });
    expect(pack.tokens).toBeLessThanOrEqual(900);
    expect(pack.text).toContain("t299");
  });

  it("stays under the default 1500-token limit for a worst-case shot", () => {
    const pack = buildShotContext(
      input({
        characterIds: ["mara", "joel", "unit-7"],
        scene: { number: 12, summary: words(500, "s") },
        previousShotSummary: words(30, "p"),
        storySoFar: words(2000, "t"),
      }),
    );
    expect(pack.tokens).toBeLessThanOrEqual(1500);
    expect(estimateTokens(pack.text)).toBe(pack.tokens);
  });

  it("throws ContextTooLargeError when even an empty story cannot fit", () => {
    expect(() => buildShotContext(input(), { maxTokens: 50 })).toThrow(ContextTooLargeError);
  });

  it("rejects more than 3 characters and unknown characters", () => {
    expect(() => buildShotContext(input({ characterIds: ["mara", "joel", "unit-7", "warden"] }))).toThrow(/too many/);
    expect(() => buildShotContext(input({ characterIds: ["ghost"] }))).toThrow(/not in the bible/);
  });

  it("handles a shot with no characters and no history", () => {
    const pack = buildShotContext(
      input({ characterIds: [], previousShotSummary: undefined, storySoFar: undefined }),
    );
    expect(pack.text).toContain("CHARACTERS: none");
    expect(pack.text).not.toContain("PREVIOUS SHOT");
    expect(pack.text).not.toContain("STORY SO FAR");
  });
});

describe("compactSchema", () => {
  it("drops documentation keywords but keeps structure", () => {
    const text = compactSchema(shotSchema);
    expect(text).not.toContain("$schema");
    expect(text).not.toContain("NNN-MMM: scene number");
    expect(text).toContain('"required"');
    expect(text.length).toBeLessThan(JSON.stringify(shotSchema).length);
  });
  it("does not delete a property that happens to be named description", () => {
    const text = compactSchema({
      title: "x",
      properties: { description: { type: "string", description: "docs" } },
    });
    expect(JSON.parse(text)).toEqual({ properties: { description: { type: "string" } } });
  });
});

describe("truncate helpers", () => {
  it("head keeps the start, tail keeps the end", () => {
    expect(truncateWordsHead("a b c d", 2)).toEqual({ text: "a b…", truncated: true });
    expect(truncateWordsTail("a b c d", 2)).toEqual({ text: "…c d", truncated: true });
    expect(truncateWordsTail("a b", 5)).toEqual({ text: "a b", truncated: false });
  });
});

describe("appendStory", () => {
  it("appends the new line", () => {
    expect(appendStory("One thing happened.", "Then another.")).toBe("One thing happened. Then another.");
  });
  it("drops the oldest sentences once over the word limit", () => {
    let story = "";
    for (let i = 0; i < 100; i++) story = appendStory(story, `Event ${i} happened in the story today.`, 50);
    expect(countWords(story)).toBeLessThanOrEqual(50);
    expect(story).toContain("Event 99");
    expect(story).not.toContain("Event 0 ");
  });
  it("keeps a single oversized sentence by tail-truncating it", () => {
    const out = appendStory("", words(100, "w"), 10);
    expect(countWords(out)).toBeLessThanOrEqual(10);
    expect(out).toContain("w99");
  });
});
