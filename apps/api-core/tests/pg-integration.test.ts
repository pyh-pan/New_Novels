import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CasePackageV2, ValidationReport } from "@new-novels/contracts";
import type { PostgresConnectionConfig } from "@new-novels/ports";
import {
  CoworkSsoAuthAdapter,
  PgLoBlobStorage,
  PgSkipLockedJobQueue
} from "@new-novels/adapters-cowork";
import { WebCryptoJwtAuthAdapter } from "@new-novels/adapters-cloud";
import {
  createInitPgClient,
  createPgPool,
  createRepositories,
  EXPECTED_TABLE_NAMES,
  initDb,
  seedCasesFromDir,
  seedSingleCasePackage,
  type Repositories
} from "../src/db/index";

const PG_CONFIG: PostgresConnectionConfig = {
  host: "localhost",
  port: 5432,
  database: "new_novels_test",
  user: process.env.USER || "panyihang",
  password: "",
  maxPoolSize: 10
};

function makeFixtureCase(slug: string, titleSuffix = ""): CasePackageV2 {
  const p0 = "深夜十一点，庄园书房传来一声沉闷的枪响。";
  const p1 = "管家推开未上锁的侧门，只见地板上散落着一封烧焦的遗嘱。";
  const p2 = "次日清晨，侦探在壁炉灰烬中发现了刻有字母M的袖扣。";

  return {
    manifest: {
      schemaVersion: "case-package/v2",
      slug,
      title: `猎人庄园测试案${titleSuffix}`,
      subtitle: "经典密室枪声",
      synopsis: "庄园主人遇害，调查线索并揭开真凶。",
      language: "zh-CN",
      entryActKey: "act-1",
      entryChapterKey: "ch-1",
      tags: ["mystery", "classic"],
      source: {
        title: "Hunter's Lodge",
        author: "Agatha Christie",
        origin: "bundled",
        rightsStatus: "public_domain",
        rightsNote: ""
      }
    },
    globalContext: {
      era: "1920s England",
      setting: "Derbyshire hunting lodge",
      casePremise: "A wealthy uncle is shot in the study during a storm.",
      toneRules: ["Keep literary restraint"],
      generalKeywords: ["枪声", "遗嘱", "袖扣"]
    },
    victims: [
      {
        key: "victim-pace",
        name: "哈林顿·佩斯",
        role: "庄园主人",
        causeOfDeath: "近距离枪击"
      }
    ],
    acts: [
      {
        key: "act-1",
        sortOrder: 0,
        title: "第一幕：书房枪声",
        summary: "初步勘查与问询",
        availableAgentKeys: ["general", "agent-roger"],
        lockedFactKeys: ["fact-truth-cufflink"],
        entryBeats: ["勘查书房"]
      },
      {
        key: "act-2",
        sortOrder: 1,
        title: "第二幕：对质时刻",
        summary: "揭露时间线矛盾",
        availableAgentKeys: ["general", "agent-roger", "agent-zoe"],
        lockedFactKeys: [],
        entryBeats: ["质询佐伊"]
      }
    ],
    chapters: [
      {
        key: "ch-1",
        sortOrder: 0,
        title: "第一章 枪声",
        subtitle: "雨夜",
        bodyMarkdown: `${p0}\n\n${p1}`,
        paragraphs: [
          { index: 0, text: p0, charCount: p0.length },
          { index: 1, text: p1, charCount: p1.length }
        ],
        availableFromStart: true,
        unlockActKey: null
      },
      {
        key: "ch-2",
        sortOrder: 1,
        title: "第二章 灰烬中的袖扣",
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
        name: "案件助理",
        publicRole: "现场整理与线索顾问",
        aliases: ["助手"],
        promptVersion: "agent-runtime/v3",
        lieStrategy: [],
        personality: {
          speechStyle: "冷静克制",
          emotionalBaseline: "客观",
          stressResponse: "沉稳",
          evasiveHabits: []
        },
        emotionalArc: { calm: "平静分析", guarded: "提醒审慎", cornered: "聚焦证据" },
        styleAnchors: ["我们先把已知证据按时间线理清。"],
        publicBackground: ["随行记录员"],
        coverStory: [],
        deflectionDirectives: [],
        guardrailSecrets: [],
        pressureProfile: { baseline: 0, thresholds: { guarded: 3, cornered: 6 }, increaseRules: [] },
        revealRules: []
      },
      {
        key: "agent-roger",
        type: "npc",
        sortOrder: 1,
        name: "罗杰·哈弗林",
        publicRole: "死者侄子",
        aliases: ["罗杰"],
        promptVersion: "agent-runtime/v3",
        lieStrategy: ["声称自己在伦敦俱乐部"],
        personality: {
          speechStyle: "彬彬有礼但略显急躁",
          emotionalBaseline: "表面镇定",
          stressResponse: "转移话题",
          evasiveHabits: ["推脱给伦敦行程"]
        },
        emotionalArc: { calm: "从容应答", guarded: "语气生硬", cornered: "语无伦次" },
        styleAnchors: ["那晚我人在伦敦，根本不在庄园。"],
        publicBackground: ["继承顺位第一的侄子"],
        coverStory: ["乘晚班火车前往伦敦"],
        deflectionDirectives: ["强调不在场证明"],
        guardrailSecrets: ["罗杰其实合谋伪造了黑胡子陌生人"],
        pressureProfile: {
          baseline: 0,
          thresholds: { guarded: 2, cornered: 5 },
          increaseRules: [
            {
              id: "pr-cufflink",
              topics: ["袖扣"],
              clueKeys: ["clue-cufflink"],
              factKeys: [],
              contradictionKeys: [],
              delta: 3,
              reason: "被质问袖扣来源"
            }
          ]
        },
        revealRules: [
          {
            id: "rr-will",
            factKey: "fact-debt",
            requiresTopics: ["债务", "遗嘱"],
            requiresClueKeys: [],
            requiresFactKeys: [],
            requiresContradictionKeys: [],
            revealMode: "reluctant"
          }
        ]
      },
      {
        key: "agent-zoe",
        type: "npc",
        sortOrder: 2,
        name: "佐伊·哈弗林",
        publicRole: "罗杰之妻",
        aliases: ["佐伊"],
        promptVersion: "agent-runtime/v3",
        lieStrategy: ["假装目击黑胡子男"],
        personality: {
          speechStyle: "戏剧化",
          emotionalBaseline: "谨慎",
          stressResponse: "反问",
          evasiveHabits: ["装病"]
        },
        emotionalArc: { calm: "泰然", guarded: "警惕", cornered: "慌乱" },
        styleAnchors: ["我亲眼看见那个黑胡子陌生人闯进来。"],
        publicBackground: ["舞台剧演员出身"],
        coverStory: ["在楼上卧室休息"],
        deflectionDirectives: ["坚持黑胡子男说法"],
        guardrailSecrets: ["佐伊与管家实为同一人伪装"],
        pressureProfile: { baseline: 1, thresholds: { guarded: 3, cornered: 6 }, increaseRules: [] },
        revealRules: []
      }
    ],
    facts: [
      {
        key: "fact-gunshot",
        text: "枪声响起于深夜十一点整。",
        visibility: "public",
        actKey: "act-1",
        ownerAgentKeys: ["agent-roger"],
        relatedClueKeys: ["clue-will"],
        keywords: ["枪声", "十一点"]
      },
      {
        key: "fact-debt",
        text: "罗杰在伦敦欠下巨额赌债，急需继承遗产。",
        visibility: "unlocked",
        actKey: "act-1",
        ownerAgentKeys: ["agent-roger"],
        relatedClueKeys: ["clue-will"],
        keywords: ["债务", "遗产"]
      },
      {
        key: "fact-truth-cufflink",
        text: "壁炉中的袖扣属于罗杰的礼服。",
        visibility: "truth",
        actKey: "act-2",
        ownerAgentKeys: ["agent-roger"],
        relatedClueKeys: ["clue-cufflink"],
        keywords: ["袖扣", "壁炉"]
      }
    ],
    clues: [
      {
        key: "clue-will",
        sortOrder: 0,
        title: "烧焦的遗嘱残页",
        text: "书房地板上散落着尚未燃尽的遗嘱，写明遗产归罗杰所有。",
        tag: "clue",
        sourceLabel: "书房现场",
        unlockHints: ["检查书房"],
        unlockRule: {
          trigger: "scene-inspect",
          sceneKey: "scene-study",
          objectId: "obj-fireplace",
          topics: [],
          requiresFactKeys: [],
          requiresClueKeys: []
        }
      },
      {
        key: "clue-cufflink",
        sortOrder: 1,
        title: "灰烬中的袖扣",
        text: "刻有字母M的袖扣。",
        tag: "clue",
        sourceLabel: "壁炉灰烬",
        unlockHints: ["询问袖扣"],
        unlockRule: {
          trigger: "agent-response",
          agentKey: "agent-roger",
          topics: ["袖扣"],
          requiresFactKeys: [],
          requiresClueKeys: []
        }
      }
    ],
    contradictions: [
      {
        key: "contra-alibi",
        title: "伦敦不在场证明矛盾",
        description: "罗杰声称在伦敦，但其债务与袖扣指向案发当夜。",
        factKeys: ["fact-gunshot", "fact-debt"],
        clueKeys: ["clue-will"],
        agentKeys: ["agent-roger"]
      }
    ],
    scenes: [
      {
        key: "scene-study",
        actKey: "act-1",
        title: "庄园书房",
        location: "一楼西翼",
        ambientText: "壁炉余烬未熄，空气中弥漫火药味。",
        interactableObjects: [
          {
            id: "obj-fireplace",
            name: "壁炉灰烬",
            inspectPrompt: "拨开灰烬",
            inspectResult: "发现一页半焦的遗嘱纸片。",
            unlocksFactKeys: ["fact-debt"],
            unlocksClueKeys: ["clue-will"]
          }
        ]
      }
    ],
    relationships: [
      {
        fromAgentKey: "agent-roger",
        toAgentKey: "agent-zoe",
        attitude: "夫妻同盟",
        summary: "彼此掩护",
        knownFactKeysAboutOther: []
      }
    ],
    actGates: [
      {
        key: "gate-1-to-2",
        fromActKey: "act-1",
        toActKey: "act-2",
        requiredClueKeys: ["clue-will"],
        requiredFactKeys: ["fact-debt"],
        requiredContradictionKeys: [],
        requiredNpcInteractions: [],
        requiredSceneInteractions: [],
        unlockNarrative: "掌握遗嘱与债务线索后，你决定直接与佐伊对质。",
        unlockChapterKey: "ch-2"
      }
    ],
    accusationQuestions: [
      {
        key: "q-culprit",
        sortOrder: 0,
        prompt: "谁是谋害佩斯先生的幕后主谋？",
        answerSpec: {
          acceptedAnswers: ["罗杰", "罗杰·哈弗林"],
          requiredConcepts: [["罗杰", "哈弗林"]],
          rubric: "指认罗杰·哈弗林",
          supportingClueKeys: ["clue-will"],
          supportingFactKeys: ["fact-debt"]
        },
        explanation: "罗杰因巨额债务与佐伊合谋杀害叔父。"
      },
      {
        key: "q-motive",
        sortOrder: 1,
        prompt: "凶手的作案动机是什么？",
        answerSpec: {
          acceptedAnswers: ["遗产", "债务"],
          requiredConcepts: [["遗产", "债务", "继承"]],
          rubric: "指出巨额债务与继承遗产",
          supportingClueKeys: ["clue-will"],
          supportingFactKeys: ["fact-debt"]
        },
        explanation: "罗杰深陷赌债，急于继承遗产。"
      }
    ],
    truth: {
      culpritKind: "npc",
      culpritAgentKey: "agent-roger",
      culpritEntityName: "罗杰·哈弗林",
      victimKey: "victim-pace",
      motive: "偿还巨额赌债并继承遗产",
      method: "伪造不在场证明并由共犯在庄园行凶",
      decisiveEvidenceKeys: ["clue-will", "clue-cufflink"]
    }
  };
}

