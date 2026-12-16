import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AccusationStateDto,
  CasePackageV2,
  CaseRecapDto,
  CaseShelfSummary,
  CaseVersionBundle,
  CopilotProposalDto,
  GameSaveSnapshot,
  InspectSceneResponse,
  InvestigationTurnDto,
  PlayerNoteDto,
  SessionMe,
  StudioDraftDetail,
  StudioDraftRevisionDto,
  StudioDraftSummary,
  StudioJobDetail,
  TextHighlightDto,
  TurnSseEvent
} from "@new-novels/contracts";
import { ApiClientError, type NewNovelsClient } from "@new-novels/sdk";
import { App } from "../src/App";
import { segmentTextWithHighlights } from "../src/lib/anchors";
import { sha256Hex } from "../src/lib/sha256";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const UUID_USER = "11111111-1111-4111-8111-111111111111";
const UUID_CASE = "22222222-2222-4222-8222-222222222222";
const UUID_VER = "33333333-3333-4333-8333-333333333333";
const UUID_SAVE = "44444444-4444-4444-8444-444444444444";
const UUID_TURN = "55555555-5555-4555-8555-555555555555";
const UUID_NOTE = "66666666-6666-4666-8666-666666666666";
const UUID_HL = "77777777-7777-4777-8777-777777777777";
const UUID_DRAFT = "88888888-8888-4888-8888-888888888888";
const UUID_PROP = "99999999-9999-4999-8999-999999999999";
const UUID_REV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_ATTEMPT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UUID_JOB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function ok<T>(data: T) {
  return Promise.resolve({ data, etag: null, status: 200 });
}

function makeSession(overrides: Partial<SessionMe["capabilities"]> = {}): SessionMe {
  return {
    user: {
      id: UUID_USER,
      displayName: "林思语",
      handle: "linsiyu",
      email: "linsiyu@example.com",
      avatarUrl: null,
      role: "creator"
    },
    authMode: "cowork_sso",
    capabilities: {
      textAiEnabled: true,
      imageAiEnabled: false,
      studioEnabled: true,
      directBlobUpload: false,
      maxSourceUploadBytes: 10 * 1024 * 1024,
      maxPackageUploadBytes: 20 * 1024 * 1024,
      supportedAuthProviders: ["cowork_sso"],
      ...overrides
    }
  };
}

function makeCaseShelf(): CaseShelfSummary[] {
  return [
    {
      caseId: UUID_CASE,
      slug: "hunters-lodge",
      title: "猎人小屋疑案",
      subtitle: "荒原上的密室枪声",
      synopsis: "暴风雨之夜，猎人小屋的枪房内传出一声枪响。",
      sourceTitle: "猎人小屋历险记",
      sourceAuthor: "阿加莎·克里斯蒂",
      visibility: "bundled",
      rightsStatus: "public_domain",
      tags: ["密室", "古典推理"],
      publishedVersionId: UUID_VER,
      versionNo: 1,
      coverBlobId: null,
      stats: { chapters: 2, agents: 3, acts: 2, clues: 5, estimatedMinutes: 25 },
      myActiveSave: {
        saveId: UUID_SAVE,
        caseId: UUID_CASE,
        caseVersionId: UUID_VER,
        slotNo: 1,
        status: "active",
        currentActKey: "act-1",
        currentChapterKey: "ch-1",
        stateVersion: 1,
        discoveredCluesCount: 1,
        totalCluesCount: 5,
        lastPlayedAt: "2026-12-16T08:00:00Z"
      }
    }
  ];
}

function makeSaveSnapshot(): GameSaveSnapshot {
  return {
    saveId: UUID_SAVE,
    caseId: UUID_CASE,
    caseSlug: "hunters-lodge",
    caseVersionId: UUID_VER,
    slotNo: 1,
    status: "active",
    stateVersion: 1,
    latestTurnSeq: 0,
    currentActKey: "act-1",
    currentChapterKey: "ch-1",
    unlockedActKeys: ["act-1"],
    unlockedChapterKeys: ["ch-1"],
    availableAgents: [
      {
        key: "general",
        type: "general",
        name: "调查助手",
        publicRole: "现场整理与线索核对",
        aliases: ["助手"],
        mood: "calm"
      },
      {
        key: "mrs-middleton",
        type: "npc",
        name: "米德尔顿太太",
        publicRole: "临时女管家",
        aliases: ["女管家", "米德尔顿"],
        mood: "calm"
      }
    ],
    availableScenes: [
      {
        key: "gun-room",
        actKey: "act-1",
        title: "枪房现场",
        location: "猎人小屋一层东侧",
        ambientText: "壁炉微温，窗栓半开，地面整洁得反常。",
        objects: [
          { id: "window-latch", name: "半开的木窗栓", inspected: false }
        ]
      }
    ],
    discoveries: {
      clues: [],
      facts: [],
      contradictions: [],
      sceneInteractionKeys: []
    },
    updatedAt: "2026-12-16T08:00:00Z"
  };
}

