import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderCommand, type RenderCommandDeps } from "../pipeline/render-command.js";
import { resumeCommand } from "../pipeline/resume-command.js";
import { FakeClient } from "./fake-client.js";
import { tmpRoot } from "./helpers.js";
import { FakeImage, FakeMedia, FakeVideo, plannedProject } from "./render-fixtures.js";

async function run(args: string[], mode: "render" | "assemble" = "render", deps: RenderCommandDeps = {}) {
  const lines: string[] = [];
  const code = await renderCommand(args, (l) => lines.push(l), mode, { sleep: async () => {}, ...deps });
  return { code, text: lines.join("\n") };
}

async function project() {
  const dir = tmpRoot();
  await plannedProject(dir, 1);
  return dir;
}

const fakes = () => ({ image: new FakeImage(), video: new FakeVideo(), media: new FakeMedia() });

describe("film render", () => {
  it("renders a planned project and exits 0", async () => {
    const dir = await project();
    const r = await run(["examples/film.yaml", "--dir", dir], "render", fakes());
    expect(r.code).toBe(0);
    expect(r.text).toContain("Done:");
    expect(r.text).toContain("10 clips");
  });

  it("--dry-run prints the provider estimate and renders nothing", async () => {
    const dir = await project();
    const f = { image: new FakeImage(true, 0.05), video: new FakeVideo(true, null), media: new FakeMedia() };
    const r = await run(["examples/film.yaml", "--dir", dir, "--dry-run"], "render", f);
    expect(r.code).toBe(0);
    expect(r.text).toContain("10 shots, 60s");
    expect(r.text).toContain("0.50 USD");
    expect(r.text).toContain("unknown");
    expect(r.text).toContain("No calls were made");
    expect(f.image.requests).toHaveLength(0);
  });

  it("stops for approval before paid animation (exit 2) and continues with --approve", async () => {
    const dir = await project();
    const f = { image: new FakeImage(), video: new FakeVideo(true, 0.1), media: new FakeMedia() };
    const first = await run(["examples/film.yaml", "--dir", dir], "render", f);
    expect(first.code).toBe(2);
    expect(first.text).toContain("film render --approve");
    expect(f.video.requests).toHaveLength(0);
    const second = await run(["examples/film.yaml", "--dir", dir, "--approve"], "render", f);
    expect(second.code).toBe(0);
    expect(f.video.requests).toHaveLength(10);
  });

  it("assemble re-runs only grading and assembly", async () => {
    const dir = await project();
    await run(["examples/film.yaml", "--dir", dir], "render", fakes());
    const f = fakes();
    const r = await run(["examples/film.yaml", "--dir", dir], "assemble", f);
    expect(r.code).toBe(0);
    expect(f.image.requests.length + f.video.requests.length).toBe(0);
  });

  it("explains missing pieces instead of crashing", async () => {
    expect((await run(["--help"])).code).toBe(0);
    expect((await run([join(tmpRoot(), "none.yaml")])).text).toContain("Cannot find");
    expect((await run(["examples/film.yaml", "--dir", tmpRoot()], "render", fakes())).text).toContain("Run film plan first");
    expect((await run(["--nonsense"])).code).toBe(1);
  });

  it("tells the user which env var to set when a paid provider has no key", async () => {
    const dir = await project();
    const providers = join(tmpRoot(), "providers.yaml");
    writeFileSync(
      providers,
      'image:\n  enabled: null\n  providers: {}\nvideo:\n  enabled: runway-video\n  providers:\n    runway-video: { model: gen4.5, ratios: ["1280:720"] }\naudio:\n  enabled: null\n  providers: {}\n',
    );
    const r = await run(["examples/film.yaml", "--dir", dir, "--providers", providers, "--dry-run"], "render", {
      image: new FakeImage(),
      env: {},
    });
    expect(r.code).toBe(1);
    expect(r.text).toContain("RUNWAYML_API_SECRET");
  });
});

describe("film resume", () => {
  it("skips planning when there is a shot list and no API key, and just renders", async () => {
    const dir = await project();
    const client = new FakeClient();
    const lines: string[] = [];
    const code = await resumeCommand(["examples/film.yaml", "--dir", dir], (l) => lines.push(l), {
      env: {},
      plan: { client },
      render: { ...fakes(), sleep: async () => {} },
    });
    expect(code).toBe(0);
    expect(client.calls).toHaveLength(0);
    expect(lines.join("\n")).toContain("Done:");
  });

  it("plans first when there is no shot list, and explains the missing API key", async () => {
    const lines: string[] = [];
    const code = await resumeCommand(["examples/film.yaml", "--dir", tmpRoot()], (l) => lines.push(l), { env: {} });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("ANTHROPIC_API_KEY");
  });

  it("plans (making no calls for finished work) and then renders when a key is set", async () => {
    const dir = await project();
    const client = new FakeClient();
    const code = await resumeCommand(["examples/film.yaml", "--dir", dir], () => {}, {
      env: { ANTHROPIC_API_KEY: "k" },
      plan: { client, sleep: async () => {} },
      render: { ...fakes(), sleep: async () => {} },
    });
    expect(code).toBe(0);
    expect(client.calls).toHaveLength(0);
  });
});
