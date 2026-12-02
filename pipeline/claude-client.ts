import { RateLimitError, parseRetryAfter } from "./errors.js";

export interface ModelRequest {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}

export interface ModelResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/** Anything that can answer a prompt: the real API, a manual-mode bridge, or a test double. */
export interface ModelClient {
  complete(req: ModelRequest): Promise<ModelResponse>;
}

interface ApiReply {
  content?: { type: string; text?: string }[];
  stop_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

export interface AnthropicClientOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
}

/**
 * Minimal Messages API client built on fetch (no SDK dependency). Maps 429/529
 * to RateLimitError so the queue can back off and resume. The system prompt is
 * marked cacheable so the style guide and bible are cheap on repeat calls.
 */
export class AnthropicClient implements ModelClient {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(apiKey: string, opts: AnthropicClientOptions = {}) {
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is empty");
    this.apiKey = apiKey;
    this.fetchImpl = opts.fetch ?? fetch;
    this.baseUrl = opts.baseUrl ?? "https://api.anthropic.com";
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxTokens,
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: req.user }],
      }),
    });

    if (res.status === 429 || res.status === 529) {
      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
      throw new RateLimitError(`Anthropic API returned ${res.status}`, retryAfterMs === undefined ? {} : { retryAfterMs });
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      throw new Error(`Anthropic API error ${res.status}: ${body}`);
    }

    const data = (await res.json()) as ApiReply;
    if (data.stop_reason === "max_tokens") {
      throw new Error("model reply was cut off at max_tokens; raise the limit or shrink the request");
    }
    const text = (data.content ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
    if (!text.trim()) throw new Error("model returned an empty reply");
    const u = data.usage ?? {};
    return {
      text,
      inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      outputTokens: u.output_tokens ?? 0,
    };
  }
}
