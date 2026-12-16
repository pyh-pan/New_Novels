import {
  AppError,
  type ConfigPort,
  type LLMCompleteInput,
  type LLMCompleteResult,
  type LLMModelTier,
  type LLMProviderPort,
  type LLMStreamChunk,
  type LLMUsage
} from "@new-novels/ports";
import { COWORK_FAST_MODEL, COWORK_PRIMARY_MODEL } from "./config-cowork";

export const COWORK_PRIMARY_CHAT_ENDPOINT =
  "https://maas.devops.rednote.life/gateway-v2/v1/chat/completions";
export const COWORK_FAST_CHAT_ENDPOINT =
  "https://maas.devops.xiaohongshu.com/gateway-v2/v1/chat/completions";

interface MaasChatChoice {
  message?: { content?: string | null };
  delta?: { content?: string | null };
  finish_reason?: string | null;
}

interface MaasChatPayload {
  model?: string;
  choices?: MaasChatChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  Code?: number | string;
  Error?: unknown;
  Message?: string;
  error?: unknown;
}

function getEndpointAndModel(
  tier: LLMModelTier,
  config: ConfigPort
): { endpoint: string; model: string } {
  if (tier === "fast") {
    return {
      endpoint: COWORK_FAST_CHAT_ENDPOINT,
      model: config.getFastModelName() || COWORK_FAST_MODEL
    };
  }
  return {
    endpoint: COWORK_PRIMARY_CHAT_ENDPOINT,
    model: config.getPrimaryModelName() || COWORK_PRIMARY_MODEL
  };
}

function extractPseudo200Error(payload: MaasChatPayload): string | null {
  if (payload.Error !== undefined && payload.Error !== null) {
    return typeof payload.Error === "string" ? payload.Error : JSON.stringify(payload.Error);
  }
  if (payload.error !== undefined && payload.error !== null) {
    return typeof payload.error === "string" ? payload.error : JSON.stringify(payload.error);
  }
  if (
    payload.Code !== undefined &&
    payload.Code !== null &&
    payload.Code !== 0 &&
    payload.Code !== "0" &&
    payload.Code !== "OK"
  ) {
    return `Gateway business error Code=${String(payload.Code)}${payload.Message ? `: ${payload.Message}` : ""}`;
  }
  return null;
}

function buildRequestBody(
  model: string,
  input: LLMCompleteInput,
  stream: boolean
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: input.maxTokens,
    stream
  };
  if (input.temperature !== undefined) {
    body.temperature = input.temperature;
  }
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
  return body;
}

