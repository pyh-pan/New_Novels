import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@new-novels/ports";
import {
  COWORK_FAST_CHAT_ENDPOINT,
  COWORK_FAST_MODEL,
  COWORK_GEMINI_IMAGE_ENDPOINT,
  COWORK_IMAGE_MODEL,
  COWORK_PRIMARY_CHAT_ENDPOINT,
  COWORK_PRIMARY_MODEL,
  CoworkConfigAdapter,
  CoworkGeminiImageAdapter,
  CoworkMaasLLMAdapter,
  CoworkSsoAuthAdapter,
  parseCoworkUserinfoHeader
} from "../src/index";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nn-cowork-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CoworkConfigAdapter", () => {
  it("parses exact 6 db.properties keys including URL-reserved password characters", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, "db.properties"),
      [
        "# platform injected",
        "db.type=postgresql",
        "db.host=10.20.30.40",
        "db.port=5433",
        "db.username=app_user",
        "db.password=p@ss:w/rd?with#special=chars",
        "db.database=new_novels_prod"
      ].join("\n"),
      "utf8"
    );

    const cfg = new CoworkConfigAdapter({ rootDir: dir });
    const pg = cfg.getPostgresConfig();
    expect(pg).toEqual({
      host: "10.20.30.40",
      port: 5433,
      database: "new_novels_prod",
      user: "app_user",
      password: "p@ss:w/rd?with#special=chars",
      maxPoolSize: 12
    });
    // Missing ai.properties must not throw and must report disabled cleanly.
    expect(cfg.isTextAiEnabled()).toBe(false);
    expect(cfg.isImageAiEnabled()).toBe(false);
    expect(cfg.getTextApiKey()).toBeNull();
    expect(cfg.getImageApiKey()).toBeNull();
  });

  it("reads ai.api_key and ai.image_api_key independently without text-key fallback", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, "ai.properties"),
      ["ai.api_key=text-secret-123", "# no image key"].join("\n"),
      "utf8"
    );

    const cfg = new CoworkConfigAdapter({ rootDir: dir });
    expect(cfg.isTextAiEnabled()).toBe(true);
    expect(cfg.getTextApiKey()).toBe("text-secret-123");
    expect(cfg.isImageAiEnabled()).toBe(false);
    expect(cfg.getImageApiKey()).toBeNull();

    fs.writeFileSync(
      path.join(dir, "ai.properties"),
      ["ai.api_key=text-secret-123", "ai.image_api_key=img-secret-456"].join("\n"),
      "utf8"
    );
    expect(cfg.isImageAiEnabled()).toBe(true);
    expect(cfg.getImageApiKey()).toBe("img-secret-456");
  });
});

