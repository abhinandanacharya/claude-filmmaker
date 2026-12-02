import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBudgetsConfig, loadFilmConfig, loadModelsConfig } from "../pipeline/config.js";
import { validate } from "../local-tools/validate.js";
import { tmpRoot } from "./helpers.js";

const goodModels = `
tiers:
  small:  { model: "s" }
  medium: { model: "m" }
  large:  { model: "l" }
routing:
  scene_writing: { tier: medium, fallback: [small] }
presets:
  cheap:    { shift: -1 }
  balanced: { shift: 0 }
  quality:  { shift: 1 }
`;

function write(name: string, text: string): string {
  const p = join(tmpRoot(), name);
  writeFileSync(p, text);
  return p;
}

describe("config loading", () => {
  it("loads the shipped models.yaml, budgets.yaml and example film.yaml", () => {
    expect(Object.keys(loadModelsConfig().tiers)).toEqual(["small", "medium", "large"]);
    expect(loadBudgetsConfig().assumptions.shots_per_call).toBeGreaterThanOrEqual(10);
    expect(loadFilmConfig("examples/film.yaml").budget).toBe("balanced");
  });
  it("loads a minimal valid models file (prices and currency are optional)", () => {
    expect(loadModelsConfig(write("m.yaml", goodModels)).routing.scene_writing?.tier).toBe("medium");
  });
  it("rejects a route that points at an unknown tier", () => {
    const bad = goodModels.replace("tier: medium", "tier: huge");
    expect(() => loadModelsConfig(write("m.yaml", bad))).toThrow(/invalid/);
  });
  it("rejects a missing preset", () => {
    const bad = goodModels.replace("  quality:  { shift: 1 }\n", "");
    expect(() => loadModelsConfig(write("m.yaml", bad))).toThrow(/invalid/);
  });
  it("rejects a negative price", () => {
    const bad = goodModels.replace('small:  { model: "s" }', 'small:  { model: "s", price_per_mtok: { input: -1, output: 1 } }');
    expect(() => loadModelsConfig(write("m.yaml", bad))).toThrow(/invalid/);
  });
  it("accepts null prices (unknown)", () => {
    const ok = goodModels.replace('small:  { model: "s" }', 'small:  { model: "s", price_per_mtok: { input: null, output: null } }');
    expect(loadModelsConfig(write("m.yaml", ok)).tiers.small.price_per_mtok?.input).toBeNull();
  });
  it("reports a missing file clearly", () => {
    expect(() => loadModelsConfig("/definitely/not/here.yaml")).toThrow(/cannot read/);
  });
  it("rejects a budgets file with an unknown stage cap", () => {
    expect(validate("budgets", { stage_token_caps: { nonsense: 5 }, assumptions: {} }).valid).toBe(false);
  });
  it("rejects qc_sample_rate above 1", () => {
    const cfg = loadBudgetsConfig();
    expect(validate("budgets", { ...cfg, assumptions: { ...cfg.assumptions, qc_sample_rate: 2 } }).valid).toBe(false);
  });
});
