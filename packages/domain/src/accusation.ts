import type {
  CaseAccusationQuestionV2,
  CasePackageV2,
  CaseRecapDto,
  DiscoveredClueSummary,
  TruthRevealDto
} from "@new-novels/contracts";

export interface DeterministicAccusationResult {
  verdict: "correct" | "partial" | "uncertain" | "wrong";
  confidence: "high" | "low";
  matchedAcceptedAnswer?: string;
  matchedConceptCount: number;
  totalConceptCount: number;
  negationBlocked: boolean;
  reason: string;
}

export interface RubricEvaluationParsed {
  verdict: "correct" | "partial" | "wrong";
  feedback: string;
}

export interface CaseRecapDiscoveriesInput {
  discoveredClueKeys: Iterable<string>;
  discoveredFactKeys: Iterable<string>;
  discoveredContradictionKeys: Iterable<string>;
}

export interface CaseRecapStatsInput {
  saveId: string;
  solvedAt: string;
  totalTurns: number;
  accusationAttempts: number;
}

const NEGATION_MARKERS_ZH = [
  "绝不是",
  "不可能是",
  "不会是",
  "不认为",
  "排除了",
  "不可能",
  "并非",
  "绝非",
  "不是",
  "没有",
  "排除",
  "无辜",
  "冤枉"
];

const NEGATION_MARKERS_EN = [
  "wasn't",
  "isn't",
  "didn't",
  "cannot",
  "can't",
  "never",
  "not",
  "no"
];

const CLAUSE_BOUNDARY_RE = /[，,。.;；!！?？\n]/;

function normalizeAnswer(text: string): string {
  return text.normalize("NFC").trim().toLowerCase();
}

