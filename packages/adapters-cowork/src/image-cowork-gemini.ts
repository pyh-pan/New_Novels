import {
  AppError,
  type ConfigPort,
  type ImageGenerateInput,
  type ImageGenerateResult,
  type ImageGenerationPort
} from "@new-novels/ports";
import { COWORK_IMAGE_MODEL } from "./config-cowork";

export const COWORK_GEMINI_IMAGE_ENDPOINT =
  "https://maas.devops.rednote.life/gateway-v2/genai/v1beta/models/gemini-3.1-flash-image:generateContent";

interface GeminiInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: GeminiPart[];
    };
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
  Code?: number | string;
  Error?: unknown;
  Message?: string;
  error?: unknown;
}

export interface CoworkGeminiImageOptions {
  config: ConfigPort;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class CoworkGeminiImageAdapter implements ImageGenerationPort {
  private readonly config: ConfigPort;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: CoworkGeminiImageOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 90_000;
  }

  isEnabled(): boolean {
    return this.config.isImageAiEnabled();
  }

  async generate(input: ImageGenerateInput): Promise<ImageGenerateResult> {
    // Image key is strictly independent; NEVER fallback to text key.
    const imageApiKey = this.config.getImageApiKey();
    if (!imageApiKey) {
      throw new AppError(
        "IMAGE_AI_UNAVAILABLE",
        503,
        "Image AI service is unavailable: ai.image_api_key is not configured"
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("Image generation timeout")),
      this.timeoutMs
    );
    const onAbort = () => controller.abort(input.signal?.reason);
    if (input.signal) {
      if (input.signal.aborted) {
        controller.abort(input.signal.reason);
      } else {
        input.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    try {
      const aspectHint = input.aspectRatio ? ` Aspect ratio: ${input.aspectRatio}.` : "";
      const body = {
        contents: [
          {
            role: "user",
            parts: [{ text: `${input.prompt}${aspectHint}` }]
          }
        ],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          maxOutputTokens: 2048
        }
      };

      const response = await this.fetchImpl(COWORK_GEMINI_IMAGE_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": imageApiKey
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      const rawText = await response.text();
      if (!response.ok) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork Gemini Image HTTP ${response.status}`,
          {
            retryable: response.status >= 500 || response.status === 429,
            details: { status: response.status, snippet: rawText.slice(0, 300) }
          }
        );
      }

      let payload: GeminiGenerateContentResponse;
      try {
        payload = JSON.parse(rawText) as GeminiGenerateContentResponse;
      } catch {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          "CoWork Gemini Image returned non-JSON payload",
          { retryable: true }
        );
      }

      if (
        payload.Error !== undefined &&
        payload.Error !== null
      ) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork Gemini Image error: ${typeof payload.Error === "string" ? payload.Error : JSON.stringify(payload.Error)}`,
          { retryable: true, details: { code: payload.Code } }
        );
      }
      if (payload.error !== undefined && payload.error !== null) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork Gemini Image error: ${typeof payload.error === "string" ? payload.error : JSON.stringify(payload.error)}`,
          { retryable: true }
        );
      }
      if (
        payload.Code !== undefined &&
        payload.Code !== null &&
        payload.Code !== 0 &&
        payload.Code !== "0" &&
        payload.Code !== "OK"
      ) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          `CoWork Gemini Image business error Code=${String(payload.Code)}${payload.Message ? `: ${payload.Message}` : ""}`,
          { retryable: true, details: { code: payload.Code } }
        );
      }

      if (payload.promptFeedback?.blockReason) {
        throw new AppError(
          "INVALID_REQUEST",
          422,
          `Image prompt was rejected by safety filter: ${payload.promptFeedback.blockReason}`
        );
      }

      const candidate = payload.candidates?.[0];
      if (candidate?.finishReason === "SAFETY") {
        throw new AppError(
          "INVALID_REQUEST",
          422,
          "Image generation was blocked by safety policy"
        );
      }

      const parts = candidate?.content?.parts ?? [];
      for (const part of parts) {
        const inline = part.inlineData ?? part.inline_data;
        if (inline?.data) {
          const mimeType = inline.mimeType ?? inline.mime_type ?? "image/png";
          const bytes = Buffer.from(inline.data, "base64");
          if (bytes.length > 0) {
            return {
              bytes,
              mimeType,
              model: COWORK_IMAGE_MODEL
            };
          }
        }
      }

      throw new AppError(
        "AI_UPSTREAM_UNAVAILABLE",
        502,
        "CoWork Gemini Image response did not contain inline image data",
        { retryable: true }
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        "AI_UPSTREAM_UNAVAILABLE",
        502,
        `CoWork Gemini Image failure: ${err instanceof Error ? err.message : String(err)}`,
        { retryable: true, cause: err }
      );
    } finally {
      clearTimeout(timer);
      if (input.signal) {
        input.signal.removeEventListener("abort", onAbort);
      }
    }
  }
}
