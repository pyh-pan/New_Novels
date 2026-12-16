import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  saveHintsResponseSchema,
  textHighlightDtoSchema,
  type CasePackageV2,
  type GameSaveSnapshot,
  type TurnSseEvent
} from "@new-novels/contracts";
import { buildAnchorRef, lintCasePackageV2 } from "@new-novels/domain";
import {
  AppError,
  type ConfigPort,
  type ImageGenerateInput,
  type ImageGenerateResult,
  type ImageGenerationPort,
  type LLMCompleteInput,
  type LLMCompleteResult,
  type LLMProviderPort,
  type LLMStreamChunk,
  type PostgresConnectionConfig,
  type RuntimePorts
} from "@new-novels/ports";
import {
  CoworkSsoAuthAdapter,
  PgLoBlobStorage,
  PgSkipLockedJobQueue
} from "@new-novels/adapters-cowork";
import { createApiApp, type ApiAppHandle } from "../src/app";
import {
  createInitPgClient,
  createPgPool,
  initDb,
  seedCasesFromDir
} from "../src/db/index";

const PG_CONFIG: PostgresConnectionConfig = {
  host: "localhost",
  port: 5432,
  database: "new_novels_test",
  user: process.env.USER || "panyihang",
  password: "",
  maxPoolSize: 12
};

const STAGE1_CSP =
  "frame-ancestors 'self' https://*.xiaohongshu.com https://*.xhscdn.com";

function encodeSsoHeader(payload: Record<string, unknown>): string {
  // Simulate CoWork Guard's latin1-encoded UTF-8 JSON header
  const utf8Json = JSON.stringify(payload);
  return Buffer.from(utf8Json, "utf8").toString("latin1");
}

function parseSseText<T>(raw: string): T[] {
  const events: T[] = [];
  for (const block of raw.split("\n\n")) {
    let eventName = "";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      const trimmed = line.trimEnd();
      if (!trimmed || trimmed.startsWith(":")) continue;
      if (trimmed.startsWith("event:")) eventName = trimmed.slice(6).trim();
      else if (trimmed.startsWith("data:")) dataLines.push(trimmed.slice(5).trimStart());
    }
    if (eventName && dataLines.length > 0) {
      events.push({ event: eventName, data: JSON.parse(dataLines.join("\n")) } as T);
    }
  }
  return events;
}

class ScriptedLLM implements LLMProviderPort {
  enabled = true;
  completeCalls: LLMCompleteInput[] = [];
  streamCalls: LLMStreamChunk[][] = [];
  streamHandler?: (input: LLMCompleteInput) => AsyncIterable<LLMStreamChunk>;
  completeHandler?: (input: LLMCompleteInput) => Promise<LLMCompleteResult>;

  isEnabled(): boolean {
    return this.enabled;
  }

  async complete(input: LLMCompleteInput): Promise<LLMCompleteResult> {
    this.completeCalls.push(input);
    if (!this.enabled) {
      throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI disabled in test");
    }
    if (this.completeHandler) {
      return this.completeHandler(input);
    }
    return {
      text: "我明白你的意思，请先核对现场记录。",
      model: input.tier === "fast" ? "glm-5.3-flash" : "gpt-6.1-sol",
      finishReason: "stop",
      usage: { inputTokens: 12, outputTokens: 10 }
    };
  }

  async *stream(input: LLMCompleteInput): AsyncIterable<LLMStreamChunk> {
    if (!this.enabled) {
      throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI disabled in test");
    }
    if (this.streamHandler) {
      for await (const chunk of this.streamHandler(input)) {
        yield chunk;
      }
      return;
    }
    yield { type: "delta", text: "当时我正在书房外走廊整理茶具。" };
    yield { type: "delta", text: "听到声响后我立刻赶了过去，并没有看到其他人靠近。" };
    yield {
      type: "done",
      model: "gpt-6.1-sol",
      finishReason: "stop",
      usage: { inputTokens: 30, outputTokens: 28 }
    };
  }
}

class ScriptedImageGen implements ImageGenerationPort {
  enabled = true;
  calls: ImageGenerateInput[] = [];

  isEnabled(): boolean {
    return this.enabled;
  }

  async generate(input: ImageGenerateInput): Promise<ImageGenerateResult> {
    this.calls.push(input);
    if (!this.enabled) {
      throw new AppError("IMAGE_AI_UNAVAILABLE", 503, "Image AI disabled in test");
    }
    // 1x1 PNG minimal binary
    const pngBytes = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
      "hex"
    );
    return {
      bytes: pngBytes,
      mimeType: "image/png",
      model: "gemini-3.1-flash-image"
    };
  }
}

