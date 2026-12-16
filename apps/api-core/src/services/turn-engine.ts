import type {
  CaseAgentV2,
  CaseActV2,
  CasePackageV2,
  InvestigationTurnDto,
  TurnSseEvent
} from "@new-novels/contracts";
import {
  buildAgentContextSlice,
  buildAgentSystemPrompt,
  buildForbiddenCorpus,
  buildRepairPrompt,
  checkSentenceChunk,
  computeNonSpoilerHints,
  createInitialAgentSession,
  getSafeFallbackReply,
  preEvaluateTurn,
  splitIntoNormalizedParagraphs,
  validateDialogueOutput,
  type ActUnlockResult,
  type AgentSessionState,
  type GuardrailViolation,
  type PlayerProgressState,
  type SemanticTurnMatches
} from "@new-novels/domain";
import { AppError, type RuntimePorts } from "@new-novels/ports";
import type {
  Repositories,
  ReserveTurnResult,
  SaveAuthoritativeState
} from "../db/index";

export interface PrepareTurnInput {
  saveId: string;
  userId: string;
  agentKey: string;
  userMessage: string;
  idempotencyKey: string;
  expectedStateVersion?: number;
  repos: Repositories;
  ports: RuntimePorts;
}

export interface PreparedTurnContext {
  saveId: string;
  userId: string;
  agentKey: string;
  userMessage: string;
  authState: SaveAuthoritativeState;
  casePkg: CasePackageV2;
  agent: CaseAgentV2;
  currentAct: CaseActV2;
  reservation: ReserveTurnResult;
  startedAt: number;
}

export interface ExecuteTurnOutput {
  turn: InvestigationTurnDto;
  stateVersion: number;
  actUnlocked: ActUnlockResult | null;
  replayed: boolean;
}

const SENTENCE_BOUNDARY_RE = /[。！？!?\n]/;
const SENTENCE_BUFFER_MAX_CHARS = 60;

export function buildPlayerProgressState(
  state: SaveAuthoritativeState,
  casePkg: CasePackageV2
): PlayerProgressState {
  const unlockedActKeys = new Set<string>(state.unlockedActKeys);
  unlockedActKeys.add(casePkg.manifest.entryActKey);
  unlockedActKeys.add(state.save.currentActKey);

  const unlockedChapterKeys = new Set<string>(state.unlockedChapterKeys);
  for (const ch of casePkg.chapters) {
    if (ch.availableFromStart || (ch.unlockActKey && unlockedActKeys.has(ch.unlockActKey))) {
      unlockedChapterKeys.add(ch.key);
    }
  }

  const currentAct = casePkg.acts.find((a) => a.key === state.save.currentActKey);
  const lockedFacts = new Set<string>(currentAct?.lockedFactKeys ?? []);
  const discoveredFactKeys = new Set<string>(state.discoveredFactKeys);
  for (const fact of casePkg.facts) {
    if (fact.visibility === "public" && !lockedFacts.has(fact.key)) {
      discoveredFactKeys.add(fact.key);
    }
  }

  const interactedAgentKeys: string[] = [];
  for (const [agKey, sess] of state.agentSessions.entries()) {
    if (sess.turnCount > 0) {
      interactedAgentKeys.push(agKey);
    }
  }

  return {
    currentActKey: state.save.currentActKey,
    unlockedActKeys: Array.from(unlockedActKeys),
    unlockedChapterKeys: Array.from(unlockedChapterKeys),
    discoveredClueKeys: Array.from(state.discoveredClueKeys),
    discoveredFactKeys: Array.from(discoveredFactKeys),
    discoveredContradictionKeys: Array.from(state.discoveredContradictionKeys),
    interactedAgentKeys,
    sceneInteractionKeys: Array.from(state.sceneInteractionKeys)
  };
}

export function buildAgentSessionState(
  state: SaveAuthoritativeState,
  casePkg: CasePackageV2,
  agentKey: string
): AgentSessionState {
  const existing = state.agentSessions.get(agentKey);
  if (!existing) {
    return createInitialAgentSession(casePkg, agentKey);
  }
  return {
    agentKey,
    pressureLevel: existing.pressureLevel,
    mood: existing.mood,
    askedTopics: [...existing.askedTopics],
    triggeredPressureRules: [...existing.triggeredPressureRules]
  };
}

function extractFlushableChunk(buffer: string): { chunk: string; rest: string } | null {
  const match = SENTENCE_BOUNDARY_RE.exec(buffer);
  if (match && match.index !== undefined) {
    const endIdx = match.index + 1;
    return {
      chunk: buffer.slice(0, endIdx),
      rest: buffer.slice(endIdx)
    };
  }
  if (buffer.length >= SENTENCE_BUFFER_MAX_CHARS) {
    return {
      chunk: buffer,
      rest: ""
    };
  }
  return null;
}

