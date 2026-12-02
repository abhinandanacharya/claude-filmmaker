import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createImageProvider, createVideoProvider, loadProvidersConfig } from "../providers/index.js";
import { tmpRoot } from "./helpers.js";

const write = (text: string): string => {
  const p = join(tmpRoot(), "providers.yaml");
  writeFileSync(p, text);
  return p;
};

describe("provider registry", () => {
  it("loads the shipped config and creates the free local providers by default", () => {
    const cfg = loadProvidersConfig();
    const image = createImageProvider(cfg, { env: {} });
    const video = createVideoProvider(cfg, { env: {} });
    expect([image.name, image.paid]).toEqual(["local-card", false]);
    expect([video.name, video.paid]).toEqual(["local-kenburns", false]);
  });

  it("creates Runway providers from config when the API key env var is set", () => {
    const cfg = loadProvidersConfig();
    cfg.video.enabled = "runway-video";
    cfg.image.enabled = "runway-image";
    const env = { RUNWAYML_API_SECRET: "k" };
    const video = createVideoProvider(cfg, { env });
    expect(video.name).toBe("runway-video");
    expect(video.limits().maxClipSeconds).toBe(10);
    expect(createImageProvider(cfg, { env }).paid).toBe(true);
  });

  it("explains which env var to set when the key is missing, without asking for it in a file", () => {
    const cfg = loadProvidersConfig();
    cfg.video.enabled = "runway-video";
    expect(() => createVideoProvider(cfg, { env: {} })).toThrow(/RUNWAYML_API_SECRET/);
  });

  it("rejects unknown or disabled providers with a helpful message", () => {
    const cfg = loadProvidersConfig();
    cfg.video.enabled = "magic-video";
    expect(() => createVideoProvider(cfg, { env: {} })).toThrow(/Unknown video provider "magic-video".*local-kenburns/);
    cfg.image.enabled = null;
    expect(() => createImageProvider(cfg, { env: {} })).toThrow(/No image provider is enabled/);
  });

  it("rejects an invalid providers.yaml and a missing file", () => {
    expect(() => loadProvidersConfig(write("image: 3\n"))).toThrow(/invalid/);
    expect(() => loadProvidersConfig("/nope/providers.yaml")).toThrow(/cannot read/);
  });

  it("requires list settings for Runway providers", () => {
    const cfg = loadProvidersConfig(
      write(
        "image:\n  enabled: null\n  providers: {}\nvideo:\n  enabled: runway-video\n  providers:\n    runway-video: { model: gen4.5 }\naudio:\n  enabled: null\n  providers: {}\n",
      ),
    );
    expect(() => createVideoProvider(cfg, { env: { RUNWAYML_API_SECRET: "k" } })).toThrow(/ratios/);
  });
});
