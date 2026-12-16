import { z } from "zod";
import { moodSchema } from "./case-v2";

export const discoveredClueSummarySchema = z.object({
  key: z.string(),
  title: z.string(),
  text: z.string(),
  tag: z.string(),
  sourceLabel: z.string()
});

export const discoveredFactSummarySchema = z.object({
  key: z.string(),
  text: z.string()
});

export const discoveredContradictionSummarySchema = z.object({
  key: z.string(),
  title: z.string(),
  description: z.string(),
  factKeys: z.array(z.string())
});

export const publicAgentCardSchema = z.object({
  key: z.string(),
  type: z.enum(["general", "npc"]),
  name: z.string(),
  publicRole: z.string(),
  aliases: z.array(z.string()),
  mood: moodSchema.default("calm"),
  avatarBlobId: z.string().uuid().nullable().optional()
});

export const publicSceneCardSchema = z.object({
  key: z.string(),
  actKey: z.string(),
  title: z.string(),
  location: z.string(),
  ambientText: z.string(),
  illustrationBlobId: z.string().uuid().nullable().optional(),
  objects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      inspected: z.boolean(),
      inspectResult: z.string().optional()
    })
  )
});

export const turnSseEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("turn.started"),
    data: z.object({
      turnId: z.string().uuid(),
      agentKey: z.string(),
      requestId: z.string(),
      createdAt: z.string()
    })
  }),
  z.object({
    event: z.literal("message.delta"),
    data: z.object({
      turnId: z.string().uuid(),
      chunkIndex: z.number().int().min(0),
      text: z.string()
    })
  }),
  z.object({
    event: z.literal("guard.repaired"),
    data: z.object({
      turnId: z.string().uuid(),
      reasonCode: z.enum(["SPOILER_REDACTED", "PERSONA_REPAIRED", "SAFE_FALLBACK"]),
      replacementText: z.string(),
      guardStatus: z.enum(["repaired", "fallback"])
    })
  }),
  z.object({
    event: z.literal("state.patched"),
    data: z.object({
      turnId: z.string().uuid(),
      seqNo: z.number().int().min(1),
      stateVersion: z.number().int().min(1),
      agentSession: z.object({
        agentKey: z.string(),
        mood: moodSchema
      }),
      addedClues: z.array(discoveredClueSummarySchema),
      addedFacts: z.array(discoveredFactSummarySchema),
      addedContradictions: z.array(discoveredContradictionSummarySchema),
      addedSceneInteractionKeys: z.array(z.string())
    })
  }),
  z.object({
    event: z.literal("act.unlocked"),
    data: z.object({
      turnId: z.string().uuid(),
      seqNo: z.number().int().min(1),
      gateKey: z.string(),
      fromActKey: z.string(),
      toActKey: z.string(),
      unlockNarrative: z.string(),
      unlockedChapterKeys: z.array(z.string()),
      newlyAvailableAgents: z.array(publicAgentCardSchema),
      newlyAvailableScenes: z.array(publicSceneCardSchema)
    })
  }),
  z.object({
    event: z.literal("turn.completed"),
    data: z.object({
      turnId: z.string().uuid(),
      seqNo: z.number().int().min(1),
      stateVersion: z.number().int().min(1),
      guardStatus: z.enum(["passed", "repaired", "fallback"]),
      finalText: z.string(),
      latencyMs: z.number().int().min(0)
    })
  }),
  z.object({
    event: z.literal("turn.error"),
    data: z.object({
      turnId: z.string().uuid().optional(),
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
      requestId: z.string()
    })
  })
]);

export const studioJobStepSchema = z.object({
  stepKey: z.string(),
  stepOrder: z.number().int().min(0),
  label: z.string(),
  status: z.enum(["pending", "running", "succeeded", "failed", "skipped"]),
  attempt: z.number().int().min(0),
  latencyMs: z.number().int().nullable(),
  errorMessage: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable()
});

export const studioJobSseEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("job.snapshot"),
    data: z.object({
      jobId: z.string().uuid(),
      status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
      progressPct: z.number().int().min(0).max(100),
      currentStep: z.string(),
      steps: z.array(studioJobStepSchema),
      draftId: z.string().uuid().nullable()
    })
  }),
  z.object({
    event: z.literal("step.started"),
    data: z.object({
      jobId: z.string().uuid(),
      stepKey: z.string(),
      label: z.string(),
      stepIndex: z.number().int().min(0),
      totalSteps: z.number().int().min(1),
      progressPct: z.number().int().min(0).max(100),
      startedAt: z.string()
    })
  }),
  z.object({
    event: z.literal("step.completed"),
    data: z.object({
      jobId: z.string().uuid(),
      stepKey: z.string(),
      progressPct: z.number().int().min(0).max(100),
      durationMs: z.number().int().min(0),
      summary: z.string(),
      completedAt: z.string()
    })
  }),
  z.object({
    event: z.literal("job.completed"),
    data: z.object({
      jobId: z.string().uuid(),
      draftId: z.string().uuid().nullable(),
      caseId: z.string().uuid().nullable(),
      isPublishable: z.boolean(),
      fatalCount: z.number().int().min(0),
      warningCount: z.number().int().min(0),
      completedAt: z.string()
    })
  }),
  z.object({
    event: z.literal("job.failed"),
    data: z.object({
      jobId: z.string().uuid(),
      failedStepKey: z.string().nullable(),
      error: z.object({
        code: z.string(),
        message: z.string(),
        retryable: z.boolean()
      }),
      resumableFromStep: z.string().nullable(),
      failedAt: z.string()
    })
  })
]);

export type DiscoveredClueSummary = z.infer<typeof discoveredClueSummarySchema>;
export type DiscoveredFactSummary = z.infer<typeof discoveredFactSummarySchema>;
export type DiscoveredContradictionSummary = z.infer<typeof discoveredContradictionSummarySchema>;
export type PublicAgentCard = z.infer<typeof publicAgentCardSchema>;
export type PublicSceneCard = z.infer<typeof publicSceneCardSchema>;
export type TurnSseEvent = z.infer<typeof turnSseEventSchema>;
export type StudioJobStepDto = z.infer<typeof studioJobStepSchema>;
export type StudioJobSseEvent = z.infer<typeof studioJobSseEventSchema>;
