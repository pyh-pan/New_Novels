import { z } from "zod";
import { anchorRefSchema, highlightColorSchema } from "./anchor";
import {
  casePackageV2Schema,
  caseVisibilitySchema,
  chapterParagraphSchema,
  moodSchema,
  noteTagSchema,
  rightsStatusSchema
} from "./case-v2";
import {
  discoveredClueSummarySchema,
  discoveredContradictionSummarySchema,
  discoveredFactSummarySchema,
  publicAgentCardSchema,
  publicSceneCardSchema,
  studioJobStepSchema
} from "./sse";
import { jsonPatchOpSchema, validationReportSchema } from "./validation";

export const apiErrorCodeSchema = z.enum([
  "INVALID_REQUEST",
  "MISSING_IDEMPOTENCY_KEY",
  "UNAUTHENTICATED",
  "TOKEN_EXPIRED",
  "REFRESH_TOKEN_REUSED",
  "FORBIDDEN",
  "CHAPTER_LOCKED",
  "AGENT_NOT_AVAILABLE_IN_ACT",
  "CASE_NOT_SOLVED_YET",
  "CASE_NOT_FOUND",
  "SAVE_NOT_FOUND",
  "NOTE_NOT_FOUND",
  "HIGHLIGHT_NOT_FOUND",
  "JOB_NOT_FOUND",
  "DRAFT_NOT_FOUND",
  "PROPOSAL_NOT_FOUND",
  "BLOB_NOT_FOUND",
  "IDEMPOTENCY_CONFLICT",
  "TURN_IN_PROGRESS",
  "SLUG_CONFLICT",
  "VERSION_CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "PUBLISH_BLOCKED_BY_VALIDATION",
  "INVALID_ARCHIVE",
  "ANCHOR_OUT_OF_BOUNDS",
  "SAVE_ALREADY_SOLVED",
  "CASE_INVALID_ACCUSATION_CONFIG",
  "RATE_LIMITED",
  "TEXT_AI_UNAVAILABLE",
  "IMAGE_AI_UNAVAILABLE",
  "AI_UPSTREAM_UNAVAILABLE",
  "DB_UNAVAILABLE",
  "INTERNAL_ERROR"
]);

export const apiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    retryable: z.boolean(),
    details: z.record(z.unknown()).optional(),
    requestId: z.string()
  })
});

export const responseMetaSchema = z.object({
  requestId: z.string(),
  serverTime: z.string()
});

export const authModeSchema = z.enum(["cowork_sso", "web_cookie", "bearer_jwt"]);

export const sessionMeSchema = z.object({
  user: z.object({
    id: z.string().uuid(),
    displayName: z.string(),
    handle: z.string().nullable(),
    email: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    role: z.enum(["player", "creator", "admin"])
  }),
  authMode: authModeSchema,
  capabilities: z.object({
    textAiEnabled: z.boolean(),
    imageAiEnabled: z.boolean(),
    studioEnabled: z.boolean(),
    directBlobUpload: z.boolean(),
    maxSourceUploadBytes: z.number().int(),
    maxPackageUploadBytes: z.number().int(),
    supportedAuthProviders: z.array(z.string())
  })
});

export const saveSummarySchema = z.object({
  saveId: z.string().uuid(),
  caseId: z.string().uuid(),
  caseVersionId: z.string().uuid(),
  slotNo: z.number().int().min(1),
  status: z.enum(["active", "solved", "abandoned"]),
  currentActKey: z.string(),
  currentChapterKey: z.string(),
  stateVersion: z.number().int().min(1),
  discoveredCluesCount: z.number().int().min(0),
  totalCluesCount: z.number().int().min(0),
  lastPlayedAt: z.string()
});

