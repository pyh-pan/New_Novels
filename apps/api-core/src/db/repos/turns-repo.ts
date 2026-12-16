import type { Pool } from "pg";
import type {
  ChapterParagraph,
  InvestigationTurnDto,
  Mood
} from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import { withTransaction } from "../pool";
import {
  insertDiscoveriesInTx,
  upsertAgentSessionInTx,
  type DiscoveredVia,
  type DiscoveryType
} from "./saves-repo";

export type TurnStatus = "in_progress" | "completed" | "failed";
export type GuardStatus = "passed" | "repaired" | "fallback";

export interface ReserveTurnInput {
  saveId: string;
  userId: string;
  caseVersionId: string;
  agentKey: string;
  idempotencyKey: string;
  userMessage: string;
  expectedStateVersion?: number;
  staleTimeoutSeconds?: number;
}

export type ReserveTurnResult =
  | {
      kind: "replayed";
      turn: InvestigationTurnDto;
      stateVersion: number;
    }
  | {
      kind: "reserved";
      turnId: string;
      createdAt: string;
      stateVersion: number;
    };

export interface CommitTurnInput {
  turnId: string;
  saveId: string;
  caseVersionId: string;
  agentKey: string;
  assistantReply: string;
  assistantParagraphs: ChapterParagraph[];
  revealedFactKeys: string[];
  discoveredClueKeys: string[];
  discoveredContradictionKeys: string[];
  sceneInteractionKeys: string[];
  actGateUnlockedKey: string | null;
  unlockedActKey?: string | null;
  unlockedChapterKeys?: string[];
  nextActKey?: string | null;
  pressureDelta: number;
  pressureLevelAfter: number;
  moodAfter: Mood;
  trustDelta?: number;
  confronted?: boolean;
  triggeredPressureRules: string[];
  askedTopics: string[];
  guardStatus: GuardStatus;
  guardViolations: Array<{ code: string; detail: string }>;
  modelId: string | null;
  latencyMs: number;
  tokenUsage: { inputTokens?: number; outputTokens?: number };
  totalCluesCount?: number;
}

export interface CommitTurnResult {
  turn: InvestigationTurnDto;
  seqNo: number;
  stateVersion: number;
}

interface RawTurnDbRow {
  id: string;
  save_id: string;
  case_version_id: string;
  agent_key: string;
  seq_no: string | number | null;
  idempotency_key: string;
  status: TurnStatus;
  user_message: string;
  assistant_reply: string;
  assistant_paragraphs_jsonb: ChapterParagraph[];
  revealed_fact_keys: string[];
  discovered_clue_keys: string[];
  discovered_contradiction_keys: string[];
  scene_interaction_keys: string[];
  act_gate_unlocked_key: string | null;
  pressure_delta: number;
  mood_after: Mood | null;
  guard_status: GuardStatus;
  guard_violations_jsonb: unknown[];
  model_id: string | null;
  latency_ms: number | null;
  token_usage_jsonb: Record<string, unknown>;
  created_at: Date;
}

function mapTurnRow(row: RawTurnDbRow): InvestigationTurnDto {
  return {
    turnId: row.id,
    saveId: row.save_id,
    agentKey: row.agent_key,
    seqNo: Number(row.seq_no ?? 0),
    userMessage: row.user_message,
    assistantReply: row.assistant_reply,
    assistantParagraphs: Array.isArray(row.assistant_paragraphs_jsonb)
      ? row.assistant_paragraphs_jsonb
      : [],
    revealedFactKeys: row.revealed_fact_keys ?? [],
    discoveredClueKeys: row.discovered_clue_keys ?? [],
    discoveredContradictionKeys: row.discovered_contradiction_keys ?? [],
    sceneInteractionKeys: row.scene_interaction_keys ?? [],
    actGateUnlockedKey: row.act_gate_unlocked_key,
    moodAfter: row.mood_after,
    guardStatus: row.guard_status,
    createdAt: row.created_at.toISOString()
  };
}

function isPgUniqueViolation(err: unknown, constraint?: string): boolean {
  if (!err || typeof err !== "object") return false;
  const pgErr = err as { code?: string; constraint?: string };
  if (pgErr.code !== "23505") return false;
  if (constraint && pgErr.constraint !== constraint) return false;
  return true;
}

