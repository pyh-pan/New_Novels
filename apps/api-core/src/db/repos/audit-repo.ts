import type { Pool } from "pg";
import type { PgQueryable } from "../pool";

export interface AppendAuditEventInput {
  actorUserId?: string | null;
  eventType: string;
  entityType: string;
  entityId?: string | null;
  requestId?: string | null;
  payload?: Record<string, unknown>;
}

export interface AuditEventRow {
  id: number;
  actorUserId: string | null;
  eventType: string;
  entityType: string;
  entityId: string | null;
  requestId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface RawAuditDbRow {
  id: string | number;
  actor_user_id: string | null;
  event_type: string;
  entity_type: string;
  entity_id: string | null;
  request_id: string | null;
  payload_jsonb: Record<string, unknown>;
  created_at: Date;
}

function mapAuditRow(row: RawAuditDbRow): AuditEventRow {
  return {
    id: Number(row.id),
    actorUserId: row.actor_user_id,
    eventType: row.event_type,
    entityType: row.entity_type,
    entityId: row.entity_id,
    requestId: row.request_id,
    payload: row.payload_jsonb ?? {},
    createdAt: row.created_at.toISOString()
  };
}

export function createAuditRepo(pool: Pool) {
  return {
    async append(input: AppendAuditEventInput, queryable: PgQueryable = pool): Promise<AuditEventRow> {
      const res = await queryable.query<RawAuditDbRow>(
        `
          INSERT INTO audit_events (
            actor_user_id,
            event_type,
            entity_type,
            entity_id,
            request_id,
            payload_jsonb
          )
          VALUES ($1, $2, $3, $4, $5, $6::jsonb)
          RETURNING *
        `,
        [
          input.actorUserId ?? null,
          input.eventType,
          input.entityType,
          input.entityId ?? null,
          input.requestId ?? null,
          JSON.stringify(input.payload ?? {})
        ]
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error("Failed to insert audit event");
      }
      return mapAuditRow(row);
    },

    async listRecent(filter?: {
      entityType?: string;
      entityId?: string;
      limit?: number;
    }): Promise<AuditEventRow[]> {
      const limit = Math.min(Math.max(filter?.limit ?? 50, 1), 200);
      const conditions: string[] = [];
      const values: unknown[] = [];

      if (filter?.entityType) {
        values.push(filter.entityType);
        conditions.push(`entity_type = $${values.length}`);
      }
      if (filter?.entityId) {
        values.push(filter.entityId);
        conditions.push(`entity_id = $${values.length}`);
      }
      values.push(limit);

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const res = await pool.query<RawAuditDbRow>(
        `SELECT * FROM audit_events ${whereClause} ORDER BY created_at DESC LIMIT $${values.length}`,
        values
      );
      return res.rows.map(mapAuditRow);
    }
  };
}

export type AuditRepo = ReturnType<typeof createAuditRepo>;