function makeBundle(): CaseVersionBundle {
  return {
    versionId: UUID_VER,
    caseId: UUID_CASE,
    slug: "hunters-lodge",
    versionNo: 1,
    contentHash: "hash-v1",
    title: "猎人小屋疑案",
    subtitle: "荒原上的密室枪声",
    sourceTitle: "猎人小屋历险记",
    sourceAuthor: "阿加莎·克里斯蒂",
    coverBlobId: null,
    entryActKey: "act-1",
    entryChapterKey: "ch-1",
    acts: [
      { key: "act-1", sortOrder: 0, title: "第一幕 · 荒原夜访", summary: "初探小屋", entryBeats: [] },
      { key: "act-2", sortOrder: 1, title: "第二幕 · 伦敦归来", summary: "揭露破绽", entryBeats: [] }
    ],
    chapterOutline: [
      {
        key: "ch-1",
        sortOrder: 0,
        title: "第一章 荒原上的枪声",
        subtitle: "枪房与反锁的门",
        availableFromStart: true,
        unlockActKey: null,
        charCount: 60
      },
      {
        key: "ch-2",
        sortOrder: 1,
        title: "第二章 缺失的手枪",
        subtitle: "电报与时间差",
        availableFromStart: false,
        unlockActKey: "act-2",
        charCount: 50
      }
    ],
    chapters: [
      {
        key: "ch-1",
        sortOrder: 0,
        title: "第一章 荒原上的枪声",
        subtitle: "枪房与反锁的门",
        paragraphs: [
          {
            index: 0,
            text: "枪房、窗户、锁住的门，这些东西像几枚冷硬的棋子摆在棋盘上。",
            charCount: 30
          }
        ],
        charCount: 30
      }
    ],
    initialAgents: makeSaveSnapshot().availableAgents,
    initialScenes: makeSaveSnapshot().availableScenes,
    accusationQuestionCount: 2
  };
}

function makeCasePackage(): CasePackageV2 {
  return {
    manifest: {
      schemaVersion: "case-package/v2",
      slug: "hunters-lodge",
      title: "猎人小屋疑案",
      subtitle: "荒原上的密室枪声",
      synopsis: "暴风雨之夜的密室枪击案。",
      language: "zh-CN",
      entryActKey: "act-1",
      entryChapterKey: "ch-1",
      tags: ["密室"],
      source: {
        title: "猎人小屋历险记",
        author: "阿加莎·克里斯蒂",
        origin: "bundled",
        rightsStatus: "public_domain",
        rightsNote: ""
      }
    },
    globalContext: {
      era: "1920s",
      setting: "德比郡荒原猎人小屋",
      casePremise: "佩斯先生在反锁的枪房中遭枪击身亡。",
      toneRules: ["克制"],
      generalKeywords: ["枪房"]
    },
    victims: [{ key: "pace", name: "哈林顿·佩斯", role: "富商", causeOfDeath: "近距离枪击" }],
    acts: [
      {
        key: "act-1",
        sortOrder: 0,
        title: "第一幕",
        summary: "初查现场",
        availableAgentKeys: ["general", "mrs-middleton"],
        lockedFactKeys: [],
        entryBeats: []
      }
    ],
    chapters: [
      {
        key: "ch-1",
        sortOrder: 0,
        title: "第一章 荒原上的枪声",
        subtitle: "",
        bodyMarkdown: "枪房、窗户、锁住的门。",
        paragraphs: [{ index: 0, text: "枪房、窗户、锁住的门。", charCount: 11 }],
        availableFromStart: true,
        unlockActKey: null
      }
    ],
    agents: [
      {
        key: "general",
        type: "general",
        sortOrder: 0,
        name: "调查助手",
        publicRole: "助手",
        aliases: [],
        promptVersion: "agent-runtime/v3",
        lieStrategy: [],
        personality: {
          speechStyle: "简洁客观",
          emotionalBaseline: "冷静",
          stressResponse: "平稳",
          evasiveHabits: []
        },
        emotionalArc: { calm: "冷静", guarded: "谨慎", cornered: "提醒" },
        styleAnchors: ["客观"],
        publicBackground: [],
        coverStory: [],
        deflectionDirectives: [],
        guardrailSecrets: [],
        pressureProfile: { baseline: 0, thresholds: { guarded: 3, cornered: 6 }, increaseRules: [] },
        revealRules: []
      }
    ],
    facts: [
      {
        key: "f-window",
        text: "窗户是从内部打开的。",
        visibility: "public",
        actKey: "act-1",
        ownerAgentKeys: ["general"],
        relatedClueKeys: ["c-window"],
        keywords: ["窗户"]
      }
    ],
    clues: [
      {
        key: "c-window",
        sortOrder: 0,
        title: "无脚印的窗台",
        text: "窗外泥地毫无脚印。",
        tag: "clue",
        sourceLabel: "枪房现场",
        unlockHints: [],
        unlockRule: { trigger: "story", topics: [], requiresFactKeys: [], requiresClueKeys: [] }
      }
    ],
    contradictions: [],
    scenes: [],
    relationships: [],
    actGates: [],
    accusationQuestions: [
      {
        key: "q-1",
        sortOrder: 0,
        prompt: "谁是本案的真正凶手？",
        answerSpec: {
          acceptedAnswers: ["佐伊", "哈弗林太太"],
          requiredConcepts: [],
          rubric: "",
          supportingClueKeys: ["c-window"],
          supportingFactKeys: ["f-window"]
        },
        explanation: "女管家正是佐伊伪装而成。"
      }
    ],
    truth: {
      culpritKind: "npc",
      culpritAgentKey: "general",
      culpritEntityName: "佐伊·哈弗林",
      victimKey: "pace",
      motive: "谋夺遗产",
      method: "伪装成女管家并伪造现场",
      decisiveEvidenceKeys: ["c-window"]
    }
  };
}

