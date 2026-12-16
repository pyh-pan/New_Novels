import crypto from "node:crypto";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Notification, PoolClient } from "pg";
import {
  casePackageV2Schema,
  createCopilotProposalRequestSchema,
  patchStudioDraftRequestSchema,
  publishStudioDraftRequestSchema,
  type CasePackageV2,
  type StudioJobDetail
} from "@new-novels/contracts";
import { applyJsonPatchWithReverse, lintCasePackageV2 } from "@new-novels/domain";
import { AppError } from "@new-novels/ports";
import { z } from "zod";
import {
  assertUuid,
  okJson,
  optionalIdempotencyKey,
  parseIfMatchVersion,
  requirePrincipal,
  type ApiContext,
  type ApiEnv
} from "../middleware/types";
import {
  generateCopilotProposal,
  syncChapterParagraphsAfterPatch
} from "../services/copilot-service";
import { MAX_ZIP_BYTES, parseAndValidateCaseZip } from "../services/package-zip";
import { SOURCE_TO_CASE_STEPS } from "../worker/studio-worker";
import { toBlobMetaDto } from "./blobs";

const MAX_SOURCE_UPLOAD_BYTES = 25 * 1024 * 1024;

const forkDraftRequestSchema = z.object({
  fromCaseVersionId: z.string().uuid()
});

const generateCoverRequestSchema = z.object({
  promptHint: z.string().max(1000).optional()
});

async function extractUploadedFile(
  c: ApiContext,
  maxBytes: number
): Promise<{ bytes: Buffer; filename: string; mimeType: string; formData: FormData }> {
  const formData = await c.req.formData().catch(() => null);
  if (!formData) {
    throw new AppError("INVALID_REQUEST", 400, "Expected multipart/form-data upload");
  }
  const fileEntry = formData.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    throw new AppError("INVALID_REQUEST", 400, "Missing file field in multipart upload");
  }
  if (fileEntry.size > maxBytes) {
    throw new AppError(
      "PAYLOAD_TOO_LARGE",
      413,
      `Uploaded file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))}MB)`
    );
  }
  const bytes = Buffer.from(await fileEntry.arrayBuffer());
  if (bytes.byteLength > maxBytes) {
    throw new AppError("PAYLOAD_TOO_LARGE", 413, "Uploaded file exceeds maximum allowed size");
  }
  return {
    bytes,
    filename: fileEntry.name || "upload",
    mimeType: fileEntry.type || "application/octet-stream",
    formData
  };
}

