import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { caseRecapDtoSchema, type CasePackageV2 } from "@new-novels/contracts";
import {
  applyJsonPatchWithReverse,
  buildAccusationRubricPrompt,
  buildCaseRecap,
  evaluateAccusationDeterministic,
  parseAccusationRubricResponse
} from "../src/index";

function loadSeedCase(slug: string): CasePackageV2 {
  const filePath = path.resolve(process.cwd(), "seed", "cases", `${slug}.v2.json`);
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as CasePackageV2;
}

describe("accusation grading & recap", () => {
  it("grades acceptedAnswers, requiredConcepts, partial matches, and blocks negated answers", () => {
    const hunters = loadSeedCase("hunters-lodge");
    const qCulprits = hunters.accusationQuestions[0]!;
    const qMotive = hunters.accusationQuestions[3]!;

    // Correct via requiredConcepts (both Zoe & Roger)
    expect(evaluateAccusationDeterministic(qCulprits, "真正策划并杀害佩斯的是佐伊和罗杰。").verdict).toBe("correct");

    // Partial when only 1 of 2 concept groups matched
    expect(evaluateAccusationDeterministic(qCulprits, "我觉得开枪的人可能是佐伊。").verdict).toBe("partial");

    // Negation window blocks inverted answers
    const negRes = evaluateAccusationDeterministic(qCulprits, "凶手绝对不是佐伊和罗杰，也不是哈弗林夫妇。");
    expect(negRes.verdict).toBe("wrong");
    expect(negRes.negationBlocked).toBe(true);

    // Contrastive positive phrasing still passes
    expect(
      evaluateAccusationDeterministic(qCulprits, "凶手不是黑胡子访客，而是佐伊和罗杰合谋。").verdict
    ).toBe("correct");

    // Short single char "钱" no longer passes motive question
    expect(evaluateAccusationDeterministic(qMotive, "钱").verdict).toBe("wrong");
    expect(evaluateAccusationDeterministic(qMotive, "为了继承佩斯的遗产并偿还罗杰的债务").verdict).toBe("correct");

    // rue-morgue: "不是人，是猩猩" allowed while "不是猩猩" blocked
    const rue = loadSeedCase("rue-morgue");
    const qRueCulprit = rue.accusationQuestions[0]!;
    expect(evaluateAccusationDeterministic(qRueCulprit, "不是人，是猩猩").verdict).toBe("correct");
    expect(evaluateAccusationDeterministic(qRueCulprit, "凶手不是猩猩").verdict).toBe("wrong");
  });

  it("builds rubric prompt and safely parses Tier-2 LLM JSON responses", () => {
    const hunters = loadSeedCase("hunters-lodge");
    const q = hunters.accusationQuestions[1]!;
    const prompt = buildAccusationRubricPrompt(q, "那个老女管家根本是妻子自己演的");
    expect(prompt).toContain(q.prompt);
    expect(prompt).toContain("那个老女管家根本是妻子自己演的");

    expect(
      parseAccusationRubricResponse('```json\n{"verdict":"correct","feedback":"准确指出伪装。"}\n```')
    ).toEqual({ verdict: "correct", feedback: "准确指出伪装。" });

    expect(parseAccusationRubricResponse("not valid json").verdict).toBe("wrong");
  });

  it("builds a schema-valid CaseRecapDto contrasting discovered vs missed clues", () => {
    const hunters = loadSeedCase("hunters-lodge");
    const recap = buildCaseRecap(
      hunters,
      {
        discoveredClueKeys: ["clue-agency-denial", "clue-zoe-actress"],
        discoveredFactKeys: ["fact-pace-shot", "fact-agency-denies-middleton"],
        discoveredContradictionKeys: ["contradiction-middleton-existence"]
      },
      {
        saveId: "11111111-1111-4111-8111-111111111111",
        solvedAt: "2026-12-16T10:00:00.000Z",
        totalTurns: 12,
        accusationAttempts: 4
      }
    );

    const validated = caseRecapDtoSchema.parse(recap);
    expect(validated.stats.discoveredClues).toBe(2);
    expect(validated.stats.totalClues).toBe(hunters.clues.length);
    expect(validated.missedClues.length).toBe(hunters.clues.length - 2);
    expect(validated.truth.decisiveEvidence.find((e) => e.key === "clue-agency-denial")?.discoveredByPlayer).toBe(true);
    expect(validated.truth.decisiveEvidence.find((e) => e.key === "clue-ealing-revolver")?.discoveredByPlayer).toBe(false);
    expect(validated.deductionChain.length).toBeGreaterThan(0);
    expect(validated.questionExplanations).toHaveLength(hunters.accusationQuestions.length);
  });
});

describe("applyJsonPatchWithReverse", () => {
  it("applies add/replace/remove immutably and produces exact lossless reverseOps", () => {
    const hunters = loadSeedCase("hunters-lodge");
    const originalCopy = structuredClone(hunters);

    const { nextDoc, reverseOps, diffSummary } = applyJsonPatchWithReverse(
      hunters as unknown as Record<string, unknown>,
      [
        { op: "replace", path: "/manifest/subtitle", value: "修订版副标题" },
        { op: "add", path: "/manifest/tags/-", value: "新标签" },
        { op: "remove", path: "/manifest/tags/0" }
      ]
    );

    // Original doc was not mutated
    expect(hunters).toEqual(originalCopy);

    const patched = nextDoc as unknown as CasePackageV2;
    expect(patched.manifest.subtitle).toBe("修订版副标题");
    expect(patched.manifest.tags).toContain("新标签");
    expect(diffSummary.opCount).toBe(3);
    expect(diffSummary.touchedSections).toEqual(["manifest"]);

    // Applying reverseOps restores original document identically
    const restored = applyJsonPatchWithReverse(nextDoc, reverseOps).nextDoc;
    expect(restored).toEqual(originalCopy);
  });

  it("enforces path allowlist and blocks root, slug, schemaVersion, and prototype pollution", () => {
    const hunters = loadSeedCase("hunters-lodge") as unknown as Record<string, unknown>;

    expect(() =>
      applyJsonPatchWithReverse(hunters, [{ op: "replace", path: "/", value: {} }])
    ).toThrow();
    expect(() =>
      applyJsonPatchWithReverse(hunters, [{ op: "replace", path: "/manifest/slug", value: "hacked" }])
    ).toThrow();
    expect(() =>
      applyJsonPatchWithReverse(hunters, [
        { op: "replace", path: "/manifest/schemaVersion", value: "case-package/v99" }
      ])
    ).toThrow();
    expect(() =>
      applyJsonPatchWithReverse(hunters, [{ op: "add", path: "/unknownSection/foo", value: 1 }])
    ).toThrow();
    expect(() =>
      applyJsonPatchWithReverse(hunters, [
        { op: "add", path: "/manifest/__proto__/polluted", value: true }
      ])
    ).toThrow();
  });
});
