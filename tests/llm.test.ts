import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { BudgetExceededError, TokenMeter } from "../pipeline/budget.js";
import { ContentCache } from "../pipeline/cache.js";
import { LlmRunner, type LlmCall } from "../pipeline/llm.js";
import { RateLimitError } from "../pipeline/errors.js";
import { TierAvailability } from "../pipeline/router.js";
import { FakeClient, testModels } from "./fake-client.js";
import { tmpRoot } from "./helpers.js";

function setup(caps: Record<string, number> = {}) {
  const client = new FakeClient();
  client.replyOverride = () => "reply";
  const meter = new TokenMeter(caps);
  const availability = new TierAvailability();
  const llm = new LlmRunner({
    client,
    models: testModels(),
    preset: "balanced",
    cache: new ContentCache(join(tmpRoot(), "cache")),
    meter,
    availability,
  });
  return { client, meter, availability, llm };
}

const call = (over: Partial<LlmCall<string>> = {}): LlmCall<string> => ({
  task: "scene_writing",
  stage: "scenes",
  system: "sys",
  user: "TASK: scene\nSCENE_NUMBER: 1",
  maxTokens: 100,
  parse: (r) => r.toUpperCase(),
  ...over,
});

describe("LlmRunner", () => {
  it("routes by task and uses the model name from config", async () => {
    const { client, llm } = setup();
    const r = await llm.run(call());
    expect(r).toMatchObject({ value: "REPLY", cached: false, model: "model-m" });
    expect(client.calls[0]?.model).toBe("model-m");
  });

  it("answers identical requests from the cache with zero calls and zero tokens", async () => {
    const { client, meter, llm } = setup();
    await llm.run(call());
    const again = await llm.run(call());
    expect(again.cached).toBe(true);
    expect(client.calls).toHaveLength(1);
    expect(meter.used("scenes")).toBe(150);
  });

  it("does not cache a reply that fails validation, so the retry asks again", async () => {
    const { client, meter, llm } = setup();
    const strict = call({
      parse: () => {
        throw new Error("invalid");
      },
    });
    await expect(llm.run(strict)).rejects.toThrow("invalid");
    await expect(llm.run(strict)).rejects.toThrow("invalid");
    expect(client.calls).toHaveLength(2);
    expect(meter.used("scenes")).toBe(300); // failed replies are still paid for
  });

  it("re-asks when a cached reply no longer passes a stricter parser", async () => {
    const { client, llm } = setup();
    await llm.run(call());
    const stricter = call({
      parse: (r) => {
        if (r === "reply") throw new Error("stricter");
        return r;
      },
    });
    await expect(llm.run(stricter)).rejects.toThrow("stricter");
    expect(client.calls).toHaveLength(2);
  });

  it("falls back to the next tier after a rate limit on the preferred one", async () => {
    const { client, availability, llm } = setup();
    client.failOn = (n) => (n === 1 ? new RateLimitError("429", { retryAfterMs: 5000 }) : undefined);
    await expect(llm.run(call())).rejects.toBeInstanceOf(RateLimitError);
    expect(availability.isAvailable("medium")).toBe(false);
    const second = await llm.run(call());
    expect(second.model).toBe("model-s"); // scene_writing falls back to small
  });

  it("throws a RateLimitError when every model for the task is limited", async () => {
    const { availability, llm } = setup();
    availability.markLimited("medium", 60_000);
    availability.markLimited("small", 60_000);
    await expect(llm.run(call())).rejects.toThrow(/rate-limited right now/);
  });

  it("keeps a paid reply in the cache even when the stage budget aborts", async () => {
    const { client, llm } = setup({ scenes: 10 });
    await expect(llm.run(call())).rejects.toBeInstanceOf(BudgetExceededError);
    expect(client.calls).toHaveLength(1);
    const retry = await llm.run(call()); // same cache: the next run costs nothing
    expect(retry.cached).toBe(true);
    expect(client.calls).toHaveLength(1);
  });
});
