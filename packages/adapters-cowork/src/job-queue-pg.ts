import type { Pool } from "pg";
import type {
  ClaimedJob,
  EnqueueJobInput,
  JobQueuePort,
  StudioJobType
} from "@new-novels/ports";

interface RawClaimedJobDbRow {
  id: string;
  job_type: StudioJobType;
  owner_user_id: string;
  draft_id: string | null;
  input_blob_id: string | null;
  attempt: number;
  max_attempts: number;
  payload_jsonb: Record<string, unknown>;
}

/**
 * Pure PostgreSQL SKIP LOCKED job queue + LISTEN/NOTIFY event signaling.
 * Zero Redis / BullMQ dependencies; safe under multi-worker concurrency and crash recovery.
 */
export class PgSkipLockedJobQueue implements JobQueuePort {
  constructor(private readonly pool: Pool) {}

  async enqueue(input: EnqueueJobInput): Promise<{ jobId: string; replayed: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const existingRes = await client.query<{ id: string }>(
        `
          SELECT id
          FROM studio_jobs
          WHERE owner_user_id = $1::uuid AND idempotency_key = $2
        `,
        [input.ownerUserId, input.idempotencyKey]
      );
      if (existingRes.rows[0]) {
        await client.query("COMMIT");
        return { jobId: existingRes.rows[0].id, replayed: true };
      }

      const firstStepKey = input.steps[0]?.stepKey ?? "queued";
      const insertRes = await client.query<{ id: string }>(
        `
          INSERT INTO studio_jobs (
            job_type,
            owner_user_id,
            draft_id,
            input_blob_id,
            idempotency_key,
            status,
            current_step,
            payload_jsonb
          )
          VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, 'queued', $6, $7::jsonb)
          ON CONFLICT (owner_user_id, idempotency_key) DO NOTHING
          RETURNING id
        `,
        [
          input.jobType,
          input.ownerUserId,
          input.draftId ?? null,
          input.inputBlobId ?? null,
          input.idempotencyKey,
          firstStepKey,
          JSON.stringify(input.payload ?? {})
        ]
      );

      const jobId = insertRes.rows[0]?.id ?? null;
      if (!jobId) {
        const raced = await client.query<{ id: string }>(
          `
            SELECT id
            FROM studio_jobs
            WHERE owner_user_id = $1::uuid AND idempotency_key = $2
          `,
          [input.ownerUserId, input.idempotencyKey]
        );
        await client.query("COMMIT");
        if (!raced.rows[0]) {
          throw new Error("Failed to resolve enqueued studio_jobs row");
        }
        return { jobId: raced.rows[0].id, replayed: true };
      }

      for (const step of input.steps) {
        await client.query(
          `
            INSERT INTO studio_job_steps (job_id, step_key, step_order, label, status)
            VALUES ($1::uuid, $2, $3, $4, 'pending')
            ON CONFLICT (job_id, step_key) DO NOTHING
          `,
          [jobId, step.stepKey, step.stepOrder, step.label]
        );
      }

      await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      await client.query("COMMIT");
      return { jobId, replayed: false };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore secondary rollback failure.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async claimNext(workerId: string, leaseSeconds: number): Promise<ClaimedJob | null> {
    const safeLease = Math.max(5, Math.floor(leaseSeconds));
    const res = await this.pool.query<RawClaimedJobDbRow>(
      `
        WITH next_job AS (
          SELECT id
          FROM studio_jobs
          WHERE (status = 'queued' AND run_after <= now())
             OR (status = 'running' AND locked_until < now())
          ORDER BY priority ASC, run_after ASC, created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE studio_jobs j
        SET status = 'running',
            locked_by = $1,
            locked_until = now() + ($2::int * interval '1 second'),
            attempt = CASE WHEN j.status = 'queued' THEN j.attempt + 1 ELSE j.attempt END,
            started_at = COALESCE(j.started_at, now()),
            updated_at = now()
        FROM next_job
        WHERE j.id = next_job.id
        RETURNING
          j.id,
          j.job_type,
          j.owner_user_id,
          j.draft_id,
          j.input_blob_id,
          j.attempt,
          j.max_attempts,
          j.payload_jsonb
      `,
      [workerId, safeLease]
    );

    const row = res.rows[0];
    if (!row) return null;

    await this.notifyJobChanged(row.id);

    return {
      jobId: row.id,
      jobType: row.job_type,
      ownerUserId: row.owner_user_id,
      draftId: row.draft_id,
      inputBlobId: row.input_blob_id,
      attempt: row.attempt,
      maxAttempts: row.max_attempts,
      payload: row.payload_jsonb ?? {}
    };
  }

  async renewLease(jobId: string, workerId: string, leaseSeconds: number): Promise<void> {
    const safeLease = Math.max(5, Math.floor(leaseSeconds));
    await this.pool.query(
      `
        UPDATE studio_jobs
        SET locked_until = now() + ($3::int * interval '1 second'),
            updated_at = now()
        WHERE id = $1::uuid AND locked_by = $2 AND status = 'running'
      `,
      [jobId, workerId, safeLease]
    );
  }

  async notifyJobChanged(jobId: string): Promise<void> {
    await this.pool.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
  }
}