function makeDraftDetail(publishable: boolean, revisionNo = 1): StudioDraftDetail {
  return {
    draftId: UUID_DRAFT,
    caseId: UUID_CASE,
    slug: "hunters-lodge",
    title: "猎人小屋疑案",
    origin: "forked_version",
    status: publishable ? "ready" : "draft",
    revisionNo,
    isPublishable: publishable,
    fatalCount: publishable ? 0 : 1,
    warningCount: 0,
    coverBlobId: null,
    publishedVersionId: null,
    updatedAt: "2026-12-16T08:00:00Z",
    casePackage: makeCasePackage(),
    validationReport: {
      ok: publishable,
      fatalCount: publishable ? 0 : 1,
      warningCount: 0,
      issues: publishable
        ? []
        : [
            {
              code: "UNREACHABLE_DECISIVE_EVIDENCE",
              severity: "fatal",
              path: "/clues/0",
              message: "决定性证据 c-window 尚未设置可达触发条件",
              suggestion: "为线索配置明确触发规则"
            }
          ]
    },
    adaptationNotes: ""
  };
}

function createMockClient(overrides: Partial<NewNovelsClient> = {}): NewNovelsClient {
  const base: NewNovelsClient = {
    resolveUrl: (p: string) => `/${p.replace(/^\/+/, "")}`,
    getHealthz: vi.fn().mockResolvedValue({
      data: { status: "ok", service: "api-core", apiVersion: "v1", checks: {} },
      etag: null,
      status: 200
    }),
    getSessionMe: vi.fn().mockImplementation(() => ok(makeSession())),
    listCases: vi.fn().mockImplementation(() => ok(makeCaseShelf())),
    getCaseBundle: vi.fn().mockImplementation(() => ok(makeBundle())),
    getChapter: vi.fn().mockImplementation(() =>
      ok({
        key: "ch-2",
        sortOrder: 1,
        title: "第二章 缺失的手枪",
        subtitle: "电报与时间差",
        paragraphs: [{ index: 0, text: "伦敦发来的电报暴露了时间漏洞。", charCount: 15 }],
        charCount: 15
      })
    ),
    listSaves: vi.fn().mockImplementation(() => ok([])),
    createOrResumeSave: vi.fn().mockImplementation(() => ok(makeSaveSnapshot())),
    getSave: vi.fn().mockImplementation(() => ok(makeSaveSnapshot())),
    patchSave: vi.fn().mockImplementation((_id, body) =>
      ok({ ...makeSaveSnapshot(), currentChapterKey: body.currentChapterKey ?? "ch-1", stateVersion: 2 })
    ),
    deleteSave: vi.fn().mockImplementation(() => ok(undefined)),
    getSaveHints: vi.fn().mockImplementation(() =>
      ok({
        hints: ["建议前往「枪房现场」仔细勘查「半开的木窗栓」。"],
        currentActKey: "act-1",
        currentActIndex: 0,
        totalActs: 2,
        readyForAccusation: false
      })
    ),
    listTurns: vi.fn().mockImplementation(() => ok([] as InvestigationTurnDto[])),
    streamTurn: vi.fn().mockImplementation(async function* () {
      // default empty stream
    }),
    submitTurnJson: vi.fn(),
    inspectScene: vi.fn().mockImplementation((): Promise<{ data: InspectSceneResponse; etag: null; status: number }> =>
      ok({
        sceneKey: "gun-room",
        objectId: "window-latch",
        objectName: "半开的木窗栓",
        description: "窗外泥地毫无鞋印，显然没人从这里逃离。",
        alreadyInspected: false,
        stateVersion: 2,
        addedClues: [
          {
            key: "c-window",
            title: "无脚印的窗台",
            text: "窗外泥地毫无脚印。",
            tag: "clue",
            sourceLabel: "枪房现场"
          }
        ],
        addedFacts: [],
        addedContradictions: [],
        actUnlocked: null
      })
    ),
    listNotes: vi.fn().mockImplementation(() => ok([] as PlayerNoteDto[])),
    createNote: vi.fn().mockImplementation((_saveId, body) =>
      ok({
        note: {
          noteId: UUID_NOTE,
          saveId: UUID_SAVE,
          tag: body.tag ?? "clue",
          body: body.body,
          sourceLabel: body.sourceLabel ?? "手动记录",
          version: 1,
          anchor: body.anchor ?? null,
          highlightId: body.anchor ? UUID_HL : null,
          createdAt: "2026-12-16T08:10:00Z",
          updatedAt: "2026-12-16T08:10:00Z",
          deletedAt: null
        },
        highlight: body.anchor
          ? {
              highlightId: UUID_HL,
              saveId: UUID_SAVE,
              noteId: UUID_NOTE,
              anchor: body.anchor,
              color: body.highlightColor ?? "amber",
              version: 1,
              createdAt: "2026-12-16T08:10:00Z",
              updatedAt: "2026-12-16T08:10:00Z",
              deletedAt: null
            }
          : null
      })
    ),
    patchNote: vi.fn().mockImplementation((_saveId, noteId, body, version) =>
      ok({
        noteId,
        saveId: UUID_SAVE,
        tag: body.tag ?? "clue",
        body: body.body ?? "",
        sourceLabel: "手动记录",
        version: version + 1,
        anchor: null,
        highlightId: null,
        createdAt: "2026-12-16T08:10:00Z",
        updatedAt: "2026-12-16T08:12:00Z",
        deletedAt: null
      })
    ),
    deleteNote: vi.fn().mockImplementation(() => ok(undefined)),
    listHighlights: vi.fn().mockImplementation(() => ok([] as TextHighlightDto[])),
    createHighlight: vi.fn().mockImplementation((_saveId, body) =>
      ok({
        highlightId: UUID_HL,
        saveId: UUID_SAVE,
        noteId: body.noteId ?? null,
        anchor: body.anchor,
        color: body.color ?? "amber",
        version: 1,
        createdAt: "2026-12-16T08:11:00Z",
        updatedAt: "2026-12-16T08:11:00Z",
        deletedAt: null
      })
    ),
    getAccusation: vi.fn().mockImplementation((): Promise<{ data: AccusationStateDto; etag: null; status: number }> =>
      ok({
        saveId: UUID_SAVE,
        caseTitle: "猎人小屋疑案",
        status: "ready",
        totalQuestions: 2,
        currentQuestionIndex: 0,
        currentQuestion: { key: "q-1", index: 0, prompt: "谁是本案的真正凶手？" },
        attemptsCount: 0,
        solvedAt: null
      })
    ),
    submitAccusation: vi.fn(),
    getRecap: vi.fn().mockImplementation((): Promise<{ data: CaseRecapDto; etag: null; status: number }> =>
      ok({
        saveId: UUID_SAVE,
        caseTitle: "猎人小屋疑案",
        solvedAt: "2026-12-16T09:00:00Z",
        stats: {
          totalTurns: 4,
          discoveredClues: 3,
          totalClues: 5,
          discoveredFacts: 4,
          discoveredContradictions: 1,
          accusationAttempts: 2
        },
        truth: {
          culpritKind: "npc",
          culpritAgentKey: "mrs-middleton",
          culpritName: "佐伊·哈弗林",
          motive: "谋夺叔父遗产",
          method: "伪装成女管家并制造不在场证明",
          decisiveEvidence: [
            {
              key: "c-window",
              title: "无脚印的窗台",
              text: "窗外泥地毫无脚印",
              discoveredByPlayer: true
            }
          ]
        },
        deductionChain: [
          {
            step: 1,
            entityType: "clue",
            key: "c-window",
            title: "无脚印的窗台",
            text: "窗户系内部伪造开启。",
            discoveredByPlayer: true
          },
          {
            step: 2,
            entityType: "contradiction",
            key: "con-telegram",
            title: "电报时间差",
            text: "罗杰在伦敦收到电报的时间与报案路线冲突。",
            discoveredByPlayer: false
          }
        ],
        missedClues: [
          {
            key: "c-pistol",
            title: "失踪的左轮手枪",
            text: "枪架少了一支口径吻合的左轮。",
            tag: "clue",
            sourceLabel: "枪房现场"
          }
        ],
        questionExplanations: [
          {
            questionKey: "q-1",
            prompt: "谁是本案的真正凶手？",
            explanation: "米德尔顿太太与佐伊从未同时出现。"
          }
        ]
      })
    ),
    listStudioDrafts: vi.fn().mockImplementation(() =>
      ok([
        {
          draftId: UUID_DRAFT,
          caseId: UUID_CASE,
          slug: "hunters-lodge",
          title: "猎人小屋疑案",
          origin: "forked_version",
          status: "draft",
          revisionNo: 1,
          isPublishable: false,
          fatalCount: 1,
          warningCount: 0,
          coverBlobId: null,
          publishedVersionId: null,
          updatedAt: "2026-12-16T08:00:00Z"
        } satisfies StudioDraftSummary
      ])
    ),
    getStudioDraft: vi.fn().mockImplementation(() => ok(makeDraftDetail(false, 1))),
    forkCaseToDraft: vi.fn().mockImplementation(() => ok(makeDraftDetail(true, 1))),
    validatePackageZip: vi.fn(),
    importPackageZip: vi.fn(),
    startSourceAdaptation: vi.fn().mockImplementation(() =>
      ok({
        jobId: UUID_JOB,
        status: "queued",
        eventsPath: `/api/v1/studio/jobs/${UUID_JOB}/events`,
        pollPath: `/api/v1/studio/jobs/${UUID_JOB}`
      })
    ),
    listStudioJobs: vi.fn().mockImplementation(() => ok([])),
    getStudioJob: vi.fn().mockImplementation((): Promise<{ data: StudioJobDetail; etag: null; status: number }> =>
      ok({
        jobId: UUID_JOB,
        jobType: "source_to_case",
        status: "failed",
        progressPct: 40,
        currentStep: "structure_facts",
        draftId: null,
        steps: [
          {
            stepKey: "ingest",
            stepOrder: 0,
            label: "原文解析",
            status: "succeeded",
            attempt: 1,
            latencyMs: 320,
            errorMessage: null,
            startedAt: "2026-12-16T08:00:00Z",
            finishedAt: "2026-12-16T08:00:01Z"
          },
          {
            stepKey: "structure_facts",
            stepOrder: 1,
            label: "事实抽取",
            status: "failed",
            attempt: 1,
            latencyMs: 900,
            errorMessage: "模型超时",
            startedAt: "2026-12-16T08:00:01Z",
            finishedAt: "2026-12-16T08:00:02Z"
          }
        ],
        errorCode: "AI_UPSTREAM_UNAVAILABLE",
        errorMessage: "模型超时",
        createdAt: "2026-12-16T08:00:00Z",
        startedAt: "2026-12-16T08:00:00Z",
        finishedAt: "2026-12-16T08:00:02Z"
      })
    ),
    retryStudioJob: vi.fn().mockImplementation(() => ok({ jobId: UUID_JOB, status: "running" })),
    cancelStudioJob: vi.fn().mockImplementation(() => ok({ jobId: UUID_JOB, status: "cancelled" })),
    subscribeStudioJob: vi.fn().mockImplementation(() => () => {}),
    patchStudioDraft: vi.fn().mockImplementation(() => ok(makeDraftDetail(false, 2))),
    listStudioRevisions: vi.fn().mockImplementation(() =>
      ok([
        {
          revisionId: UUID_REV,
          draftId: UUID_DRAFT,
          revisionNo: 1,
          source: "initial_import",
          targetNodeRef: "/manifest",
          comment: "初始导入",
          patchOps: [],
          diffSummary: {},
          createdAt: "2026-12-16T08:00:00Z"
        } satisfies StudioDraftRevisionDto
      ])
    ),
    restoreStudioRevision: vi.fn().mockImplementation(() => ok(makeDraftDetail(false, 3))),
    createCopilotProposal: vi.fn().mockImplementation((): Promise<{ data: CopilotProposalDto; etag: null; status: number }> =>
      ok({
        proposalId: UUID_PROP,
        draftId: UUID_DRAFT,
        baseRevisionNo: 1,
        targetNodePath: "/clues/0",
        rationale: "为决定性证据补充场景检查触发条件，解除可达性阻断。",
        operations: [
          { op: "replace", path: "/clues/0/text", value: "窗外泥地毫无脚印，证明门窗均为内部伪造。" }
        ],
        beforeSnippet: "窗外泥地毫无脚印。",
        afterSnippet: "窗外泥地毫无脚印，证明门窗均为内部伪造。",
        predictedValidation: { ok: true, fatalCount: 0, warningCount: 0, issues: [] },
        resolvedIssueCodes: ["UNREACHABLE_DECISIVE_EVIDENCE"],
        introducedIssueCodes: [],
        createdAt: "2026-12-16T08:20:00Z"
      })
    ),
    applyCopilotProposal: vi.fn().mockImplementation(() => ok(makeDraftDetail(true, 2))),
    generateDraftCover: vi.fn(),
    publishStudioDraft: vi.fn().mockImplementation(() =>
      ok({
        caseId: UUID_CASE,
        slug: "hunters-lodge",
        versionId: UUID_VER,
        versionNo: 2,
        publishedAt: "2026-12-16T09:00:00Z",
        visibility: "private"
      })
    ),
    ...overrides
  };
  return base;
}