describe("PostgreSQL 16 Schema, Adapters & Repositories Integration Tests", () => {
  let pool: Pool;
  let repos: Repositories;
  let blobs: PgLoBlobStorage;
  let queue: PgSkipLockedJobQueue;
  let ssoAuth: CoworkSsoAuthAdapter;
  let jwtAuth: WebCryptoJwtAuthAdapter;

  beforeAll(async () => {
    pool = createPgPool(PG_CONFIG, { applicationName: "new-novels-pg-test" });

    // Clean public schema completely in dedicated test DB so initDb is tested from zero.
    await pool.query(`DROP SCHEMA IF EXISTS public CASCADE`);
    await pool.query(`CREATE SCHEMA public`);
    await pool.query(`CREATE EXTENSION IF NOT EXISTS lo`);

    // Run initDb #1 (fresh create)
    const client1 = createInitPgClient(PG_CONFIG);
    await client1.connect();
    let firstRes;
    try {
      firstRes = await initDb(client1);
    } finally {
      await client1.end();
    }
    expect(firstRes.tablesCreated).toHaveLength(27);
    expect(firstRes.tablesSkipped).toHaveLength(0);
    expect(firstRes.triggersCreated).toContain("trg_blobs_lo_cleanup");

    // Run initDb #2 (idempotency proof)
    const client2 = createInitPgClient(PG_CONFIG);
    await client2.connect();
    let secondRes;
    try {
      secondRes = await initDb(client2);
    } finally {
      await client2.end();
    }
    expect(secondRes.tablesCreated).toHaveLength(0);
    expect(secondRes.tablesSkipped).toHaveLength(27);
    expect(secondRes.indexesCreated).toHaveLength(0);
    expect(secondRes.indexesSkipped.length).toBeGreaterThanOrEqual(30);

    repos = createRepositories(pool);
    blobs = new PgLoBlobStorage(pool);
    queue = new PgSkipLockedJobQueue(pool);
    ssoAuth = new CoworkSsoAuthAdapter({ pool });
    jwtAuth = new WebCryptoJwtAuthAdapter({
      pool,
      secret: "super-secret-cloud-jwt-signing-key-2026"
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("created all 27 ERD tables with valid indexes and enforces advisory lock contention", async () => {
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );
    const actualNames = new Set(tablesRes.rows.map((r) => r.table_name));
    for (const expected of EXPECTED_TABLE_NAMES) {
      expect(actualNames.has(expected)).toBe(true);
    }
    expect(actualNames.size).toBe(27);

    const invalidIdx = await pool.query<{ relname: string }>(
      `SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indisvalid = false`
    );
    expect(invalidIdx.rows).toHaveLength(0);

    // Hold advisory lock on clientA and verify clientB fails loud immediately.
    const holder = createInitPgClient(PG_CONFIG);
    const contender = createInitPgClient(PG_CONFIG);
    await holder.connect();
    await contender.connect();
    try {
      await holder.query(`SELECT pg_try_advisory_lock(724101, 1)`);
      await expect(initDb(contender)).rejects.toThrow(/advisory lock/i);
    } finally {
      await contender.end();
      await holder.end();
    }
  });

  it("PgLoBlobStorage uploads multi-chunk binary (>128KB), reads back identically, and leaves 0 orphan LOs after delete", async () => {
    const payload = crypto.randomBytes(150 * 1024); // > 2 chunks of 64KB
    const saved = await blobs.save({
      purpose: "case_cover",
      filename: "manor-cover.png",
      mimeType: "image/png",
      bytes: payload,
      ownerUserId: null
    });

    expect(saved.storageDriver).toBe("pg_lo");
    expect(saved.sizeBytes).toBe(payload.length);

    // Idempotent system seed dedup when ownerUserId === null.
    const savedAgain = await blobs.save({
      purpose: "case_cover",
      filename: "manor-cover.png",
      mimeType: "image/png",
      bytes: payload,
      ownerUserId: null
    });
    expect(savedAgain.id).toBe(saved.id);

    const meta = await blobs.getMetadata(saved.id);
    expect(meta?.sha256).toBe(saved.sha256);

    const readBack = await blobs.read(saved.id);
    expect(readBack).not.toBeNull();
    expect(readBack!.bytes.equals(payload)).toBe(true);

    const oidRes = await pool.query<{ lo_oid: string }>(`SELECT lo_oid::text FROM blobs WHERE id = $1::uuid`, [
      saved.id
    ]);
    const loOid = oidRes.rows[0]?.lo_oid;
    expect(loOid).toBeTruthy();

    const deleted = await blobs.remove(saved.id);
    expect(deleted).toBe(true);
    expect(await blobs.read(saved.id)).toBeNull();

    // Verify trg_blobs_lo_cleanup unlinked the Large Object with 0 orphans!
    const orphanRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM pg_largeobject_metadata WHERE oid = $1::oid`,
      [loOid]
    );
    expect(Number(orphanRes.rows[0]?.cnt)).toBe(0);
  });

  it("CoworkSsoAuthAdapter upserts Chinese UTF-8 SSO identity into PostgreSQL and syncs profile updates", async () => {
    const json1 = JSON.stringify({
      userId: "sso_cn_01",
      username: "lin_detective",
      nickname: "林探长",
      email: "lin@rednote.test"
    });
    const hdr1 = new Headers({
      "Decrypted-Userinfo": Buffer.from(json1, "utf8").toString("latin1")
    });

    const p1 = await ssoAuth.authenticate(hdr1);
    expect(p1.displayName).toBe("林探长");
    expect(p1.email).toBe("lin@rednote.test");
    expect(p1.userId).toMatch(/^[0-9a-f-]{36}$/);

    // Second login with updated display name keeps SAME internal UUID and updates display_name!
    const json2 = JSON.stringify({
      userId: "sso_cn_01",
      username: "lin_detective",
      nickname: "林大侦探",
      email: "lin@rednote.test"
    });
    const hdr2 = new Headers({
      "Decrypted-Userinfo": Buffer.from(json2, "utf8").toString("latin1")
    });
    const p2 = await ssoAuth.authenticate(hdr2);
    expect(p2.userId).toBe(p1.userId);
    expect(p2.displayName).toBe("林大侦探");

    // Missing header must throw 401.
    await expect(ssoAuth.authenticate(new Headers())).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      status: 401
    });
  });

  it("seedCasesFromDir is idempotent on unchanged files, bumps version_no on edits, and isolates public bundle from truth/private facts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nn-seed-test-"));
    try {
      const pkgV1 = makeFixtureCase("hunters-lodge-it");
      fs.writeFileSync(path.join(tmpDir, "hunters-lodge-it.v2.json"), JSON.stringify(pkgV1), "utf8");

      const firstSeed = await seedCasesFromDir(pool, tmpDir);
      expect(firstSeed.inserted).toEqual(["hunters-lodge-it"]);
      expect(firstSeed.skipped).toEqual([]);

      const secondSeed = await seedCasesFromDir(pool, tmpDir);
      expect(secondSeed.inserted).toEqual([]);
      expect(secondSeed.skipped).toEqual(["hunters-lodge-it"]);

      const v1Id = firstSeed.outcomes[0]!.versionId;

      // Public bundle must only expose availableFromStart chapters & act-1 agents, and zero truth fields.
      const bundle = await repos.cases.getPublicCaseVersionBundle(v1Id);
      expect(bundle).not.toBeNull();
      expect(bundle!.chapters.map((c) => c.key)).toEqual(["ch-1"]);
      expect(bundle!.chapterOutline.map((c) => c.key)).toEqual(["ch-1", "ch-2"]);
      expect(bundle!.initialAgents.map((a) => a.key)).toEqual(["general", "agent-roger"]);
      expect(bundle!.accusationQuestionCount).toBe(2);

      // Internal package round-trips losslessly (including truth & guardrailSecrets).
      const loadedPkg = await repos.cases.getCaseVersionPackage(v1Id);
      expect(loadedPkg).not.toBeNull();
      expect({
        ...loadedPkg!,
        facts: [...loadedPkg!.facts].sort((a, b) => a.key.localeCompare(b.key))
      }).toEqual({
        ...pkgV1,
        facts: [...pkgV1.facts].sort((a, b) => a.key.localeCompare(b.key))
      });

      // Mutating case content creates version_no=2 cleanly without altering version_no=1.
      const pkgV2 = makeFixtureCase("hunters-lodge-it", "（修订版）");
      fs.writeFileSync(path.join(tmpDir, "hunters-lodge-it.v2.json"), JSON.stringify(pkgV2), "utf8");
      const thirdSeed = await seedCasesFromDir(pool, tmpDir);
      expect(thirdSeed.inserted).toEqual(["hunters-lodge-it"]);
      expect(thirdSeed.outcomes[0]?.versionNo).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports non_npc_entity culprit (null culprit_agent_key) cleanly in case_truths", async () => {
    const ruePkg = makeFixtureCase("rue-morgue-it");
    ruePkg.truth = {
      culpritKind: "non_npc_entity",
      culpritAgentKey: null,
      culpritEntityName: "逃脱的婆罗洲猩猩",
      victimKey: "victim-pace",
      motive: "受惊失控",
      method: "翻墙闯入室内",
      decisiveEvidenceKeys: ["clue-cufflink"]
    };
    const outcome = await seedSingleCasePackage(pool, ruePkg);
    expect(outcome.action).toBe("inserted");

    const loaded = await repos.cases.getCaseVersionPackage(outcome.versionId);
    expect(loaded?.truth.culpritKind).toBe("non_npc_entity");
    expect(loaded?.truth.culpritAgentKey).toBeNull();
    expect(loaded?.truth.culpritEntityName).toBe("逃脱的婆罗洲猩猩");
  });

  it("PgSkipLockedJobQueue ensures exactly 1 of 2 concurrent workers claims a single job and supports step checkpoint retry", async () => {
    const user = await repos.users.upsertExternalIdentity({
      provider: "cowork_sso",
      providerSubject: "sso_worker_owner",
      displayName: "创作者甲"
    });

    const enqueued = await queue.enqueue({
      jobType: "source_to_case",
      ownerUserId: user.id,
      idempotencyKey: "job-idem-001",
      payload: { filename: "story.txt" },
      steps: [
        { stepKey: "extract", stepOrder: 0, label: "文本提取" },
        { stepKey: "structure", stepOrder: 1, label: "结构改编" },
        { stepKey: "validate", stepOrder: 2, label: "公平性校验" }
      ]
    });
    expect(enqueued.replayed).toBe(false);

    // Idempotent enqueue replay returns same jobId.
    const replayed = await queue.enqueue({
      jobType: "source_to_case",
      ownerUserId: user.id,
      idempotencyKey: "job-idem-001",
      payload: { filename: "story.txt" },
      steps: []
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.jobId).toBe(enqueued.jobId);

    // Concurrent claim race: 2 workers compete for 1 job -> strictly 1 wins!
    const [claimA, claimB] = await Promise.all([
      queue.claimNext("worker-a", 60),
      queue.claimNext("worker-b", 60)
    ]);
    const winners = [claimA, claimB].filter((c) => c !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.jobId).toBe(enqueued.jobId);

    // Step 1 succeeds with checkpoint; Step 2 fails.
    await repos.studio.markStepRunning(enqueued.jobId, "extract", 15);
    await repos.studio.markStepSucceeded(
      enqueued.jobId,
      "extract",
      { extractedChars: 12000 },
      { progressPct: 33, latencyMs: 420 }
    );
    await repos.studio.markStepRunning(enqueued.jobId, "structure", 50);
    await repos.studio.markStepFailed(enqueued.jobId, "structure", "LLM timeout", 5000);
    await repos.studio.markJobFailed(enqueued.jobId, "AI_UPSTREAM_UNAVAILABLE", {
      message: "LLM timeout"
    });

    // Retry from failed step preserves step 1 checkpoint and resets step 2 to pending!
    const retried = await repos.studio.retryFromFailedStep(enqueued.jobId, user.id);
    expect(retried.status).toBe("queued");
    expect(retried.resumeFromStep).toBe("structure");

    const stepsAfterRetry = await repos.studio.getJobSteps(enqueued.jobId);
    expect(stepsAfterRetry[0]?.status).toBe("succeeded");
    expect(stepsAfterRetry[0]?.output).toEqual({ extractedChars: 12000 });
    expect(stepsAfterRetry[1]?.status).toBe("pending");
    expect(stepsAfterRetry[2]?.status).toBe("pending");
  });

  it("enforces two-phase turn reservation, 409 TURN_IN_PROGRESS, stale recovery, monotonic seq_no, notes optimistic locking, and accusation solve", async () => {
    const user = await repos.users.upsertExternalIdentity({
      provider: "cowork_sso",
      providerSubject: "sso_player_01",
      displayName: "测试玩家"
    });
    const shelf = await repos.cases.listShelf({ userId: user.id });
    const targetCase = shelf.find((c) => c.slug === "hunters-lodge-it");
    expect(targetCase).toBeTruthy();

    const { save, created } = await repos.saves.createOrResumeSave({
      userId: user.id,
      caseIdOrSlug: targetCase!.caseId,
      slotMode: "resume_or_create"
    });
    expect(created).toBe(true);

    // Phase 1: Reserve turn 1
    const r1 = await repos.turns.reserveTurn({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-roger",
      idempotencyKey: "turn-idem-1",
      userMessage: "你当晚真的在伦敦吗？"
    });
    expect(r1.kind).toBe("reserved");
    if (r1.kind !== "reserved") throw new Error("Expected reserved");

    // Concurrent turn on same save MUST throw 409 TURN_IN_PROGRESS.
    await expect(
      repos.turns.reserveTurn({
        saveId: save.id,
        userId: user.id,
        caseVersionId: save.caseVersionId,
        agentKey: "general",
        idempotencyKey: "turn-idem-concurrent",
        userMessage: "另一个标签页提问"
      })
    ).rejects.toMatchObject({ code: "TURN_IN_PROGRESS", status: 409 });

    // Commit turn 1 -> seq_no = 1
    const c1 = await repos.turns.commitTurn({
      turnId: r1.turnId,
      saveId: save.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-roger",
      assistantReply: "我当然在伦敦，只是债务的事让我很头疼。",
      assistantParagraphs: [
        {
          index: 0,
          text: "我当然在伦敦，只是债务的事让我很头疼。",
          charCount: "我当然在伦敦，只是债务的事让我很头疼。".length
        }
      ],
      revealedFactKeys: ["fact-debt"],
      discoveredClueKeys: ["clue-will"],
      discoveredContradictionKeys: [],
      sceneInteractionKeys: [],
      actGateUnlockedKey: "gate-1-to-2",
      unlockedActKey: "act-2",
      unlockedChapterKeys: ["ch-2"],
      nextActKey: "act-2",
      pressureDelta: 2,
      pressureLevelAfter: 2,
      moodAfter: "guarded",
      triggeredPressureRules: ["pr-cufflink"],
      askedTopics: ["债务"],
      guardStatus: "passed",
      guardViolations: [],
      modelId: "gpt-6.1-sol",
      latencyMs: 850,
      tokenUsage: { inputTokens: 120, outputTokens: 32 }
    });
    expect(c1.seqNo).toBe(1);
    expect(c1.stateVersion).toBe(2);

    // Idempotent replay of turn-idem-1 returns cached completed turn without creating a new row!
    const replay1 = await repos.turns.reserveTurn({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-roger",
      idempotencyKey: "turn-idem-1",
      userMessage: "你当晚真的在伦敦吗？"
    });
    expect(replay1.kind).toBe("replayed");
    if (replay1.kind === "replayed") {
      expect(replay1.turn.seqNo).toBe(1);
    }

    // Reserve turn 2 -> fail it -> verify it releases lock and does NOT pollute history!
    const r2 = await repos.turns.reserveTurn({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-roger",
      idempotencyKey: "turn-idem-2-fail",
      userMessage: "模拟上游超时"
    });
    expect(r2.kind).toBe("reserved");
    if (r2.kind === "reserved") {
      await repos.turns.failTurn(r2.turnId, save.id, "timeout");
    }

    // Reserve & commit turn 3 -> seq_no MUST be strictly gap-free 2!
    const r3 = await repos.turns.reserveTurn({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-zoe",
      idempotencyKey: "turn-idem-3",
      userMessage: "你看见了谁？"
    });
    expect(r3.kind).toBe("reserved");
    if (r3.kind !== "reserved") throw new Error("Expected reserved");
    const c3 = await repos.turns.commitTurn({
      turnId: r3.turnId,
      saveId: save.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-zoe",
      assistantReply: "我看见一个黑胡子陌生人。",
      assistantParagraphs: [
        {
          index: 0,
          text: "我看见一个黑胡子陌生人。",
          charCount: "我看见一个黑胡子陌生人。".length
        }
      ],
      revealedFactKeys: [],
      discoveredClueKeys: [],
      discoveredContradictionKeys: [],
      sceneInteractionKeys: [],
      actGateUnlockedKey: null,
      pressureDelta: 0,
      pressureLevelAfter: 1,
      moodAfter: "calm",
      triggeredPressureRules: [],
      askedTopics: ["黑胡子"],
      guardStatus: "passed",
      guardViolations: [],
      modelId: "gpt-6.1-sol",
      latencyMs: 600,
      tokenUsage: { inputTokens: 100, outputTokens: 20 }
    });
    expect(c3.seqNo).toBe(2);

    // Stale 90s in_progress turn recovery: backdate an in_progress turn and verify reserveTurn recovers it!
    const staleRes = await repos.turns.reserveTurn({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-roger",
      idempotencyKey: "turn-idem-stale-orig",
      userMessage: "假装进程崩溃的请求"
    });
    expect(staleRes.kind).toBe("reserved");
    if (staleRes.kind !== "reserved") throw new Error("Expected reserved");
    await pool.query(
      `UPDATE investigation_turns SET created_at = now() - interval '120 seconds' WHERE id = $1::uuid`,
      [staleRes.turnId]
    );
    const recovered = await repos.turns.reserveTurn({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      agentKey: "agent-roger",
      idempotencyKey: "turn-idem-after-stale",
      userMessage: "崩溃恢复后的新请求"
    });
    expect(recovered.kind).toBe("reserved");
    if (recovered.kind === "reserved") {
      await repos.turns.failTurn(recovered.turnId, save.id, "cleanup");
    }

    const history = await repos.turns.listTurnsAfterSeq({ saveId: save.id, userId: user.id });
    expect(history.map((t) => t.seqNo)).toEqual([1, 2]);

    // Soft-delete note + tombstone sync check
    const noteBeforeDel = await repos.notes.listNotes({ saveId: save.id, userId: user.id });
    expect(noteBeforeDel).toHaveLength(0);

    // Notes + Highlights + Optimistic Locking
    const quote = "烧焦的遗嘱";
    const quoteSha256 = crypto.createHash("sha256").update(quote, "utf8").digest("hex");
    const { note, highlight } = await repos.notes.createNote({
      saveId: save.id,
      userId: user.id,
      tag: "clue",
      body: "注意这封遗嘱为何没烧完",
      sourceLabel: "第一章 枪声",
      anchor: {
        targetType: "chapter",
        targetId: "ch-1",
        paragraphIndex: 1,
        charStart: 18,
        charEnd: 23,
        quoteText: quote,
        quoteSha256,
        prefixContext: "一封",
        suffixContext: "。"
      },
      highlightColor: "amber"
    });
    expect(note.version).toBe(1);
    expect(highlight?.noteId).toBe(note.noteId);

    const patched = await repos.notes.patchNote({
      saveId: save.id,
      userId: user.id,
      noteId: note.noteId,
      body: "更新后的笔记",
      expectedVersion: 1
    });
    expect(patched.version).toBe(2);

    // Stale version 1 MUST fail with 409 VERSION_CONFLICT.
    await expect(
      repos.notes.patchNote({
        saveId: save.id,
        userId: user.id,
        noteId: note.noteId,
        body: "并发覆盖",
        expectedVersion: 1
      })
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });

    // Soft-delete note hides from active list but keeps tombstone when includeDeleted=true.
    expect(
      await repos.notes.softDeleteNote({ saveId: save.id, userId: user.id, noteId: note.noteId })
    ).toBe(true);
    expect(await repos.notes.listNotes({ saveId: save.id, userId: user.id })).toHaveLength(0);
    const withTombstones = await repos.notes.listNotes({
      saveId: save.id,
      userId: user.id,
      includeDeleted: true
    });
    expect(withTombstones).toHaveLength(1);
    expect(withTombstones[0]?.deletedAt).toBeTruthy();

    // Accusation progression & solve
    const pkg = (await repos.cases.getCaseVersionPackage(save.caseVersionId))!;
    const a1 = await repos.accusations.recordAttempt({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      questionKey: "q-culprit",
      idempotencyKey: "acc-1",
      submittedAnswer: "罗杰·哈弗林",
      verdict: "correct",
      score: 1,
      gradingMode: "deterministic",
      feedback: "指认准确",
      solvedCase: false
    });
    expect(a1.attempt.attemptNo).toBe(1);
    const midState = await repos.accusations.getState({ saveId: save.id, userId: user.id, casePkg: pkg });
    expect(midState.currentQuestionIndex).toBe(1);

    const recapPayload = {
      saveId: save.id,
      caseTitle: pkg.manifest.title,
      solvedAt: new Date().toISOString(),
      stats: {
        totalTurns: 2,
        discoveredClues: 1,
        totalClues: 2,
        discoveredFacts: 1,
        discoveredContradictions: 0,
        accusationAttempts: 2
      },
      truth: {
        culpritKind: "npc",
        culpritAgentKey: "agent-roger",
        culpritName: "罗杰·哈弗林",
        motive: pkg.truth.motive,
        method: pkg.truth.method,
        decisiveEvidence: []
      },
      deductionChain: [],
      missedClues: [],
      questionExplanations: []
    };
    const a2 = await repos.accusations.recordAttempt({
      saveId: save.id,
      userId: user.id,
      caseVersionId: save.caseVersionId,
      questionKey: "q-motive",
      idempotencyKey: "acc-2",
      submittedAnswer: "遗产与债务",
      verdict: "correct",
      score: 1,
      gradingMode: "deterministic",
      feedback: "破案成功",
      solvedCase: true,
      recapSnapshot: recapPayload
    });
    expect(a2.solvedAt).toBeTruthy();

    const savedRecap = await repos.accusations.getSavedRecap(save.id, user.id);
    expect(savedRecap?.truth.culpritName).toBe("罗杰·哈弗林");
  });

  it("studio_drafts.is_publishable generated column blocks fatal drafts and unlocks publish once fatalCount=0", async () => {
    const creator = await repos.users.upsertExternalIdentity({
      provider: "cowork_sso",
      providerSubject: "sso_studio_creator",
      displayName: "剧本作者"
    });
    const draftPkg = makeFixtureCase("studio-draft-it");

    const fatalReport: ValidationReport = {
      ok: false,
      fatalCount: 1,
      warningCount: 0,
      issues: [
        {
          code: "F-REACH-CHAPTER",
          severity: "fatal",
          path: "/chapters/1",
          message: "Chapter 2 unreachable"
        }
      ]
    };

    const draft = await repos.studio.createDraft({
      ownerUserId: creator.id,
      origin: "uploaded_package",
      casePackage: draftPkg,
      validationReport: fatalReport
    });

    expect(draft.isPublishable).toBe(false);
    expect(draft.fatalCount).toBe(1);
    expect(draft.status).toBe("draft");

    // DB generated column MUST block publish with 422 PUBLISH_BLOCKED_BY_VALIDATION!
    await expect(
      repos.cases.publishDraftToVersion({
        draftId: draft.draftId,
        ownerUserId: creator.id,
        visibility: "private",
        expectedRevisionNo: 1
      })
    ).rejects.toMatchObject({ code: "PUBLISH_BLOCKED_BY_VALIDATION", status: 422 });

    // Patch draft with clean validation report -> is_publishable flips to true automatically in PG!
    const cleanReport: ValidationReport = {
      ok: true,
      fatalCount: 0,
      warningCount: 0,
      issues: []
    };
    const updatedPkg = structuredClone(draftPkg);
    updatedPkg.manifest.subtitle = "已修复版本";

    const patched = await repos.studio.patchDraftWithRevision({
      draftId: draft.draftId,
      ownerUserId: creator.id,
      expectedRevisionNo: 1,
      nextPackage: updatedPkg,
      validationReport: cleanReport,
      patchOps: [{ op: "replace", path: "/manifest/subtitle", value: "已修复版本" }],
      reversePatchOps: [{ op: "replace", path: "/manifest/subtitle", value: "经典密室枪声" }],
      diffSummary: { changedPaths: ["/manifest/subtitle"] },
      source: "manual_edit",
      comment: "Fix subtitle & clear fatal issue"
    });

    expect(patched.revisionNo).toBe(2);
    expect(patched.status).toBe("ready");
    expect(patched.isPublishable).toBe(true);

    const published = await repos.cases.publishDraftToVersion({
      draftId: draft.draftId,
      ownerUserId: creator.id,
      visibility: "public",
      expectedRevisionNo: 2
    });
    expect(published.versionNo).toBe(1);
    expect(published.visibility).toBe("public");

    // Verify revision listing, restoreRevision, and copilot proposal persistence.
    const revisions = await repos.studio.listRevisions(draft.draftId, creator.id);
    expect(revisions.map((r) => r.revisionNo)).toEqual([2, 1]);

    const rev1Id = revisions.find((r) => r.revisionNo === 1)!.revisionId;
    const restored = await repos.studio.restoreRevision({
      draftId: draft.draftId,
      ownerUserId: creator.id,
      revisionId: rev1Id,
      expectedRevisionNo: 2,
      revalidate: () => fatalReport
    });
    expect(restored.revisionNo).toBe(3);
    expect(restored.isPublishable).toBe(false);

    const proposalId = crypto.randomUUID();
    await repos.studio.saveCopilotProposal(draft.draftId, creator.id, {
      proposalId,
      draftId: draft.draftId,
      baseRevisionNo: 3,
      targetNodePath: "/manifest/subtitle",
      rationale: "Refine subtitle",
      operations: [{ op: "replace", path: "/manifest/subtitle", value: "新副标题" }],
      beforeSnippet: "经典密室枪声",
      afterSnippet: "新副标题",
      predictedValidation: cleanReport,
      resolvedIssueCodes: ["F-REACH-CHAPTER"],
      introducedIssueCodes: [],
      createdAt: new Date().toISOString()
    });
    const loadedProposal = await repos.studio.getCopilotProposal(
      draft.draftId,
      creator.id,
      proposalId
    );
    expect(loadedProposal?.rationale).toBe("Refine subtitle");
  });

  it("WebCryptoJwtAuthAdapter signs/verifies HS256 JWTs and revokes entire refresh_sessions family on token replay", async () => {
    const user = await repos.users.upsertExternalIdentity({
      provider: "google",
      providerSubject: "google_cloud_01",
      displayName: "云端侦探",
      email: "cloud.detective@example.com"
    });

    const initialRefresh = await jwtAuth.issueRefreshSession({
      userId: user.id,
      clientPlatform: "ios",
      deviceId: "iphone-16-pro"
    });
    const accessToken = jwtAuth.issueAccessToken({
      userId: user.id,
      role: user.role,
      sessionId: initialRefresh.sessionId
    });

    const principal = await jwtAuth.authenticate(
      new Headers({ Authorization: `Bearer ${accessToken}` })
    );
    expect(principal.userId).toBe(user.id);
    expect(principal.authMode).toBe("bearer_jwt");

    // Normal rotation succeeds.
    const rotated = await jwtAuth.rotateRefreshSession({
      rawRefreshToken: initialRefresh.refreshToken
    });
    expect(rotated.refresh.familyId).toBe(initialRefresh.familyId);

    // Replaying the old refresh token MUST fail with 401 REFRESH_TOKEN_REUSED and revoke the whole family!
    await expect(
      jwtAuth.rotateRefreshSession({ rawRefreshToken: initialRefresh.refreshToken })
    ).rejects.toMatchObject({ code: "REFRESH_TOKEN_REUSED", status: 401 });

    // Even the newer rotated token in the same family is now revoked!
    await expect(
      jwtAuth.rotateRefreshSession({ rawRefreshToken: rotated.refresh.refreshToken })
    ).rejects.toMatchObject({ code: "REFRESH_TOKEN_REUSED", status: 401 });
  });

  it("seeds all 5 real migrated seed/cases/*.v2.json cases idempotently into PostgreSQL", async () => {
    const seedDir = path.resolve(process.cwd(), "seed/cases");
    if (!fs.existsSync(seedDir)) {
      return;
    }

    const first = await seedCasesFromDir(pool, seedDir);
    expect(first.total).toBe(5);
    expect(first.inserted.sort()).toEqual([
      "anne-rodway",
      "hunters-lodge",
      "purloined-letter",
      "rue-morgue",
      "speckled-band"
    ]);

    // Second run MUST skip all 5 with 0 inserts!
    const second = await seedCasesFromDir(pool, seedDir);
    expect(second.inserted).toEqual([]);
    expect(second.skipped).toHaveLength(5);

    // Verify rue-morgue non_npc_entity culprit isolation on real migrated seed!
    const rueOutcome = first.outcomes.find((o) => o.slug === "rue-morgue");
    expect(rueOutcome).toBeTruthy();
    const rueBundle = await repos.cases.getPublicCaseVersionBundle(rueOutcome!.versionId);
    expect(rueBundle).not.toBeNull();
    expect(rueBundle!.initialAgents.some((a) => a.key.includes("ourang"))).toBe(false);

    const ruePkg = await repos.cases.getCaseVersionPackage(rueOutcome!.versionId);
    expect(ruePkg?.truth.culpritKind).toBe("non_npc_entity");
    expect(ruePkg?.truth.culpritAgentKey).toBeNull();
  });
});
