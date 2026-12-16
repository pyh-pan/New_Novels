import {
  AppError,
  type ImageGenerateInput,
  type ImageGenerateResult,
  type ImageGenerationPort
} from "@new-novels/ports";
import type { EnvConfigAdapter } from "./config-env";

interface OpenAIImagePayload {
  data?: Array<{ b64_json?: string; url?: string }>;
  error?: { message?: string };
}

export interface PublicImageAdapterOptions {
  config: EnvConfigAdapter;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Cloud public image generation adapter (OpenAI-compatible `/images/generations`).
 * Uses independent `config.getImageApiKey()` — never falls back to text key.
 */
export class PublicImageAdapter implements ImageGenerationPort {
  private readonly config: EnvConfigAdapter;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: PublicImageAdapterOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 90_000;
  }

  isEnabled(): boolean {
    return this.config.isImageAiEnabled();
  }

  async generate(input: ImageGenerateInput): Promise<ImageGenerateResult> {
    const apiKey = this.config.getImageApiKey();
    if (!apiKey) {
      throw new AppError("IMAGE_AI_UNAVAILABLE", 503, "Image AI API key is not configured");
    }

    const model = this.config.getImageModelName();
    const url = `${this.config.getImageBaseUrl()}/images/generations`;
    const size =
      input.aspectRatio === "16:9"
        ? "1536x1024"
        : input.aspectRatio === "3:4"
          ? "1024x1536"
          : "1024x1024";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Image timeout")), this.timeoutMs);
    const onAbort = () => controller.abort(input.signal?.reason);
    input.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          prompt: input.prompt,
          size,
          response_format: "b64_json"
        }),
        signal: controller.signal
      });

      const rawText = await res.text();
      if (!res.ok) {
        throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, `Image upstream HTTP ${res.status}`, {
          retryable: res.status >= 500 || res.status === 429,
          details: { status: res.status, snippet: rawText.slice(0, 300) }
        });
      }

      const payload = JSON.parse(rawText) as OpenAIImagePayload;
      if (payload.error) {
        throw new AppError(
          "AI_UPSTREAM_UNAVAILABLE",
          502,
          payload.error.message ?? "Image generation error",
          { retryable: true }
        );
      }

      const first = payload.data?.[0];
      if (first?.b64_json) {
        return {
          bytes: Buffer.from(first.b64_json, "base64"),
          mimeType: "image/png",
          model
        };
      }
      if (first?.url) {
        const imgRes = await this.fetchImpl(first.url, { signal: controller.signal });
        if (!imgRes.ok) {
          throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, "Failed to download generated image", {
            retryable: true
          });
        }
        const buf = Buffer.from(await imgRes.arrayBuffer());
        return {
          bytes: buf,
          mimeType: imgRes.headers.get("content-type") ?? "image/png",
          model
        };
      }

      throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, "Image response missing data payload", {
        retryable: true
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        "AI_UPSTREAM_UNAVAILABLE",
        502,
        `Image generation error: ${err instanceof Error ? err.message : String(err)}`,
        { retryable: true, cause: err }
      );
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }
}
