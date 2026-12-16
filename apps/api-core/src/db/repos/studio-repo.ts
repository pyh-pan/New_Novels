import crypto from "node:crypto";
import type { Pool } from "pg";
import type {
  CasePackageV2,
  CopilotProposalDto,
  JsonPatchOp,
  StudioDraftDetail,
  StudioDraftRevisionDto,
  StudioDraftSummary,
  StudioJobDetail,
  StudioJobStepDto,
  ValidationReport
} from "@new-novels/contracts";
import { AppError, type StudioJobType } from "@new-novels/ports";
import { withTransaction } from "../pool";

export type DraftOrigin =
  | "generated_from_source"
  | "uploaded_package"
  | "forked_version"
  | "manual";
export type DraftStatus = "draft" | "validating" | "ready" | "published" | "archived";
export type RevisionSource =
  | "initial_import"
  | "ai_adaptation"
  | "manual_edit"
  | "copilot_patch"
  | "undo_restore";

interface StoredCopilotProposal extends CopilotProposalDto {
  appliedAt?: string | null;
}

interface AdaptationMetaShape {
  adaptationNotes?: string;
  copilotProposals?: Record<string, StoredCopilotProposal>;
  [key: string]: unknown;
}

interface RawDraftJoinDbRow {
  id: string;
  case_id: string;
  slug: string;
  case_title: string;
  cover_blob_id: string | null;
  owner_user_id: string;
  base_version_id: string | null;
  origin: DraftOrigin;
  status: DraftStatus;
  revision_no: number;
  package_jsonb: CasePackageV2;
  adaptation_meta_jsonb: AdaptationMetaShape;
  validation_report_jsonb: ValidationReport;
  fatal_issue_count: number;
  is_publishable: boolean;
  published_version_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface RawRevisionDbRow {
  id: string;
  draft_id: string;
  revision_no: number;
  parent_revision_no: number | null;
  source: RevisionSource;
  author_user_id: string | null;
  target_node_ref: string | null;
  comment: string;
  patch_ops_jsonb: JsonPatchOp[];
  reverse_patch_ops_jsonb: JsonPatchOp[];
  snapshot_jsonb: CasePackageV2 | null;
  diff_summary_jsonb: Record<string, unknown>;
  created_at: Date;
}

interface RawJobDbRow {
  id: string;
  job_type: StudioJobType;
  owner_user_id: string;
  draft_id: string | null;
  input_blob_id: string | null;
  output_blob_id: string | null;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress_pct: number;
  current_step: string;
  payload_jsonb: Record<string, unknown>;
  result_jsonb: Record<string, unknown> | null;
  error_code: string | null;
  error_detail_jsonb: Record<string, unknown> | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

interface RawJobStepDbRow {
  id: string;
  job_id: string;
  step_key: string;
  step_order: number;
  label: string;
  status: "pending" | "running" | "succeeded" | "failed" | "skipped";
  attempt: number;
  output_jsonb: Record<string, unknown> | null;
  token_usage_jsonb: Record<string, unknown>;
  latency_ms: number | null;
  error_message: string | null;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface JobStepCheckpoint extends StudioJobStepDto {
  output: Record<string, unknown> | null;
  tokenUsage: Record<string, unknown>;
}

function mapDraftSummary(row: RawDraftJoinDbRow): StudioDraftSummary {
  const pkgTitle = row.package_jsonb?.manifest?.title ?? row.case_title;
  return {
    draftId: row.id,
    caseId: row.case_id,
    slug: row.slug,
    title: pkgTitle,
    origin: row.origin,
    status: row.status,
    revisionNo: row.revision_no,
    isPublishable: row.is_publishable,
    fatalCount: Number(row.fatal_issue_count ?? row.validation_report_jsonb?.fatalCount ?? 0),
    warningCount: Number(row.validation_report_jsonb?.warningCount ?? 0),
    coverBlobId: row.cover_blob_id,
    publishedVersionId: row.published_version_id,
    updatedAt: row.updated_at.toISOString()
  };
}

function mapDraftDetail(row: RawDraftJoinDbRow): StudioDraftDetail {
  return {
    ...mapDraftSummary(row),
    casePackage: row.package_jsonb,
    validationReport: row.validation_report_jsonb,
    adaptationNotes: row.adaptation_meta_jsonb?.adaptationNotes ?? ""
  };
}

function mapRevisionRow(row: RawRevisionDbRow): StudioDraftRevisionDto {
  return {
    revisionId: row.id,
    draftId: row.draft_id,
    revisionNo: row.revision_no,
    source: row.source,
    targetNodeRef: row.target_node_ref,
    comment: row.comment,
    patchOps: Array.isArray(row.patch_ops_jsonb) ? row.patch_ops_jsonb : [],
    diffSummary: row.diff_summary_jsonb ?? {},
    createdAt: row.created_at.toISOString()
  };
}

function mapJobStepDto(row: RawJobStepDbRow): StudioJobStepDto {
  return {
    stepKey: row.step_key,
    stepOrder: row.step_order,
    label: row.label,
    status: row.status,
    attempt: row.attempt,
    latencyMs: row.latency_ms,
    errorMessage: row.error_message,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null
  };
}

function mapJobDetail(job: RawJobDbRow, steps: RawJobStepDbRow[]): StudioJobDetail {
  const errMsg =
    typeof job.error_detail_jsonb?.message === "string"
      ? job.error_detail_jsonb.message
      : null;
  return {
    jobId: job.id,
    jobType: job.job_type,
    status: job.status,
    progressPct: job.progress_pct,
    currentStep: job.current_step,
    draftId: job.draft_id,
    steps: steps.map(mapJobStepDto),
    errorCode: job.error_code,
    errorMessage: errMsg,
    createdAt: job.created_at.toISOString(),
    startedAt: job.started_at ? job.started_at.toISOString() : null,
    finishedAt: job.finished_at ? job.finished_at.toISOString() : null
  };
}

function computeDraftStatusFromReport(report: ValidationReport): DraftStatus {
  return report.ok && report.fatalCount === 0 ? "ready" : "draft";
}

function sanitizeSlugCandidate(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned.length >= 2 ? cleaned : `case-${crypto.randomBytes(4).toString("hex")}`;
}

export function createStudioRepo(pool: Pool) {
  return {
    async listDrafts(ownerUserId: string): Promise<StudioDraftSummary[]> {
      const res = await pool.query<RawDraftJoinDbRow>(
        `
          SELECT
            d.*,
            c.slug,
            c.title AS case_title,
            c.cover_blob_id
          FROM studio_drafts d
          JOIN cases c ON c.id = d.case_id
          WHERE d.owner_user_id = $1::uuid AND d.status <> 'archived'
          ORDER BY d.updated_at DESC
        `,
        [ownerUserId]
      );
      return res.rows.map(mapDraftSummary);
    },

    async getDraft(draftId: string, ownerUserId: string): Promise<StudioDraftDetail | null> {
      const res = await pool.query<RawDraftJoinDbRow>(
        `
          SELECT
            d.*,
            c.slug,
            c.title AS case_title,
            c.cover_blob_id
          FROM studio_drafts d
          JOIN cases c ON c.id = d.case_id
          WHERE d.id = $1::uuid
        `,
        [draftId]
      );
      const row = res.rows[0];
      if (!row) return null;
      if (row.owner_user_id !== ownerUserId) {
        throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
      }
      return mapDraftDetail(row);
    },

    async createDraft(params: {
      ownerUserId: string;
      caseId?: string;
      baseVersionId?: string | null;
      origin: DraftOrigin;
      casePackage: CasePackageV2;
      validationReport: ValidationReport;
      adaptationNotes?: string;
      coverBlobId?: string | null;
      idempotencyKey?: string;
      ensureUniqueSlug?: boolean;
    }): Promise<StudioDraftDetail> {
      return withTransaction(pool, async (client) => {
        if (params.idempotencyKey) {
          const existing = await client.query<RawDraftJoinDbRow>(
            `
              SELECT d.*, c.slug, c.title AS case_title, c.cover_blob_id
              FROM studio_drafts d
              JOIN cases c ON c.id = d.case_id
              WHERE d.owner_user_id = $1::uuid AND d.idempotency_key = $2
            `,
            [params.ownerUserId, params.idempotencyKey]
          );
          if (existing.rows[0]) {
            return mapDraftDetail(existing.rows[0]);
          }
        }

        const pkg: CasePackageV2 = structuredClone(params.casePackage);
        let caseId = params.caseId ?? null;

        if (!caseId) {
          let slug = sanitizeSlugCandidate(pkg.manifest.slug);
          const slugCheck = await client.query<{ id: string }>(
            `SELECT id FROM cases WHERE slug = $1`,
            [slug]
          );
          if (slugCheck.rows.length > 0) {
            if (params.ensureUniqueSlug === false) {
              throw new AppError("SLUG_CONFLICT", 409, `Case slug "${slug}" already exists`);
            }
            slug = `${slug.slice(0, 60)}-${crypto.randomBytes(3).toString("hex")}`;
            pkg.manifest.slug = slug;
          }

          const caseRes = await client.query<{ id: string }>(
            `
              INSERT INTO cases (
                slug,
                title,
                subtitle,
                synopsis,
                language,
                visibility,
                owner_user_id,
                cover_blob_id,
                source_title,
                source_author,
                rights_status,
                rights_note,
                tags
              )
              VALUES ($1, $2, $3, $4, $5, 'private', $6::uuid, $7::uuid, $8, $9, $10, $11, $12)
              RETURNING id
            `,
            [
              slug,
              pkg.manifest.title,
              pkg.manifest.subtitle,
              pkg.manifest.synopsis,
              pkg.manifest.language,
              params.ownerUserId,
              params.coverBlobId ?? null,
              pkg.manifest.source.title,
              pkg.manifest.source.author,
              pkg.manifest.source.rightsStatus,
              pkg.manifest.source.rightsNote,
              pkg.manifest.tags
            ]
          );
          caseId = caseRes.rows[0]?.id ?? null;
          if (!caseId) {
            throw new Error("Failed to create parent case for draft");
          }
        }

        const status = computeDraftStatusFromReport(params.validationReport);
        const meta: AdaptationMetaShape = {
          adaptationNotes: params.adaptationNotes ?? "",
          copilotProposals: {}
        };

        const draftRes = await client.query<{ id: string }>(
          `
            INSERT INTO studio_drafts (
              case_id,
              owner_user_id,
              base_version_id,
              origin,
              status,
              revision_no,
              idempotency_key,
              package_jsonb,
              adaptation_meta_jsonb,
              validation_report_jsonb
            )
            VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 1, $6, $7::jsonb, $8::jsonb, $9::jsonb)
            RETURNING id
          `,
          [
            caseId,
            params.ownerUserId,
            params.baseVersionId ?? null,
            params.origin,
            status,
            params.idempotencyKey ?? null,
            JSON.stringify(pkg),
            JSON.stringify(meta),
            JSON.stringify(params.validationReport)
          ]
        );
        const draftId = draftRes.rows[0]?.id;
        if (!draftId) {
          throw new Error("Failed to create studio_drafts row");
        }

        const initialSource: RevisionSource =
          params.origin === "generated_from_source" ? "ai_adaptation" : "initial_import";

        await client.query(
          `
            INSERT INTO studio_draft_revisions (
              draft_id,
              revision_no,
              parent_revision_no,
              source,
              author_user_id,
              comment,
              patch_ops_jsonb,
              reverse_patch_ops_jsonb,
              snapshot_jsonb,
              diff_summary_jsonb
            )
            VALUES ($1::uuid, 1, NULL, $2, $3::uuid, $4, '[]'::jsonb, '[]'::jsonb, $5::jsonb, '{}'::jsonb)
          `,
          [
            draftId,
            initialSource,
            params.ownerUserId,
            `Initial draft (${params.origin})`,
            JSON.stringify(pkg)
          ]
        );

        const joined = await client.query<RawDraftJoinDbRow>(
          `
            SELECT d.*, c.slug, c.title AS case_title, c.cover_blob_id
            FROM studio_drafts d
            JOIN cases c ON c.id = d.case_id
            WHERE d.id = $1::uuid
          `,
          [draftId]
        );
        return mapDraftDetail(joined.rows[0]!);
      });
    },

    async patchDraftWithRevision(params: {
      draftId: string;
      ownerUserId: string;
      expectedRevisionNo: number;
      nextPackage: CasePackageV2;
      validationReport: ValidationReport;
      patchOps: JsonPatchOp[];
      reversePatchOps: JsonPatchOp[];
      diffSummary: Record<string, unknown>;
      source: "manual_edit" | "copilot_patch";
      targetNodeRef?: string | null;
      comment?: string;
    }): Promise<StudioDraftDetail> {
      return withTransaction(pool, async (client) => {
        const lockRes = await client.query<{
          id: string;
          owner_user_id: string;
          revision_no: number;
        }>(
          `SELECT id, owner_user_id, revision_no FROM studio_drafts WHERE id = $1::uuid FOR UPDATE`,
          [params.draftId]
        );
        const locked = lockRes.rows[0];
        if (!locked) throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
        if (locked.owner_user_id !== params.ownerUserId) {
          throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
        }
        if (locked.revision_no !== params.expectedRevisionNo) {
          throw new AppError("VERSION_CONFLICT", 409, "Draft revision conflict", {
            details: { currentRevisionNo: locked.revision_no }
          });
        }

        const nextRevisionNo = locked.revision_no + 1;
        const nextStatus = computeDraftStatusFromReport(params.validationReport);

        await client.query(
          `
            UPDATE studio_drafts
            SET revision_no = $2,
                status = $3,
                package_jsonb = $4::jsonb,
                validation_report_jsonb = $5::jsonb,
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [
            params.draftId,
            nextRevisionNo,
            nextStatus,
            JSON.stringify(params.nextPackage),
            JSON.stringify(params.validationReport)
          ]
        );

        await client.query(
          `
            INSERT INTO studio_draft_revisions (
              draft_id,
              revision_no,
              parent_revision_no,
              source,
              author_user_id,
              target_node_ref,
              comment,
              patch_ops_jsonb,
              reverse_patch_ops_jsonb,
              snapshot_jsonb,
              diff_summary_jsonb
            )
            VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb)
          `,
          [
            params.draftId,
            nextRevisionNo,
            locked.revision_no,
            params.source,
            params.ownerUserId,
            params.targetNodeRef ?? null,
            params.comment ?? "",
            JSON.stringify(params.patchOps),
            JSON.stringify(params.reversePatchOps),
            JSON.stringify(params.nextPackage),
            JSON.stringify(params.diffSummary)
          ]
        );

        const joined = await client.query<RawDraftJoinDbRow>(
          `
            SELECT d.*, c.slug, c.title AS case_title, c.cover_blob_id
            FROM studio_drafts d
            JOIN cases c ON c.id = d.case_id
            WHERE d.id = $1::uuid
          `,
          [params.draftId]
        );
        return mapDraftDetail(joined.rows[0]!);
      });
    },

    async listRevisions(draftId: string, ownerUserId: string): Promise<StudioDraftRevisionDto[]> {
      const ownerRes = await pool.query<{ owner_user_id: string }>(
        `SELECT owner_user_id FROM studio_drafts WHERE id = $1::uuid`,
        [draftId]
      );
      const owner = ownerRes.rows[0];
      if (!owner) throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
      if (owner.owner_user_id !== ownerUserId) {
        throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
      }

      const res = await pool.query<RawRevisionDbRow>(
        `SELECT * FROM studio_draft_revisions WHERE draft_id = $1::uuid ORDER BY revision_no DESC LIMIT 100`,
        [draftId]
      );
      return res.rows.map(mapRevisionRow);
    },

    async restoreRevision(params: {
      draftId: string;
      ownerUserId: string;
      revisionId: string;
      expectedRevisionNo: number;
      revalidate: (pkg: CasePackageV2) => ValidationReport;
    }): Promise<StudioDraftDetail> {
      return withTransaction(pool, async (client) => {
        const lockRes = await client.query<{
          id: string;
          owner_user_id: string;
          revision_no: number;
        }>(
          `SELECT id, owner_user_id, revision_no FROM studio_drafts WHERE id = $1::uuid FOR UPDATE`,
          [params.draftId]
        );
        const locked = lockRes.rows[0];
        if (!locked) throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
        if (locked.owner_user_id !== params.ownerUserId) {
          throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
        }
        if (locked.revision_no !== params.expectedRevisionNo) {
          throw new AppError("VERSION_CONFLICT", 409, "Draft revision conflict", {
            details: { currentRevisionNo: locked.revision_no }
          });
        }

        const revRes = await client.query<RawRevisionDbRow>(
          `SELECT * FROM studio_draft_revisions WHERE id = $1::uuid AND draft_id = $2::uuid`,
          [params.revisionId, params.draftId]
        );
        const targetRev = revRes.rows[0];
        if (!targetRev || !targetRev.snapshot_jsonb) {
          throw new AppError("DRAFT_NOT_FOUND", 404, "Target revision snapshot not found");
        }

        const restoredPkg = targetRev.snapshot_jsonb;
        const validationReport = params.revalidate(restoredPkg);
        const nextRevisionNo = locked.revision_no + 1;
        const nextStatus = computeDraftStatusFromReport(validationReport);

        await client.query(
          `
            UPDATE studio_drafts
            SET revision_no = $2,
                status = $3,
                package_jsonb = $4::jsonb,
                validation_report_jsonb = $5::jsonb,
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [
            params.draftId,
            nextRevisionNo,
            nextStatus,
            JSON.stringify(restoredPkg),
            JSON.stringify(validationReport)
          ]
        );

        await client.query(
          `
            INSERT INTO studio_draft_revisions (
              draft_id,
              revision_no,
              parent_revision_no,
              source,
              author_user_id,
              comment,
              patch_ops_jsonb,
              reverse_patch_ops_jsonb,
              snapshot_jsonb,
              diff_summary_jsonb
            )
            VALUES ($1::uuid, $2, $3, 'undo_restore', $4::uuid, $5, '[]'::jsonb, '[]'::jsonb, $6::jsonb, $7::jsonb)
          `,
          [
            params.draftId,
            nextRevisionNo,
            locked.revision_no,
            params.ownerUserId,
            `Restored from revision #${targetRev.revision_no}`,
            JSON.stringify(restoredPkg),
            JSON.stringify({ restoredFromRevisionNo: targetRev.revision_no })
          ]
        );

        const joined = await client.query<RawDraftJoinDbRow>(
          `
            SELECT d.*, c.slug, c.title AS case_title, c.cover_blob_id
            FROM studio_drafts d
            JOIN cases c ON c.id = d.case_id
            WHERE d.id = $1::uuid
          `,
          [params.draftId]
        );
        return mapDraftDetail(joined.rows[0]!);
      });
    },

    async setDraftCoverBlob(params: {
      draftId: string;
      ownerUserId: string;
      blobId: string;
    }): Promise<void> {
      await withTransaction(pool, async (client) => {
        const res = await client.query<{ case_id: string; owner_user_id: string }>(
          `SELECT case_id, owner_user_id FROM studio_drafts WHERE id = $1::uuid FOR UPDATE`,
          [params.draftId]
        );
        const row = res.rows[0];
        if (!row) throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
        if (row.owner_user_id !== params.ownerUserId) {
          throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
        }
        await client.query(
          `UPDATE cases SET cover_blob_id = $1::uuid, updated_at = now() WHERE id = $2::uuid`,
          [params.blobId, row.case_id]
        );
        await client.query(`UPDATE studio_drafts SET updated_at = now() WHERE id = $1::uuid`, [
          params.draftId
        ]);
      });
    },

    /* ---------------- Copilot Proposals (stored in adaptation_meta_jsonb) ---------------- */

    async saveCopilotProposal(
      draftId: string,
      ownerUserId: string,
      proposal: CopilotProposalDto
    ): Promise<CopilotProposalDto> {
      return withTransaction(pool, async (client) => {
        const res = await client.query<{
          owner_user_id: string;
          adaptation_meta_jsonb: AdaptationMetaShape;
        }>(
          `SELECT owner_user_id, adaptation_meta_jsonb FROM studio_drafts WHERE id = $1::uuid FOR UPDATE`,
          [draftId]
        );
        const row = res.rows[0];
        if (!row) throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
        if (row.owner_user_id !== ownerUserId) {
          throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
        }

        const meta: AdaptationMetaShape = { ...(row.adaptation_meta_jsonb ?? {}) };
        const existingMap: Record<string, StoredCopilotProposal> = {
          ...(meta.copilotProposals ?? {})
        };
        existingMap[proposal.proposalId] = { ...proposal, appliedAt: null };

        // Retain latest 20 proposals per draft.
        const entries = Object.entries(existingMap).sort((a, b) =>
          b[1].createdAt.localeCompare(a[1].createdAt)
        );
        meta.copilotProposals = Object.fromEntries(entries.slice(0, 20));

        await client.query(
          `UPDATE studio_drafts SET adaptation_meta_jsonb = $2::jsonb, updated_at = now() WHERE id = $1::uuid`,
          [draftId, JSON.stringify(meta)]
        );
        return proposal;
      });
    },

    async getCopilotProposal(
      draftId: string,
      ownerUserId: string,
      proposalId: string
    ): Promise<StoredCopilotProposal | null> {
      const res = await pool.query<{
        owner_user_id: string;
        adaptation_meta_jsonb: AdaptationMetaShape;
      }>(`SELECT owner_user_id, adaptation_meta_jsonb FROM studio_drafts WHERE id = $1::uuid`, [
        draftId
      ]);
      const row = res.rows[0];
      if (!row) throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
      if (row.owner_user_id !== ownerUserId) {
        throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
      }
      return row.adaptation_meta_jsonb?.copilotProposals?.[proposalId] ?? null;
    },

    async markCopilotProposalApplied(
      draftId: string,
      ownerUserId: string,
      proposalId: string
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        const res = await client.query<{
          owner_user_id: string;
          adaptation_meta_jsonb: AdaptationMetaShape;
        }>(
          `SELECT owner_user_id, adaptation_meta_jsonb FROM studio_drafts WHERE id = $1::uuid FOR UPDATE`,
          [draftId]
        );
        const row = res.rows[0];
        if (!row || row.owner_user_id !== ownerUserId) return;
        const meta: AdaptationMetaShape = { ...(row.adaptation_meta_jsonb ?? {}) };
        const map = { ...(meta.copilotProposals ?? {}) };
        const existing = map[proposalId];
        if (existing) {
          map[proposalId] = { ...existing, appliedAt: new Date().toISOString() };
          meta.copilotProposals = map;
          await client.query(
            `UPDATE studio_drafts SET adaptation_meta_jsonb = $2::jsonb WHERE id = $1::uuid`,
            [draftId, JSON.stringify(meta)]
          );
        }
      });
    },

