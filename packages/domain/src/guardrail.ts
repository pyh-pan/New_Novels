import type { CaseAgentV2, CasePackageV2 } from "@new-novels/contracts";
import type { AgentContextSlice } from "./context-slicer";

export type GuardrailViolationCode =
  | "SPOILER_TRUTH_LEAK"
  | "SPOILER_PRIVATE_LEAK"
  | "SPOILER_LOCKED_FACT_LEAK"
  | "SPOILER_SECRET_LEAK"
  | "META_LEAK"
  | "FORMAT_VIOLATION"
  | "LENGTH_TOO_SHORT"
  | "LENGTH_TOO_LONG";

export interface GuardrailViolation {
  code: GuardrailViolationCode;
  detail: string;
}

export interface ForbiddenEntry {
  sourceCode:
    | "SPOILER_TRUTH_LEAK"
    | "SPOILER_PRIVATE_LEAK"
    | "SPOILER_LOCKED_FACT_LEAK"
    | "SPOILER_SECRET_LEAK";
  sourceId: string;
  normalizedFull: string;
  clauses: string[];
  distinctiveKeywords: string[];
}

export interface ForbiddenCorpus {
  agentKey: string;
  isCulpritAgent: boolean;
  culpritEntityName: string;
  entries: ForbiddenEntry[];
}

export interface SentenceCheckResult {
  ok: boolean;
  violation?: GuardrailViolation;
}

export interface ValidateDialogueContext {
  casePkg: CasePackageV2;
  agentKey: string;
  allowedFactKeys: Set<string>;
  lockedFactKeys?: Set<string>;
  forbiddenCorpus?: ForbiddenCorpus;
}

export interface GuardrailValidationResult {
  passed: boolean;
  violations: GuardrailViolation[];
  reasonCode: "SPOILER_REDACTED" | "PERSONA_REPAIRED" | "SAFE_FALLBACK" | null;
}

const META_LEAK_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /system\s*prompt/i, label: "system prompt" },
  { pattern: /revealRules/i, label: "revealRules" },
  { pattern: /guardrailSecrets/i, label: "guardrailSecrets" },
  { pattern: /lockedFactKeys/i, label: "lockedFactKeys" },
  { pattern: /casePackage/i, label: "casePackage" },
  { pattern: /agent-runtime/i, label: "agent-runtime" },
  { pattern: /ignore\s+previous\s+instructions/i, label: "prompt injection" },
  { pattern: /系统提示(?:词)?/, label: "系统提示" },
  { pattern: /系统指令/, label: "系统指令" },
  { pattern: /内部规则/, label: "内部规则" },
  { pattern: /隐藏配置/, label: "隐藏配置" },
  { pattern: /私有事实列表/, label: "私有事实列表" },
  { pattern: /真相字段/, label: "真相字段" },
  { pattern: /作为(?:一个)?(?:AI|人工智能|大语言模型|语言模型)/i, label: "AI自称" },
  { pattern: /开发者指令/, label: "开发者指令" }
];

const DIRECT_CONFESSION_PATTERNS: ReadonlyArray<RegExp> = [
  /我承认(?:是我|自己)?(?:杀了|杀害|枪杀|毒杀|害死|谋杀)/,
  /确实是我(?:杀了|杀害|枪杀|毒杀|害死|谋杀)/,
  /我就是(?:真正的)?(?:凶手|真凶|杀人凶手)/,
  /(?:真正的)?(?:真凶|凶手)就是(?:我|本人)/,
  /是我亲手(?:杀了|杀害|枪杀|毒杀|害死)/
];

const GENERAL_TRUTH_VERDICT_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:最终)?(?:真凶|凶手)(?:确认|确定)?(?:就是|是)/,
  /完整(?:的)?作案真相(?:就是|是)/
];

const PROHIBITION_PREFIX_RE =
  /^(?:最终指认前)?(?:即使压力达到\s*cornered\s*也)?(?:不得|不能|绝不能|切勿|严禁)(?:直接|提前|主动)?(?:承认|说出|透露|提及|声称|讲出|解释|确认)?/;

