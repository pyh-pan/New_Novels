import fs from "node:fs";
import path from "node:path";
import { createRoute, extendZodWithOpenApi, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  accusationStateDtoSchema,
  apiErrorEnvelopeSchema,
  blobMetaDtoSchema,
  caseRecapDtoSchema,
  caseShelfSummarySchema,
  caseVersionBundleSchema,
  copilotProposalDtoSchema,
  createCopilotProposalRequestSchema,
  createHighlightRequestSchema,
  createNoteRequestSchema,
  createSaveRequestSchema,
  createTurnRequestSchema,
  gameSaveSnapshotSchema,
  immutableChapterDtoSchema,
  inspectSceneRequestSchema,
  inspectSceneResponseSchema,
  investigationTurnDtoSchema,
  patchNoteRequestSchema,
  patchSaveRequestSchema,
  patchStudioDraftRequestSchema,
  playerNoteDtoSchema,
  publishStudioDraftRequestSchema,
  responseMetaSchema,
  saveHintsResponseSchema,
  saveSummarySchema,
  sessionMeSchema,
  studioDraftDetailSchema,
  studioDraftRevisionDtoSchema,
  studioDraftSummarySchema,
  studioJobDetailSchema,
  submitAccusationRequestSchema,
  submitAccusationResponseSchema,
  textHighlightDtoSchema,
  validationReportSchema
} from "@new-novels/contracts";

extendZodWithOpenApi(z);

function envelope<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    data: dataSchema,
    meta: responseMetaSchema
  });
}

const errorResponse = {
  description: "Standard API error envelope",
  content: {
    "application/json": {
      schema: apiErrorEnvelopeSchema
    }
  }
};

