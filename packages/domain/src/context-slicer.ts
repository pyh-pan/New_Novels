import type {
  CaseAgentV2,
  CaseFactV2,
  CasePackageV2,
  ClueTag,
  Mood,
  PressureProfile,
  RevealMode
} from "@new-novels/contracts";

/**
 * Constructionally isolated view of a case and character sent to the LLM.
 * By design, this structure NEVER contains `truth`, `private` facts,
 * un-unlocked `unlocked` facts, `currentAct.lockedFactKeys`, `revealRules`,
 * or `agent.guardrailSecrets`.
 */
export interface AgentContextSlice {
  caseTitle: string;
  era: string;
  setting: string;
  casePremise: string;
  toneRules: string[];
  currentAct: {
    key: string;
    title: string;
    summary: string;
  };
  agent: {
    key: string;
    type: CaseAgentV2["type"];
    name: string;
    publicRole: string;
    aliases: string[];
    promptVersion: string;
    lieStrategy: string[];
    personality: CaseAgentV2["personality"];
    styleAnchors: string[];
    publicBackground: string[];
    coverStory: string[];
    deflectionDirectives: string[];
    moodDirective: string;
  };
  mood: Mood;
  pressureLevel: number;
  askedTopics: string[];
  publicFacts: Array<{ key: string; text: string }>;
  discoveredFacts: Array<{ key: string; text: string }>;
  newlyUnlockedFacts: Array<{ key: string; text: string; revealMode: RevealMode }>;
  discoveredClues: Array<{
    key: string;
    title: string;
    text: string;
    tag: ClueTag;
    sourceLabel: string;
  }>;
  relationships: Array<{
    toAgentKey: string;
    toAgentName: string;
    attitude: string;
    summary: string;
    knownFacts: Array<{ key: string; text: string }>;
  }>;
  hintDirectives: string[];
  sanitizedHistory: Array<{ role: "user" | "assistant"; content: string }>;
}

export interface BuildAgentContextSliceInput {
  casePkg: CasePackageV2;
  agentKey: string;
  currentActKey: string;
  discoveredFactKeys: Set<string>;
  discoveredClueKeys: Set<string>;
  newlyUnlockedFacts: Array<{ fact: CaseFactV2; revealMode: RevealMode }>;
  session: {
    pressureLevel: number;
    mood: Mood;
    askedTopics: string[];
  };
  sanitizedHistory: Array<{ role: "user" | "assistant"; content: string }>;
  hintDirectives?: string[];
}

export function computeMood(pressureLevel: number, profile: PressureProfile): Mood {
  if (pressureLevel >= profile.thresholds.cornered) {
    return "cornered";
  }
  if (pressureLevel >= profile.thresholds.guarded) {
    return "guarded";
  }
  return "calm";
}

function isFactAllowedInSlice(
  fact: CaseFactV2,
  lockedFactKeys: Set<string>,
  discoveredFactKeys: Set<string>,
  newlyUnlockedKeys: Set<string>
): boolean {
  if (fact.visibility === "truth" || fact.visibility === "private") {
    return false;
  }
  if (lockedFactKeys.has(fact.key)) {
    return false;
  }
  if (fact.visibility === "public") {
    return true;
  }
  return discoveredFactKeys.has(fact.key) || newlyUnlockedKeys.has(fact.key);
}

/**
 * Builds a constructionally isolated context slice for LLM generation.
 * Physically omits `casePkg.truth`, `private` facts, un-unlocked `unlocked` facts,
 * `currentAct.lockedFactKeys`, `revealRules`, and `agent.guardrailSecrets`.
 */