    /* ---------------- Studio Async Jobs & Checkpointed Steps ---------------- */

    async getJob(jobId: string, ownerUserId?: string): Promise<StudioJobDetail | null> {
      const jobRes = await pool.query<RawJobDbRow>(`SELECT * FROM studio_jobs WHERE id = $1::uuid`, [
        jobId
      ]);
      const job = jobRes.rows[0];
      if (!job) return null;
      if (ownerUserId && job.owner_user_id !== ownerUserId) {
        throw new AppError("FORBIDDEN", 403, "You do not own this job");
      }
      const stepsRes = await pool.query<RawJobStepDbRow>(
        `SELECT * FROM studio_job_steps WHERE job_id = $1::uuid ORDER BY step_order ASC`,
        [jobId]
      );
      return mapJobDetail(job, stepsRes.rows);
    },

    async listJobs(ownerUserId: string, limit = 30): Promise<StudioJobDetail[]> {
      const jobsRes = await pool.query<RawJobDbRow>(
        `SELECT * FROM studio_jobs WHERE owner_user_id = $1::uuid ORDER BY created_at DESC LIMIT $2`,
        [ownerUserId, Math.min(Math.max(limit, 1), 100)]
      );
      if (jobsRes.rows.length === 0) return [];
      const jobIds = jobsRes.rows.map((j) => j.id);
      const stepsRes = await pool.query<RawJobStepDbRow>(
        `SELECT * FROM studio_job_steps WHERE job_id = ANY($1::uuid[]) ORDER BY step_order ASC`,
        [jobIds]
      );
      const stepsByJob = new Map<string, RawJobStepDbRow[]>();
      for (const s of stepsRes.rows) {
        const list = stepsByJob.get(s.job_id) ?? [];
        list.push(s);
        stepsByJob.set(s.job_id, list);
      }
      return jobsRes.rows.map((j) => mapJobDetail(j, stepsByJob.get(j.id) ?? []));
    },