export function createStudioRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  /* ---------------- Packages Validate & Import ---------------- */

  routes.post("/packages/validate", async (c) => {
    requirePrincipal(c);
    const { bytes } = await extractUploadedFile(c, MAX_ZIP_BYTES);
    const parsed = await parseAndValidateCaseZip(bytes, MAX_ZIP_BYTES);
    return okJson(
      c,
      {
        valid: parsed.valid,
        publishable: parsed.publishable,
        format: parsed.format,
        report: parsed.report
      },
      200
    );
  });

  routes.post("/drafts/import", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const idempotencyKey = optionalIdempotencyKey(c);

    const { bytes } = await extractUploadedFile(c, MAX_ZIP_BYTES);
    const parsed = await parseAndValidateCaseZip(bytes, MAX_ZIP_BYTES);

    // Import succeeds even if fatal validation issues exist so the author can repair in Workbench
    const draft = await repos.studio.createDraft({
      ownerUserId: principal.userId,
      origin: "uploaded_package",
      casePackage: parsed.casePackage,
      validationReport: parsed.report,
      adaptationNotes:
        parsed.format === "v1_normalized"
          ? "从 v1 分目录压缩包自动规范化导入，请在工作台核对并修复任何校验问题。"
          : "",
      idempotencyKey,
      ensureUniqueSlug: true
    });

    c.header("ETag", `"rev-${draft.revisionNo}"`);
    return okJson(c, draft, 201);
  });

  /* ---------------- Async 5-Stage Source-to-Case Adaptations ---------------- */

  routes.post("/adaptations", async (c) => {
    const principal = requirePrincipal(c);
    const ports = c.get("ports");
    const idempotencyKey = optionalIdempotencyKey(c) ?? crypto.randomUUID();

    const { bytes, filename, mimeType, formData } = await extractUploadedFile(
      c,
      MAX_SOURCE_UPLOAD_BYTES
    );

    const lower = filename.toLowerCase();
    const validExt = lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".pdf");
    const validMime =
      mimeType === "application/pdf" ||
      mimeType.startsWith("text/plain") ||
      mimeType === "text/markdown";
    if (!validExt && !validMime) {
      throw new AppError(
        "UNSUPPORTED_MEDIA_TYPE",
        415,
        "Source adaptation supports .txt, .md, and .pdf files only"
      );
    }

    const titleRaw = formData.get("title");
    const title = typeof titleRaw === "string" && titleRaw.trim() ? titleRaw.trim() : undefined;

    const blob = await ports.blobs.save({
      purpose: "source_upload",
      filename,
      mimeType,
      bytes,
      ownerUserId: principal.userId
    });

    const { jobId } = await ports.jobs.enqueue({
      jobType: "source_to_case",
      ownerUserId: principal.userId,
      inputBlobId: blob.id,
      idempotencyKey,
      payload: {
        filename,
        mimeType,
        sizeBytes: bytes.byteLength,
        ...(title ? { title } : {})
      },
      steps: SOURCE_TO_CASE_STEPS.map((s) => ({
        stepKey: s.stepKey,
        stepOrder: s.stepOrder,
        label: s.label
      }))
    });

    return okJson(
      c,
      {
        jobId,
        status: "queued",
        eventsPath: `api/v1/studio/jobs/${jobId}/events`,
        pollPath: `api/v1/studio/jobs/${jobId}`
      },
      202
    );
  });

  routes.get("/jobs", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const jobs = await repos.studio.listJobs(principal.userId, 50);
    return okJson(c, jobs, 200);
  });

  routes.get("/jobs/:jobId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const jobId = assertUuid(c.req.param("jobId"), "jobId");

    const job = await repos.studio.getJob(jobId, principal.userId);
    if (!job) {
      throw new AppError("JOB_NOT_FOUND", 404, "Studio job not found");
    }
    return okJson(c, job, 200);
  });

  routes.get("/jobs/:jobId/events", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const pool = c.get("pool");
    const jobId = assertUuid(c.req.param("jobId"), "jobId");

    const initialJob = await repos.studio.getJob(jobId, principal.userId);
    if (!initialJob) {
      throw new AppError("JOB_NOT_FOUND", 404, "Studio job not found");
    }

    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");

    return streamSSE(c, async (stream) => {
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
      });

      const writeEvent = async (event: string, data: unknown) => {
        if (aborted) return;
        await stream.writeSSE({ event, data: JSON.stringify(data) });
      };

      const emitTerminal = async (job: StudioJobDetail) => {
        if (job.status === "succeeded") {
          const draft = job.draftId
            ? await repos.studio.getDraft(job.draftId, principal.userId).catch(() => null)
            : null;
          await writeEvent("job.completed", {
            jobId: job.jobId,
            draftId: job.draftId,
            caseId: draft?.caseId ?? null,
            isPublishable: draft?.isPublishable ?? false,
            fatalCount: draft?.fatalCount ?? 0,
            warningCount: draft?.warningCount ?? 0,
            completedAt: job.finishedAt ?? new Date().toISOString()
          });
        } else if (job.status === "failed") {
          const failedStep = job.steps.find((s) => s.status === "failed");
          await writeEvent("job.failed", {
            jobId: job.jobId,
            failedStepKey: failedStep?.stepKey ?? null,
            error: {
              code: job.errorCode ?? "AI_UPSTREAM_UNAVAILABLE",
              message: job.errorMessage ?? failedStep?.errorMessage ?? "Adaptation job failed",
              retryable: true
            },
            resumableFromStep: failedStep?.stepKey ?? null,
            failedAt: job.finishedAt ?? new Date().toISOString()
          });
        }
      };

      await writeEvent("job.snapshot", {
        jobId: initialJob.jobId,
        status: initialJob.status,
        progressPct: initialJob.progressPct,
        currentStep: initialJob.currentStep,
        steps: initialJob.steps,
        draftId: initialJob.draftId
      });

      if (
        initialJob.status === "succeeded" ||
        initialJob.status === "failed" ||
        initialJob.status === "cancelled"
      ) {
        await emitTerminal(initialJob);
        return;
      }

      const seenStepStatus = new Map<string, string>(
        initialJob.steps.map((s) => [s.stepKey, s.status])
      );

      let listenClient: PoolClient | null = null;
      let wakeResolve: (() => void) | null = null;
      const wake = () => {
        if (wakeResolve) {
          const r = wakeResolve;
          wakeResolve = null;
          r();
        }
      };

      const onNotify = (msg: Notification) => {
        if (msg.channel === "studio_job_events" && (!msg.payload || msg.payload === jobId)) {
          wake();
        }
      };

      try {
        listenClient = await pool.connect();
        listenClient.on("notification", onNotify);
        await listenClient.query("LISTEN studio_job_events");

        const fallbackInterval = setInterval(wake, 1000);
        try {
          while (!aborted) {
            await new Promise<void>((resolve) => {
              wakeResolve = resolve;
            });
            if (aborted) break;

            const latest = await repos.studio.getJob(jobId, principal.userId);
            if (!latest) break;

            for (const step of latest.steps) {
              const prev = seenStepStatus.get(step.stepKey);
              if (prev === step.status) continue;
              seenStepStatus.set(step.stepKey, step.status);

              if (step.status === "running") {
                await writeEvent("step.started", {
                  jobId: latest.jobId,
                  stepKey: step.stepKey,
                  label: step.label,
                  stepIndex: step.stepOrder,
                  totalSteps: Math.max(1, latest.steps.length),
                  progressPct: latest.progressPct,
                  startedAt: step.startedAt ?? new Date().toISOString()
                });
              } else if (step.status === "succeeded") {
                await writeEvent("step.completed", {
                  jobId: latest.jobId,
                  stepKey: step.stepKey,
                  progressPct: latest.progressPct,
                  durationMs: step.latencyMs ?? 0,
                  summary: `${step.label}已完成`,
                  completedAt: step.finishedAt ?? new Date().toISOString()
                });
              }
            }

            if (
              latest.status === "succeeded" ||
              latest.status === "failed" ||
              latest.status === "cancelled"
            ) {
              await emitTerminal(latest);
              break;
            }
          }
        } finally {
          clearInterval(fallbackInterval);
        }
      } finally {
        if (listenClient) {
          listenClient.removeListener("notification", onNotify);
          try {
            await listenClient.query("UNLISTEN studio_job_events");
          } catch {
            // Ignore cleanup failure.
          }
          listenClient.release();
        }
      }
    });
  });

  routes.post("/jobs/:jobId/retry", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const jobId = assertUuid(c.req.param("jobId"), "jobId");

    const result = await repos.studio.retryFromFailedStep(jobId, principal.userId);
    return okJson(c, result, 202);
  });

  routes.post("/jobs/:jobId/cancel", async (c) => {
    const principal = requirePrincipal(c);
    const pool = c.get("pool");
    const jobId = assertUuid(c.req.param("jobId"), "jobId");

    const checkRes = await pool.query<{ owner_user_id: string; status: string }>(
      `SELECT owner_user_id, status FROM studio_jobs WHERE id = $1::uuid`,
      [jobId]
    );
    const row = checkRes.rows[0];
    if (!row) {
      throw new AppError("JOB_NOT_FOUND", 404, "Studio job not found");
    }
    if (row.owner_user_id !== principal.userId) {
      throw new AppError("FORBIDDEN", 403, "You do not own this studio job");
    }

    if (row.status === "queued" || row.status === "running") {
      await pool.query(
        `
          UPDATE studio_jobs
          SET status = 'cancelled',
              locked_by = NULL,
              locked_until = NULL,
              finished_at = now(),
              updated_at = now()
          WHERE id = $1::uuid
        `,
        [jobId]
      );
      await pool.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
    }

    return okJson(c, { jobId, status: "cancelled" }, 200);
  });

  /* ---------------- Drafts CRUD, Patching, Revisions, Copilot, Cover & Publish ---------------- */

  routes.get("/drafts", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const drafts = await repos.studio.listDrafts(principal.userId);
    return okJson(c, drafts, 200);
  });

  routes.post("/drafts", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const idempotencyKey = optionalIdempotencyKey(c);

    const rawBody = await c.req.json().catch(() => null);
    const body = forkDraftRequestSchema.parse(rawBody);

    const meta = await repos.cases.getCaseVersionMeta(body.fromCaseVersionId);
    if (!meta) {
      throw new AppError("CASE_NOT_FOUND", 404, "Source case version not found");
    }
    if (meta.visibility === "private" && meta.ownerUserId !== principal.userId) {
      throw new AppError("FORBIDDEN", 403, "You do not have permission to fork this private case");
    }

    const sourcePkg = await repos.cases.getCaseVersionPackage(body.fromCaseVersionId);
    if (!sourcePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Source case version package not found");
    }

    const forkedPkg: CasePackageV2 = structuredClone(sourcePkg);
    forkedPkg.manifest.slug = `${sourcePkg.manifest.slug}-fork-${crypto.randomBytes(3).toString("hex")}`;
    forkedPkg.manifest.title = `${sourcePkg.manifest.title}（改编副本）`;

    const report = lintCasePackageV2(forkedPkg);
    const draft = await repos.studio.createDraft({
      ownerUserId: principal.userId,
      baseVersionId: body.fromCaseVersionId,
      origin: "forked_version",
      casePackage: forkedPkg,
      validationReport: report,
      coverBlobId: meta.coverBlobId,
      idempotencyKey,
      ensureUniqueSlug: true
    });

    c.header("ETag", `"rev-${draft.revisionNo}"`);
    return okJson(c, draft, 201);
  });

  routes.get("/drafts/:draftId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");

    const draft = await repos.studio.getDraft(draftId, principal.userId);
    if (!draft) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }
    c.header("ETag", `"rev-${draft.revisionNo}"`);
    return okJson(c, draft, 200);
  });

  routes.patch("/drafts/:draftId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");
    const expectedRevisionNo = parseIfMatchVersion(c, "rev-");

    const rawBody = await c.req.json().catch(() => null);
    const body = patchStudioDraftRequestSchema.parse(rawBody);

    const current = await repos.studio.getDraft(draftId, principal.userId);
    if (!current) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }

    const effectiveExpected = expectedRevisionNo ?? current.revisionNo;
    if (effectiveExpected !== current.revisionNo) {
      throw new AppError("VERSION_CONFLICT", 409, "Draft revision conflict", {
        details: { currentRevisionNo: current.revisionNo }
      });
    }

    let patchResult;
    try {
      patchResult = applyJsonPatchWithReverse(
        current.casePackage as unknown as Record<string, unknown>,
        body.operations
      );
    } catch (err) {
      throw new AppError(
        "INVALID_REQUEST",
        400,
        err instanceof Error ? err.message : "Invalid JSON Patch operation"
      );
    }

    const syncedPkg = syncChapterParagraphsAfterPatch(
      patchResult.nextDoc as unknown as CasePackageV2,
      body.operations
    );
    const schemaCheck = casePackageV2Schema.safeParse(syncedPkg);
    const validationReport = lintCasePackageV2(
      schemaCheck.success ? schemaCheck.data : syncedPkg
    );

    const updated = await repos.studio.patchDraftWithRevision({
      draftId,
      ownerUserId: principal.userId,
      expectedRevisionNo: effectiveExpected,
      nextPackage: schemaCheck.success ? schemaCheck.data : syncedPkg,
      validationReport,
      patchOps: body.operations,
      reversePatchOps: patchResult.reverseOps,
      diffSummary: patchResult.diffSummary,
      source: body.source,
      targetNodeRef: body.targetNodeRef ?? null,
      comment: body.comment
    });

    c.header("ETag", `"rev-${updated.revisionNo}"`);
    return okJson(c, updated, 200);
  });

  routes.get("/drafts/:draftId/revisions", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");

    const revisions = await repos.studio.listRevisions(draftId, principal.userId);
    return okJson(c, revisions, 200);
  });

  routes.post("/drafts/:draftId/revisions/:revId/restore", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");
    const revId = assertUuid(c.req.param("revId"), "revId");
    const expectedRevisionNo = parseIfMatchVersion(c, "rev-");

    const current = await repos.studio.getDraft(draftId, principal.userId);
    if (!current) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }

    const restored = await repos.studio.restoreRevision({
      draftId,
      ownerUserId: principal.userId,
      revisionId: revId,
      expectedRevisionNo: expectedRevisionNo ?? current.revisionNo,
      revalidate: (pkg) => lintCasePackageV2(pkg)
    });

    c.header("ETag", `"rev-${restored.revisionNo}"`);
    return okJson(c, restored, 200);
  });

  routes.post("/drafts/:draftId/copilot/proposals", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const ports = c.get("ports");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");
    const expectedRevisionNo = parseIfMatchVersion(c, "rev-");

    const rawBody = await c.req.json().catch(() => null);
    const body = createCopilotProposalRequestSchema.parse(rawBody);

    const draft = await repos.studio.getDraft(draftId, principal.userId);
    if (!draft) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }
    if (expectedRevisionNo !== undefined && expectedRevisionNo !== draft.revisionNo) {
      throw new AppError("VERSION_CONFLICT", 409, "Draft revision conflict", {
        details: { currentRevisionNo: draft.revisionNo }
      });
    }

    const proposal = await generateCopilotProposal({
      draft,
      request: body,
      ports,
      signal: c.req.raw.signal
    });

    await repos.studio.saveCopilotProposal(draftId, principal.userId, proposal);
    return okJson(c, proposal, 201);
  });

  routes.post("/drafts/:draftId/copilot/proposals/:proposalId/apply", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");
    const proposalId = assertUuid(c.req.param("proposalId"), "proposalId");
    const expectedRevisionNo = parseIfMatchVersion(c, "rev-");

    const draft = await repos.studio.getDraft(draftId, principal.userId);
    if (!draft) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }

    const proposal = await repos.studio.getCopilotProposal(draftId, principal.userId, proposalId);
    if (!proposal) {
      throw new AppError("PROPOSAL_NOT_FOUND", 404, "Copilot proposal not found");
    }

    const effectiveExpected = expectedRevisionNo ?? proposal.baseRevisionNo;
    if (effectiveExpected !== draft.revisionNo) {
      throw new AppError("VERSION_CONFLICT", 409, "Draft revision conflict", {
        details: { currentRevisionNo: draft.revisionNo }
      });
    }

    const patchResult = applyJsonPatchWithReverse(
      draft.casePackage as unknown as Record<string, unknown>,
      proposal.operations
    );
    const syncedPkg = syncChapterParagraphsAfterPatch(
      patchResult.nextDoc as unknown as CasePackageV2,
      proposal.operations
    );
    const schemaCheck = casePackageV2Schema.safeParse(syncedPkg);
    const validationReport = lintCasePackageV2(
      schemaCheck.success ? schemaCheck.data : syncedPkg
    );

    const updated = await repos.studio.patchDraftWithRevision({
      draftId,
      ownerUserId: principal.userId,
      expectedRevisionNo: effectiveExpected,
      nextPackage: schemaCheck.success ? schemaCheck.data : syncedPkg,
      validationReport,
      patchOps: proposal.operations,
      reversePatchOps: patchResult.reverseOps,
      diffSummary: patchResult.diffSummary,
      source: "copilot_patch",
      targetNodeRef: proposal.targetNodePath,
      comment: `Copilot: ${proposal.rationale.slice(0, 200)}`
    });

    await repos.studio.markCopilotProposalApplied(draftId, principal.userId, proposalId);
    c.header("ETag", `"rev-${updated.revisionNo}"`);
    return okJson(c, updated, 200);
  });

  routes.post("/drafts/:draftId/cover/generate", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const ports = c.get("ports");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");

    const draft = await repos.studio.getDraft(draftId, principal.userId);
    if (!draft) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }

    if (!ports.imageGen.isEnabled()) {
      throw new AppError(
        "IMAGE_AI_UNAVAILABLE",
        503,
        "Image AI service is not configured (independent image API key is required)"
      );
    }

    const rawBody = await c.req.json().catch(() => ({}));
    const body = generateCoverRequestSchema.parse(rawBody ?? {});

    const prompt = [
      `Editorial vintage mystery novel cover illustration, refined paper-and-ink aesthetic, no text overlay.`,
      `Case title theme: ${draft.casePackage.manifest.title}.`,
      `Setting: ${draft.casePackage.globalContext.setting}.`,
      body.promptHint ? `Creative direction: ${body.promptHint}` : ""
    ]
      .filter(Boolean)
      .join(" ");

    const generated = await ports.imageGen.generate({
      prompt,
      aspectRatio: "3:4",
      signal: c.req.raw.signal
    });

    const blob = await ports.blobs.save({
      purpose: "case_cover",
      filename: `${draft.slug}-cover.png`,
      mimeType: generated.mimeType,
      bytes: generated.bytes,
      ownerUserId: principal.userId
    });

    await repos.studio.setDraftCoverBlob({
      draftId,
      ownerUserId: principal.userId,
      blobId: blob.id
    });

    return okJson(
      c,
      {
        blob: toBlobMetaDto(blob),
        draftId
      },
      201
    );
  });

  routes.post("/drafts/:draftId/publish", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const requestId = c.get("requestId");
    const draftId = assertUuid(c.req.param("draftId"), "draftId");
    const expectedRevisionNo = parseIfMatchVersion(c, "rev-");

    const rawBody = await c.req.json().catch(() => null);
    const body = publishStudioDraftRequestSchema.parse(rawBody);

    if (!body.confirmRightsCleared) {
      throw new AppError(
        "PUBLISH_BLOCKED_BY_VALIDATION",
        422,
        "confirmRightsCleared must be true before publishing a case"
      );
    }

    const draft = await repos.studio.getDraft(draftId, principal.userId);
    if (!draft) {
      throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
    }

    const freshReport = lintCasePackageV2(draft.casePackage);
    if (!freshReport.ok || freshReport.fatalCount > 0) {
      throw new AppError(
        "PUBLISH_BLOCKED_BY_VALIDATION",
        422,
        `Cannot publish draft with ${freshReport.fatalCount} fatal validation issue(s)`,
        {
          details: {
            fatalCount: freshReport.fatalCount,
            warningCount: freshReport.warningCount,
            issues: freshReport.issues.filter((i) => i.severity === "fatal")
          }
        }
      );
    }

    const published = await repos.cases.publishDraftToVersion({
      draftId,
      ownerUserId: principal.userId,
      visibility: body.visibility,
      expectedRevisionNo,
      releaseNotes: body.releaseNotes,
      requestId
    });

    return okJson(c, published, 201);
  });

  return routes;
}
