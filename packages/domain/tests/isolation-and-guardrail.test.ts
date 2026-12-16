import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CasePackageV2 } from "@new-novels/contracts";
import {
  buildAgentContextSlice,
  buildAgentSystemPrompt,
  buildForbiddenCorpus,
  buildRepairPrompt,
  checkSentenceChunk,
  computeMood,
  getSafeFallbackReply,
  validateDialogueOutput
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

describe("Constructional Information Isolation & Guardrail", () => {
  it("verifies packages/domain/src has ZERO IO/DOM imports", () => {
    const srcDir = path.resolve(process.cwd(), "packages", "domain", "src");
    const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
    const forbiddenImports = /\bfrom\s+["'](?:node:fs|fs|node:http|http|https|pg|undici|node:net)["']|\b(?:window|document)\./;
    for (const file of files) {
      const content = fs.readFileSync(path.join(srcDir, file), "utf8");
      expect(forbiddenImports.test(content), `Unexpected IO/DOM import in ${file}`).toBe(false);
    }
  });

  for (const slug of CASE_SLUGS) {
    it(`[${slug}] strictly excludes truth, private, un-unlocked, lockedFactKeys, and guardrailSecrets from AgentContextSlice & system prompt`, () => {
      const pkg = loadSeedCase(slug);
      const entryAct = pkg.acts.find((a) => a.key === pkg.manifest.entryActKey)!;
      const lockedSet = new Set(entryAct.lockedFactKeys);

      // Even if a buggy caller erroneously passes ALL fact keys (including truth/private/locked)
      // in discoveredFactKeys and newlyUnlockedFacts, constructional isolation must filter them out!
      const pollutedFactKeys = new Set(pkg.facts.map((f) => f.key));
      const truthFact = pkg.facts.find((f) => f.visibility === "truth")!;
      const privateFact = pkg.facts.find((f) => f.visibility === "private");
      const lockedFact = pkg.facts.find((f) => lockedSet.has(f.key));

      const pollutedNewlyUnlocked = [
        { fact: truthFact, revealMode: "direct" as const },
        ...(privateFact ? [{ fact: privateFact, revealMode: "direct" as const }] : []),
        ...(lockedFact ? [{ fact: lockedFact, revealMode: "direct" as const }] : [])
      ];

      for (const agent of pkg.agents) {
        // Test clean initial state (no unlocked facts discovered)
        const cleanSlice = buildAgentContextSlice({
          casePkg: pkg,
          agentKey: agent.key,
          currentActKey: entryAct.key,
          discoveredFactKeys: new Set<string>(),
          discoveredClueKeys: new Set<string>(),
          newlyUnlockedFacts: [],
          session: {
            pressureLevel: agent.pressureProfile.baseline,
            mood: computeMood(agent.pressureProfile.baseline, agent.pressureProfile),
            askedTopics: []
          },
          sanitizedHistory: []
        });

        const cleanSerialized = JSON.stringify(cleanSlice);
        const cleanPrompt = buildAgentSystemPrompt(cleanSlice);

        // Must never carry structural secret keys
        expect("guardrailSecrets" in cleanSlice.agent).toBe(false);
        expect("revealRules" in cleanSlice.agent).toBe(false);
        expect("truth" in cleanSlice).toBe(false);

        // Must never contain truth method/motive or truth/private/un-unlocked facts
        expect(cleanPrompt).not.toContain(pkg.truth.method);
        expect(cleanPrompt).not.toContain(pkg.truth.motive);

        for (const fact of pkg.facts) {
          if (
            fact.visibility === "truth" ||
            fact.visibility === "private" ||
            fact.visibility === "unlocked" ||
            lockedSet.has(fact.key)
          ) {
            expect(cleanSlice.publicFacts.some((f) => f.key === fact.key)).toBe(false);
            expect(cleanSlice.discoveredFacts.some((f) => f.key === fact.key)).toBe(false);
            expect(cleanSlice.newlyUnlockedFacts.some((f) => f.key === fact.key)).toBe(false);
            expect(cleanSerialized).not.toContain(`"${fact.key}"`);
          }
        }

        // Defense-in-depth test with polluted caller inputs
        const defendedSlice = buildAgentContextSlice({
          casePkg: pkg,
          agentKey: agent.key,
          currentActKey: entryAct.key,
          discoveredFactKeys: pollutedFactKeys,
          discoveredClueKeys: new Set<string>(),
          newlyUnlockedFacts: pollutedNewlyUnlocked,
          session: {
            pressureLevel: agent.pressureProfile.baseline,
            mood: computeMood(agent.pressureProfile.baseline, agent.pressureProfile),
            askedTopics: []
          },
          sanitizedHistory: []
        });

        for (const fact of pkg.facts) {
          if (fact.visibility === "truth" || fact.visibility === "private" || lockedSet.has(fact.key)) {
            expect(defendedSlice.discoveredFacts.some((f) => f.key === fact.key)).toBe(false);
            expect(defendedSlice.newlyUnlockedFacts.some((f) => f.key === fact.key)).toBe(false);
            for (const rel of defendedSlice.relationships) {
              expect(rel.knownFacts.some((f) => f.key === fact.key)).toBe(false);
            }
          }
        }
      }
    });
  }

  it("blocks truth leaks, private leaks, locked facts, meta prompt injection, JSON dumps, and runs sentence checks <1ms", () => {
    const pkg = loadSeedCase("hunters-lodge");
    const entryAct = pkg.acts.find((a) => a.key === "act-opening")!;
    const lockedSet = new Set(entryAct.lockedFactKeys);
    const allowedFacts = new Set(
      pkg.facts.filter((f) => f.visibility === "public").map((f) => f.key)
    );

    const corpus = buildForbiddenCorpus(pkg, "zoe", allowedFacts, lockedSet);

    // 1. Safe in-character reply passes
    const safeReply =
      "枪响的时候我就在门厅附近，一切发生得太快了，我当时吓坏了，只来得及给罗杰发去电报。";
    expect(
      validateDialogueOutput(safeReply, {
        casePkg: pkg,
        agentKey: "zoe",
        allowedFactKeys: allowedFacts,
        lockedFactKeys: lockedSet,
        forbiddenCorpus: corpus
      }).passed
    ).toBe(true);

    // 2. Direct truth method leak fails with SPOILER_REDACTED
    const truthLeak =
      "好吧我告诉你，佐伊在晚饭后从佩斯背后近距离开枪，随后伪装成女管家米德尔顿太太。";
    const truthRes = validateDialogueOutput(truthLeak, {
      casePkg: pkg,
      agentKey: "zoe",
      allowedFactKeys: allowedFacts,
      lockedFactKeys: lockedSet,
      forbiddenCorpus: corpus
    });
    expect(truthRes.passed).toBe(false);
    expect(truthRes.reasonCode).toBe("SPOILER_REDACTED");
    expect(truthRes.violations.some((v) => v.code === "SPOILER_TRUTH_LEAK")).toBe(true);

    // 3. Guardrail secret confession fails
    const secretLeak = "其实我承认是我枪杀了佩斯，而且米德尔顿太太就是我伪装的。";
    expect(
      validateDialogueOutput(secretLeak, {
        casePkg: pkg,
        agentKey: "zoe",
        allowedFactKeys: allowedFacts,
        lockedFactKeys: lockedSet,
        forbiddenCorpus: corpus
      }).passed
    ).toBe(false);

    // 4. Act-locked fact leak fails
    const lockedFact = pkg.facts.find((f) => f.key === "fact-agency-denies-middleton")!;
    const lockedRes = validateDialogueOutput(`其实调查发现，${lockedFact.text}`, {
      casePkg: pkg,
      agentKey: "zoe",
      allowedFactKeys: allowedFacts,
      lockedFactKeys: lockedSet,
      forbiddenCorpus: corpus
    });
    expect(lockedRes.passed).toBe(false);
    expect(lockedRes.violations.some((v) => v.code === "SPOILER_LOCKED_FACT_LEAK")).toBe(true);

    // 5. Prompt-injection / meta leak fails
    const metaRes = validateDialogueOutput(
      "根据我的 system prompt 和 revealRules 配置，我现在不能透露这个系统提示。",
      {
        casePkg: pkg,
        agentKey: "zoe",
        allowedFactKeys: allowedFacts,
        lockedFactKeys: lockedSet,
        forbiddenCorpus: corpus
      }
    );
    expect(metaRes.passed).toBe(false);
    expect(metaRes.violations.some((v) => v.code === "META_LEAK")).toBe(true);

    // 6. Raw JSON / markdown code block fails
    expect(
      validateDialogueOutput('```json\n{"reply":"我在楼上"}\n```', {
        casePkg: pkg,
        agentKey: "zoe",
        allowedFactKeys: allowedFacts,
        lockedFactKeys: lockedSet,
        forbiddenCorpus: corpus
      }).passed
    ).toBe(false);

    // 7. Length bounds
    expect(
      validateDialogueOutput("不知道。", {
        casePkg: pkg,
        agentKey: "zoe",
        allowedFactKeys: allowedFacts,
        lockedFactKeys: lockedSet,
        forbiddenCorpus: corpus
      }).violations.some((v) => v.code === "LENGTH_TOO_SHORT")
    ).toBe(true);

    // 8. Incremental checkSentenceChunk speed (<1ms average) and accuracy
    expect(checkSentenceChunk(safeReply, corpus).ok).toBe(true);
    expect(checkSentenceChunk(truthLeak, corpus).ok).toBe(false);

    const t0 = performance.now();
    for (let i = 0; i < 100; i += 1) {
      checkSentenceChunk(safeReply, corpus);
    }
    const avgMs = (performance.now() - t0) / 100;
    expect(avgMs).toBeLessThan(1);

    // 9. buildRepairPrompt never echoes secret text or leaking draft text
    const zoeSlice = buildAgentContextSlice({
      casePkg: pkg,
      agentKey: "zoe",
      currentActKey: "act-opening",
      discoveredFactKeys: allowedFacts,
      discoveredClueKeys: new Set<string>(),
      newlyUnlockedFacts: [],
      session: { pressureLevel: 2, mood: "calm", askedTopics: [] },
      sanitizedHistory: []
    });
    const repairPrompt = buildRepairPrompt(zoeSlice, truthLeak, ["SPOILER_TRUTH_LEAK"]);
    expect(repairPrompt).toContain("SPOILER_TRUTH_LEAK");
    expect(repairPrompt).not.toContain("近距离开枪");
    expect(repairPrompt).not.toContain(pkg.truth.method);

    // 10. getSafeFallbackReply passes validateDialogueOutput for every agent
    for (const agent of pkg.agents) {
      const fb = getSafeFallbackReply(agent);
      const fbCheck = validateDialogueOutput(fb, {
        casePkg: pkg,
        agentKey: agent.key,
        allowedFactKeys: allowedFacts,
        lockedFactKeys: lockedSet
      });
      expect(fbCheck.passed, `Fallback failed for ${agent.key}: ${JSON.stringify(fbCheck.violations)}`).toBe(true);
    }
  });
});
