import crypto from "node:crypto";
import path from "node:path";
import { serve } from "@hono/node-server";
import type { Pool } from "pg";
import {
  AppError,
  type AuthenticatedPrincipal,
  type BlobRecord,
  type BlobReadResult,
  type BlobSaveInput,
  type ClaimedJob,
  type ConfigPort,
  type EnqueueJobInput,
  type PostgresConnectionConfig,
  type RuntimePorts,
  type StudioJobType
} from "@new-novels/ports";
import { createApiApp } from "./app";
import { createInitPgClient, createPgPool, createRepositories, initDb, seedCasesFromDir, withTransaction } from "./db/index";

/**
 * Local development server for `@new-novels/api-core` (does NOT import adapter packages
 * to preserve strict hexagonal dependency boundaries).
 * Requires `Decrypted-Userinfo` header on `/api/v1/*` requests (e.g. via ModHeader).
 */
function buildDevConfig(): ConfigPort {
  const port = Number(process.env.APP_PORT ?? 3000);
  const hostname = process.env.APP_HOSTNAME || "127.0.0.1";
  const pgConfig: PostgresConnectionConfig = {
    host: process.env.APP_DB_HOST || "localhost",
    port: Number(process.env.APP_DB_PORT ?? 5432),
    database: process.env.APP_DB_NAME || "new_novels_test",
    user: process.env.APP_DB_USER || process.env.USER || "postgres",
    password: process.env.APP_DB_PASSWORD || "",
    maxPoolSize: 10
  };
  return {
    deployTarget: "cowork",
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    hostname,
    buildSha: "dev",
    securityHeaders: {
      contentSecurityPolicy:
        "frame-ancestors 'self' https://*.xiaohongshu.com https://*.xhscdn.com"
    },
    maxSourceUploadBytes: 25 * 1024 * 1024,
    maxPackageUploadBytes: 20 * 1024 * 1024,
    getPostgresConfig: () => pgConfig,
    isTextAiEnabled: () => false,
    isImageAiEnabled: () => false,
    getTextApiKey: () => null,
    getImageApiKey: () => null,
    getPrimaryModelName: () => "gpt-6.1-sol",
    getFastModelName: () => "glm-5.3-flash"
  };
}

