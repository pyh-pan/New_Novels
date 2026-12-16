import {
  AppError,
  type LLMCompleteInput,
  type LLMCompleteResult,
  type LLMProviderPort,
  type LLMStreamChunk,
  type LLMUsage
} from "@new-novels/ports";
import type { EnvConfigAdapter } from "./config-env";

interface OpenAIChatPayload {
  model?: string;
  choices?: Array<{
    message?: { content?: string | null };
    delta?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: { message?: string; code?: string };
}

export interface MultiProviderOpenAIOptions {
  config: EnvConfigAdapter;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class MultiProviderOpenAIAdapter implements LLMProviderPort {
  private readonly config: EnvConfigAdapter;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: MultiProviderOpenAIOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  isEnabled(): boolean {
    return this.config.isTextAiEnabled();
  }

  private resolveTier(tier: "primary" | "fast"): { url: string; model: string } {
    if (tier === "fast") {
      return {
        url: `${this.config.getFastBaseUrl()}/chat/completions`,
        model: this.config.getFastModelName()
      };
    }
    return {
      url: `${this.config.getPrimaryBaseUrl()}/chat/completions`,
      model: this.config.getPrimaryModelName()
    };
  }

  private requireApiKey(): string {
    const key = this.config.getTextApiKey();
    if (!key) {
      throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI API key is not configured");
    }
    return key;
  }

  async complete(input: LLMCompleteInput): Promise<LLMCompleteResult> {
    const apiKey = this.requireApiKey();
    const { url, model } = this.resolveTier(input.tier);

    const body: Record<string, unknown> = {
      model,
      messages: input.messages,
      max_tokens: input.maxTokens,
      stream: false
    };
    if (input.temperature !== undefined) body.temperature = input.temperature;
    if (input.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: input.jsonSchema.name,
          schema: input.jsonSchema.schema,
          strict: true
        }
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("LLM timeout")), this.timeoutMs);
    const onAbort = () => controller.abort(input.signal?.reason);
    input.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const rawText = await res.text();
      if (!res.ok) {
        throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, `LLM upstream HTTP ${res.status}`, {
          retryable: res.status >= 500 || res.status === 429,
          details: { model, status: res.status, snippet: rawText.slice(0, 300) }
        });
      }

      const payload = JSON.parse(rawText) as OpenAIChatPayload;
      if (payload.error) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          payload.error.message ?? "LLM upstream returned error payload",
          { retryable: true }
        );
      }

      const text = payload.choices?.[0]?.message?.content;
      if (typeof text !== "string") {
        throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, "LLM response missing text content", {
          retryable: true
        });
      }

      return {
        text,
        model: payload.model || model,
        finishReason: payload.choices?.[0]?.finish_reason ?? null,
        usage: {
          inputTokens: Number(payload.usage?.prompt_tokens ?? 0),
          outputTokens: Number(payload.usage?.completion_tokens ?? 0)
        }
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        "AI_UPSTREAM_UNAVAILABLE",
        502,
        `LLM network error: ${err instanceof Error ? err.message : String(err)}`,
        { retryable: true, cause: err }
      );
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  async *stream(input: LLMCompleteInput): AsyncIterable<LLMStreamChunk> {
    const apiKey = this.requireApiKey();
    const { url, model } = this.resolveTier(input.tier);

    const body: Record<string, unknown> = {
      model,
      messages: input.messages,
      max_tokens: input.maxTokens,
      stream: true
    };
    if (input.temperature !== undefined) body.temperature = input.temperature;

    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: input.signal
    });

    if (!res.ok) {
      throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, `LLM stream HTTP ${res.status}`, {
        retryable: res.status >= 500 || res.status === 429
      });
    }

    const reader = res.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let resolvedModel = model;
    let finishReason: string | null = null;
    let usage: LLMUsage = { inputTokens: 0, outputTokens: 0 };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") {
          yield { type: "done", model: resolvedModel, finishReason, usage };
          return;
        }
        const parsed = JSON.parse(data) as OpenAIChatPayload;
        if (parsed.error) {
          throw new AppError(
            "AI_UPSTREAM_UNAVAILABLE",
            502,
            parsed.error.message ?? "LLM stream error",
            { retryable: true }
          );
        }
        if (parsed.model) resolvedModel = parsed.model;
        if (parsed.usage) {
          usage = {
            inputTokens: Number(parsed.usage.prompt_tokens ?? usage.inputTokens),
            outputTokens: Number(parsed.usage.completion_tokens ?? usage.outputTokens)
          };
        }
        const choice = parsed.choices?.[0];
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        const delta = choice?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          yield { type: "delta", text: delta };
        }
      }
    }

    yield { type: "done", model: resolvedModel, finishReason, usage };
  }
}