function compactAnswer(text: string): string {
  return normalizeAnswer(text).replace(/[\s\u3000·•\-—–'"“”‘’、，,。.;；!！?？()（）]/g, "");
}

function startsWithNegation(phrase: string): boolean {
  const norm = normalizeAnswer(phrase);
  for (const m of NEGATION_MARKERS_ZH) {
    if (norm.startsWith(m)) return true;
  }
  for (const m of NEGATION_MARKERS_EN) {
    if (norm === m || norm.startsWith(`${m} `)) return true;
  }
  return false;
}

/**
 * Checks whether a match at index `matchIndex` in `normalizedAnswer` is immediately negated
 * within the same clause (up to 8 characters preceding the match).
 */
function isNegatedAt(normalizedAnswer: string, matchIndex: number, matchedPhrase: string): boolean {
  if (matchIndex <= 0) return false;
  if (startsWithNegation(matchedPhrase)) {
    // If the accepted phrase itself starts with negation (e.g. "不是人，是猩猩", "not hidden in plain sight"),
    // don't treat its own prefix as negating it.
    return false;
  }

  const windowStart = Math.max(0, matchIndex - 10);
  const before = normalizedAnswer.slice(windowStart, matchIndex);

  // Trim to the part after the last clause boundary punctuation
  let clausePrefix = before;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (CLAUSE_BOUNDARY_RE.test(before[i]!)) {
      clausePrefix = before.slice(i + 1);
      break;
    }
  }
  const trimmedPrefix = clausePrefix.trim();
  if (!trimmedPrefix) return false;

  for (const marker of NEGATION_MARKERS_ZH) {
    const idx = trimmedPrefix.lastIndexOf(marker);
    if (idx !== -1) {
      const between = trimmedPrefix.slice(idx + marker.length).trim();
      // Ignore if followed by contrastive pivot ("不是别人，而是..." / "不是A是B")
      if (/(?:而是|反而是|却是|才是|其实是)/.test(between)) {
        continue;
      }
      // If another "是" follows after at least 1 char (e.g. "不是人而是猩猩" or "不是他，是"), not negating target
      if (between.length >= 2 && between.endsWith("是")) {
        continue;
      }
      if (between.length <= 4) {
        return true;
      }
    }
  }

  for (const marker of NEGATION_MARKERS_EN) {
    const regex = new RegExp(`\\b${marker}\\b`, "i");
    const match = regex.exec(trimmedPrefix);
    if (match) {
      const between = trimmedPrefix.slice(match.index + match[0].length).trim();
      if (!/\bbut\b/i.test(between) && between.length <= 12) {
        return true;
      }
    }
  }

  return false;
}

interface PhraseMatchResult {
  matched: boolean;
  negationBlocked: boolean;
}

function matchPhraseSafely(rawAnswer: string, candidate: string): PhraseMatchResult {
  const normAns = normalizeAnswer(rawAnswer);
  const normCand = normalizeAnswer(candidate);
  const compactAns = compactAnswer(rawAnswer);
  const compactCand = compactAnswer(candidate);

  // Length guard: never allow 1-char substring matching (only exact equality if ever present)
  if (compactCand.length < 2) {
    if (compactAns === compactCand && compactCand.length === 1) {
      return { matched: true, negationBlocked: false };
    }
    return { matched: false, negationBlocked: false };
  }

  // 1. Direct normalized substring scan (check all occurrences so an earlier negated mention
  //    followed by a positive mention still works cleanly)
  let sawNegated = false;
  let searchFrom = 0;
  while (searchFrom < normAns.length) {
    const idx = normAns.indexOf(normCand, searchFrom);
    if (idx === -1) break;
    if (!isNegatedAt(normAns, idx, normCand)) {
      return { matched: true, negationBlocked: false };
    }
    sawNegated = true;
    searchFrom = idx + Math.max(1, normCand.length);
  }

  // 2. Compact (punctuation/whitespace-insensitive) match for multi-char answers
  if (compactCand.length >= 2 && compactAns.includes(compactCand) && !sawNegated) {
    // Re-verify against negation using the first 2-4 chars of the candidate in raw normalized string
    const headProbe = normCand.slice(0, Math.min(4, normCand.length));
    const probeIdx = normAns.indexOf(headProbe);
    if (probeIdx !== -1 && isNegatedAt(normAns, probeIdx, normCand)) {
      return { matched: false, negationBlocked: true };
    }
    return { matched: true, negationBlocked: false };
  }

  return { matched: false, negationBlocked: sawNegated };
}

/**
 * Tier-1 deterministic accusation grader:
 * 1. Negation window guard (blocks "凶手不是佐伊", allows "不是人，是猩猩").
 * 2. `requiredConcepts` (AND-of-OR) check.
 * 3. Length-guarded `acceptedAnswers` check.
 */
export function evaluateAccusationDeterministic(
  question: CaseAccusationQuestionV2,
  answer: string
): DeterministicAccusationResult {
  const trimmed = answer.normalize("NFC").trim();
  const { acceptedAnswers, requiredConcepts, rubric } = question.answerSpec;

  if (trimmed.length < 2) {
    return {
      verdict: "wrong",
      confidence: "high",
      matchedConceptCount: 0,
      totalConceptCount: requiredConcepts.length,
      negationBlocked: false,
      reason: "回答过短，缺少有效推理信息。"
    };
  }

  let anyNegationBlocked = false;

  // Evaluate requiredConcepts (AND of OR groups)
  let matchedConceptCount = 0;
  if (requiredConcepts.length > 0) {
    for (const group of requiredConcepts) {
      let groupMatched = false;
      for (const synonym of group) {
        const res = matchPhraseSafely(trimmed, synonym);
        if (res.matched) {
          groupMatched = true;
          break;
        }
        if (res.negationBlocked) {
          anyNegationBlocked = true;
        }
      }
      if (groupMatched) {
        matchedConceptCount += 1;
      }
    }

    if (matchedConceptCount === requiredConcepts.length) {
      return {
        verdict: "correct",
        confidence: "high",
        matchedConceptCount,
        totalConceptCount: requiredConcepts.length,
        negationBlocked: false,
        reason: "命中全部核心推理要点。"
      };
    }
  }

  // Evaluate acceptedAnswers (length-guarded)
  for (const accepted of acceptedAnswers) {
    const res = matchPhraseSafely(trimmed, accepted);
    if (res.matched) {
      return {
        verdict: "correct",
        confidence: "high",
        matchedAcceptedAnswer: accepted,
        matchedConceptCount,
        totalConceptCount: requiredConcepts.length,
        negationBlocked: false,
        reason: "回答与标准推理结论一致。"
      };
    }
    if (res.negationBlocked) {
      anyNegationBlocked = true;
    }
  }

  if (anyNegationBlocked) {
    return {
      verdict: "wrong",
      confidence: "high",
      matchedConceptCount,
      totalConceptCount: requiredConcepts.length,
      negationBlocked: true,
      reason: "回答否定了正确的关键推理结论。"
    };
  }

  if (requiredConcepts.length > 0 && matchedConceptCount > 0) {
    return {
      verdict: "partial",
      confidence: "low",
      matchedConceptCount,
      totalConceptCount: requiredConcepts.length,
      negationBlocked: false,
      reason: `方向接近，已触及 ${matchedConceptCount}/${requiredConcepts.length} 个关键要点，但仍不够完整。`
    };
  }

  // For substantive Chinese/English paraphrases, mark uncertain so Tier-2 fast LLM rubric can judge
  if (trimmed.length >= 4 && (rubric.trim().length > 0 || question.explanation.trim().length > 0)) {
    return {
      verdict: "uncertain",
      confidence: "low",
      matchedConceptCount,
      totalConceptCount: requiredConcepts.length,
      negationBlocked: false,
      reason: "需由语义评分标准进一步核对。"
    };
  }

  return {
    verdict: "wrong",
    confidence: "high",
    matchedConceptCount,
    totalConceptCount: requiredConcepts.length,
    negationBlocked: false,
    reason: "回答未能命中关键真相。"
  };
}

/**
 * Builds the Tier-2 semantic rubric prompt (for `glm-5.3-flash`) when deterministic grading is uncertain/partial.
 */
export function buildAccusationRubricPrompt(
  question: CaseAccusationQuestionV2,
  answer: string
): string {
  const conceptsBlock =
    question.answerSpec.requiredConcepts.length > 0
      ? question.answerSpec.requiredConcepts
          .map((group, idx) => `  要点 ${idx + 1}（满足任一即可）：${group.join(" / ")}`)
          .join("\n")
      : "  （无额外分组要点，以参考答案和评分标准为准）";

  return [
    "你是推理游戏的严格阅卷裁判，请仅依据以下标准判断玩家对最终指认问题的回答是否准确。",
    `【问题】${question.prompt}`,
    `【标准参考答案】${question.answerSpec.acceptedAnswers.join("；")}`,
    `【核心要点】\n${conceptsBlock}`,
    `【评分细则】${question.answerSpec.rubric || question.explanation}`,
    `【玩家回答】${answer.normalize("NFC").trim()}`,
    "【判分规则】",
    "1. 如果玩家回答明确否定了正确答案（如“不是XX”），必须判 wrong。",
    "2. 如果玩家用自己的话准确表达了核心要点，判 correct。",
    "3. 如果方向正确但遗漏了关键一环（如只说出两人共谋中的一人、或只说出结果未说明关键手法），判 partial，并给出不剧透答案的简短中文提示。",
    "4. 如果答非所问或判断错误，判 wrong，并给出简短中文反馈（绝不直接泄露标准答案）。",
    '请严格输出单个 JSON 对象：{"verdict":"correct"|"partial"|"wrong","feedback":"1-2句简短中文反馈"}'
  ].join("\n\n");
}

/**
 * Safely parses Tier-2 LLM rubric JSON output; defaults to conservative `wrong` on invalid output.
 */
export function parseAccusationRubricResponse(raw: string): RubricEvaluationParsed {
  try {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) {
      return { verdict: "wrong", feedback: "未能准确指向关键证据，请回到案卷继续核查。" };
    }
    const parsed = JSON.parse(raw.slice(start, end + 1)) as {
      verdict?: unknown;
      feedback?: unknown;
    };
    if (
      parsed.verdict === "correct" ||
      parsed.verdict === "partial" ||
      parsed.verdict === "wrong"
    ) {
      const feedback =
        typeof parsed.feedback === "string" && parsed.feedback.trim().length > 0
          ? parsed.feedback.trim().slice(0, 300)
          : parsed.verdict === "correct"
            ? "推理准确。"
            : parsed.verdict === "partial"
              ? "方向接近，但还缺少关键细节，请再补充完整。"
              : "这个推断与核心证据不符，请回到调查台重新梳理。";
      return { verdict: parsed.verdict, feedback };
    }
  } catch {
    // Fall through to safe conservative verdict
  }
  return { verdict: "wrong", feedback: "未能准确指向关键证据，请回到案卷继续核查。" };
}

