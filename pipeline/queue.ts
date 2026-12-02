import { AbortQueueError, toRateLimitError } from "./errors.js";
import type { Checkpoint, Stage } from "./checkpoint.js";

export const RESUME_HINT = "Run: film resume";

export interface TaskContext {
  id: string;
  stage: Stage;
  inputHash: string;
  /** 1-based attempt number for this task. */
  attempt: number;
}

/** Does the work and returns the output path, relative to the film root. */
export type Handler = (ctx: TaskContext) => Promise<string>;

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
}

/** Exponential backoff with equal jitter: result is in [exp/2, exp]. */
export function backoffMs(
  attempt: number,
  opts: BackoffOptions = {},
  random: () => number = Math.random,
): number {
  const base = opts.baseMs ?? 1000;
  const max = opts.maxMs ?? 60_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp / 2 + (random() * exp) / 2);
}

export interface QueueOptions {
  handlers: Partial<Record<Stage, Handler>>;
  /** Only run pending tasks of these stages (default: all). */
  stages?: readonly Stage[];
  /** Maximum number of tasks to run concurrently. Default 1 (sequential). */
  concurrency?: number;
  /** Tries per task for ordinary errors (rate limits do not count). Default 3. */
  maxAttempts?: number;
  /** Longest single rate-limit wait we will sit through. Default 15 min. */
  maxWaitMs?: number;
  /** Consecutive rate limits tolerated before exiting cleanly. Default 5. */
  maxRateLimitRetries?: number;
  backoff?: BackoffOptions;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  checkOutput?: (stage: Stage, absolutePath: string) => void;
  log?: (message: string) => void;
}

export type QueueResult =
  | { status: "complete"; done: number; failed: string[] }
  | { status: "paused"; reason: string; resume: typeof RESUME_HINT; pending: number }
  | { status: "aborted"; reason: string; pending: number };

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Run pending tasks in order until none are left or a rate limit forces a clean
 * exit. Never repeats `done` tasks. Does not try to evade limits: it waits for
 * the reset when known and short enough, otherwise saves position and exits.
 */
export async function runQueue(store: Checkpoint, opts: QueueOptions): Promise<QueueResult> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const maxWaitMs = opts.maxWaitMs ?? 15 * 60_000;
  const maxRateLimitRetries = opts.maxRateLimitRetries ?? 5;
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? 1));
  const sleep = opts.sleep ?? realSleep;
  const random = opts.random ?? Math.random;
  const log = opts.log ?? (() => {});
  let rateLimitStreak = 0;
  let stopped: QueueResult | null = null;

  const pause = (reason: string): QueueResult => {
    log(`${reason}\n${RESUME_HINT}`);
    return { status: "paused", reason, resume: RESUME_HINT, pending: store.summary().pending };
  };

  const worker = async (): Promise<void> => {
    while (!stopped) {
      const id = store.nextPending(opts.stages);
      if (id === undefined) break;

      const queued = store.get(id);
      const handler = opts.handlers[queued.stage];
      if (!handler) {
        store.markFailed(id, `no handler registered for stage "${queued.stage}"`);
        continue;
      }

      const running = store.markRunning(id);
      try {
        const output = await handler({
          id,
          stage: running.stage,
          inputHash: running.input_hash,
          attempt: running.attempts,
        });
        const check = opts.checkOutput;
        store.markDone(id, output, check ? (abs) => check(running.stage, abs) : undefined);
        rateLimitStreak = 0;
        log(`done ${id}`);
      } catch (err) {
        if (err instanceof AbortQueueError) {
          store.markPending(id, err.message, { refundAttempt: true });
          log(err.message);
          if (!stopped) stopped = { status: "aborted", reason: err.message, pending: store.summary().pending };
          return;
        }
        const limit = toRateLimitError(err);
        if (limit) {
          store.markPending(id, limit.message, { refundAttempt: true });
          rateLimitStreak++;
          if (rateLimitStreak > maxRateLimitRetries) {
            if (!stopped) stopped = pause(`Rate limit persisted after ${maxRateLimitRetries} retries.`);
            return;
          }
          if (limit.retryAfterMs !== undefined) {
            if (limit.retryAfterMs > maxWaitMs) {
              if (!stopped) {
                stopped = pause(`Rate limit resets in ${Math.ceil(limit.retryAfterMs / 1000)}s, longer than we will wait.`);
              }
              return;
            }
            log(`rate limited on ${id}; waiting ${limit.retryAfterMs}ms (retry-after)`);
            await sleep(limit.retryAfterMs);
          } else {
            const wait = backoffMs(rateLimitStreak, opts.backoff, random);
            log(`rate limited on ${id}; backing off ${wait}ms`);
            await sleep(wait);
          }
          continue;
        }

        rateLimitStreak = 0;
        const message = err instanceof Error ? err.message : String(err);
        if (running.attempts >= maxAttempts) {
          store.markFailed(id, message);
          log(`failed ${id}: ${message}`);
        } else {
          store.markPending(id, message);
          await sleep(backoffMs(running.attempts, opts.backoff, random));
        }
      }
    }
  };

  if (concurrency === 1) {
    await worker();
  } else {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }
  if (stopped) return stopped;

  const summary = store.summary();
  const failed = Object.entries(store.snapshot().tasks)
    .filter(([, t]) => t.status === "failed")
    .map(([id]) => id);
  return { status: "complete", done: summary.done, failed };
}