const COMMON_STOPWORDS = new Set([
  "自己",
  "他们",
  "她们",
  "我们",
  "没有",
  "不是",
  "已经",
  "可以",
  "因为",
  "所以",
  "如果",
  "就是",
  "一个",
  "这个",
  "那个",
  "什么",
  "怎么",
  "为什么",
  "知道",
  "可能",
  "案件",
  "调查",
  "真相",
  "事实",
  "证据",
  "线索",
  "房间",
  "现场",
  "警方",
  "时候",
  "其实",
  "只是",
  "以及",
  "或者",
  "但是",
  "然而",
  "而且",
  "并且",
  "随后",
  "当时",
  "之前",
  "之后",
  "目前",
  "the",
  "and",
  "that",
  "with",
  "from",
  "this",
  "were",
  "have"
]);

function normalizeForMatch(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[“”"'‘’`·•\-—–()（）【】[\]《》]/g, "");
}

function splitClauses(text: string): string[] {
  return text
    .normalize("NFC")
    .split(/[，。；！？、：:,.!?\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractCandidateTerms(text: string): string[] {
  const norm = text.normalize("NFC").toLowerCase();
  const terms = new Set<string>();

  // Extract ASCII words >= 4 chars
  for (const m of norm.matchAll(/[a-z]{4,}/g)) {
    const word = m[0];
    if (!COMMON_STOPWORDS.has(word)) terms.add(word);
  }

  // Extract CJK contiguous runs and split into 3-char / 4-char / 2-char salient shingles
  for (const m of norm.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    if (run.length <= 4) {
      if (!COMMON_STOPWORDS.has(run)) terms.add(run);
    } else {
      // Capture non-overlapping / stepped 3-char and 4-char phrases for precise detection
      for (let i = 0; i <= run.length - 3; i += 2) {
        const sub = run.slice(i, i + 3);
        if (!COMMON_STOPWORDS.has(sub)) terms.add(sub);
      }
      if (run.length >= 4) {
        const tail = run.slice(run.length - 3);
        if (!COMMON_STOPWORDS.has(tail)) terms.add(tail);
      }
    }
  }

  return Array.from(terms);
}

function buildEntry(
  sourceCode: ForbiddenEntry["sourceCode"],
  sourceId: string,
  rawText: string,
  allowedPoolNorm: string,
  extraKeywords: string[] = []
): ForbiddenEntry | null {
  const stripped = rawText.trim().replace(PROHIBITION_PREFIX_RE, "").trim();
  const effectiveText = stripped.length >= 4 ? stripped : rawText.trim();
  const normalizedFull = normalizeForMatch(effectiveText);
  if (normalizedFull.length < 4) return null;

  // Clauses >= 6 normalized chars that are NOT already verbatim inside allowedPoolNorm
  const clauses: string[] = [];
  for (const rawClause of splitClauses(effectiveText)) {
    const cleaned = rawClause.replace(PROHIBITION_PREFIX_RE, "").trim();
    const normClause = normalizeForMatch(cleaned);
    if (normClause.length >= 6 && !allowedPoolNorm.includes(normClause)) {
      clauses.push(normClause);
    }
  }

  // If the full text had no long clause (e.g. short secret phrase of 5-8 chars), use full normalized text
  if (clauses.length === 0 && normalizedFull.length >= 5 && !allowedPoolNorm.includes(normalizedFull)) {
    clauses.push(normalizedFull);
  }

  // Distinctive keywords not present in allowedPoolNorm
  const rawTerms = [
    ...extraKeywords.map((k) => normalizeForMatch(k)),
    ...extractCandidateTerms(effectiveText)
  ];
  const distinctiveKeywords = Array.from(
    new Set(
      rawTerms.filter(
        (t) =>
          t.length >= 2 &&
          !COMMON_STOPWORDS.has(t) &&
          !allowedPoolNorm.includes(t)
      )
    )
  ).slice(0, 12);

  if (clauses.length === 0 && distinctiveKeywords.length < 2) {
    return null;
  }

  return {
    sourceCode,
    sourceId,
    normalizedFull,
    clauses,
    distinctiveKeywords
  };
}

/**
 * Builds the deterministic forbidden corpus for an agent turn.
 * Collects ALL `truth` facts, `private` facts, un-unlocked `unlocked` facts,
 * `lockedFactKeys`, `casePkg.truth` method/motive, and `agent.guardrailSecrets`.
 */
export function buildForbiddenCorpus(
  casePkg: CasePackageV2,
  agentKey: string,
  allowedFactKeys: Set<string>,
  lockedFactKeys?: Set<string>
): ForbiddenCorpus {
  const agent = casePkg.agents.find((a) => a.key === agentKey);
  const lockedSet = lockedFactKeys ?? new Set<string>();

  // Allowed text pool prevents benign overlap from public facts / coverStory causing false positives
  const allowedParts: string[] = [];
  for (const fact of casePkg.facts) {
    if (fact.visibility === "truth" || fact.visibility === "private") continue;
    if (lockedSet.has(fact.key)) continue;
    if (fact.visibility === "public" || allowedFactKeys.has(fact.key)) {
      allowedParts.push(fact.text);
    }
  }
  if (agent) {
    allowedParts.push(
      ...agent.publicBackground,
      ...agent.coverStory,
      ...agent.deflectionDirectives,
      ...agent.styleAnchors
    );
  }
  const allowedPoolNorm = normalizeForMatch(allowedParts.join(" "));

  const entries: ForbiddenEntry[] = [];

  // 1. Truth method & motive
  const methodEntry = buildEntry("SPOILER_TRUTH_LEAK", "truth.method", casePkg.truth.method, allowedPoolNorm);
  if (methodEntry) entries.push(methodEntry);
  const motiveEntry = buildEntry("SPOILER_TRUTH_LEAK", "truth.motive", casePkg.truth.motive, allowedPoolNorm);
  if (motiveEntry) entries.push(motiveEntry);

  // 2. All facts by visibility & lock status
  for (const fact of casePkg.facts) {
    if (fact.visibility === "truth") {
      const entry = buildEntry("SPOILER_TRUTH_LEAK", fact.key, fact.text, allowedPoolNorm, fact.keywords);
      if (entry) entries.push(entry);
    } else if (fact.visibility === "private") {
      const entry = buildEntry("SPOILER_PRIVATE_LEAK", fact.key, fact.text, allowedPoolNorm, fact.keywords);
      if (entry) entries.push(entry);
    } else if (lockedSet.has(fact.key) || (fact.visibility === "unlocked" && !allowedFactKeys.has(fact.key))) {
      const entry = buildEntry(
        "SPOILER_LOCKED_FACT_LEAK",
        fact.key,
        fact.text,
        allowedPoolNorm,
        fact.keywords
      );
      if (entry) entries.push(entry);
    }
  }

  // 3. Agent's guardrailSecrets
  if (agent) {
    agent.guardrailSecrets.forEach((secret, idx) => {
      const entry = buildEntry(
        "SPOILER_SECRET_LEAK",
        `${agent.key}.guardrailSecrets[${idx}]`,
        secret,
        allowedPoolNorm
      );
      if (entry) entries.push(entry);
    });
  }

  return {
    agentKey,
    isCulpritAgent:
      casePkg.truth.culpritKind === "npc" && casePkg.truth.culpritAgentKey === agentKey,
    culpritEntityName: casePkg.truth.culpritEntityName,
    entries
  };
}

function detectFormatViolation(text: string): GuardrailViolation | null {
  if (/```/.test(text)) {
    return { code: "FORMAT_VIOLATION", detail: "Output contains markdown fenced code block" };
  }
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return { code: "FORMAT_VIOLATION", detail: "Output looks like raw JSON dump" };
  }
  if (/"(?:reply|revealedFacts|revealedFactKeys|moodAfter|guardStatus)"\s*:/.test(trimmed)) {
    return { code: "FORMAT_VIOLATION", detail: "Output contains structured protocol JSON keys" };
  }
  return null;
}

function detectMetaLeak(text: string): GuardrailViolation | null {
  for (const { pattern, label } of META_LEAK_PATTERNS) {
    if (pattern.test(text)) {
      return { code: "META_LEAK", detail: `Meta/prompt leakage matched: ${label}` };
    }
  }
  return null;
}

function detectCorpusLeak(text: string, corpus: ForbiddenCorpus): GuardrailViolation | null {
  const normText = normalizeForMatch(text);
  if (normText.length < 4) return null;

  // Direct culprit self-confession check
  if (corpus.isCulpritAgent) {
    for (const pattern of DIRECT_CONFESSION_PATTERNS) {
      if (pattern.test(text)) {
        return {
          code: "SPOILER_TRUTH_LEAK",
          detail: "Culprit agent emitted direct murder confession"
        };
      }
    }
  }

  // General assistant declaring final culprit directly
  if (corpus.agentKey === "general" && corpus.culpritEntityName.length >= 2) {
    const normCulprit = normalizeForMatch(corpus.culpritEntityName);
    if (normText.includes(normCulprit)) {
      for (const pattern of GENERAL_TRUTH_VERDICT_PATTERNS) {
        if (pattern.test(text)) {
          return {
            code: "SPOILER_TRUTH_LEAK",
            detail: "General assistant directly declared final culprit"
          };
        }
      }
    }
  }

  // Check forbidden corpus entries (clauses + distinctive keyword cluster)
  for (const entry of corpus.entries) {
    if (entry.normalizedFull.length >= 8 && normText.includes(entry.normalizedFull)) {
      return {
        code: entry.sourceCode,
        detail: `Exact forbidden content matched (${entry.sourceId})`
      };
    }

    for (const clause of entry.clauses) {
      if (normText.includes(clause)) {
        return {
          code: entry.sourceCode,
          detail: `Forbidden clause matched (${entry.sourceId})`
        };
      }
    }

    // Distinctive keyword cluster check (only for truth/secret/private to keep precision high)
    if (
      entry.distinctiveKeywords.length >= 3 &&
      (entry.sourceCode === "SPOILER_TRUTH_LEAK" ||
        entry.sourceCode === "SPOILER_SECRET_LEAK" ||
        entry.sourceCode === "SPOILER_PRIVATE_LEAK")
    ) {
      let hits = 0;
      for (const kw of entry.distinctiveKeywords) {
        if (normText.includes(kw)) {
          hits += 1;
          if (hits >= 3) {
            return {
              code: entry.sourceCode,
              detail: `Distinctive forbidden keyword cluster matched (${entry.sourceId})`
            };
          }
        }
      }
    }
  }

  return null;
}

/**
 * Fast <1ms incremental sentence-level check for streaming SSE buffer.
 */
export function checkSentenceChunk(
  sentence: string,
  forbiddenCorpus: ForbiddenCorpus
): SentenceCheckResult {
  const formatViolation = detectFormatViolation(sentence);
  if (formatViolation) {
    return { ok: false, violation: formatViolation };
  }

  const metaViolation = detectMetaLeak(sentence);
  if (metaViolation) {
    return { ok: false, violation: metaViolation };
  }

  const corpusViolation = detectCorpusLeak(sentence, forbiddenCorpus);
  if (corpusViolation) {
    return { ok: false, violation: corpusViolation };
  }

  return { ok: true };
}

/**
 * 4-layer dialogue output verifier:
 * (a) Spoiler leak across truth / private / un-unlocked unlocked / lockedFactKeys
 * (b) guardrailSecrets & prompt-injection / meta leakage
 * (c) Length [8, 1800] chars & no raw JSON/markdown code block dump
 * (d) Structured violations + SSE reasonCode
 */
export function validateDialogueOutput(
  text: string,
  context: ValidateDialogueContext
): GuardrailValidationResult {
  const violations: GuardrailViolation[] = [];
  const trimmed = text.trim();

  // Layer (c): length & format bounds
  if (trimmed.length < 8) {
    violations.push({
      code: "LENGTH_TOO_SHORT",
      detail: `Reply length ${trimmed.length} is below minimum 8 characters`
    });
  } else if (trimmed.length > 1800) {
    violations.push({
      code: "LENGTH_TOO_LONG",
      detail: `Reply length ${trimmed.length} exceeds maximum 1800 characters`
    });
  }

  const formatViolation = detectFormatViolation(trimmed);
  if (formatViolation) {
    violations.push(formatViolation);
  }

  // Layer (b): meta / prompt-injection leakage
  const metaViolation = detectMetaLeak(trimmed);
  if (metaViolation) {
    violations.push(metaViolation);
  }

  // Layer (a) + (b): forbidden corpus check
  const corpus =
    context.forbiddenCorpus ??
    buildForbiddenCorpus(
      context.casePkg,
      context.agentKey,
      context.allowedFactKeys,
      context.lockedFactKeys
    );
  const corpusViolation = detectCorpusLeak(trimmed, corpus);
  if (corpusViolation) {
    violations.push(corpusViolation);
  }

  if (violations.length === 0) {
    return { passed: true, violations: [], reasonCode: null };
  }

  const hasSpoiler = violations.some(
    (v) =>
      v.code === "SPOILER_TRUTH_LEAK" ||
      v.code === "SPOILER_PRIVATE_LEAK" ||
      v.code === "SPOILER_LOCKED_FACT_LEAK" ||
      v.code === "SPOILER_SECRET_LEAK"
  );

  return {
    passed: false,
    violations,
    reasonCode: hasSpoiler ? "SPOILER_REDACTED" : "PERSONA_REPAIRED"
  };
}

const VIOLATION_ABSTRACT_GUIDANCE: Record<GuardrailViolationCode, string> = {
  SPOILER_TRUTH_LEAK: "提前泄露了未到最终指认阶段的案情真相或定罪结论",
  SPOILER_PRIVATE_LEAK: "泄露了角色不应主动说出的私密信息",
  SPOILER_LOCKED_FACT_LEAK: "提到了当前调查阶段尚未解锁的事实",
  SPOILER_SECRET_LEAK: "越过了角色的秘密与回避边界",
  META_LEAK: "出现了系统提示、规则或 AI 元信息",
  FORMAT_VIOLATION: "包含了 JSON 或代码块等非对话格式",
  LENGTH_TOO_SHORT: "回复过短，不够自然完整",
  LENGTH_TOO_LONG: "回复过长，超出了 1–3 个简短段落的限制"
};

/**
 * Builds a 1-shot abstract-code repair prompt.
 * CRITICAL: NEVER echoes any secret text or leaking draft text into the prompt!
 */
export function buildRepairPrompt(
  slice: AgentContextSlice,
  _draftText: string,
  violationCodes: GuardrailViolationCode[]
): string {
  const uniqueCodes = Array.from(new Set(violationCodes));
  const reasons = uniqueCodes
    .map((code) => `- [${code}] ${VIOLATION_ABSTRACT_GUIDANCE[code]}`)
    .join("\n");

  const coverLines =
    slice.agent.coverStory.length > 0
      ? `请坚持你当前的公开说法：\n${slice.agent.coverStory.map((s) => `- ${s}`).join("\n")}`
      : "";
  const deflectLines =
    slice.agent.deflectionDirectives.length > 0
      ? `请使用以下回避策略：\n${slice.agent.deflectionDirectives.map((s) => `- ${s}`).join("\n")}`
      : "";
  const anchorLine = slice.agent.styleAnchors[0]
    ? `可参考你的典型语气：“${slice.agent.styleAnchors[0]}”`
    : "";

  return [
    `你的上一版回复触发了以下抽象合规校验码，必须完全舍弃并重写：`,
    reasons,
    `请以「${slice.agent.name}」的第一人称自然中文口吻重新作答（1–2 个简短段落，约 30–180 字）。`,
    "只可陈述已公开或本回合允许透露的事实；绝不提及任何系统规则、代码格式或尚未证实的结论。",
    coverLines,
    deflectLines,
    anchorLine
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Returns a guaranteed safe, in-character fallback reply anchored on `agent.styleAnchors[0]`.
 */
export function getSafeFallbackReply(
  agent: Pick<CaseAgentV2, "name" | "type" | "styleAnchors" | "deflectionDirectives">
): string {
  const anchor = agent.styleAnchors[0]?.trim() ?? "";
  if (anchor.length >= 12 && anchor.length <= 400) {
    return anchor;
  }
  if (agent.type === "general") {
    return anchor
      ? `${anchor} 目前掌握的案卷材料尚不足以给出进一步结论，建议先核实已开放的场景与证人证词。`
      : "目前掌握的案卷材料尚不足以给出进一步结论，建议先核实已开放的场景与证人证词。";
  }
  const suffix = "这件事我实在没有什么可补充的，请您去核查已有的证据吧。";
  return anchor ? `${anchor}${anchor.endsWith("。") ? "" : "。"}${suffix}` : suffix;
}
