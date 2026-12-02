import { describe, expect, it } from "vitest";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planCommand } from "../pipeline/plan-command.js";
import { FakeClient } from "./fake-client.js";
import { tmpRoot } from "./helpers.js";

async function run(args: string[], deps: Parameters<typeof planCommand>[2] = {}) {
  const lines: string[] = [];
  const code = await planCommand(args, (l) => lines.push(l), { sleep: async () => {}, ...deps });
  return { code, text: lines.join("\n") };
}

const namedModels = `
tiers:
  small:  { model: "model-s" }
  medium: { model: "model-m" }
  large:  { model: "model-l" }
routing:
  treatment_and_bible: { tier: large,  fallback: [medium] }
  scene_writing:       { tier: medium, fallback: [small] }
  shot_expansion:      { tier: small,  fallback: [small] }
presets:
  cheap:    { shift: -1 }
  balanced: { shift: 0 }
  quality:  { shift: 1 }
`;

describe("film plan", () => {
  it("--dry-run prints the estimate and needs no API key", async () => {
    const r = await run(["examples/film.yaml", "--dry-run"], { env: {} });
    expect(r.code).toBe(0);
    expect(r.text).toContain("Dry run");
    expect(r.text).toContain("No calls were made");
  });

  it("explains how to proceed when ANTHROPIC_API_KEY is missing", async () => {
    const r = await run(["examples/film.yaml", "--dir", tmpRoot()], { env: {} });
    expect(r.code).toBe(1);
    expect(r.text).toContain("ANTHROPIC_API_KEY");
    expect(r.text).toContain("--dry-run");
  });

  it("refuses to run while model names are still placeholders", async () => {
    const r = await run(["examples/film.yaml", "--dir", tmpRoot()], { env: { ANTHROPIC_API_KEY: "sk-test" } });
    expect(r.code).toBe(1);
    expect(r.text).toContain("Model names are not set");
  });

  it("rejects an unknown budget, a missing film file and unknown flags", async () => {
    expect((await run(["examples/film.yaml", "--budget", "lavish"])).text).toContain("Unknown budget");
    expect((await run([join(tmpRoot(), "none.yaml")])).text).toContain("Cannot find");
    expect((await run(["--nonsense"])).code).toBe(1);
  });

  it("runs the whole plan into --dir and exits 0", async () => {
    const dir = tmpRoot();
    const modelsPath = join(tmpRoot(), "models.yaml");
    writeFileSync(modelsPath, namedModels);
    const client = new FakeClient();
    const r = await run(["examples/film.yaml", "--dir", dir, "--models", modelsPath], { client });
    expect(r.code).toBe(0);
    expect(r.text).toContain("Plan complete: 10 shots");
    expect(existsSync(join(dir, "shots", "001-010.json"))).toBe(true);
    expect(client.calls.map((c) => c.model)).toContain("model-l");
  });

  it("exits non-zero with the resume hint when interrupted", async () => {
    const modelsPath = join(tmpRoot(), "models.yaml");
    writeFileSync(modelsPath, namedModels);
    const client = new FakeClient();
    client.failOn = (n) => (n >= 3 ? Object.assign(new Error("429"), { status: 429 }) : undefined);
    const r = await run(["examples/film.yaml", "--dir", tmpRoot(), "--models", modelsPath], { client });
    expect(r.code).toBe(1);
    expect(r.text).toContain("Run: film resume");
  });
});