    async getJobSteps(jobId: string): Promise<JobStepCheckpoint[]> {
      const res = await pool.query<RawJobStepDbRow>(
        `SELECT * FROM studio_job_steps WHERE job_id = $1::uuid ORDER BY step_order ASC`,
        [jobId]
      );
      return res.rows.map((row) => ({
        ...mapJobStepDto(row),
        output: row.output_jsonb,
        tokenUsage: row.token_usage_jsonb ?? {}
      }));
    },

    async markStepRunning(jobId: string, stepKey: string, progressPct: number): Promise<void> {
      await withTransaction(pool, async (client) => {
        await client.query(
          `
            UPDATE studio_job_steps
            SET status = 'running',
                attempt = attempt + 1,
                error_message = NULL,
                started_at = now(),
                finished_at = NULL,
                updated_at = now()
            WHERE job_id = $1::uuid AND step_key = $2
          `,
          [jobId, stepKey]
        );
        await client.query(
          `
            UPDATE studio_jobs
            SET current_step = $2,
                progress_pct = $3,
                locked_until = now() + interval '120 seconds',
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [jobId, stepKey, Math.max(0, Math.min(100, progressPct))]
        );
        await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      });
    },

    async markStepSucceeded(
      jobId: string,
      stepKey: string,
      output: Record<string, unknown>,
      stats: { progressPct: number; latencyMs: number; tokenUsage?: Record<string, unknown> }
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        await client.query(
          `
            UPDATE studio_job_steps
            SET status = 'succeeded',
                output_jsonb = $3::jsonb,
                latency_ms = $4,
                token_usage_jsonb = $5::jsonb,
                error_message = NULL,
                finished_at = now(),
                updated_at = now()
            WHERE job_id = $1::uuid AND step_key = $2
          `,
          [
            jobId,
            stepKey,
            JSON.stringify(output),
            stats.latencyMs,
            JSON.stringify(stats.tokenUsage ?? {})
          ]
        );
        await client.query(
          `
            UPDATE studio_jobs
            SET current_step = $2,
                progress_pct = $3,
                locked_until = now() + interval '120 seconds',
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [jobId, stepKey, Math.max(0, Math.min(100, stats.progressPct))]
        );
        await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      });
    },