function buildDevPorts(pool: Pool, config: ConfigPort): RuntimePorts {
  const repos = createRepositories(pool);

  return {
    config,
    auth: {
      authMode: "cowork_sso",
      supportedProviders: ["cowork_sso"],
      async authenticate(headers: Headers): Promise<AuthenticatedPrincipal> {
        const raw = headers.get("decrypted-userinfo");
        if (!raw) {
          throw new AppError("UNAUTHENTICATED", 401, "Missing Decrypted-Userinfo header");
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(Buffer.from(raw, "latin1").toString("utf-8")) as Record<string, unknown>;
        } catch {
          throw new AppError("UNAUTHENTICATED", 401, "Malformed Decrypted-Userinfo header");
        }
        const sub = String(parsed.userId ?? parsed.id ?? "").trim();
        if (!sub) {
          throw new AppError("UNAUTHENTICATED", 401, "Missing userId in Decrypted-Userinfo");
        }
        const displayName = String(
          parsed.nickname ?? parsed.name ?? parsed.username ?? parsed.email ?? sub
        );
        const user = await repos.users.upsertExternalIdentity({
          provider: "cowork_sso",
          providerSubject: sub,
          displayName,
          handle: typeof parsed.username === "string" ? parsed.username : null,
          email: typeof parsed.email === "string" ? parsed.email : null
        });
        return {
          userId: user.id,
          displayName: user.displayName,
          handle: user.handle,
          email: user.email,
          avatarUrl: user.avatarUrl,
          role: user.role,
          authMode: "cowork_sso"
        };
      }
    },
    llm: {
      isEnabled: () => false,
      async complete() {
        throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI is disabled in dev-server");
      },
      stream() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                return Promise.reject(
                  new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI is disabled in dev-server")
                );
              }
            };
          }
        };
      }
    },
    imageGen: {
      isEnabled: () => false,
      async generate() {
        throw new AppError("IMAGE_AI_UNAVAILABLE", 503, "Image AI is disabled in dev-server");
      }
    },
    blobs: {
      supportsDirectUpload: false,
      async save(input: BlobSaveInput): Promise<BlobRecord> {
        const sha256 = crypto.createHash("sha256").update(input.bytes).digest("hex");
        return withTransaction(pool, async (client) => {
          const loRes = await client.query<{ oid: number }>(`SELECT lo_create(0) AS oid`);
          const oid = loRes.rows[0]!.oid;
          const fdRes = await client.query<{ fd: number }>(`SELECT lo_open($1, 131072) AS fd`, [oid]);
          const fd = fdRes.rows[0]!.fd;
          await client.query(`SELECT lowrite($1, $2)`, [fd, input.bytes]);
          await client.query(`SELECT lo_close($1)`, [fd]);
          const rowRes = await client.query<{ id: string; created_at: Date }>(
            `
              INSERT INTO blobs (purpose, storage_driver, lo_oid, filename, mime_type, size_bytes, sha256, owner_user_id)
              VALUES ($1, 'pg_lo', $2, $3, $4, $5, $6, $7::uuid)
              RETURNING id, created_at
            `,
            [input.purpose, oid, input.filename, input.mimeType, input.bytes.byteLength, sha256, input.ownerUserId]
          );
          return {
            id: rowRes.rows[0]!.id,
            purpose: input.purpose,
            storageDriver: "pg_lo",
            filename: input.filename,
            mimeType: input.mimeType,
            sizeBytes: input.bytes.byteLength,
            sha256,
            ownerUserId: input.ownerUserId,
            createdAt: rowRes.rows[0]!.created_at.toISOString()
          };
        });
      },
      async read(blobId: string): Promise<BlobReadResult | null> {
        return withTransaction(pool, async (client) => {
          const res = await client.query<{
            id: string;
            purpose: BlobRecord["purpose"];
            lo_oid: number;
            filename: string;
            mime_type: string;
            size_bytes: string;
            sha256: string;
            owner_user_id: string | null;
            created_at: Date;
          }>(`SELECT * FROM blobs WHERE id = $1::uuid`, [blobId]);
          const row = res.rows[0];
          if (!row) return null;
          const fdRes = await client.query<{ fd: number }>(`SELECT lo_open($1, 262144) AS fd`, [row.lo_oid]);
          const fd = fdRes.rows[0]!.fd;
          const chunks: Buffer[] = [];
          while (true) {
            const readRes = await client.query<{ chunk: Buffer }>(`SELECT loread($1, 65536) AS chunk`, [fd]);
            const buf = readRes.rows[0]?.chunk;
            if (!buf || buf.length === 0) break;
            chunks.push(buf);
          }
          await client.query(`SELECT lo_close($1)`, [fd]);
          return {
            record: {
              id: row.id,
              purpose: row.purpose,
              storageDriver: "pg_lo",
              filename: row.filename,
              mimeType: row.mime_type,
              sizeBytes: Number(row.size_bytes),
              sha256: row.sha256,
              ownerUserId: row.owner_user_id,
              createdAt: row.created_at.toISOString()
            },
            bytes: Buffer.concat(chunks)
          };
        });
      },
      async getMetadata(blobId: string): Promise<BlobRecord | null> {
        const res = await pool.query<{
          id: string;
          purpose: BlobRecord["purpose"];
          filename: string;
          mime_type: string;
          size_bytes: string;
          sha256: string;
          owner_user_id: string | null;
          created_at: Date;
        }>(`SELECT id, purpose, filename, mime_type, size_bytes, sha256, owner_user_id, created_at FROM blobs WHERE id = $1::uuid`, [blobId]);
        const row = res.rows[0];
        if (!row) return null;
        return {
          id: row.id,
          purpose: row.purpose,
          storageDriver: "pg_lo",
          filename: row.filename,
          mimeType: row.mime_type,
          sizeBytes: Number(row.size_bytes),
          sha256: row.sha256,
          ownerUserId: row.owner_user_id,
          createdAt: row.created_at.toISOString()
        };
      },
      async remove(blobId: string): Promise<boolean> {
        const res = await pool.query(`DELETE FROM blobs WHERE id = $1::uuid`, [blobId]);
        return (res.rowCount ?? 0) > 0;
      }
    },
    jobs: {
      async enqueue(input: EnqueueJobInput): Promise<{ jobId: string; replayed: boolean }> {
        return withTransaction(pool, async (client) => {
          const existing = await client.query<{ id: string }>(
            `SELECT id FROM studio_jobs WHERE owner_user_id = $1::uuid AND idempotency_key = $2`,
            [input.ownerUserId, input.idempotencyKey]
          );
          if (existing.rows[0]) return { jobId: existing.rows[0].id, replayed: true };
          const inserted = await client.query<{ id: string }>(
            `
              INSERT INTO studio_jobs (job_type, owner_user_id, draft_id, input_blob_id, idempotency_key, status, current_step, payload_jsonb)
              VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, 'queued', $6, $7::jsonb)
              RETURNING id
            `,
            [
              input.jobType,
              input.ownerUserId,
              input.draftId ?? null,
              input.inputBlobId ?? null,
              input.idempotencyKey,
              input.steps[0]?.stepKey ?? "queued",
              JSON.stringify(input.payload ?? {})
            ]
          );
          const jobId = inserted.rows[0]!.id;
          for (const s of input.steps) {
            await client.query(
              `INSERT INTO studio_job_steps (job_id, step_key, step_order, label, status) VALUES ($1::uuid, $2, $3, $4, 'pending')`,
              [jobId, s.stepKey, s.stepOrder, s.label]
            );
          }
          await client.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
          return { jobId, replayed: false };
        });
      },
      async claimNext(workerId: string, leaseSeconds: number): Promise<ClaimedJob | null> {
        const res = await pool.query<{
          id: string;
          job_type: StudioJobType;
          owner_user_id: string;
          draft_id: string | null;
          input_blob_id: string | null;
          attempt: number;
          max_attempts: number;
          payload_jsonb: Record<string, unknown>;
        }>(
          `
            WITH next_job AS (
              SELECT id FROM studio_jobs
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
            RETURNING j.id, j.job_type, j.owner_user_id, j.draft_id, j.input_blob_id, j.attempt, j.max_attempts, j.payload_jsonb
          `,
          [workerId, Math.max(5, Math.floor(leaseSeconds))]
        );
        const row = res.rows[0];
        if (!row) return null;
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
      },
      async renewLease(jobId: string, workerId: string, leaseSeconds: number): Promise<void> {
        await pool.query(
          `UPDATE studio_jobs SET locked_until = now() + ($3::int * interval '1 second'), updated_at = now() WHERE id = $1::uuid AND locked_by = $2 AND status = 'running'`,
          [jobId, workerId, Math.max(5, Math.floor(leaseSeconds))]
        );
      },
      async notifyJobChanged(jobId: string): Promise<void> {
        await pool.query(`SELECT pg_notify('studio_job_events', $1)`, [jobId]);
      }
    },
    obs: {
      info: (event, fields) => console.log(JSON.stringify({ level: "info", event, ...(fields ?? {}) })),
      warn: (event, fields) => console.warn(JSON.stringify({ level: "warn", event, ...(fields ?? {}) })),
      error: (event, fields) => console.error(JSON.stringify({ level: "error", event, ...(fields ?? {}) }))
    }
  };
}

async function main() {
  const config = buildDevConfig();
  const pgConfig = config.getPostgresConfig();
  if (!pgConfig) {
    throw new Error("PostgreSQL config is missing");
  }

  const initClient = createInitPgClient(pgConfig);
  await initClient.connect();
  try {
    await initDb(initClient);
  } finally {
    await initClient.end();
  }

  const pool = createPgPool(pgConfig);
  const seedDir = path.resolve(process.cwd(), "../../seed/cases");
  await seedCasesFromDir(pool, seedDir, { logger: (msg) => console.log(msg) });

  const ports = buildDevPorts(pool, config);
  const handle = createApiApp({
    pool,
    ports,
    startWorker: true
  });

  const server = serve(
    {
      fetch: handle.app.fetch,
      port: config.port,
      hostname: config.hostname
    },
    (info) => {
      console.log(`[dev-server] listening on http://${info.address}:${info.port}`);
    }
  );

  const shutdown = async () => {
    await handle.stopBackgroundWorker();
    server.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