describe("CoworkSsoAuthAdapter", () => {
  it("decodes latin1-encoded UTF-8 Chinese Decrypted-Userinfo header without mojibake", async () => {
    const rawUtf8Json = JSON.stringify({
      userId: "sso_8899",
      username: "lin_tanzhang",
      nickname: "林探长",
      email: "lin@xiaohongshu.com",
      avatar: "https://cdn.example.com/lin.png"
    });
    // Simulate CoWork Guard HTTP layer interpreting UTF-8 bytes as latin-1 string.
    const latin1Header = Buffer.from(rawUtf8Json, "utf8").toString("latin1");

    const parsed = parseCoworkUserinfoHeader(latin1Header);
    expect(parsed.providerSubject).toBe("sso_8899");
    expect(parsed.displayName).toBe("林探长");
    expect(parsed.handle).toBe("lin_tanzhang");
    expect(parsed.email).toBe("lin@xiaohongshu.com");

    const upsertSpy = vi.fn(async (sso) => ({
      id: "11111111-1111-4111-8111-111111111111",
      displayName: sso.displayName,
      handle: sso.handle,
      email: sso.email,
      avatarUrl: sso.avatarUrl,
      role: "player" as const
    }));
    const adapter = new CoworkSsoAuthAdapter({ upsertUser: upsertSpy });
    const headers = new Headers();
    headers.set("Decrypted-Userinfo", latin1Header);

    const principal = await adapter.authenticate(headers);
    expect(principal).toEqual({
      userId: "11111111-1111-4111-8111-111111111111",
      displayName: "林探长",
      handle: "lin_tanzhang",
      email: "lin@xiaohongshu.com",
      avatarUrl: "https://cdn.example.com/lin.png",
      role: "player",
      authMode: "cowork_sso"
    });
    expect(upsertSpy).toHaveBeenCalledTimes(1);
  });

  it("prioritizes displayName over username and emailAlias per CoWork SSO spec", () => {
    const raw = Buffer.from(
      JSON.stringify({
        userId: "u_99",
        username: "lin_inspector",
        displayName: "林探长",
        emailAlias: "lin",
        email: "lin@xiaohongshu.com"
      }),
      "utf8"
    ).toString("latin1");
    const parsed = parseCoworkUserinfoHeader(raw);
    expect(parsed.displayName).toBe("林探长");
    expect(parsed.handle).toBe("lin_inspector");
  });

  it("throws 401 UNAUTHENTICATED when Decrypted-Userinfo header is missing or invalid", async () => {
    const adapter = new CoworkSsoAuthAdapter({
      upsertUser: async () => {
        throw new Error("should not be called");
      }
    });

    await expect(adapter.authenticate(new Headers())).rejects.toMatchObject({
      name: "AppError",
      code: "UNAUTHENTICATED",
      status: 401
    });

    const badHeaders = new Headers({ "Decrypted-Userinfo": "not-json" });
    await expect(adapter.authenticate(badHeaders)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      status: 401
    });

    const missingIdHeaders = new Headers({
      "Decrypted-Userinfo": JSON.stringify({ email: "only@example.com" })
    });
    await expect(adapter.authenticate(missingIdHeaders)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      status: 401
    });
  });
});

describe("CoworkMaasLLMAdapter", () => {
  it("routes primary and fast tiers to exact CoWork gateway endpoints with api-key header", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "ai.properties"), "ai.api_key=k-text-01\n", "utf8");
    const config = new CoworkConfigAdapter({ rootDir: dir });

    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      });
      return new Response(
        JSON.stringify({
          model: (JSON.parse(String(init?.body ?? "{}")) as { model: string }).model,
          choices: [{ message: { content: "推理回复" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 8 }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const llm = new CoworkMaasLLMAdapter({ config, fetchImpl: mockFetch });
    const r1 = await llm.complete({
      tier: "primary",
      messages: [{ role: "user", content: "你好" }],
      maxTokens: 256
    });
    const r2 = await llm.complete({
      tier: "fast",
      messages: [{ role: "user", content: "判定" }],
      maxTokens: 128
    });

    expect(r1.text).toBe("推理回复");
    expect(r1.model).toBe(COWORK_PRIMARY_MODEL);
    expect(r2.model).toBe(COWORK_FAST_MODEL);
    expect(calls[0]?.url).toBe(COWORK_PRIMARY_CHAT_ENDPOINT);
    expect(calls[0]?.headers["api-key"]).toBe("k-text-01");
    expect(calls[1]?.url).toBe(COWORK_FAST_CHAT_ENDPOINT);
    expect(calls[1]?.headers["api-key"]).toBe("k-text-01");
  });

  it("throws 503 TEXT_AI_UNAVAILABLE when ai.api_key is absent", async () => {
    const dir = makeTempDir();
    const config = new CoworkConfigAdapter({ rootDir: dir });
    const llm = new CoworkMaasLLMAdapter({ config });

    await expect(
      llm.complete({
        tier: "primary",
        messages: [{ role: "user", content: "test" }],
        maxTokens: 64
      })
    ).rejects.toMatchObject({ code: "TEXT_AI_UNAVAILABLE", status: 503 });
  });

  it("detects HTTP 200 pseudo-200 { Code, Error } business errors on complete() and stream()", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "ai.properties"), "ai.api_key=k-text-02\n", "utf8");
    const config = new CoworkConfigAdapter({ rootDir: dir });

    const pseudo200Fetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ Code: 42901, Error: { Message: "Quota exceeded" } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const llm = new CoworkMaasLLMAdapter({ config, fetchImpl: pseudo200Fetch });

    await expect(
      llm.complete({
        tier: "primary",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 64
      })
    ).rejects.toMatchObject({ code: "AI_UPSTREAM_UNAVAILABLE", status: 502 });

    await expect(async () => {
      for await (const _chunk of llm.stream({
        tier: "primary",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 64
      })) {
        // Should throw before yielding text.
      }
    }).rejects.toMatchObject({ code: "AI_UPSTREAM_UNAVAILABLE", status: 502 });
  });

  it("parses chunked SSE stream deltas (including split multi-byte UTF-8) and [DONE]", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "ai.properties"), "ai.api_key=k-text-03\n", "utf8");
    const config = new CoworkConfigAdapter({ rootDir: dir });

    const sseText = [
      `data: ${JSON.stringify({ model: COWORK_PRIMARY_MODEL, choices: [{ delta: { content: "第一段：" } }] })}`,
      "",
      `data: ${JSON.stringify({ model: COWORK_PRIMARY_MODEL, choices: [{ delta: { content: "凶手在书房。" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 15 } })}`,
      "",
      "data: [DONE]",
      ""
    ].join("\n");
    const fullBytes = Buffer.from(sseText, "utf8");

    const streamFetch: typeof fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Intentionally cut through UTF-8 multi-byte characters in small slices.
          for (let i = 0; i < fullBytes.length; i += 11) {
            controller.enqueue(fullBytes.subarray(i, Math.min(i + 11, fullBytes.length)));
          }
          controller.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" }
      });
    };

    const llm = new CoworkMaasLLMAdapter({ config, fetchImpl: streamFetch });
    const deltas: string[] = [];
    let finalUsage: { inputTokens: number; outputTokens: number } | undefined;

    for await (const chunk of llm.stream({
      tier: "primary",
      messages: [{ role: "user", content: "发生了什么？" }],
      maxTokens: 200
    })) {
      if (chunk.type === "delta" && chunk.text) deltas.push(chunk.text);
      if (chunk.type === "done") finalUsage = chunk.usage;
    }

    expect(deltas.join("")).toBe("第一段：凶手在书房。");
    expect(finalUsage).toEqual({ inputTokens: 20, outputTokens: 15 });
  });
});