export const caseShelfSummarySchema = z.object({
  caseId: z.string().uuid(),
  slug: z.string(),
  title: z.string(),
  subtitle: z.string(),
  synopsis: z.string(),
  sourceTitle: z.string(),
  sourceAuthor: z.string(),
  visibility: caseVisibilitySchema,
  rightsStatus: rightsStatusSchema,
  tags: z.array(z.string()),
  publishedVersionId: z.string().uuid(),
  versionNo: z.number().int().min(1),
  coverBlobId: z.string().uuid().nullable(),
  stats: z.object({
    chapters: z.number().int(),
    agents: z.number().int(),
    acts: z.number().int(),
    clues: z.number().int(),
    estimatedMinutes: z.number().int()
  }),
  myActiveSave: saveSummarySchema.nullable()
});

export const immutableChapterDtoSchema = z.object({
  key: z.string(),
  sortOrder: z.number().int().min(0),
  title: z.string(),
  subtitle: z.string(),
  paragraphs: z.array(chapterParagraphSchema),
  charCount: z.number().int().min(0)
});

export const caseVersionBundleSchema = z.object({
  versionId: z.string().uuid(),
  caseId: z.string().uuid(),
  slug: z.string(),
  versionNo: z.number().int().min(1),
  contentHash: z.string(),
  title: z.string(),
  subtitle: z.string(),
  sourceTitle: z.string(),
  sourceAuthor: z.string(),
  coverBlobId: z.string().uuid().nullable(),
  entryActKey: z.string(),
  entryChapterKey: z.string(),
  acts: z.array(
    z.object({
      key: z.string(),
      sortOrder: z.number().int(),
      title: z.string(),
      summary: z.string(),
      entryBeats: z.array(z.string())
    })
  ),
  chapterOutline: z.array(
    z.object({
      key: z.string(),
      sortOrder: z.number().int(),
      title: z.string(),
      subtitle: z.string(),
      availableFromStart: z.boolean(),
      unlockActKey: z.string().nullable(),
      charCount: z.number().int()
    })
  ),
  chapters: z.array(immutableChapterDtoSchema),
  initialAgents: z.array(publicAgentCardSchema),
  initialScenes: z.array(publicSceneCardSchema),
  accusationQuestionCount: z.number().int().min(1)
});

export const createSaveRequestSchema = z.object({
  caseId: z.string().min(1),
  slotMode: z.enum(["resume_or_create", "new_replay"]).default("resume_or_create")
});

export const gameSaveSnapshotSchema = z.object({
  saveId: z.string().uuid(),
  caseId: z.string().uuid(),
  caseSlug: z.string(),
  caseVersionId: z.string().uuid(),
  slotNo: z.number().int().min(1),
  status: z.enum(["active", "solved", "abandoned"]),
  stateVersion: z.number().int().min(1),
  latestTurnSeq: z.number().int().min(0),
  currentActKey: z.string(),
  currentChapterKey: z.string(),
  unlockedActKeys: z.array(z.string()),
  unlockedChapterKeys: z.array(z.string()),
  availableAgents: z.array(publicAgentCardSchema),
  availableScenes: z.array(publicSceneCardSchema),
  discoveries: z.object({
    clues: z.array(discoveredClueSummarySchema),
    facts: z.array(discoveredFactSummarySchema),
    contradictions: z.array(discoveredContradictionSummarySchema),
    sceneInteractionKeys: z.array(z.string())
  }),
  updatedAt: z.string()
});

export const patchSaveRequestSchema = z.object({
  currentChapterKey: z.string().min(1).optional(),
  status: z.enum(["active", "abandoned"]).optional()
});

export const createTurnRequestSchema = z.object({
  targetId: z.string().min(1),
  message: z.string().trim().min(1).max(1500),
  clientSentAt: z.string().optional()
});

export const investigationTurnDtoSchema = z.object({
  turnId: z.string().uuid(),
  saveId: z.string().uuid(),
  agentKey: z.string(),
  seqNo: z.number().int().min(1),
  userMessage: z.string(),
  assistantReply: z.string(),
  assistantParagraphs: z.array(chapterParagraphSchema),
  revealedFactKeys: z.array(z.string()),
  discoveredClueKeys: z.array(z.string()),
  discoveredContradictionKeys: z.array(z.string()),
  sceneInteractionKeys: z.array(z.string()),
  actGateUnlockedKey: z.string().nullable(),
  moodAfter: moodSchema.nullable(),
  guardStatus: z.enum(["passed", "repaired", "fallback"]),
  createdAt: z.string()
});

