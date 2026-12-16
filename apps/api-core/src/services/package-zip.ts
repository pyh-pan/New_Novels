import JSZip from "jszip";
import {
  casePackageV2Schema,
  type CaseAccusationQuestionV2,
  type CaseActGateV2,
  type CaseActV2,
  type CaseAgentV2,
  type CaseChapterV2,
  type CaseClueV2,
  type CaseContradictionV2,
  type CaseFactV2,
  type CasePackageV2,
  type CaseRelationshipV2,
  type CaseSceneV2,
  type CaseVictimV2,
  type ClueTag,
  type FactVisibility,
  type RevealMode,
  type ValidationReport
} from "@new-novels/contracts";
import { lintCasePackageV2, splitIntoNormalizedParagraphs } from "@new-novels/domain";
import { AppError } from "@new-novels/ports";

export const MAX_ZIP_BYTES = 20 * 1024 * 1024;
export const MAX_ZIP_FILES = 200;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

export interface ParsedZipPackageResult {
  casePackage: CasePackageV2;
  report: ValidationReport;
  valid: boolean;
  publishable: boolean;
  format: "v2" | "v1_normalized";
}

function isUnsafeZipPath(entryPath: string): boolean {
  if (!entryPath || entryPath.includes("\0")) return true;
  if (entryPath.startsWith("/") || entryPath.startsWith("\\")) return true;
  if (entryPath.includes("\\")) return true;
  const parts = entryPath.split("/");
  return parts.some((p) => p === "..");
}

function stripOptionalTopFolder(paths: string[]): Map<string, string> {
  const realFiles = paths.filter(
    (p) => !p.endsWith("/") && !p.startsWith("__MACOSX/") && !p.endsWith("/.DS_Store") && p !== ".DS_Store"
  );
  const firstSegments = new Set(realFiles.map((p) => (p.includes("/") ? p.split("/")[0] : "")));
  const shouldStrip =
    realFiles.length > 0 &&
    firstSegments.size === 1 &&
    !firstSegments.has("");

  const prefix = shouldStrip ? `${Array.from(firstSegments)[0]}/` : "";
  const map = new Map<string, string>();
  for (const original of realFiles) {
    const normalized = prefix && original.startsWith(prefix) ? original.slice(prefix.length) : original;
    map.set(normalized, original);
  }
  return map;
}

function slugifyKey(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 72);
  return cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : fallback;
}

function safeParseJson<T>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AppError("INVALID_ARCHIVE", 422, `Malformed JSON in archive entry: ${label}`);
  }
}

function normalizeClueTag(raw?: string): ClueTag {
  if (raw === "clue" || raw === "testimony" || raw === "doubt" || raw === "contradiction") {
    return raw;
  }
  return "clue";
}

function normalizeRevealMode(raw?: string): RevealMode {
  if (raw === "direct" || raw === "reluctant" || raw === "evasive" || raw === "partial") {
    return raw;
  }
  return "direct";
}

function normalizeFactVisibility(raw?: string): FactVisibility {
  if (raw === "public" || raw === "unlocked" || raw === "private" || raw === "truth") {
    return raw;
  }
  return "unlocked";
}

interface RawV1ArchiveFiles {
  manifest?: Record<string, unknown>;
  caseJson?: Record<string, unknown>;
  acts?: Array<Record<string, unknown>>;
  gates?: Array<Record<string, unknown>>;
  chaptersMeta?: Array<Record<string, unknown>>;
  chapterBodies: Map<string, string>;
  agents: Array<Record<string, unknown>>;
  facts?: Array<Record<string, unknown>>;
  clues?: Array<Record<string, unknown>>;
  contradictions?: Array<Record<string, unknown>>;
  scenes?: Array<Record<string, unknown>>;
  relationships?: Array<Record<string, unknown>>;
  victims?: Array<Record<string, unknown>>;
  accusationQuestions?: Array<Record<string, unknown>>;
  truth?: Record<string, unknown>;
  globalContext?: Record<string, unknown>;
}