function renderAt(path: string, client: NewNovelsClient) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App client={client} />
    </MemoryRouter>
  );
}

describe("Core utilities (SHA-256 & Declarative Highlight Segmentation)", () => {
  it("computes FIPS 180-4 SHA-256 hex digest", async () => {
    const hash = await sha256Hex("abc");
    expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("segments overlapping highlights declaratively without DOM mutation", () => {
    const text = "枪房、窗户、锁住的门";
    const h1: TextHighlightDto = {
      highlightId: "h1",
      saveId: UUID_SAVE,
      noteId: UUID_NOTE,
      color: "amber",
      version: 1,
      createdAt: "",
      updatedAt: "",
      deletedAt: null,
      anchor: {
        targetType: "chapter",
        targetId: "ch-1",
        paragraphIndex: 0,
        charStart: 0,
        charEnd: 5,
        quoteText: "枪房、窗户",
        quoteSha256: "a".repeat(64),
        prefixContext: "",
        suffixContext: ""
      }
    };
    const h2: TextHighlightDto = {
      ...h1,
      highlightId: "h2",
      color: "crimson",
      anchor: { ...h1.anchor, charStart: 3, charEnd: 10, quoteText: "窗户、锁住的门" }
    };
    const segs = segmentTextWithHighlights(text, [h1, h2]);
    expect(segs.map((s) => s.text)).toEqual(["枪房、", "窗户", "、锁住的门"]);
    expect(segs[0]?.primaryColor).toBe("amber");
    expect(segs[1]?.highlights).toHaveLength(2);
    expect(segs[2]?.primaryColor).toBe("crimson");
  });
});

describe("Surface 1: Case Library & SSO Identity", () => {
  it("renders real SSO user identity and case shelf with active save progress", async () => {
    const client = createMockClient();
    renderAt("/", client);

    expect(await screen.findByText("林思语")).toBeInTheDocument();
    expect((await screen.findAllByText("猎人小屋疑案")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/阿加莎·克里斯蒂/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("继续调查")).toBeInTheDocument();
    expect(screen.getByText(/已发现 1 \/ 5 条线索/)).toBeInTheDocument();
    expect(screen.getByText("创作者 Studio")).toBeInTheDocument();
  });

  it("shows session expired notice on 401 without mock fallback", async () => {
    const client = createMockClient({
      getSessionMe: vi.fn().mockRejectedValue(
        new ApiClientError(401, {
          code: "UNAUTHENTICATED",
          message: "Unauthorized",
          retryable: false,
          requestId: "req-1"
        })
      )
    });
    renderAt("/", client);

    expect(await screen.findByText("会话已过期，请刷新页面重新登录")).toBeInTheDocument();
  });
});

describe("Surface 2: 3-Pane Workspace, SSE Streaming, @ Mention, Scene Inspect & Notes CRUD", () => {
  it("streams SSE turn with guard repair, mood patch, act unlock banner, scene inspect & note CRUD", async () => {
    const sseEvents: TurnSseEvent[] = [
      {
        event: "turn.started",
        data: {
          turnId: UUID_TURN,
          agentKey: "mrs-middleton",
          requestId: "req-turn",
          createdAt: "2026-12-16T08:15:00Z"
        }
      },
      {
        event: "message.delta",
        data: { turnId: UUID_TURN, chunkIndex: 0, text: "未修正的草稿回复" }
      },
      {
        event: "guard.repaired",
        data: {
          turnId: UUID_TURN,
          reasonCode: "PERSONA_REPAIRED",
          replacementText: "先生，我只是按吩咐带那位绅士进枪房，实在不敢多问。",
          guardStatus: "repaired"
        }
      },
      {
        event: "state.patched",
        data: {
          turnId: UUID_TURN,
          seqNo: 1,
          stateVersion: 2,
          agentSession: { agentKey: "mrs-middleton", mood: "guarded" },
          addedClues: [
            {
              key: "c-alibi",
              title: "过于流畅的证词",
              text: "女管家复述细节毫无迟疑。",
              tag: "testimony",
              sourceLabel: "米德尔顿太太"
            }
          ],
          addedFacts: [],
          addedContradictions: [],
          addedSceneInteractionKeys: []
        }
      },
      {
        event: "act.unlocked",
        data: {
          turnId: UUID_TURN,
          seqNo: 1,
          gateKey: "gate-1-2",
          fromActKey: "act-1",
          toActKey: "act-2",
          unlockNarrative: "随着破绽浮现，来自伦敦的电报开启了第二幕调查。",
          unlockedChapterKeys: ["ch-2"],
          newlyAvailableAgents: [],
          newlyAvailableScenes: []
        }
      },
      {
        event: "turn.completed",
        data: {
          turnId: UUID_TURN,
          seqNo: 1,
          stateVersion: 2,
          guardStatus: "repaired",
          finalText: "先生，我只是按吩咐带那位绅士进枪房，实在不敢多问。",
          latencyMs: 420
        }
      }
    ];

    const existingHighlight: TextHighlightDto = {
      highlightId: UUID_HL,
      saveId: UUID_SAVE,
      noteId: UUID_NOTE,
      color: "amber",
      version: 1,
      createdAt: "2026-12-16T08:05:00Z",
      updatedAt: "2026-12-16T08:05:00Z",
      deletedAt: null,
      anchor: {
        targetType: "chapter",
        targetId: "ch-1",
        paragraphIndex: 0,
        charStart: 0,
        charEnd: 5,
        quoteText: "枪房、窗户",
        quoteSha256: "b".repeat(64),
        prefixContext: "",
        suffixContext: ""
      }
    };

    const client = createMockClient({
      listHighlights: vi.fn().mockImplementation(() => ok([existingHighlight])),
      streamTurn: vi.fn().mockImplementation(async function* () {
        for (const ev of sseEvents) {
          yield ev;
        }
      })
    });

    renderAt(`/cases/${UUID_CASE}`, client);

    // Wait for 3-pane workspace, spatial topbar mapping & existing highlight mark
    expect(
      await screen.findByRole("heading", { name: "第一章 荒原上的枪声" })
    ).toBeInTheDocument();
    expect(document.querySelector("mark.nn-mark.c-amber, mark.nn-mark.hl-amber")?.textContent).toBe("枪房、窗户");
    const leftZone = document.querySelector(".topbar-zone-left") as HTMLElement;
    const rightZone = document.querySelector(".topbar-zone-right") as HTMLElement;
    expect(within(leftZone).getByLabelText("收起左侧调查台")).toBeInTheDocument();
    expect(within(rightZone).getByLabelText("收起右侧笔记与卷宗")).toBeInTheDocument();

    // @ Mention autocomplete -> select 米德尔顿太太 -> submit via Cmd+Enter
    const composer = screen.getByLabelText("提问输入框");
    fireEvent.change(composer, { target: { value: "@米", selectionStart: 2 } });
    const option = await screen.findByRole("option", { name: /米德尔顿太太/ });
    fireEvent.mouseDown(option);
    expect(composer).toHaveValue("@米德尔顿太太 ");

    fireEvent.change(composer, {
      target: { value: "@米德尔顿太太 你为什么没看清他的脸？", selectionStart: 20 }
    });
    fireEvent.keyDown(composer, { key: "Enter", metaKey: true });

    // Guard-repaired final reply, mood update (警惕), and calm Act Unlock banner appear
    expect(
      await screen.findByText("先生，我只是按吩咐带那位绅士进枪房，实在不敢多问。")
    ).toBeInTheDocument();
    expect(screen.getByText("警惕")).toBeInTheDocument();
    expect(
      screen.getByText("随着破绽浮现，来自伦敦的电报开启了第二幕调查。")
    ).toBeInTheDocument();

    // Switch Left Pane to integrated Scene Inspection tab and inspect an object
    fireEvent.click(screen.getByRole("tab", { name: /现场勘查/ }));
    const inspectBtn = await screen.findByRole("button", { name: /半开的木窗栓/ });
    fireEvent.click(inspectBtn);
    expect(await screen.findByText("窗外泥地毫无鞋印，显然没人从这里逃离。")).toBeInTheDocument();

    // Verify discovered clue appears inside Right Pane `卷宗` tab
    fireEvent.click(screen.getByRole("tab", { name: /卷宗/ }));
    expect(await screen.findByText("无脚印的窗台")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /笔记/ }));

    // Note CRUD: Create -> Edit (If-Match) -> Delete (ConfirmDialog)
    fireEvent.click(screen.getByLabelText("新建笔记"));
    fireEvent.change(screen.getByLabelText("新笔记正文"), {
      target: { value: "窗户可能是从里面打开的" }
    });
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    expect(
      await screen.findByText("窗户可能是从里面打开的", { selector: "p" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("编辑笔记"));
    fireEvent.change(screen.getByLabelText("编辑笔记正文"), {
      target: { value: "窗户必是从内部伪造开启" }
    });
    fireEvent.click(screen.getByLabelText("保存修改"));
    expect(
      await screen.findByText("窗户必是从内部伪造开启", { selector: "p" })
    ).toBeInTheDocument();
    expect(client.patchNote).toHaveBeenCalledWith(
      UUID_SAVE,
      UUID_NOTE,
      { tag: "clue", body: "窗户必是从内部伪造开启" },
      1
    );

    fireEvent.click(screen.getByLabelText("删除笔记"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(screen.queryByText("窗户必是从内部伪造开启")).not.toBeInTheDocument();
    });
  });

  it("handles SSE turn.error with toast without polluting turn history", async () => {
    const client = createMockClient({
      streamTurn: vi.fn().mockImplementation(async function* () {
        yield {
          event: "turn.error" as const,
          data: {
            code: "AI_UPSTREAM_UNAVAILABLE",
            message: "模型暂时繁忙，请重试",
            retryable: true,
            requestId: "req-err"
          }
        };
      })
    });

    renderAt(`/cases/${UUID_CASE}`, client);
    const composer = await screen.findByLabelText("提问输入框");
    fireEvent.change(composer, { target: { value: "窗外有脚印吗？", selectionStart: 7 } });
    fireEvent.keyDown(composer, { key: "Enter", ctrlKey: true });

    expect(await screen.findByText("模型暂时繁忙，请重试")).toBeInTheDocument();
    // Draft input is restored and no bogus bubble was left in message list
    expect(composer).toHaveValue("窗外有脚印吗？");
    expect(document.querySelectorAll(".bubble-user")).toHaveLength(0);
  });

  it("uses distinct chapter subtitles on chapter switcher pills when chapters repeat the case title", async () => {
    const repeatedBundle = makeBundle();
    repeatedBundle.chapterOutline = [
      {
        key: "ch-1",
        sortOrder: 0,
        title: "猎人小屋疑案",
        subtitle: "第一章 病榻上的委托",
        availableFromStart: true,
        unlockActKey: null,
        charCount: 60
      },
      {
        key: "ch-2",
        sortOrder: 1,
        title: "猎人小屋疑案",
        subtitle: "第二章 荒原上的枪声",
        availableFromStart: true,
        unlockActKey: null,
        charCount: 50
      }
    ];
    const client = createMockClient({
      getCaseBundle: vi.fn().mockResolvedValue({ data: repeatedBundle, etag: null, status: 200 })
    });

    renderAt(`/cases/${UUID_CASE}`, client);
    const chapterTrigger = await screen.findByLabelText("切换章节目录");
    fireEvent.click(chapterTrigger);
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /第一章 病榻上的委托/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /第二章 荒原上的枪声/ })).toBeInTheDocument();
  });
});

