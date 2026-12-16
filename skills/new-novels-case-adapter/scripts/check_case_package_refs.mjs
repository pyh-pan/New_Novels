#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const usage =
  "Usage: node check_case_package_refs.mjs [--json] <case.v2.json|case-package-directory|case-package.zip> [more paths...]";

const rawArgs = process.argv.slice(2);
const jsonMode = rawArgs.includes("--json");
const targets = rawArgs.filter((arg) => arg !== "--json");

if (targets.length === 0) {
  process.stderr.write(`${usage}\n`);
  process.exit(1);
}

const SLUG_RE = /^[a-z0-9][a-z0-9-_]*$/;
const RIGHTS_STATUSES = new Set([
  "public_domain",
  "licensed",
  "original",
  "needs_review",
  "restricted"
]);
const FACT_VISIBILITIES = new Set(["public", "unlocked", "private", "truth"]);
const CLUE_TAGS = new Set(["clue", "testimony", "doubt", "contradiction"]);
const CLUE_TRIGGERS = new Set(["story", "agent-response", "scene-inspect", "system"]);
const REVEAL_MODES = new Set(["direct", "reluctant", "evasive", "partial"]);
const CULPRIT_KINDS = new Set(["npc", "non_npc_entity", "conspiracy", "accident"]);

const V1_REQUIRED_FILES = [
  "manifest.json",
  "case.json",
  "story/chapters.json",
  "agents/global-context.json",
  "facts/facts.json",
  "acts/acts.json",
  "acts/gates.json",
  "events/story-events.json",
  "scenes/scenes.json",
  "clues/clues.json",
  "relationships/relationships.json",
  "propagation/rules.json",
  "contradictions/contradictions.json",
  "truth/truth.json",
  "victims/victims.json",
  "accusation/questions.json"
];

const readJson = (targetPath) => JSON.parse(fs.readFileSync(targetPath, "utf8"));
const readText = (targetPath) => fs.readFileSync(targetPath, "utf8");

async function loadJsZip() {
  try {
    const mod = await import("jszip");
    return mod.default ?? mod;
  } catch {
    const fallback = path.resolve(process.cwd(), "apps/api-core/node_modules/jszip/lib/index.js");
    if (fs.existsSync(fallback)) {
      const mod = await import(pathToFileURL(fallback).href);
      return mod.default ?? mod;
    }
    throw new Error(
      "Reading .zip packages requires 'jszip'. Run `pnpm install` from the repository root first."
    );
  }
}

async function unzipToTemp(targetPath) {
  const JSZip = await loadJsZip();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "new-novels-case-"));
  const zip = await JSZip.loadAsync(fs.readFileSync(targetPath));

  const topLevelMarkers = new Set([
    "manifest.json",
    "case.json",
    "case.v2.json",
    "story",
    "agents",
    "facts",
    "acts",
    "events",
    "scenes",
    "clues",
    "relationships",
    "propagation",
    "contradictions",
    "truth",
    "victims",
    "accusation"
  ]);

  await Promise.all(
    Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map(async (entry) => {
        const parts = entry.name.split("/").filter(Boolean);
        const relativePath =
          parts.length > 1 && !topLevelMarkers.has(parts[0])
            ? parts.slice(1).join("/")
            : parts.join("/");
        const absolutePath = path.join(tempRoot, relativePath);
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, await entry.async("nodebuffer"));
      })
  );

  return tempRoot;
}