function normalizeV1ArchiveToV2(raw: RawV1ArchiveFiles): CasePackageV2 {
  const manifest = raw.manifest ?? {};
  const caseJson = raw.caseJson ?? {};
  const slug = slugifyKey(
    String(manifest.caseId ?? manifest.slug ?? caseJson.id ?? "imported-case"),
    "imported-case"
  );
  const title = String(manifest.title ?? caseJson.title ?? slug).normalize("NFC");
  const sourceObj = (manifest.source ?? caseJson.source ?? {}) as Record<string, unknown>;

  const rawFacts = raw.facts ?? [];
  const facts: CaseFactV2[] = rawFacts.map((f, idx) => ({
    key: slugifyKey(String(f.id ?? f.key ?? `fact-${idx + 1}`), `fact-${idx + 1}`),
    text: String(f.text ?? "").normalize("NFC") || `事实 ${idx + 1}`,
    visibility: normalizeFactVisibility(typeof f.visibility === "string" ? f.visibility : undefined),
    actKey: typeof f.actId === "string" ? slugifyKey(f.actId, "act-1") : null,
    ownerAgentKeys: Array.isArray(f.ownerAgentIds) ? f.ownerAgentIds.map(String) : [],
    relatedClueKeys: Array.isArray(f.relatedClueIds) ? f.relatedClueIds.map(String) : [],
    keywords: Array.isArray(f.keywords) ? f.keywords.map(String) : []
  }));

  const rawActs = raw.acts ?? [];
  const acts: CaseActV2[] =
    rawActs.length > 0
      ? rawActs.map((a, idx) => ({
          key: slugifyKey(String(a.id ?? a.key ?? `act-${idx + 1}`), `act-${idx + 1}`),
          sortOrder: idx,
          title: String(a.title ?? `第 ${idx + 1} 幕`).normalize("NFC"),
          summary: String(a.summary ?? "").normalize("NFC"),
          availableAgentKeys:
            Array.isArray(a.availableAgentIds) && a.availableAgentIds.length > 0
              ? a.availableAgentIds.map(String)
              : ["general"],
          lockedFactKeys: Array.isArray(a.lockedFactIds) ? a.lockedFactIds.map(String) : [],
          entryBeats: Array.isArray(a.entryBeats) ? a.entryBeats.map(String) : []
        }))
      : [
          {
            key: "act-1",
            sortOrder: 0,
            title: "第一幕",
            summary: "初步调查",
            availableAgentKeys: ["general"],
            lockedFactKeys: [],
            entryBeats: []
          }
        ];

  const rawChapters = raw.chaptersMeta ?? [];
  const chapters: CaseChapterV2[] = [];
  if (rawChapters.length > 0) {
    rawChapters.forEach((ch, idx) => {
      const key = slugifyKey(String(ch.id ?? ch.key ?? `chapter-${idx + 1}`), `chapter-${idx + 1}`);
      const bodyRaw =
        raw.chapterBodies.get(key) ??
        raw.chapterBodies.get(String(ch.id ?? "")) ??
        String(ch.bodyMarkdown ?? ch.content ?? caseJson.storyText ?? `${title} 章节正文`);
      const paragraphs = splitIntoNormalizedParagraphs(bodyRaw);
      const safeParagraphs =
        paragraphs.length > 0
          ? paragraphs
          : [{ index: 0, text: `${title} 章节正文`, charCount: `${title} 章节正文`.length }];
      const availableFromStart = ch.availableFromStart !== false;
      chapters.push({
        key,
        sortOrder: idx,
        title: String(ch.title ?? `第 ${idx + 1} 章`).normalize("NFC"),
        subtitle: String(ch.subtitle ?? "").normalize("NFC"),
        bodyMarkdown: safeParagraphs.map((p) => p.text).join("\n\n"),
        paragraphs: safeParagraphs,
        availableFromStart,
        unlockActKey: availableFromStart
          ? null
          : typeof ch.unlockActKey === "string"
            ? ch.unlockActKey
            : acts[Math.min(idx, acts.length - 1)]?.key ?? null
      });
    });
  } else {
    const storyText = String(caseJson.storyText ?? `${title} 案情正文`);
    const paragraphs = splitIntoNormalizedParagraphs(storyText);
    const safeParagraphs =
      paragraphs.length > 0
        ? paragraphs
        : [{ index: 0, text: storyText, charCount: storyText.length }];
    chapters.push({
      key: "chapter-1",
      sortOrder: 0,
      title: "第一章",
      subtitle: "",
      bodyMarkdown: safeParagraphs.map((p) => p.text).join("\n\n"),
      paragraphs: safeParagraphs,
      availableFromStart: true,
      unlockActKey: null
    });
  }

  const agents: CaseAgentV2[] = raw.agents.map((ag, idx) => {
    const key = slugifyKey(String(ag.id ?? ag.key ?? `agent-${idx + 1}`), `agent-${idx + 1}`);
    const type: "general" | "npc" = key === "general" || ag.type === "general" ? "general" : "npc";
    const personality = (ag.personality ?? {}) as Record<string, unknown>;
    const emotionalArc = (ag.emotionalArc ?? {}) as Record<string, unknown>;
    const knowledge = (ag.knowledge ?? {}) as Record<string, unknown>;
    const boundaries = (ag.boundaries ?? {}) as Record<string, unknown>;
    const pressure = (ag.pressureProfile ?? {}) as Record<string, unknown>;
    const thresholds = (pressure.thresholds ?? {}) as Record<string, unknown>;

    const styleAnchors =
      Array.isArray(ag.styleAnchors) && ag.styleAnchors.length > 0
        ? ag.styleAnchors.map(String)
        : [`请先核对已有的案卷与证词。`];

    const guardrailSecrets = [
      ...(Array.isArray(knowledge.privateFacts) ? knowledge.privateFacts.map(String) : []),
      ...(Array.isArray(boundaries.hides) ? boundaries.hides.map(String) : []),
      ...(Array.isArray(boundaries.forbiddenClaims) ? boundaries.forbiddenClaims.map(String) : []),
      ...(Array.isArray(ag.confessionBoundary) ? ag.confessionBoundary.map(String) : [])
    ];

    const revealRules = (Array.isArray(ag.revealRules) ? ag.revealRules : []).map(
      (r: Record<string, unknown>, rIdx: number) => ({
        id: String(r.id ?? `reveal-${key}-${rIdx + 1}`),
        factKey: String(r.factKey ?? r.factId ?? ""),
        requiresTopics: Array.isArray(r.requiresTopics) ? r.requiresTopics.map(String) : [],
        requiresClueKeys: Array.isArray(r.requiresClueKeys)
          ? r.requiresClueKeys.map(String)
          : Array.isArray(r.requiresClues)
            ? r.requiresClues.map(String)
            : [],
        requiresFactKeys: Array.isArray(r.requiresFactKeys)
          ? r.requiresFactKeys.map(String)
          : Array.isArray(r.requiresFacts)
            ? r.requiresFacts.map(String)
            : [],
        requiresContradictionKeys: Array.isArray(r.requiresContradictionKeys)
          ? r.requiresContradictionKeys.map(String)
          : Array.isArray(r.requiresContradictions)
            ? r.requiresContradictions.map(String)
            : [],
        requiresPressureAtLeast:
          typeof r.requiresPressureAtLeast === "number" ? r.requiresPressureAtLeast : undefined,
        requiresActKey: typeof r.requiresAct === "string" ? r.requiresAct : undefined,
        revealMode: normalizeRevealMode(typeof r.revealMode === "string" ? r.revealMode : undefined)
      })
    );

    const increaseRules = (Array.isArray(pressure.increaseRules) ? pressure.increaseRules : []).map(
      (pr: Record<string, unknown>, pIdx: number) => ({
        id: String(pr.id ?? `pressure-${key}-${pIdx + 1}`),
        topics: Array.isArray(pr.topics) ? pr.topics.map(String) : [],
        clueKeys: Array.isArray(pr.clueIds) ? pr.clueIds.map(String) : [],
        factKeys: Array.isArray(pr.factIds) ? pr.factIds.map(String) : [],
        contradictionKeys: Array.isArray(pr.contradictionIds) ? pr.contradictionIds.map(String) : [],
        delta: Math.min(10, Math.max(1, Number(pr.delta ?? 2))),
        reason: String(pr.reason ?? "触及敏感疑点")
      })
    );

    return {
      key,
      type,
      sortOrder: idx,
      name: String(ag.name ?? key).normalize("NFC"),
      publicRole: String(ag.role ?? ag.publicRole ?? "证人").normalize("NFC"),
      aliases: Array.isArray(ag.aliases) ? ag.aliases.map(String) : [],
      promptVersion: "agent-runtime/v3",
      lieStrategy: Array.isArray(ag.lieStrategy) ? ag.lieStrategy.map(String) : [],
      personality: {
        speechStyle: String(personality.speechStyle ?? "冷静克制"),
        emotionalBaseline: String(personality.emotionalBaseline ?? "平稳"),
        stressResponse: String(personality.stressResponse ?? "回避细节"),
        evasiveHabits: Array.isArray(personality.evasiveHabits)
          ? personality.evasiveHabits.map(String)
          : []
      },
      emotionalArc: {
        calm: String(emotionalArc.calm ?? "语气平稳，按常规作答"),
        guarded: String(emotionalArc.guarded ?? "语带戒备，强调自身无辜"),
        cornered: String(emotionalArc.cornered ?? "情绪动摇，不得不松口承认部分细节")
      },
      styleAnchors,
      publicBackground: Array.isArray(knowledge.publicFacts) ? knowledge.publicFacts.map(String) : [],
      coverStory: Array.isArray(knowledge.beliefs) ? knowledge.beliefs.map(String) : [],
      deflectionDirectives: Array.isArray(personality.evasiveHabits)
        ? personality.evasiveHabits.map(String)
        : [],
      guardrailSecrets,
      pressureProfile: {
        baseline: Math.min(10, Math.max(0, Number(pressure.baseline ?? 0))),
        thresholds: {
          guarded: Math.max(1, Number(thresholds.guarded ?? 3)),
          cornered: Math.max(2, Number(thresholds.cornered ?? 6))
        },
        increaseRules
      },
      revealRules
    };
  });

  if (!agents.some((a) => a.key === "general")) {
    agents.unshift({
      key: "general",
      type: "general",
      sortOrder: 0,
      name: "调查助理",
      publicRole: "案卷整理与方向提示",
      aliases: ["助理", "总览"],
      promptVersion: "agent-runtime/v3",
      lieStrategy: [],
      personality: {
        speechStyle: "严谨客观",
        emotionalBaseline: "冷静",
        stressResponse: "回归证据本身",
        evasiveHabits: []
      },
      emotionalArc: {
        calm: "条理清晰地整理已发现的线索",
        guarded: "提醒侦探关注尚未核实的细节",
        cornered: "强调需以确凿证据定论"
      },
      styleAnchors: ["请先核对已掌握的案卷记录与现场物证。"],
      publicBackground: [],
      coverStory: [],
      deflectionDirectives: [],
      guardrailSecrets: [],
      pressureProfile: { baseline: 0, thresholds: { guarded: 3, cornered: 6 }, increaseRules: [] },
      revealRules: []
    });
  }

  const clues: CaseClueV2[] = (raw.clues ?? []).map((c, idx) => {
    const unlock = (c.unlock ?? c.unlockRule ?? {}) as Record<string, unknown>;
    const rawTrigger = String(unlock.trigger ?? unlock.type ?? "story");
    const trigger: CaseClueV2["unlockRule"]["trigger"] =
      rawTrigger === "agent-response" || rawTrigger === "scene-inspect" || rawTrigger === "system"
        ? rawTrigger
        : "story";
    return {
      key: slugifyKey(String(c.id ?? c.key ?? `clue-${idx + 1}`), `clue-${idx + 1}`),
      sortOrder: idx,
      title: String(c.title ?? `线索 ${idx + 1}`).normalize("NFC"),
      text: String(c.text ?? "").normalize("NFC") || `线索 ${idx + 1}`,
      tag: normalizeClueTag(typeof c.tag === "string" ? c.tag : undefined),
      sourceLabel: String(c.sourceLabel ?? c.source ?? "案卷记录").normalize("NFC"),
      unlockHints: Array.isArray(c.unlockHints) ? c.unlockHints.map(String) : [],
      unlockRule: {
        trigger,
        agentKey: typeof unlock.agentKey === "string"
          ? unlock.agentKey
          : typeof unlock.agentId === "string"
            ? unlock.agentId
            : undefined,
        chapterKey: typeof unlock.chapterKey === "string"
          ? unlock.chapterKey
          : trigger === "story"
            ? chapters[0]?.key
            : undefined,
        sceneKey: typeof unlock.sceneKey === "string" ? unlock.sceneKey : undefined,
        objectId: typeof unlock.objectId === "string" ? unlock.objectId : undefined,
        topics: Array.isArray(unlock.topics) ? unlock.topics.map(String) : [],
        requiresFactKeys: Array.isArray(unlock.requiresFactKeys) ? unlock.requiresFactKeys.map(String) : [],
        requiresClueKeys: Array.isArray(unlock.requiresClueKeys) ? unlock.requiresClueKeys.map(String) : []
      }
    };
  });

  const contradictions: CaseContradictionV2[] = (raw.contradictions ?? []).map((c, idx) => ({
    key: slugifyKey(String(c.id ?? c.key ?? `contra-${idx + 1}`), `contra-${idx + 1}`),
    title: String(c.title ?? c.description ?? `矛盾 ${idx + 1}`).normalize("NFC"),
    description: String(c.description ?? c.summary ?? "").normalize("NFC"),
    factKeys: Array.isArray(c.factKeys)
      ? c.factKeys.map(String)
      : Array.isArray(c.factIds)
        ? c.factIds.map(String)
        : [],
    clueKeys: Array.isArray(c.clueKeys)
      ? c.clueKeys.map(String)
      : Array.isArray(c.clueIds)
        ? c.clueIds.map(String)
        : [],
    agentKeys: Array.isArray(c.agentKeys)
      ? c.agentKeys.map(String)
      : Array.isArray(c.agentIds)
        ? c.agentIds.map(String)
        : []
  }));

  const scenes: CaseSceneV2[] = (raw.scenes ?? []).map((s, idx) => {
    const rawObjects = Array.isArray(s.interactableObjects) ? s.interactableObjects : [];
    const obsFacts = Array.isArray(s.observableFactIds) ? s.observableFactIds.map(String) : [];
    const ambient = Array.isArray(s.ambientText)
      ? s.ambientText.map(String).join(" ")
      : String(s.ambientText ?? "");

    const interactableObjects = rawObjects.map((item, oIdx) => {
      if (typeof item === "string") {
        return {
          id: item,
          name: item,
          inspectPrompt: `勘查「${item}」`,
          inspectResult: `仔细检查了「${item}」。${ambient}`,
          unlocksFactKeys: oIdx === 0 ? obsFacts : [],
          unlocksClueKeys: []
        };
      }
      const obj = item as Record<string, unknown>;
      return {
        id: String(obj.id ?? `obj-${oIdx + 1}`),
        name: String(obj.name ?? obj.id ?? `物证 ${oIdx + 1}`),
        inspectPrompt: String(obj.inspectPrompt ?? ""),
        inspectResult: String(obj.inspectResult ?? "检查完成。"),
        unlocksFactKeys: Array.isArray(obj.unlocksFactKeys) ? obj.unlocksFactKeys.map(String) : [],
        unlocksClueKeys: Array.isArray(obj.unlocksClueKeys) ? obj.unlocksClueKeys.map(String) : []
      };
    });

    return {
      key: slugifyKey(String(s.id ?? s.key ?? `scene-${idx + 1}`), `scene-${idx + 1}`),
      actKey: String(s.actKey ?? s.actId ?? acts[0]!.key),
      title: String(s.title ?? s.location ?? `现场 ${idx + 1}`).normalize("NFC"),
      location: String(s.location ?? `现场 ${idx + 1}`).normalize("NFC"),
      ambientText: ambient.normalize("NFC"),
      illustrationBlobId: null,
      interactableObjects
    };
  });

  const relationships: CaseRelationshipV2[] = (raw.relationships ?? []).map((r) => ({
    fromAgentKey: String(r.fromAgentKey ?? r.from ?? "general"),
    toAgentKey: String(r.toAgentKey ?? r.to ?? "general"),
    attitude: String(r.attitude ?? "中立"),
    summary: String(r.summary ?? ""),
    knownFactKeysAboutOther: Array.isArray(r.knownFactKeysAboutOther)
      ? r.knownFactKeysAboutOther.map(String)
      : Array.isArray(r.knownFactsAboutOther)
        ? r.knownFactsAboutOther.map(String)
        : []
  }));

  const victims: CaseVictimV2[] =
    raw.victims && raw.victims.length > 0
      ? raw.victims.map((v, idx) => ({
          key: slugifyKey(String(v.id ?? v.key ?? `victim-${idx + 1}`), `victim-${idx + 1}`),
          name: String(v.name ?? "被害人").normalize("NFC"),
          role: String(v.role ?? "").normalize("NFC"),
          causeOfDeath: String(v.causeOfDeath ?? "").normalize("NFC")
        }))
      : [{ key: "victim-1", name: "被害人", role: "", causeOfDeath: "" }];

  const actGates: CaseActGateV2[] = (raw.gates ?? []).map((g, idx) => ({
    key: slugifyKey(String(g.id ?? g.key ?? `gate-${idx + 1}`), `gate-${idx + 1}`),
    fromActKey: String(g.fromActKey ?? g.fromActId ?? acts[0]!.key),
    toActKey: String(g.toActKey ?? g.toActId ?? acts[Math.min(1, acts.length - 1)]!.key),
    requiredClueKeys: Array.isArray(g.requiredClueKeys)
      ? g.requiredClueKeys.map(String)
      : Array.isArray(g.requiredClueIds)
        ? g.requiredClueIds.map(String)
        : [],
    requiredFactKeys: Array.isArray(g.requiredFactKeys)
      ? g.requiredFactKeys.map(String)
      : Array.isArray(g.requiredFactIds)
        ? g.requiredFactIds.map(String)
        : [],
    requiredContradictionKeys: Array.isArray(g.requiredContradictionKeys)
      ? g.requiredContradictionKeys.map(String)
      : Array.isArray(g.requiredContradictionIds)
        ? g.requiredContradictionIds.map(String)
        : [],
    requiredNpcInteractions: Array.isArray(g.requiredNpcInteractions)
      ? g.requiredNpcInteractions.map(String)
      : [],
    requiredSceneInteractions: Array.isArray(g.requiredSceneInteractions)
      ? g.requiredSceneInteractions.map(String)
      : [],
    unlockNarrative: String(g.unlockNarrative ?? "调查进入新阶段。"),
    unlockChapterKey: typeof g.unlockChapterKey === "string" ? g.unlockChapterKey : null
  }));

  const accusationQuestions: CaseAccusationQuestionV2[] = (raw.accusationQuestions ?? []).map(
    (q, idx) => ({
      key: slugifyKey(String(q.id ?? q.key ?? `q-${idx + 1}`), `q-${idx + 1}`),
      sortOrder: idx,
      prompt: String(q.prompt ?? "请指出真凶。"),
      answerSpec: {
        acceptedAnswers:
          Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0
            ? q.acceptedAnswers.map(String)
            : ["真凶"],
        requiredConcepts: [],
        rubric: String(q.explanation ?? ""),
        supportingClueKeys: [],
        supportingFactKeys: []
      },
      explanation: String(q.explanation ?? "请结合案卷证据说明推理链条。")
    })
  );

  const truthRaw = raw.truth ?? {};
  const culpritVal = String(truthRaw.culprit ?? truthRaw.culpritEntityName ?? "未知真凶");
  const matchedCulpritAgent = agents.find(
    (a) => a.key === culpritVal || a.name === culpritVal
  );

  const gc = (raw.globalContext ?? caseJson.globalContext ?? {}) as Record<string, unknown>;

  return {
    manifest: {
      schemaVersion: "case-package/v2",
      slug,
      title,
      subtitle: String(manifest.subtitle ?? ""),
      synopsis: String(manifest.synopsis ?? ""),
      language: String(manifest.language ?? "zh-CN"),
      entryActKey: acts[0]!.key,
      entryChapterKey:
        typeof manifest.entryChapterId === "string" &&
        chapters.some((c) => c.key === manifest.entryChapterId)
          ? manifest.entryChapterId
          : chapters[0]!.key,
      tags: Array.isArray(manifest.tags) ? manifest.tags.map(String) : ["imported"],
      source: {
        title: String(sourceObj.title ?? title),
        author: String(sourceObj.author ?? "佚名"),
        origin: "uploaded_package",
        rightsStatus: "needs_review",
        rightsNote: String(sourceObj.rightsNote ?? sourceObj.publicDomainNote ?? "")
      }
    },
    globalContext: {
      era: String(gc.era ?? ""),
      setting: String(gc.setting ?? title),
      casePremise: String(gc.casePremise ?? `${title} 的核心疑案等待侦破。`),
      toneRules: Array.isArray(gc.toneRules) ? gc.toneRules.map(String) : [],
      generalKeywords: Array.isArray(gc.generalKeywords) ? gc.generalKeywords.map(String) : []
    },
    victims,
    acts,
    chapters,
    agents,
    facts:
      facts.length > 0
        ? facts
        : [{ key: "fact-1", text: `${title} 的基础案情记录。`, visibility: "public", actKey: null, ownerAgentKeys: [], relatedClueKeys: [], keywords: [] }],
    clues:
      clues.length > 0
        ? clues
        : [
            {
              key: "clue-1",
              sortOrder: 0,
              title: "初步记录",
              text: `${title} 初步调查笔录。`,
              tag: "clue",
              sourceLabel: "案卷",
              unlockHints: [],
              unlockRule: {
                trigger: "story",
                chapterKey: chapters[0]!.key,
                topics: [],
                requiresFactKeys: [],
                requiresClueKeys: []
              }
            }
          ],
    contradictions,
    scenes,
    relationships,
    actGates,
    accusationQuestions:
      accusationQuestions.length > 0
        ? accusationQuestions
        : [
            {
              key: "q-culprit",
              sortOrder: 0,
              prompt: "谁是本案的真凶？",
              answerSpec: {
                acceptedAnswers: [culpritVal],
                requiredConcepts: [],
                rubric: "",
                supportingClueKeys: [],
                supportingFactKeys: []
              },
              explanation: `真凶为 ${culpritVal}。`
            }
          ],
    truth: {
      culpritKind: matchedCulpritAgent ? "npc" : "non_npc_entity",
      culpritAgentKey: matchedCulpritAgent ? matchedCulpritAgent.key : null,
      culpritEntityName: matchedCulpritAgent ? matchedCulpritAgent.name : culpritVal,
      victimKey: victims[0]!.key,
      motive: String(truthRaw.motive ?? "详见案卷动机记录"),
      method: String(truthRaw.method ?? "详见案卷手法记录"),
      decisiveEvidenceKeys:
        Array.isArray(truthRaw.decisiveEvidence) && truthRaw.decisiveEvidence.length > 0
          ? truthRaw.decisiveEvidence.map(String)
          : [clues[0]?.key ?? "clue-1"]
    }
  };
}