describe("CoworkGeminiImageAdapter", () => {
  it("refuses to fallback to text key and throws 503 IMAGE_AI_UNAVAILABLE when image key is missing", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "ai.properties"), "ai.api_key=only-text-key\n", "utf8");
    const config = new CoworkConfigAdapter({ rootDir: dir });
    const img = new CoworkGeminiImageAdapter({ config });

    expect(img.isEnabled()).toBe(false);
    await expect(img.generate({ prompt: "Victorian manor cover" })).rejects.toThrow(AppError);
    await expect(img.generate({ prompt: "Victorian manor cover" })).rejects.toMatchObject({
      code: "IMAGE_AI_UNAVAILABLE",
      status: 503
    });
  });

  it("calls Gemini 3.1 Flash Image endpoint with x-goog-api-key and decodes inlineData bytes", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, "ai.properties"),
      "ai.api_key=text-k\nai.image_api_key=img-k-99\n",
      "utf8"
    );
    const config = new CoworkConfigAdapter({ rootDir: dir });
    const fakePngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42]);

    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = typeof input === "string" ? input : input.toString();
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  { text: "Generated editorial cover" },
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: fakePngBytes.toString("base64")
                    }
                  }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const img = new CoworkGeminiImageAdapter({ config, fetchImpl: mockFetch });
    const result = await img.generate({
      prompt: "Warm editorial ink illustration of Hunter's Lodge",
      aspectRatio: "3:4"
    });

    expect(capturedUrl).toBe(COWORK_GEMINI_IMAGE_ENDPOINT);
    expect(capturedHeaders["x-goog-api-key"]).toBe("img-k-99");
    expect(capturedBody.generationConfig).toEqual({
      responseModalities: ["TEXT", "IMAGE"],
      maxOutputTokens: 2048
    });
    expect(result.model).toBe(COWORK_IMAGE_MODEL);
    expect(result.mimeType).toBe("image/png");
    expect(result.bytes.equals(fakePngBytes)).toBe(true);
  });
});
