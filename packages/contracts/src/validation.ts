import { z } from "zod";

export const validationSeveritySchema = z.enum(["fatal", "warning", "info"]);

export const validationIssueSchema = z.object({
  code: z.string().min(1),
  severity: validationSeveritySchema,
  path: z.string().min(1),
  message: z.string().min(1),
  entityKey: z.string().optional(),
  suggestion: z.string().optional()
});

export const reachabilitySummarySchema = z.object({
  reachableActKeys: z.array(z.string()),
  unreachableActKeys: z.array(z.string()),
  reachableChapterKeys: z.array(z.string()),
  unreachableChapterKeys: z.array(z.string()),
  reachableClueKeys: z.array(z.string()),
  reachableFactKeys: z.array(z.string()),
  reachableContradictionKeys: z.array(z.string()),
  missingDecisiveEvidenceKeys: z.array(z.string()),
  deadlockCycles: z.array(z.array(z.string()))
});

export const validationReportSchema = z.object({
  ok: z.boolean(),
  fatalCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
  issues: z.array(validationIssueSchema),
  reachability: reachabilitySummarySchema.optional()
});

/**
 * Restricted RFC 6902 JSON Patch operation for Studio manual edits & Copilot proposals.
 */
export const jsonPatchOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    path: z.string().startsWith("/"),
    value: z.unknown()
  }),
  z.object({
    op: z.literal("replace"),
    path: z.string().startsWith("/"),
    value: z.unknown()
  }),
  z.object({
    op: z.literal("remove"),
    path: z.string().startsWith("/")
  })
]);

export type ValidationSeverity = z.infer<typeof validationSeveritySchema>;
export type ValidationIssue = z.infer<typeof validationIssueSchema>;
export type ReachabilitySummary = z.infer<typeof reachabilitySummarySchema>;
export type ValidationReport = z.infer<typeof validationReportSchema>;
export type JsonPatchOp = z.infer<typeof jsonPatchOpSchema>;
