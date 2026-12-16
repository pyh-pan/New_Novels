import {
  casePackageV2Schema,
  type CasePackageV2,
  type ReachabilitySummary,
  type ValidationIssue,
  type ValidationReport
} from "@new-novels/contracts";
import { isClueActLocked, matchesSceneInteractionRequirement } from "./state-engine";

function normalizeCompact(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s\u3000·•\-—–'"“”‘’、，,。.;；!！?？()（）]/g, "");
}

function splitSignificantClauses(text: string, minLen = 8): string[] {
  return text
    .normalize("NFC")
    .split(/[，。；！？、：:,.!?\n]+/)
    .map((c) => normalizeCompact(c))
    .filter((c) => c.length >= minLen);
}

function detectCyclesInGraph(adjacency: Map<string, Set<string>>): string[][] {
  // Tarjan SCC to isolate strongly connected components with cycles, then extract one representative cycle per SCC
  let indexCounter = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  function strongConnect(v: string): void {
    indices.set(v, indexCounter);
    lowlink.set(v, indexCounter);
    indexCounter += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = adjacency.get(v);
    if (neighbors) {
      for (const w of neighbors) {
        if (!indices.has(w)) {
          strongConnect(w);
          lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }

      if (scc.length > 1) {
        cycles.push([...scc.reverse(), scc[0]!]);
      } else if (scc.length === 1) {
        const only = scc[0]!;
        if (adjacency.get(only)?.has(only)) {
          cycles.push([only, only]);
        }
      }
    }
  }

  for (const node of adjacency.keys()) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return cycles;
}

/**
 * Full structural integrity + Forward Fixed-Point Reachability linter for CasePackageV2.
 * Returns a `ValidationReport` whose `ok === (fatalCount === 0)`.
 */
export function lintCasePackageV2(pkg: CasePackageV2): ValidationReport {
  const issues: ValidationIssue[] = [];

  const parsed = casePackageV2Schema.safeParse(pkg);
  if (!parsed.success) {
    for (const err of parsed.error.issues) {
      issues.push({
        code: "F-SCHEMA",
        severity: "fatal",
        path: "/" + err.path.join("/"),
        message: err.message
      });
    }
    return {
      ok: false,
      fatalCount: issues.length,
      warningCount: 0,
      issues
    };
  }

  // 1. Duplicate key checks
  const checkDuplicates = <T extends { key: string }>(items: T[], section: string) => {
    const seen = new Set<string>();
    items.forEach((item, idx) => {
      if (seen.has(item.key)) {
        issues.push({
          code: "F-DUPLICATE-KEY",
          severity: "fatal",
          path: `/${section}/${idx}/key`,
          entityKey: item.key,
          message: `Duplicate key "${item.key}" in ${section}`
        });
      }
      seen.add(item.key);
    });
  };

  checkDuplicates(pkg.victims, "victims");
  checkDuplicates(pkg.acts, "acts");
  checkDuplicates(pkg.chapters, "chapters");
  checkDuplicates(pkg.agents, "agents");
  checkDuplicates(pkg.facts, "facts");
  checkDuplicates(pkg.clues, "clues");
  checkDuplicates(pkg.contradictions, "contradictions");
  checkDuplicates(pkg.scenes, "scenes");
  checkDuplicates(pkg.actGates, "actGates");
  checkDuplicates(pkg.accusationQuestions, "accusationQuestions");

  const actMap = new Map(pkg.acts.map((a) => [a.key, a]));
  const chapterMap = new Map(pkg.chapters.map((c) => [c.key, c]));
  const agentMap = new Map(pkg.agents.map((a) => [a.key, a]));
  const factMap = new Map(pkg.facts.map((f) => [f.key, f]));
  const clueMap = new Map(pkg.clues.map((c) => [c.key, c]));
  const contraMap = new Map(pkg.contradictions.map((c) => [c.key, c]));
  const sceneMap = new Map(pkg.scenes.map((s) => [s.key, s]));
  const victimMap = new Map(pkg.victims.map((v) => [v.key, v]));

  // 2. Structural cross-reference integrity
  if (!actMap.has(pkg.manifest.entryActKey)) {
    issues.push({
      code: "F-BROKEN-REF",
      severity: "fatal",
      path: "/manifest/entryActKey",
      entityKey: pkg.manifest.entryActKey,
      message: `entryActKey "${pkg.manifest.entryActKey}" does not exist in acts`
    });
  }

  const entryChapter = chapterMap.get(pkg.manifest.entryChapterKey);
  if (!entryChapter) {
    issues.push({
      code: "F-BROKEN-REF",
      severity: "fatal",
      path: "/manifest/entryChapterKey",
      entityKey: pkg.manifest.entryChapterKey,
      message: `entryChapterKey "${pkg.manifest.entryChapterKey}" does not exist in chapters`
    });
  } else if (!entryChapter.availableFromStart) {
    issues.push({
      code: "F-REACH-CHAPTER",
      severity: "fatal",
      path: "/manifest/entryChapterKey",
      entityKey: entryChapter.key,
      message: `Entry chapter "${entryChapter.key}" must have availableFromStart: true`
    });
  }

  if (!agentMap.has("general")) {
    issues.push({
      code: "F-BROKEN-REF",
      severity: "fatal",
      path: "/agents",
      entityKey: "general",
      message: 'Case must define a "general" investigation desk agent'
    });
  }

  // Chapters paragraph & unlockActKey integrity
  pkg.chapters.forEach((ch, chIdx) => {
    if (ch.unlockActKey !== null && !actMap.has(ch.unlockActKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/chapters/${chIdx}/unlockActKey`,
        entityKey: ch.key,
        message: `Chapter "${ch.key}" references unknown unlockActKey "${ch.unlockActKey}"`
      });
    }
    ch.paragraphs.forEach((p, pIdx) => {
      if (p.index !== pIdx) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/chapters/${chIdx}/paragraphs/${pIdx}/index`,
          entityKey: ch.key,
          message: `Chapter "${ch.key}" paragraph index ${p.index} is not sequential (expected ${pIdx})`
        });
      }
      const nfcLen = p.text.normalize("NFC").length;
      if (p.charCount !== nfcLen) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/chapters/${chIdx}/paragraphs/${pIdx}/charCount`,
          entityKey: ch.key,
          message: `Chapter "${ch.key}" paragraph ${pIdx} charCount (${p.charCount}) != UTF-16 NFC length (${nfcLen})`
        });
      }
    });
  });

  // Acts refs
  pkg.acts.forEach((act, actIdx) => {
    for (const ak of act.availableAgentKeys) {
      if (!agentMap.has(ak)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/acts/${actIdx}/availableAgentKeys`,
          entityKey: act.key,
          message: `Act "${act.key}" references unknown agent "${ak}"`
        });
      }
    }
    for (const fk of act.lockedFactKeys) {
      if (!factMap.has(fk)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/acts/${actIdx}/lockedFactKeys`,
          entityKey: act.key,
          message: `Act "${act.key}" locks unknown fact "${fk}"`
        });
      }
    }
  });

  // Scenes refs
  pkg.scenes.forEach((scene, sIdx) => {
    if (!actMap.has(scene.actKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/scenes/${sIdx}/actKey`,
        entityKey: scene.key,
        message: `Scene "${scene.key}" references unknown act "${scene.actKey}"`
      });
    }
    scene.interactableObjects.forEach((obj, oIdx) => {
      for (const fk of obj.unlocksFactKeys) {
        if (!factMap.has(fk)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/scenes/${sIdx}/interactableObjects/${oIdx}/unlocksFactKeys`,
            entityKey: scene.key,
            message: `Scene "${scene.key}" object "${obj.id}" references unknown fact "${fk}"`
          });
        }
      }
      for (const ck of obj.unlocksClueKeys) {
        if (!clueMap.has(ck)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/scenes/${sIdx}/interactableObjects/${oIdx}/unlocksClueKeys`,
            entityKey: scene.key,
            message: `Scene "${scene.key}" object "${obj.id}" references unknown clue "${ck}"`
          });
        }
      }
    });
  });

  // Clues refs
  pkg.clues.forEach((clue, cIdx) => {
    const r = clue.unlockRule;
    if (r.agentKey && !agentMap.has(r.agentKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/clues/${cIdx}/unlockRule/agentKey`,
        entityKey: clue.key,
        message: `Clue "${clue.key}" references unknown agent "${r.agentKey}"`
      });
    }
    if (r.chapterKey && !chapterMap.has(r.chapterKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/clues/${cIdx}/unlockRule/chapterKey`,
        entityKey: clue.key,
        message: `Clue "${clue.key}" references unknown chapter "${r.chapterKey}"`
      });
    }
    if (r.sceneKey && !sceneMap.has(r.sceneKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/clues/${cIdx}/unlockRule/sceneKey`,
        entityKey: clue.key,
        message: `Clue "${clue.key}" references unknown scene "${r.sceneKey}"`
      });
    }
    for (const fk of r.requiresFactKeys) {
      if (!factMap.has(fk)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/clues/${cIdx}/unlockRule/requiresFactKeys`,
          entityKey: clue.key,
          message: `Clue "${clue.key}" requires unknown fact "${fk}"`
        });
      }
    }
    for (const ck of r.requiresClueKeys) {
      if (!clueMap.has(ck)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/clues/${cIdx}/unlockRule/requiresClueKeys`,
          entityKey: clue.key,
          message: `Clue "${clue.key}" requires unknown clue "${ck}"`
        });
      }
    }
  });

  // Contradictions refs
  pkg.contradictions.forEach((contra, idx) => {
    for (const fk of contra.factKeys) {
      const f = factMap.get(fk);
      if (!f) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/contradictions/${idx}/factKeys`,
          entityKey: contra.key,
          message: `Contradiction "${contra.key}" references unknown fact "${fk}"`
        });
      } else if (f.visibility === "truth" || f.visibility === "private") {
        issues.push({
          code: "F-REACH-EVIDENCE",
          severity: "fatal",
          path: `/contradictions/${idx}/factKeys`,
          entityKey: contra.key,
          message: `Contradiction "${contra.key}" depends on ${f.visibility} fact "${fk}", which can never be unlocked during investigation`,
          suggestion: `Replace "${fk}" with an unlocked/public investigation fact or change its visibility to "unlocked" if it is discoverable before accusation.`
        });
      }
    }
    for (const ck of contra.clueKeys) {
      if (!clueMap.has(ck)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/contradictions/${idx}/clueKeys`,
          entityKey: contra.key,
          message: `Contradiction "${contra.key}" references unknown clue "${ck}"`
        });
      }
    }
    for (const ak of contra.agentKeys) {
      if (!agentMap.has(ak)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/contradictions/${idx}/agentKeys`,
          entityKey: contra.key,
          message: `Contradiction "${contra.key}" references unknown agent "${ak}"`
        });
      }
    }
  });

  // Agents revealRules & pressureProfile refs
  pkg.agents.forEach((agent, aIdx) => {
    agent.revealRules.forEach((rule, rIdx) => {
      const targetFact = factMap.get(rule.factKey);
      if (!targetFact) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/agents/${aIdx}/revealRules/${rIdx}/factKey`,
          entityKey: agent.key,
          message: `Agent "${agent.key}" revealRule "${rule.id}" references unknown fact "${rule.factKey}"`
        });
      } else if (targetFact.visibility === "truth" || targetFact.visibility === "private") {
        issues.push({
          code: "F-CULPRIT-SPOILER",
          severity: "fatal",
          path: `/agents/${aIdx}/revealRules/${rIdx}/factKey`,
          entityKey: agent.key,
          message: `Agent "${agent.key}" revealRule "${rule.id}" targets ${targetFact.visibility} fact "${rule.factKey}", violating constructional isolation`
        });
      }
      if (rule.requiresActKey && !actMap.has(rule.requiresActKey)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/agents/${aIdx}/revealRules/${rIdx}/requiresActKey`,
          entityKey: agent.key,
          message: `revealRule "${rule.id}" references unknown act "${rule.requiresActKey}"`
        });
      }
      for (const ck of rule.requiresClueKeys) {
        if (!clueMap.has(ck)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/agents/${aIdx}/revealRules/${rIdx}/requiresClueKeys`,
            entityKey: agent.key,
            message: `revealRule "${rule.id}" references unknown clue "${ck}"`
          });
        }
      }
      for (const fk of rule.requiresFactKeys) {
        if (!factMap.has(fk)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/agents/${aIdx}/revealRules/${rIdx}/requiresFactKeys`,
            entityKey: agent.key,
            message: `revealRule "${rule.id}" references unknown fact "${fk}"`
          });
        }
      }
      for (const ck of rule.requiresContradictionKeys) {
        if (!contraMap.has(ck)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/agents/${aIdx}/revealRules/${rIdx}/requiresContradictionKeys`,
            entityKey: agent.key,
            message: `revealRule "${rule.id}" references unknown contradiction "${ck}"`
          });
        }
      }
    });

    agent.pressureProfile.increaseRules.forEach((pRule, pIdx) => {
      for (const ck of pRule.clueKeys) {
        if (!clueMap.has(ck)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/clueKeys`,
            entityKey: agent.key,
            message: `pressure rule "${pRule.id}" references unknown clue "${ck}"`
          });
        }
      }
      for (const fk of pRule.factKeys) {
        if (!factMap.has(fk)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/factKeys`,
            entityKey: agent.key,
            message: `pressure rule "${pRule.id}" references unknown fact "${fk}"`
          });
        }
      }
      for (const ck of pRule.contradictionKeys) {
        if (!contraMap.has(ck)) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/contradictionKeys`,
            entityKey: agent.key,
            message: `pressure rule "${pRule.id}" references unknown contradiction "${ck}"`
          });
        }
      }
    });
  });

  // Relationships refs
  pkg.relationships.forEach((rel, idx) => {
    if (!agentMap.has(rel.fromAgentKey) || !agentMap.has(rel.toAgentKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/relationships/${idx}`,
        message: `Relationship references unknown agent (${rel.fromAgentKey} -> ${rel.toAgentKey})`
      });
    }
    for (const fk of rel.knownFactKeysAboutOther) {
      if (!factMap.has(fk)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/relationships/${idx}/knownFactKeysAboutOther`,
          message: `Relationship references unknown fact "${fk}"`
        });
      }
    }
  });

  // ActGates refs
  pkg.actGates.forEach((gate, gIdx) => {
    if (!actMap.has(gate.fromActKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/actGates/${gIdx}/fromActKey`,
        entityKey: gate.key,
        message: `Act gate "${gate.key}" references unknown fromActKey "${gate.fromActKey}"`
      });
    }
    if (!actMap.has(gate.toActKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/actGates/${gIdx}/toActKey`,
        entityKey: gate.key,
        message: `Act gate "${gate.key}" references unknown toActKey "${gate.toActKey}"`
      });
    }
    if (gate.unlockChapterKey !== null && !chapterMap.has(gate.unlockChapterKey)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: `/actGates/${gIdx}/unlockChapterKey`,
        entityKey: gate.key,
        message: `Act gate "${gate.key}" references unknown unlockChapterKey "${gate.unlockChapterKey}"`
      });
    }
    for (const ck of gate.requiredClueKeys) {
      if (!clueMap.has(ck)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/actGates/${gIdx}/requiredClueKeys`,
          entityKey: gate.key,
          message: `Act gate "${gate.key}" requires unknown clue "${ck}"`
        });
      }
    }
    for (const fk of gate.requiredFactKeys) {
      if (!factMap.has(fk)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/actGates/${gIdx}/requiredFactKeys`,
          entityKey: gate.key,
          message: `Act gate "${gate.key}" requires unknown fact "${fk}"`
        });
      }
    }
    for (const ck of gate.requiredContradictionKeys) {
      if (!contraMap.has(ck)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/actGates/${gIdx}/requiredContradictionKeys`,
          entityKey: gate.key,
          message: `Act gate "${gate.key}" requires unknown contradiction "${ck}"`
        });
      }
    }
    for (const ak of gate.requiredNpcInteractions) {
      if (!agentMap.has(ak)) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/actGates/${gIdx}/requiredNpcInteractions`,
          entityKey: gate.key,
          message: `Act gate "${gate.key}" requires unknown NPC "${ak}"`
        });
      }
    }
    for (const req of gate.requiredSceneInteractions) {
      const sepIdx = req.indexOf(":");
      const sceneKey = sepIdx === -1 ? req : req.slice(0, sepIdx);
      const scene = sceneMap.get(sceneKey);
      if (!scene) {
        issues.push({
          code: "F-BROKEN-REF",
          severity: "fatal",
          path: `/actGates/${gIdx}/requiredSceneInteractions`,
          entityKey: gate.key,
          message: `Act gate "${gate.key}" requires unknown scene "${sceneKey}"`
        });
      } else if (sepIdx !== -1) {
        const objRef = req.slice(sepIdx + 1);
        const found = scene.interactableObjects.some(
          (o) => o.id === objRef || o.name === objRef
        );
        if (!found) {
          issues.push({
            code: "F-BROKEN-REF",
            severity: "fatal",
            path: `/actGates/${gIdx}/requiredSceneInteractions`,
            entityKey: gate.key,
            message: `Act gate "${gate.key}" requires unknown object "${objRef}" in scene "${sceneKey}"`
          });
        }
      }
    }
  });

  // Truth refs
  if (!victimMap.has(pkg.truth.victimKey)) {
    issues.push({
      code: "F-BROKEN-REF",
      severity: "fatal",
      path: "/truth/victimKey",
      entityKey: pkg.truth.victimKey,
      message: `Truth references unknown victimKey "${pkg.truth.victimKey}"`
    });
  }
  if (pkg.truth.culpritKind === "non_npc_entity" && pkg.truth.culpritAgentKey !== null) {
    issues.push({
      code: "F-CULPRIT-SPOILER",
      severity: "fatal",
      path: "/truth/culpritAgentKey",
      message: `culpritKind "non_npc_entity" must set culpritAgentKey to null`
    });
  }
  if (pkg.truth.culpritAgentKey !== null && !agentMap.has(pkg.truth.culpritAgentKey)) {
    issues.push({
      code: "F-BROKEN-REF",
      severity: "fatal",
      path: "/truth/culpritAgentKey",
      entityKey: pkg.truth.culpritAgentKey,
      message: `Truth culpritAgentKey "${pkg.truth.culpritAgentKey}" does not exist in agents`
    });
  }
  for (const key of pkg.truth.decisiveEvidenceKeys) {
    if (!clueMap.has(key) && !contraMap.has(key) && !factMap.has(key)) {
      issues.push({
        code: "F-BROKEN-REF",
        severity: "fatal",
        path: "/truth/decisiveEvidenceKeys",
        entityKey: key,
        message: `Truth decisiveEvidenceKey "${key}" does not match any clue, contradiction, or fact`
      });
    }
  }

  // 3. Forward Fixed-Point Reachability Simulation
  const reachableActs = new Set<string>();
  const reachableChapters = new Set<string>();
  const reachableFacts = new Set<string>();
  const reachableClues = new Set<string>();
  const reachableContradictions = new Set<string>();
  const interactedNpcs = new Set<string>();
  const interactedScenes = new Set<string>();
  const agentMaxPressure = new Map<string, number>();
  const agentTriggeredPressure = new Map<string, Set<string>>();

  for (const agent of pkg.agents) {
    agentMaxPressure.set(agent.key, agent.pressureProfile.baseline);
    agentTriggeredPressure.set(agent.key, new Set<string>());
  }

  const entryAct = actMap.get(pkg.manifest.entryActKey);
  if (entryAct) {
    reachableActs.add(entryAct.key);
    const entryLocked = new Set(entryAct.lockedFactKeys);
    for (const fact of pkg.facts) {
      if (fact.visibility === "public" && !entryLocked.has(fact.key)) {
        reachableFacts.add(fact.key);
      }
    }
  }

  for (const ch of pkg.chapters) {
    if (ch.availableFromStart) {
      reachableChapters.add(ch.key);
    }
  }

  const isFactUnlockedInSomeReachableAct = (factKey: string, requiredAgentKey?: string): boolean => {
    for (const actKey of reachableActs) {
      const act = actMap.get(actKey);
      if (!act) continue;
      if (requiredAgentKey && !act.availableAgentKeys.includes(requiredAgentKey)) continue;
      if (!act.lockedFactKeys.includes(factKey)) return true;
    }
    return false;
  };

  const isClueUnlockedInSomeReachableAct = (
    clueKey: string,
    requiredAgentKey?: string
  ): boolean => {
    const clue = clueMap.get(clueKey);
    if (!clue) return false;
    for (const actKey of reachableActs) {
      const act = actMap.get(actKey);
      if (!act) continue;
      if (requiredAgentKey && !act.availableAgentKeys.includes(requiredAgentKey)) continue;
      if (!isClueActLocked(pkg, clue, new Set(act.lockedFactKeys))) return true;
    }
    return false;
  };

  for (let iter = 0; iter < 100; iter += 1) {
    let changed = false;

    // (a) Reachable agents in reachable acts
    const reachableAgents = new Set<string>();
    for (const actKey of reachableActs) {
      const act = actMap.get(actKey);
      if (!act) continue;
      for (const ak of act.availableAgentKeys) {
        reachableAgents.add(ak);
        const ag = agentMap.get(ak);
        if (ag && ag.type === "npc" && !interactedNpcs.has(ak)) {
          interactedNpcs.add(ak);
          changed = true;
        }
      }
      // Public facts unlocked in this act
      const lockedSet = new Set(act.lockedFactKeys);
      for (const fact of pkg.facts) {
        if (fact.visibility === "public" && !lockedSet.has(fact.key) && !reachableFacts.has(fact.key)) {
          reachableFacts.add(fact.key);
          changed = true;
        }
      }
    }

    // (b) Story clues from reachable chapters
    for (const clue of pkg.clues) {
      if (clue.unlockRule.trigger !== "story" || reachableClues.has(clue.key)) continue;
      if (clue.unlockRule.chapterKey && !reachableChapters.has(clue.unlockRule.chapterKey)) continue;
      if (!isClueUnlockedInSomeReachableAct(clue.key)) continue;
      if (
        clue.unlockRule.requiresFactKeys.every((fk) => reachableFacts.has(fk)) &&
        clue.unlockRule.requiresClueKeys.every((ck) => reachableClues.has(ck))
      ) {
        reachableClues.add(clue.key);
        changed = true;
      }
    }

    // (c) Scene inspections in reachable acts
    for (const scene of pkg.scenes) {
      if (!reachableActs.has(scene.actKey)) continue;
      for (const obj of scene.interactableObjects) {
        const keyByName = `${scene.key}:${obj.name}`;
        const keyById = `${scene.key}:${obj.id}`;
        if (!interactedScenes.has(keyByName)) {
          interactedScenes.add(keyByName);
          changed = true;
        }
        if (!interactedScenes.has(keyById)) {
          interactedScenes.add(keyById);
          changed = true;
        }
        if (!interactedScenes.has(scene.key)) {
          interactedScenes.add(scene.key);
          changed = true;
        }

        for (const fk of obj.unlocksFactKeys) {
          const fact = factMap.get(fk);
          if (!fact || fact.visibility === "truth" || fact.visibility === "private") continue;
          if (reachableFacts.has(fk)) continue;
          if (isFactUnlockedInSomeReachableAct(fk)) {
            reachableFacts.add(fk);
            changed = true;
          }
        }

        for (const ck of obj.unlocksClueKeys) {
          if (reachableClues.has(ck)) continue;
          if (isClueUnlockedInSomeReachableAct(ck)) {
            reachableClues.add(ck);
            changed = true;
          }
        }

        // scene-inspect clues matching this scene/object
        for (const clue of pkg.clues) {
          if (clue.unlockRule.trigger !== "scene-inspect" || reachableClues.has(clue.key)) continue;
          if (clue.unlockRule.sceneKey !== scene.key) continue;
          if (
            clue.unlockRule.objectId &&
            clue.unlockRule.objectId !== obj.id &&
            clue.unlockRule.objectId !== obj.name
          ) {
            continue;
          }
          if (!isClueUnlockedInSomeReachableAct(clue.key)) continue;
          if (
            clue.unlockRule.requiresFactKeys.every((fk) => reachableFacts.has(fk)) &&
            clue.unlockRule.requiresClueKeys.every((ck) => reachableClues.has(ck))
          ) {
            reachableClues.add(clue.key);
            changed = true;
          }
        }
      }
    }

    // (d) Agent-response clues, pressure increase rules, and revealRules
    for (const agentKey of reachableAgents) {
      const agent = agentMap.get(agentKey);
      if (!agent) continue;

      // Agent-response clues
      for (const clue of pkg.clues) {
        if (clue.unlockRule.trigger !== "agent-response" || reachableClues.has(clue.key)) continue;
        if (clue.unlockRule.agentKey && clue.unlockRule.agentKey !== agentKey) continue;
        if (!isClueUnlockedInSomeReachableAct(clue.key, agentKey)) continue;
        if (
          clue.unlockRule.requiresFactKeys.every((fk) => reachableFacts.has(fk)) &&
          clue.unlockRule.requiresClueKeys.every((ck) => reachableClues.has(ck))
        ) {
          reachableClues.add(clue.key);
          changed = true;
        }
      }

      // Pressure increase rules
      const triggered = agentTriggeredPressure.get(agentKey)!;
      for (const pRule of agent.pressureProfile.increaseRules) {
        if (triggered.has(pRule.id)) continue;
        const hasCond =
          pRule.clueKeys.length > 0 ||
          pRule.factKeys.length > 0 ||
          pRule.contradictionKeys.length > 0;
        const ok =
          !hasCond ||
          pRule.clueKeys.some((ck) => reachableClues.has(ck)) ||
          pRule.factKeys.some((fk) => reachableFacts.has(fk)) ||
          pRule.contradictionKeys.some((ck) => reachableContradictions.has(ck));
        if (ok) {
          triggered.add(pRule.id);
          agentMaxPressure.set(agentKey, (agentMaxPressure.get(agentKey) ?? 0) + pRule.delta);
          changed = true;
        }
      }

      // Reveal rules
      const currentPressure = agentMaxPressure.get(agentKey) ?? 0;
      for (const rule of agent.revealRules) {
        const fact = factMap.get(rule.factKey);
        if (!fact || fact.visibility === "truth" || fact.visibility === "private") continue;
        if (reachableFacts.has(fact.key)) continue;
        if (!isFactUnlockedInSomeReachableAct(fact.key, agentKey)) continue;
        if (rule.requiresActKey && !reachableActs.has(rule.requiresActKey)) continue;
        if (
          rule.requiresPressureAtLeast !== undefined &&
          currentPressure < rule.requiresPressureAtLeast
        ) {
          continue;
        }
        if (!rule.requiresClueKeys.every((ck) => reachableClues.has(ck))) continue;
        if (!rule.requiresFactKeys.every((fk) => reachableFacts.has(fk))) continue;
        if (!rule.requiresContradictionKeys.every((ck) => reachableContradictions.has(ck))) continue;

        reachableFacts.add(fact.key);
        changed = true;
      }
    }

    // (e) System clues
    for (const clue of pkg.clues) {
      if (clue.unlockRule.trigger !== "system" || reachableClues.has(clue.key)) continue;
      if (!isClueUnlockedInSomeReachableAct(clue.key)) continue;
      const hasPrereqs =
        clue.unlockRule.requiresFactKeys.length > 0 || clue.unlockRule.requiresClueKeys.length > 0;
      if (!hasPrereqs) continue;
      if (
        clue.unlockRule.requiresFactKeys.every((fk) => reachableFacts.has(fk)) &&
        clue.unlockRule.requiresClueKeys.every((ck) => reachableClues.has(ck))
      ) {
        reachableClues.add(clue.key);
        changed = true;
      }
    }

    // (f) Contradictions
    for (const contra of pkg.contradictions) {
      if (reachableContradictions.has(contra.key)) continue;
      const allFactsReachable = contra.factKeys.every((fk) => {
        const f = factMap.get(fk);
        if (!f || f.visibility === "truth" || f.visibility === "private") return false;
        return reachableFacts.has(fk);
      });
      if (allFactsReachable) {
        reachableContradictions.add(contra.key);
        changed = true;
      }
    }

    // (g) Act gates
    for (const gate of pkg.actGates) {
      if (!reachableActs.has(gate.fromActKey) || reachableActs.has(gate.toActKey)) continue;
      const cluesOk = gate.requiredClueKeys.every((ck) => reachableClues.has(ck));
      const factsOk = gate.requiredFactKeys.every((fk) => reachableFacts.has(fk));
      const contrasOk = gate.requiredContradictionKeys.every((ck) =>
        reachableContradictions.has(ck)
      );
      const npcsOk = gate.requiredNpcInteractions.every((ak) => interactedNpcs.has(ak));
      const scenesOk = gate.requiredSceneInteractions.every((req) =>
        matchesSceneInteractionRequirement(req, interactedScenes, pkg)
      );

      if (cluesOk && factsOk && contrasOk && npcsOk && scenesOk) {
        reachableActs.add(gate.toActKey);
        changed = true;
        for (const ch of pkg.chapters) {
          if (
            ch.unlockActKey === gate.toActKey ||
            (gate.unlockChapterKey !== null && ch.key === gate.unlockChapterKey)
          ) {
            if (!reachableChapters.has(ch.key)) {
              reachableChapters.add(ch.key);
              changed = true;
            }
          }
        }
      }
    }

    if (!changed) break;
  }

  // 4. Deadlock cycle detection on dependency graph
  const depGraph = new Map<string, Set<string>>();
  const addDepEdge = (from: string, to: string) => {
    let set = depGraph.get(from);
    if (!set) {
      set = new Set<string>();
      depGraph.set(from, set);
    }
    set.add(to);
  };

  for (const gate of pkg.actGates) {
    const actNode = `act:${gate.toActKey}`;
    addDepEdge(actNode, `act:${gate.fromActKey}`);
    for (const ck of gate.requiredClueKeys) addDepEdge(actNode, `clue:${ck}`);
    for (const fk of gate.requiredFactKeys) addDepEdge(actNode, `fact:${fk}`);
    for (const ck of gate.requiredContradictionKeys) addDepEdge(actNode, `contradiction:${ck}`);
    for (const req of gate.requiredSceneInteractions) {
      const sceneKey = req.includes(":") ? req.slice(0, req.indexOf(":")) : req;
      const scene = sceneMap.get(sceneKey);
      if (scene) addDepEdge(actNode, `act:${scene.actKey}`);
    }
  }

  for (const contra of pkg.contradictions) {
    for (const fk of contra.factKeys) {
      addDepEdge(`contradiction:${contra.key}`, `fact:${fk}`);
    }
  }

  for (const clue of pkg.clues) {
    for (const fk of clue.unlockRule.requiresFactKeys) {
      addDepEdge(`clue:${clue.key}`, `fact:${fk}`);
    }
    for (const ck of clue.unlockRule.requiresClueKeys) {
      addDepEdge(`clue:${clue.key}`, `clue:${ck}`);
    }
  }

  // Only add fact->prereq edges when EVERY path to a fact requires that prereq (avoiding false cycles when an alternate path exists)
  const factUnlockSources = new Map<string, Array<{ deps: string[] }>>();
  for (const scene of pkg.scenes) {
    for (const obj of scene.interactableObjects) {
      for (const fk of obj.unlocksFactKeys) {
        const arr = factUnlockSources.get(fk) ?? [];
        arr.push({ deps: [`act:${scene.actKey}`] });
        factUnlockSources.set(fk, arr);
      }
    }
  }
  for (const agent of pkg.agents) {
    for (const rule of agent.revealRules) {
      const deps: string[] = [];
      if (rule.requiresActKey) deps.push(`act:${rule.requiresActKey}`);
      for (const ck of rule.requiresClueKeys) deps.push(`clue:${ck}`);
      for (const fk of rule.requiresFactKeys) deps.push(`fact:${fk}`);
      for (const ck of rule.requiresContradictionKeys) deps.push(`contradiction:${ck}`);
      const arr = factUnlockSources.get(rule.factKey) ?? [];
      arr.push({ deps });
      factUnlockSources.set(rule.factKey, arr);
    }
  }

  for (const [fk, sources] of factUnlockSources.entries()) {
    if (sources.length === 1) {
      for (const dep of sources[0]!.deps) {
        addDepEdge(`fact:${fk}`, dep);
      }
    } else if (sources.length > 1) {
      // Intersect dependencies common to all unlock sources
      const firstSet = new Set(sources[0]!.deps);
      for (const dep of firstSet) {
        if (sources.every((s) => s.deps.includes(dep))) {
          addDepEdge(`fact:${fk}`, dep);
        }
      }
    }
  }

  const deadlockCycles = detectCyclesInGraph(depGraph);
  for (const cycle of deadlockCycles) {
    issues.push({
      code: "F-NO-DEADLOCK-CYCLE",
      severity: "fatal",
      path: "/actGates",
      message: `Deadlock dependency cycle detected: ${cycle.join(" -> ")}`,
      suggestion: "Break the circular requirement between acts, scenes, revealRules, clues, or contradictions."
    });
  }

  // 5. Report reachability failures
  const unreachableActKeys = pkg.acts
    .map((a) => a.key)
    .filter((k) => !reachableActs.has(k));
  for (const actKey of unreachableActKeys) {
    issues.push({
      code: "F-REACH-ACT",
      severity: "fatal",
      path: `/acts/${pkg.acts.findIndex((a) => a.key === actKey)}`,
      entityKey: actKey,
      message: `Act "${actKey}" is unreachable from entryActKey "${pkg.manifest.entryActKey}"`,
      suggestion: "Verify all incoming actGate requirements (clues, facts, contradictions, NPCs, scenes) are unlockable in prior acts."
    });
  }

  const unreachableChapterKeys = pkg.chapters
    .map((c) => c.key)
    .filter((k) => !reachableChapters.has(k));
  for (const chKey of unreachableChapterKeys) {
    issues.push({
      code: "F-REACH-CHAPTER",
      severity: "fatal",
      path: `/chapters/${pkg.chapters.findIndex((c) => c.key === chKey)}`,
      entityKey: chKey,
      message: `Chapter "${chKey}" is unreachable (neither availableFromStart nor unlocked by a reachable act/gate)`,
      suggestion: "Set availableFromStart: true or bind unlockActKey / gate.unlockChapterKey to a reachable act."
    });
  }

  const missingDecisiveEvidenceKeys = pkg.truth.decisiveEvidenceKeys.filter(
    (k) => !reachableClues.has(k) && !reachableFacts.has(k) && !reachableContradictions.has(k)
  );
  for (const key of missingDecisiveEvidenceKeys) {
    issues.push({
      code: "F-REACH-EVIDENCE",
      severity: "fatal",
      path: "/truth/decisiveEvidenceKeys",
      entityKey: key,
      message: `Decisive evidence "${key}" is unreachable during investigation`
    });
  }

  // 6. Accusation coverage & short-answer checks
  pkg.accusationQuestions.forEach((q, qIdx) => {
    for (const ans of q.answerSpec.acceptedAnswers) {
      if (ans.trim().length <= 1) {
        issues.push({
          code: "F-SHORT-ANSWER",
          severity: "fatal",
          path: `/accusationQuestions/${qIdx}/answerSpec/acceptedAnswers`,
          entityKey: q.key,
          message: `Accusation question "${q.key}" contains overly short acceptedAnswer "${ans}" (<= 1 char), risking trivial false positives`,
          suggestion: "Use specific multi-character phrases (e.g., 遗产/债务/毒蛇) instead of single characters."
        });
      }
    }

    for (const ck of q.answerSpec.supportingClueKeys) {
      if (!clueMap.has(ck)) {
        issues.push({
          code: "F-ACCUSE-COVERAGE",
          severity: "fatal",
          path: `/accusationQuestions/${qIdx}/answerSpec/supportingClueKeys`,
          entityKey: q.key,
          message: `Accusation question "${q.key}" references unknown supporting clue "${ck}"`
        });
      } else if (!reachableClues.has(ck)) {
        issues.push({
          code: "F-ACCUSE-COVERAGE",
          severity: "fatal",
          path: `/accusationQuestions/${qIdx}/answerSpec/supportingClueKeys`,
          entityKey: q.key,
          message: `Accusation question "${q.key}" relies on unreachable supporting clue "${ck}"`
        });
      }
    }

    for (const fk of q.answerSpec.supportingFactKeys) {
      if (!factMap.has(fk)) {
        issues.push({
          code: "F-ACCUSE-COVERAGE",
          severity: "fatal",
          path: `/accusationQuestions/${qIdx}/answerSpec/supportingFactKeys`,
          entityKey: q.key,
          message: `Accusation question "${q.key}" references unknown supporting fact "${fk}"`
        });
      } else if (!reachableFacts.has(fk)) {
        issues.push({
          code: "F-ACCUSE-COVERAGE",
          severity: "fatal",
          path: `/accusationQuestions/${qIdx}/answerSpec/supportingFactKeys`,
          entityKey: q.key,
          message: `Accusation question "${q.key}" relies on unreachable supporting fact "${fk}"`
        });
      }
    }
  });

  // 7. Spoiler checks: F-CULPRIT-SPOILER & F-CHAPTER-SPOILER & W-COVER-OVERLAP
  const truthMethodClauses = splitSignificantClauses(pkg.truth.method, 10);
  const truthMotiveClauses = splitSignificantClauses(pkg.truth.motive, 10);
  const truthFactTexts = pkg.facts
    .filter((f) => f.visibility === "truth")
    .map((f) => normalizeCompact(f.text))
    .filter((t) => t.length >= 12);

  // Check public facts don't verbatim contain truth facts
  pkg.facts.forEach((f, fIdx) => {
    if (f.visibility !== "public") return;
    const norm = normalizeCompact(f.text);
    for (const tText of truthFactTexts) {
      if (norm.includes(tText)) {
        issues.push({
          code: "F-CULPRIT-SPOILER",
          severity: "fatal",
          path: `/facts/${fIdx}/text`,
          entityKey: f.key,
          message: `Public fact "${f.key}" leaks truth fact verbatim`
        });
      }
    }
  });

  // Check culprit coverStory / publicBackground
  if (pkg.truth.culpritKind === "npc" && pkg.truth.culpritAgentKey) {
    const culpritIdx = pkg.agents.findIndex((a) => a.key === pkg.truth.culpritAgentKey);
    const culprit = pkg.agents[culpritIdx];
    if (culprit) {
      const publicBlob = normalizeCompact(
        [...culprit.publicBackground, ...culprit.coverStory].join(" ")
      );
      for (const clause of [...truthMethodClauses, ...truthMotiveClauses]) {
        if (clause.length >= 12 && publicBlob.includes(clause)) {
          issues.push({
            code: "F-CULPRIT-SPOILER",
            severity: "fatal",
            path: `/agents/${culpritIdx}/coverStory`,
            entityKey: culprit.key,
            message: `Culprit agent "${culprit.key}" publicBackground/coverStory leaks truth clause`
          });
          break;
        }
      }
    }
  }

  // Check availableFromStart chapters for direct truth spoilers
  pkg.chapters.forEach((ch, chIdx) => {
    if (!ch.availableFromStart) return;
    const normBody = normalizeCompact(ch.bodyMarkdown);
    const methodNorm = normalizeCompact(pkg.truth.method);
    const motiveNorm = normalizeCompact(pkg.truth.motive);
    if (
      (methodNorm.length >= 16 && normBody.includes(methodNorm)) ||
      (motiveNorm.length >= 16 && normBody.includes(motiveNorm)) ||
      truthFactTexts.some((t) => t.length >= 16 && normBody.includes(t))
    ) {
      issues.push({
        code: "F-CHAPTER-SPOILER",
        severity: "fatal",
        path: `/chapters/${chIdx}/bodyMarkdown`,
        entityKey: ch.key,
        message: `Starting chapter "${ch.key}" directly contains truth method/motive or truth fact text`
      });
    }
  });

  // Check W-COVER-OVERLAP (coverStory overlapping guardrailSecrets)
  pkg.agents.forEach((agent, aIdx) => {
    if (agent.coverStory.length === 0 || agent.guardrailSecrets.length === 0) return;
    const secretSpans = agent.guardrailSecrets.flatMap((s) => {
      const clauses = splitSignificantClauses(s, 6);
      const full = normalizeCompact(s);
      if (clauses.length === 0 && full.length >= 4) {
        return [full];
      }
      return clauses;
    });
    for (const cover of agent.coverStory) {
      const normCover = normalizeCompact(cover);
      const overlap = secretSpans.find((sc) => normCover.includes(sc));
      if (overlap) {
        issues.push({
          code: "W-COVER-OVERLAP",
          severity: "warning",
          path: `/agents/${aIdx}/coverStory`,
          entityKey: agent.key,
          message: `Agent "${agent.key}" coverStory overlaps with guardrailSecrets ("${overlap.slice(0, 16)}")`,
          suggestion: "Rewrite coverStory as the character's outward alibi/excuse without repeating secret phrases."
        });
        break;
      }
    }
  });

  // Check W-PUBLIC-ROLE-META (spoiler or internal meta-jargon leaking in publicRole)
  const PUBLIC_ROLE_META_TERMS = [
    "真凶",
    "最终嫌疑人",
    "核心嫌疑人",
    "最可疑",
    "证词模块",
    "受限导师",
    "不替玩家破案",
    "不能替玩家破案",
    "低信息证人",
    "路由到",
    "被误捕",
    "盗信者",
    "猩猩主人",
    "断领巾主人"
  ];
  const PUBLIC_ROLE_META_WORD_RE = /\bagent\b/i;

  pkg.agents.forEach((agent, aIdx) => {
    const rawRole = agent.publicRole.normalize("NFC");
    const matchedTerm =
      PUBLIC_ROLE_META_TERMS.find((term) => rawRole.includes(term)) ??
      (PUBLIC_ROLE_META_WORD_RE.test(rawRole) ? "agent" : null);
    if (matchedTerm) {
      issues.push({
        code: "W-PUBLIC-ROLE-META",
        severity: "warning",
        path: `/agents/${aIdx}/publicRole`,
        entityKey: agent.key,
        message: `Agent "${agent.key}" publicRole contains spoiler or internal meta term ("${matchedTerm}")`,
        suggestion:
          "Rewrite publicRole as an in-world, spoiler-free character description without internal system jargon."
      });
    }
  });

  const fatalCount = issues.filter((i) => i.severity === "fatal").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  const reachability: ReachabilitySummary = {
    reachableActKeys: Array.from(reachableActs),
    unreachableActKeys,
    reachableChapterKeys: Array.from(reachableChapters),
    unreachableChapterKeys,
    reachableClueKeys: Array.from(reachableClues),
    reachableFactKeys: Array.from(reachableFacts),
    reachableContradictionKeys: Array.from(reachableContradictions),
    missingDecisiveEvidenceKeys,
    deadlockCycles
  };

  return {
    ok: fatalCount === 0,
    fatalCount,
    warningCount,
    issues,
    reachability
  };
}
