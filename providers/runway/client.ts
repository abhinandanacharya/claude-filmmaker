import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import { RateLimitError, parseRetryAfter } from "../../pipeline/errors.js";
import type { JobStatus } from "../types.js";

// Verified against the official Runway Dev API reference (docs.dev.runwayml.com/api):
// Bearer auth, required X-Runway-Version header, async tasks polled on GET /v1/tasks/{id}
// (not more often than every 5 s), output URLs expire after 24-48 h so they are downloaded.
export const RUNWAY_BASE_URL = "https://api.dev.runwayml.com";
export const RUNWAY_API_VERSION = "2024-11-06";
/** Limit for a data URI image in the API (characters). */
const MAX_DATA_URI_CHARS = 5_242_880;

export type RunwayStatus = "PENDING" | "THROTTLED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";

export interface RunwayTask {
  id: string;
  status: RunwayStatus;
  output?: string[];
  failure?: string;
  failureCode?: string;
  cost?: { credits: number };
}

export class RunwayTaskFailedError extends Error {
  readonly failureCode: string | undefined;
  constructor(message: string, failureCode?: string) {
    super(message);
    this.name = "RunwayTaskFailedError";
    this.failureCode = failureCode;
  }
}

export interface RunwayClientOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Wait between status polls. The API docs say not to expect updates more often than 5 s. */
  pollMs?: number;
  /** Give up waiting for one task after this long. */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function statusOf(s: RunwayStatus): JobStatus {
  if (s === "SUCCEEDED") return "done";
  if (s === "FAILED" || s === "CANCELLED") return "failed";
  return s === "RUNNING" ? "running" : "queued"; // PENDING, THROTTLED
}

export class RunwayClient {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(apiKey: string, opts: RunwayClientOptions = {}) {
    if (!apiKey) throw new Error("Runway API key is empty");
    this.apiKey = apiKey;
    this.fetchImpl = opts.fetch ?? fetch;
    this.baseUrl = opts.baseUrl ?? RUNWAY_BASE_URL;
    this.pollMs = Math.max(5000, opts.pollMs ?? 5000);
    this.timeoutMs = opts.timeoutMs ?? 15 * 60_000;
    this.sleep = opts.sleep ?? realSleep;
  }

  private headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.apiKey}`,
      "x-runway-version": RUNWAY_API_VERSION,
      "content-type": "application/json",
    };
  }

  private async fail(res: Response, what: string): Promise<never> {
    if (res.status === 429 || res.status === 529) {
      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
      throw new RateLimitError(`Runway ${what} returned ${res.status}`, retryAfterMs === undefined ? {} : { retryAfterMs });
    }
    throw new Error(`Runway ${what} failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }

  /** Start a generation task (e.g. path "/v1/image_to_video"). Returns the task id. */
  async createTask(path: string, body: object): Promise<{ id: string; estimatedCredits?: number }> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    if (!res.ok) return this.fail(res, `POST ${path}`);
    const data = (await res.json()) as { id?: string; estimatedCost?: { credits?: number } };
    if (!data.id) throw new Error("Runway response had no task id");
    const credits = data.estimatedCost?.credits;
    return credits === undefined ? { id: data.id } : { id: data.id, estimatedCredits: credits };
  }

  async getTask(id: string): Promise<RunwayTask> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/tasks/${id}`, { headers: this.headers() });
    if (!res.ok) return this.fail(res, "GET task");
    return (await res.json()) as RunwayTask;
  }

  /** Poll until the task succeeds; throws RunwayTaskFailedError on FAILED/CANCELLED. */
  async waitForTask(id: string): Promise<RunwayTask> {
    let waited = 0;
    for (;;) {
      const task = await this.getTask(id);
      if (task.status === "SUCCEEDED") return task;
      if (task.status === "FAILED" || task.status === "CANCELLED") {
        throw new RunwayTaskFailedError(
          `Runway task ${id} ${task.status.toLowerCase()}: ${task.failure ?? "no reason given"}`,
          task.failureCode,
        );
      }
      if (waited >= this.timeoutMs) throw new Error(`Runway task ${id} did not finish within ${Math.round(this.timeoutMs / 1000)}s`);
      await this.sleep(this.pollMs);
      waited += this.pollMs;
    }
  }

  async download(url: string, outPath: string): Promise<void> {
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new Error(`could not download Runway output (${res.status})`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, Buffer.from(await res.arrayBuffer()));
  }
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** Encode a local image as a data URI, refusing images over the API's size limit. */
export function imageToDataUri(path: string): string {
  const mime = MIME[extname(path).toLowerCase()] ?? "image/png";
  const uri = `data:${mime};base64,${readFileSync(path).toString("base64")}`;
  if (uri.length > MAX_DATA_URI_CHARS) {
    throw new Error(`image ${path} is too large to send as a data URI (limit 5 MB encoded); use a smaller render width`);
  }
  return uri;
}

/** The supported ratio ("w:h") whose aspect is closest to width x height. */
export function nearestRatio(width: number, height: number, ratios: string[]): string {
  const want = width / height;
  let best = ratios[0];
  let bestDiff = Infinity;
  for (const r of ratios) {
    const [w, h] = r.split(":").map(Number);
    if (!w || !h) continue;
    const diff = Math.abs(Math.log(w / h / want));
    if (diff < bestDiff) {
      best = r;
      bestDiff = diff;
    }
  }
  if (!best) throw new Error("no usable ratios configured for the provider");
  return best;
}
