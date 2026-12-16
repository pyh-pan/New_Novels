import { z } from "zod";

export const keySlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-_]*$/, "Must be lowercase slug key");

export const rightsStatusSchema = z.enum([
  "public_domain",
  "licensed",
  "original",
  "needs_review",
  "restricted"
]);

export const caseVisibilitySchema = z.enum(["bundled", "private", "unlisted", "public"]);

export const moodSchema = z.enum(["calm", "guarded", "cornered"]);

export const factVisibilitySchema = z.enum(["public", "unlocked", "private", "truth"]);

export const clueTagSchema = z.enum(["clue", "testimony", "doubt", "contradiction"]);

export const noteTagSchema = z.enum(["comment", "clue", "testimony", "doubt", "contradiction"]);

export const revealModeSchema = z.enum(["direct", "reluctant", "evasive", "partial"]);

export const culpritKindSchema = z.enum(["npc", "non_npc_entity", "conspiracy", "accident"]);

export const caseSourceMetaSchema = z.object({
  title: z.string().min(1),
  author: z.string().min(1),
  origin: z.string().default("bundled"),
  rightsStatus: rightsStatusSchema.default("needs_review"),
  rightsNote: z.string().default("")
});

export const caseManifestV2Schema = z.object({
  schemaVersion: z.literal("case-package/v2"),
  slug: keySlugSchema,
  title: z.string().min(1),
  subtitle: z.string().default(""),
  synopsis: z.string().default(""),
  language: z.string().default("zh-CN"),
  entryActKey: keySlugSchema,
  entryChapterKey: keySlugSchema,
  tags: z.array(z.string()).default([]),
  source: caseSourceMetaSchema
});

export const chapterParagraphSchema = z.object({
  index: z.number().int().min(0),
  text: z.string().min(1),
  charCount: z.number().int().min(1)
});

export const caseChapterV2Schema = z.object({
  key: keySlugSchema,
  sortOrder: z.number().int().min(0),
  title: z.string().min(1),
  subtitle: z.string().default(""),
  bodyMarkdown: z.string().min(1),
  paragraphs: z.array(chapterParagraphSchema).min(1),
  availableFromStart: z.boolean(),
  unlockActKey: keySlugSchema.nullable().default(null)
});

export const caseActV2Schema = z.object({
  key: keySlugSchema,
  sortOrder: z.number().int().min(0),
  title: z.string().min(1),
  summary: z.string().default(""),
  availableAgentKeys: z.array(keySlugSchema).min(1),
  lockedFactKeys: z.array(keySlugSchema).default([]),
  entryBeats: z.array(z.string()).default([])
});

export const caseActGateV2Schema = z.object({
  key: keySlugSchema,
  fromActKey: keySlugSchema,
  toActKey: keySlugSchema,
  requiredClueKeys: z.array(keySlugSchema).default([]),
  requiredFactKeys: z.array(keySlugSchema).default([]),
  requiredContradictionKeys: z.array(keySlugSchema).default([]),
  requiredNpcInteractions: z.array(keySlugSchema).default([]),
  requiredSceneInteractions: z.array(z.string().min(1)).default([]),
  unlockNarrative: z.string().min(1),
  unlockChapterKey: keySlugSchema.nullable().default(null)
});

export const pressureIncreaseRuleSchema = z.object({
  id: z.string().min(1),
  topics: z.array(z.string().min(1)).default([]),
  clueKeys: z.array(keySlugSchema).default([]),
  factKeys: z.array(keySlugSchema).default([]),
  contradictionKeys: z.array(keySlugSchema).default([]),
  delta: z.number().int().min(1).max(10),
  reason: z.string().min(1)
});

export const pressureProfileSchema = z.object({
  baseline: z.number().int().min(0).max(10).default(0),
  thresholds: z.object({
    guarded: z.number().int().min(1).default(3),
    cornered: z.number().int().min(2).default(6)
  }),
  increaseRules: z.array(pressureIncreaseRuleSchema).default([])
});

export const revealRuleV2Schema = z.object({
  id: z.string().min(1),
  factKey: keySlugSchema,
  requiresTopics: z.array(z.string().min(1)).default([]),
  requiresClueKeys: z.array(keySlugSchema).default([]),
  requiresFactKeys: z.array(keySlugSchema).default([]),
  requiresContradictionKeys: z.array(keySlugSchema).default([]),
  requiresPressureAtLeast: z.number().int().min(0).optional(),
  requiresActKey: keySlugSchema.optional(),
  revealMode: revealModeSchema.default("direct")
});