async function runOptionalIntentClassifier(params: {
  casePkg: CasePackageV2;
  agentKey: string;
  userMessage: string;
  state: PlayerProgressState;
  ports: RuntimePorts;
  signal?: AbortSignal;
}): Promise<SemanticTurnMatches | undefined> {
  const { casePkg, agentKey, userMessage, state, ports, signal } = params;
  if (!ports.llm.isEnabled()) return undefined;

  const agent = casePkg.agents.find((a) => a.key === agentKey);
  if (!agent) return undefined;

  const discoveredClues = new Set(state.discoveredClueKeys);
  const discoveredFacts = new Set(state.discoveredFactKeys);

  const candidateTopics = new Set<string>();
  const unlockableClues = casePkg.clues.filter(
    (c) =>
      c.unlockRule.trigger === "agent-response" &&
      (!c.unlockRule.agentKey || c.unlockRule.agentKey === agentKey) &&
      !discoveredClues.has(c.key)
  );
  for (const clue of unlockableClues) {
    for (const t of clue.unlockRule.topics) candidateTopics.add(t);
  }

  const unlockableRevealRules = agent.revealRules.filter(
    (r) => !discoveredFacts.has(r.factKey) && r.requiresTopics.length > 0
  );
  for (const r of unlockableRevealRules) {
    for (const t of r.requiresTopics) candidateTopics.add(t);
  }

  for (const pRule of agent.pressureProfile.increaseRules) {
    for (const t of pRule.topics) candidateTopics.add(t);
  }

  if (candidateTopics.size === 0) {
    return undefined;
  }

  const topicList = Array.from(candidateTopics).slice(0, 24);
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 4000);
  const onAbort = () => timeoutController.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await ports.llm.complete({
      tier: "fast",
      maxTokens: 160,
      temperature: 0,
      signal: timeoutController.signal,
      messages: [
        {
          role: "system",
          content:
            '你是意图分类器。给定玩家提问与候选话题列表，只返回玩家明确问及的候选话题子集。严格输出单个JSON对象：{"matchedTopics":[]}'
        },
        {
          role: "user",
          content: `候选话题：${JSON.stringify(topicList)}\n玩家提问：${userMessage}`
        }
      ]
    });
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end <= start) return undefined;
    const parsed = JSON.parse(res.text.slice(start, end + 1)) as {
      matchedTopics?: unknown;
    };
    if (!Array.isArray(parsed.matchedTopics)) return undefined;
    const allowed = new Set(topicList);
    const matchedTopics = parsed.matchedTopics.filter(
      (t): t is string => typeof t === "string" && allowed.has(t)
    );
    return matchedTopics.length > 0 ? { matchedTopics } : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Short TX #1 (runs BEFORE SSE headers are flushed so 403/404/409/412/503 return proper HTTP status).
 */
export async function prepareInvestigationTurn(
  input: PrepareTurnInput
): Promise<PreparedTurnContext> {
  const startedAt = Date.now();
  const {
    saveId,
    userId,
    agentKey,
    userMessage,
    idempotencyKey,
    expectedStateVersion,
    repos,
    ports
  } = input;

  const authState = await repos.saves.getSaveAuthoritativeState(saveId, userId);
  const casePkg = await repos.cases.getCaseVersionPackage(authState.save.caseVersionId);
  if (!casePkg) {
    throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
  }

  const agent = casePkg.agents.find((a) => a.key === agentKey);
  if (!agent) {
    throw new AppError("INVALID_REQUEST", 400, `Unknown investigation agent: ${agentKey}`);
  }

  const currentAct = casePkg.acts.find((a) => a.key === authState.save.currentActKey);
  if (!currentAct) {
    throw new AppError("INTERNAL_ERROR", 500, "Current act not found in case package");
  }

  if (agent.type !== "general" && !currentAct.availableAgentKeys.includes(agent.key)) {
    throw new AppError(
      "AGENT_NOT_AVAILABLE_IN_ACT",
      403,
      `Agent "${agent.name}" is not available in the current act`
    );
  }

  const reservation = await repos.turns.reserveTurn({
    saveId,
    userId,
    caseVersionId: authState.save.caseVersionId,
    agentKey,
    idempotencyKey,
    userMessage,
    expectedStateVersion
  });

  if (reservation.kind === "reserved" && !ports.llm.isEnabled()) {
    await repos.turns.failTurn(reservation.turnId, saveId, "TEXT_AI_UNAVAILABLE").catch(() => {});
    throw new AppError(
      "TEXT_AI_UNAVAILABLE",
      503,
      "Text AI service is currently unavailable"
    );
  }

  return {
    saveId,
    userId,
    agentKey,
    userMessage,
    authState,
    casePkg,
    agent,
    currentAct,
    reservation,
    startedAt
  };
}

