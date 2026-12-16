import type { Pool } from "pg";
import type {
  AccusationStateDto,
  CasePackageV2,
  CaseRecapDto
} from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import { withTransaction } from "../pool";

export type AttemptVerdict = "correct" | "partial" | "wrong";
export type GradingMode = "deterministic" | "llm_rubric" | "hybrid";

export interface AccusationAttemptRow {
  id: string;
  saveId: string;
  caseVersionId: string;
  attemptNo: number;
  questionKey: string;
  idempotencyKey: string;
  submittedAnswer: string;
  verdict: AttemptVerdict;
  score: number;
  gradingMode: GradingMode;
  feedback: string;
  solvedCase: boolean;
  recapSnapshot: CaseRecapDto | null;
  createdAt: string;
}

export interface RecordAccusationAttemptInput {
  saveId: string;
  userId: string;
  caseVersionId: string;
  questionKey: string;
  idempotencyKey: string;
  submittedAnswer: string;
  verdict: AttemptVerdict;
  score: number;
  gradingMode: GradingMode;
  feedback: string;
  solvedCase: boolean;
  recapSnapshot?: CaseRecapDto | null;
  expectedStateVersion?: number;
  requestId?: string;
}

export interface RecordAccusationAttemptResult {
  attempt: AccusationAttemptRow;
  replayed: boolean;
  stateVersion: number;
  solvedAt: string | null;
}

interface RawAttemptDbRow {
  id: string;
  save_id: string;
  case_version_id: string;
  attempt_no: number;
  question_key: string;
  idempotency_key: string;
  submitted_answer: string;
  verdict: AttemptVerdict;
  score: string | number;
  grading_mode: GradingMode;
  feedback: string;
  solved_case: boolean;
  recap_snapshot_jsonb: CaseRecapDto | null;
  created_at: Date;
}

function mapAttemptRow(row: RawAttemptDbRow): AccusationAttemptRow {
  return {
    id: row.id,
    saveId: row.save_id,
    caseVersionId: row.case_version_id,
    attemptNo: row.attempt_no,
    questionKey: row.question_key,
    idempotencyKey: row.idempotency_key,
    submittedAnswer: row.submitted_answer,
    verdict: row.verdict,
    score: Number(row.score),
    gradingMode: row.grading_mode,
    feedback: row.feedback,
    solvedCase: row.solved_case,
    recapSnapshot: row.recap_snapshot_jsonb,
    createdAt: row.created_at.toISOString()
  };
}

