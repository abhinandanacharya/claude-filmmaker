import { describe, expect, it } from "vitest";
import { hashInput } from "../pipeline/hash.js";

describe("hashInput", () => {
  it("returns a 64-char hex sha256", () => {
    expect(hashInput({ a: 1 })).toMatch(/^[a-f0-9]{64}$/);
  });
  it("ignores object key order, including nested objects", () => {
    expect(hashInput({ a: 1, b: { c: 2, d: 3 } })).toBe(hashInput({ b: { d: 3, c: 2 }, a: 1 }));
  });
  it("changes when any value changes", () => {
    expect(hashInput({ a: 1 })).not.toBe(hashInput({ a: 2 }));
  });
  it("keeps array order significant", () => {
    expect(hashInput([1, 2])).not.toBe(hashInput([2, 1]));
  });
  it("treats undefined properties like absent ones", () => {
    expect(hashInput({ a: 1, b: undefined })).toBe(hashInput({ a: 1 }));
  });
});