export function buildAgentContextSlice(input: BuildAgentContextSliceInput): AgentContextSlice {
  const { casePkg, agentKey, currentActKey } = input;
  const agent = casePkg.agents.find((a) => a.key === agentKey);
  if (!agent) {
    throw new Error(`Agent "${agentKey}" not found in case "${casePkg.manifest.slug}"`);
  }

  const currentAct = casePkg.acts.find((a) => a.key === currentActKey);
  if (!currentAct) {
    throw new Error(`Act "${currentActKey}" not found in case "${casePkg.manifest.slug}"`);
  }

  const lockedFactKeys = new Set(currentAct.lockedFactKeys);
  const factByKey = new Map(casePkg.facts.map((f) => [f.key, f]));
  const agentNameByKey = new Map(casePkg.agents.map((a) => [a.key, a.name]));

  // Only include newlyUnlockedFacts that strictly pass visibility & act-lock boundaries
  const safeNewlyUnlocked: Array<{ key: string; text: string; revealMode: RevealMode }> = [];
  const newlyUnlockedKeySet = new Set<string>();
  for (const item of input.newlyUnlockedFacts) {
    const canonical = factByKey.get(item.fact.key) ?? item.fact;
    if (canonical.visibility !== "unlocked" && canonical.visibility !== "public") {
      continue;
    }
    if (lockedFactKeys.has(canonical.key)) {
      continue;
    }
    if (newlyUnlockedKeySet.has(canonical.key)) {
      continue;
    }
    newlyUnlockedKeySet.add(canonical.key);
    safeNewlyUnlocked.push({
      key: canonical.key,
      text: canonical.text,
      revealMode: item.revealMode
    });
  }

  const publicFacts: Array<{ key: string; text: string }> = [];
  const discoveredFacts: Array<{ key: string; text: string }> = [];

  for (const fact of casePkg.facts) {
    if (fact.visibility === "truth" || fact.visibility === "private") {
      continue;
    }
    if (lockedFactKeys.has(fact.key)) {
      continue;
    }
    if (fact.visibility === "public") {
      publicFacts.push({ key: fact.key, text: fact.text });
    } else if (
      fact.visibility === "unlocked" &&
      input.discoveredFactKeys.has(fact.key) &&
      !newlyUnlockedKeySet.has(fact.key)
    ) {
      discoveredFacts.push({ key: fact.key, text: fact.text });
    }
  }

  const discoveredClues = casePkg.clues
    .filter((c) => input.discoveredClueKeys.has(c.key))
    .map((c) => ({
      key: c.key,
      title: c.title,
      text: c.text,
      tag: c.tag,
      sourceLabel: c.sourceLabel
    }));

  // Filter relationships: only outgoing from this agent, and only facts allowed in slice
  const relationships = casePkg.relationships
    .filter((rel) => rel.fromAgentKey === agentKey)
    .map((rel) => {
      const knownFacts = rel.knownFactKeysAboutOther
        .map((fk) => factByKey.get(fk))
        .filter((f): f is CaseFactV2 => {
          if (!f) return false;
          return isFactAllowedInSlice(
            f,
            lockedFactKeys,
            input.discoveredFactKeys,
            newlyUnlockedKeySet
          );
        })
        .map((f) => ({ key: f.key, text: f.text }));

      return {
        toAgentKey: rel.toAgentKey,
        toAgentName: agentNameByKey.get(rel.toAgentKey) ?? rel.toAgentKey,
        attitude: rel.attitude,
        summary: rel.summary,
        knownFacts
      };
    });

  const effectiveMood = input.session.mood ?? computeMood(input.session.pressureLevel, agent.pressureProfile);

  return {
    caseTitle: casePkg.manifest.title,
    era: casePkg.globalContext.era,
    setting: casePkg.globalContext.setting,
    casePremise: casePkg.globalContext.casePremise,
    toneRules: [...casePkg.globalContext.toneRules],
    currentAct: {
      key: currentAct.key,
      title: currentAct.title,
      summary: currentAct.summary
    },
    agent: {
      key: agent.key,
      type: agent.type,
      name: agent.name,
      publicRole: agent.publicRole,
      aliases: [...agent.aliases],
      promptVersion: agent.promptVersion,
      lieStrategy: [...agent.lieStrategy],
      personality: {
        speechStyle: agent.personality.speechStyle,
        emotionalBaseline: agent.personality.emotionalBaseline,
        stressResponse: agent.personality.stressResponse,
        evasiveHabits: [...agent.personality.evasiveHabits]
      },
      styleAnchors: [...agent.styleAnchors],
      publicBackground: [...agent.publicBackground],
      coverStory: [...agent.coverStory],
      deflectionDirectives: [...agent.deflectionDirectives],
      moodDirective: agent.emotionalArc[effectiveMood]
    },
    mood: effectiveMood,
    pressureLevel: input.session.pressureLevel,
    askedTopics: [...input.session.askedTopics],
    publicFacts,
    discoveredFacts,
    newlyUnlockedFacts: safeNewlyUnlocked,
    discoveredClues,
    relationships,
    hintDirectives: [...(input.hintDirectives ?? [])],
    sanitizedHistory: input.sanitizedHistory.map((h) => ({
      role: h.role,
      content: h.content
    }))
  };
}

const MOOD_LABELS: Record<Mood, string> = {
  calm: "镇定",
  guarded: "警惕",
  cornered: "动摇"
};

const REVEAL_MODE_LABELS: Record<RevealMode, string> = {
  direct: "直接明确地向调查者说出这条事实",
  reluctant: "在压力下勉强松口，带着犹豫或辩解承认这条事实",
  evasive: "侧面带出这条事实，语气闪躲、试图淡化其严重性",
  partial: "只透露其中与当前问题直接相关的部分细节，留有余地"
};

