import { Client, Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import type { PostgresConnectionConfig } from "@new-novels/ports";

export interface PgQueryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<R>>;
}

/**
 * Builds a pg Pool using structured object fields only (never URL string concatenation).
 */
export function createPgPool(
  config: PostgresConnectionConfig,
  options?: { applicationName?: string }
): Pool {
  return new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    max: config.maxPoolSize > 0 ? config.maxPoolSize : 12,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    application_name: options?.applicationName ?? "new-novels-api"
  });
}

/**
 * Dedicated pg Client for rolling-upgrade safe schema initialization.
 * Bounded lock/statement/idle-in-tx timeouts prevent deploys from hanging on active old pods.
 */
export function createInitPgClient(
  config: PostgresConnectionConfig,
  options?: { applicationName?: string }
): Client {
  return new Client({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectionTimeoutMillis: 5000,
    application_name: options?.applicationName ?? "new-novels-init-db",
    options:
      "-c lock_timeout=3s -c statement_timeout=30s -c idle_in_transaction_session_timeout=30s"
  });
}

/**
 * Executes a short transaction with guaranteed COMMIT / ROLLBACK and pool client release.
 * Never hold this transaction across LLM, HTTP, or streaming calls.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore secondary rollback failure; rethrow original error.
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function checkPgHealth(
  pool: Pool
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const startedAt = Date.now();
  try {
    await pool.query("SELECT 1 AS pg_ok");
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