    async markStepFailed(
      jobId: string,
      stepKey: string,
      errorMessage: string,
      latencyMs?: number
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        await client.query(
          `
            UPDATE studio_job_steps
            SET status = 'failed',
                error_message = $3,
                latency_ms = COALESCE($4, latency_ms),
                finished_at = now(),
                updated_at = now()
            WHERE job_id = $1::uuid AND step_key = $2
          `,
          [jobId, stepKey, errorMessage, latencyMs ?? null]
        );
        await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      });
    },

    async markJobSucceeded(
      jobId: string,
      result: {
        draftId?: string | null;
        outputBlobId?: string | null;
        resultJson?: Record<string, unknown>;
      }
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        await client.query(
          `
            UPDATE studio_jobs
            SET status = 'succeeded',
                progress_pct = 100,
                current_step = 'completed',
                draft_id = COALESCE($2::uuid, draft_id),
                output_blob_id = COALESCE($3::uuid, output_blob_id),
                result_jsonb = $4::jsonb,
                locked_by = NULL,
                locked_until = NULL,
                error_code = NULL,
                error_detail_jsonb = NULL,
                finished_at = now(),
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [
            jobId,
            result.draftId ?? null,
            result.outputBlobId ?? null,
            JSON.stringify(result.resultJson ?? {})
          ]
        );
        await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      });
    },

    async markJobFailed(
      jobId: string,
      errorCode: string,
      errorDetail: Record<string, unknown>
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        await client.query(
          `
            UPDATE studio_jobs
            SET status = 'failed',
                error_code = $2,
                error_detail_jsonb = $3::jsonb,
                locked_by = NULL,
                locked_until = NULL,
                finished_at = now(),
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [jobId, errorCode, JSON.stringify(errorDetail)]
        );
        await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      });
    },

    /**
     * Resumes a failed job from its failed step while preserving all succeeded step checkpoints.
     */
    async retryFromFailedStep(
      jobId: string,
      ownerUserId: string
    ): Promise<{ jobId: string; status: "queued"; resumeFromStep: string | null }> {
      return withTransaction(pool, async (client) => {
        const jobRes = await client.query<RawJobDbRow>(
          `SELECT * FROM studio_jobs WHERE id = $1::uuid FOR UPDATE`,
          [jobId]
        );
        const job = jobRes.rows[0];
        if (!job) throw new AppError("JOB_NOT_FOUND", 404, "Studio job not found");
        if (job.owner_user_id !== ownerUserId) {
          throw new AppError("FORBIDDEN", 403, "You do not own this studio job");
        }
        if (job.status !== "failed") {
          throw new AppError(
            "INVALID_REQUEST",
            400,
            `Only failed jobs can be retried (current status: ${job.status})`
          );
        }

        await client.query(
          `
            UPDATE studio_job_steps
            SET status = 'pending',
                error_message = NULL,
                started_at = NULL,
                finished_at = NULL,
                updated_at = now()
            WHERE job_id = $1::uuid AND status IN ('failed', 'running')
          `,
          [jobId]
        );

        const nextStepRes = await client.query<{ step_key: string }>(
          `
            SELECT step_key
            FROM studio_job_steps
            WHERE job_id = $1::uuid AND status = 'pending'
            ORDER BY step_order ASC
            LIMIT 1
          `,
          [jobId]
        );
        const resumeFromStep = nextStepRes.rows[0]?.step_key ?? null;

        await client.query(
          `
            UPDATE studio_jobs
            SET status = 'queued',
                current_step = COALESCE($2, 'queued'),
                locked_by = NULL,
                locked_until = NULL,
                run_after = now(),
                error_code = NULL,
                error_detail_jsonb = NULL,
                finished_at = NULL,
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [jobId, resumeFromStep]
        );

        await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
        return { jobId, status: "queued", resumeFromStep };
      });
    }
  };
}

export type StudioRepo = ReturnType<typeof createStudioRepo>;