async function loadTarget(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Package path not found: ${targetPath}`);
  }

  if (resolved.endsWith(".zip")) {
    const tempRoot = await unzipToTemp(resolved);
    try {
      return await loadTarget(tempRoot);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }

  if (!fs.statSync(resolved).isDirectory()) {
    const parsed = readJson(resolved);
    return { kind: detectSchemaVersion(parsed), data: parsed, extraIssues: [] };
  }

  // Directory: check v2 canonical single file first
  const v2Candidates = ["case.v2.json", "package.v2.json"].map((name) => path.join(resolved, name));
  const v2File = v2Candidates.find((p) => fs.existsSync(p));
  if (v2File) {
    const parsed = readJson(v2File);
    return { kind: detectSchemaVersion(parsed), data: parsed, extraIssues: [] };
  }

  // Check if directory contains a single *.v2.json
  const v2JsonInDir = fs
    .readdirSync(resolved)
    .filter((f) => f.endsWith(".v2.json"))
    .sort();
  if (v2JsonInDir.length === 1) {
    const parsed = readJson(path.join(resolved, v2JsonInDir[0]));
    return { kind: detectSchemaVersion(parsed), data: parsed, extraIssues: [] };
  }

  // Legacy v1 split directory or studio draft directory
  const draftPackageDir = path.join(resolved, "package");
  const packageDir = fs.existsSync(path.join(draftPackageDir, "manifest.json"))
    ? draftPackageDir
    : resolved;

  const extraIssues = [];
  if (packageDir !== resolved) {
    for (const file of ["studio.json", "validation-report.json", "adaptation-notes.md"]) {
      if (!fs.existsSync(path.join(resolved, file))) {
        extraIssues.push({
          code: "F-MISSING-ARTIFACT",
          severity: "fatal",
          path: `/${file}`,
          message: `Studio draft artifact ${file} is missing.`
        });
      }
    }
  }

  for (const file of V1_REQUIRED_FILES) {
    if (!fs.existsSync(path.join(packageDir, file))) {
      throw new Error(`Missing required v1 package file: ${file}`);
    }
  }

  const caseFile = readJson(path.join(packageDir, "case.json"));
  const chapterIndex = readJson(path.join(packageDir, "story/chapters.json"));
  const agentFiles = fs
    .readdirSync(path.join(packageDir, "agents"))
    .filter((f) => f.endsWith(".json") && f !== "global-context.json")
    .sort();

  const data = {
    manifest: readJson(path.join(packageDir, "manifest.json")),
    caseFile: {
      ...caseFile,
      globalContext: readJson(path.join(packageDir, "agents/global-context.json")),
      chapters: chapterIndex.map((ch) => ({
        ...ch,
        body: readText(path.join(packageDir, ch.body))
      })),
      acts: readJson(path.join(packageDir, "acts/acts.json")),
      actGates: readJson(path.join(packageDir, "acts/gates.json")),
      storyEvents: readJson(path.join(packageDir, "events/story-events.json")),
      scenes: readJson(path.join(packageDir, "scenes/scenes.json")),
      facts: readJson(path.join(packageDir, "facts/facts.json")),
      relationships: readJson(path.join(packageDir, "relationships/relationships.json")),
      propagationRules: readJson(path.join(packageDir, "propagation/rules.json")),
      contradictions: readJson(path.join(packageDir, "contradictions/contradictions.json")),
      truth: readJson(path.join(packageDir, "truth/truth.json")),
      victims: readJson(path.join(packageDir, "victims/victims.json")),
      agents: agentFiles.map((f) => readJson(path.join(packageDir, "agents", f))),
      clues: readJson(path.join(packageDir, "clues/clues.json")),
      accusation: {
        ...caseFile.accusation,
        questions: readJson(path.join(packageDir, "accusation/questions.json"))
      }
    }
  };

  return { kind: detectSchemaVersion(data), data, extraIssues };
}

function detectSchemaVersion(obj) {
  const version = obj?.manifest?.schemaVersion;
  if (version === "case-package/v2") return "case-package/v2";
  if (version === "case-package/v1" || obj?.caseFile) return "case-package/v1";
  return "case-package/v2";
}

/* ==================== CasePackageV2 Fairness & Reference Validator ==================== */

function normalizeCompact(text) {
  return String(text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s\u3000·•\-—–'"“”‘’、，,。.;；!！?？()（）]/g, "");
}

function splitSignificantClauses(text, minLen = 8) {
  return String(text ?? "")
    .normalize("NFC")
    .split(/[，。；！？、：:,.!?\n]+/)
    .map((c) => normalizeCompact(c))
    .filter((c) => c.length >= minLen);
}

function isClueActLocked(pkg, clue, lockedFactKeys) {
  if (lockedFactKeys.size === 0) return false;
  const linkedUnlockedFacts = pkg.facts.filter(
    (f) => f.visibility === "unlocked" && (f.relatedClueKeys ?? []).includes(clue.key)
  );
  if (linkedUnlockedFacts.length === 0) return false;
  return linkedUnlockedFacts.every((f) => lockedFactKeys.has(f.key));
}

function matchesSceneInteractionRequirement(requirement, sceneInteractions, pkg) {
  if (sceneInteractions.has(requirement)) return true;
  const sepIdx = requirement.indexOf(":");
  if (sepIdx === -1) {
    const prefix = `${requirement}:`;
    for (const key of sceneInteractions) {
      if (key === requirement || key.startsWith(prefix)) return true;
    }
    return false;
  }
  const sceneKey = requirement.slice(0, sepIdx);
  const targetRef = requirement.slice(sepIdx + 1);
  const scene = (pkg.scenes ?? []).find((s) => s.key === sceneKey);
  if (!scene) return false;
  const obj = (scene.interactableObjects ?? []).find(
    (o) => o.id === targetRef || o.name === targetRef
  );
  if (!obj) return false;
  return (
    sceneInteractions.has(`${scene.key}:${obj.name}`) ||
    sceneInteractions.has(`${scene.key}:${obj.id}`)
  );
}

function detectCyclesInGraph(adjacency) {
  let indexCounter = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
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
          lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      while (stack.length > 0) {
        const w = stack.pop();
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        cycles.push([...scc.reverse(), scc[0]]);
      } else if (scc.length === 1) {
        const only = scc[0];
        if (adjacency.get(only)?.has(only)) {
          cycles.push([only, only]);
        }
      }
    }
  }

  for (const node of adjacency.keys()) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles;
}

function isNonEmptyString(val) {
  return typeof val === "string" && val.trim().length > 0;
}

function isValidSlug(val) {
  return typeof val === "string" && val.length >= 1 && val.length <= 80 && SLUG_RE.test(val);
}

function validateCasePackageV2(pkg, extraIssues = []) {
  const issues = [...extraIssues];
  const push = (code, severity, jsonPath, message, entityKey, suggestion) => {
    const issue = { code, severity, path: jsonPath, message };
    if (entityKey) issue.entityKey = entityKey;
    if (suggestion) issue.suggestion = suggestion;
    issues.push(issue);
  };

  if (!pkg || typeof pkg !== "object") {
    push("F-SCHEMA", "fatal", "/", "Case package root must be a JSON object");
    return buildV2Report(pkg, issues);
  }

  // 1. Essential schema & shape checks
  if (pkg.manifest?.schemaVersion !== "case-package/v2") {
    push("F-SCHEMA", "fatal", "/manifest/schemaVersion", 'manifest.schemaVersion must equal "case-package/v2"');
  }
  if (!isValidSlug(pkg.manifest?.slug)) {
    push("F-SCHEMA", "fatal", "/manifest/slug", "manifest.slug must be a valid lowercase slug");
  }
  if (!isNonEmptyString(pkg.manifest?.title)) {
    push("F-SCHEMA", "fatal", "/manifest/title", "manifest.title is required");
  }
  if (!isValidSlug(pkg.manifest?.entryActKey)) {
    push("F-SCHEMA", "fatal", "/manifest/entryActKey", "manifest.entryActKey must be a valid slug");
  }
  if (!isValidSlug(pkg.manifest?.entryChapterKey)) {
    push("F-SCHEMA", "fatal", "/manifest/entryChapterKey", "manifest.entryChapterKey must be a valid slug");
  }
  if (!isNonEmptyString(pkg.manifest?.source?.title) || !isNonEmptyString(pkg.manifest?.source?.author)) {
    push("F-SCHEMA", "fatal", "/manifest/source", "manifest.source.title and author are required");
  }
  if (pkg.manifest?.source?.rightsStatus && !RIGHTS_STATUSES.has(pkg.manifest.source.rightsStatus)) {
    push("F-SCHEMA", "fatal", "/manifest/source/rightsStatus", `Invalid rightsStatus "${pkg.manifest.source.rightsStatus}"`);
  }
  if (!isNonEmptyString(pkg.globalContext?.setting) || !isNonEmptyString(pkg.globalContext?.casePremise)) {
    push("F-SCHEMA", "fatal", "/globalContext", "globalContext.setting and casePremise are required");
  }

  const requiredArrays = [
    ["victims", 1],
    ["acts", 1],
    ["chapters", 1],
    ["agents", 1],
    ["facts", 1],
    ["clues", 1],
    ["accusationQuestions", 1],
    ["contradictions", 0],
    ["scenes", 0],
    ["relationships", 0],
    ["actGates", 0]
  ];
  for (const [field, minLen] of requiredArrays) {
    if (!Array.isArray(pkg[field])) {
      push("F-SCHEMA", "fatal", `/${field}`, `${field} must be an array`);
    } else if (pkg[field].length < minLen) {
      push("F-SCHEMA", "fatal", `/${field}`, `${field} must contain at least ${minLen} item(s)`);
    }
  }
  if (!pkg.truth || typeof pkg.truth !== "object") {
    push("F-SCHEMA", "fatal", "/truth", "truth object is required");
  } else {
    if (!CULPRIT_KINDS.has(pkg.truth.culpritKind)) {
      push("F-SCHEMA", "fatal", "/truth/culpritKind", `Invalid culpritKind "${pkg.truth.culpritKind}"`);
    }
    if (pkg.truth.culpritKind === "npc" && !isValidSlug(pkg.truth.culpritAgentKey)) {
      push("F-SCHEMA", "fatal", "/truth/culpritAgentKey", "culpritAgentKey is required when culpritKind is 'npc'");
    }
    if (!isNonEmptyString(pkg.truth.culpritEntityName)) {
      push("F-SCHEMA", "fatal", "/truth/culpritEntityName", "truth.culpritEntityName is required");
    }
    if (!isNonEmptyString(pkg.truth.motive) || !isNonEmptyString(pkg.truth.method)) {
      push("F-SCHEMA", "fatal", "/truth", "truth.motive and truth.method are required");
    }
    if (!Array.isArray(pkg.truth.decisiveEvidenceKeys) || pkg.truth.decisiveEvidenceKeys.length < 1) {
      push("F-SCHEMA", "fatal", "/truth/decisiveEvidenceKeys", "truth.decisiveEvidenceKeys must have at least 1 key");
    }
  }

  if (issues.some((i) => i.code === "F-SCHEMA")) {
    return buildV2Report(pkg, issues);
  }

  // 2. Duplicate key & slug checks
  const checkDuplicates = (items, section) => {
    const seen = new Set();
    items.forEach((item, idx) => {
      if (!isValidSlug(item?.key)) {
        push("F-SCHEMA", "fatal", `/${section}/${idx}/key`, `Invalid or missing slug key in ${section}[${idx}]`);
        return;
      }
      if (seen.has(item.key)) {
        push("F-DUPLICATE-KEY", "fatal", `/${section}/${idx}/key`, `Duplicate key "${item.key}" in ${section}`, item.key);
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

  // 3. Structural & cross-reference integrity
  if (!actMap.has(pkg.manifest.entryActKey)) {
    push("F-BROKEN-REF", "fatal", "/manifest/entryActKey", `entryActKey "${pkg.manifest.entryActKey}" does not exist in acts`, pkg.manifest.entryActKey);
  }

  const entryChapter = chapterMap.get(pkg.manifest.entryChapterKey);
  if (!entryChapter) {
    push("F-BROKEN-REF", "fatal", "/manifest/entryChapterKey", `entryChapterKey "${pkg.manifest.entryChapterKey}" does not exist in chapters`, pkg.manifest.entryChapterKey);
  } else if (!entryChapter.availableFromStart) {
    push("F-REACH-CHAPTER", "fatal", "/manifest/entryChapterKey", `Entry chapter "${entryChapter.key}" must have availableFromStart: true`, entryChapter.key);
  }

  const generalAgent = agentMap.get("general");
  if (!generalAgent || generalAgent.type !== "general") {
    push("F-BROKEN-REF", "fatal", "/agents", 'Case must define a "general" investigation desk agent with type "general"', "general");
  }

  // Chapters: unlockActKey & UTF-16 NFC paragraphs
  pkg.chapters.forEach((ch, chIdx) => {
    if (!isNonEmptyString(ch.bodyMarkdown)) {
      push("F-SCHEMA", "fatal", `/chapters/${chIdx}/bodyMarkdown`, `Chapter "${ch.key}" bodyMarkdown is empty`, ch.key);
    }
    if (ch.unlockActKey !== null && ch.unlockActKey !== undefined && !actMap.has(ch.unlockActKey)) {
      push("F-BROKEN-REF", "fatal", `/chapters/${chIdx}/unlockActKey`, `Chapter "${ch.key}" references unknown unlockActKey "${ch.unlockActKey}"`, ch.key);
    }
    if (!Array.isArray(ch.paragraphs) || ch.paragraphs.length < 1) {
      push("F-SCHEMA", "fatal", `/chapters/${chIdx}/paragraphs`, `Chapter "${ch.key}" must have at least 1 paragraph`, ch.key);
    } else {
      ch.paragraphs.forEach((p, pIdx) => {
        if (p.index !== pIdx) {
          push("F-BROKEN-REF", "fatal", `/chapters/${chIdx}/paragraphs/${pIdx}/index`, `Chapter "${ch.key}" paragraph index ${p.index} is not sequential (expected ${pIdx})`, ch.key);
        }
        const nfcLen = String(p.text ?? "").normalize("NFC").length;
        if (p.charCount !== nfcLen) {
          push("F-BROKEN-REF", "fatal", `/chapters/${chIdx}/paragraphs/${pIdx}/charCount`, `Chapter "${ch.key}" paragraph ${pIdx} charCount (${p.charCount}) != UTF-16 NFC length (${nfcLen})`, ch.key);
        }
      });
    }
  });

  // Acts
  pkg.acts.forEach((act, actIdx) => {
    for (const ak of act.availableAgentKeys ?? []) {
      if (!agentMap.has(ak)) {
        push("F-BROKEN-REF", "fatal", `/acts/${actIdx}/availableAgentKeys`, `Act "${act.key}" references unknown agent "${ak}"`, act.key);
      }
    }
    for (const fk of act.lockedFactKeys ?? []) {
      if (!factMap.has(fk)) {
        push("F-BROKEN-REF", "fatal", `/acts/${actIdx}/lockedFactKeys`, `Act "${act.key}" locks unknown fact "${fk}"`, act.key);
      }
    }
  });

  // Facts
  pkg.facts.forEach((fact, fIdx) => {
    if (!FACT_VISIBILITIES.has(fact.visibility)) {
      push("F-SCHEMA", "fatal", `/facts/${fIdx}/visibility`, `Fact "${fact.key}" has invalid visibility "${fact.visibility}"`, fact.key);
    }
    if (fact.actKey && !actMap.has(fact.actKey)) {
      push("F-BROKEN-REF", "fatal", `/facts/${fIdx}/actKey`, `Fact "${fact.key}" references unknown act "${fact.actKey}"`, fact.key);
    }
    for (const ak of fact.ownerAgentKeys ?? []) {
      if (!agentMap.has(ak)) {
        push("F-BROKEN-REF", "fatal", `/facts/${fIdx}/ownerAgentKeys`, `Fact "${fact.key}" references unknown agent "${ak}"`, fact.key);
      }
    }
    for (const ck of fact.relatedClueKeys ?? []) {
      if (!clueMap.has(ck)) {
        push("F-BROKEN-REF", "fatal", `/facts/${fIdx}/relatedClueKeys`, `Fact "${fact.key}" references unknown clue "${ck}"`, fact.key);
      }
    }
  });

  // Scenes
  pkg.scenes.forEach((scene, sIdx) => {
    if (!actMap.has(scene.actKey)) {
      push("F-BROKEN-REF", "fatal", `/scenes/${sIdx}/actKey`, `Scene "${scene.key}" references unknown act "${scene.actKey}"`, scene.key);
    }
    (scene.interactableObjects ?? []).forEach((obj, oIdx) => {
      if (!isNonEmptyString(obj.id) || !isNonEmptyString(obj.name) || !isNonEmptyString(obj.inspectResult)) {
        push("F-SCHEMA", "fatal", `/scenes/${sIdx}/interactableObjects/${oIdx}`, `Scene "${scene.key}" object must define id, name, and inspectResult`, scene.key);
      }
      for (const fk of obj.unlocksFactKeys ?? []) {
        if (!factMap.has(fk)) {
          push("F-BROKEN-REF", "fatal", `/scenes/${sIdx}/interactableObjects/${oIdx}/unlocksFactKeys`, `Scene "${scene.key}" object "${obj.id}" references unknown fact "${fk}"`, scene.key);
        }
      }
      for (const ck of obj.unlocksClueKeys ?? []) {
        if (!clueMap.has(ck)) {
          push("F-BROKEN-REF", "fatal", `/scenes/${sIdx}/interactableObjects/${oIdx}/unlocksClueKeys`, `Scene "${scene.key}" object "${obj.id}" references unknown clue "${ck}"`, scene.key);
        }
      }
    });
  });

  // Clues
  pkg.clues.forEach((clue, cIdx) => {
    if (!CLUE_TAGS.has(clue.tag)) {
      push("F-SCHEMA", "fatal", `/clues/${cIdx}/tag`, `Clue "${clue.key}" has invalid tag "${clue.tag}"`, clue.key);
    }
    const r = clue.unlockRule ?? {};
    if (!CLUE_TRIGGERS.has(r.trigger)) {
      push("F-SCHEMA", "fatal", `/clues/${cIdx}/unlockRule/trigger`, `Clue "${clue.key}" has invalid unlockRule.trigger "${r.trigger}"`, clue.key);
    }
    if (r.agentKey && !agentMap.has(r.agentKey)) {
      push("F-BROKEN-REF", "fatal", `/clues/${cIdx}/unlockRule/agentKey`, `Clue "${clue.key}" references unknown agent "${r.agentKey}"`, clue.key);
    }
    if (r.chapterKey && !chapterMap.has(r.chapterKey)) {
      push("F-BROKEN-REF", "fatal", `/clues/${cIdx}/unlockRule/chapterKey`, `Clue "${clue.key}" references unknown chapter "${r.chapterKey}"`, clue.key);
    }
    if (r.sceneKey && !sceneMap.has(r.sceneKey)) {
      push("F-BROKEN-REF", "fatal", `/clues/${cIdx}/unlockRule/sceneKey`, `Clue "${clue.key}" references unknown scene "${r.sceneKey}"`, clue.key);
    }
    for (const fk of r.requiresFactKeys ?? []) {
      if (!factMap.has(fk)) {
        push("F-BROKEN-REF", "fatal", `/clues/${cIdx}/unlockRule/requiresFactKeys`, `Clue "${clue.key}" requires unknown fact "${fk}"`, clue.key);
      }
    }
    for (const ck of r.requiresClueKeys ?? []) {
      if (!clueMap.has(ck)) {
        push("F-BROKEN-REF", "fatal", `/clues/${cIdx}/unlockRule/requiresClueKeys`, `Clue "${clue.key}" requires unknown clue "${ck}"`, clue.key);
      }
    }
  });

  // Contradictions
  pkg.contradictions.forEach((contra, idx) => {
    if (!Array.isArray(contra.factKeys) || contra.factKeys.length < 2) {
      push("F-SCHEMA", "fatal", `/contradictions/${idx}/factKeys`, `Contradiction "${contra.key}" must link at least 2 facts`, contra.key);
    }
    for (const fk of contra.factKeys ?? []) {
      const f = factMap.get(fk);
      if (!f) {
        push("F-BROKEN-REF", "fatal", `/contradictions/${idx}/factKeys`, `Contradiction "${contra.key}" references unknown fact "${fk}"`, contra.key);
      } else if (f.visibility === "truth" || f.visibility === "private") {
        push(
          "F-REACH-EVIDENCE",
          "fatal",
          `/contradictions/${idx}/factKeys`,
          `Contradiction "${contra.key}" depends on ${f.visibility} fact "${fk}", which can never be unlocked during investigation`,
          contra.key
        );
      }
    }
    for (const ck of contra.clueKeys ?? []) {
      if (!clueMap.has(ck)) {
        push("F-BROKEN-REF", "fatal", `/contradictions/${idx}/clueKeys`, `Contradiction "${contra.key}" references unknown clue "${ck}"`, contra.key);
      }
    }
    for (const ak of contra.agentKeys ?? []) {
      if (!agentMap.has(ak)) {
        push("F-BROKEN-REF", "fatal", `/contradictions/${idx}/agentKeys`, `Contradiction "${contra.key}" references unknown agent "${ak}"`, contra.key);
      }
    }
  });

  // Agents
  pkg.agents.forEach((agent, aIdx) => {
    if (!Array.isArray(agent.styleAnchors) || agent.styleAnchors.length < 1) {
      push("F-SCHEMA", "fatal", `/agents/${aIdx}/styleAnchors`, `Agent "${agent.key}" must include at least 1 styleAnchor`, agent.key);
    }
    if (!agent.emotionalArc?.calm || !agent.emotionalArc?.guarded || !agent.emotionalArc?.cornered) {
      push("F-SCHEMA", "fatal", `/agents/${aIdx}/emotionalArc`, `Agent "${agent.key}" must define calm, guarded, and cornered emotionalArc states`, agent.key);
    }
    const pp = agent.pressureProfile;
    if (!pp || typeof pp.baseline !== "number" || pp.baseline < 0 || pp.baseline > 10) {
      push("F-SCHEMA", "fatal", `/agents/${aIdx}/pressureProfile/baseline`, `Agent "${agent.key}" pressureProfile.baseline must be 0..10`, agent.key);
    }

    (agent.revealRules ?? []).forEach((rule, rIdx) => {
      if (rule.revealMode && !REVEAL_MODES.has(rule.revealMode)) {
        push("F-SCHEMA", "fatal", `/agents/${aIdx}/revealRules/${rIdx}/revealMode`, `Invalid revealMode "${rule.revealMode}"`, agent.key);
      }
      const targetFact = factMap.get(rule.factKey);
      if (!targetFact) {
        push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/revealRules/${rIdx}/factKey`, `Agent "${agent.key}" revealRule "${rule.id}" references unknown fact "${rule.factKey}"`, agent.key);
      } else if (targetFact.visibility === "truth" || targetFact.visibility === "private") {
        push(
          "F-CULPRIT-SPOILER",
          "fatal",
          `/agents/${aIdx}/revealRules/${rIdx}/factKey`,
          `Agent "${agent.key}" revealRule "${rule.id}" targets ${targetFact.visibility} fact "${rule.factKey}", violating constructional isolation`,
          agent.key
        );
      }
      if (rule.requiresActKey && !actMap.has(rule.requiresActKey)) {
        push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/revealRules/${rIdx}/requiresActKey`, `revealRule "${rule.id}" references unknown act "${rule.requiresActKey}"`, agent.key);
      }
      for (const ck of rule.requiresClueKeys ?? []) {
        if (!clueMap.has(ck)) {
          push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/revealRules/${rIdx}/requiresClueKeys`, `revealRule "${rule.id}" references unknown clue "${ck}"`, agent.key);
        }
      }
      for (const fk of rule.requiresFactKeys ?? []) {
        if (!factMap.has(fk)) {
          push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/revealRules/${rIdx}/requiresFactKeys`, `revealRule "${rule.id}" references unknown fact "${fk}"`, agent.key);
        }
      }
      for (const ck of rule.requiresContradictionKeys ?? []) {
        if (!contraMap.has(ck)) {
          push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/revealRules/${rIdx}/requiresContradictionKeys`, `revealRule "${rule.id}" references unknown contradiction "${ck}"`, agent.key);
        }
      }
    });

    (agent.pressureProfile?.increaseRules ?? []).forEach((pRule, pIdx) => {
      if (typeof pRule.delta !== "number" || pRule.delta < 1 || pRule.delta > 10) {
        push("F-SCHEMA", "fatal", `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/delta`, `pressure rule "${pRule.id}" delta must be 1..10`, agent.key);
      }
      for (const ck of pRule.clueKeys ?? []) {
        if (!clueMap.has(ck)) {
          push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/clueKeys`, `pressure rule "${pRule.id}" references unknown clue "${ck}"`, agent.key);
        }
      }
      for (const fk of pRule.factKeys ?? []) {
        if (!factMap.has(fk)) {
          push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/factKeys`, `pressure rule "${pRule.id}" references unknown fact "${fk}"`, agent.key);
        }
      }
      for (const ck of pRule.contradictionKeys ?? []) {
        if (!contraMap.has(ck)) {
          push("F-BROKEN-REF", "fatal", `/agents/${aIdx}/pressureProfile/increaseRules/${pIdx}/contradictionKeys`, `pressure rule "${pRule.id}" references unknown contradiction "${ck}"`, agent.key);
        }
      }
    });
  });

  // Relationships
  pkg.relationships.forEach((rel, idx) => {
    if (!agentMap.has(rel.fromAgentKey) || !agentMap.has(rel.toAgentKey)) {
      push("F-BROKEN-REF", "fatal", `/relationships/${idx}`, `Relationship references unknown agent (${rel.fromAgentKey} -> ${rel.toAgentKey})`);
    }
    for (const fk of rel.knownFactKeysAboutOther ?? []) {
      if (!factMap.has(fk)) {
        push("F-BROKEN-REF", "fatal", `/relationships/${idx}/knownFactKeysAboutOther`, `Relationship references unknown fact "${fk}"`);
      }
    }
  });

  // ActGates
  pkg.actGates.forEach((gate, gIdx) => {
    if (!actMap.has(gate.fromActKey)) {
      push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/fromActKey`, `Act gate "${gate.key}" references unknown fromActKey "${gate.fromActKey}"`, gate.key);
    }
    if (!actMap.has(gate.toActKey)) {
      push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/toActKey`, `Act gate "${gate.key}" references unknown toActKey "${gate.toActKey}"`, gate.key);
    }
    if (gate.unlockChapterKey !== null && gate.unlockChapterKey !== undefined && !chapterMap.has(gate.unlockChapterKey)) {
      push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/unlockChapterKey`, `Act gate "${gate.key}" references unknown unlockChapterKey "${gate.unlockChapterKey}"`, gate.key);
    }
    for (const ck of gate.requiredClueKeys ?? []) {
      if (!clueMap.has(ck)) push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/requiredClueKeys`, `Act gate "${gate.key}" requires unknown clue "${ck}"`, gate.key);
    }
    for (const fk of gate.requiredFactKeys ?? []) {
      if (!factMap.has(fk)) push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/requiredFactKeys`, `Act gate "${gate.key}" requires unknown fact "${fk}"`, gate.key);
    }
    for (const ck of gate.requiredContradictionKeys ?? []) {
      if (!contraMap.has(ck)) push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/requiredContradictionKeys`, `Act gate "${gate.key}" requires unknown contradiction "${ck}"`, gate.key);
    }
    for (const ak of gate.requiredNpcInteractions ?? []) {
      if (!agentMap.has(ak)) push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/requiredNpcInteractions`, `Act gate "${gate.key}" requires unknown NPC "${ak}"`, gate.key);
    }
    for (const req of gate.requiredSceneInteractions ?? []) {
      const sepIdx = req.indexOf(":");
      const sceneKey = sepIdx === -1 ? req : req.slice(0, sepIdx);
      const scene = sceneMap.get(sceneKey);
      if (!scene) {
        push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/requiredSceneInteractions`, `Act gate "${gate.key}" requires unknown scene "${sceneKey}"`, gate.key);
      } else if (sepIdx !== -1) {
        const objRef = req.slice(sepIdx + 1);
        const found = (scene.interactableObjects ?? []).some((o) => o.id === objRef || o.name === objRef);
        if (!found) {
          push("F-BROKEN-REF", "fatal", `/actGates/${gIdx}/requiredSceneInteractions`, `Act gate "${gate.key}" requires unknown object "${objRef}" in scene "${sceneKey}"`, gate.key);
        }
      }
    }
  });

  // Truth refs
  if (!victimMap.has(pkg.truth.victimKey)) {
    push("F-BROKEN-REF", "fatal", "/truth/victimKey", `Truth references unknown victimKey "${pkg.truth.victimKey}"`, pkg.truth.victimKey);
  }
  if (pkg.truth.culpritKind === "non_npc_entity" && pkg.truth.culpritAgentKey !== null) {
    push("F-CULPRIT-SPOILER", "fatal", "/truth/culpritAgentKey", 'culpritKind "non_npc_entity" must set culpritAgentKey to null');
  }
  if (pkg.truth.culpritAgentKey !== null && pkg.truth.culpritAgentKey !== undefined && !agentMap.has(pkg.truth.culpritAgentKey)) {
    push("F-BROKEN-REF", "fatal", "/truth/culpritAgentKey", `Truth culpritAgentKey "${pkg.truth.culpritAgentKey}" does not exist in agents`, pkg.truth.culpritAgentKey);
  }
  for (const key of pkg.truth.decisiveEvidenceKeys ?? []) {
    if (!clueMap.has(key) && !contraMap.has(key) && !factMap.has(key)) {
      push("F-BROKEN-REF", "fatal", "/truth/decisiveEvidenceKeys", `Truth decisiveEvidenceKey "${key}" does not match any clue, contradiction, or fact`, key);
    }
  }

  // 4. Forward Fixed-Point Reachability Simulation
  const reachableActs = new Set();
  const reachableChapters = new Set();
  const reachableFacts = new Set();
  const reachableClues = new Set();
  const reachableContradictions = new Set();
  const interactedNpcs = new Set();
  const interactedScenes = new Set();
  const agentMaxPressure = new Map();
  const agentTriggeredPressure = new Map();

  for (const agent of pkg.agents) {
    agentMaxPressure.set(agent.key, agent.pressureProfile?.baseline ?? 0);
    agentTriggeredPressure.set(agent.key, new Set());
  }

  const entryAct = actMap.get(pkg.manifest.entryActKey);
  if (entryAct) {
    reachableActs.add(entryAct.key);
    const entryLocked = new Set(entryAct.lockedFactKeys ?? []);
    for (const fact of pkg.facts) {
      if (fact.visibility === "public" && !entryLocked.has(fact.key)) {
        reachableFacts.add(fact.key);
      }
    }
  }
  for (const ch of pkg.chapters) {
    if (ch.availableFromStart) reachableChapters.add(ch.key);
  }

  const isFactUnlockedInSomeReachableAct = (factKey, requiredAgentKey) => {
    for (const actKey of reachableActs) {
      const act = actMap.get(actKey);
      if (!act) continue;
      if (requiredAgentKey && !(act.availableAgentKeys ?? []).includes(requiredAgentKey)) continue;
      if (!(act.lockedFactKeys ?? []).includes(factKey)) return true;
    }
    return false;
  };

  const isClueUnlockedInSomeReachableAct = (clueKey, requiredAgentKey) => {
    const clue = clueMap.get(clueKey);
    if (!clue) return false;
    for (const actKey of reachableActs) {
      const act = actMap.get(actKey);
      if (!act) continue;
      if (requiredAgentKey && !(act.availableAgentKeys ?? []).includes(requiredAgentKey)) continue;
      if (!isClueActLocked(pkg, clue, new Set(act.lockedFactKeys ?? []))) return true;
    }
    return false;
  };

  for (let iter = 0; iter < 100; iter += 1) {
    let changed = false;

    const reachableAgents = new Set();
    for (const actKey of reachableActs) {
      const act = actMap.get(actKey);
      if (!act) continue;
      for (const ak of act.availableAgentKeys ?? []) {
        reachableAgents.add(ak);
        const ag = agentMap.get(ak);
        if (ag && ag.type === "npc" && !interactedNpcs.has(ak)) {
          interactedNpcs.add(ak);
          changed = true;
        }
      }
      const lockedSet = new Set(act.lockedFactKeys ?? []);
      for (const fact of pkg.facts) {
        if (fact.visibility === "public" && !lockedSet.has(fact.key) && !reachableFacts.has(fact.key)) {
          reachableFacts.add(fact.key);
          changed = true;
        }
      }
    }

    // Story clues
    for (const clue of pkg.clues) {
      const r = clue.unlockRule ?? {};
      if (r.trigger !== "story" || reachableClues.has(clue.key)) continue;
      if (r.chapterKey && !reachableChapters.has(r.chapterKey)) continue;
      if (!isClueUnlockedInSomeReachableAct(clue.key)) continue;
      if (
        (r.requiresFactKeys ?? []).every((fk) => reachableFacts.has(fk)) &&
        (r.requiresClueKeys ?? []).every((ck) => reachableClues.has(ck))
      ) {
        reachableClues.add(clue.key);
        changed = true;
      }
    }

    // Scene inspections
    for (const scene of pkg.scenes) {
      if (!reachableActs.has(scene.actKey)) continue;
      for (const obj of scene.interactableObjects ?? []) {
        for (const key of [`${scene.key}:${obj.name}`, `${scene.key}:${obj.id}`, scene.key]) {
          if (!interactedScenes.has(key)) {
            interactedScenes.add(key);
            changed = true;
          }
        }
        for (const fk of obj.unlocksFactKeys ?? []) {
          const fact = factMap.get(fk);
          if (!fact || fact.visibility === "truth" || fact.visibility === "private") continue;
          if (!reachableFacts.has(fk) && isFactUnlockedInSomeReachableAct(fk)) {
            reachableFacts.add(fk);
            changed = true;
          }
        }
        for (const ck of obj.unlocksClueKeys ?? []) {
          if (!reachableClues.has(ck) && isClueUnlockedInSomeReachableAct(ck)) {
            reachableClues.add(ck);
            changed = true;
          }
        }
        for (const clue of pkg.clues) {
          const r = clue.unlockRule ?? {};
          if (r.trigger !== "scene-inspect" || reachableClues.has(clue.key)) continue;
          if (r.sceneKey !== scene.key) continue;
          if (r.objectId && r.objectId !== obj.id && r.objectId !== obj.name) continue;
          if (!isClueUnlockedInSomeReachableAct(clue.key)) continue;
          if (
            (r.requiresFactKeys ?? []).every((fk) => reachableFacts.has(fk)) &&
            (r.requiresClueKeys ?? []).every((ck) => reachableClues.has(ck))
          ) {
            reachableClues.add(clue.key);
            changed = true;
          }
        }
      }
    }

    // Agents: clues, pressure, revealRules
    for (const agentKey of reachableAgents) {
      const agent = agentMap.get(agentKey);
      if (!agent) continue;

      for (const clue of pkg.clues) {
        const r = clue.unlockRule ?? {};
        if (r.trigger !== "agent-response" || reachableClues.has(clue.key)) continue;
        if (r.agentKey && r.agentKey !== agentKey) continue;
        if (!isClueUnlockedInSomeReachableAct(clue.key, agentKey)) continue;
        if (
          (r.requiresFactKeys ?? []).every((fk) => reachableFacts.has(fk)) &&
          (r.requiresClueKeys ?? []).every((ck) => reachableClues.has(ck))
        ) {
          reachableClues.add(clue.key);
          changed = true;
        }
      }

      const triggered = agentTriggeredPressure.get(agentKey);
      for (const pRule of agent.pressureProfile?.increaseRules ?? []) {
        if (triggered.has(pRule.id)) continue;
        const hasCond =
          (pRule.clueKeys ?? []).length > 0 ||
          (pRule.factKeys ?? []).length > 0 ||
          (pRule.contradictionKeys ?? []).length > 0;
        const ok =
          !hasCond ||
          (pRule.clueKeys ?? []).some((ck) => reachableClues.has(ck)) ||
          (pRule.factKeys ?? []).some((fk) => reachableFacts.has(fk)) ||
          (pRule.contradictionKeys ?? []).some((ck) => reachableContradictions.has(ck));
        if (ok) {
          triggered.add(pRule.id);
          agentMaxPressure.set(agentKey, (agentMaxPressure.get(agentKey) ?? 0) + pRule.delta);
          changed = true;
        }
      }

      const currentPressure = agentMaxPressure.get(agentKey) ?? 0;
      for (const rule of agent.revealRules ?? []) {
        const fact = factMap.get(rule.factKey);
        if (!fact || fact.visibility === "truth" || fact.visibility === "private") continue;
        if (reachableFacts.has(fact.key)) continue;
        if (!isFactUnlockedInSomeReachableAct(fact.key, agentKey)) continue;
        if (rule.requiresActKey && !reachableActs.has(rule.requiresActKey)) continue;
        if (rule.requiresPressureAtLeast !== undefined && currentPressure < rule.requiresPressureAtLeast) continue;
        if (!(rule.requiresClueKeys ?? []).every((ck) => reachableClues.has(ck))) continue;
        if (!(rule.requiresFactKeys ?? []).every((fk) => reachableFacts.has(fk))) continue;
        if (!(rule.requiresContradictionKeys ?? []).every((ck) => reachableContradictions.has(ck))) continue;
        reachableFacts.add(fact.key);
        changed = true;
      }
    }

    // System clues
    for (const clue of pkg.clues) {
      const r = clue.unlockRule ?? {};
      if (r.trigger !== "system" || reachableClues.has(clue.key)) continue;
      if (!isClueUnlockedInSomeReachableAct(clue.key)) continue;
      const hasPrereqs = (r.requiresFactKeys ?? []).length > 0 || (r.requiresClueKeys ?? []).length > 0;
      if (!hasPrereqs) continue;
      if (
        (r.requiresFactKeys ?? []).every((fk) => reachableFacts.has(fk)) &&
        (r.requiresClueKeys ?? []).every((ck) => reachableClues.has(ck))
      ) {
        reachableClues.add(clue.key);
        changed = true;
      }
    }

    // Contradictions
    for (const contra of pkg.contradictions) {
      if (reachableContradictions.has(contra.key)) continue;
      const allFactsReachable = (contra.factKeys ?? []).every((fk) => {
        const f = factMap.get(fk);
        return f && f.visibility !== "truth" && f.visibility !== "private" && reachableFacts.has(fk);
      });
      if (allFactsReachable) {
        reachableContradictions.add(contra.key);
        changed = true;
      }
    }

    // Act gates
    for (const gate of pkg.actGates) {
      if (!reachableActs.has(gate.fromActKey) || reachableActs.has(gate.toActKey)) continue;
      const ok =
        (gate.requiredClueKeys ?? []).every((ck) => reachableClues.has(ck)) &&
        (gate.requiredFactKeys ?? []).every((fk) => reachableFacts.has(fk)) &&
        (gate.requiredContradictionKeys ?? []).every((ck) => reachableContradictions.has(ck)) &&
        (gate.requiredNpcInteractions ?? []).every((ak) => interactedNpcs.has(ak)) &&
        (gate.requiredSceneInteractions ?? []).every((req) =>
          matchesSceneInteractionRequirement(req, interactedScenes, pkg)
        );
      if (ok) {
        reachableActs.add(gate.toActKey);
        changed = true;
        for (const ch of pkg.chapters) {
          if (
            ch.unlockActKey === gate.toActKey ||
            (gate.unlockChapterKey && ch.key === gate.unlockChapterKey)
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

  // 5. Deadlock cycle detection (Tarjan SCC)
  const depGraph = new Map();
  const addDepEdge = (from, to) => {
    let set = depGraph.get(from);
    if (!set) {
      set = new Set();
      depGraph.set(from, set);
    }
    set.add(to);
  };

  for (const gate of pkg.actGates) {
    const actNode = `act:${gate.toActKey}`;
    addDepEdge(actNode, `act:${gate.fromActKey}`);
    for (const ck of gate.requiredClueKeys ?? []) addDepEdge(actNode, `clue:${ck}`);
    for (const fk of gate.requiredFactKeys ?? []) addDepEdge(actNode, `fact:${fk}`);
    for (const ck of gate.requiredContradictionKeys ?? []) addDepEdge(actNode, `contradiction:${ck}`);
    for (const req of gate.requiredSceneInteractions ?? []) {
      const sceneKey = req.includes(":") ? req.slice(0, req.indexOf(":")) : req;
      const scene = sceneMap.get(sceneKey);
      if (scene) addDepEdge(actNode, `act:${scene.actKey}`);
    }
  }
  for (const contra of pkg.contradictions) {
    for (const fk of contra.factKeys ?? []) addDepEdge(`contradiction:${contra.key}`, `fact:${fk}`);
  }
  for (const clue of pkg.clues) {
    for (const fk of clue.unlockRule?.requiresFactKeys ?? []) addDepEdge(`clue:${clue.key}`, `fact:${fk}`);
    for (const ck of clue.unlockRule?.requiresClueKeys ?? []) addDepEdge(`clue:${clue.key}`, `clue:${ck}`);
  }

  const factUnlockSources = new Map();
  for (const scene of pkg.scenes) {
    for (const obj of scene.interactableObjects ?? []) {
      for (const fk of obj.unlocksFactKeys ?? []) {
        const arr = factUnlockSources.get(fk) ?? [];
        arr.push({ deps: [`act:${scene.actKey}`] });
        factUnlockSources.set(fk, arr);
      }
    }
  }
  for (const agent of pkg.agents) {
    for (const rule of agent.revealRules ?? []) {
      const deps = [];
      if (rule.requiresActKey) deps.push(`act:${rule.requiresActKey}`);
      for (const ck of rule.requiresClueKeys ?? []) deps.push(`clue:${ck}`);
      for (const fk of rule.requiresFactKeys ?? []) deps.push(`fact:${fk}`);
      for (const ck of rule.requiresContradictionKeys ?? []) deps.push(`contradiction:${ck}`);
      const arr = factUnlockSources.get(rule.factKey) ?? [];
      arr.push({ deps });
      factUnlockSources.set(rule.factKey, arr);
    }
  }
  for (const [fk, sources] of factUnlockSources.entries()) {
    if (sources.length === 1) {
      for (const dep of sources[0].deps) addDepEdge(`fact:${fk}`, dep);
    } else if (sources.length > 1) {
      for (const dep of new Set(sources[0].deps)) {
        if (sources.every((s) => s.deps.includes(dep))) addDepEdge(`fact:${fk}`, dep);
      }
    }
  }

  const deadlockCycles = detectCyclesInGraph(depGraph);
  for (const cycle of deadlockCycles) {
    push("F-NO-DEADLOCK-CYCLE", "fatal", "/actGates", `Deadlock dependency cycle detected: ${cycle.join(" -> ")}`);
  }

  // 6. Reachability failures
  const unreachableActKeys = pkg.acts.map((a) => a.key).filter((k) => !reachableActs.has(k));
  for (const actKey of unreachableActKeys) {
    push(
      "F-REACH-ACT",
      "fatal",
      `/acts/${pkg.acts.findIndex((a) => a.key === actKey)}`,
      `Act "${actKey}" is unreachable from entryActKey "${pkg.manifest.entryActKey}"`,
      actKey
    );
  }

  const unreachableChapterKeys = pkg.chapters.map((c) => c.key).filter((k) => !reachableChapters.has(k));
  for (const chKey of unreachableChapterKeys) {
    push(
      "F-REACH-CHAPTER",
      "fatal",
      `/chapters/${pkg.chapters.findIndex((c) => c.key === chKey)}`,
      `Chapter "${chKey}" is unreachable (neither availableFromStart nor unlocked by a reachable act/gate)`,
      chKey
    );
  }

  const missingDecisiveEvidenceKeys = (pkg.truth.decisiveEvidenceKeys ?? []).filter(
    (k) => !reachableClues.has(k) && !reachableFacts.has(k) && !reachableContradictions.has(k)
  );
  for (const key of missingDecisiveEvidenceKeys) {
    push("F-REACH-EVIDENCE", "fatal", "/truth/decisiveEvidenceKeys", `Decisive evidence "${key}" is unreachable during investigation`, key);
  }

  // 7. Accusation coverage & short-answer checks
  pkg.accusationQuestions.forEach((q, qIdx) => {
    const spec = q.answerSpec ?? {};
    for (const ans of spec.acceptedAnswers ?? []) {
      if (String(ans).trim().length <= 1) {
        push(
          "F-SHORT-ANSWER",
          "fatal",
          `/accusationQuestions/${qIdx}/answerSpec/acceptedAnswers`,
          `Accusation question "${q.key}" contains overly short acceptedAnswer "${ans}" (<= 1 char)`,
          q.key
        );
      }
    }
    for (const ck of spec.supportingClueKeys ?? []) {
      if (!clueMap.has(ck)) {
        push("F-ACCUSE-COVERAGE", "fatal", `/accusationQuestions/${qIdx}/answerSpec/supportingClueKeys`, `Accusation question "${q.key}" references unknown supporting clue "${ck}"`, q.key);
      } else if (!reachableClues.has(ck)) {
        push("F-ACCUSE-COVERAGE", "fatal", `/accusationQuestions/${qIdx}/answerSpec/supportingClueKeys`, `Accusation question "${q.key}" relies on unreachable supporting clue "${ck}"`, q.key);
      }
    }
    for (const fk of spec.supportingFactKeys ?? []) {
      if (!factMap.has(fk)) {
        push("F-ACCUSE-COVERAGE", "fatal", `/accusationQuestions/${qIdx}/answerSpec/supportingFactKeys`, `Accusation question "${q.key}" references unknown supporting fact "${fk}"`, q.key);
      } else if (!reachableFacts.has(fk)) {
        push("F-ACCUSE-COVERAGE", "fatal", `/accusationQuestions/${qIdx}/answerSpec/supportingFactKeys`, `Accusation question "${q.key}" relies on unreachable supporting fact "${fk}"`, q.key);
      }
    }
  });

  // 8. Spoiler & coverStory/guardrailSecrets isolation checks
  const truthMethodClauses = splitSignificantClauses(pkg.truth.method, 10);
  const truthMotiveClauses = splitSignificantClauses(pkg.truth.motive, 10);
  const truthFactTexts = pkg.facts
    .filter((f) => f.visibility === "truth")
    .map((f) => normalizeCompact(f.text))
    .filter((t) => t.length >= 12);

  pkg.facts.forEach((f, fIdx) => {
    if (f.visibility !== "public") return;
    const norm = normalizeCompact(f.text);
    for (const tText of truthFactTexts) {
      if (norm.includes(tText)) {
        push("F-CULPRIT-SPOILER", "fatal", `/facts/${fIdx}/text`, `Public fact "${f.key}" leaks truth fact verbatim`, f.key);
      }
    }
  });

  if (pkg.truth.culpritKind === "npc" && pkg.truth.culpritAgentKey) {
    const culpritIdx = pkg.agents.findIndex((a) => a.key === pkg.truth.culpritAgentKey);
    const culprit = pkg.agents[culpritIdx];
    if (culprit) {
      const publicBlob = normalizeCompact(
        [...(culprit.publicBackground ?? []), ...(culprit.coverStory ?? [])].join(" ")
      );
      for (const clause of [...truthMethodClauses, ...truthMotiveClauses]) {
        if (clause.length >= 12 && publicBlob.includes(clause)) {
          push("F-CULPRIT-SPOILER", "fatal", `/agents/${culpritIdx}/coverStory`, `Culprit agent "${culprit.key}" publicBackground/coverStory leaks truth clause`, culprit.key);
          break;
        }
      }
    }
  }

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
      push("F-CHAPTER-SPOILER", "fatal", `/chapters/${chIdx}/bodyMarkdown`, `Starting chapter "${ch.key}" directly contains truth method/motive or truth fact text`, ch.key);
    }
  });

  pkg.agents.forEach((agent, aIdx) => {
    const covers = agent.coverStory ?? [];
    const secrets = agent.guardrailSecrets ?? [];
    if (covers.length === 0 || secrets.length === 0) return;
    const secretSpans = secrets.flatMap((s) => {
      const clauses = splitSignificantClauses(s, 6);
      const full = normalizeCompact(s);
      return clauses.length === 0 && full.length >= 4 ? [full] : clauses;
    });
    for (const cover of covers) {
      const normCover = normalizeCompact(cover);
      const overlap = secretSpans.find((sc) => normCover.includes(sc));
      if (overlap) {
        push(
          "W-COVER-OVERLAP",
          "warning",
          `/agents/${aIdx}/coverStory`,
          `Agent "${agent.key}" coverStory overlaps with guardrailSecrets ("${overlap.slice(0, 16)}")`,
          agent.key,
          "Rewrite coverStory as outward alibi/excuse without repeating secret phrases."
        );
        break;
      }
    }
  });

  const reachability = {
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

  return buildV2Report(pkg, issues, reachability);
}

function buildV2Report(pkg, issues, reachability) {
  const fatalCount = issues.filter((i) => i.severity === "fatal").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  return {
    schemaVersion: "case-package/v2",
    slug: pkg?.manifest?.slug ?? null,
    title: pkg?.manifest?.title ?? null,
    ok: fatalCount === 0,
    fatalCount,
    warningCount,
    summary: {
      chapters: (pkg?.chapters ?? []).length,
      acts: (pkg?.acts ?? []).length,
      actGates: (pkg?.actGates ?? []).length,
      agents: (pkg?.agents ?? []).length,
      facts: (pkg?.facts ?? []).length,
      clues: (pkg?.clues ?? []).length,
      contradictions: (pkg?.contradictions ?? []).length,
      scenes: (pkg?.scenes ?? []).length,
      accusationQuestions: (pkg?.accusationQuestions ?? []).length
    },
    issues,
    ...(reachability ? { reachability } : {})
  };
}

/* ==================== Legacy CasePackageV1 Validator ==================== */

function validateCasePackageV1(pkg, extraIssues = []) {
  const issues = [...extraIssues];
  const add = (jsonPath, message, code = "V1-REF") => {
    issues.push({ code, severity: "fatal", path: jsonPath, message });
  };

  const manifest = pkg?.manifest ?? {};
  const caseFile = pkg?.caseFile ?? {};

  if (manifest.schemaVersion !== "case-package/v1") {
    add("/manifest/schemaVersion", "must equal case-package/v1");
  }
  if (manifest.caseId !== caseFile.id) {
    add("/manifest/caseId", "must match caseFile.id");
  }

  const ids = (items = []) => new Set(items.map((item) => item.id));
  const has = (set, id) => set.has(id);
  const checkUnique = (items = [], label) => {
    const seen = new Set();
    for (const item of items) {
      if (!item?.id) {
        add(`/${label}`, "item is missing id");
        continue;
      }
      if (seen.has(item.id)) add(`/${label}`, `duplicate id '${item.id}'`);
      seen.add(item.id);
    }
  };
  const checkRef = (set, id, pathLabel, kind) => {
    if (id && !has(set, id)) add(pathLabel, `unknown ${kind} id '${id}'`);
  };

  const agentIds = ids(caseFile.agents);
  const clueIds = ids(caseFile.clues);
  const factIds = ids(caseFile.facts);
  const actIds = ids(caseFile.acts);
  const chapterIds = ids(caseFile.chapters);
  const victimIds = ids(caseFile.victims);
  const contradictionIds = ids(caseFile.contradictions);

  checkUnique(caseFile.agents, "agents");
  checkUnique(caseFile.clues, "clues");
  checkUnique(caseFile.facts, "facts");
  checkUnique(caseFile.acts, "acts");
  checkUnique(caseFile.actGates, "actGates");
  checkUnique(caseFile.scenes, "scenes");
  checkUnique(caseFile.chapters, "chapters");
  checkUnique(caseFile.victims, "victims");
  checkUnique(caseFile.contradictions, "contradictions");
  checkUnique(caseFile.accusation?.questions, "accusation.questions");

  const general = (caseFile.agents ?? []).find((a) => a.id === "general");
  if (!general || general.type !== "general") {
    add("/agents", "must include a general agent with id 'general' and type 'general'");
  }
  if (!has(chapterIds, manifest.entryChapterId)) {
    add("/manifest/entryChapterId", "must match a chapter id");
  }
  if (!has(victimIds, caseFile.truth?.victim)) {
    add("/truth/victim", "must match a victim id");
  }

  (caseFile.facts ?? []).forEach((fact, idx) => {
    (fact.ownerAgentIds ?? []).forEach((id) => checkRef(agentIds, id, `/facts/${idx}/ownerAgentIds`, "agent"));
    (fact.relatedClueIds ?? []).forEach((id) => checkRef(clueIds, id, `/facts/${idx}/relatedClueIds`, "clue"));
    checkRef(actIds, fact.actId, `/facts/${idx}/actId`, "act");
  });
  (caseFile.acts ?? []).forEach((act, idx) => {
    (act.availableAgentIds ?? []).forEach((id) => checkRef(agentIds, id, `/acts/${idx}/availableAgentIds`, "agent"));
    (act.lockedFactIds ?? []).forEach((id) => checkRef(factIds, id, `/acts/${idx}/lockedFactIds`, "fact"));
  });
  (caseFile.actGates ?? []).forEach((gate, idx) => {
    checkRef(actIds, gate.fromActId, `/actGates/${idx}/fromActId`, "act");
    checkRef(actIds, gate.toActId, `/actGates/${idx}/toActId`, "act");
    (gate.requiredClueIds ?? []).forEach((id) => checkRef(clueIds, id, `/actGates/${idx}/requiredClueIds`, "clue"));
    (gate.requiredFactIds ?? []).forEach((id) => checkRef(factIds, id, `/actGates/${idx}/requiredFactIds`, "fact"));
    (gate.requiredContradictionIds ?? []).forEach((id) => checkRef(contradictionIds, id, `/actGates/${idx}/requiredContradictionIds`, "contradiction"));
    (gate.requiredNpcInteractions ?? []).forEach((id) => checkRef(agentIds, id, `/actGates/${idx}/requiredNpcInteractions`, "agent"));
  });
  (caseFile.contradictions ?? []).forEach((c, idx) => {
    (c.factIds ?? []).forEach((id) => checkRef(factIds, id, `/contradictions/${idx}/factIds`, "fact"));
    (c.clueIds ?? []).forEach((id) => checkRef(clueIds, id, `/contradictions/${idx}/clueIds`, "clue"));
    (c.agentIds ?? []).forEach((id) => checkRef(agentIds, id, `/contradictions/${idx}/agentIds`, "agent"));
  });
  (caseFile.agents ?? []).forEach((agent, aIdx) => {
    (agent.revealRules ?? []).forEach((rule, rIdx) => {
      checkRef(factIds, rule.factId, `/agents/${aIdx}/revealRules/${rIdx}/factId`, "fact");
      checkRef(actIds, rule.requiresAct, `/agents/${aIdx}/revealRules/${rIdx}/requiresAct`, "act");
      (rule.requiresClues ?? []).forEach((id) => checkRef(clueIds, id, `/agents/${aIdx}/revealRules/${rIdx}/requiresClues`, "clue"));
      (rule.requiresContradictions ?? []).forEach((id) => checkRef(contradictionIds, id, `/agents/${aIdx}/revealRules/${rIdx}/requiresContradictions`, "contradiction"));
    });
  });

  const fatalCount = issues.filter((i) => i.severity === "fatal").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  return {
    schemaVersion: "case-package/v1",
    slug: caseFile.id ?? null,
    title: manifest.title ?? caseFile.title ?? null,
    ok: fatalCount === 0,
    fatalCount,
    warningCount,
    summary: {
      chapters: (caseFile.chapters ?? []).length,
      acts: (caseFile.acts ?? []).length,
      actGates: (caseFile.actGates ?? []).length,
      agents: (caseFile.agents ?? []).length,
      facts: (caseFile.facts ?? []).length,
      clues: (caseFile.clues ?? []).length,
      contradictions: (caseFile.contradictions ?? []).length,
      scenes: (caseFile.scenes ?? []).length,
      accusationQuestions: (caseFile.accusation?.questions ?? []).length
    },
    issues
  };
}

/* ==================== CLI Runner ==================== */

const results = [];
let allOk = true;

for (const target of targets) {
  try {
    const loaded = await loadTarget(target);
    const report =
      loaded.kind === "case-package/v1"
        ? validateCasePackageV1(loaded.data, loaded.extraIssues)
        : validateCasePackageV2(loaded.data, loaded.extraIssues);
    if (!report.ok) allOk = false;
    results.push({ target, generatedAt: new Date().toISOString(), ...report });
  } catch (error) {
    allOk = false;
    results.push({
      target,
      generatedAt: new Date().toISOString(),
      schemaVersion: "unknown",
      slug: null,
      title: null,
      ok: false,
      fatalCount: 1,
      warningCount: 0,
      issues: [
        {
          code: "F-READ-ERROR",
          severity: "fatal",
          path: "/",
          message: error instanceof Error ? error.message : String(error)
        }
      ]
    });
  }
}

if (jsonMode) {
  const payload = results.length === 1 ? results[0] : { ok: allOk, results };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
} else {
  for (const res of results) {
    const label = res.slug ? `${res.slug} (${res.title ?? ""})` : res.target;
    if (res.ok) {
      const s = res.summary ?? {};
      process.stdout.write(
        `[PASS] ${label} [${res.schemaVersion}] — ` +
          `${s.acts ?? 0} acts, ${s.chapters ?? 0} chapters, ${s.agents ?? 0} agents, ` +
          `${s.facts ?? 0} facts, ${s.clues ?? 0} clues, ${s.accusationQuestions ?? 0} questions ` +
          `(0 fatal, ${res.warningCount} warning)\n`
      );
      if (res.warningCount > 0) {
        for (const issue of res.issues.filter((i) => i.severity === "warning")) {
          process.stdout.write(`  [WARN] ${issue.code} ${issue.path}: ${issue.message}\n`);
        }
      }
    } else {
      process.stderr.write(
        `[FAIL] ${label} [${res.schemaVersion}] — ${res.fatalCount} fatal, ${res.warningCount} warning\n`
      );
      for (const issue of res.issues) {
        process.stderr.write(`  [${issue.severity.toUpperCase()}] ${issue.code} ${issue.path}: ${issue.message}\n`);
      }
    }
  }
}

process.exit(allOk ? 0 : 1);
