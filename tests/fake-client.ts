import type { ModelClient, ModelRequest, ModelResponse } from "../pipeline/claude-client.js";
import { loadBudgetsConfig, loadFilmConfig, loadModelsConfig, type FilmConfig, type ModelsConfig } from "../pipeline/config.js";

export const fakeBible = {
  characters: [
    { id: "mara", name: "Mara Voss", short: "Weathered lighthouse keeper, calm, guarded.", appearance: "Short grey hair, scar over left brow." },
    { id: "joel", name: "Joel Reyes", short: "Young relay engineer, nervous, quick-witted.", appearance: "Lanky, round glasses, orange jacket." },
  ],
  locations: [
    { id: "beacon-room", name: "Beacon Room", description: "Circular glass room with cold light." },
    { id: "relay-hall", name: "Relay Hall", description: "Long hall of humming relay racks." },
  ],
  props: [{ id: "radio", name: "Old radio", description: "Brass dials, cracked casing." }],
  palette: { primary: ["#0b3c49"], secondary: ["#d98e04"], accent: ["#f2f2f2"] },
  look: {
    lens: "anamorphic 40mm",
    film_stock: "35mm tungsten",
    lighting: "low-key practicals",
    style_guide: "Cold teal shadows, warm amber practicals, 35mm grain.",
  },
};

function stageOf(req: ModelRequest): string {
  return /TASK: (\w+)/.exec(req.user)?.[1] ?? "unknown";
}

/** A well-behaved scripted "model": answers every pipeline stage with valid output. */
export function defaultReply(req: ModelRequest): string {
  const stage = stageOf(req);
  if (stage === "treatment") {
    const scenes = Number(/exactly (\d+) scenes/.exec(req.user)?.[1] ?? 1);
    const outline = Array.from({ length: scenes }, (_, i) => `${i + 1}. Scene ${i + 1} happens.`).join("\n");
    return `# Last Signal\n\nMara waits for the the signal  on the moon .\n\n## Scene outline\n${outline}\n`;
  }
  if (stage === "bible") return JSON.stringify(fakeBible);
  if (stage === "scene") {
    const n = Number(/SCENE_NUMBER: (\d+)/.exec(req.user)?.[1] ?? 1);
    return JSON.stringify({
      location: "beacon-room",
      characters: ["mara", "joel"],
      summary: `Scene ${n} summary. Mara and Joel talk.`,
      script: `INT. BEACON ROOM - NIGHT\n\nMara  waits for scene ${n}.\n`,
    });
  }
  if (stage === "shots") {
    const m = /Write exactly (\d+) shots numbered (\d+)-(\d+)/.exec(req.user);
    const count = Number(m?.[1] ?? 1);
    const from = Number(m?.[2] ?? 1);
    const shots = Array.from({ length: count }, (_, i) => ({
      duration_sec: 6,
      camera: { size: "wide", lens_mm: 35, movement: "dolly-in", angle: "eye-level" },
      location: "beacon-room",
      characters: ["mara"],
      action: `Mara moves through moment ${from + i}.`,
      summary: `Shot ${from + i}: Mara moves.`,
      keyframe_prompt: "Wide shot of Mara in the beacon room, cold teal light.",
      animate_prompt: "Slow dolly in.",
      chain_from_previous: i > 0,
    }));
    return JSON.stringify({ shots });
  }
  return "{}";
}

export class FakeClient implements ModelClient {
  readonly calls: ModelRequest[] = [];
  /** Return an Error to make call number `n` (1-based) fail. */
  failOn?: (n: number, req: ModelRequest) => Error | undefined;
  /** Return a string to replace the default reply. */
  replyOverride?: (req: ModelRequest) => string | undefined;

  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.calls.push(req);
    const err = this.failOn?.(this.calls.length, req);
    if (err) throw err;
    const text = this.replyOverride?.(req) ?? defaultReply(req);
    return { text, inputTokens: 100, outputTokens: 50 };
  }

  callsFor(stage: string): number {
    return this.calls.filter((c) => stageOf(c) === stage).length;
  }
}

/** Real routing with test model names, so tests never depend on config/models.yaml values. */
export function testModels(): ModelsConfig {
  return {
    ...loadModelsConfig(),
    tiers: { small: { model: "model-s" }, medium: { model: "model-m" }, large: { model: "model-l" } },
  };
}

export function testFilm(minutes = 2): FilmConfig {
  return { ...loadFilmConfig("examples/film.yaml"), target_minutes: minutes };
}

export const testBudgets = loadBudgetsConfig;