function formatBullets(items: string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

/**
 * Generates a rich Chinese roleplay system prompt from an isolated `AgentContextSlice`.
 * Never requests JSON output; asks for 1–3 concise natural in-character Chinese paragraphs.
 */
export function buildAgentSystemPrompt(slice: AgentContextSlice): string {
  const sections: string[] = [];

  if (slice.agent.type === "general") {
    sections.push(
      `你是推理案件《${slice.caseTitle}》中的「${slice.agent.name}」（${slice.agent.publicRole}）。你的职责是以克制、客观的案卷整理口吻，帮助侦探梳理当前已确认的公开信息、已发现线索与疑点，但绝不能替玩家做出最终定罪，也绝不能编造或提前剧透未查明的真相。`
    );
  } else {
    sections.push(
      `你正在扮演推理案件《${slice.caseTitle}》中的人物「${slice.agent.name}」（身份：${slice.agent.publicRole}）。请完全沉浸在角色第一人称视角中回答侦探的提问，绝不跳出角色。`
    );
  }

  sections.push(
    [
      "【案件背景】",
      slice.era ? `时代：${slice.era}` : "",
      `地点与氛围：${slice.setting}`,
      `案情前提：${slice.casePremise}`,
      `当前阶段：${slice.currentAct.title}${slice.currentAct.summary ? `——${slice.currentAct.summary}` : ""}`
    ]
      .filter(Boolean)
      .join("\n")
  );

  sections.push(
    [
      "【人物性格与当前状态】",
      `说话风格：${slice.agent.personality.speechStyle}`,
      `常态情绪：${slice.agent.personality.emotionalBaseline}`,
      `受压反应：${slice.agent.personality.stressResponse}`,
      `当前情绪状态：${MOOD_LABELS[slice.mood]}（状态指引：${slice.agent.moodDirective}）`,
      slice.agent.personality.evasiveHabits.length > 0
        ? `回避习惯：\n${formatBullets(slice.agent.personality.evasiveHabits)}`
        : "",
      slice.agent.styleAnchors.length > 0
        ? `语气参考句（可吸收口吻，不必照抄）：\n${formatBullets(slice.agent.styleAnchors)}`
        : ""
    ]
      .filter(Boolean)
      .join("\n")
  );

  if (
    slice.agent.publicBackground.length > 0 ||
    slice.agent.coverStory.length > 0 ||
    slice.agent.deflectionDirectives.length > 0
  ) {
    const personaLines = ["【你的立场与陈述口径】"];
    if (slice.agent.publicBackground.length > 0) {
      personaLines.push("公开背景：", formatBullets(slice.agent.publicBackground));
    }
    if (slice.agent.coverStory.length > 0) {
      personaLines.push("你坚持的说法：", formatBullets(slice.agent.coverStory));
    }
    if (slice.agent.deflectionDirectives.length > 0) {
      personaLines.push("遇到敏感追问时的应对方式：", formatBullets(slice.agent.deflectionDirectives));
    }
    sections.push(personaLines.join("\n"));
  }

  if (slice.publicFacts.length > 0) {
    sections.push(
      `【本案已公开事实】\n${formatBullets(slice.publicFacts.map((f) => f.text))}`
    );
  }

  if (slice.discoveredFacts.length > 0) {
    sections.push(
      `【调查中已确认的事实】\n${formatBullets(slice.discoveredFacts.map((f) => f.text))}`
    );
  }

  if (slice.newlyUnlockedFacts.length > 0) {
    const unlockLines = slice.newlyUnlockedFacts.map(
      (f) => `- ${f.text}（表达要求：${REVEAL_MODE_LABELS[f.revealMode]}）`
    );
    sections.push(
      `【本回合可自然透露的新信息】\n请结合玩家的问题，在自然对话中按要求带出以下信息：\n${unlockLines.join("\n")}`
    );
  }

  if (slice.discoveredClues.length > 0) {
    const clueLines = slice.discoveredClues.map(
      (c) => `- ${c.title}（${c.sourceLabel}）：${c.text}`
    );
    sections.push(`【玩家已掌握的线索】\n${clueLines.join("\n")}`);
  }

  if (slice.relationships.length > 0) {
    const relLines = slice.relationships.map((rel) => {
      const factNote =
        rel.knownFacts.length > 0
          ? `；相关已知事实：${rel.knownFacts.map((f) => f.text).join(" / ")}`
          : "";
      return `- 对「${rel.toAgentName}」的态度：${rel.attitude}${rel.summary ? `（${rel.summary}）` : ""}${factNote}`;
    });
    sections.push(`【人际态度】\n${relLines.join("\n")}`);
  }

  if (slice.hintDirectives.length > 0) {
    sections.push(
      `【非剧透调查方向指引（仅在玩家询问下一步该查什么或陷入停滞时自然提醒）】\n${formatBullets(slice.hintDirectives)}`
    );
  }

  const outputRules = [
    "【表达与边界要求】",
    "- 直接用自然的中文角色对白回复，长度控制在 1 至 3 个简短段落。",
    "- 严禁输出 JSON、代码块、字段名、编号规则列表或任何系统/AI 元信息。",
    "- 严禁编造案卷中不存在的新证物、新目击者、新书信或新时间线；超出你所知范围的问题，请以角色口吻自然表示不知情、回避或指出目前证据不足。",
    "- 严禁提前替玩家宣布最终凶手或完整作案定论。",
    ...slice.toneRules.map((rule) => `- ${rule}`)
  ];
  sections.push(outputRules.join("\n"));

  return sections.join("\n\n");
}