export function createAccusationsRepo(pool: Pool) {
  return {
    async listAttempts(saveId: string, userId: string): Promise<AccusationAttemptRow[]> {
      const ownerRes = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM game_saves WHERE id = $1::uuid`,
        [saveId]
      );
      const owner = ownerRes.rows[0];
      if (!owner) throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
      if (owner.user_id !== userId) {
        throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
      }

      const res = await pool.query<RawAttemptDbRow>(
        `SELECT * FROM accusation_attempts WHERE save_id = $1::uuid ORDER BY attempt_no ASC, created_at ASC`,
        [saveId]
      );
      return res.rows.map(mapAttemptRow);
    },

    async getState(params: {
      saveId: string;
      userId: string;
      casePkg: CasePackageV2;
    }): Promise<AccusationStateDto> {
      const saveRes = await pool.query<{
        id: string;
        user_id: string;
        status: string;
        solved_at: Date | null;
      }>(`SELECT id, user_id, status, solved_at FROM game_saves WHERE id = $1::uuid`, [
        params.saveId
      ]);
      const save = saveRes.rows[0];
      if (!save) throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
      if (save.user_id !== params.userId) {
        throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
      }

      const questions = [...params.casePkg.accusationQuestions].sort(
        (a, b) => a.sortOrder - b.sortOrder
      );
      if (questions.length === 0) {
        throw new AppError(
          "CASE_INVALID_ACCUSATION_CONFIG",
          422,
          "Case has no accusation questions configured"
        );
      }

      const attemptsRes = await pool.query<{ verdict: AttemptVerdict; solved_case: boolean }>(
        `SELECT verdict, solved_case FROM accusation_attempts WHERE save_id = $1::uuid ORDER BY attempt_no ASC`,
        [params.saveId]
      );
      const attempts = attemptsRes.rows;

      if (save.status === "solved") {
        return {
          saveId: save.id,
          caseTitle: params.casePkg.manifest.title,
          status: "solved",
          totalQuestions: questions.length,
          currentQuestionIndex: questions.length - 1,
          currentQuestion: null,
          attemptsCount: attempts.length,
          solvedAt: save.solved_at ? save.solved_at.toISOString() : null
        };
      }

      let currentIndex = 0;
      for (const att of attempts) {
        if (att.verdict === "correct") {
          currentIndex = Math.min(currentIndex + 1, questions.length - 1);
        } else if (att.verdict === "wrong") {
          currentIndex = 0;
        }
      }

      const currentQ = questions[currentIndex]!;
      return {
        saveId: save.id,
        caseTitle: params.casePkg.manifest.title,
        status: attempts.length === 0 ? "ready" : "in_progress",
        totalQuestions: questions.length,
        currentQuestionIndex: currentIndex,
        currentQuestion: {
          key: currentQ.key,
          index: currentIndex,
          prompt: currentQ.prompt
        },
        attemptsCount: attempts.length,
        solvedAt: null
      };
    },

    async recordAttempt(
      input: RecordAccusationAttemptInput
    ): Promise<RecordAccusationAttemptResult> {
      return withTransaction(pool, async (client) => {
        const saveRes = await client.query<{
          id: string;
          user_id: string;
          status: string;
          state_version: number;
          solved_at: Date | null;
        }>(
          `SELECT id, user_id, status, state_version, solved_at FROM game_saves WHERE id = $1::uuid FOR UPDATE`,
          [input.saveId]
        );
        const save = saveRes.rows[0];
        if (!save) throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
        if (save.user_id !== input.userId) {
          throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
        }

        const existingRes = await client.query<RawAttemptDbRow>(
          `SELECT * FROM accusation_attempts WHERE save_id = $1::uuid AND idempotency_key = $2`,
          [input.saveId, input.idempotencyKey]
        );
        if (existingRes.rows[0]) {
          return {
            attempt: mapAttemptRow(existingRes.rows[0]),
            replayed: true,
            stateVersion: save.state_version,
            solvedAt: save.solved_at ? save.solved_at.toISOString() : null
          };
        }

        if (save.status === "solved") {
          throw new AppError("SAVE_ALREADY_SOLVED", 409, "This save has already solved the case");
        }
        if (
          input.expectedStateVersion !== undefined &&
          save.state_version !== input.expectedStateVersion
        ) {
          throw new AppError("VERSION_CONFLICT", 409, "Save state version conflict", {
            details: { currentStateVersion: save.state_version }
          });
        }

        const nextNoRes = await client.query<{ next_no: number }>(
          `SELECT COALESCE(MAX(attempt_no), 0) + 1 AS next_no FROM accusation_attempts WHERE save_id = $1::uuid`,
          [input.saveId]
        );
        const attemptNo = Number(nextNoRes.rows[0]?.next_no ?? 1);

        const insertRes = await client.query<RawAttemptDbRow>(
          `
            INSERT INTO accusation_attempts (
              save_id,
              case_version_id,
              attempt_no,
              question_key,
              idempotency_key,
              submitted_answer,
              verdict,
              score,
              grading_mode,
              feedback,
              solved_case,
              recap_snapshot_jsonb
            )
            VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
            RETURNING *
          `,
          [
            input.saveId,
            input.caseVersionId,
            attemptNo,
            input.questionKey,
            input.idempotencyKey,
            input.submittedAnswer,
            input.verdict,
            input.score,
            input.gradingMode,
            input.feedback,
            input.solvedCase,
            input.recapSnapshot ? JSON.stringify(input.recapSnapshot) : null
          ]
        );
        const inserted = insertRes.rows[0];
        if (!inserted) {
          throw new Error("Failed to insert accusation_attempts row");
        }

        let nextStateVersion = save.state_version;
        let solvedAt: string | null = null;

        if (input.solvedCase) {
          const solvedRes = await client.query<{ state_version: number; solved_at: Date }>(
            `
              UPDATE game_saves
              SET status = 'solved',
                  solved_at = now(),
                  state_version = state_version + 1,
                  last_played_at = now(),
                  updated_at = now()
              WHERE id = $1::uuid
              RETURNING state_version, solved_at
            `,
            [input.saveId]
          );
          nextStateVersion = solvedRes.rows[0]?.state_version ?? save.state_version + 1;
          solvedAt = solvedRes.rows[0]?.solved_at.toISOString() ?? new Date().toISOString();

          await client.query(
            `
              INSERT INTO audit_events (actor_user_id, event_type, entity_type, entity_id, request_id, payload_jsonb)
              VALUES ($1::uuid, 'case.solved', 'game_save', $2::uuid, $3, $4::jsonb)
            `,
            [
              input.userId,
              input.saveId,
              input.requestId ?? null,
              JSON.stringify({ attemptId: inserted.id, attemptNo })
            ]
          );
        }

        return {
          attempt: mapAttemptRow(inserted),
          replayed: false,
          stateVersion: nextStateVersion,
          solvedAt
        };
      });
    },

    async getSavedRecap(saveId: string, userId: string): Promise<CaseRecapDto | null> {
      const saveRes = await pool.query<{ user_id: string; status: string }>(
        `SELECT user_id, status FROM game_saves WHERE id = $1::uuid`,
        [saveId]
      );
      const save = saveRes.rows[0];
      if (!save) throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
      if (save.user_id !== userId) {
        throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
      }
      if (save.status !== "solved") {
        throw new AppError("CASE_NOT_SOLVED_YET", 403, "Case has not been solved yet");
      }

      const res = await pool.query<{ recap_snapshot_jsonb: CaseRecapDto | null }>(
        `
          SELECT recap_snapshot_jsonb
          FROM accusation_attempts
          WHERE save_id = $1::uuid AND solved_case = true AND recap_snapshot_jsonb IS NOT NULL
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [saveId]
      );
      return res.rows[0]?.recap_snapshot_jsonb ?? null;
    }
  };
}

export type AccusationsRepo = ReturnType<typeof createAccusationsRepo>;