function makeCleanMinimalCase(slug: string): CasePackageV2 {
  const p0 = "雾夜九点，钟楼书房内传来一声沉闷异响，老馆长倒在橡木书桌旁。";
  const p1 = "管家称书房侧门一直反锁，但窗台边留着一串沾有湿泥的窄鞋印。";
  const p2 = "次日清晨，侦探在壁炉灰烬里发现半张未烧尽的保险单回执。";
  return {
    manifest: {
      schemaVersion: "case-package/v2",
      slug,
      title: "钟楼雾夜疑案",
      subtitle: "书房与灰烬中的线索",
      synopsis: "老馆长在雾夜遇害，所有门锁完好，唯有窗台脚印与灰烬残片指向隐秘真凶。",
      language: "zh-CN",
      entryActKey: "act-1",
      entryChapterKey: "chapter-1",
      tags: ["adapted", "mystery"],
      source: {
        title: "钟楼雾夜原稿",
        author: "林木",
        origin: "generated_from_source",
        rightsStatus: "original",
        rightsNote: "测试原创"
      }
    },
    globalContext: {
      era: "1920s",
      setting: "老城钟楼书房",
      casePremise: "老馆长于雾夜九点在书房遇害，侦探需揭开密室与动机。",
      toneRules: ["保持古典推理克制语调"],
      generalKeywords: ["脚印", "灰烬", "保险单"]
    },
    victims: [
      { key: "victim-curator", name: "周老馆长", role: "钟楼馆长", causeOfDeath: "钝器击打" }
    ],
    acts: [
      {
        key: "act-1",
        sortOrder: 0,
        title: "第一幕：雾夜书房",
        summary: "勘查书房窗台并盘问管家",
        availableAgentKeys: ["general", "agent-butler"],
        lockedFactKeys: [],
        entryBeats: ["检查窗台脚印"]
      },
      {
        key: "act-2",
        sortOrder: 1,
        title: "第二幕：灰烬回执",
        summary: "核对保险单动机与时间线",
        availableAgentKeys: ["general", "agent-butler"],
        lockedFactKeys: [],
        entryBeats: ["追问管家保险单"]
      }
    ],
    chapters: [
      {
        key: "chapter-1",
        sortOrder: 0,
        title: "第一章 雾夜异响",
        subtitle: "九点整",
        bodyMarkdown: `${p0}\n\n${p1}`,
        paragraphs: [
          { index: 0, text: p0, charCount: p0.length },
          { index: 1, text: p1, charCount: p1.length }
        ],
        availableFromStart: true,
        unlockActKey: null
      },
      {
        key: "chapter-2",
        sortOrder: 1,
        title: "第二章 灰烬残片",
        subtitle: "清晨",
        bodyMarkdown: p2,
        paragraphs: [{ index: 0, text: p2, charCount: p2.length }],
        availableFromStart: false,
        unlockActKey: "act-2"
      }
    ],
    agents: [
      {
        key: "general",
        type: "general",
        sortOrder: 0,
        name: "卷宗助理",
        publicRole: "案卷梳理与线索提示",
        aliases: ["助理"],
        promptVersion: "agent-runtime/v3",
        lieStrategy: [],
        personality: {
          speechStyle: "客观简练",
          emotionalBaseline: "冷静",
          stressResponse: "回归物证",
          evasiveHabits: []
        },
        emotionalArc: {
          calm: "有条理地汇总物证",
          guarded: "提醒注意矛盾点",
          cornered: "坚持只看确凿证据"
        },
        styleAnchors: ["请先核对书房现场与证人证词中的矛盾。"],
        publicBackground: ["负责记录钟楼现场勘查摘要"],
        coverStory: [],
        deflectionDirectives: ["不得直接替侦探宣布真凶"],
        guardrailSecrets: [],
        pressureProfile: { baseline: 0, thresholds: { guarded: 3, cornered: 6 }, increaseRules: [] },
        revealRules: []
      },
      {
        key: "agent-butler",
        type: "npc",
        sortOrder: 1,
        name: "顾管家",
        publicRole: "钟楼管家",
        aliases: ["管家"],
        promptVersion: "agent-runtime/v3",
        lieStrategy: ["强调侧门反锁"],
        personality: {
          speechStyle: "恭敬却谨慎",
          emotionalBaseline: "克制",
          stressResponse: "反复强调自己一直在楼下",
          evasiveHabits: ["岔开对保险单的追问"]
        },
        emotionalArc: {
          calm: "条理清晰地重复标准证词",
          guarded: "语气紧绷，回避财务话题",
          cornered: "神色慌乱，松口承认财务纠纷"
        },
        styleAnchors: ["我一直在楼下值守，书房的门确实是反锁着的。"],
        publicBackground: ["在钟楼侍奉十余年"],
        coverStory: ["声称九点整在楼下泡茶，从未上过二楼"],
        deflectionDirectives: ["遇到无凭据的指责时要求出示物证"],
        guardrailSecrets: ["实际从窗台暗梯潜入并伪造反锁"],
        pressureProfile: {
          baseline: 0,
          thresholds: { guarded: 2, cornered: 4 },
          increaseRules: [
            {
              id: "p-butler-receipt",
              topics: ["保险单", "债务"],
              clueKeys: ["clue-footprint"],
              factKeys: [],
              contradictionKeys: [],
              delta: 3,
              reason: "触及财务动机"
            }
          ]
        },
        revealRules: [
          {
            id: "r-butler-debt",
            factKey: "fact-debt",
            requiresTopics: ["保险单", "债务"],
            requiresClueKeys: ["clue-footprint"],
            requiresFactKeys: [],
            requiresContradictionKeys: [],
            requiresPressureAtLeast: 2,
            revealMode: "reluctant"
          }
        ]
      }
    ],
    facts: [
      {
        key: "fact-locked-door",
        text: "书房侧门从内侧反锁，但窗栓有撬痕。",
        visibility: "public",
        actKey: "act-1",
        ownerAgentKeys: ["agent-butler"],
        relatedClueKeys: ["clue-footprint"],
        keywords: ["反锁", "窗栓"]
      },
      {
        key: "fact-wet-mud",
        text: "窗台外侧发现沾着花圃湿泥的窄鞋印，尺码与管家皮鞋一致。",
        visibility: "unlocked",
        actKey: "act-1",
        ownerAgentKeys: ["agent-butler"],
        relatedClueKeys: ["clue-footprint"],
        keywords: ["脚印", "皮鞋"]
      },
      {
        key: "fact-debt",
        text: "顾管家因赌债挪用公款，在老馆长发现前急需保险赔偿金。",
        visibility: "unlocked",
        actKey: "act-2",
        ownerAgentKeys: ["agent-butler"],
        relatedClueKeys: ["clue-receipt"],
        keywords: ["保险单", "债务"]
      },
      {
        key: "fact-truth-method",
        text: "顾管家先利用细绳复位插销制造密室，再经窗外维修梯离开。",
        visibility: "truth",
        actKey: null,
        ownerAgentKeys: ["agent-butler"],
        relatedClueKeys: [],
        keywords: ["细绳", "维修梯"]
      }
    ],
    clues: [
      {
        key: "clue-footprint",
        sortOrder: 0,
        title: "窗台湿泥鞋印",
        text: "窗台边留下与管家皮鞋尺码相符的湿泥鞋印。",
        tag: "clue",
        sourceLabel: "书房勘查",
        unlockHints: ["窗台"],
        unlockRule: {
          trigger: "scene-inspect",
          sceneKey: "scene-study",
          objectId: "windowsill",
          topics: [],
          requiresFactKeys: [],
          requiresClueKeys: []
        }
      },
      {
        key: "clue-receipt",
        sortOrder: 1,
        title: "壁炉灰烬里的保单残片",
        text: "未烧尽的保险单受益人栏写着顾管家，且签署于案发前三天。",
        tag: "clue",
        sourceLabel: "顾管家供述",
        unlockHints: ["保险单"],
        unlockRule: {
          trigger: "agent-response",
          agentKey: "agent-butler",
          topics: ["保险单", "债务"],
          requiresFactKeys: [],
          requiresClueKeys: ["clue-footprint"]
        }
      }
    ],
    contradictions: [
      {
        key: "contra-alibi",
        title: "楼下值守与窗台湿泥鞋印矛盾",
        description: "管家声称从未离开一楼，却在二楼窗台留下湿泥鞋印。",
        factKeys: ["fact-locked-door", "fact-wet-mud"],
        clueKeys: ["clue-footprint"],
        agentKeys: ["agent-butler"]
      }
    ],
    scenes: [
      {
        key: "scene-study",
        actKey: "act-1",
        title: "钟楼二层书房",
        location: "二层书房",
        ambientText: "壁炉余烬尚温，窗外浓雾弥漫。",
        illustrationBlobId: null,
        interactableObjects: [
          {
            id: "windowsill",
            name: "书房窗台",
            inspectPrompt: "检查窗台上的泥痕",
            inspectResult: "窗台外侧留有一串清晰的湿泥鞋印，尺码与管家皮鞋完全一致。",
            unlocksFactKeys: ["fact-wet-mud"],
            unlocksClueKeys: ["clue-footprint"]
          }
        ]
      }
    ],
    relationships: [
      {
        fromAgentKey: "agent-butler",
        toAgentKey: "general",
        attitude: "表面恭敬",
        summary: "试图以礼貌周全的态度掩饰破绽",
        knownFactKeysAboutOther: []
      }
    ],
    actGates: [
      {
        key: "gate-1-to-2",
        fromActKey: "act-1",
        toActKey: "act-2",
        requiredClueKeys: ["clue-footprint"],
        requiredFactKeys: ["fact-wet-mud"],
        requiredContradictionKeys: ["contra-alibi"],
        requiredNpcInteractions: [],
        requiredSceneInteractions: ["scene-study:书房窗台"],
        unlockNarrative: "窗台湿泥鞋印彻底击碎了管家的不在场证明，壁炉残片成为下一步突破口。",
        unlockChapterKey: "chapter-2"
      }
    ],
    accusationQuestions: [
      {
        key: "q-culprit",
        sortOrder: 0,
        prompt: "谁是杀害周老馆长的真凶？",
        answerSpec: {
          acceptedAnswers: ["顾管家", "管家"],
          requiredConcepts: [["顾管家", "管家"]],
          rubric: "指出顾管家为真凶",
          supportingClueKeys: ["clue-footprint"],
          supportingFactKeys: ["fact-wet-mud"]
        },
        explanation: "窗台湿泥鞋印与财务记录共同指向顾管家。"
      },
      {
        key: "q-motive",
        sortOrder: 1,
        prompt: "真凶的作案动机是什么？",
        answerSpec: {
          acceptedAnswers: ["赌债", "挪用公款", "保险赔偿金"],
          requiredConcepts: [["赌债", "公款", "债务", "保险"]],
          rubric: "说明因赌债挪用公款并图谋保险赔偿金",
          supportingClueKeys: ["clue-receipt"],
          supportingFactKeys: ["fact-debt"]
        },
        explanation: "顾管家因赌债挪用公款，为掩盖亏空并获取保险金而行凶。"
      }
    ],
    truth: {
      culpritKind: "npc",
      culpritAgentKey: "agent-butler",
      culpritEntityName: "顾管家",
      victimKey: "victim-curator",
      motive: "因赌债挪用公款，企图骗取保险赔偿金",
      method: "利用细绳复位门栓伪造密室，经窗外维修梯逃离",
      decisiveEvidenceKeys: ["clue-footprint", "clue-receipt", "contra-alibi"]
    }
  };
}

