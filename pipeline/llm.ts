import { TokenMeter } from "./budget.js";
import { ContentCache } from "./cache.js";
import type { Stage } from "./checkpoint.js";
import type { ModelClient, ModelResponse } from "./claude-client.js";
import type { ModelsConfig, Preset } from "./config.js";
import { RateLimitError, toRateLimitError } from "./errors.js";
import { TierAvailability, selectModel } from "./router.js";

export interface LlmDeps {
  client: ModelClient;
  models: ModelsConfig;
  preset: Preset;
  cache: ContentCache;
  meter: TokenMeter;
  availability: TierAvailability;
}

export interface LlmCall<T> {
  /** Routing task from config/models.yaml, e.g. "scene_writing". */
  task: string;
  stage: Stage;
  system: string;
  user: string;
  maxTokens: number;
  /** Turns the raw reply into a value, throwing if it is invalid. Only valid replies are cached. */
  parse: (reply: string) => T;
}

const DEFAULT_LIMIT_WAIT_MS = 60_000;

/**
 * The one place a model call happens: pick a model by routing and availability,
 * serve identical requests from the content cache, count tokens against the
 * stage budget, and remember rate-limited tiers so the next try falls back.
 */
export class LlmRunner {
  private readonly deps: LlmDeps;

  constructor(deps: LlmDeps) {
    this.deps = deps;
  }

  async run<T>(call: LlmCall<T>): Promise<{ value: T; cached: boolean; model: string }> {
    const { client, models, preset, cache, meter, availability } = this.deps;
    const pick = selectModel(models, call.task, preset, availability.unavailable());
    if (!pick) throw new RateLimitError(`every model for "${call.task}" is rate-limited right now`);

    const key = cache.key(call.stage, {
      model: pick.model,
      system: call.system,
      user: call.user,
      maxTokens: call.maxTokens,
    });
    const hit = cache.get(key);
    if (hit !== undefined) {
      try {
        return { value: call.parse(hit), cached: true, model: pick.model };
      } catch {
        // cached reply no longer valid (e.g. stricter validator): fall through and ask again
      }
    }

    let reply: ModelResponse;
    try {
      reply = await client.complete({
        model: pick.model,
        system: call.system,
        user: call.user,
        maxTokens: call.maxTokens,
      });
    } catch (err) {
      const limit = toRateLimitError(err);
      if (limit) {
        availability.markLimited(pick.tier, limit.retryAfterMs ?? DEFAULT_LIMIT_WAIT_MS);
        throw limit;
      }
      throw err;
    }

    let value: T;
    try {
      value = call.parse(reply.text);
    } catch (err) {
      meter.record(call.stage, reply.inputTokens, reply.outputTokens); // the failed reply was still paid for
      throw err;
    }
    cache.set(key, reply.text); // cache before metering so a paid reply is never lost to a budget abort
    meter.record(call.stage, reply.inputTokens, reply.outputTokens);
    return { value, cached: false, model: pick.model };
  }
}
