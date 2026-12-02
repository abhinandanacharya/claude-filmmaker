import { describe, expect, it } from "vitest";
import { extractJson, stripFences } from "../local-tools/json-extract.js";
import { proofread } from "../local-tools/proofread.js";
import {
  formatSceneFile,
  parseOutline,
  parseSceneFile,
  validateBibleSemantics,
  validateSceneRefs,
  validateShotRefs,
  type Bible,
} from "../local-tools/story.js";
import { fakeBible } from "./fake-client.js";

const bible = structuredClone(fakeBible) as unknown as Bible;

describe("proofread", () => {
  it("fixes spacing, punctuation spacing and repeated words", () => {
    const r = proofread("Mara  waits for the the signal .\r\n\r\n\r\n\r\nShe  looks   up.   \n");
    expect(r.text).toBe("Mara waits for the signal.\n\nShe looks up.\n");
    expect(r.fixes.length).toBeGreaterThanOrEqual(4);
  });
  it("keeps legitimate repeats like 'had had'", () => {
    expect(proofread("She had had enough.").text).toBe("She had had enough.\n");
  });
  it("keeps leading indentation", () => {
    expect(proofread("  indented line").text).toBe("  indented line\n");
  });
  it("warns about placeholders, boilerplate and unbalanced quotes without changing the text", () => {
    const r = proofread('TODO: write this. As an AI I say "hello.');
    expect(r.warnings.join(" ")).toMatch(/placeholder/);
    expect(r.warnings.join(" ")).toMatch(/boilerplate/);
    expect(r.warnings.join(" ")).toMatch(/quotes/);
    expect(r.text).toContain("TODO");
  });
  it("is idempotent", () => {
    const once = proofread("A  b the the c .\n\n\n\nD").text;
    expect(proofread(once)).toEqual({ text: once, fixes: [], warnings: [] });
  });
});

describe("extractJson", () => {
  it("parses a plain object", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });
  it("ignores code fences and prose around the JSON", () => {
    expect(extractJson('Sure!\n```json\n{"a":[1,2]}\n```\nHope that helps.')).toEqual({ a: [1, 2] });
  });
  it("handles braces and escaped quotes inside strings", () => {
    expect(extractJson('{"a":"x } \\" { y","b":{"c":2}} trailing')).toEqual({ a: 'x } " { y', b: { c: 2 } });
  });
  it("parses arrays", () => {
    expect(extractJson("[1,2,3]")).toEqual([1, 2, 3]);
  });
  it("throws clear errors for no JSON, cut-off JSON and malformed JSON", () => {
    expect(() => extractJson("no json here")).toThrow(/no JSON/);
    expect(() => extractJson('{"a":')).toThrow(/incomplete/);
    expect(() => extractJson("{a:1}")).toThrow(/malformed/);
  });
});

describe("stripFences", () => {
  it("removes a wrapping markdown fence only", () => {
    expect(stripFences("```markdown\n# Title\n```")).toBe("# Title");
    expect(stripFences("# Title\n\ntext")).toBe("# Title\n\ntext");
  });
});

describe("parseOutline", () => {
  const md = "# T\n\ntext\n\n## Scene outline\n1. First.\n2. Second.\n3) Third.\n";
  it("returns the numbered scene lines", () => {
    expect(parseOutline(md, 3)).toEqual(["First.", "Second.", "Third."]);
  });
  it("rejects a wrong scene count", () => {
    expect(() => parseOutline(md, 4)).toThrow(/has 3 scenes, expected exactly 4/);
  });
  it("rejects a missing outline section or bad numbering", () => {
    expect(() => parseOutline("# T\nno outline", 1)).toThrow(/Scene outline/);
    expect(() => parseOutline("## Scene outline\n2. a\n1. b", 2)).toThrow(/numbered/);
  });
});

describe("scene files", () => {
  it("round-trips metadata and script, including quotes and colons in the summary", () => {
    const meta = { scene: 3, location: "beacon-room", characters: ["mara", "unit-7"], summary: 'Mara says "no": it ends.' };
    const parsed = parseSceneFile(formatSceneFile(meta, "INT. ROOM - NIGHT\n\nAction."));
    expect(parsed.meta).toEqual(meta);
    expect(parsed.script).toBe("INT. ROOM - NIGHT\n\nAction.");
  });
  it("rejects a file without a header or with missing fields", () => {
    expect(() => parseSceneFile("just text")).toThrow(/no header/);
    expect(() => parseSceneFile("---\nscene: 1\n---\nx")).toThrow(/missing/);
  });
});

describe("validateBibleSemantics", () => {
  it("accepts a good bible", () => {
    expect(validateBibleSemantics(bible)).toEqual([]);
  });
  it("flags duplicate ids, an empty cast and missing consent", () => {
    const bad = structuredClone(bible);
    bad.characters.push({ ...bad.characters[0]!, likeness_consent: false });
    expect(validateBibleSemantics(bad).join(" ")).toMatch(/duplicate character id "mara"/);
    expect(validateBibleSemantics(bad).join(" ")).toMatch(/without consent/);
    expect(validateBibleSemantics({ ...bible, characters: [], locations: [] })).toEqual([
      "bible has no characters",
      "bible has no locations",
    ]);
  });
});

describe("reference validators", () => {
  it("scene refs must exist in the bible", () => {
    expect(validateSceneRefs({ location: "beacon-room", characters: ["mara"] }, bible)).toEqual([]);
    expect(validateSceneRefs({ location: "moon", characters: ["ghost"] }, bible)).toHaveLength(2);
  });
  it("shot characters must belong to the scene and the location to the bible", () => {
    const scene = { characters: ["mara"] };
    expect(validateShotRefs({ id: "001-001", location: "beacon-room", characters: ["mara"] }, bible, scene)).toEqual([]);
    const errs = validateShotRefs({ id: "001-002", location: "nowhere", characters: ["joel"] }, bible, scene);
    expect(errs.join(" ")).toMatch(/unknown location/);
    expect(errs.join(" ")).toMatch(/not in this scene/);
  });
});
