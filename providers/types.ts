/** Shared adapter contract (AI_AGENT_INSTRUCTION.md section 5.5). */
export interface ProviderLimits {
  maxClipSeconds?: number;
  rpm?: number;
  concurrency?: number;
}

export type JobStatus = "queued" | "running" | "done" | "failed";

export interface Provider<Req, Res> {
  name: string;
  /** True when a call costs money. Paid providers require explicit approval before animation. */
  paid: boolean;
  /**
   * Run one generation to completion and write the result to the request's outPath.
   * Adapters must map provider rate-limit errors to RateLimitError.
   */
  generate(req: Req): Promise<Res>;
  status(jobId: string): Promise<JobStatus>;
  /** `amount` is null when the price is unknown (not configured). */
  estimateCost(req: Req): { amount: number | null; currency: string };
  limits(): ProviderLimits;
}

export interface ImageRequest {
  prompt: string;
  width: number;
  height: number;
  /** Absolute path the image must be written to. */
  outPath: string;
  /** Paths of reference images (e.g. character looks), if the provider supports them. */
  referenceImages?: string[];
  /** Short text for placeholder cards. */
  label?: string;
  /** Palette colours (#rrggbb) for placeholder cards. */
  palette?: string[];
}
export interface ImageResult {
  path: string;
}

export interface VideoRequest {
  /** First-frame image. */
  imagePath: string;
  prompt: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  outPath: string;
}
export interface VideoResult {
  path: string;
  /** Duration actually requested from the provider (it may clamp the request). */
  durationSec: number;
}

export type ImageProvider = Provider<ImageRequest, ImageResult>;
export type VideoProvider = Provider<VideoRequest, VideoResult>;