export interface CoworkMaasLLMOptions {
  config: ConfigPort;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class CoworkMaasLLMAdapter implements LLMProviderPort {
  private readonly config: ConfigPort;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: CoworkMaasLLMOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  isEnabled(): boolean {
    return this.config.isTextAiEnabled();
  }

  private requireApiKey(): string {
    const key = this.config.getTextApiKey();
    if (!key) {
      throw new AppError(
        "TEXT_AI_UNAVAILABLE",
        503,
        "Text AI service is unavailable: ai.api_key is not configured"
      );
    }
    return key;
  }

  private createTimeoutSignal(callerSignal?: AbortSignal): {
    signal: AbortSignal;
    cleanup: () => void;
  } {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("LLM request timeout")), this.timeoutMs);

    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }

    return {
      signal: controller.signal,
      cleanup: () => {
        clearTimeout(timer);
        if (callerSignal) {
          callerSignal.removeEventListener("abort", onCallerAbort);
        }
      }
    };
  }

  async complete(input: LLMCompleteInput): Promise<LLMCompleteResult> {
    const apiKey = this.requireApiKey();
    const { endpoint, model } = getEndpointAndModel(input.tier, this.config);
    const { signal, cleanup } = this.createTimeoutSignal(input.signal);

    try {
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-key": apiKey
        },
        body: JSON.stringify(buildRequestBody(model, input, false)),
        signal
      });

      const rawText = await response.text();
      if (!response.ok) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork MaaS HTTP ${response.status} for model ${model}`,
          {
            retryable: response.status >= 500 || response.status === 429,
            details: { status: response.status, model, snippet: rawText.slice(0, 300) }
          }
        );
      }

      let payload: MaasChatPayload;
      try {
        payload = JSON.parse(rawText) as MaasChatPayload;
      } catch {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork MaaS returned non-JSON payload for model ${model}`,
          { retryable: true }
        );
      }

      const businessError = extractPseudo200Error(payload);
      if (businessError) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork MaaS gateway error (${model}): ${businessError}`,
          {
            retryable: true,
            details: { model, code: payload.Code }
          }
        );
      }

      const choice = payload.choices?.[0];
      const text = choice?.message?.content;
      if (typeof text !== "string") {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork MaaS response missing choices[0].message.content for ${model}`,
          { retryable: true }
        );
      }

      return {
        text,
        model: payload.model || model,
        finishReason: choice?.finish_reason ?? null,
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
        `CoWork MaaS network failure for ${model}: ${err instanceof Error ? err.message : String(err)}`,
        { retryable: true, cause: err }
      );
    } finally {
      cleanup();
    }
  }

  async *stream(input: LLMCompleteInput): AsyncIterable<LLMStreamChunk> {
    const apiKey = this.requireApiKey();
    const { endpoint, model } = getEndpointAndModel(input.tier, this.config);
    const { signal, cleanup } = this.createTimeoutSignal(input.signal);

    try {
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "api-key": apiKey
        },
        body: JSON.stringify(buildRequestBody(model, input, true)),
        signal
      });

      if (!response.ok) {
        const snippet = await response.text().catch(() => "");
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork MaaS stream HTTP ${response.status} for model ${model}`,
          {
            retryable: response.status >= 500 || response.status === 429,
            details: { status: response.status, model, snippet: snippet.slice(0, 300) }
          }
        );
      }

      // Guard against pseudo-200 JSON error body returned instead of SSE stream.
      const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
      if (contentType.includes("application/json")) {
        const rawJson = await response.text();
        const payload = JSON.parse(rawJson) as MaasChatPayload;
        const businessError = extractPseudo200Error(payload);
        if (businessError) {
          throw new AppError(
            "AI_UPSTREAM_UNAVAILABLE",
            502,
            `CoWork MaaS gateway error (${model}): ${businessError}`,
            { retryable: true, details: { model, code: payload.Code } }
          );
        }
        const singleText = payload.choices?.[0]?.message?.content;
        if (typeof singleText === "string" && singleText.length > 0) {
          yield { type: "delta", text: singleText };
        }
        yield {
          type: "done",
          model: payload.model || model,
          finishReason: payload.choices?.[0]?.finish_reason ?? "stop",
          usage: {
            inputTokens: Number(payload.usage?.prompt_tokens ?? 0),
            outputTokens: Number(payload.usage?.completion_tokens ?? 0)
          }
        };
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork MaaS stream returned empty body for ${model}`,
          { retryable: true }
        );
      }

      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let resolvedModel = model;
      let finishReason: string | null = null;
      let usage: LLMUsage = { inputTokens: 0, outputTokens: 0 };

      const processLine = (rawLine: string): LLMStreamChunk | "DONE" | null => {
        const line = rawLine.trim();
        if (!line || line.startsWith(":")) return null;

        // Also catch raw JSON error lines sent without `data:` prefix.
        if (line.startsWith("{")) {
          const parsedObj = JSON.parse(line) as MaasChatPayload;
          const businessErr = extractPseudo200Error(parsedObj);
          if (businessErr) {
            throw new AppError(
              "AI_UPSTREAM_UNAVAILABLE",
              502,
              `CoWork MaaS stream error (${model}): ${businessErr}`,
              { retryable: true, details: { model, code: parsedObj.Code } }
            );
          }
          return null;
        }

        if (!line.startsWith("data:")) return null;
        const dataStr = line.slice(5).trim();
        if (!dataStr) return null;
        if (dataStr === "[DONE]") return "DONE";

        const parsed = JSON.parse(dataStr) as MaasChatPayload;
        const businessErr = extractPseudo200Error(parsed);
        if (businessErr) {
          throw new AppError(
            "AI_UPSTREAM_UNAVAILABLE",
            502,
            `CoWork MaaS stream error (${model}): ${businessErr}`,
            { retryable: true, details: { model, code: parsed.Code } }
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
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        const deltaText = choice?.delta?.content ?? choice?.message?.content;
        if (typeof deltaText === "string" && deltaText.length > 0) {
          return { type: "delta", text: deltaText };
        }
        return null;
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const ev = processLine(line);
          if (ev === "DONE") {
            yield { type: "done", model: resolvedModel, finishReason, usage };
            return;
          }
          if (ev) yield ev;
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          const ev = processLine(line);
          if (ev === "DONE") break;
          if (ev) yield ev;
        }
      }

      yield { type: "done", model: resolvedModel, finishReason, usage };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        "AI_UPSTREAM_UNAVAILABLE",
        502,
        `CoWork MaaS stream failure for ${model}: ${err instanceof Error ? err.message : String(err)}`,
        { retryable: true, cause: err }
      );
    } finally {
      cleanup();
    }
  }
}
