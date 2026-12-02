import { describe, expect, it } from "vitest";
import { AnthropicClient } from "../pipeline/claude-client.js";
import { RateLimitError } from "../pipeline/errors.js";

interface Captured {
  url: string;
  init: RequestInit;
}

function clientReturning(make: () => Response, captured: Captured[] = []): AnthropicClient {
  const fakeFetch = (async (url: string, init: RequestInit) => {
    captured.push({ url, init });
    return make();
  }) as unknown as typeof fetch;
  return new AnthropicClient("sk-test-secret", { fetch: fakeFetch });
}

const req = { model: "some-model", system: "SYS", user: "USER", maxTokens: 123 };
const ok = (body: object) => new Response(JSON.stringify(body), { status: 200 });

describe("AnthropicClient", () => {
  it("sends model, max_tokens, a cacheable system block and the user message", async () => {
    const captured: Captured[] = [];
    const client = clientReturning(() => ok({ content: [{ type: "text", text: "hi" }], usage: {} }), captured);
    await client.complete(req);
    const call = captured[0]!;
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-test-secret");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(call.init.body as string);
    expect(body.model).toBe("some-model");
    expect(body.max_tokens).toBe(123);
    expect(body.system).toEqual([{ type: "text", text: "SYS", cache_control: { type: "ephemeral" } }]);
    expect(body.messages).toEqual([{ role: "user", content: "USER" }]);
  });

  it("returns the text and totals all input token kinds", async () => {
    const client = clientReturning(() =>
      ok({
        content: [{ type: "text", text: "a" }, { type: "text", text: "b" }],
        usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 2, output_tokens: 7 },
      }),
    );
    expect(await client.complete(req)).toEqual({ text: "ab", inputTokens: 17, outputTokens: 7 });
  });

  it("maps 429 to RateLimitError and reads retry-after", async () => {
    const client = clientReturning(() => new Response("slow", { status: 429, headers: { "retry-after": "30" } }));
    const err = await client.complete(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterMs).toBe(30_000);
  });

  it("maps 529 (overloaded) to RateLimitError", async () => {
    const client = clientReturning(() => new Response("busy", { status: 529 }));
    expect(await client.complete(req).catch((e: unknown) => e)).toBeInstanceOf(RateLimitError);
  });

  it("raises a plain error for other failures, without leaking the API key", async () => {
    const client = clientReturning(() => new Response("bad request body", { status: 400 }));
    const err = (await client.complete(req).catch((e: unknown) => e)) as Error;
    expect(err).not.toBeInstanceOf(RateLimitError);
    expect(err.message).toContain("400");
    expect(err.message).not.toContain("sk-test-secret");
  });

  it("rejects replies cut off at max_tokens and empty replies", async () => {
    const cut = clientReturning(() => ok({ content: [{ type: "text", text: "{" }], stop_reason: "max_tokens" }));
    await expect(cut.complete(req)).rejects.toThrow(/cut off/);
    const empty = clientReturning(() => ok({ content: [] }));
    await expect(empty.complete(req)).rejects.toThrow(/empty/);
  });

  it("refuses an empty API key", () => {
    expect(() => new AnthropicClient("")).toThrow(/empty/);
  });
});