describe("Surface 3: Accusation Flow & Post-Case Deduction Graph Recap", () => {
  it("progresses through wrong -> next -> solved and renders Deduction Chain Recap", async () => {
    const submitMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          verdict: "wrong",
          attemptId: UUID_ATTEMPT,
          feedback: "该结论与窗外无脚印的证据相矛盾。",
          resetToQuestionIndex: 0,
          attemptsCount: 1
        },
        etag: null,
        status: 200
      })
      .mockResolvedValueOnce({
        data: {
          verdict: "next",
          attemptId: UUID_ATTEMPT,
          feedback: "判断准确，请继续说明作案手法。",
          nextQuestionIndex: 1,
          nextQuestion: { key: "q-2", index: 1, prompt: "凶手是如何制造不在场证明的？" },
          totalQuestions: 2
        },
        etag: null,
        status: 200
      })
      .mockResolvedValueOnce({
        data: {
          verdict: "solved",
          attemptId: UUID_ATTEMPT,
          feedback: "推理严密，真相大白！",
          solvedAt: "2026-12-16T09:00:00Z",
          stateVersion: 5,
          truth: {
            culpritKind: "npc",
            culpritAgentKey: "mrs-middleton",
            culpritName: "佐伊·哈弗林",
            motive: "谋夺叔父遗产",
            method: "伪装成女管家并制造不在场证明",
            decisiveEvidence: []
          },
          recapAvailable: true
        },
        etag: null,
        status: 200
      });

    const client = createMockClient({ submitAccusation: submitMock });
    renderAt(`/cases/${UUID_CASE}/accuse?saveId=${UUID_SAVE}`, client);

    expect(await screen.findByText("第 1 / 2 题")).toBeInTheDocument();
    expect(screen.getByText("谁是本案的真正凶手？")).toBeInTheDocument();

    // Wrong answer
    fireEvent.change(screen.getByLabelText("你的推理回答"), { target: { value: "黑胡子陌生人" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(await screen.findByText("该结论与窗外无脚印的证据相矛盾。")).toBeInTheDocument();
    expect(screen.getByText("返回调查台补充线索")).toBeInTheDocument();

    // Retry and pass Q1 -> Q2
    fireEvent.click(screen.getByRole("button", { name: "重新作答" }));
    fireEvent.change(screen.getByLabelText("你的推理回答"), { target: { value: "佐伊·哈弗林" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(await screen.findByText("第 2 / 2 题")).toBeInTheDocument();
    expect(screen.getByText("凶手是如何制造不在场证明的？")).toBeInTheDocument();

    // Solve Q2 -> Recap
    fireEvent.change(screen.getByLabelText("你的推理回答"), { target: { value: "伪装成女管家" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));

    expect(await screen.findByText("猎人小屋疑案 · 结案复盘")).toBeInTheDocument();
    expect(screen.getByText("佐伊·哈弗林")).toBeInTheDocument();
    expect(screen.getByText("推理证据链")).toBeInTheDocument();
    expect(screen.getByText("你已查明")).toBeInTheDocument();
    expect(screen.getByText("本次遗漏")).toBeInTheDocument();
    expect(screen.getByText("电报时间差")).toBeInTheDocument();
  });
});

describe("Surface 4 & 5: Studio Home & Studio v2 Workbench (Copilot Diff Apply & Guarded Publish)", () => {
  it("lists drafts on Studio Home and allows opening Workbench", async () => {
    const client = createMockClient();
    renderAt("/studio", client);

    expect(await screen.findByText("我的案件草稿")).toBeInTheDocument();
    expect(screen.getByText("1 致命")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "打开审阅工作台" })).toHaveAttribute(
      "href",
      `/studio/cases/${UUID_DRAFT}`
    );
  });

  it("runs 5-stage adaptation job monitor with retry on failed step", async () => {
    const client = createMockClient();
    renderAt("/studio", client);

    const fileInput = await screen.findByLabelText("选择小说原文文件");
    const file = new File(["荒原上的枪声..."], "hunters.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: /启动 5 阶段改编/ }));

    expect(await screen.findByText("5 阶段原著改编流水线")).toBeInTheDocument();
    expect(await screen.findByText(/执行中断/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /重试失败步骤/ }));
    await waitFor(() => {
      expect(client.retryStudioJob).toHaveBeenCalledWith(UUID_JOB);
    });
  });

  it("blocks publish when fatal issues exist, applies Copilot Diff to resolve, then publishes", async () => {
    const client = createMockClient();
    renderAt(`/studio/cases/${UUID_DRAFT}`, client);

    // Wait for workbench to load (imageAiEnabled is false -> gracefully explained)
    expect(await screen.findByText("概览与清单 (Manifest)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /生成 AI 封面/ })).toBeDisabled();
    expect(screen.getByText(/imageAiEnabled = false/)).toBeInTheDocument();

    // Guarded Publish modal shows fatal issue & disables confirm publish button
    fireEvent.click(screen.getByRole("button", { name: "发布案件" }));
    expect(
      await screen.findByText(/决定性证据 c-window 尚未设置可达触发条件/)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认发布" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("关闭发布弹窗"));

    // Request Copilot proposal -> inspect Before/After diff + validation delta -> Apply
    fireEvent.change(screen.getByLabelText("修改建议"), {
      target: { value: "修复决定性证据的可达性问题" }
    });
    fireEvent.click(screen.getByRole("button", { name: /生成修改提案/ }));

    expect(
      await screen.findByText("为决定性证据补充场景检查触发条件，解除可达性阻断。")
    ).toBeInTheDocument();
    expect(screen.getByText(/将修复：UNREACHABLE_DECISIVE_EVIDENCE/)).toBeInTheDocument();
    expect(screen.getByText(/窗外泥地毫无脚印，证明门窗均为内部伪造/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /采纳应用/ }));
    expect(await screen.findByText("Rev #2")).toBeInTheDocument();

    // Now publish succeeds with rights confirmation
    fireEvent.click(screen.getByRole("button", { name: "发布案件" }));
    const checkbox = await screen.findByRole("checkbox");
    fireEvent.click(checkbox);
    const confirmPublishBtn = screen.getByRole("button", { name: "确认发布" });
    expect(confirmPublishBtn).not.toBeDisabled();
    fireEvent.click(confirmPublishBtn);

    expect(await screen.findByText("发布成功（v2）")).toBeInTheDocument();
    expect(client.publishStudioDraft).toHaveBeenCalledWith(
      UUID_DRAFT,
      { visibility: "private", releaseNotes: "", confirmRightsCleared: true },
      2
    );
  });

  it("supports inline RFC 6902 manual edit and revision history restore in Studio Workbench", async () => {
    const client = createMockClient();
    renderAt(`/studio/cases/${UUID_DRAFT}`, client);

    expect(await screen.findByText("概览与清单 (Manifest)")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("编辑案件标题"));
    fireEvent.change(screen.getByLabelText("案件标题"), {
      target: { value: "猎人小屋疑案（修订版）" }
    });
    fireEvent.click(screen.getByLabelText("保存案件标题"));

    expect(await screen.findByText("Rev #2")).toBeInTheDocument();
    expect(client.patchStudioDraft).toHaveBeenCalledWith(
      UUID_DRAFT,
      {
        operations: [{ op: "replace", path: "/manifest/title", value: "猎人小屋疑案（修订版）" }],
        comment: "手动编辑：案件标题",
        targetNodeRef: "/manifest/title",
        source: "manual_edit"
      },
      1
    );

    // Open Revision History & restore Rev #1
    fireEvent.click(screen.getByRole("button", { name: /修订历史/ }));
    const restoreBtn = await screen.findByRole("button", { name: "一键恢复此版本" });
    fireEvent.click(restoreBtn);
    const confirmBtn = await screen.findByRole("button", { name: "确认恢复" });
    fireEvent.click(confirmBtn);

    expect(await screen.findByText("Rev #3")).toBeInTheDocument();
    expect(client.restoreStudioRevision).toHaveBeenCalledWith(UUID_DRAFT, UUID_REV, 2);
  });
});