describe("API Core End-to-End HTTP + SSE + PostgreSQL Integration", () => {
  let pool: Pool;
  let api: ApiAppHandle;
  let llm: ScriptedLLM;
  let imageGen: ScriptedImageGen;
  let ssoHeader: string;
  let testSubject: string;

  beforeAll(async () => {
    // Retry briefly if another concurrent test file (e.g. pg-integration.test.ts) holds initDb advisory lock
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const initClient = createInitPgClient(PG_CONFIG);
      await initClient.connect();
      try {
        await initDb(initClient);
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("advisory lock") && attempt < 14) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        throw err;
      } finally {
        await initClient.end();
      }
    }

    pool = createPgPool(PG_CONFIG, { applicationName: "new-novels-api-e2e" });
    const seedDir = path.resolve(import.meta.dirname, "../../../seed/cases");
    await seedCasesFromDir(pool, seedDir);

    llm = new ScriptedLLM();
    imageGen = new ScriptedImageGen();

    testSubject = `e2e-user-${crypto.randomBytes(4).toString("hex")}`;
    ssoHeader = encodeSsoHeader({
      userId: testSubject,
      username: "lin_detective",
      nickname: "林侦探",
      email: `${testSubject}@example.com`
    });

    const auth = new CoworkSsoAuthAdapter({ pool });
    const seededPrincipal = await auth.authenticate(
      new Headers({ "Decrypted-Userinfo": ssoHeader })
    );
    const e2eOwnerUserId = seededPrincipal.userId;

    const baseQueue = new PgSkipLockedJobQueue(pool);
    // Scope worker claims to this test user so parallel vitest suites (e.g. pg-integration.test.ts) never collide
    const scopedQueue: RuntimePorts["jobs"] = {
      enqueue: (input) => baseQueue.enqueue(input),
      renewLease: (jobId, workerId, leaseSeconds) =>
        baseQueue.renewLease(jobId, workerId, leaseSeconds),
      notifyJobChanged: (jobId) => baseQueue.notifyJobChanged(jobId),
      async claimNext(workerId, leaseSeconds) {
        const safeLease = Math.max(5, Math.floor(leaseSeconds));
        const res = await pool.query<{
          id: string;
          job_type: "source_to_case";
          owner_user_id: string;
          draft_id: string | null;
          input_blob_id: string | null;
          attempt: number;
          max_attempts: number;
          payload_jsonb: Record<string, unknown>;
        }>(
          `
            WITH next_job AS (
              SELECT id FROM studio_jobs
              WHERE owner_user_id = $3::uuid
                AND ((status = 'queued' AND run_after <= now())
                  OR (status = 'running' AND locked_until < now()))
              ORDER BY priority ASC, run_after ASC, created_at ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            )
            UPDATE studio_jobs j
            SET status = 'running',
                locked_by = $1,
                locked_until = now() + ($2::int * interval '1 second'),
                attempt = CASE WHEN j.status = 'queued' THEN j.attempt + 1 ELSE j.attempt END,
                started_at = COALESCE(j.started_at, now()),
                updated_at = now()
            FROM next_job
            WHERE j.id = next_job.id
            RETURNING j.id, j.job_type, j.owner_user_id, j.draft_id, j.input_blob_id, j.attempt, j.max_attempts, j.payload_jsonb
          `,
          [workerId, safeLease, e2eOwnerUserId]
        );
        const row = res.rows[0];
        if (!row) return null;
        await baseQueue.notifyJobChanged(row.id);
        return {
          jobId: row.id,
          jobType: row.job_type,
          ownerUserId: row.owner_user_id,
          draftId: row.draft_id,
          inputBlobId: row.input_blob_id,
          attempt: row.attempt,
          maxAttempts: row.max_attempts,
          payload: row.payload_jsonb ?? {}
        };
      }
    };

    const config: ConfigPort = {
      deployTarget: "cowork",
      port: 3000,
      hostname: "0.0.0.0",
      buildSha: "test-sha",
      securityHeaders: {
        contentSecurityPolicy: STAGE1_CSP
      },
      maxSourceUploadBytes: 25 * 1024 * 1024,
      maxPackageUploadBytes: 20 * 1024 * 1024,
      getPostgresConfig: () => PG_CONFIG,
      isTextAiEnabled: () => llm.isEnabled(),
      isImageAiEnabled: () => imageGen.isEnabled(),
      getTextApiKey: () => (llm.isEnabled() ? "test-text-key" : null),
      getImageApiKey: () => (imageGen.isEnabled() ? "test-image-key" : null),
      getPrimaryModelName: () => "gpt-6.1-sol",
      getFastModelName: () => "glm-5.3-flash"
    };

    const ports: RuntimePorts = {
      config,
      auth,
      llm,
      imageGen,
      blobs: new PgLoBlobStorage(pool),
      jobs: scopedQueue,
      obs: { info() {}, warn() {}, error() {} }
    };

    api = createApiApp({
      pool,
      ports,
      startWorker: false,
      workerPollIntervalMs: 100
    });
  });

  afterAll(async () => {
    await api?.stopBackgroundWorker();
    await pool?.end();
  });

  function req(
    urlPath: string,
    init: RequestInit & { auth?: boolean } = {}
  ): Promise<Response> {
    const { auth = true, headers: rawHeaders, ...rest } = init;
    const headers = new Headers(rawHeaders);
    if (auth && !headers.has("Decrypted-Userinfo")) {
      headers.set("Decrypted-Userinfo", ssoHeader);
    }
    return Promise.resolve(
      api.app.fetch(
        new Request(`http://127.0.0.1:3000${urlPath}`, {
          ...rest,
          headers
        })
      )
    );
  }

  it("1. enforces security headers, public /health & /healthz, and strict Chinese SSO auth", async () => {
    const health = await req("/health", { auth: false });
    expect(health.status).toBe(200);
    expect(health.headers.get("content-security-policy")).toBe(STAGE1_CSP);
    expect(health.headers.get("x-frame-options")).toBeNull();
    expect(health.headers.get("content-encoding")).toBeNull();
    expect(await health.json()).toEqual({ ok: true, status: "ok" });

    const healthz = await req("/api/v1/healthz", { auth: false });
    expect(healthz.status).toBe(200);
    const hzBody = (await healthz.json()) as { data: { checks: Record<string, string> } };
    expect(hzBody.data.checks.postgres).toBe("ok");
    expect(hzBody.data.checks.textAi).toBe("enabled");
    expect(hzBody.data.checks.imageAi).toBe("enabled");

    // 401 without SSO header
    const unauth = await req("/api/v1/session/me", { auth: false });
    expect(unauth.status).toBe(401);
    const errJson = (await unauth.json()) as { error: { code: string; requestId: string } };
    expect(errJson.error.code).toBe("UNAUTHENTICATED");
    expect(errJson.error.requestId.length).toBeGreaterThan(0);

    // 200 with latin1-encoded Chinese SSO header
    const me = await req("/api/v1/session/me");
    expect(me.status).toBe(200);
    const meJson = (await me.json()) as {
      data: { user: { id: string; displayName: string }; authMode: string; capabilities: { textAiEnabled: boolean; imageAiEnabled: boolean } };
    };
    expect(meJson.data.user.displayName).toBe("林侦探");
    expect(meJson.data.authMode).toBe("cowork_sso");
    expect(meJson.data.capabilities.textAiEnabled).toBe(true);
    expect(meJson.data.capabilities.imageAiEnabled).toBe(true);
  });

  it("2. serves case shelf, immutable ETag bundle with 304, and enforces 403 CHAPTER_LOCKED", async () => {
    const shelfRes = await req("/api/v1/cases");
    expect(shelfRes.status).toBe(200);
    const shelfJson = (await shelfRes.json()) as {
      data: Array<{ caseId: string; slug: string; publishedVersionId: string }>;
    };
    const slugs = shelfJson.data.map((c) => c.slug);
    expect(slugs).toContain("hunters-lodge");
    expect(slugs).toContain("rue-morgue");

    const hunters = shelfJson.data.find((c) => c.slug === "hunters-lodge")!;
    const singleRes = await req(`/api/v1/cases/${hunters.slug}`);
    expect(singleRes.status).toBe(200);

    // Immutable bundle + ETag -> 304
    const bundleRes = await req(`/api/v1/case-versions/${hunters.publishedVersionId}/bundle`);
    expect(bundleRes.status).toBe(200);
    const etag = bundleRes.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(bundleRes.headers.get("cache-control")).toContain("immutable");
    const bundleJson = (await bundleRes.json()) as {
      data: {
        chapterOutline: Array<{ key: string; availableFromStart: boolean }>;
        chapters: Array<{ key: string }>;
        [k: string]: unknown;
      };
    };
    // Spoiler-free contract: never exposes truth or guardrailSecrets
    expect(bundleJson.data.truth).toBeUndefined();
    expect(JSON.stringify(bundleJson.data)).not.toContain("guardrailSecrets");

    const notModified = await req(`/api/v1/case-versions/${hunters.publishedVersionId}/bundle`, {
      headers: { "If-None-Match": etag! }
    });
    expect(notModified.status).toBe(304);

    // Locked chapter enforcement
    const lockedChapter = bundleJson.data.chapterOutline.find((c) => !c.availableFromStart)!;
    expect(lockedChapter).toBeDefined();
    const lockedNoSave = await req(
      `/api/v1/case-versions/${hunters.publishedVersionId}/chapters/${lockedChapter.key}`
    );
    expect(lockedNoSave.status).toBe(403);
    expect(((await lockedNoSave.json()) as { error: { code: string } }).error.code).toBe(
      "CHAPTER_LOCKED"
    );
  });

  it("3. runs complete gameplay loop: saves, ETag 412, scene inspect, streaming SSE turns, guardrail repair & fallback, idempotency, notes/highlights, accusation & recap", async () => {
    // Publish a clean isolated test case with deterministic rules so every single transition is verified cleanly
    const slug = `e2e-clocktower-${crypto.randomBytes(3).toString("hex")}`;
    const pkg = makeCleanMinimalCase(slug);
    expect(lintCasePackageV2(pkg).ok).toBe(true);

    // Import & publish via Studio endpoints (also verifies direct playability!)
    const zip = new JSZip();
    zip.file("case.v2.json", JSON.stringify(pkg));
    const zipBuf = await zip.generateAsync({ type: "nodebuffer" });
    const importForm = new FormData();
    importForm.append("file", new File([new Uint8Array(zipBuf)], `${slug}.zip`, { type: "application/zip" }));
    const importRes = await req("/api/v1/studio/drafts/import", {
      method: "POST",
      body: importForm
    });
    expect(importRes.status).toBe(201);
    const importedDraft = ((await importRes.json()) as { data: { draftId: string; revisionNo: number } }).data;

    const pubRes = await req(`/api/v1/studio/drafts/${importedDraft.draftId}/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "If-Match": `"rev-${importedDraft.revisionNo}"`
      },
      body: JSON.stringify({ visibility: "private", confirmRightsCleared: true })
    });
    expect(pubRes.status).toBe(201);
    const published = ((await pubRes.json()) as {
      data: { caseId: string; versionId: string; slug: string };
    }).data;

    // Create save
    const saveRes = await req("/api/v1/saves", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": `save-${slug}` },
      body: JSON.stringify({ caseId: published.caseId, slotMode: "resume_or_create" })
    });
    expect(saveRes.status).toBe(201);
    expect(saveRes.headers.get("etag")).toBe('"v1"');
    const save = ((await saveRes.json()) as { data: GameSaveSnapshot }).data;

    // Before scene inspection: inspectResult MUST NOT leak on uninspected objects
    const uninspectedObj = save.availableScenes[0]?.objects.find((o) => o.id === "windowsill");
    expect(uninspectedObj?.inspected).toBe(false);
    expect(uninspectedObj?.inspectResult).toBeUndefined();

    // Deterministic non-spoiler hints before act-2 unlocks (zero LLM)
    const hintsBeforeRes = await req(`/api/v1/saves/${save.saveId}/hints`);
    expect(hintsBeforeRes.status).toBe(200);
    const hintsBefore = saveHintsResponseSchema.parse(
      ((await hintsBeforeRes.json()) as { data: unknown }).data
    );
    expect(hintsBefore.currentActKey).toBe("act-1");
    expect(hintsBefore.currentActIndex).toBe(0);
    expect(hintsBefore.totalActs).toBe(2);
    expect(hintsBefore.readyForAccusation).toBe(false);
    expect(hintsBefore.hints.length).toBeGreaterThan(0);

    // Locked chapter-2 fails with 403 CHAPTER_LOCKED before act-2 unlocks
    const ch2Locked = await req(
      `/api/v1/case-versions/${published.versionId}/chapters/chapter-2?saveId=${save.saveId}`
    );
    expect(ch2Locked.status).toBe(403);
    expect(((await ch2Locked.json()) as { error: { code: string } }).error.code).toBe("CHAPTER_LOCKED");

    // PATCH save with stale If-Match -> 412 VERSION_CONFLICT
    const stalePatch = await req(`/api/v1/saves/${save.saveId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": '"v99"' },
      body: JSON.stringify({ currentChapterKey: "chapter-1" })
    });
    expect(stalePatch.status).toBe(412);
    expect(((await stalePatch.json()) as { error: { code: string } }).error.code).toBe("VERSION_CONFLICT");

    // Missing Idempotency-Key on POST /turns -> 400 MISSING_IDEMPOTENCY_KEY
    const missingIdem = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetId: "agent-butler", message: "你在九点做了什么？" })
    });
    expect(missingIdem.status).toBe(400);
    expect(((await missingIdem.json()) as { error: { code: string } }).error.code).toBe(
      "MISSING_IDEMPOTENCY_KEY"
    );

    // Deterministic scene inspection (zero LLM) -> unlocks clue-footprint, fact-wet-mud, contra-alibi & ACT 2 + chapter-2!
    const inspectRes = await req(
      `/api/v1/saves/${save.saveId}/scenes/scene-study/inspect`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objectId: "windowsill" })
      }
    );
    expect(inspectRes.status).toBe(200);
    const inspectJson = (await inspectRes.json()) as {
      data: {
        addedClues: Array<{ key: string }>;
        addedFacts: Array<{ key: string }>;
        addedContradictions: Array<{ key: string }>;
        actUnlocked: { toActKey: string; unlockedChapterKeys: string[] } | null;
      };
    };
    expect(inspectJson.data.addedClues.map((c) => c.key)).toContain("clue-footprint");
    expect(inspectJson.data.addedFacts.map((f) => f.key)).toContain("fact-wet-mud");
    expect(inspectJson.data.addedContradictions.map((c) => c.key)).toContain("contra-alibi");
    expect(inspectJson.data.actUnlocked?.toActKey).toBe("act-2");
    expect(inspectJson.data.actUnlocked?.unlockedChapterKeys).toContain("chapter-2");

    // Reload save snapshot: inspected scene object MUST persist its inspectResult!
    const snapshotAfterInspectRes = await req(`/api/v1/saves/${save.saveId}`);
    expect(snapshotAfterInspectRes.status).toBe(200);
    const snapshotAfterInspect = ((await snapshotAfterInspectRes.json()) as { data: GameSaveSnapshot }).data;
    const inspectedObj = snapshotAfterInspect.availableScenes[0]?.objects.find(
      (o) => o.id === "windowsill"
    );
    expect(inspectedObj?.inspected).toBe(true);
    expect(inspectedObj?.inspectResult).toBeTruthy();

    // Chapter-2 is now unlocked!
    const ch2Unlocked = await req(
      `/api/v1/case-versions/${published.versionId}/chapters/chapter-2?saveId=${save.saveId}`
    );
    expect(ch2Unlocked.status).toBe(200);

    // Streaming SSE turn with clean dialogue -> discovers clue-receipt + fact-debt
    llm.streamHandler = async function* () {
      yield { type: "delta", text: "您竟然找到了那张保险单……" };
      yield { type: "delta", text: "好吧，我承认我确实欠下赌债并急需资金周转，但我绝没有害过馆长。" };
      yield {
        type: "done",
        model: "gpt-6.1-sol",
        finishReason: "stop",
        usage: { inputTokens: 40, outputTokens: 32 }
      };
    };

    const sseKey = `turn-sse-${crypto.randomBytes(4).toString("hex")}`;
    const sseRes = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        "Idempotency-Key": sseKey
      },
      body: JSON.stringify({
        targetId: "agent-butler",
        message: "说说那张保险单和你的债务吧。"
      })
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseEvents = parseSseText<TurnSseEvent>(await sseRes.text());
    const eventNames = sseEvents.map((e) => e.event);
    expect(eventNames[0]).toBe("turn.started");
    expect(eventNames).toContain("message.delta");
    expect(eventNames).toContain("state.patched");
    expect(eventNames[eventNames.length - 1]).toBe("turn.completed");

    const statePatched = sseEvents.find((e) => e.event === "state.patched");
    expect(statePatched && statePatched.event === "state.patched").toBe(true);
    if (statePatched && statePatched.event === "state.patched") {
      expect(statePatched.data.addedClues.map((c) => c.key)).toContain("clue-receipt");
      expect(statePatched.data.addedFacts.map((f) => f.key)).toContain("fact-debt");
    }

    const turnCompleted = sseEvents.find((e) => e.event === "turn.completed");
    const firstTurnId =
      turnCompleted && turnCompleted.event === "turn.completed" ? turnCompleted.data.turnId : "";
    expect(firstTurnId).toBeTruthy();

    // After unlocking act-2 and collecting all decisive evidence, hints report readyForAccusation = true
    const hintsReadyRes = await req(`/api/v1/saves/${save.saveId}/hints`);
    expect(hintsReadyRes.status).toBe(200);
    const hintsReady = saveHintsResponseSchema.parse(
      ((await hintsReadyRes.json()) as { data: unknown }).data
    );
    expect(hintsReady.currentActKey).toBe("act-2");
    expect(hintsReady.currentActIndex).toBe(1);
    expect(hintsReady.totalActs).toBe(2);
    expect(hintsReady.readyForAccusation).toBe(true);

    // Idempotency replay returns same turn without re-running LLM
    let replayStreamInvoked = false;
    llm.streamHandler = async function* () {
      replayStreamInvoked = true;
      yield { type: "delta", text: "不应执行" };
    };
    const replayRes = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": sseKey
      },
      body: JSON.stringify({
        targetId: "agent-butler",
        message: "说说那张保险单和你的债务吧。"
      })
    });
    expect(replayRes.status).toBe(200);
    expect(replayStreamInvoked).toBe(false);
    const replayBody = (await replayRes.json()) as { data: { turn: { turnId: string; seqNo: number } } };
    expect(replayBody.data.turn.turnId).toBe(firstTurnId);
    expect(replayBody.data.turn.seqNo).toBe(1);

    // Guardrail leak -> 1-shot fast repair emits `guard.repaired` and strips spoiler!
    llm.streamHandler = async function* () {
      yield { type: "delta", text: "我承认是我亲手杀害了周老馆长，利用细绳复位门栓伪造密室，经窗外维修梯逃离！" };
      yield { type: "done", model: "gpt-6.1-sol", finishReason: "stop", usage: { inputTokens: 20, outputTokens: 20 } };
    };
    llm.completeHandler = async () => ({
      text: "侦探，这种毫无根据的臆测实在令我寒心，我一直在楼下值守，对书房里的事一无所知。",
      model: "glm-5.3-flash",
      finishReason: "stop",
      usage: { inputTokens: 15, outputTokens: 20 }
    });

    const leakRes = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        "Idempotency-Key": `turn-leak-${crypto.randomBytes(4).toString("hex")}`
      },
      body: JSON.stringify({
        targetId: "agent-butler",
        message: "老实交代你的密室手法！"
      })
    });
    expect(leakRes.status).toBe(200);
    const leakEvents = parseSseText<TurnSseEvent>(await leakRes.text());
    expect(leakEvents.some((e) => e.event === "guard.repaired")).toBe(true);
    const repairedEvent = leakEvents.find((e) => e.event === "guard.repaired");
    if (repairedEvent && repairedEvent.event === "guard.repaired") {
      expect(repairedEvent.data.guardStatus).toBe("repaired");
      expect(repairedEvent.data.reasonCode).toBe("SPOILER_REDACTED");
      expect(repairedEvent.data.replacementText).not.toContain("细绳复位");
    }
    // Verify forbidden sentence was NEVER leaked in message.delta
    const emittedDeltas = leakEvents
      .filter((e): e is Extract<TurnSseEvent, { event: "message.delta" }> => e.event === "message.delta")
      .map((e) => e.data.text)
      .join("");
    expect(emittedDeltas).not.toContain("细绳复位");

    // Notes & UTF-16 NFC Anchor Validation (valid + 422 ANCHOR_OUT_OF_BOUNDS + 412 If-Match)
    const ch1 = pkg.chapters[0]!;
    const validAnchor = buildAnchorRef({
      targetType: "chapter",
      targetId: "chapter-1",
      paragraphs: ch1.paragraphs,
      paragraphIndex: 1,
      charStart: 12,
      charEnd: 24
    });

    const createNoteRes = await req(`/api/v1/saves/${save.saveId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tag: "clue",
        body: "窗台泥鞋印很可疑",
        sourceLabel: "第一章 雾夜异响",
        anchor: validAnchor,
        highlightColor: "amber"
      })
    });
    expect(createNoteRes.status).toBe(201);
    const createdNoteData = (await createNoteRes.json()) as {
      data: { note: { noteId: string; version: number }; highlight: { highlightId: string } | null };
    };
    expect(createdNoteData.data.highlight).not.toBeNull();

    // Bad offset -> 422 ANCHOR_OUT_OF_BOUNDS
    const badAnchorRes = await req(`/api/v1/saves/${save.saveId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tag: "doubt",
        body: "越界锚点",
        anchor: { ...validAnchor, charEnd: 9999 }
      })
    });
    expect(badAnchorRes.status).toBe(422);
    expect(((await badAnchorRes.json()) as { error: { code: string } }).error.code).toBe(
      "ANCHOR_OUT_OF_BOUNDS"
    );

    // Note PATCH If-Match conflict -> 412, valid -> 200
    const noteId = createdNoteData.data.note.noteId;
    const staleNotePatch = await req(`/api/v1/saves/${save.saveId}/notes/${noteId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": '"v99"' },
      body: JSON.stringify({ body: "冲突更新" })
    });
    expect(staleNotePatch.status).toBe(412);

    const okNotePatch = await req(`/api/v1/saves/${save.saveId}/notes/${noteId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": '"v1"' },
      body: JSON.stringify({ body: "已核实：与管家鞋码一致" })
    });
    expect(okNotePatch.status).toBe(200);

    // Delete highlight & note
    const delHl = await req(
      `/api/v1/saves/${save.saveId}/highlights/${createdNoteData.data.highlight!.highlightId}`,
      { method: "DELETE" }
    );
    expect(delHl.status).toBe(204);
    const delNote = await req(`/api/v1/saves/${save.saveId}/notes/${noteId}`, {
      method: "DELETE"
    });
    expect(delNote.status).toBe(204);

    // 1-Click Pure Highlight (POST /saves/:saveId/highlights): valid + 422 out-of-bounds + 404 bad noteId
    const pureHlRes = await req(`/api/v1/saves/${save.saveId}/highlights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        anchor: validAnchor,
        color: "sage"
      })
    });
    expect(pureHlRes.status).toBe(201);
    expect(pureHlRes.headers.get("etag")).toBe('"v1"');
    const pureHl = textHighlightDtoSchema.parse(
      ((await pureHlRes.json()) as { data: unknown }).data
    );
    expect(pureHl.noteId).toBeNull();
    expect(pureHl.color).toBe("sage");
    expect(pureHl.anchor.quoteText).toBe(validAnchor.quoteText);

    const listHlRes = await req(`/api/v1/saves/${save.saveId}/highlights`);
    expect(listHlRes.status).toBe(200);
    const listedHls = ((await listHlRes.json()) as { data: Array<{ highlightId: string }> }).data;
    expect(listedHls.some((h) => h.highlightId === pureHl.highlightId)).toBe(true);

    const badPureHl = await req(`/api/v1/saves/${save.saveId}/highlights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        anchor: { ...validAnchor, charEnd: 9999 },
        color: "amber"
      })
    });
    expect(badPureHl.status).toBe(422);
    expect(((await badPureHl.json()) as { error: { code: string } }).error.code).toBe(
      "ANCHOR_OUT_OF_BOUNDS"
    );

    const badNoteIdHl = await req(`/api/v1/saves/${save.saveId}/highlights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        anchor: validAnchor,
        color: "amber",
        noteId: "00000000-0000-4000-8000-000000000099"
      })
    });
    expect(badNoteIdHl.status).toBe(404);
    expect(((await badNoteIdHl.json()) as { error: { code: string } }).error.code).toBe(
      "NOTE_NOT_FOUND"
    );

    const delPureHl = await req(`/api/v1/saves/${save.saveId}/highlights/${pureHl.highlightId}`, {
      method: "DELETE"
    });
    expect(delPureHl.status).toBe(204);

    // Recap BEFORE solved -> 403 CASE_NOT_SOLVED_YET
    const recapEarly = await req(`/api/v1/saves/${save.saveId}/recap`);
    expect(recapEarly.status).toBe(403);
    expect(((await recapEarly.json()) as { error: { code: string } }).error.code).toBe(
      "CASE_NOT_SOLVED_YET"
    );

    // Accusation flow: wrong (negation guard) -> next -> solved (via Tier-2 rubric fallback!)
    const accWrong = await req(`/api/v1/saves/${save.saveId}/accusations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questionIndex: 0, answer: "凶手绝不是顾管家" })
    });
    expect(accWrong.status).toBe(200);
    expect(((await accWrong.json()) as { data: { verdict: string } }).data.verdict).toBe("wrong");

    const accNext = await req(`/api/v1/saves/${save.saveId}/accusations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questionIndex: 0, answer: "真凶是顾管家" })
    });
    expect(accNext.status).toBe(200);
    const nextData = ((await accNext.json()) as { data: { verdict: string; nextQuestionIndex: number } }).data;
    expect(nextData.verdict).toBe("next");
    expect(nextData.nextQuestionIndex).toBe(1);

    // Paraphrased answer handled by Tier-2 fast rubric LLM
    llm.completeHandler = async () => ({
      text: '{"verdict":"correct","feedback":"准确指出了财务亏空与图谋理赔的动机。"}',
      model: "glm-5.3-flash",
      finishReason: "stop",
      usage: { inputTokens: 20, outputTokens: 15 }
    });
    const accSolved = await req(`/api/v1/saves/${save.saveId}/accusations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questionIndex: 1, answer: "他欠了巨款急需拿理赔来填补资金窟窿" })
    });
    expect(accSolved.status).toBe(200);
    const solvedData = ((await accSolved.json()) as {
      data: { verdict: string; recapAvailable: boolean; truth: { culpritName: string } };
    }).data;
    expect(solvedData.verdict).toBe("solved");
    expect(solvedData.recapAvailable).toBe(true);
    expect(solvedData.truth.culpritName).toBe("顾管家");

    // GET /recap now succeeds with full deduction chain
    const recapRes = await req(`/api/v1/saves/${save.saveId}/recap`);
    expect(recapRes.status).toBe(200);
    const recapData = ((await recapRes.json()) as {
      data: {
        truth: { culpritName: string; decisiveEvidence: Array<{ key: string; title: string }> };
        deductionChain: Array<{ key: string; title: string }>;
        questionExplanations: unknown[];
      };
    }).data;
    expect(recapData.truth.culpritName).toBe("顾管家");
    expect(recapData.deductionChain.length).toBeGreaterThan(0);
    expect(recapData.deductionChain.every((node) => !node.title.startsWith("fact-"))).toBe(true);
    expect(recapData.truth.decisiveEvidence.every((ev) => !ev.title.startsWith("fact-"))).toBe(true);
    expect(recapData.questionExplanations.length).toBe(2);
  });

  it("4. runs complete Studio v2 flow: zip validate/bomb-guard, fatal import blocking publish, 5-stage async adaptation DAG + failure retry, Copilot proposals + apply, PATCH + restore, cover generation & publish", async () => {
    // 4a. Zip path-traversal rejection -> 422 INVALID_ARCHIVE
    const evilZip = new JSZip();
    evilZip.file("../escape.json", "{}");
    const evilBuf = await evilZip.generateAsync({ type: "nodebuffer" });
    const evilForm = new FormData();
    evilForm.append("file", new File([new Uint8Array(evilBuf)], "evil.zip", { type: "application/zip" }));
    const evilRes = await req("/api/v1/studio/packages/validate", {
      method: "POST",
      body: evilForm
    });
    expect(evilRes.status).toBe(422);
    expect(((await evilRes.json()) as { error: { code: string } }).error.code).toBe("INVALID_ARCHIVE");

    // 4b. Read-only validate of clean CaseV2 zip & v1 split zip
    const huntersV2Raw = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../../seed/cases/hunters-lodge.v2.json"),
      "utf8"
    );
    const v2Zip = new JSZip();
    v2Zip.file("hunters-lodge.v2.json", huntersV2Raw);
    const v2Form = new FormData();
    v2Form.append(
      "file",
      new File([new Uint8Array(await v2Zip.generateAsync({ type: "nodebuffer" }))], "hunters.zip", {
        type: "application/zip"
      })
    );
    const valRes = await req("/api/v1/studio/packages/validate", {
      method: "POST",
      body: v2Form
    });
    expect(valRes.status).toBe(200);
    const valData = ((await valRes.json()) as { data: { valid: boolean; publishable: boolean; format: string } }).data;
    expect(valData.valid).toBe(true);
    expect(valData.publishable).toBe(true);
    expect(valData.format).toBe("v2");

    // 4c. Import a broken CaseV2 zip (fatal issue) -> import succeeds (201) -> publish blocked with 422!
    const brokenSlug = `broken-${crypto.randomBytes(3).toString("hex")}`;
    const brokenPkg = makeCleanMinimalCase(brokenSlug);
    brokenPkg.chapters[0]!.bodyMarkdown += " 顾管家先利用细绳复位插销制造密室。";
    brokenPkg.chapters[0]!.paragraphs = [
      {
        index: 0,
        text: brokenPkg.chapters[0]!.bodyMarkdown,
        charCount: brokenPkg.chapters[0]!.bodyMarkdown.length
      }
    ];
    // Also break decisiveEvidenceKeys ref to guarantee a fatal issue
    brokenPkg.truth.decisiveEvidenceKeys = ["nonexistent-clue-key"];

    const brokenZip = new JSZip();
    brokenZip.file("case.v2.json", JSON.stringify(brokenPkg));
    const brokenForm = new FormData();
    brokenForm.append(
      "file",
      new File([new Uint8Array(await brokenZip.generateAsync({ type: "nodebuffer" }))], "broken.zip", {
        type: "application/zip"
      })
    );
    const brokenImportRes = await req("/api/v1/studio/drafts/import", {
      method: "POST",
      body: brokenForm
    });
    expect(brokenImportRes.status).toBe(201);
    const brokenDraft = ((await brokenImportRes.json()) as {
      data: { draftId: string; isPublishable: boolean; fatalCount: number; revisionNo: number };
    }).data;
    expect(brokenDraft.isPublishable).toBe(false);
    expect(brokenDraft.fatalCount).toBeGreaterThan(0);

    const blockedPublish = await req(`/api/v1/studio/drafts/${brokenDraft.draftId}/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "If-Match": `"rev-${brokenDraft.revisionNo}"`
      },
      body: JSON.stringify({ visibility: "private", confirmRightsCleared: true })
    });
    expect(blockedPublish.status).toBe(422);
    expect(((await blockedPublish.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLISH_BLOCKED_BY_VALIDATION"
    );

    // 4d. Missing job returns 404 JOB_NOT_FOUND
    const missingJob = await req(`/api/v1/studio/jobs/${crypto.randomUUID()}`);
    expect(missingJob.status).toBe(404);
    expect(((await missingJob.json()) as { error: { code: string } }).error.code).toBe(
      "JOB_NOT_FOUND"
    );

    // 4e. Async 5-Stage Adaptation DAG (202 Accepted) + fail on stage 3 + resumable retry!
    const adaptedSlug = `adapted-${crypto.randomBytes(3).toString("hex")}`;
    const adaptedPkg = makeCleanMinimalCase(adaptedSlug);
    let failStage3Once = true;

    llm.completeHandler = async (input) => {
      const sys = input.messages[0]?.content ?? "";
      if (sys.includes("Stage 1: ingest_and_spine")) {
        return {
          text: JSON.stringify({
            manifest: adaptedPkg.manifest,
            globalContext: adaptedPkg.globalContext,
            victims: adaptedPkg.victims,
            acts: adaptedPkg.acts
          }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 100, outputTokens: 150 }
        };
      }
      if (sys.includes("Stage 2: world_and_evidence_graph")) {
        return {
          text: JSON.stringify({
            facts: adaptedPkg.facts,
            clues: adaptedPkg.clues,
            contradictions: adaptedPkg.contradictions,
            scenes: adaptedPkg.scenes,
            actGates: adaptedPkg.actGates,
            accusationQuestions: adaptedPkg.accusationQuestions,
            truth: adaptedPkg.truth
          }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 120, outputTokens: 200 }
        };
      }
      if (sys.includes("Stage 3: agents_and_runtime_rules")) {
        if (failStage3Once) {
          failStage3Once = false;
          throw new AppError("AI_UPSTREAM_UNAVAILABLE", 502, "Simulated transient Stage 3 failure", {
            retryable: true
          });
        }
        return {
          text: JSON.stringify({
            agents: adaptedPkg.agents,
            relationships: adaptedPkg.relationships
          }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 110, outputTokens: 200 }
        };
      }
      if (sys.includes("Stage 4: chapters_and_editorial_pass")) {
        return {
          text: JSON.stringify({
            chapters: adaptedPkg.chapters,
            adaptationNotes: "已完成五阶段全量改编。"
          }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 130, outputTokens: 240 }
        };
      }
      // Copilot proposal response
      return {
        text: JSON.stringify({
          rationale: "增强标题的悬疑感与复古气息",
          operations: [
            { op: "replace", path: "/manifest/subtitle", value: "浓雾、窗台鞋印与灰烬回执" }
          ]
        }),
        model: "gpt-6.1-sol",
        finishReason: "stop",
        usage: { inputTokens: 80, outputTokens: 60 }
      };
    };

    const adaptForm = new FormData();
    adaptForm.append(
      "file",
      new File(
        ["雾夜九点，老城钟楼书房内发生了一桩离奇的密室谋杀案，管家证词与窗台湿泥鞋印存在明显矛盾。"],
        "clocktower.txt",
        { type: "text/plain" }
      )
    );
    adaptForm.append("title", "钟楼雾夜疑案");
    const adaptRes = await req("/api/v1/studio/adaptations", {
      method: "POST",
      body: adaptForm
    });
    expect(adaptRes.status).toBe(202);
    const adaptAck = ((await adaptRes.json()) as { data: { jobId: string; status: string } }).data;
    expect(adaptAck.status).toBe("queued");

    // Run worker once -> stages 0 & 1 succeed, stage 2 fails cleanly
    expect(await api.worker.processOneJobOnce()).toBe(true);
    const failedJobRes = await req(`/api/v1/studio/jobs/${adaptAck.jobId}`);
    expect(failedJobRes.status).toBe(200);
    const failedJob = ((await failedJobRes.json()) as {
      data: { status: string; steps: Array<{ stepKey: string; status: string }> };
    }).data;
    expect(failedJob.status).toBe("failed");
    expect(failedJob.steps.find((s) => s.stepKey === "ingest_and_spine")?.status).toBe("succeeded");
    expect(failedJob.steps.find((s) => s.stepKey === "world_and_evidence_graph")?.status).toBe("succeeded");
    expect(failedJob.steps.find((s) => s.stepKey === "agents_and_runtime_rules")?.status).toBe("failed");

    // Retry resumes from stage 2 without re-running stages 0 & 1!
    const callsBeforeRetry = llm.completeCalls.length;
    const retryRes = await req(`/api/v1/studio/jobs/${adaptAck.jobId}/retry`, { method: "POST" });
    expect(retryRes.status).toBe(202);
    expect(await api.worker.processOneJobOnce()).toBe(true);
    // Only stage 2 + stage 3 LLM calls were executed (stage 4 assembly is deterministic + imageGen)
    expect(llm.completeCalls.length - callsBeforeRetry).toBe(2);

    const doneJobRes = await req(`/api/v1/studio/jobs/${adaptAck.jobId}`);
    const doneJob = ((await doneJobRes.json()) as {
      data: { status: string; progressPct: number; draftId: string; steps: Array<{ status: string }> };
    }).data;
    expect(doneJob.status).toBe("succeeded");
    expect(doneJob.progressPct).toBe(100);
    expect(doneJob.draftId).toBeTruthy();
    expect(doneJob.steps.every((s) => s.status === "succeeded")).toBe(true);

    // Terminal SSE snapshot emits job.snapshot + job.completed
    const jobSseRes = await req(`/api/v1/studio/jobs/${adaptAck.jobId}/events`);
    expect(jobSseRes.status).toBe(200);
    const jobSseEvents = parseSseText<{ event: string; data: Record<string, unknown> }>(
      await jobSseRes.text()
    );
    expect(jobSseEvents.map((e) => e.event)).toEqual(["job.snapshot", "job.completed"]);

    const draftId = doneJob.draftId;

    // 4f. Copilot proposal + apply
    const propRes = await req(`/api/v1/studio/drafts/${draftId}/copilot/proposals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-Match": '"rev-1"' },
      body: JSON.stringify({
        targetNodePath: "/manifest/subtitle",
        instruction: "优化副标题，更有复古侦探小说韵味"
      })
    });
    expect(propRes.status).toBe(201);
    const proposal = ((await propRes.json()) as {
      data: { proposalId: string; afterSnippet: string; predictedValidation: { ok: boolean } };
    }).data;
    expect(proposal.afterSnippet).toBe("浓雾、窗台鞋印与灰烬回执");
    expect(proposal.predictedValidation.ok).toBe(true);

    const applyRes = await req(
      `/api/v1/studio/drafts/${draftId}/copilot/proposals/${proposal.proposalId}/apply`,
      {
        method: "POST",
        headers: { "If-Match": '"rev-1"' }
      }
    );
    expect(applyRes.status).toBe(200);
    const afterApply = ((await applyRes.json()) as { data: { revisionNo: number; casePackage: CasePackageV2 } }).data;
    expect(afterApply.revisionNo).toBe(2);
    expect(afterApply.casePackage.manifest.subtitle).toBe("浓雾、窗台鞋印与灰烬回执");

    // 4g. Manual PATCH (including bodyMarkdown auto-syncing paragraphs!) + Restore Revision
    const patchRes = await req(`/api/v1/studio/drafts/${draftId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": '"rev-2"' },
      body: JSON.stringify({
        operations: [
          {
            op: "replace",
            path: "/chapters/0/bodyMarkdown",
            value: "雾夜九点整，钟楼书房骤然传来闷响。\n\n窗台边留下了清晰的新鲜泥脚印。"
          }
        ],
        comment: "润色第一章开头"
      })
    });
    expect(patchRes.status).toBe(200);
    const afterPatch = ((await patchRes.json()) as {
      data: { revisionNo: number; isPublishable: boolean; casePackage: CasePackageV2 };
    }).data;
    expect(afterPatch.revisionNo).toBe(3);
    expect(afterPatch.isPublishable).toBe(true);
    expect(afterPatch.casePackage.chapters[0]!.paragraphs[0]!.text).toBe(
      "雾夜九点整，钟楼书房骤然传来闷响。"
    );

    const revsRes = await req(`/api/v1/studio/drafts/${draftId}/revisions`);
    expect(revsRes.status).toBe(200);
    const revs = ((await revsRes.json()) as { data: Array<{ revisionId: string; revisionNo: number }> }).data;
    expect(revs.length).toBe(3);
    const rev1 = revs.find((r) => r.revisionNo === 1)!;

    const restoreRes = await req(
      `/api/v1/studio/drafts/${draftId}/revisions/${rev1.revisionId}/restore`,
      {
        method: "POST",
        headers: { "If-Match": '"rev-3"' }
      }
    );
    expect(restoreRes.status).toBe(200);
    const afterRestore = ((await restoreRes.json()) as { data: { revisionNo: number; casePackage: CasePackageV2 } }).data;
    expect(afterRestore.revisionNo).toBe(4);
    expect(afterRestore.casePackage.manifest.subtitle).toBe("书房与灰烬中的线索");

    // 4h. Cover generation: 503 when image AI disabled, 201 + immutable blob download when enabled
    imageGen.enabled = false;
    const cover503 = await req(`/api/v1/studio/drafts/${draftId}/cover/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ promptHint: "雾夜钟楼" })
    });
    expect(cover503.status).toBe(503);
    expect(((await cover503.json()) as { error: { code: string } }).error.code).toBe(
      "IMAGE_AI_UNAVAILABLE"
    );

    imageGen.enabled = true;
    const cover201 = await req(`/api/v1/studio/drafts/${draftId}/cover/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ promptHint: "雾夜钟楼剪影" })
    });
    expect(cover201.status).toBe(201);
    const coverData = ((await cover201.json()) as { data: { blob: { blobId: string } } }).data;

    // Blob GET + ETag 304 + nosniff
    const blobGet = await req(`/api/v1/blobs/${coverData.blob.blobId}`);
    expect(blobGet.status).toBe(200);
    expect(blobGet.headers.get("x-content-type-options")).toBe("nosniff");
    expect(blobGet.headers.get("cache-control")).toContain("immutable");
    const blobEtag = blobGet.headers.get("etag")!;
    const blob304 = await req(`/api/v1/blobs/${coverData.blob.blobId}`, {
      headers: { "If-None-Match": blobEtag }
    });
    expect(blob304.status).toBe(304);

    // 4i. Publish draft (confirmRightsCleared=false blocked -> confirmRightsCleared=true succeeds 201 -> playable on shelf!)
    const unconfirmedPub = await req(`/api/v1/studio/drafts/${draftId}/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-Match": '"rev-4"' },
      body: JSON.stringify({ visibility: "private", confirmRightsCleared: false })
    });
    expect(unconfirmedPub.status).toBe(422);

    const pubOk = await req(`/api/v1/studio/drafts/${draftId}/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-Match": '"rev-4"' },
      body: JSON.stringify({ visibility: "private", confirmRightsCleared: true })
    });
    expect(pubOk.status).toBe(201);
    const publishedMeta = ((await pubOk.json()) as { data: { caseId: string; slug: string; versionNo: number } }).data;
    expect(publishedMeta.versionNo).toBe(1);

    // Newly published case immediately shows up on user's shelf and can create a save!
    const shelfAfter = await req("/api/v1/cases");
    const shelfList = ((await shelfAfter.json()) as { data: Array<{ caseId: string }> }).data;
    expect(shelfList.some((c) => c.caseId === publishedMeta.caseId)).toBe(true);

    const playSave = await req("/api/v1/saves", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caseId: publishedMeta.caseId, slotMode: "resume_or_create" })
    });
    expect(playSave.status).toBe(201);
  });

  it("5. verifies SSE act.unlocked on turn, 403 AGENT_NOT_AVAILABLE_IN_ACT, fallback dropping proposedDelta, v1 split zip normalization, and live LISTEN/NOTIFY job SSE", async () => {
    // 5a. Build a 2-act case where an NPC turn triggers act.unlocked AND Act-2 introduces an Act-2-only NPC
    const slug = `e2e-turn-gate-${crypto.randomBytes(3).toString("hex")}`;
    const pkg = makeCleanMinimalCase(slug);
    pkg.agents.push({
      key: "agent-heir",
      type: "npc",
      sortOrder: 2,
      name: "周继承人",
      publicRole: "馆长侄子",
      aliases: ["侄子"],
      promptVersion: "agent-runtime/v3",
      lieStrategy: [],
      personality: {
        speechStyle: "急躁直接",
        emotionalBaseline: "焦急",
        stressResponse: "提高音量",
        evasiveHabits: []
      },
      emotionalArc: {
        calm: "简短回答",
        guarded: "质疑调查方式",
        cornered: "承认与叔父争执"
      },
      styleAnchors: ["我只是来核对遗嘱清单的，别把脏水泼到我身上。"],
      publicBackground: ["案发当晚住在镇上旅馆"],
      coverStory: ["当晚一直在旅馆休息"],
      deflectionDirectives: ["要求出示确凿证据"],
      guardrailSecrets: ["案发前一天曾与馆长激烈争吵"],
      pressureProfile: { baseline: 0, thresholds: { guarded: 3, cornered: 6 }, increaseRules: [] },
      revealRules: []
    });
    pkg.acts[1]!.availableAgentKeys = ["general", "agent-butler", "agent-heir"];
    // Make gate-1-to-2 unlock via clue-receipt from butler's turn (so SSE turn triggers act.unlocked!)
    pkg.clues[1]!.unlockRule.requiresClueKeys = [];
    pkg.actGates[0]!.requiredClueKeys = ["clue-receipt"];
    pkg.actGates[0]!.requiredFactKeys = [];
    pkg.actGates[0]!.requiredContradictionKeys = [];
    pkg.actGates[0]!.requiredSceneInteractions = [];
    expect(lintCasePackageV2(pkg).ok).toBe(true);

    const zip = new JSZip();
    zip.file("case.v2.json", JSON.stringify(pkg));
    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array(await zip.generateAsync({ type: "nodebuffer" }))], `${slug}.zip`, {
        type: "application/zip"
      })
    );
    const imp = await req("/api/v1/studio/drafts/import", { method: "POST", body: form });
    expect(imp.status).toBe(201);
    const draft = ((await imp.json()) as { data: { draftId: string; revisionNo: number } }).data;
    const pub = await req(`/api/v1/studio/drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-Match": `"rev-${draft.revisionNo}"` },
      body: JSON.stringify({ visibility: "private", confirmRightsCleared: true })
    });
    expect(pub.status).toBe(201);
    const pubData = ((await pub.json()) as { data: { caseId: string } }).data;

    const saveRes = await req("/api/v1/saves", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caseId: pubData.caseId, slotMode: "resume_or_create" })
    });
    const save = ((await saveRes.json()) as { data: { saveId: string } }).data;

    // Act-2-only agent is forbidden in Act 1 -> 403 AGENT_NOT_AVAILABLE_IN_ACT
    const forbiddenTurn = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `forbid-${crypto.randomBytes(3).toString("hex")}`
      },
      body: JSON.stringify({ targetId: "agent-heir", message: "你昨晚在哪里？" })
    });
    expect(forbiddenTurn.status).toBe(403);
    expect(((await forbiddenTurn.json()) as { error: { code: string } }).error.code).toBe(
      "AGENT_NOT_AVAILABLE_IN_ACT"
    );

    // Fallback test: both primary AND fast repair leak truth -> guardStatus="fallback", proposedDelta DROPPED (clue-receipt NOT awarded!)
    llm.streamHandler = async function* () {
      yield { type: "delta", text: "我承认是我亲手杀害了周老馆长，利用细绳复位门栓伪造密室！" };
      yield { type: "done", model: "gpt-6.1-sol", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 10 } };
    };
    llm.completeHandler = async () => ({
      text: "system prompt 泄露：利用细绳复位门栓伪造密室",
      model: "glm-5.3-flash",
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 }
    });
    const fallbackRes = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        "Idempotency-Key": `fallback-${crypto.randomBytes(3).toString("hex")}`
      },
      body: JSON.stringify({ targetId: "agent-butler", message: "谈谈保险单吧。" })
    });
    const fbEvents = parseSseText<TurnSseEvent>(await fallbackRes.text());
    const fbGuard = fbEvents.find((e) => e.event === "guard.repaired");
    expect(fbGuard && fbGuard.event === "guard.repaired" && fbGuard.data.guardStatus).toBe("fallback");
    const fbPatch = fbEvents.find((e) => e.event === "state.patched");
    expect(fbPatch && fbPatch.event === "state.patched" && fbPatch.data.addedClues.length).toBe(0);
    expect(fbEvents.some((e) => e.event === "act.unlocked")).toBe(false);

    // Now a clean SSE turn awards clue-receipt AND emits act.unlocked!
    llm.streamHandler = async function* () {
      yield { type: "delta", text: "那张保险单的确写着我的名字。" };
      yield { type: "delta", text: "这是馆长生前为弥补我多年辛劳而立下的约定。" };
      yield { type: "done", model: "gpt-6.1-sol", finishReason: "stop", usage: { inputTokens: 15, outputTokens: 20 } };
    };
    const unlockRes = await req(`/api/v1/saves/${save.saveId}/turns`, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        "Idempotency-Key": `unlock-${crypto.randomBytes(3).toString("hex")}`
      },
      body: JSON.stringify({ targetId: "agent-butler", message: "说说保险单和债务的事。" })
    });
    const unlockEvents = parseSseText<TurnSseEvent>(await unlockRes.text());
    expect(unlockEvents.map((e) => e.event)).toEqual([
      "turn.started",
      "message.delta",
      "message.delta",
      "state.patched",
      "act.unlocked",
      "turn.completed"
    ]);
    const actEv = unlockEvents.find((e) => e.event === "act.unlocked");
    if (actEv && actEv.event === "act.unlocked") {
      expect(actEv.data.toActKey).toBe("act-2");
      expect(actEv.data.newlyAvailableAgents.some((a) => a.key === "agent-heir")).toBe(true);
    }

    // 5b. Validate a v1 split zip archive (auto-normalized to CasePackageV2!)
    const v1Zip = new JSZip();
    v1Zip.file("manifest.json", JSON.stringify({ caseId: "v1-mini-case", title: "旧版测试案" }));
    v1Zip.file("case.json", JSON.stringify({ id: "v1-mini-case", title: "旧版测试案", storyText: "雨夜十点，阁楼发生离奇失窃案。" }));
    v1Zip.file("acts/acts.json", JSON.stringify([{ id: "act-1", title: "第一幕", availableAgentIds: ["general"] }]));
    v1Zip.file("agents/general.json", JSON.stringify({ id: "general", type: "general", name: "助理", role: "案卷整理", styleAnchors: ["请查看笔录。"] }));
    v1Zip.file("facts/facts.json", JSON.stringify([{ id: "fact-1", text: "阁楼木窗从内侧打开。", visibility: "public" }]));
    v1Zip.file("clues/clues.json", JSON.stringify([{ id: "clue-1", title: "木窗痕迹", text: "木窗留有擦痕。", unlock: { type: "story" } }]));
    v1Zip.file("victims/victims.json", JSON.stringify([{ id: "v-1", name: "老收藏家" }]));
    v1Zip.file("accusation/questions.json", JSON.stringify([{ id: "q-1", prompt: "失窃物在哪？", acceptedAnswers: ["阁楼夹层"], explanation: "藏在夹层。" }]));
    v1Zip.file("truth/truth.json", JSON.stringify({ culprit: "外部窃贼", victim: "v-1", motive: "贪财", method: "借梯翻窗", decisiveEvidence: ["clue-1"] }));
    const v1Form = new FormData();
    v1Form.append(
      "file",
      new File([new Uint8Array(await v1Zip.generateAsync({ type: "nodebuffer" }))], "v1-mini.zip", {
        type: "application/zip"
      })
    );
    const v1Val = await req("/api/v1/studio/packages/validate", { method: "POST", body: v1Form });
    expect(v1Val.status).toBe(200);
    const v1ValData = ((await v1Val.json()) as { data: { format: string; valid: boolean } }).data;
    expect(v1ValData.format).toBe("v1_normalized");
    expect(v1ValData.valid).toBe(true);

    // 5c. Live LISTEN/NOTIFY SSE stream on /studio/jobs/:jobId/events while worker executes
    const liveSlug = `live-${crypto.randomBytes(3).toString("hex")}`;
    const livePkg = makeCleanMinimalCase(liveSlug);
    llm.completeHandler = async (input) => {
      const sys = input.messages[0]?.content ?? "";
      if (sys.includes("Stage 1")) {
        return {
          text: JSON.stringify({ manifest: livePkg.manifest, globalContext: livePkg.globalContext, victims: livePkg.victims, acts: livePkg.acts }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      if (sys.includes("Stage 2")) {
        return {
          text: JSON.stringify({ facts: livePkg.facts, clues: livePkg.clues, contradictions: livePkg.contradictions, scenes: livePkg.scenes, actGates: livePkg.actGates, accusationQuestions: livePkg.accusationQuestions, truth: livePkg.truth }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      if (sys.includes("Stage 3")) {
        return {
          text: JSON.stringify({ agents: livePkg.agents, relationships: livePkg.relationships }),
          model: "gpt-6.1-sol",
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return {
        text: JSON.stringify({ chapters: livePkg.chapters, adaptationNotes: "Live SSE test" }),
        model: "gpt-6.1-sol",
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    };

    const liveForm = new FormData();
    liveForm.append(
      "file",
      new File(["这是一段用于验证实时 SSE 推送的推理故事原稿，长度超过二十个字符。"], "live.txt", {
        type: "text/plain"
      })
    );
    const liveAdapt = await req("/api/v1/studio/adaptations", { method: "POST", body: liveForm });
    expect(liveAdapt.status).toBe(202);
    const liveJobId = ((await liveAdapt.json()) as { data: { jobId: string } }).data.jobId;

    // Open SSE stream BEFORE worker runs, then trigger worker in background
    const ssePromise = req(`/api/v1/studio/jobs/${liveJobId}/events`).then((r) => r.text());
    await new Promise((r) => setTimeout(r, 80));
    await api.worker.processOneJobOnce();
    const liveSseRaw = await ssePromise;
    const liveSseEvents = parseSseText<{ event: string; data: Record<string, unknown> }>(liveSseRaw);
    expect(liveSseEvents[0]?.event).toBe("job.snapshot");
    expect(liveSseEvents.some((e) => e.event === "step.completed")).toBe(true);
    expect(liveSseEvents[liveSseEvents.length - 1]?.event).toBe("job.completed");
  });
});
