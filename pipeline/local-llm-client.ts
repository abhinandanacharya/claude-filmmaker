import type { ModelClient, ModelRequest, ModelResponse } from "./claude-client.js";
import { RateLimitError } from "./errors.js";

/**
 * ModelClient that calls a local or self-hosted HTTP endpoint (e.g. a Jupyter/Colab
 * notebook running an open-weights LLM via transformers/llama.cpp/vLLM).
 *
 * Expects POST JSON: { model, system, user, maxTokens }
 * Returns JSON:      { text, inputTokens?, outputTokens? }
 */
export class LocalHttpClient implements ModelClient {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;

  constructor(url: string, fetchImpl: typeof fetch = fetch) {
    this.url = url;
    this.fetchImpl = fetchImpl;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: req.model,
        system: req.system,
        user: req.user,
        maxTokens: req.maxTokens,
      }),
    });

    if (res.status === 429) {
      throw new RateLimitError(`Local LLM endpoint rate-limited (429)`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Local LLM endpoint returned HTTP ${res.status}: ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      text?: string;
      inputTokens?: number;
      outputTokens?: number;
    };
    if (typeof data.text !== "string") {
      throw new Error("Local LLM endpoint response must include a string 'text' field.");
    }
    return {
      text: data.text,
      inputTokens: data.inputTokens ?? Math.ceil((req.system.length + req.user.length) / 4),
      outputTokens: data.outputTokens ?? Math.ceil(data.text.length / 4),
    };
  }
}
