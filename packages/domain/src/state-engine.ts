import type {
  CaseAgentV2,
  CaseClueV2,
  CaseFactV2,
  CasePackageV2,
  CaseSceneV2,
  DiscoveredClueSummary,
  DiscoveredContradictionSummary,
  DiscoveredFactSummary,
  Mood,
  PublicAgentCard,
  PublicSceneCard,
  RevealMode
} from "@new-novels/contracts";
import { computeMood } from "./context-slicer";

export interface PlayerProgressState {
  currentActKey: string;
  unlockedActKeys: string[];
  unlockedChapterKeys: string[];
  discoveredClueKeys: string[];
  discoveredFactKeys: string[];
  discoveredContradictionKeys: string[];
  interactedAgentKeys: string[];
  sceneInteractionKeys: string[];
}

export interface AgentSessionState {
  agentKey: string;
  pressureLevel: number;
  mood: Mood;
  askedTopics: string[];
  triggeredPressureRules: string[];
}

export interface SemanticTurnMatches {
  matchedTopics?: string[];
  matchedClueKeys?: string[];
  matchedFactKeys?: string[];
  matchedPressureRuleIds?: string[];
}

export interface ActUnlockResult {
  gateKey: string;
  fromActKey: string;
  toActKey: string;
  unlockNarrative: string;
  unlockedChapterKeys: string[];
  newlyAvailableAgents: PublicAgentCard[];
  newlyAvailableScenes: PublicSceneCard[];
}

export interface PreEvaluateTurnInput {
  casePkg: CasePackageV2;
  agentKey: string;
  userMessage: string;
  state: PlayerProgressState;
  session: AgentSessionState;
  semanticMatches?: SemanticTurnMatches;
}

export interface PreEvaluateTurnResult {
  nextState: PlayerProgressState;
  nextSession: AgentSessionState;
  addedClues: DiscoveredClueSummary[];
  addedFacts: DiscoveredFactSummary[];
  addedContradictions: DiscoveredContradictionSummary[];
  newlyUnlockedFacts: Array<{ fact: CaseFactV2; revealMode: RevealMode }>;
  triggeredPressureRules: Array<{ id: string; delta: number; reason: string }>;
  matchedTopics: string[];
  actUnlocked: ActUnlockResult | null;
}

export interface EvaluateSceneInspectInput {
  casePkg: CasePackageV2;
  sceneKey: string;
  objectId: string;
  state: PlayerProgressState;
}

export interface EvaluateSceneInspectResult {
  sceneKey: string;
  objectId: string;
  objectName: string;
  description: string;
  alreadyInspected: boolean;
  sceneInteractionKey: string;
  nextState: PlayerProgressState;
  addedClues: DiscoveredClueSummary[];
  addedFacts: DiscoveredFactSummary[];
  addedContradictions: DiscoveredContradictionSummary[];
  actUnlocked: ActUnlockResult | null;
}

