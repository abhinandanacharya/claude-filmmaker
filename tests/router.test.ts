import { describe, expect, it } from "vitest";
import type { ModelsConfig } from "../pipeline/config.js";
import { TierAvailability, prefersLocal, routeChain, selectModel, shiftTier } from "../pipeline/router.js";

const cfg: ModelsConfig = {
  tiers: { small: { model: "model-s" }, medium: { model: "model-m" }, large: { model: "model-l" } },
  routing: {
    spellcheck_format: { tier: "small", prefer_local: true },
    shot_expansion: { tier: "small", fallback: ["small"] },
    scene_writing: { tier: "medium", fallback: ["small"] },
    treatment_and_bible: { tier: "large", fallback: ["medium"] },
    no_fallback: { tier: "medium" },
  },
  presets: { cheap: { shift: -1 }, balanced: { shift: 0 }, quality: { shift: 1 } },
};

const tiers = (task: string, preset: "cheap" | "balanced" | "quality") =>
  routeChain(cfg, task, preset).map((c) => c.tier);

describe("shiftTier", () => {
  it("moves along small < medium < large", () => {
    expect(shiftTier("medium", 1)).toBe("large");
    expect(shiftTier("medium", -1)).toBe("small");
  });
  it("clamps at both ends", () => {
    expect(shiftTier("small", -2)).toBe("small");
    expect(shiftTier("large", 2)).toBe("large");
  });
});

describe("routeChain", () => {
  it("balanced uses the configured tier, then fallbacks", () => {
    expect(tiers("scene_writing", "balanced")).toEqual(["medium", "small"]);
    expect(tiers("treatment_and_bible", "balanced")).toEqual(["large", "medium"]);
  });
  it("cheap shifts the primary down and removes duplicates", () => {
    expect(tiers("treatment_and_bible", "cheap")).toEqual(["medium"]);
    expect(tiers("scene_writing", "cheap")).toEqual(["small"]);
  });
  it("quality shifts the primary up but keeps the configured fallback", () => {
    expect(tiers("shot_expansion", "quality")).toEqual(["medium", "small"]);
    expect(tiers("scene_writing", "quality")).toEqual(["large", "small"]);
  });
  it("takes model names only from config", () => {
    expect(routeChain(cfg, "scene_writing", "balanced").map((c) => c.model)).toEqual(["model-m", "model-s"]);
  });
  it("throws for a task that is not routed", () => {
    expect(() => routeChain(cfg, "mystery", "balanced")).toThrow(/unknown task/);
  });
});

describe("selectModel", () => {
  it("returns the primary when nothing is limited", () => {
    expect(selectModel(cfg, "scene_writing", "balanced")?.model).toBe("model-m");
  });
  it("falls back to the next tier when the primary is rate-limited", () => {
    expect(selectModel(cfg, "scene_writing", "balanced", new Set(["medium"]))?.model).toBe("model-s");
  });
  it("returns null (queue the task) when the task has no usable fallback", () => {
    expect(selectModel(cfg, "no_fallback", "balanced", new Set(["medium"]))).toBeNull();
    expect(selectModel(cfg, "scene_writing", "balanced", new Set(["medium", "small"]))).toBeNull();
  });
});

describe("prefersLocal", () => {
  it("is true only for tasks flagged prefer_local", () => {
    expect(prefersLocal(cfg, "spellcheck_format")).toBe(true);
    expect(prefersLocal(cfg, "scene_writing")).toBe(false);
  });
});

describe("TierAvailability", () => {
  it("marks a tier unavailable until the retry-after time passes", () => {
    let now = 1000;
    const av = new TierAvailability(() => now);
    av.markLimited("medium", 5000);
    expect(av.isAvailable("medium")).toBe(false);
    expect([...av.unavailable()]).toEqual(["medium"]);
    now = 6000;
    expect(av.isAvailable("medium")).toBe(true);
    expect(av.unavailable().size).toBe(0);
  });
  it("feeds selectModel for automatic fallback", () => {
    const av = new TierAvailability(() => 0);
    av.markLimited("large", 1000);
    expect(selectModel(cfg, "treatment_and_bible", "balanced", av.unavailable())?.tier).toBe("medium");
  });
});
