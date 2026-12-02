/**
 * Shared rate-limit error. Every provider adapter must map its own rate-limit /
 * overload failures to this so the queue can back off and resume.
 */
export class RateLimitError extends Error {
  /** Milliseconds until it is safe to retry, if the server told us. */
  readonly retryAfterMs?: number;

  constructor(message: string, opts: { retryAfterMs?: number } = {}) {
    super(message);
    this.name = "RateLimitError";
    if (opts.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }
}

/** Thrown to stop the whole queue cleanly (for example, a stage exceeded its token budget). */
export class AbortQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AbortQueueError";
  }
}

/** Parse a Retry-After value (delta-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfter(
  value: string | number | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? Math.max(0, value * 1000) : undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function readHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const h = headers as { get?: (n: string) => string | null | undefined } & Record<string, unknown>;
  if (typeof h.get === "function") return h.get(name) ?? undefined;
  const found = Object.entries(h).find(([k]) => k.toLowerCase() === name);
  return typeof found?.[1] === "string" ? found[1] : undefined;
}

/**
 * Recognise a rate-limit failure: our own RateLimitError, an HTTP 429/529, or a
 * usage-limit message. Returns null for every other kind of error.
 */
export function toRateLimitError(err: unknown, now: number = Date.now()): RateLimitError | null {
  if (err instanceof RateLimitError) return err;
  if (!err || typeof err !== "object") return null;
  const e = err as Record<string, unknown>;
  const status = e.status ?? e.statusCode;
  const message = typeof e.message === "string" ? e.message : String(err);
  const looksLimited =
    status === 429 || status === 529 || /usage limit|rate.?limit|overloaded/i.test(message);
  if (!looksLimited) return null;
  const retryAfterMs = parseRetryAfter(readHeader(e.headers, "retry-after"), now);
  return new RateLimitError(message, retryAfterMs === undefined ? {} : { retryAfterMs });
}