function normalizeText(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

function compactWhitespace(value: string): string {
  return normalizeText(value).replace(/\s+/g, "");
}

/**
 * Deterministic lexical topic matcher.
 * Matches direct substring, whitespace-collapsed substring, multi-token presence,
 * or semantic topic matches passed from optional Tier-2 matcher.
 */
export function matchTopicsInMessage(
  userMessage: string,
  topics: string[],
  semanticTopics?: Set<string>
): string[] {
  const normMsg = normalizeText(userMessage);
  const compactMsg = compactWhitespace(userMessage);
  const hits: string[] = [];

  for (const topic of topics) {
    const trimmed = topic.trim();
    if (!trimmed) continue;
    const normTopic = normalizeText(trimmed);
    const compactTopic = compactWhitespace(trimmed);

    if (semanticTopics && (semanticTopics.has(normTopic) || semanticTopics.has(trimmed))) {
      hits.push(trimmed);
      continue;
    }

    if (normMsg.includes(normTopic) || (compactTopic.length >= 2 && compactMsg.includes(compactTopic))) {
      hits.push(trimmed);
      continue;
    }

    // For multi-word topics (e.g. "Mary 的手", "Noah Truscott"), match when all meaningful tokens appear
    const tokens = normTopic.split(/\s+/).filter((t) => t.length >= 2);
    if (tokens.length >= 2 && tokens.every((tok) => normMsg.includes(tok))) {
      hits.push(trimmed);
    }
  }

  return hits;
}

export function isClueActLocked(
  casePkg: CasePackageV2,
  clue: CaseClueV2,
  lockedFactKeys: Set<string>
): boolean {
  if (lockedFactKeys.size === 0) return false;
  const linkedUnlockedFacts = casePkg.facts.filter(
    (f) => f.visibility === "unlocked" && f.relatedClueKeys.includes(clue.key)
  );
  if (linkedUnlockedFacts.length === 0) return false;
  return linkedUnlockedFacts.every((f) => lockedFactKeys.has(f.key));
}

export function matchesSceneInteractionRequirement(
  requirement: string,
  sceneInteractions: Set<string>,
  casePkg: CasePackageV2
): boolean {
  if (sceneInteractions.has(requirement)) {
    return true;
  }

  const sepIdx = requirement.indexOf(":");
  if (sepIdx === -1) {
    // Scene-level requirement (e.g. "scene-baker-street"): satisfied if any object in that scene was inspected
    const prefix = `${requirement}:`;
    for (const key of sceneInteractions) {
      if (key === requirement || key.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  const sceneKey = requirement.slice(0, sepIdx);
  const targetRef = requirement.slice(sepIdx + 1);
  const scene = casePkg.scenes.find((s) => s.key === sceneKey);
  if (!scene) return false;

  const obj = scene.interactableObjects.find((o) => o.id === targetRef || o.name === targetRef);
  if (!obj) return false;

  return (
    sceneInteractions.has(`${scene.key}:${obj.name}`) ||
    sceneInteractions.has(`${scene.key}:${obj.id}`)
  );
}

export function toClueSummary(clue: CaseClueV2): DiscoveredClueSummary {
  return {
    key: clue.key,
    title: clue.title,
    text: clue.text,
    tag: clue.tag,
    sourceLabel: clue.sourceLabel
  };
}

export function toPublicAgentCard(agent: CaseAgentV2, mood: Mood = "calm"): PublicAgentCard {
  return {
    key: agent.key,
    type: agent.type,
    name: agent.name,
    publicRole: agent.publicRole,
    aliases: [...agent.aliases],
    mood,
    avatarBlobId: null
  };
}

export function toPublicSceneCard(
  scene: CaseSceneV2,
  sceneInteractions: Set<string>
): PublicSceneCard {
  return {
    key: scene.key,
    actKey: scene.actKey,
    title: scene.title,
    location: scene.location,
    ambientText: scene.ambientText,
    illustrationBlobId: scene.illustrationBlobId ?? null,
    objects: scene.interactableObjects.map((obj) => ({
      id: obj.id,
      name: obj.name,
      inspected:
        sceneInteractions.has(`${scene.key}:${obj.name}`) ||
        sceneInteractions.has(`${scene.key}:${obj.id}`)
    }))
  };
}

export function buildPublicAgentCards(
  casePkg: CasePackageV2,
  actKey: string,
  sessionsByAgentKey?: ReadonlyMap<string, { mood: Mood }>
): PublicAgentCard[] {
  const act = casePkg.acts.find((a) => a.key === actKey);
  if (!act) return [];
  const availableSet = new Set(act.availableAgentKeys);
  return casePkg.agents
    .filter((a) => availableSet.has(a.key))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((a) => {
      const mood = sessionsByAgentKey?.get(a.key)?.mood ?? computeMood(a.pressureProfile.baseline, a.pressureProfile);
      return toPublicAgentCard(a, mood);
    });
}

export function buildPublicSceneCards(
  casePkg: CasePackageV2,
  unlockedActKeys: Iterable<string>,
  sceneInteractionKeys: Iterable<string>
): PublicSceneCard[] {
  const actSet = new Set(unlockedActKeys);
  const interactions = new Set(sceneInteractionKeys);
  return casePkg.scenes
    .filter((s) => actSet.has(s.actKey))
    .map((s) => toPublicSceneCard(s, interactions));
}

export function createInitialAgentSession(
  casePkg: CasePackageV2,
  agentKey: string
): AgentSessionState {
  const agent = casePkg.agents.find((a) => a.key === agentKey);
  if (!agent) {
    throw new Error(`Agent "${agentKey}" not found in case "${casePkg.manifest.slug}"`);
  }
  const pressureLevel = agent.pressureProfile.baseline;
  return {
    agentKey: agent.key,
    pressureLevel,
    mood: computeMood(pressureLevel, agent.pressureProfile),
    askedTopics: [],
    triggeredPressureRules: []
  };
}

export function createInitialPlayerState(casePkg: CasePackageV2): PlayerProgressState {
  const entryAct = casePkg.acts.find((a) => a.key === casePkg.manifest.entryActKey);
  if (!entryAct) {
    throw new Error(`Entry act "${casePkg.manifest.entryActKey}" not found`);
  }
  const lockedFacts = new Set(entryAct.lockedFactKeys);

  const unlockedChapterKeys = Array.from(
    new Set([
      casePkg.manifest.entryChapterKey,
      ...casePkg.chapters.filter((ch) => ch.availableFromStart).map((ch) => ch.key)
    ])
  );
  const unlockedChapterSet = new Set(unlockedChapterKeys);

  const discoveredFactKeys = casePkg.facts
    .filter((f) => f.visibility === "public" && !lockedFacts.has(f.key))
    .map((f) => f.key);
  const discoveredFactSet = new Set(discoveredFactKeys);

  const discoveredClueKeys: string[] = [];
  const discoveredClueSet = new Set<string>();
  for (const clue of casePkg.clues) {
    if (clue.unlockRule.trigger !== "story") continue;
    if (clue.unlockRule.chapterKey && !unlockedChapterSet.has(clue.unlockRule.chapterKey)) continue;
    if (isClueActLocked(casePkg, clue, lockedFacts)) continue;
    if (clue.unlockRule.requiresFactKeys.every((fk) => discoveredFactSet.has(fk))) {
      discoveredClueKeys.push(clue.key);
      discoveredClueSet.add(clue.key);
    }
  }

  const discoveredContradictionKeys: string[] = [];
  for (const contra of casePkg.contradictions) {
    if (contra.factKeys.every((fk) => discoveredFactSet.has(fk))) {
      discoveredContradictionKeys.push(contra.key);
    }
  }

  return {
    currentActKey: entryAct.key,
    unlockedActKeys: [entryAct.key],
    unlockedChapterKeys,
    discoveredClueKeys,
    discoveredFactKeys,
    discoveredContradictionKeys,
    interactedAgentKeys: [],
    sceneInteractionKeys: []
  };
}

function autoUnlockSystemCluesAndContradictions(
  casePkg: CasePackageV2,
  lockedFacts: Set<string>,
  discoveredClues: Set<string>,
  discoveredFacts: Set<string>,
  discoveredContradictions: Set<string>,
  addedClues: DiscoveredClueSummary[],
  addedContradictions: DiscoveredContradictionSummary[]
): boolean {
  let changed = false;

  // Auto-unlock system clues when prerequisites are met
  for (const clue of casePkg.clues) {
    if (clue.unlockRule.trigger !== "system") continue;
    if (discoveredClues.has(clue.key)) continue;
    if (isClueActLocked(casePkg, clue, lockedFacts)) continue;
    const hasPrereqs =
      clue.unlockRule.requiresFactKeys.length > 0 || clue.unlockRule.requiresClueKeys.length > 0;
    if (!hasPrereqs) continue;
    const factsOk = clue.unlockRule.requiresFactKeys.every((fk) => discoveredFacts.has(fk));
    const cluesOk = clue.unlockRule.requiresClueKeys.every((ck) => discoveredClues.has(ck));
    if (factsOk && cluesOk) {
      discoveredClues.add(clue.key);
      addedClues.push(toClueSummary(clue));
      changed = true;
    }
  }

  // Auto-detect contradictions when ALL constituent facts are discovered (never truth/private)
  const factByKey = new Map(casePkg.facts.map((f) => [f.key, f]));
  for (const contra of casePkg.contradictions) {
    if (discoveredContradictions.has(contra.key)) continue;
    const allDiscovered = contra.factKeys.every((fk) => {
      const f = factByKey.get(fk);
      if (!f || f.visibility === "truth" || f.visibility === "private") return false;
      return discoveredFacts.has(fk);
    });
    if (allDiscovered) {
      discoveredContradictions.add(contra.key);
      addedContradictions.push({
        key: contra.key,
        title: contra.title,
        description: contra.description,
        factKeys: [...contra.factKeys]
      });
      changed = true;
    }
  }

  return changed;
}

function evaluateOutgoingActGates(
  casePkg: CasePackageV2,
  currentActKey: string,
  unlockedActKeys: Set<string>,
  unlockedChapterKeys: Set<string>,
  discoveredClues: Set<string>,
  discoveredFacts: Set<string>,
  discoveredContradictions: Set<string>,
  interactedAgents: Set<string>,
  sceneInteractions: Set<string>,
  addedClues: DiscoveredClueSummary[],
  addedFacts: DiscoveredFactSummary[]
): ActUnlockResult | null {
  const prevAct = casePkg.acts.find((a) => a.key === currentActKey);
  if (!prevAct) return null;

  const candidateGates = casePkg.actGates.filter(
    (g) => g.fromActKey === currentActKey && !unlockedActKeys.has(g.toActKey)
  );

  for (const gate of candidateGates) {
    const cluesOk = gate.requiredClueKeys.every((k) => discoveredClues.has(k));
    if (!cluesOk) continue;
    const factsOk = gate.requiredFactKeys.every((k) => discoveredFacts.has(k));
    if (!factsOk) continue;
    const contrasOk = gate.requiredContradictionKeys.every((k) => discoveredContradictions.has(k));
    if (!contrasOk) continue;
    const npcsOk = gate.requiredNpcInteractions.every((k) => interactedAgents.has(k));
    if (!npcsOk) continue;
    const scenesOk = gate.requiredSceneInteractions.every((req) =>
      matchesSceneInteractionRequirement(req, sceneInteractions, casePkg)
    );
    if (!scenesOk) continue;

    const nextAct = casePkg.acts.find((a) => a.key === gate.toActKey);
    if (!nextAct) continue;

    unlockedActKeys.add(nextAct.key);
    const nextLockedFacts = new Set(nextAct.lockedFactKeys);

    // Unlock newly unblocked public facts
    for (const fact of casePkg.facts) {
      if (fact.visibility === "public" && !nextLockedFacts.has(fact.key) && !discoveredFacts.has(fact.key)) {
        discoveredFacts.add(fact.key);
        addedFacts.push({ key: fact.key, text: fact.text });
      }
    }

    // Unlock chapters tied to nextAct or gate.unlockChapterKey
    const newlyUnlockedChapters: string[] = [];
    for (const ch of casePkg.chapters) {
      const shouldUnlock =
        ch.unlockActKey === nextAct.key ||
        (gate.unlockChapterKey !== null && ch.key === gate.unlockChapterKey);
      if (shouldUnlock && !unlockedChapterKeys.has(ch.key)) {
        unlockedChapterKeys.add(ch.key);
        newlyUnlockedChapters.push(ch.key);
      }
    }

    // Auto-unlock story clues attached to newly unlocked chapters
    if (newlyUnlockedChapters.length > 0) {
      const newlyUnlockedChapterSet = new Set(newlyUnlockedChapters);
      for (const clue of casePkg.clues) {
        if (clue.unlockRule.trigger !== "story") continue;
        if (discoveredClues.has(clue.key)) continue;
        if (!clue.unlockRule.chapterKey || !newlyUnlockedChapterSet.has(clue.unlockRule.chapterKey)) {
          continue;
        }
        if (isClueActLocked(casePkg, clue, nextLockedFacts)) continue;
        if (clue.unlockRule.requiresFactKeys.every((fk) => discoveredFacts.has(fk))) {
          discoveredClues.add(clue.key);
          addedClues.push(toClueSummary(clue));
        }
      }
    }

    const prevAgentSet = new Set(prevAct.availableAgentKeys);
    const newlyAvailableAgents = casePkg.agents
      .filter((a) => nextAct.availableAgentKeys.includes(a.key) && !prevAgentSet.has(a.key))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((a) => toPublicAgentCard(a, computeMood(a.pressureProfile.baseline, a.pressureProfile)));

    const newlyAvailableScenes = casePkg.scenes
      .filter((s) => s.actKey === nextAct.key)
      .map((s) => toPublicSceneCard(s, sceneInteractions));

    return {
      gateKey: gate.key,
      fromActKey: gate.fromActKey,
      toActKey: gate.toActKey,
      unlockNarrative: gate.unlockNarrative,
      unlockedChapterKeys: newlyUnlockedChapters,
      newlyAvailableAgents,
      newlyAvailableScenes
    };
  }

  return null;
}

/**
 * 0ms deterministic turn pre-evaluation.
 * Evaluates lexical + optional semantic matches against agent-response clues,
 * pressureProfile.increaseRules (deduped), agent revealRules, auto-contradictions,
 * and outgoing actGates.
 */
export function preEvaluateTurn(input: PreEvaluateTurnInput): PreEvaluateTurnResult {
  const { casePkg, agentKey, userMessage, state, session, semanticMatches } = input;
  const agent = casePkg.agents.find((a) => a.key === agentKey);
  if (!agent) {
    throw new Error(`Agent "${agentKey}" not found in case "${casePkg.manifest.slug}"`);
  }

  const currentAct = casePkg.acts.find((a) => a.key === state.currentActKey);
  if (!currentAct) {
    throw new Error(`Current act "${state.currentActKey}" not found in case "${casePkg.manifest.slug}"`);
  }

  const factByKey = new Map(casePkg.facts.map((f) => [f.key, f]));
  const lockedFacts = new Set(currentAct.lockedFactKeys);

  const unlockedActKeys = new Set(state.unlockedActKeys);
  unlockedActKeys.add(state.currentActKey);
  const unlockedChapterKeys = new Set(state.unlockedChapterKeys);
  const discoveredClues = new Set(state.discoveredClueKeys);
  const discoveredFacts = new Set(state.discoveredFactKeys);
  const discoveredContradictions = new Set(state.discoveredContradictionKeys);
  const interactedAgents = new Set(state.interactedAgentKeys);
  const sceneInteractions = new Set(state.sceneInteractionKeys);

  if (agent.type === "npc") {
    interactedAgents.add(agent.key);
  }

  const semanticTopicSet = new Set(
    (semanticMatches?.matchedTopics ?? []).map((t) => normalizeText(t.trim())).filter(Boolean)
  );
  const semanticClueSet = new Set(semanticMatches?.matchedClueKeys ?? []);
  const semanticFactSet = new Set(semanticMatches?.matchedFactKeys ?? []);
  const semanticPressureSet = new Set(semanticMatches?.matchedPressureRuleIds ?? []);

  let pressureLevel = session.pressureLevel;
  const triggeredPressureSet = new Set(session.triggeredPressureRules);
  const triggeredPressureRules: Array<{ id: string; delta: number; reason: string }> = [];
  const matchedTopicsSet = new Set<string>();
  const addedClues: DiscoveredClueSummary[] = [];
  const addedFacts: DiscoveredFactSummary[] = [];
  const addedContradictions: DiscoveredContradictionSummary[] = [];
  const newlyUnlockedFacts: Array<{ fact: CaseFactV2; revealMode: RevealMode }> = [];
  const newlyUnlockedFactKeys = new Set<string>();

  // Bounded fixed-point within a single turn so clues -> pressure -> revealRules -> contradictions chain cleanly
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;

    // 1. Agent-response clues for this agent
    for (const clue of casePkg.clues) {
      if (clue.unlockRule.trigger !== "agent-response") continue;
      if (clue.unlockRule.agentKey && clue.unlockRule.agentKey !== agentKey) continue;
      if (discoveredClues.has(clue.key)) continue;
      if (isClueActLocked(casePkg, clue, lockedFacts)) continue;

      const prereqCluesOk = clue.unlockRule.requiresClueKeys.every((ck) => discoveredClues.has(ck));
      const prereqFactsOk = clue.unlockRule.requiresFactKeys.every((fk) => discoveredFacts.has(fk));
      if (!prereqCluesOk || !prereqFactsOk) continue;

      let topicMatched = semanticClueSet.has(clue.key);
      if (clue.unlockRule.topics.length === 0) {
        topicMatched = true;
      } else {
        const hits = matchTopicsInMessage(userMessage, clue.unlockRule.topics, semanticTopicSet);
        if (hits.length > 0) {
          topicMatched = true;
          for (const h of hits) matchedTopicsSet.add(h);
        }
      }

      if (topicMatched) {
        discoveredClues.add(clue.key);
        addedClues.push(toClueSummary(clue));
        changed = true;
      }
    }

    // 2. Pressure increase rules (deduped via triggeredPressureRules)
    for (const rule of agent.pressureProfile.increaseRules) {
      if (triggeredPressureSet.has(rule.id)) continue;

      let topicOk = semanticPressureSet.has(rule.id);
      if (rule.topics.length === 0) {
        topicOk = true;
      } else {
        const hits = matchTopicsInMessage(userMessage, rule.topics, semanticTopicSet);
        if (hits.length > 0) {
          topicOk = true;
          for (const h of hits) matchedTopicsSet.add(h);
        }
      }
      if (!topicOk) continue;

      const hasEvidenceCondition =
        rule.clueKeys.length > 0 || rule.factKeys.length > 0 || rule.contradictionKeys.length > 0;
      const evidenceOk =
        !hasEvidenceCondition ||
        rule.clueKeys.some((ck) => discoveredClues.has(ck)) ||
        rule.factKeys.some((fk) => discoveredFacts.has(fk)) ||
        rule.contradictionKeys.some((ck) => discoveredContradictions.has(ck));

      if (evidenceOk) {
        triggeredPressureSet.add(rule.id);
        pressureLevel += rule.delta;
        triggeredPressureRules.push({
          id: rule.id,
          delta: rule.delta,
          reason: rule.reason
        });
        changed = true;
      }
    }

    // 3. Agent reveal rules (strictly excludes truth, private, and act-locked facts)
    for (const rule of agent.revealRules) {
      const fact = factByKey.get(rule.factKey);
      if (!fact) continue;
      if (fact.visibility === "truth" || fact.visibility === "private") continue;
      if (lockedFacts.has(fact.key)) continue;
      if (discoveredFacts.has(fact.key)) continue;

      if (rule.requiresActKey && !unlockedActKeys.has(rule.requiresActKey)) continue;
      if (rule.requiresPressureAtLeast !== undefined && pressureLevel < rule.requiresPressureAtLeast) {
        continue;
      }
      if (!rule.requiresClueKeys.every((ck) => discoveredClues.has(ck))) continue;
      if (!rule.requiresFactKeys.every((fk) => discoveredFacts.has(fk))) continue;
      if (!rule.requiresContradictionKeys.every((ck) => discoveredContradictions.has(ck))) continue;

      let topicOk = semanticFactSet.has(fact.key);
      if (rule.requiresTopics.length === 0) {
        topicOk = true;
      } else {
        const hits = matchTopicsInMessage(userMessage, rule.requiresTopics, semanticTopicSet);
        if (hits.length > 0) {
          topicOk = true;
          for (const h of hits) matchedTopicsSet.add(h);
        }
      }

      if (topicOk) {
        discoveredFacts.add(fact.key);
        addedFacts.push({ key: fact.key, text: fact.text });
        if (!newlyUnlockedFactKeys.has(fact.key)) {
          newlyUnlockedFactKeys.add(fact.key);
          newlyUnlockedFacts.push({ fact, revealMode: rule.revealMode });
        }
        changed = true;
      }
    }

    // 4. Auto-unlock system clues & contradictions
    if (
      autoUnlockSystemCluesAndContradictions(
        casePkg,
        lockedFacts,
        discoveredClues,
        discoveredFacts,
        discoveredContradictions,
        addedClues,
        addedContradictions
      )
    ) {
      changed = true;
    }

    if (!changed) break;
  }

  // 5. Evaluate outgoing actGates
  const actUnlocked = evaluateOutgoingActGates(
    casePkg,
    state.currentActKey,
    unlockedActKeys,
    unlockedChapterKeys,
    discoveredClues,
    discoveredFacts,
    discoveredContradictions,
    interactedAgents,
    sceneInteractions,
    addedClues,
    addedFacts
  );

  const nextActKey = actUnlocked ? actUnlocked.toActKey : state.currentActKey;
  const moodAfter = computeMood(pressureLevel, agent.pressureProfile);
  const askedTopics = Array.from(new Set([...session.askedTopics, ...matchedTopicsSet]));

  return {
    nextState: {
      currentActKey: nextActKey,
      unlockedActKeys: Array.from(unlockedActKeys),
      unlockedChapterKeys: Array.from(unlockedChapterKeys),
      discoveredClueKeys: Array.from(discoveredClues),
      discoveredFactKeys: Array.from(discoveredFacts),
      discoveredContradictionKeys: Array.from(discoveredContradictions),
      interactedAgentKeys: Array.from(interactedAgents),
      sceneInteractionKeys: Array.from(sceneInteractions)
    },
    nextSession: {
      agentKey: agent.key,
      pressureLevel,
      mood: moodAfter,
      askedTopics,
      triggeredPressureRules: Array.from(triggeredPressureSet)
    },
    addedClues,
    addedFacts,
    addedContradictions,
    newlyUnlockedFacts,
    triggeredPressureRules,
    matchedTopics: Array.from(matchedTopicsSet),
    actUnlocked
  };
}

/**
 * 100% deterministic scene object inspection.
 * Unlocks `unlocksFactKeys`, `unlocksClueKeys`, `scene-inspect` clues, auto-detects contradictions,
 * and evaluates outgoing `actGates`.
 */
export function evaluateSceneInspect(input: EvaluateSceneInspectInput): EvaluateSceneInspectResult {
  const { casePkg, sceneKey, objectId, state } = input;
  const scene = casePkg.scenes.find((s) => s.key === sceneKey);
  if (!scene) {
    throw new Error(`Scene "${sceneKey}" not found in case "${casePkg.manifest.slug}"`);
  }

  const unlockedActKeys = new Set(state.unlockedActKeys);
  unlockedActKeys.add(state.currentActKey);
  if (!unlockedActKeys.has(scene.actKey)) {
    throw new Error(`Scene "${sceneKey}" belongs to locked act "${scene.actKey}"`);
  }

  const obj = scene.interactableObjects.find((o) => o.id === objectId || o.name === objectId);
  if (!obj) {
    throw new Error(`Object "${objectId}" not found in scene "${sceneKey}"`);
  }

  const currentAct = casePkg.acts.find((a) => a.key === state.currentActKey);
  if (!currentAct) {
    throw new Error(`Current act "${state.currentActKey}" not found`);
  }

  const lockedFacts = new Set(currentAct.lockedFactKeys);
  const factByKey = new Map(casePkg.facts.map((f) => [f.key, f]));
  const clueByKey = new Map(casePkg.clues.map((c) => [c.key, c]));

  const unlockedChapterKeys = new Set(state.unlockedChapterKeys);
  const discoveredClues = new Set(state.discoveredClueKeys);
  const discoveredFacts = new Set(state.discoveredFactKeys);
  const discoveredContradictions = new Set(state.discoveredContradictionKeys);
  const interactedAgents = new Set(state.interactedAgentKeys);
  const sceneInteractions = new Set(state.sceneInteractionKeys);

  const sceneInteractionKey = `${scene.key}:${obj.name}`;
  const alreadyInspected =
    sceneInteractions.has(sceneInteractionKey) || sceneInteractions.has(`${scene.key}:${obj.id}`);
  sceneInteractions.add(sceneInteractionKey);

  const addedClues: DiscoveredClueSummary[] = [];
  const addedFacts: DiscoveredFactSummary[] = [];
  const addedContradictions: DiscoveredContradictionSummary[] = [];

  // Direct object fact unlocks (never truth or private or act-locked)
  for (const fk of obj.unlocksFactKeys) {
    const fact = factByKey.get(fk);
    if (!fact) continue;
    if (fact.visibility === "truth" || fact.visibility === "private") continue;
    if (lockedFacts.has(fact.key)) continue;
    if (!discoveredFacts.has(fact.key)) {
      discoveredFacts.add(fact.key);
      addedFacts.push({ key: fact.key, text: fact.text });
    }
  }

  // Direct object clue unlocks
  for (const ck of obj.unlocksClueKeys) {
    const clue = clueByKey.get(ck);
    if (!clue) continue;
    if (isClueActLocked(casePkg, clue, lockedFacts)) continue;
    if (!discoveredClues.has(clue.key)) {
      discoveredClues.add(clue.key);
      addedClues.push(toClueSummary(clue));
    }
  }

  // Also check `scene-inspect` clues matching this scene/object and auto-contradictions
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;

    for (const clue of casePkg.clues) {
      if (clue.unlockRule.trigger !== "scene-inspect") continue;
      if (discoveredClues.has(clue.key)) continue;
      if (clue.unlockRule.sceneKey !== scene.key) continue;
      if (
        clue.unlockRule.objectId &&
        clue.unlockRule.objectId !== obj.id &&
        clue.unlockRule.objectId !== obj.name
      ) {
        continue;
      }
      if (isClueActLocked(casePkg, clue, lockedFacts)) continue;
      const factsOk = clue.unlockRule.requiresFactKeys.every((fk) => discoveredFacts.has(fk));
      const cluesOk = clue.unlockRule.requiresClueKeys.every((ck) => discoveredClues.has(ck));
      if (factsOk && cluesOk) {
        discoveredClues.add(clue.key);
        addedClues.push(toClueSummary(clue));
        changed = true;
      }
    }

    if (
      autoUnlockSystemCluesAndContradictions(
        casePkg,
        lockedFacts,
        discoveredClues,
        discoveredFacts,
        discoveredContradictions,
        addedClues,
        addedContradictions
      )
    ) {
      changed = true;
    }

    if (!changed) break;
  }

  // Evaluate outgoing actGates
  const actUnlocked = evaluateOutgoingActGates(
    casePkg,
    state.currentActKey,
    unlockedActKeys,
    unlockedChapterKeys,
    discoveredClues,
    discoveredFacts,
    discoveredContradictions,
    interactedAgents,
    sceneInteractions,
    addedClues,
    addedFacts
  );

  const nextActKey = actUnlocked ? actUnlocked.toActKey : state.currentActKey;

  return {
    sceneKey: scene.key,
    objectId: obj.id,
    objectName: obj.name,
    description: obj.inspectResult,
    alreadyInspected,
    sceneInteractionKey,
    nextState: {
      currentActKey: nextActKey,
      unlockedActKeys: Array.from(unlockedActKeys),
      unlockedChapterKeys: Array.from(unlockedChapterKeys),
      discoveredClueKeys: Array.from(discoveredClues),
      discoveredFactKeys: Array.from(discoveredFacts),
      discoveredContradictionKeys: Array.from(discoveredContradictions),
      interactedAgentKeys: Array.from(interactedAgents),
      sceneInteractionKeys: Array.from(sceneInteractions)
    },
    addedClues,
    addedFacts,
    addedContradictions,
    actUnlocked
  };
}

/**
 * Generates up to 3 directional, zero-spoiler Chinese hint directives for the `general` assistant
 * by comparing outgoing `actGate` requirements against current player discoveries.
 */
export function computeNonSpoilerHints(
  casePkg: CasePackageV2,
  state: PlayerProgressState
): string[] {
  const hints: string[] = [];
  const discoveredClues = new Set(state.discoveredClueKeys);
  const discoveredFacts = new Set(state.discoveredFactKeys);
  const discoveredContradictions = new Set(state.discoveredContradictionKeys);
  const interactedAgents = new Set(state.interactedAgentKeys);
  const sceneInteractions = new Set(state.sceneInteractionKeys);
  const unlockedActs = new Set([...state.unlockedActKeys, state.currentActKey]);

  const agentByKey = new Map(casePkg.agents.map((a) => [a.key, a]));
  const sceneByKey = new Map(casePkg.scenes.map((s) => [s.key, s]));
  const clueByKey = new Map(casePkg.clues.map((c) => [c.key, c]));

  const outgoingGates = casePkg.actGates.filter(
    (g) => g.fromActKey === state.currentActKey && !unlockedActs.has(g.toActKey)
  );

  const gate = outgoingGates[0];

  if (!gate) {
    // Final act: check remaining uninspected scenes or decisive evidence
    const uninspectedScene = casePkg.scenes.find(
      (s) =>
        unlockedActs.has(s.actKey) &&
        s.interactableObjects.some(
          (o) =>
            !sceneInteractions.has(`${s.key}:${o.name}`) &&
            !sceneInteractions.has(`${s.key}:${o.id}`)
        )
    );
    if (uninspectedScene) {
      hints.push(`当前阶段仍有未勘查完的现场细节，建议查看「${uninspectedScene.title}（${uninspectedScene.location}）」。`);
    }

    const currentAct = casePkg.acts.find((a) => a.key === state.currentActKey);
    const uninterviewedNpc = currentAct?.availableAgentKeys
      .map((k) => agentByKey.get(k))
      .find((a) => a && a.type === "npc" && !interactedAgents.has(a.key));
    if (uninterviewedNpc) {
      hints.push(`还可以与「${uninterviewedNpc.name}」进一步核对当前掌握的疑点。`);
    }

    const allDecisiveFound = casePkg.truth.decisiveEvidenceKeys.every(
      (k) => discoveredClues.has(k) || discoveredFacts.has(k) || discoveredContradictions.has(k)
    );
    if (allDecisiveFound || hints.length === 0) {
      hints.push("核心线索已基本齐备，建议对照侦探笔记梳理因果链条，准备进入「最终指认」。");
    }
    return hints.slice(0, 3);
  }

  // 1. Missing scene interactions
  for (const req of gate.requiredSceneInteractions) {
    if (matchesSceneInteractionRequirement(req, sceneInteractions, casePkg)) continue;
    const sepIdx = req.indexOf(":");
    const sceneKey = sepIdx === -1 ? req : req.slice(0, sepIdx);
    const scene = sceneByKey.get(sceneKey);
    if (scene) {
      const objRef = sepIdx === -1 ? null : req.slice(sepIdx + 1);
      const obj = objRef
        ? scene.interactableObjects.find((o) => o.id === objRef || o.name === objRef)
        : null;
      hints.push(
        obj
          ? `建议前往「${scene.title}」仔细勘查「${obj.name}」。`
          : `建议前往「${scene.title}（${scene.location}）」勘查现场物证。`
      );
    }
    if (hints.length >= 3) return hints;
  }

  // 2. Missing NPC interactions
  for (const npcKey of gate.requiredNpcInteractions) {
    if (interactedAgents.has(npcKey)) continue;
    const npc = agentByKey.get(npcKey);
    if (npc) {
      hints.push(`你还没有向「${npc.name}（${npc.publicRole}）」了解情况，建议先与其谈话。`);
    }
    if (hints.length >= 3) return hints;
  }

  // 3. Missing clues
  for (const clueKey of gate.requiredClueKeys) {
    if (discoveredClues.has(clueKey)) continue;
    const clue = clueByKey.get(clueKey);
    if (!clue) continue;
    if (clue.unlockRule.trigger === "agent-response" && clue.unlockRule.agentKey) {
      const target = agentByKey.get(clue.unlockRule.agentKey);
      const topicHint = clue.unlockHints[0] ?? clue.unlockRule.topics[0];
      if (target && topicHint) {
        hints.push(`可尝试向「${target.name}」追问与「${topicHint}」有关的情况。`);
      } else if (target) {
        hints.push(`建议继续向「${target.name}」追问细节。`);
      }
    } else if (clue.unlockRule.trigger === "scene-inspect" && clue.unlockRule.sceneKey) {
      const scene = sceneByKey.get(clue.unlockRule.sceneKey);
      if (scene) {
        hints.push(`「${scene.title}」中仍有关键物证值得进一步检查。`);
      }
    }
    if (hints.length >= 3) return hints;
  }

  // 4. Missing facts (give directional NPC/scene nudge without revealing fact text)
  for (const factKey of gate.requiredFactKeys) {
    if (discoveredFacts.has(factKey)) continue;
    const sceneHolder = casePkg.scenes.find(
      (s) =>
        unlockedActs.has(s.actKey) &&
        s.interactableObjects.some((o) => o.unlocksFactKeys.includes(factKey))
    );
    if (sceneHolder) {
      hints.push(`「${sceneHolder.title}」里还有尚未核实的关键细节。`);
    } else {
      const npcHolder = casePkg.agents.find((a) =>
        a.revealRules.some((r) => r.factKey === factKey)
      );
      if (npcHolder) {
        const rule = npcHolder.revealRules.find((r) => r.factKey === factKey);
        const topic = rule?.requiresTopics[0];
        hints.push(
          topic
            ? `可围绕「${topic}」进一步追问「${npcHolder.name}」。`
            : `建议带着已有线索继续追问「${npcHolder.name}」。`
        );
      }
    }
    if (hints.length >= 3) return hints;
  }

  // 5. Missing contradictions (never reveal contradiction text)
  const missingContradiction = gate.requiredContradictionKeys.find(
    (ck) => !discoveredContradictions.has(ck)
  );
  if (missingContradiction && hints.length < 3) {
    hints.push("目前已收集的证词与物证之间似乎存在未解的矛盾，建议对照相关证人继续追问核实。");
  }

  return Array.from(new Set(hints)).slice(0, 3);
}