export const agentPersonalitySchema = z.object({
  speechStyle: z.string().min(1),
  emotionalBaseline: z.string().min(1),
  stressResponse: z.string().min(1),
  evasiveHabits: z.array(z.string()).default([])
});

export const emotionalArcSchema = z.object({
  calm: z.string().min(1),
  guarded: z.string().min(1),
  cornered: z.string().min(1)
});

/**
 * Constructional Information Isolation:
 * - `coverStory` & `deflectionDirectives`: safe to inject into LLM persona prompt.
 * - `guardrailSecrets`: NEVER sent to LLM; used exclusively by deterministic server Guardrail.
 */
export const caseAgentV2Schema = z.object({
  key: keySlugSchema,
  type: z.enum(["general", "npc"]),
  sortOrder: z.number().int().min(0),
  name: z.string().min(1),
  publicRole: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
  promptVersion: z.string().default("agent-runtime/v3"),
  lieStrategy: z.array(z.string()).default([]),
  personality: agentPersonalitySchema,
  emotionalArc: emotionalArcSchema,
  styleAnchors: z.array(z.string().min(1)).min(1),
  publicBackground: z.array(z.string()).default([]),
  coverStory: z.array(z.string()).default([]),
  deflectionDirectives: z.array(z.string()).default([]),
  guardrailSecrets: z.array(z.string()).default([]),
  pressureProfile: pressureProfileSchema,
  revealRules: z.array(revealRuleV2Schema).default([])
});

export const caseFactV2Schema = z.object({
  key: keySlugSchema,
  text: z.string().min(1),
  visibility: factVisibilitySchema,
  actKey: keySlugSchema.nullable().default(null),
  ownerAgentKeys: z.array(keySlugSchema).default([]),
  relatedClueKeys: z.array(keySlugSchema).default([]),
  keywords: z.array(z.string().min(1)).default([])
});

export const clueUnlockRuleV2Schema = z.object({
  trigger: z.enum(["story", "agent-response", "scene-inspect", "system"]),
  agentKey: keySlugSchema.optional(),
  chapterKey: keySlugSchema.optional(),
  sceneKey: keySlugSchema.optional(),
  objectId: z.string().optional(),
  topics: z.array(z.string().min(1)).default([]),
  requiresFactKeys: z.array(keySlugSchema).default([]),
  requiresClueKeys: z.array(keySlugSchema).default([])
});

export const caseClueV2Schema = z.object({
  key: keySlugSchema,
  sortOrder: z.number().int().min(0),
  title: z.string().min(1),
  text: z.string().min(1),
  tag: clueTagSchema,
  sourceLabel: z.string().min(1),
  unlockHints: z.array(z.string()).default([]),
  unlockRule: clueUnlockRuleV2Schema
});

export const caseContradictionV2Schema = z.object({
  key: keySlugSchema,
  title: z.string().min(1),
  description: z.string().default(""),
  factKeys: z.array(keySlugSchema).min(2),
  clueKeys: z.array(keySlugSchema).default([]),
  agentKeys: z.array(keySlugSchema).default([])
});

export const sceneInteractableObjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  inspectPrompt: z.string().default(""),
  inspectResult: z.string().min(1),
  unlocksFactKeys: z.array(keySlugSchema).default([]),
  unlocksClueKeys: z.array(keySlugSchema).default([])
});

export const caseSceneV2Schema = z.object({
  key: keySlugSchema,
  actKey: keySlugSchema,
  title: z.string().min(1),
  location: z.string().min(1),
  ambientText: z.string().default(""),
  illustrationBlobId: z.string().uuid().nullable().optional(),
  interactableObjects: z.array(sceneInteractableObjectSchema).default([])
});

export const caseRelationshipV2Schema = z.object({
  fromAgentKey: keySlugSchema,
  toAgentKey: keySlugSchema,
  attitude: z.string().min(1),
  summary: z.string().default(""),
  knownFactKeysAboutOther: z.array(keySlugSchema).default([])
});

export const caseVictimV2Schema = z.object({
  key: keySlugSchema,
  name: z.string().min(1),
  role: z.string().default(""),
  causeOfDeath: z.string().default("")
});

export const caseGlobalContextV2Schema = z.object({
  era: z.string().default(""),
  setting: z.string().min(1),
  casePremise: z.string().min(1),
  toneRules: z.array(z.string()).default([]),
  generalKeywords: z.array(z.string()).default([])
});

