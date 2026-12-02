import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const models = parse(readFileSync("config/models.yaml", "utf8"));

describe("config/models.yaml", () => {
  const tiers = Object.keys(models.tiers);

  it("defines small, medium and large tiers", () => {
    expect(tiers.sort()).toEqual(["large", "medium", "small"]);
  });
  it("routes every task to a defined tier, with fallbacks that exist", () => {
    for (const [task, rule] of Object.entries<{ tier: string; fallback?: string[] }>(models.routing)) {
      expect(tiers, `tier of ${task}`).toContain(rule.tier);
      for (const fb of rule.fallback ?? []) expect(tiers, `fallback of ${task}`).toContain(fb);
    }
  });
  it("defines cheap, balanced and quality presets with numeric shifts", () => {
    for (const p of ["cheap", "balanced", "quality"]) {
      expect(typeof models.presets[p].shift).toBe("number");
    }
  });
  it("keeps model names only in models.yaml (no hard-coded names in source)", () => {
    // Guard for later phases: source files must not contain concrete model identifiers.
    const src = readFileSync("local-tools/validate.ts", "utf8");
    expect(src).not.toMatch(/claude-(opus|sonnet|haiku|fable|mythos)/i);
  });
});