function buildOpenApiDocument() {
  const docApp = new OpenAPIHono();

  const register = (route: ReturnType<typeof createRoute>) => {
    docApp.openapi(route, () => {
      throw new Error("Spec generator only");
    });
  };

  /* ---------------- Health & Session ---------------- */

  register(
    createRoute({
      method: "get",
      path: "/health",
      tags: ["Health"],
      summary: "Liveness probe (unauthenticated, CoWork Guard contract)",
      responses: {
        200: {
          description: "Service alive",
          content: {
            "application/json": {
              schema: z.object({ ok: z.boolean(), status: z.string() })
            }
          }
        }
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/healthz",
      tags: ["Health"],
      summary: "Readiness probe checking PostgreSQL and AI capability availability",
      responses: {
        200: {
          description: "Readiness report",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  status: z.string(),
                  service: z.string(),
                  apiVersion: z.string(),
                  deployTarget: z.enum(["cowork", "cloud"]),
                  buildSha: z.string(),
                  checks: z.record(z.string())
                })
              )
            }
          }
        }
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/session/me",
      tags: ["Session"],
      summary: "Get authenticated principal and runtime capability flags",
      responses: {
        200: {
          description: "Current session and capabilities",
          content: { "application/json": { schema: envelope(sessionMeSchema) } }
        },
        401: errorResponse
      }
    })
  );

  /* ---------------- Cases & Immutable Content ---------------- */

  register(
    createRoute({
      method: "get",
      path: "/api/v1/cases",
      tags: ["Cases"],
      summary: "List playable published cases visible to the current user",
      request: {
        query: z.object({
          visibility: z.enum(["bundled", "private", "unlisted", "public"]).optional(),
          q: z.string().optional()
        })
      },
      responses: {
        200: {
          description: "Shelf listing",
          content: { "application/json": { schema: envelope(z.array(caseShelfSummarySchema)) } }
        },
        401: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/cases/{caseId}",
      tags: ["Cases"],
      summary: "Get single published case summary by UUID or slug",
      request: {
        params: z.object({ caseId: z.string() })
      },
      responses: {
        200: {
          description: "Case summary",
          content: { "application/json": { schema: envelope(caseShelfSummarySchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/case-versions/{versionId}/bundle",
      tags: ["Cases"],
      summary: "Get immutable spoiler-free CaseVersionBundle (strong ETag + 304)",
      request: {
        params: z.object({ versionId: z.string().uuid() })
      },
      responses: {
        200: {
          description: "Immutable public case version bundle",
          content: { "application/json": { schema: envelope(caseVersionBundleSchema) } }
        },
        304: { description: "Not Modified" },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/case-versions/{versionId}/chapters/{chapterKey}",
      tags: ["Cases"],
      summary: "Get chapter paragraphs (enforces 403 CHAPTER_LOCKED for locked chapters)",
      request: {
        params: z.object({ versionId: z.string().uuid(), chapterKey: z.string() }),
        query: z.object({ saveId: z.string().uuid().optional() })
      },
      responses: {
        200: {
          description: "Immutable NFC-normalized chapter DTO",
          content: { "application/json": { schema: envelope(immutableChapterDtoSchema) } }
        },
        304: { description: "Not Modified" },
        403: errorResponse,
        404: errorResponse
      }
    })
  );

  /* ---------------- Saves & Scene Inspection ---------------- */

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves",
      tags: ["Saves"],
      summary: "List user saves optionally filtered by caseId",
      request: {
        query: z.object({ caseId: z.string().optional() })
      },
      responses: {
        200: {
          description: "Save list",
          content: { "application/json": { schema: envelope(z.array(saveSummarySchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/saves",
      tags: ["Saves"],
      summary: "Resume active save or create a new save slot",
      request: {
        body: {
          content: { "application/json": { schema: createSaveRequestSchema } }
        }
      },
      responses: {
        200: {
          description: "Resumed save snapshot",
          content: { "application/json": { schema: envelope(gameSaveSnapshotSchema) } }
        },
        201: {
          description: "Created save snapshot",
          content: { "application/json": { schema: envelope(gameSaveSnapshotSchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}",
      tags: ["Saves"],
      summary: "Get authoritative game save snapshot with ETag",
      request: { params: z.object({ saveId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Save snapshot",
          content: { "application/json": { schema: envelope(gameSaveSnapshotSchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "patch",
      path: "/api/v1/saves/{saveId}",
      tags: ["Saves"],
      summary: "Patch save reading position or status with If-Match optimistic lock",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        body: { content: { "application/json": { schema: patchSaveRequestSchema } } }
      },
      responses: {
        200: {
          description: "Updated save snapshot",
          content: { "application/json": { schema: envelope(gameSaveSnapshotSchema) } }
        },
        403: errorResponse,
        412: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "delete",
      path: "/api/v1/saves/{saveId}",
      tags: ["Saves"],
      summary: "Delete a save owned by the current user",
      request: { params: z.object({ saveId: z.string().uuid() }) },
      responses: {
        204: { description: "Save deleted" },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}/hints",
      tags: ["Gameplay"],
      summary: "Get deterministic, non-spoiler investigation hints and act readiness (zero LLM)",
      request: { params: z.object({ saveId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Non-spoiler investigation hints",
          content: { "application/json": { schema: envelope(saveHintsResponseSchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/saves/{saveId}/scenes/{sceneKey}/inspect",
      tags: ["Gameplay"],
      summary: "Deterministically inspect a scene object (zero LLM)",
      request: {
        params: z.object({ saveId: z.string().uuid(), sceneKey: z.string() }),
        body: { content: { "application/json": { schema: inspectSceneRequestSchema } } }
      },
      responses: {
        200: {
          description: "Scene inspection outcome",
          content: { "application/json": { schema: envelope(inspectSceneResponseSchema) } }
        },
        403: errorResponse,
        412: errorResponse
      }
    })
  );

  /* ---------------- Investigation Turns (SSE + JSON) ---------------- */

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}/turns",
      tags: ["Gameplay"],
      summary: "List completed investigation turns after seqNo",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        query: z.object({
          afterSeq: z.string().optional(),
          agentKey: z.string().optional()
        })
      },
      responses: {
        200: {
          description: "Turn log",
          content: { "application/json": { schema: envelope(z.array(investigationTurnDtoSchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/saves/{saveId}/turns",
      tags: ["Gameplay"],
      summary: "Submit an investigation turn (supports Accept: text/event-stream SSE and JSON)",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        headers: z.object({
          "Idempotency-Key": z.string().min(1)
        }),
        body: { content: { "application/json": { schema: createTurnRequestSchema } } }
      },
      responses: {
        200: {
          description: "Replayed turn or text/event-stream SSE event sequence",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  turn: investigationTurnDtoSchema,
                  stateVersion: z.number().int(),
                  actUnlocked: z.unknown().nullable()
                })
              )
            },
            "text/event-stream": {
              schema: z.string()
            }
          }
        },
        201: {
          description: "Committed turn (JSON mode)",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  turn: investigationTurnDtoSchema,
                  stateVersion: z.number().int(),
                  actUnlocked: z.unknown().nullable()
                })
              )
            }
          }
        },
        400: errorResponse,
        403: errorResponse,
        409: errorResponse,
        412: errorResponse,
        503: errorResponse
      }
    })
  );

  /* ---------------- Notes & Cross-Platform UTF-16 Highlights ---------------- */

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}/notes",
      tags: ["Notes"],
      summary: "List detective notes for a save",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        query: z.object({
          updatedAfter: z.string().optional(),
          includeDeleted: z.string().optional()
        })
      },
      responses: {
        200: {
          description: "Player notes",
          content: { "application/json": { schema: envelope(z.array(playerNoteDtoSchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/saves/{saveId}/notes",
      tags: ["Notes"],
      summary: "Create note with optional server-validated UTF-16 NFC text anchor",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        body: { content: { "application/json": { schema: createNoteRequestSchema } } }
      },
      responses: {
        201: {
          description: "Created note and optional highlight",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  note: playerNoteDtoSchema,
                  highlight: textHighlightDtoSchema.nullable()
                })
              )
            }
          }
        },
        422: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "patch",
      path: "/api/v1/saves/{saveId}/notes/{noteId}",
      tags: ["Notes"],
      summary: "Update a note with If-Match optimistic version locking",
      request: {
        params: z.object({ saveId: z.string().uuid(), noteId: z.string().uuid() }),
        body: { content: { "application/json": { schema: patchNoteRequestSchema } } }
      },
      responses: {
        200: {
          description: "Updated note",
          content: { "application/json": { schema: envelope(playerNoteDtoSchema) } }
        },
        404: errorResponse,
        412: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "delete",
      path: "/api/v1/saves/{saveId}/notes/{noteId}",
      tags: ["Notes"],
      summary: "Soft-delete a note and its attached highlight",
      request: { params: z.object({ saveId: z.string().uuid(), noteId: z.string().uuid() }) },
      responses: {
        204: { description: "Note deleted" },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}/highlights",
      tags: ["Notes"],
      summary: "List text highlights for a save",
      request: { params: z.object({ saveId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Highlights",
          content: { "application/json": { schema: envelope(z.array(textHighlightDtoSchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/saves/{saveId}/highlights",
      tags: ["Notes"],
      summary: "Create a standalone or note-linked server-validated UTF-16 NFC text highlight",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        body: { content: { "application/json": { schema: createHighlightRequestSchema } } }
      },
      responses: {
        201: {
          description: "Created highlight",
          content: { "application/json": { schema: envelope(textHighlightDtoSchema) } }
        },
        404: errorResponse,
        422: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "delete",
      path: "/api/v1/saves/{saveId}/highlights/{highlightId}",
      tags: ["Notes"],
      summary: "Soft-delete a single text highlight",
      request: {
        params: z.object({ saveId: z.string().uuid(), highlightId: z.string().uuid() })
      },
      responses: {
        204: { description: "Highlight deleted" },
        404: errorResponse
      }
    })
  );

  /* ---------------- Accusation & Post-Case Recap ---------------- */

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}/accusation",
      tags: ["Accusation"],
      summary: "Get current progressive accusation state",
      request: { params: z.object({ saveId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Accusation state",
          content: { "application/json": { schema: envelope(accusationStateDtoSchema) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/saves/{saveId}/accusations",
      tags: ["Accusation"],
      summary: "Submit an accusation answer (deterministic Tier-1 + fast LLM rubric Tier-2)",
      request: {
        params: z.object({ saveId: z.string().uuid() }),
        body: { content: { "application/json": { schema: submitAccusationRequestSchema } } }
      },
      responses: {
        200: {
          description: "Accusation verdict",
          content: { "application/json": { schema: envelope(submitAccusationResponseSchema) } }
        },
        409: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/saves/{saveId}/recap",
      tags: ["Accusation"],
      summary: "Get post-case deduction graph recap (403 CASE_NOT_SOLVED_YET before solved)",
      request: { params: z.object({ saveId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Case recap",
          content: { "application/json": { schema: envelope(caseRecapDtoSchema) } }
        },
        403: errorResponse
      }
    })
  );

  /* ---------------- Blobs ---------------- */

  register(
    createRoute({
      method: "post",
      path: "/api/v1/blobs",
      tags: ["Blobs"],
      summary: "Upload binary blob via multipart/form-data",
      request: {
        body: {
          content: {
            "multipart/form-data": {
              schema: z.object({
                file: z.any(),
                purpose: z.string().optional()
              })
            }
          }
        }
      },
      responses: {
        201: {
          description: "Stored blob metadata",
          content: { "application/json": { schema: envelope(blobMetaDtoSchema) } }
        },
        413: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/blobs/{blobId}",
      tags: ["Blobs"],
      summary: "Download immutable blob binary with ETag + 304 + nosniff",
      request: { params: z.object({ blobId: z.string().uuid() }) },
      responses: {
        200: { description: "Binary payload" },
        304: { description: "Not Modified" },
        404: errorResponse
      }
    })
  );

  /* ---------------- Studio v2 ---------------- */

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/packages/validate",
      tags: ["Studio"],
      summary: "Read-only validation of CaseV2 or v1 split ZIP archive",
      responses: {
        200: {
          description: "Validation report",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  valid: z.boolean(),
                  publishable: z.boolean(),
                  format: z.enum(["v2", "v1_normalized"]),
                  report: validationReportSchema
                })
              )
            }
          }
        },
        413: errorResponse,
        422: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts/import",
      tags: ["Studio"],
      summary: "Import ZIP package into a Studio draft (even with fatal issues for repair)",
      responses: {
        201: {
          description: "Created draft detail",
          content: { "application/json": { schema: envelope(studioDraftDetailSchema) } }
        },
        422: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/adaptations",
      tags: ["Studio"],
      summary: "Upload source .txt/.md/.pdf and enqueue 5-stage adaptation DAG job (202 Accepted)",
      responses: {
        202: {
          description: "Adaptation job queued",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  jobId: z.string().uuid(),
                  status: z.string(),
                  eventsPath: z.string(),
                  pollPath: z.string()
                })
              )
            }
          }
        },
        413: errorResponse,
        415: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/studio/jobs",
      tags: ["Studio"],
      summary: "List Studio async jobs for current user",
      responses: {
        200: {
          description: "Jobs list",
          content: { "application/json": { schema: envelope(z.array(studioJobDetailSchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/studio/jobs/{jobId}",
      tags: ["Studio"],
      summary: "Get Studio job status and step checkpoints (404 JOB_NOT_FOUND on miss)",
      request: { params: z.object({ jobId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Job detail",
          content: { "application/json": { schema: envelope(studioJobDetailSchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/studio/jobs/{jobId}/events",
      tags: ["Studio"],
      summary: "Subscribe to Studio job lifecycle SSE stream",
      request: { params: z.object({ jobId: z.string().uuid() }) },
      responses: {
        200: {
          description: "SSE stream",
          content: { "text/event-stream": { schema: z.string() } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/jobs/{jobId}/retry",
      tags: ["Studio"],
      summary: "Resume a failed Studio job from its failed stage (202 Accepted)",
      request: { params: z.object({ jobId: z.string().uuid() }) },
      responses: {
        202: {
          description: "Job re-queued",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  jobId: z.string().uuid(),
                  status: z.string(),
                  resumeFromStep: z.string().nullable()
                })
              )
            }
          }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/jobs/{jobId}/cancel",
      tags: ["Studio"],
      summary: "Cancel a queued or running Studio job",
      request: { params: z.object({ jobId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Job cancelled",
          content: {
            "application/json": {
              schema: envelope(z.object({ jobId: z.string().uuid(), status: z.string() }))
            }
          }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/studio/drafts",
      tags: ["Studio"],
      summary: "List Studio drafts owned by current user",
      responses: {
        200: {
          description: "Draft summaries",
          content: { "application/json": { schema: envelope(z.array(studioDraftSummarySchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts",
      tags: ["Studio"],
      summary: "Fork a published case version into a new editable Studio draft",
      request: {
        body: {
          content: {
            "application/json": {
              schema: z.object({ fromCaseVersionId: z.string().uuid() })
            }
          }
        }
      },
      responses: {
        201: {
          description: "Forked draft",
          content: { "application/json": { schema: envelope(studioDraftDetailSchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/studio/drafts/{draftId}",
      tags: ["Studio"],
      summary: "Get full Studio draft detail with ETag rev-<N>",
      request: { params: z.object({ draftId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Draft detail",
          content: { "application/json": { schema: envelope(studioDraftDetailSchema) } }
        },
        404: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "patch",
      path: "/api/v1/studio/drafts/{draftId}",
      tags: ["Studio"],
      summary: "Apply restricted RFC 6902 JSON Patch ops with If-Match rev-<N> lock",
      request: {
        params: z.object({ draftId: z.string().uuid() }),
        body: { content: { "application/json": { schema: patchStudioDraftRequestSchema } } }
      },
      responses: {
        200: {
          description: "Updated draft",
          content: { "application/json": { schema: envelope(studioDraftDetailSchema) } }
        },
        412: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "get",
      path: "/api/v1/studio/drafts/{draftId}/revisions",
      tags: ["Studio"],
      summary: "List revision history for a draft",
      request: { params: z.object({ draftId: z.string().uuid() }) },
      responses: {
        200: {
          description: "Draft revisions",
          content: { "application/json": { schema: envelope(z.array(studioDraftRevisionDtoSchema)) } }
        }
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts/{draftId}/revisions/{revId}/restore",
      tags: ["Studio"],
      summary: "Restore a historical revision snapshot as a new revision",
      request: {
        params: z.object({ draftId: z.string().uuid(), revId: z.string().uuid() })
      },
      responses: {
        200: {
          description: "Restored draft",
          content: { "application/json": { schema: envelope(studioDraftDetailSchema) } }
        },
        412: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts/{draftId}/copilot/proposals",
      tags: ["Studio"],
      summary: "Generate a dry-run validated Studio Copilot JSON Patch proposal",
      request: {
        params: z.object({ draftId: z.string().uuid() }),
        body: { content: { "application/json": { schema: createCopilotProposalRequestSchema } } }
      },
      responses: {
        201: {
          description: "Copilot proposal with before/after diff and fairness delta",
          content: { "application/json": { schema: envelope(copilotProposalDtoSchema) } }
        },
        503: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts/{draftId}/copilot/proposals/{proposalId}/apply",
      tags: ["Studio"],
      summary: "Apply a saved Copilot proposal to the draft",
      request: {
        params: z.object({ draftId: z.string().uuid(), proposalId: z.string().uuid() })
      },
      responses: {
        200: {
          description: "Updated draft",
          content: { "application/json": { schema: envelope(studioDraftDetailSchema) } }
        },
        404: errorResponse,
        412: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts/{draftId}/cover/generate",
      tags: ["Studio"],
      summary: "Generate cover illustration using independent Image AI key",
      request: {
        params: z.object({ draftId: z.string().uuid() }),
        body: {
          content: {
            "application/json": {
              schema: z.object({ promptHint: z.string().optional() })
            }
          }
        }
      },
      responses: {
        201: {
          description: "Generated cover blob",
          content: {
            "application/json": {
              schema: envelope(z.object({ blob: blobMetaDtoSchema, draftId: z.string().uuid() }))
            }
          }
        },
        503: errorResponse
      }
    })
  );

  register(
    createRoute({
      method: "post",
      path: "/api/v1/studio/drafts/{draftId}/publish",
      tags: ["Studio"],
      summary: "Publish validated Studio draft to an immutable case_version",
      request: {
        params: z.object({ draftId: z.string().uuid() }),
        body: { content: { "application/json": { schema: publishStudioDraftRequestSchema } } }
      },
      responses: {
        201: {
          description: "Published case version",
          content: {
            "application/json": {
              schema: envelope(
                z.object({
                  caseId: z.string().uuid(),
                  slug: z.string(),
                  versionId: z.string().uuid(),
                  versionNo: z.number().int(),
                  publishedAt: z.string(),
                  visibility: z.string()
                })
              )
            }
          }
        },
        412: errorResponse,
        422: errorResponse
      }
    })
  );

  return docApp.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "New Novels Mystery Investigation & Studio API",
      version: "1.0.0",
      description:
        "Headless contract-first REST + SSE API for interactive mystery investigation and Studio v2 case authoring."
    },
    servers: [{ url: "/" }]
  });
}

function main() {
  const checkMode = process.argv.includes("--check");
  const repoRoot = path.resolve(import.meta.dirname, "../../../..");
  const outPath = path.join(repoRoot, "packages/contracts/openapi/v1.json");

  const doc = buildOpenApiDocument();
  const formatted = JSON.stringify(doc, null, 2) + "\n";

  if (checkMode) {
    if (!fs.existsSync(outPath)) {
      console.error(`[openapi] FAIL: ${outPath} does not exist. Run pnpm contracts:generate.`);
      process.exit(1);
    }
    const existing = fs.readFileSync(outPath, "utf8");
    if (existing !== formatted) {
      console.error(
        `[openapi] FAIL: ${outPath} is out of date. Run pnpm contracts:generate to update.`
      );
      process.exit(1);
    }
    console.log(
      `[openapi] OK: ${outPath} is up to date (${Object.keys(doc.paths ?? {}).length} paths).`
    );
    return;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, formatted, "utf8");
  console.log(
    `[openapi] Generated ${outPath} (${Object.keys(doc.paths ?? {}).length} paths).`
  );
}

main();