function deriveFactDisplayTitle(
  fact: CasePackageV2["facts"][number],
  clueMap: Map<string, CasePackageV2["clues"][number]>
): string {
  for (const clueKey of fact.relatedClueKeys ?? []) {
    const clue = clueMap.get(clueKey);
    if (clue?.title.trim()) {
      return clue.title.trim();
    }
  }

  for (const clue of clueMap.values()) {
    if (clue.unlockRule.requiresFactKeys.includes(fact.key) && clue.title.trim()) {
      return clue.title.trim();
    }
  }

  const normalized = fact.text.normalize("NFC").trim();
  const firstClause = normalized.split(/[，。；：]/)[0]?.trim() ?? "";
  if (firstClause.length >= 4 && firstClause.length <= 24) {
    return firstClause;
  }
  if (normalized.length <= 24) {
    return normalized;
  }
  return `${normalized.slice(0, 22)}…`;
}

/**
 * Builds the `TruthRevealDto` from `casePkg.truth` and player discoveries.
 */
export function buildTruthReveal(
  casePkg: CasePackageV2,
  discoveredClues: Set<string>,
  discoveredFacts: Set<string>,
  discoveredContradictions: Set<string>
): TruthRevealDto {
  const clueMap = new Map(casePkg.clues.map((c) => [c.key, c]));
  const contraMap = new Map(casePkg.contradictions.map((c) => [c.key, c]));
  const factMap = new Map(casePkg.facts.map((f) => [f.key, f]));

  const decisiveEvidence = casePkg.truth.decisiveEvidenceKeys.map((key) => {
    const clue = clueMap.get(key);
    if (clue) {
      return {
        key: clue.key,
        title: clue.title,
        text: clue.text,
        discoveredByPlayer: discoveredClues.has(clue.key)
      };
    }
    const contra = contraMap.get(key);
    if (contra) {
      return {
        key: contra.key,
        title: contra.title,
        text: contra.description || contra.title,
        discoveredByPlayer: discoveredContradictions.has(contra.key)
      };
    }
    const fact = factMap.get(key);
    if (fact) {
      return {
        key: fact.key,
        title: deriveFactDisplayTitle(fact, clueMap),
        text: fact.text,
        discoveredByPlayer: discoveredFacts.has(fact.key)
      };
    }
    return {
      key,
      title: key,
      text: key,
      discoveredByPlayer: false
    };
  });

  return {
    culpritKind: casePkg.truth.culpritKind,
    culpritAgentKey: casePkg.truth.culpritAgentKey,
    culpritName: casePkg.truth.culpritEntityName,
    motive: casePkg.truth.motive,
    method: casePkg.truth.method,
    decisiveEvidence
  };
}

