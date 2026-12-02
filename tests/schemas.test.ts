import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { validate } from "../local-tools/validate.js";
import { validFilm, validBible, validShot, validState } from "./fixtures.js";

const clone = <T>(x: T): T => structuredClone(x);

describe("film schema", () => {
  it("accepts a valid film.yaml object", () => {
    expect(validate("film", validFilm)).toEqual({ valid: true, errors: [] });
  });
  it("accepts the shipped example film.yaml", () => {
    const doc = parse(readFileSync("examples/film.yaml", "utf8"));
    expect(validate("film", doc).errors).toEqual([]);
  });
  it("rejects target_minutes over 60", () => {
    expect(validate("film", { ...validFilm, target_minutes: 61 }).valid).toBe(false);
  });
  it("rejects an unknown budget preset", () => {
    expect(validate("film", { ...validFilm, budget: "lavish" }).valid).toBe(false);
  });
  it("rejects a malformed aspect ratio", () => {
    const f = clone(validFilm);
    f.look.aspect = "wide";
    expect(validate("film", f).valid).toBe(false);
  });
  it("rejects missing required fields", () => {
    const f: Record<string, unknown> = { ...validFilm };
    delete f.idea;
    expect(validate("film", f).valid).toBe(false);
  });
});

describe("bible schema", () => {
  it("accepts a valid bible", () => {
    expect(validate("bible", validBible).errors).toEqual([]);
  });
  it("rejects a bad hex colour", () => {
    const b = clone(validBible);
    b.palette.primary = ["teal"];
    expect(validate("bible", b).valid).toBe(false);
  });
  it("rejects an id with uppercase or spaces", () => {
    const b = clone(validBible);
    b.characters[0]!.id = "Mara Voss";
    expect(validate("bible", b).valid).toBe(false);
  });
});

describe("shot schema", () => {
  it("accepts a valid shot", () => {
    expect(validate("shot", validShot).errors).toEqual([]);
  });
  it("rejects a bad shot id", () => {
    expect(validate("shot", { ...validShot, id: "1-1" }).valid).toBe(false);
  });
  it("rejects more than 3 characters", () => {
    expect(validate("shot", { ...validShot, characters: ["a", "b", "c", "d"] }).valid).toBe(false);
  });
  it("rejects clips longer than 15s", () => {
    expect(validate("shot", { ...validShot, duration_sec: 20 }).valid).toBe(false);
  });
  it("rejects an unknown camera movement", () => {
    const s = clone(validShot);
    (s.camera as { movement: string }).movement = "teleport";
    expect(validate("shot", s).valid).toBe(false);
  });
  it("rejects extra properties (no prose leaks)", () => {
    expect(validate("shot", { ...validShot, commentary: "nice shot" }).valid).toBe(false);
  });
});

describe("state schema", () => {
  it("accepts a valid state", () => {
    expect(validate("state", validState).errors).toEqual([]);
  });
  it("rejects an unknown status", () => {
    const s = clone(validState);
    s.tasks["shot-001-001"]!.status = "paused";
    expect(validate("state", s).valid).toBe(false);
  });
  it("rejects a non-sha256 input_hash", () => {
    const s = clone(validState);
    s.tasks["shot-001-001"]!.input_hash = "abc";
    expect(validate("state", s).valid).toBe(false);
  });
  it("rejects a done task with no output file", () => {
    const s = clone(validState);
    s.tasks["shot-001-001"]!.status = "done";
    expect(validate("state", s).valid).toBe(false);
  });
  it("accepts a done task that has an output file", () => {
    const s = clone(validState);
    s.tasks["shot-001-001"]!.status = "done";
    s.tasks["shot-001-001"]!.output = "clips/001-001.mp4";
    expect(validate("state", s).errors).toEqual([]);
  });
});