export const inspectSceneRequestSchema = z.object({
  objectId: z.string().min(1)
});

export const saveHintsResponseSchema = z.object({
  hints: z.array(z.string()),
  currentActKey: z.string(),
  currentActIndex: z.number().int().min(0),
  totalActs: z.number().int().min(1),
  readyForAccusation: z.boolean()
});

export const inspectSceneResponseSchema = z.object({
  sceneKey: z.string(),
  objectId: z.string(),
  objectName: z.string(),
  description: z.string(),
  alreadyInspected: z.boolean(),
  stateVersion: z.number().int().min(1),
  addedClues: z.array(discoveredClueSummarySchema),
  addedFacts: z.array(discoveredFactSummarySchema),
  addedContradictions: z.array(discoveredContradictionSummarySchema),
  actUnlocked: z
    .object({
      gateKey: z.string(),
      fromActKey: z.string(),
      toActKey: z.string(),
      unlockNarrative: z.string(),
      unlockedChapterKeys: z.array(z.string()),
      newlyAvailableAgents: z.array(publicAgentCardSchema),
      newlyAvailableScenes: z.array(publicSceneCardSchema)
    })
    .nullable()
});

export const playerNoteDtoSchema = z.object({
  noteId: z.string().uuid(),
  saveId: z.string().uuid(),
  tag: noteTagSchema,
  body: z.string(),
  sourceLabel: z.string(),
  version: z.number().int().min(1),
  anchor: anchorRefSchema.nullable(),
  highlightId: z.string().uuid().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable()
});

export const textHighlightDtoSchema = z.object({
  highlightId: z.string().uuid(),
  saveId: z.string().uuid(),
  noteId: z.string().uuid().nullable(),
  anchor: anchorRefSchema,
  color: highlightColorSchema,
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable()
});

export const createHighlightRequestSchema = z.object({
  anchor: anchorRefSchema,
  color: highlightColorSchema.default("amber"),
  noteId: z.string().uuid().nullable().optional()
});

export const createNoteRequestSchema = z.object({
  tag: noteTagSchema.default("clue"),
  body: z.string().trim().min(1).max(4000),
  sourceLabel: z.string().trim().min(1).max(160).default("手动记录"),
  anchor: anchorRefSchema.optional(),
  highlightColor: highlightColorSchema.default("amber")
});

export const patchNoteRequestSchema = z.object({
  tag: noteTagSchema.optional(),
  body: z.string().trim().min(1).max(4000).optional()
});

export const accusationStateDtoSchema = z.object({
  saveId: z.string().uuid(),
  caseTitle: z.string(),
  status: z.enum(["ready", "in_progress", "solved"]),
  totalQuestions: z.number().int().min(1),
  currentQuestionIndex: z.number().int().min(0),
  currentQuestion: z
    .object({
      key: z.string(),
      index: z.number().int().min(0),
      prompt: z.string()
    })
    .nullable(),
  attemptsCount: z.number().int().min(0),
  solvedAt: z.string().nullable()
});

export const submitAccusationRequestSchema = z.object({
  questionIndex: z.number().int().min(0),
  answer: z.string().trim().min(1).max(1500)
});

export const truthRevealDtoSchema = z.object({
  culpritKind: z.string(),
  culpritAgentKey: z.string().nullable(),
  culpritName: z.string(),
  motive: z.string(),
  method: z.string(),
  decisiveEvidence: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      text: z.string(),
      discoveredByPlayer: z.boolean()
    })
  )
});