export function createTurnsRepo(pool: Pool) {
  return {
    /**
     * Phase 1 (short TX <5ms): reserves an in_progress turn with strong idempotency,
     * single-in-flight enforcement via uq_turns_one_in_progress, and stale 90s recovery.
     */
    async reserveTurn(input: ReserveTurnInput): Promise<ReserveTurnResult> {
      const staleTimeoutSeconds = input.staleTimeoutSeconds ?? 90;

      return withTransaction(pool, async (client) => {
        const saveRes = await client.query<{
          id: string;
          user_id: string;
          status: string;
          state_version: number;
        }>(`SELECT id, user_id, status, state_version FROM game_saves WHERE id = $1::uuid FOR UPDATE`, [
          input.saveId
        ]);
        const save = saveRes.rows[0];
        if (!save) {
          throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
        }
        if (save.user_id !== input.userId) {
          throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
        }
        if (
          input.expectedStateVersion !== undefined &&
          save.state_version !== input.expectedStateVersion
        ) {
          throw new AppError("VERSION_CONFLICT", 409, "Save state version conflict", {
            details: { currentStateVersion: save.state_version }
          });
        }

        // 1. Check same idempotency_key first.
        const idemRes = await client.query<RawTurnDbRow & { age_seconds: number }>(
          `
            SELECT *, EXTRACT(EPOCH FROM (now() - created_at))::float8 AS age_seconds
            FROM investigation_turns
            WHERE save_id = $1::uuid AND idempotency_key = $2
            FOR UPDATE
          `,
          [input.saveId, input.idempotencyKey]
        );
        const existingIdem = idemRes.rows[0];

        if (existingIdem) {
          if (existingIdem.status === "completed") {
            return {
              kind: "replayed",
              turn: mapTurnRow(existingIdem),
              stateVersion: save.state_version
            };
          }
          if (
            existingIdem.user_message !== input.userMessage ||
            existingIdem.agent_key !== input.agentKey
          ) {
            throw new AppError(
              "IDEMPOTENCY_CONFLICT",
              409,
              "Idempotency-Key was already used with a different message or agent"
            );
          }
          if (existingIdem.status === "in_progress" && existingIdem.age_seconds < staleTimeoutSeconds) {
            throw new AppError(
              "TURN_IN_PROGRESS",
              409,
              "An investigation turn is already in progress for this save",
              { retryable: true, details: { turnId: existingIdem.id } }
            );
          }
        }

        // 2. Check any other in_progress turn for this save (recover stale > 90s).
        const inflightRes = await client.query<{ id: string; age_seconds: number }>(
          `
            SELECT id, EXTRACT(EPOCH FROM (now() - created_at))::float8 AS age_seconds
            FROM investigation_turns
            WHERE save_id = $1::uuid AND status = 'in_progress'
            FOR UPDATE
          `,
          [input.saveId]
        );
        for (const inflight of inflightRes.rows) {
          if (existingIdem && inflight.id === existingIdem.id) {
            continue;
          }
          if (inflight.age_seconds < staleTimeoutSeconds) {
            throw new AppError(
              "TURN_IN_PROGRESS",
              409,
              "Another investigation turn is currently running for this save",
              { retryable: true, details: { turnId: inflight.id } }
            );
          }
          await client.query(
            `
              UPDATE investigation_turns
              SET status = 'failed',
                  guard_status = 'fallback',
                  guard_violations_jsonb = '[{"code":"STALE_TURN_RECOVERED","detail":"Exceeded stale timeout"}]'::jsonb
              WHERE id = $1::uuid AND status = 'in_progress'
            `,
            [inflight.id]
          );
        }

        // 3. Re-activate a failed/stale row for the same idempotency_key, or insert a new one.
        if (existingIdem) {
          const resetRes = await client.query<{ id: string; created_at: Date }>(
            `
              UPDATE investigation_turns
              SET status = 'in_progress',
                  seq_no = NULL,
                  assistant_reply = '',
                  assistant_paragraphs_jsonb = '[]'::jsonb,
                  guard_violations_jsonb = '[]'::jsonb,
                  created_at = now()
              WHERE id = $1::uuid
              RETURNING id, created_at
            `,
            [existingIdem.id]
          );
          const resetRow = resetRes.rows[0];
          if (!resetRow) {
            throw new Error("Failed to re-reserve stale/failed turn");
          }
          return {
            kind: "reserved",
            turnId: resetRow.id,
            createdAt: resetRow.created_at.toISOString(),
            stateVersion: save.state_version
          };
        }

        try {
          const insertRes = await client.query<{ id: string; created_at: Date }>(
            `
              INSERT INTO investigation_turns (
                save_id,
                case_version_id,
                agent_key,
                seq_no,
                idempotency_key,
                status,
                user_message
              )
              VALUES ($1::uuid, $2::uuid, $3, NULL, $4, 'in_progress', $5)
              RETURNING id, created_at
            `,
            [
              input.saveId,
              input.caseVersionId,
              input.agentKey,
              input.idempotencyKey,
              input.userMessage
            ]
          );
          const inserted = insertRes.rows[0];
          if (!inserted) {
            throw new Error("Failed to insert reserved turn");
          }
          return {
            kind: "reserved",
            turnId: inserted.id,
            createdAt: inserted.created_at.toISOString(),
            stateVersion: save.state_version
          };
        } catch (err) {
          if (isPgUniqueViolation(err, "uq_turns_one_in_progress")) {
            throw new AppError(
              "TURN_IN_PROGRESS",
              409,
              "Another investigation turn is currently running for this save",
              { retryable: true }
            );
          }
          throw err;
        }
      });
    },

    /**
     * Phase 3 (short TX <10ms): commits guardrailed turn output, allocates gap-free monotonic
     * seq_no, records discoveries idempotently, upserts agent_sessions, and bumps state_version.
     */
    async commitTurn(input: CommitTurnInput): Promise<CommitTurnResult> {
      return withTransaction(pool, async (client) => {
        const saveRes = await client.query<{
          id: string;
          last_turn_seq: string | number;
          state_version: number;
          stats_jsonb: Record<string, unknown>;
        }>(
          `SELECT id, last_turn_seq, state_version, stats_jsonb FROM game_saves WHERE id = $1::uuid FOR UPDATE`,
          [input.saveId]
        );
        const save = saveRes.rows[0];
        if (!save) {
          throw new AppError("SAVE_NOT_FOUND", 404, "Save not found during turn commit");
        }

        const nextSeq = Number(save.last_turn_seq) + 1;
        const nextStateVersion = save.state_version + 1;

        const turnRes = await client.query<RawTurnDbRow>(
          `
            UPDATE investigation_turns
            SET status = 'completed',
                seq_no = $3,
                assistant_reply = $4,
                assistant_paragraphs_jsonb = $5::jsonb,
                revealed_fact_keys = $6,
                discovered_clue_keys = $7,
                discovered_contradiction_keys = $8,
                scene_interaction_keys = $9,
                act_gate_unlocked_key = $10,
                pressure_delta = $11,
                mood_after = $12,
                guard_status = $13,
                guard_violations_jsonb = $14::jsonb,
                model_id = $15,
                latency_ms = $16,
                token_usage_jsonb = $17::jsonb
            WHERE id = $1::uuid AND save_id = $2::uuid AND status = 'in_progress'
            RETURNING *
          `,
          [
            input.turnId,
            input.saveId,
            nextSeq,
            input.assistantReply,
            JSON.stringify(input.assistantParagraphs),
            input.revealedFactKeys,
            input.discoveredClueKeys,
            input.discoveredContradictionKeys,
            input.sceneInteractionKeys,
            input.actGateUnlockedKey,
            input.pressureDelta,
            input.moodAfter,
            input.guardStatus,
            JSON.stringify(input.guardViolations),
            input.modelId,
            input.latencyMs,
            JSON.stringify(input.tokenUsage)
          ]
        );
        const committedRow = turnRes.rows[0];
        if (!committedRow) {
          throw new AppError(
            "VERSION_CONFLICT",
            409,
            "Turn is no longer in_progress and could not be committed"
          );
        }

        const discoveries: Array<{
          discoveryType: DiscoveryType;
          entityKey: string;
          discoveredVia: DiscoveredVia;
          sourceTurnId: string;
        }> = [];
        for (const k of input.discoveredClueKeys) {
          discoveries.push({
            discoveryType: "clue",
            entityKey: k,
            discoveredVia: "agent_turn",
            sourceTurnId: input.turnId
          });
        }
        for (const k of input.revealedFactKeys) {
          discoveries.push({
            discoveryType: "fact",
            entityKey: k,
            discoveredVia: "agent_turn",
            sourceTurnId: input.turnId
          });
        }
        for (const k of input.discoveredContradictionKeys) {
          discoveries.push({
            discoveryType: "contradiction",
            entityKey: k,
            discoveredVia: "agent_turn",
            sourceTurnId: input.turnId
          });
        }
        for (const k of input.sceneInteractionKeys) {
          discoveries.push({
            discoveryType: "scene_interaction",
            entityKey: k,
            discoveredVia: "agent_turn",
            sourceTurnId: input.turnId
          });
        }
        if (input.unlockedActKey) {
          discoveries.push({
            discoveryType: "act_unlocked",
            entityKey: input.unlockedActKey,
            discoveredVia: "act_gate",
            sourceTurnId: input.turnId
          });
        }
        for (const chKey of input.unlockedChapterKeys ?? []) {
          discoveries.push({
            discoveryType: "chapter_unlocked",
            entityKey: chKey,
            discoveredVia: "act_gate",
            sourceTurnId: input.turnId
          });
        }

        await insertDiscoveriesInTx(client, input.saveId, discoveries);

        await upsertAgentSessionInTx(client, {
          saveId: input.saveId,
          caseVersionId: input.caseVersionId,
          agentKey: input.agentKey,
          pressureLevel: input.pressureLevelAfter,
          mood: input.moodAfter,
          trustDelta: input.trustDelta ?? 0,
          incrementTurnCount: true,
          confronted: input.confronted ?? input.pressureDelta > 0,
          triggeredPressureRules: input.triggeredPressureRules,
          askedTopics: input.askedTopics
        });

        const clueCountRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM save_discoveries WHERE save_id = $1::uuid AND discovery_type = 'clue'`,
          [input.saveId]
        );
        const discoveredClues = Number(clueCountRes.rows[0]?.cnt ?? 0);
        const nextStats = {
          ...(save.stats_jsonb ?? {}),
          discoveredClues,
          totalTurns: nextSeq,
          ...(input.totalCluesCount !== undefined ? { totalClues: input.totalCluesCount } : {})
        };

        await client.query(
          `
            UPDATE game_saves
            SET last_turn_seq = $2,
                state_version = $3,
                current_act_key = COALESCE($4, current_act_key),
                stats_jsonb = $5::jsonb,
                last_played_at = now(),
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [
            input.saveId,
            nextSeq,
            nextStateVersion,
            input.nextActKey ?? null,
            JSON.stringify(nextStats)
          ]
        );

        return {
          turn: mapTurnRow(committedRow),
          seqNo: nextSeq,
          stateVersion: nextStateVersion
        };
      });
    },

    /**
     * Marks an in_progress turn as failed (releases uq_turns_one_in_progress, seq_no remains NULL).
     */
    async failTurn(
      turnId: string,
      saveId: string,
      reason = "upstream_error"
    ): Promise<boolean> {
      const res = await pool.query(
        `
          UPDATE investigation_turns
          SET status = 'failed',
              guard_status = 'fallback',
              guard_violations_jsonb = $3::jsonb
          WHERE id = $1::uuid AND save_id = $2::uuid AND status = 'in_progress'
        `,
        [turnId, saveId, JSON.stringify([{ code: "TURN_FAILED", detail: reason }])]
      );
      return (res.rowCount ?? 0) > 0;
    },

    async listTurnsAfterSeq(params: {
      saveId: string;
      userId: string;
      afterSeq?: number;
      agentKey?: string;
      limit?: number;
    }): Promise<InvestigationTurnDto[]> {
      const ownerCheck = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM game_saves WHERE id = $1::uuid`,
        [params.saveId]
      );
      const owner = ownerCheck.rows[0];
      if (!owner) {
        throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
      }
      if (owner.user_id !== params.userId) {
        throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
      }

      const values: unknown[] = [params.saveId, params.afterSeq ?? 0];
      const filters = [`save_id = $1::uuid`, `status = 'completed'`, `seq_no > $2`];
      if (params.agentKey) {
        values.push(params.agentKey);
        filters.push(`agent_key = $${values.length}`);
      }
      const limit = Math.min(Math.max(params.limit ?? 200, 1), 500);
      values.push(limit);

      const res = await pool.query<RawTurnDbRow>(
        `
          SELECT *
          FROM investigation_turns
          WHERE ${filters.join(" AND ")}
          ORDER BY seq_no ASC
          LIMIT $${values.length}
        `,
        values
      );
      return res.rows.map(mapTurnRow);
    },

    /**
     * Fetches sanitized completed history for one agent in chronological order (oldest first).
     */
    async getRecentAgentHistory(
      saveId: string,
      agentKey: string,
      maxTurns = 12
    ): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
      const res = await pool.query<{ user_message: string; assistant_reply: string }>(
        `
          SELECT user_message, assistant_reply
          FROM (
            SELECT seq_no, user_message, assistant_reply
            FROM investigation_turns
            WHERE save_id = $1::uuid
              AND agent_key = $2
              AND status = 'completed'
            ORDER BY seq_no DESC
            LIMIT $3
          ) recent
          ORDER BY seq_no ASC
        `,
        [saveId, agentKey, maxTurns]
      );

      const history: Array<{ role: "user" | "assistant"; content: string }> = [];
      for (const row of res.rows) {
        history.push({ role: "user", content: row.user_message });
        if (row.assistant_reply.trim().length > 0) {
          history.push({ role: "assistant", content: row.assistant_reply });
        }
      }
      return history;
    },

    async getCompletedTurnById(
      saveId: string,
      turnId: string
    ): Promise<InvestigationTurnDto | null> {
      const res = await pool.query<RawTurnDbRow>(
        `
          SELECT *
          FROM investigation_turns
          WHERE id = $1::uuid AND save_id = $2::uuid AND status = 'completed'
        `,
        [turnId, saveId]
      );
      const row = res.rows[0];
      return row ? mapTurnRow(row) : null;
    }
  };
}

export type TurnsRepo = ReturnType<typeof createTurnsRepo>;