/**
 * Safely unpacks, validates, and normalizes an uploaded CasePackage ZIP archive.
 * Enforces strict zip-bomb limits (<=20MB compressed, <=200 files, <=50MB uncompressed, no `..`).
 * Supports BOTH CaseV2 single-JSON zip AND CaseV1 split directory zip (auto-normalized).
 */
export async function parseAndValidateCaseZip(
  bytes: Buffer,
  maxCompressedBytes = MAX_ZIP_BYTES
): Promise<ParsedZipPackageResult> {
  if (bytes.byteLength > maxCompressedBytes) {
    throw new AppError(
      "PAYLOAD_TOO_LARGE",
      413,
      `Archive exceeds maximum compressed size (${Math.round(maxCompressedBytes / (1024 * 1024))}MB)`
    );
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new AppError("INVALID_ARCHIVE", 422, "Uploaded file is not a valid ZIP archive");
  }

  const allPaths = Object.keys(zip.files);
  if (allPaths.length === 0) {
    throw new AppError("INVALID_ARCHIVE", 422, "ZIP archive is empty");
  }
  if (allPaths.length > MAX_ZIP_FILES) {
    throw new AppError(
      "INVALID_ARCHIVE",
      422,
      `ZIP archive exceeds maximum entry limit (${MAX_ZIP_FILES} files)`
    );
  }

  for (const entryPath of allPaths) {
    if (isUnsafeZipPath(entryPath)) {
      throw new AppError(
        "INVALID_ARCHIVE",
        422,
        `ZIP archive contains unsafe path traversal entry: ${entryPath}`
      );
    }
  }

  const normalizedMap = stripOptionalTopFolder(allPaths);
  let totalUncompressed = 0;
  const textContents = new Map<string, string>();

  for (const [normPath, origPath] of normalizedMap.entries()) {
    const entry = zip.files[origPath];
    if (!entry || entry.dir) continue;
    if (
      !normPath.endsWith(".json") &&
      !normPath.endsWith(".md") &&
      !normPath.endsWith(".txt")
    ) {
      // Still account for uncompressed size to block bombs
      const buf = await entry.async("nodebuffer");
      totalUncompressed += buf.byteLength;
      if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new AppError(
          "INVALID_ARCHIVE",
          422,
          "ZIP archive exceeds maximum uncompressed size limit (50MB)"
        );
      }
      continue;
    }

    const buf = await entry.async("nodebuffer");
    totalUncompressed += buf.byteLength;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new AppError(
        "INVALID_ARCHIVE",
        422,
        "ZIP archive exceeds maximum uncompressed size limit (50MB)"
      );
    }
    textContents.set(normPath, buf.toString("utf8"));
  }

  // 1. Detect CaseV2 single-document JSON archive
  const v2CandidateKey =
    (textContents.has("case.v2.json") && "case.v2.json") ||
    (textContents.has("package.v2.json") && "package.v2.json") ||
    Array.from(textContents.keys()).find((k) => k.endsWith(".v2.json")) ||
    (textContents.has("case.json") && !textContents.has("manifest.json") && "case.json") ||
    undefined;

  if (v2CandidateKey) {
    const rawObj = safeParseJson<unknown>(textContents.get(v2CandidateKey)!, v2CandidateKey);
    const maybePkg = rawObj as CasePackageV2;
    const report = lintCasePackageV2(maybePkg);
    const parsed = casePackageV2Schema.safeParse(rawObj);
    if (!parsed.success) {
      return {
        casePackage: maybePkg,
        report,
        valid: false,
        publishable: false,
        format: "v2"
      };
    }
    return {
      casePackage: parsed.data,
      report,
      valid: report.ok,
      publishable: report.ok && report.fatalCount === 0,
      format: "v2"
    };
  }

  // 2. Detect CaseV1 split directory archive
  if (!textContents.has("manifest.json") && !textContents.has("case.json")) {
    throw new AppError(
      "INVALID_ARCHIVE",
      422,
      "Archive must contain either a *.v2.json CasePackageV2 file or v1 manifest.json / case.json"
    );
  }

  const readJsonArray = (paths: string[]): Array<Record<string, unknown>> => {
    for (const p of paths) {
      const content = textContents.get(p);
      if (content) {
        const parsed = safeParseJson<unknown>(content, p);
        if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>;
      }
    }
    return [];
  };

  const rawV1: RawV1ArchiveFiles = {
    manifest: textContents.has("manifest.json")
      ? safeParseJson<Record<string, unknown>>(textContents.get("manifest.json")!, "manifest.json")
      : undefined,
    caseJson: textContents.has("case.json")
      ? safeParseJson<Record<string, unknown>>(textContents.get("case.json")!, "case.json")
      : undefined,
    acts: readJsonArray(["acts/acts.json", "acts.json"]),
    gates: readJsonArray(["acts/gates.json", "act-gates.json", "gates.json"]),
    chaptersMeta: readJsonArray(["story/chapters.json", "chapters.json"]),
    chapterBodies: new Map<string, string>(),
    agents: [],
    facts: readJsonArray(["facts/facts.json", "facts.json"]),
    clues: readJsonArray(["clues/clues.json", "clues.json"]),
    contradictions: readJsonArray(["contradictions/contradictions.json", "contradictions.json"]),
    scenes: readJsonArray(["scenes/scenes.json", "scenes.json"]),
    relationships: readJsonArray(["relationships/relationships.json", "relationships.json"]),
    victims: readJsonArray(["victims/victims.json", "victims.json"]),
    accusationQuestions: readJsonArray([
      "accusation/questions.json",
      "accusation-questions.json"
    ]),
    truth: textContents.has("truth/truth.json")
      ? safeParseJson<Record<string, unknown>>(textContents.get("truth/truth.json")!, "truth/truth.json")
      : textContents.has("truth.json")
        ? safeParseJson<Record<string, unknown>>(textContents.get("truth.json")!, "truth.json")
        : undefined,
    globalContext: textContents.has("agents/global-context.json")
      ? safeParseJson<Record<string, unknown>>(
          textContents.get("agents/global-context.json")!,
          "agents/global-context.json"
        )
      : undefined
  };

  for (const [normPath, content] of textContents.entries()) {
    if (normPath.startsWith("story/") && normPath.endsWith(".md")) {
      const base = normPath.slice("story/".length, -3);
      rawV1.chapterBodies.set(base, content);
    } else if (normPath.startsWith("chapters/") && normPath.endsWith(".md")) {
      const base = normPath.slice("chapters/".length, -3);
      rawV1.chapterBodies.set(base, content);
    } else if (
      normPath.startsWith("agents/") &&
      normPath.endsWith(".json") &&
      normPath !== "agents/global-context.json"
    ) {
      const parsed = safeParseJson<Record<string, unknown>>(content, normPath);
      rawV1.agents.push(parsed);
    }
  }
  if (rawV1.agents.length === 0 && textContents.has("agents.json")) {
    rawV1.agents = readJsonArray(["agents.json"]);
  }

  const normalizedPkg = normalizeV1ArchiveToV2(rawV1);
  const report = lintCasePackageV2(normalizedPkg);

  return {
    casePackage: normalizedPkg,
    report,
    valid: report.ok,
    publishable: report.ok && report.fatalCount === 0,
    format: "v1_normalized"
  };
}
