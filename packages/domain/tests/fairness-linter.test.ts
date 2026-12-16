import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { casePackageV2Schema, validationReportSchema, type CasePackageV2 } from "@new-novels/contracts";
import { lintCasePackageV2 } from "../src/index";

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

describe("fairness-linter", () => {
  for (const slug of CASE_SLUGS) {
    it(`[${slug}] passes casePackageV2Schema and lintCasePackageV2 with 0 fatals and 0 warnings`, () => {
      const raw = loadSeedCase(slug);
      const parsed = casePackageV2Schema.parse(raw);
      const report = validationReportSchema.parse(lintCasePackageV2(parsed));

      expect(report.ok).toBe(true);
      expect(report.fatalCount).toBe(0);
      expect(report.warningCount).toBe(0);
      expect(report.reachability?.unreachableActKeys).toEqual([]);
      expect(report.reachability?.unreachableChapterKeys).toEqual([]);
      expect(report.reachability?.missingDecisiveEvidenceKeys).toEqual([]);
      expect(report.reachability?.deadlockCycles).toEqual([]);
    });
  }

  it("detects F-REACH-ACT, F-REACH-CHAPTER, F-NO-DEADLOCK-CYCLE when a gate has a circular lock", () => {
    const pkg = loadSeedCase("hunters-lodge");
    // Lock a fact required by gate-opening-to-testimony inside act-opening AND require act-testimony to unlock it!
    const act1 = pkg.acts.find((a) => a.key === "act-opening")!;
    act1.lockedFactKeys.push("fact-close-shot-behind");
    const japp = pkg.agents.find((a) => a.key === "japp")!;
    const closeShotRule = japp.revealRules.find((r) => r.factKey === "fact-close-shot-behind")!;
    closeShotRule.requiresActKey = "act-testimony";
    // Remove scene-gun-room's alternate unlock so it's strictly deadlocked
    for (const obj of pkg.scenes.find((s) => s.key === "scene-gun-room")!.interactableObjects) {
      obj.unlocksFactKeys = obj.unlocksFactKeys.filter((k) => k !== "fact-close-shot-behind");
    }

    const report = lintCasePackageV2(pkg);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === "F-REACH-ACT")).toBe(true);
    expect(report.issues.some((i) => i.code === "F-REACH-CHAPTER")).toBe(true);
    expect(report.issues.some((i) => i.code === "F-NO-DEADLOCK-CYCLE")).toBe(true);
    expect(report.reachability!.deadlockCycles.length).toBeGreaterThan(0);
  });

  it("detects F-SHORT-ANSWER, F-CHAPTER-SPOILER, F-CULPRIT-SPOILER, and W-COVER-OVERLAP", () => {
    const pkg = loadSeedCase("hunters-lodge");

    // 1. Short single-char answer
    pkg.accusationQuestions[3]!.answerSpec.acceptedAnswers.push("钱");
    // 2. Starting chapter verbatim truth spoiler
    pkg.chapters[0]!.bodyMarkdown += `\n\n${pkg.truth.method}`;
    // 3. Culprit coverStory overlapping guardrailSecrets & truth
    const zoe = pkg.agents.find((a) => a.key === "zoe")!;
    zoe.coverStory.push(zoe.guardrailSecrets[0]!);
    zoe.coverStory.push(pkg.truth.method);

    const report = lintCasePackageV2(pkg);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === "F-SHORT-ANSWER")).toBe(true);
    expect(report.issues.some((i) => i.code === "F-CHAPTER-SPOILER")).toBe(true);
    expect(report.issues.some((i) => i.code === "F-CULPRIT-SPOILER")).toBe(true);
    expect(report.issues.some((i) => i.code === "W-COVER-OVERLAP")).toBe(true);
  });

  it("detects F-CULPRIT-SPOILER when non_npc_entity has a non-null culpritAgentKey", () => {
    const pkg = loadSeedCase("rue-morgue");
    pkg.truth.culpritAgentKey = "dupin";
    const report = lintCasePackageV2(pkg);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === "F-CULPRIT-SPOILER")).toBe(true);
  });

  it("detects F-REACH-EVIDENCE when decisive evidence is unreachable", () => {
    const pkg = loadSeedCase("purloined-letter");
    // Remove all unlock paths to clue-reversed-folds
    for (const s of pkg.scenes) {
      for (const o of s.interactableObjects) {
        o.unlocksClueKeys = o.unlocksClueKeys.filter((k) => k !== "clue-reversed-folds");
      }
    }
    const clue = pkg.clues.find((c) => c.key === "clue-reversed-folds")!;
    clue.unlockRule = {
      trigger: "system",
      topics: [],
      requiresFactKeys: ["fact-truth-culprit"],
      requiresClueKeys: []
    };

    const report = lintCasePackageV2(pkg);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === "F-REACH-EVIDENCE")).toBe(true);
    expect(report.reachability?.missingDecisiveEvidenceKeys).toContain("clue-reversed-folds");
  });
});