export const accusationAnswerSpecSchema = z.object({
  acceptedAnswers: z.array(z.string().min(1)).min(1),
  requiredConcepts: z.array(z.array(z.string().min(1)).min(1)).default([]),
  rubric: z.string().default(""),
  supportingClueKeys: z.array(keySlugSchema).default([]),
  supportingFactKeys: z.array(keySlugSchema).default([])
});

export const caseAccusationQuestionV2Schema = z.object({
  key: keySlugSchema,
  sortOrder: z.number().int().min(0),
  prompt: z.string().min(1),
  answerSpec: accusationAnswerSpecSchema,
  explanation: z.string().min(1)
});

export const caseTruthV2Schema = z
  .object({
    culpritKind: culpritKindSchema,
    culpritAgentKey: keySlugSchema.nullable(),
    culpritEntityName: z.string().min(1),
    victimKey: keySlugSchema,
    motive: z.string().min(1),
    method: z.string().min(1),
    decisiveEvidenceKeys: z.array(keySlugSchema).min(1)
  })
  .refine((t) => (t.culpritKind === "npc" ? t.culpritAgentKey !== null : true), {
    message: "culpritAgentKey is required when culpritKind is 'npc'",
    path: ["culpritAgentKey"]
  });

export const casePackageV2Schema = z.object({
  manifest: caseManifestV2Schema,
  globalContext: caseGlobalContextV2Schema,
  victims: z.array(caseVictimV2Schema).min(1),
  acts: z.array(caseActV2Schema).min(1),
  chapters: z.array(caseChapterV2Schema).min(1),
  agents: z.array(caseAgentV2Schema).min(1),
  facts: z.array(caseFactV2Schema).min(1),
  clues: z.array(caseClueV2Schema).min(1),
  contradictions: z.array(caseContradictionV2Schema).default([]),
  scenes: z.array(caseSceneV2Schema).default([]),
  relationships: z.array(caseRelationshipV2Schema).default([]),
  actGates: z.array(caseActGateV2Schema).default([]),
  accusationQuestions: z.array(caseAccusationQuestionV2Schema).min(1),
  truth: caseTruthV2Schema
});

export type RightsStatus = z.infer<typeof rightsStatusSchema>;
export type CaseVisibility = z.infer<typeof caseVisibilitySchema>;
export type Mood = z.infer<typeof moodSchema>;
export type FactVisibility = z.infer<typeof factVisibilitySchema>;
export type ClueTag = z.infer<typeof clueTagSchema>;
export type NoteTag = z.infer<typeof noteTagSchema>;
export type RevealMode = z.infer<typeof revealModeSchema>;
export type CulpritKind = z.infer<typeof culpritKindSchema>;
export type CaseManifestV2 = z.infer<typeof caseManifestV2Schema>;
export type ChapterParagraph = z.infer<typeof chapterParagraphSchema>;
export type CaseChapterV2 = z.infer<typeof caseChapterV2Schema>;
export type CaseActV2 = z.infer<typeof caseActV2Schema>;
export type CaseActGateV2 = z.infer<typeof caseActGateV2Schema>;
export type PressureIncreaseRule = z.infer<typeof pressureIncreaseRuleSchema>;
export type PressureProfile = z.infer<typeof pressureProfileSchema>;
export type RevealRuleV2 = z.infer<typeof revealRuleV2Schema>;
export type CaseAgentV2 = z.infer<typeof caseAgentV2Schema>;
export type CaseFactV2 = z.infer<typeof caseFactV2Schema>;
export type ClueUnlockRuleV2 = z.infer<typeof clueUnlockRuleV2Schema>;
export type CaseClueV2 = z.infer<typeof caseClueV2Schema>;
export type CaseContradictionV2 = z.infer<typeof caseContradictionV2Schema>;
export type SceneInteractableObject = z.infer<typeof sceneInteractableObjectSchema>;
export type CaseSceneV2 = z.infer<typeof caseSceneV2Schema>;
export type CaseRelationshipV2 = z.infer<typeof caseRelationshipV2Schema>;
export type CaseVictimV2 = z.infer<typeof caseVictimV2Schema>;
export type CaseGlobalContextV2 = z.infer<typeof caseGlobalContextV2Schema>;
export type AccusationAnswerSpec = z.infer<typeof accusationAnswerSpecSchema>;
export type CaseAccusationQuestionV2 = z.infer<typeof caseAccusationQuestionV2Schema>;
export type CaseTruthV2 = z.infer<typeof caseTruthV2Schema>;
export type CasePackageV2 = z.infer<typeof casePackageV2Schema>;
