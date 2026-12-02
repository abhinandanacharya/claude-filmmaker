import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { findRepoRoot } from "../local-tools/paths.js";
import { validate } from "../local-tools/validate.js";
import { createHttpImage } from "./image/http-image.js";
import { createLocalCard } from "./image/local-card.js";
import { createRunwayImage } from "./image/runway-image.js";
import { RunwayClient, type RunwayClientOptions } from "./runway/client.js";
import type { ImageProvider, VideoProvider } from "./types.js";
import { createHttpVideo } from "./video/http-video.js";
import { createLocalKenBurns } from "./video/local-kenburns.js";
import { createRunwayVideo } from "./video/runway-video.js";

export type {
  ImageProvider,
  ImageRequest,
  ImageResult,
  JobStatus,
  Provider,
  ProviderLimits,
  VideoProvider,
  VideoRequest,
  VideoResult,
} from "./types.js";

export interface ProviderSection {
  enabled: string | null;
  providers: Record<string, Record<string, unknown>>;
}
export interface ProvidersConfig {
  image: ProviderSection;
  video: ProviderSection;
  audio: ProviderSection;
}

export interface FactoryContext {
  env: Record<string, string | undefined>;
  /** Test hooks passed to network clients. */
  runway?: RunwayClientOptions;
}

type Options = Record<string, unknown>;

const str = (o: Options, k: string, fallback?: string): string => {
  const v = o[k];
  if (typeof v === "string" && v) return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`providers.yaml: "${k}" is required`);
};
const num = (o: Options, k: string, fallback: number): number => (typeof o[k] === "number" ? (o[k] as number) : fallback);
const numOrNull = (o: Options, k: string): number | null => (typeof o[k] === "number" ? (o[k] as number) : null);
const strList = (o: Options, k: string): string[] => {
  const v = o[k];
  if (Array.isArray(v) && v.every((x) => typeof x === "string") && v.length) return v as string[];
  throw new Error(`providers.yaml: "${k}" must be a non-empty list of strings`);
};

function runwayClient(o: Options, ctx: FactoryContext): RunwayClient {
  const envName = str(o, "api_key_env", "RUNWAYML_API_SECRET");
  const key = ctx.env[envName];
  if (!key) throw new Error(`Set the ${envName} environment variable to use this Runway provider (never put the key in a file).`);
  return new RunwayClient(key, ctx.runway);
}

// To add a provider: write an adapter in providers/ and register it here, then add it to config/providers.yaml.
const imageFactories: Record<string, (o: Options, ctx: FactoryContext) => ImageProvider> = {
  "local-card": () => createLocalCard(),
  "http-image": (o, ctx) => {
    const envName = str(o, "url_env", "COLAB_IMAGE_URL");
    const url = ctx.env[envName] ?? str(o, "default_url", "http://127.0.0.1:8787/image");
    return createHttpImage({ url });
  },
  "runway-image": (o, ctx) =>
    createRunwayImage({
      client: runwayClient(o, ctx),
      model: str(o, "model"),
      ratios: strList(o, "ratios"),
      creditsPerImage: numOrNull(o, "credits_per_image"),
      usdPerCredit: num(o, "usd_per_credit", 0.01),
    }),
};

const videoFactories: Record<string, (o: Options, ctx: FactoryContext) => VideoProvider> = {
  "local-kenburns": () => createLocalKenBurns(),
  "http-video": (o, ctx) => {
    const envName = str(o, "url_env", "COLAB_VIDEO_URL");
    const url = ctx.env[envName] ?? str(o, "default_url", "http://127.0.0.1:8787/video");
    return createHttpVideo({ url });
  },
  "runway-video": (o, ctx) =>
    createRunwayVideo({
      client: runwayClient(o, ctx),
      model: str(o, "model"),
      ratios: strList(o, "ratios"),
      minSeconds: num(o, "min_seconds", 2),
      maxSeconds: num(o, "max_seconds", 10),
      creditsPerSecond: numOrNull(o, "credits_per_second"),
      usdPerCredit: num(o, "usd_per_credit", 0.01),
    }),
};

export function loadProvidersConfig(path: string = join(findRepoRoot(), "config", "providers.yaml")): ProvidersConfig {
  let parsed: unknown;
  try {
    parsed = parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = validate("providers", parsed);
  if (!result.valid) throw new Error(`${path} is invalid: ${result.errors.join("; ")}`);
  return parsed as ProvidersConfig;
}

function pick<T>(kind: string, section: ProviderSection, factories: Record<string, (o: Options, ctx: FactoryContext) => T>, ctx: FactoryContext): T {
  const name = section.enabled;
  if (!name) throw new Error(`No ${kind} provider is enabled in config/providers.yaml.`);
  const factory = factories[name];
  if (!factory) throw new Error(`Unknown ${kind} provider "${name}". Available: ${Object.keys(factories).join(", ")}.`);
  return factory(section.providers[name] ?? {}, ctx);
}

export const createImageProvider = (cfg: ProvidersConfig, ctx: FactoryContext): ImageProvider =>
  pick("image", cfg.image, imageFactories, ctx);
export const createVideoProvider = (cfg: ProvidersConfig, ctx: FactoryContext): VideoProvider =>
  pick("video", cfg.video, videoFactories, ctx);