/**
 * Builds the full Post-Case Deduction Graph Recap (`CaseRecapDto`).
 */
export function buildCaseRecap(
  casePkg: CasePackageV2,
  discoveries: CaseRecapDiscoveriesInput,
  stats: CaseRecapStatsInput
): CaseRecapDto {
  const discoveredClues = new Set(discoveries.discoveredClueKeys);
  const discoveredFacts = new Set(discoveries.discoveredFactKeys);
  const discoveredContradictions = new Set(discoveries.discoveredContradictionKeys);

  const truth = buildTruthReveal(
    casePkg,
    discoveredClues,
    discoveredFacts,
    discoveredContradictions
  );

  const clueMap = new Map(casePkg.clues.map((c) => [c.key, c]));
  const contraMap = new Map(casePkg.contradictions.map((c) => [c.key, c]));
  const factMap = new Map(casePkg.facts.map((f) => [f.key, f]));

  // Build ordered deduction chain from decisive evidence + key contradictions + supporting question clues
  const seenKeys = new Set<string>();
  const chainItems: Array<{
    entityType: "clue" | "fact" | "contradiction";
    key: string;
    title: string;
    text: string;
    discoveredByPlayer: boolean;
  }> = [];

  const pushKey = (key: string) => {
    if (seenKeys.has(key)) return;
    const clue = clueMap.get(key);
    if (clue) {
      seenKeys.add(key);
      chainItems.push({
        entityType: "clue",
        key: clue.key,
        title: clue.title,
        text: clue.text,
        discoveredByPlayer: discoveredClues.has(clue.key)
      });
      return;
    }
    const contra = contraMap.get(key);
    if (contra) {
      seenKeys.add(key);
      chainItems.push({
        entityType: "contradiction",
        key: contra.key,
        title: contra.title,
        text: contra.description || contra.title,
        discoveredByPlayer: discoveredContradictions.has(contra.key)
      });
      return;
    }
    const fact = factMap.get(key);
    if (fact && fact.visibility !== "private") {
      seenKeys.add(key);
      chainItems.push({
        entityType: "fact",
        key: fact.key,
        title: deriveFactDisplayTitle(fact, clueMap),
        text: fact.text,
        discoveredByPlayer: discoveredFacts.has(fact.key)
      });
    }
  };

  for (const key of casePkg.truth.decisiveEvidenceKeys) {
    pushKey(key);
  }
  for (const contra of casePkg.contradictions) {
    pushKey(contra.key);
  }
  for (const q of casePkg.accusationQuestions) {
    for (const ck of q.answerSpec.supportingClueKeys) pushKey(ck);
    for (const fk of q.answerSpec.supportingFactKeys) pushKey(fk);
  }

  const deductionChain = chainItems.map((item, idx) => ({
    step: idx + 1,
    ...item
  }));

  const missedClues: DiscoveredClueSummary[] = [...casePkg.clues]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .filter((c) => !discoveredClues.has(c.key))
    .map((c) => ({
      key: c.key,
      title: c.title,
      text: c.text,
      tag: c.tag,
      sourceLabel: c.sourceLabel
    }));

  const questionExplanations = [...casePkg.accusationQuestions]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((q) => ({
      questionKey: q.key,
      prompt: q.prompt,
      explanation: q.explanation
    }));

  return {
    saveId: stats.saveId,
    caseTitle: casePkg.manifest.title,
    solvedAt: stats.solvedAt,
    stats: {
      totalTurns: stats.totalTurns,
      discoveredClues: casePkg.clues.filter((c) => discoveredClues.has(c.key)).length,
      totalClues: casePkg.clues.length,
      discoveredFacts: casePkg.facts.filter((f) => discoveredFacts.has(f.key)).length,
      discoveredContradictions: casePkg.contradictions.filter((c) =>
        discoveredContradictions.has(c.key)
      ).length,
      accusationAttempts: stats.accusationAttempts
    },
    truth,
    deductionChain,
    missedClues,
    questionExplanations
  };
}