/**
 * Phases 2 & 3: executes in-memory state pre-eval, streaming LLM + incremental sentence guardrail,
 * 1-shot fast repair / safe fallback, and Short TX #2 atomic commit.
 */
export async function executePreparedTurn(params: {
  prepared: PreparedTurnContext;
  requestId: string;
  repos: Repositories;
  ports: RuntimePorts;
  signal?: AbortSignal;
  onEvent?: (event: TurnSseEvent) => Promise<void> | void;
}): Promise<ExecuteTurnOutput> {
  const { prepared, requestId, repos, ports, signal, onEvent } = params;
  const {
    saveId,
    agentKey,
    userMessage,
    authState,
    casePkg,
    agent,
    currentAct,
    reservation,
    startedAt
  } = prepared;

  const emit = async (event: TurnSseEvent) => {
    if (onEvent) {
      await onEvent(event);
    }
  };

  if (reservation.kind === "replayed") {
    const turn = reservation.turn;
    await emit({
      event: "turn.started",
      data: {
        turnId: turn.turnId,
        agentKey: turn.agentKey,
        requestId,
        createdAt: turn.createdAt
      }
    });
    if (turn.assistantReply) {
      await emit({
        event: "message.delta",
        data: {
          turnId: turn.turnId,
          chunkIndex: 0,
          text: turn.assistantReply
        }
      });
    }
    const clueByKey = new Map(casePkg.clues.map((c) => [c.key, c]));
    const factByKey = new Map(casePkg.facts.map((f) => [f.key, f]));
    const contraByKey = new Map(casePkg.contradictions.map((c) => [c.key, c]));
    await emit({
      event: "state.patched",
      data: {
        turnId: turn.turnId,
        seqNo: turn.seqNo,
        stateVersion: reservation.stateVersion,
        agentSession: {
          agentKey: turn.agentKey,
          mood: turn.moodAfter ?? "calm"
        },
        addedClues: turn.discoveredClueKeys
          .map((k) => clueByKey.get(k))
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .map((c) => ({
            key: c.key,
            title: c.title,
            text: c.text,
            tag: c.tag,
            sourceLabel: c.sourceLabel
          })),
        addedFacts: turn.revealedFactKeys
          .map((k) => factByKey.get(k))
          .filter((f): f is NonNullable<typeof f> => Boolean(f))
          .map((f) => ({ key: f.key, text: f.text })),
        addedContradictions: turn.discoveredContradictionKeys
          .map((k) => contraByKey.get(k))
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .map((c) => ({
            key: c.key,
            title: c.title,
            description: c.description,
            factKeys: c.factKeys
          })),
        addedSceneInteractionKeys: turn.sceneInteractionKeys
      }
    });
    await emit({
      event: "turn.completed",
      data: {
        turnId: turn.turnId,
        seqNo: turn.seqNo,
        stateVersion: reservation.stateVersion,
        guardStatus: turn.guardStatus,
        finalText: turn.assistantReply,
        latencyMs: Date.now() - startedAt
      }
    });
    return {
      turn,
      stateVersion: reservation.stateVersion,
      actUnlocked: null,
      replayed: true
    };
  }

  const { turnId, createdAt } = reservation;

  try {
    await emit({
      event: "turn.started",
      data: {
        turnId,
        agentKey,
        requestId,
        createdAt
      }
    });

    const sanitizedHistory = await repos.turns.getRecentAgentHistory(saveId, agentKey, 12);
    const playerState = buildPlayerProgressState(authState, casePkg);
    const agentSession = buildAgentSessionState(authState, casePkg, agentKey);

    let preEval = preEvaluateTurn({
      casePkg,
      agentKey,
      userMessage,
      state: playerState,
      session: agentSession
    });

    const zeroLexicalHits =
      preEval.addedClues.length === 0 &&
      preEval.newlyUnlockedFacts.length === 0 &&
      preEval.triggeredPressureRules.length === 0;

    if (zeroLexicalHits && ports.llm.isEnabled()) {
      const semanticMatches = await runOptionalIntentClassifier({
        casePkg,
        agentKey,
        userMessage,
        state: playerState,
        ports,
        signal
      });
      if (semanticMatches) {
        preEval = preEvaluateTurn({
          casePkg,
          agentKey,
          userMessage,
          state: playerState,
          session: agentSession,
          semanticMatches
        });
      }
    }

    const hintDirectives =
      agent.type === "general"
        ? computeNonSpoilerHints(casePkg, preEval.nextState)
        : [];

    const slice = buildAgentContextSlice({
      casePkg,
      agentKey,
      currentActKey: currentAct.key,
      discoveredFactKeys: new Set(playerState.discoveredFactKeys),
      discoveredClueKeys: new Set(preEval.nextState.discoveredClueKeys),
      newlyUnlockedFacts: preEval.newlyUnlockedFacts,
      session: {
        pressureLevel: preEval.nextSession.pressureLevel,
        mood: preEval.nextSession.mood,
        askedTopics: preEval.nextSession.askedTopics
      },
      sanitizedHistory,
      hintDirectives
    });

    const systemPrompt = buildAgentSystemPrompt(slice);
    const allowedFactKeys = new Set(preEval.nextState.discoveredFactKeys);
    const lockedFactKeys = new Set(currentAct.lockedFactKeys);
    const forbiddenCorpus = buildForbiddenCorpus(
      casePkg,
      agentKey,
      allowedFactKeys,
      lockedFactKeys
    );

    let rawDraft = "";
    let pendingBuffer = "";
    let chunkIndex = 0;
    let streamBlocked = false;
    let modelId: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;

    const llmMessages = [
      { role: "system" as const, content: systemPrompt },
      ...slice.sanitizedHistory,
      { role: "user" as const, content: userMessage }
    ];

    for await (const chunk of ports.llm.stream({
      tier: "primary",
      messages: llmMessages,
      maxTokens: 700,
      temperature: 0.7,
      signal
    })) {
      if (chunk.type === "delta" && chunk.text) {
        rawDraft += chunk.text;
        if (!streamBlocked) {
          pendingBuffer += chunk.text;
          let flushable = extractFlushableChunk(pendingBuffer);
          while (flushable) {
            const check = checkSentenceChunk(flushable.chunk, forbiddenCorpus);
            if (!check.ok) {
              streamBlocked = true;
              pendingBuffer = "";
              break;
            }
            await emit({
              event: "message.delta",
              data: {
                turnId,
                chunkIndex,
                text: flushable.chunk
              }
            });
            chunkIndex += 1;
            pendingBuffer = flushable.rest;
            flushable = extractFlushableChunk(pendingBuffer);
          }
        }
      } else if (chunk.type === "done") {
        modelId = chunk.model ?? modelId;
        if (chunk.usage) {
          inputTokens += chunk.usage.inputTokens;
          outputTokens += chunk.usage.outputTokens;
        }
      }
    }

    if (!streamBlocked && pendingBuffer.length > 0) {
      const check = checkSentenceChunk(pendingBuffer, forbiddenCorpus);
      if (check.ok) {
        await emit({
          event: "message.delta",
          data: {
            turnId,
            chunkIndex,
            text: pendingBuffer
          }
        });
        chunkIndex += 1;
      } else {
        streamBlocked = true;
      }
      pendingBuffer = "";
    }

    let finalText = rawDraft.normalize("NFC").trim();
    let guardStatus: "passed" | "repaired" | "fallback" = "passed";
    let guardViolations: GuardrailViolation[] = [];

    const fullValidation = validateDialogueOutput(finalText, {
      casePkg,
      agentKey,
      allowedFactKeys,
      lockedFactKeys,
      forbiddenCorpus
    });

    if (!fullValidation.passed) {
      guardViolations = fullValidation.violations;
      const repairPrompt = buildRepairPrompt(
        slice,
        finalText,
        fullValidation.violations.map((v) => v.code)
      );

      let repairedOk = false;
      try {
        const repairRes = await ports.llm.complete({
          tier: "fast",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: repairPrompt }
          ],
          maxTokens: 500,
          temperature: 0.4,
          signal
        });
        inputTokens += repairRes.usage.inputTokens;
        outputTokens += repairRes.usage.outputTokens;
        const candidate = repairRes.text.normalize("NFC").trim();
        const repairCheck = validateDialogueOutput(candidate, {
          casePkg,
          agentKey,
          allowedFactKeys,
          lockedFactKeys,
          forbiddenCorpus
        });
        if (repairCheck.passed) {
          finalText = candidate;
          guardStatus = "repaired";
          repairedOk = true;
          await emit({
            event: "guard.repaired",
            data: {
              turnId,
              reasonCode: fullValidation.reasonCode ?? "SPOILER_REDACTED",
              replacementText: finalText,
              guardStatus: "repaired"
            }
          });
        }
      } catch {
        repairedOk = false;
      }

      if (!repairedOk) {
        finalText = getSafeFallbackReply(agent);
        guardStatus = "fallback";
        await emit({
          event: "guard.repaired",
          data: {
            turnId,
            reasonCode: "SAFE_FALLBACK",
            replacementText: finalText,
            guardStatus: "fallback"
          }
        });
      }
    }

    const assistantParagraphs = splitIntoNormalizedParagraphs(finalText);
    const isFallback = guardStatus === "fallback";

    const committedClues = isFallback ? [] : preEval.addedClues;
    const committedFacts = isFallback ? [] : preEval.addedFacts;
    const committedContradictions = isFallback ? [] : preEval.addedContradictions;
    const committedActUnlocked = isFallback ? null : preEval.actUnlocked;
    const pressureDelta = isFallback
      ? 0
      : preEval.nextSession.pressureLevel - agentSession.pressureLevel;
    const effectiveSession = isFallback ? agentSession : preEval.nextSession;

    const latencyMs = Date.now() - startedAt;
    const commitRes = await repos.turns.commitTurn({
      turnId,
      saveId,
      caseVersionId: authState.save.caseVersionId,
      agentKey,
      assistantReply: finalText,
      assistantParagraphs,
      revealedFactKeys: committedFacts.map((f) => f.key),
      discoveredClueKeys: committedClues.map((c) => c.key),
      discoveredContradictionKeys: committedContradictions.map((c) => c.key),
      sceneInteractionKeys: [],
      actGateUnlockedKey: committedActUnlocked?.gateKey ?? null,
      unlockedActKey: committedActUnlocked?.toActKey ?? null,
      unlockedChapterKeys: committedActUnlocked?.unlockedChapterKeys ?? [],
      nextActKey: committedActUnlocked?.toActKey ?? null,
      pressureDelta,
      pressureLevelAfter: effectiveSession.pressureLevel,
      moodAfter: effectiveSession.mood,
      confronted: pressureDelta > 0,
      triggeredPressureRules: effectiveSession.triggeredPressureRules,
      askedTopics: effectiveSession.askedTopics,
      guardStatus,
      guardViolations: guardViolations.map((v) => ({ code: v.code, detail: v.detail })),
      modelId: modelId ?? ports.config.getPrimaryModelName(),
      latencyMs,
      tokenUsage: { inputTokens, outputTokens },
      totalCluesCount: casePkg.clues.length
    });

    await emit({
      event: "state.patched",
      data: {
        turnId,
        seqNo: commitRes.seqNo,
        stateVersion: commitRes.stateVersion,
        agentSession: {
          agentKey,
          mood: effectiveSession.mood
        },
        addedClues: committedClues,
        addedFacts: committedFacts,
        addedContradictions: committedContradictions,
        addedSceneInteractionKeys: []
      }
    });

    if (committedActUnlocked) {
      await emit({
        event: "act.unlocked",
        data: {
          turnId,
          seqNo: commitRes.seqNo,
          gateKey: committedActUnlocked.gateKey,
          fromActKey: committedActUnlocked.fromActKey,
          toActKey: committedActUnlocked.toActKey,
          unlockNarrative: committedActUnlocked.unlockNarrative,
          unlockedChapterKeys: committedActUnlocked.unlockedChapterKeys,
          newlyAvailableAgents: committedActUnlocked.newlyAvailableAgents,
          newlyAvailableScenes: committedActUnlocked.newlyAvailableScenes
        }
      });
    }

    await emit({
      event: "turn.completed",
      data: {
        turnId,
        seqNo: commitRes.seqNo,
        stateVersion: commitRes.stateVersion,
        guardStatus,
        finalText,
        latencyMs
      }
    });

    return {
      turn: commitRes.turn,
      stateVersion: commitRes.stateVersion,
      actUnlocked: committedActUnlocked,
      replayed: false
    };
  } catch (err) {
    const code = err instanceof AppError ? err.code : "AI_UPSTREAM_UNAVAILABLE";
    const message =
      err instanceof AppError
        ? err.message
        : "Failed to generate investigation dialogue";
    const retryable = err instanceof AppError ? err.retryable : true;

    try {
      await repos.turns.failTurn(turnId, saveId, code);
    } catch {
      // Ignore secondary cleanup error.
    }

    await emit({
      event: "turn.error",
      data: {
        turnId,
        code,
        message,
        retryable,
        requestId
      }
    });

    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError("AI_UPSTREAM_UNAVAILABLE", 503, message, { retryable: true });
  }
}
