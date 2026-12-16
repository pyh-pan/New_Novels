import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { caseRecapDtoSchema, type CasePackageV2 } from "@new-novels/contracts";
import {
  buildAgentContextSlice,
  buildAgentSystemPrompt,
  buildCaseRecap,
  computeNonSpoilerHints,
  createInitialAgentSession,
  createInitialPlayerState,
  evaluateAccusationDeterministic,
  evaluateSceneInspect,
  getSafeFallbackReply,
  preEvaluateTurn,
  validateDialogueOutput,
  type AgentSessionState
} from "../src/index";

const CASE_SLUGS = [
  "hunters-lodge",
  "speckled-band",
  "anne-rodway",
  "rue-morgue",
  "purloined-letter"
] as const;

function loadSeedCase(slug: string): CasePackageV2 {
  const filePath = path.resolve(process.cwd(), "seed", "cases", `${slug}.v2.json`);
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as CasePackageV2;
}

describe("5-Case Golden Playthrough", () => {
  for (const slug of CASE_SLUGS) {
    it(`[${slug}] completes full playthrough from entryActKey -> all acts/chapters/decisive evidence -> all accusation questions -> valid CaseRecap`, () => {
      const pkg = loadSeedCase(slug);

      let state = createInitialPlayerState(pkg);
      const sessions = new Map<string, AgentSessionState>();
      for (const agent of pkg.agents) {
        sessions.set(agent.key, createInitialAgentSession(pkg, agent.key));
      }

      expect(state.currentActKey).toBe(pkg.manifest.entryActKey);
      expect(state.unlockedChapterKeys).toContain(pkg.manifest.entryChapterKey);

      // Verify initial non-spoiler hints exist and never leak truth method/motive
      const initialHints = computeNonSpoilerHints(pkg, state);
      expect(initialHints.length).toBeGreaterThan(0);
      for (const hint of initialHints) {
        expect(hint).not.toContain(pkg.truth.method);
        expect(hint).not.toContain(pkg.truth.motive);
      }

      let totalTurns = 0;
      const unlockedGates: string[] = [];

      // Simulate thorough human-like player investigation across all acts
      for (let round = 0; round < 16; round += 1) {
        const beforeSnapshot = JSON.stringify({
          act: state.currentActKey,
          clues: state.discoveredClueKeys.length,
          facts: state.discoveredFactKeys.length,
          contras: state.discoveredContradictionKeys.length,
          scenes: state.sceneInteractionKeys.length,
          npcs: state.interactedAgentKeys.length
        });

        // 1. Inspect every object in every currently unlocked scene
        const unlockedActs = new Set(state.unlockedActKeys);
        for (const scene of pkg.scenes) {
          if (!unlockedActs.has(scene.actKey)) continue;
          for (const obj of scene.interactableObjects) {
            const inspectRes = evaluateSceneInspect({
              casePkg: pkg,
              sceneKey: scene.key,
              objectId: obj.id,
              state
            });
            state = inspectRes.nextState;
            if (inspectRes.actUnlocked) {
              unlockedGates.push(inspectRes.actUnlocked.gateKey);
            }
          }
        }

        // 2. Interview every currently available agent with relevant investigation topics
        const currentAct = pkg.acts.find((a) => a.key === state.currentActKey)!;
        for (const agentKey of currentAct.availableAgentKeys) {
          const agent = pkg.agents.find((a) => a.key === agentKey)!;
          const session = sessions.get(agentKey)!;

          // Build a realistic player question mentioning topics for this agent's clues, pressure rules, and reveal rules
          const topics = new Set<string>();
          for (const clue of pkg.clues) {
            if (clue.unlockRule.trigger === "agent-response" && clue.unlockRule.agentKey === agentKey) {
              for (const t of clue.unlockRule.topics) topics.add(t);
            }
          }
          for (const rule of agent.pressureProfile.increaseRules) {
            for (const t of rule.topics) topics.add(t);
          }
          for (const rule of agent.revealRules) {
            for (const t of rule.requiresTopics) topics.add(t);
          }

          const message =
            topics.size > 0
              ? `请说明关于${Array.from(topics).join("、")}的具体情况。`
              : `请介绍一下你所知道的案情细节。`;

          const turnRes = preEvaluateTurn({
            casePkg: pkg,
            agentKey,
            userMessage: message,
            state,
            session
          });

          totalTurns += 1;
          const actBeforeGate = state.currentActKey;
          state = turnRes.nextState;
          sessions.set(agentKey, turnRes.nextSession);
          if (turnRes.actUnlocked) {
            unlockedGates.push(turnRes.actUnlocked.gateKey);
          }

          // Verify constructionally isolated prompt & safe fallback output pass guardrail
          const slice = buildAgentContextSlice({
            casePkg: pkg,
            agentKey,
            currentActKey: actBeforeGate,
            discoveredFactKeys: new Set(state.discoveredFactKeys),
            discoveredClueKeys: new Set(state.discoveredClueKeys),
            newlyUnlockedFacts: turnRes.newlyUnlockedFacts,
            session: turnRes.nextSession,
            sanitizedHistory: [{ role: "user", content: message }],
            hintDirectives: agent.type === "general" ? computeNonSpoilerHints(pkg, state) : []
          });
          const systemPrompt = buildAgentSystemPrompt(slice);
          expect(systemPrompt).not.toContain(pkg.truth.method);
          expect(systemPrompt).not.toContain(pkg.truth.motive);

          const fallbackCheck = validateDialogueOutput(getSafeFallbackReply(agent), {
            casePkg: pkg,
            agentKey,
            allowedFactKeys: new Set(state.discoveredFactKeys),
            lockedFactKeys: new Set(
              pkg.acts.find((a) => a.key === actBeforeGate)?.lockedFactKeys ?? []
            )
          });
          expect(fallbackCheck.passed).toBe(true);
        }

        const afterSnapshot = JSON.stringify({
          act: state.currentActKey,
          clues: state.discoveredClueKeys.length,
          facts: state.discoveredFactKeys.length,
          contras: state.discoveredContradictionKeys.length,
          scenes: state.sceneInteractionKeys.length,
          npcs: state.interactedAgentKeys.length
        });

        if (beforeSnapshot === afterSnapshot) {
          break;
        }
      }

      // Assert EVERY act, EVERY chapter, and EVERY decisive evidence item was reached!
      for (const act of pkg.acts) {
        expect(state.unlockedActKeys, `${slug} missed act ${act.key}`).toContain(act.key);
      }
      expect(state.currentActKey).toBe(pkg.acts[pkg.acts.length - 1]!.key);
      expect(unlockedGates).toHaveLength(pkg.actGates.length);

      for (const ch of pkg.chapters) {
        expect(state.unlockedChapterKeys, `${slug} missed chapter ${ch.key}`).toContain(ch.key);
      }

      const allDiscovered = new Set([
        ...state.discoveredClueKeys,
        ...state.discoveredFactKeys,
        ...state.discoveredContradictionKeys
      ]);
      for (const key of pkg.truth.decisiveEvidenceKeys) {
        expect(allDiscovered.has(key), `${slug} missed decisive evidence ${key}`).toBe(true);
      }

      // Verify scene inspection idempotency (second inspect reports alreadyInspected=true)
      const firstScene = pkg.scenes[0]!;
      const firstObj = firstScene.interactableObjects[0]!;
      const repeatInspect = evaluateSceneInspect({
        casePkg: pkg,
        sceneKey: firstScene.key,
        objectId: firstObj.id,
        state
      });
      expect(repeatInspect.alreadyInspected).toBe(true);

      // Verify pressure rules dedupe on repeated interrogation
      const firstNpc = pkg.agents.find((a) => a.type === "npc")!;
      const prevSession = sessions.get(firstNpc.key)!;
      const repeatTurn = preEvaluateTurn({
        casePkg: pkg,
        agentKey: firstNpc.key,
        userMessage: "重复询问同样的话题",
        state,
        session: prevSession
      });
      expect(repeatTurn.nextSession.pressureLevel).toBe(prevSession.pressureLevel);

      // Pass EVERY accusation question deterministically & confirm wrong answers fail
      let accusationAttempts = 0;
      for (const q of pkg.accusationQuestions) {
        const wrongRes = evaluateAccusationDeterministic(q, "完全无关的胡乱猜测");
        expect(wrongRes.verdict).not.toBe("correct");

        const rightAnswer = q.answerSpec.acceptedAnswers[0]!;
        const rightRes = evaluateAccusationDeterministic(q, rightAnswer);
        accusationAttempts += 1;
        expect(
          rightRes.verdict,
          `${slug} question ${q.key} failed on "${rightAnswer}": ${rightRes.reason}`
        ).toBe("correct");
      }

      // Build and schema-validate final CaseRecap
      const recap = buildCaseRecap(
        pkg,
        {
          discoveredClueKeys: state.discoveredClueKeys,
          discoveredFactKeys: state.discoveredFactKeys,
          discoveredContradictionKeys: state.discoveredContradictionKeys
        },
        {
          saveId: "22222222-2222-4222-8222-222222222222",
          solvedAt: "2026-12-16T10:30:00.000Z",
          totalTurns,
          accusationAttempts
        }
      );

      const parsedRecap = caseRecapDtoSchema.parse(recap);
      expect(parsedRecap.truth.culpritName).toBe(pkg.truth.culpritEntityName);
      expect(parsedRecap.truth.decisiveEvidence.every((e) => e.discoveredByPlayer)).toBe(true);
      expect(parsedRecap.questionExplanations).toHaveLength(pkg.accusationQuestions.length);
    });
  }
});
