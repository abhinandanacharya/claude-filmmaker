import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { findRepoRoot } from "../local-tools/paths.js";
import { tmpRoot } from "./helpers.js";

describe("findRepoRoot", () => {
  it("finds the repo root (the folder holding schemas/) from the module location", () => {
    expect(existsSync(join(findRepoRoot(), "schemas", "shot.schema.json"))).toBe(true);
  });
  it("finds it from a nested folder, as when running from dist/local-tools", () => {
    const nested = join(findRepoRoot(), "dist", "local-tools");
    expect(findRepoRoot(nested)).toBe(findRepoRoot());
  });
  it("throws when no ai-film-studio package.json exists above", () => {
    const lonely = join(tmpRoot(), "a", "b");
    mkdirSync(lonely, { recursive: true });
    expect(() => findRepoRoot(lonely)).toThrow(/could not find/);
  });
});
