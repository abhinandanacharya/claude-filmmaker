import { describe, expect, it } from "vitest";
import {
  BudgetExceededError,
  TokenMeter,
  estimateFilm,
  formatEstimate,
} from "../pipeline/budget.js";
import { STAGES } from "../pipeline/checkpoint.js";
import { loadBudgetsConfig, loadModelsConfig, type ModelsConfig } from "../pipeline/config.js";

const models = loadModelsConfig();
const budgets = loadBudgetsConfig();

const priced: ModelsConfig = {
  ...models,
  currency: "USD",
  tiers: {
    small: { model: "s", price_per_mtok: { input: 1, output: 5 } },
    medium: { model: "m", price_per_mtok: { input: 3, output: 15 } },
    large: { model: "l", price_per_mtok: { input: 15, output: 75 } },
  },
};

describe("estimateFilm", () => {
  it("returns one row per pipeline stage, in order", () => {
    const est = estimateFilm({ target_minutes: 1, budget: "balanced" }, models, budgets);
    expect(est.stages.map((s) => s.stage)).toEqual([...STAGES]);
  });

  it("sizes a 1-minute film at 6s clips as 10 shots in 1 scene", () => {
    const est = estimateFilm({ target_minutes: 1, budget: "balanced" }, models, budgets);
    expect(est.shots).toBe(10);
    expect(est.scenes).toBe(1);
  });

  it("sizes a 60-minute film at 600 shots in 60 scenes", () => {
    const est = estimateFilm({ target_minutes: 60, budget: "balanced" }, models, budgets);
    expect(est.shots).toBe(600);
    expect(est.scenes).toBe(60);
  });

  it("batches shot expansion: one call per scene when a scene fits one batch", () => {
    const est = estimateFilm({ target_minutes: 60, budget: "balanced" }, models, budgets);
    const shots = est.stages.find((s) => s.stage === "shots");
    expect(shots?.calls).toBe(60);
    expect(shots?.outputTokens).toBe(600 * budgets.assumptions.out_tokens_per_shot);
  });

  it("scales token use up with film length", () => {
    const short = estimateFilm({ target_minutes: 1, budget: "balanced" }, models, budgets);
    const long = estimateFilm({ target_minutes: 60, budget: "balanced" }, models, budgets);
    expect(long.totals.inputTokens).toBeGreaterThan(short.totals.inputTokens * 10);
  });

  it("routes by preset: treatment uses large when balanced, medium when cheap", () => {
    const tierOf = (b: "cheap" | "balanced" | "quality") =>
      estimateFilm({ target_minutes: 1, budget: b }, models, budgets).stages.find((s) => s.stage === "treatment")?.tier;
    expect(tierOf("balanced")).toBe("large");
    expect(tierOf("cheap")).toBe("medium");
    expect(tierOf("quality")).toBe("large");
  });

  it("reports unknown cost (not a made-up number) when prices are null", () => {
    const est = estimateFilm({ target_minutes: 1, budget: "balanced" }, models, budgets);
    expect(est.totals.cost).toBeNull();
    expect(est.costComplete).toBe(false);
    expect(est.stages.find((s) => s.stage === "treatment")?.cost).toBeNull();
  });

  it("computes cost exactly from token counts and per-million prices", () => {
    const est = estimateFilm({ target_minutes: 1, budget: "balanced" }, priced, budgets);
    const a = budgets.assumptions;
    const treatment = est.stages.find((s) => s.stage === "treatment");
    // balanced: large tier, 15 in / 75 out per million tokens
    expect(treatment?.cost).toBeCloseTo((a.treatment_in_tokens * 15 + a.treatment_out_tokens * 75) / 1e6, 10);
    expect(est.costComplete).toBe(true);
    const sum = est.stages.reduce((n, s) => n + (s.cost ?? 0), 0);
    expect(est.totals.cost).toBeCloseTo(sum, 10);
  });

  it("cheap costs less than quality with the same prices", () => {
    const cost = (b: "cheap" | "quality") =>
      estimateFilm({ target_minutes: 10, budget: b }, priced, budgets).totals.cost ?? 0;
    expect(cost("cheap")).toBeLessThan(cost("quality"));
  });

  it("lists provider stages with units but no tokens or cost", () => {
    const est = estimateFilm({ target_minutes: 1, budget: "balanced" }, models, budgets);
    for (const stage of ["keyframes", "animate", "finishing", "audio"] as const) {
      const row = est.stages.find((s) => s.stage === stage);
      expect(row?.calls).toBe(0);
      expect(row?.cost).toBeNull();
      expect(row?.note).not.toBe("");
    }
    expect(est.stages.find((s) => s.stage === "animate")?.note).toContain("10 clips");
  });

  it("flags a stage estimated over its configured cap", () => {
    const tight = { ...budgets, stage_token_caps: { ...budgets.stage_token_caps, treatment: 100 } };
    const est = estimateFilm({ target_minutes: 1, budget: "balanced" }, models, tight);
    expect(est.stages.find((s) => s.stage === "treatment")?.overCap).toBe(true);
    expect(est.stages.find((s) => s.stage === "scenes")?.overCap).toBe(false);
  });

  it("keeps a full 60-minute film inside the shipped stage caps", () => {
    const est = estimateFilm({ target_minutes: 60, budget: "balanced" }, models, budgets);
    expect(est.stages.filter((s) => s.overCap).map((s) => s.stage)).toEqual([]);
  });
});

describe("TokenMeter", () => {
  it("accumulates usage per stage", () => {
    const meter = new TokenMeter({ shots: 1000 });
    meter.record("shots", 100, 50);
    meter.record("shots", 200, 100);
    expect(meter.used("shots")).toBe(450);
    expect(meter.used("scenes")).toBe(0);
  });
  it("aborts with a clear message once a stage exceeds its cap", () => {
    const meter = new TokenMeter({ shots: 500 });
    meter.record("shots", 300, 100);
    expect(() => meter.record("shots", 100, 100)).toThrow(BudgetExceededError);
    expect(() => meter.record("shots", 1, 1)).toThrow(/stage_token_caps\.shots/);
  });
  it("does not limit stages without a cap", () => {
    const meter = new TokenMeter({});
    expect(() => meter.record("audio", 1e9, 1e9)).not.toThrow();
  });
});

describe("formatEstimate", () => {
  it("prints every stage, a total, the unknown-cost hint and the no-calls notice", () => {
    const film = { title: "Last Signal", target_minutes: 1, budget: "balanced" as const };
    const text = formatEstimate(estimateFilm(film, models, budgets), film);
    for (const stage of STAGES) expect(text).toContain(stage);
    expect(text).toContain("TOTAL (Claude)");
    expect(text).toContain("price_per_mtok");
    expect(text).toContain("No calls were made");
  });
  it("shows numeric costs when prices are known", () => {
    const film = { target_minutes: 1, budget: "balanced" as const };
    const text = formatEstimate(estimateFilm(film, priced, budgets), film);
    expect(text).not.toContain("price_per_mtok");
    expect(text).toMatch(/\d+\.\d{4}/);
  });
});

describe("planSizes", () => {
  it("matches the sizes used by the estimate", async () => {
    const { planSizes } = await import("../pipeline/budget.js");
    expect(planSizes(2, budgets.assumptions)).toEqual({ shots: 20, scenes: 2 });
    expect(planSizes(60, budgets.assumptions)).toEqual({ shots: 600, scenes: 60 });
    expect(planSizes(0.01, budgets.assumptions)).toEqual({ shots: 1, scenes: 1 });
  });
});