export const submitAccusationResponseSchema = z.discriminatedUnion("verdict", [
  z.object({
    verdict: z.literal("wrong"),
    attemptId: z.string().uuid(),
    feedback: z.string(),
    resetToQuestionIndex: z.number().int().min(0),
    attemptsCount: z.number().int().min(1)
  }),
  z.object({
    verdict: z.literal("partial"),
    attemptId: z.string().uuid(),
    feedback: z.string(),
    currentQuestionIndex: z.number().int().min(0),
    attemptsCount: z.number().int().min(1)
  }),
  z.object({
    verdict: z.literal("next"),
    attemptId: z.string().uuid(),
    feedback: z.string(),
    nextQuestionIndex: z.number().int().min(1),
    nextQuestion: z.object({
      key: z.string(),
      index: z.number().int().min(1),
      prompt: z.string()
    }),
    totalQuestions: z.number().int().min(1)
  }),
  z.object({
    verdict: z.literal("solved"),
    attemptId: z.string().uuid(),
    feedback: z.string(),
    solvedAt: z.string(),
    stateVersion: z.number().int().min(1),
    truth: truthRevealDtoSchema,
    recapAvailable: z.literal(true)
  })
]);

export const caseRecapDtoSchema = z.object({
  saveId: z.string().uuid(),
  caseTitle: z.string(),
  solvedAt: z.string(),
  stats: z.object({
    totalTurns: z.number().int(),
    discoveredClues: z.number().int(),
    totalClues: z.number().int(),
    discoveredFacts: z.number().int(),
    discoveredContradictions: z.number().int(),
    accusationAttempts: z.number().int()
  }),
  truth: truthRevealDtoSchema,
  deductionChain: z.array(
    z.object({
      step: z.number().int().min(1),
      entityType: z.enum(["clue", "fact", "contradiction"]),
      key: z.string(),
      title: z.string(),
      text: z.string(),
      discoveredByPlayer: z.boolean()
    })
  ),
  missedClues: z.array(discoveredClueSummarySchema),
  questionExplanations: z.array(
    z.object({
      questionKey: z.string(),
      prompt: z.string(),
      explanation: z.string()
    })
  )
});

/* ---------------- Studio v2 Contracts ---------------- */

export const studioDraftSummarySchema = z.object({
  draftId: z.string().uuid(),
  caseId: z.string().uuid(),
  slug: z.string(),
  title: z.string(),
  origin: z.enum(["generated_from_source", "uploaded_package", "forked_version", "manual"]),
  status: z.enum(["draft", "validating", "ready", "published", "archived"]),
  revisionNo: z.number().int().min(1),
  isPublishable: z.boolean(),
  fatalCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
  coverBlobId: z.string().uuid().nullable(),
  publishedVersionId: z.string().uuid().nullable(),
  updatedAt: z.string()
});

export const studioDraftDetailSchema = studioDraftSummarySchema.extend({
  casePackage: casePackageV2Schema,
  validationReport: validationReportSchema,
  adaptationNotes: z.string().default("")
});

export const studioDraftRevisionDtoSchema = z.object({
  revisionId: z.string().uuid(),
  draftId: z.string().uuid(),
  revisionNo: z.number().int().min(1),
  source: z.enum(["initial_import", "ai_adaptation", "manual_edit", "copilot_patch", "undo_restore"]),
  targetNodeRef: z.string().nullable(),
  comment: z.string(),
  patchOps: z.array(jsonPatchOpSchema),
  diffSummary: z.record(z.unknown()),
  createdAt: z.string()
});

export const studioJobDetailSchema = z.object({
  jobId: z.string().uuid(),
  jobType: z.enum([
    "source_to_case",
    "package_import",
    "copilot_patch",
    "fairness_validate",
    "generate_cover_art",
    "package_export"
  ]),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  progressPct: z.number().int().min(0).max(100),
  currentStep: z.string(),
  draftId: z.string().uuid().nullable(),
  steps: z.array(studioJobStepSchema),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable()
});

export const patchStudioDraftRequestSchema = z.object({
  operations: z.array(jsonPatchOpSchema).min(1),
  comment: z.string().max(1000).default(""),
  targetNodeRef: z.string().max(200).optional(),
  source: z.enum(["manual_edit", "copilot_patch"]).default("manual_edit")
});

export const createCopilotProposalRequestSchema = z.object({
  targetNodePath: z.string().min(1),
  quote: z.string().max(2000).optional(),
  instruction: z.string().trim().min(1).max(2000)
});

export const copilotProposalDtoSchema = z.object({
  proposalId: z.string().uuid(),
  draftId: z.string().uuid(),
  baseRevisionNo: z.number().int().min(1),
  targetNodePath: z.string(),
  rationale: z.string(),
  operations: z.array(jsonPatchOpSchema),
  beforeSnippet: z.unknown(),
  afterSnippet: z.unknown(),
  predictedValidation: validationReportSchema,
  resolvedIssueCodes: z.array(z.string()),
  introducedIssueCodes: z.array(z.string()),
  createdAt: z.string()
});

export const publishStudioDraftRequestSchema = z.object({
  visibility: z.enum(["private", "unlisted", "public"]).default("private"),
  releaseNotes: z.string().max(1000).default(""),
  confirmRightsCleared: z.boolean()
});

export const blobMetaDtoSchema = z.object({
  blobId: z.string().uuid(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().min(0),
  sha256: z.string(),
  purpose: z.enum([
    "source_upload",
    "package_import",
    "case_cover",
    "scene_illustration",
    "case_export",
    "avatar",
    "attachment"
  ]),
  downloadPath: z.string(),
  createdAt: z.string()
});

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
export type ApiErrorEnvelope = z.infer<typeof apiErrorEnvelopeSchema>;
export type AuthMode = z.infer<typeof authModeSchema>;
export type SessionMe = z.infer<typeof sessionMeSchema>;
export type SaveSummary = z.infer<typeof saveSummarySchema>;
export type CaseShelfSummary = z.infer<typeof caseShelfSummarySchema>;
export type ImmutableChapterDto = z.infer<typeof immutableChapterDtoSchema>;
export type CaseVersionBundle = z.infer<typeof caseVersionBundleSchema>;
export type CreateSaveRequest = z.infer<typeof createSaveRequestSchema>;
export type GameSaveSnapshot = z.infer<typeof gameSaveSnapshotSchema>;
export type PatchSaveRequest = z.infer<typeof patchSaveRequestSchema>;
export type CreateTurnRequest = z.infer<typeof createTurnRequestSchema>;
export type InvestigationTurnDto = z.infer<typeof investigationTurnDtoSchema>;
export type InspectSceneRequest = z.infer<typeof inspectSceneRequestSchema>;
export type SaveHintsResponse = z.infer<typeof saveHintsResponseSchema>;
export type InspectSceneResponse = z.infer<typeof inspectSceneResponseSchema>;
export type PlayerNoteDto = z.infer<typeof playerNoteDtoSchema>;
export type TextHighlightDto = z.infer<typeof textHighlightDtoSchema>;
export type CreateHighlightRequest = z.infer<typeof createHighlightRequestSchema>;
export type CreateNoteRequest = z.infer<typeof createNoteRequestSchema>;
export type PatchNoteRequest = z.infer<typeof patchNoteRequestSchema>;
export type AccusationStateDto = z.infer<typeof accusationStateDtoSchema>;
export type SubmitAccusationRequest = z.infer<typeof submitAccusationRequestSchema>;
export type TruthRevealDto = z.infer<typeof truthRevealDtoSchema>;
export type SubmitAccusationResponse = z.infer<typeof submitAccusationResponseSchema>;
export type CaseRecapDto = z.infer<typeof caseRecapDtoSchema>;
export type StudioDraftSummary = z.infer<typeof studioDraftSummarySchema>;
export type StudioDraftDetail = z.infer<typeof studioDraftDetailSchema>;
export type StudioDraftRevisionDto = z.infer<typeof studioDraftRevisionDtoSchema>;
export type StudioJobDetail = z.infer<typeof studioJobDetailSchema>;
export type PatchStudioDraftRequest = z.infer<typeof patchStudioDraftRequestSchema>;
export type CreateCopilotProposalRequest = z.infer<typeof createCopilotProposalRequestSchema>;
export type CopilotProposalDto = z.infer<typeof copilotProposalDtoSchema>;
export type PublishStudioDraftRequest = z.infer<typeof publishStudioDraftRequestSchema>;
export type BlobMetaDto = z.infer<typeof blobMetaDtoSchema>;
