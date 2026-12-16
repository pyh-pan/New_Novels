import type { Pool } from "pg";
import type {
  AnchorRef,
  HighlightColor,
  NoteTag,
  PlayerNoteDto,
  TextHighlightDto
} from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import { withTransaction } from "../pool";

interface RawNoteJoinDbRow {
  id: string;
  save_id: string;
  tag: NoteTag;
  body: string;
  source_label: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  highlight_id: string | null;
  target_type: "chapter" | "turn" | null;
  target_id: string | null;
  paragraph_index: number | null;
  char_start: number | null;
  char_end: number | null;
  quote_text: string | null;
  quote_sha256: string | null;
  prefix_context: string | null;
  suffix_context: string | null;
}

interface RawHighlightDbRow {
  id: string;
  save_id: string;
  note_id: string | null;
  target_type: "chapter" | "turn";
  target_id: string;
  paragraph_index: number;
  char_start: number;
  char_end: number;
  quote_text: string;
  quote_sha256: string;
  prefix_context: string;
  suffix_context: string;
  color: HighlightColor;
  version: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

function mapNoteRow(row: RawNoteJoinDbRow): PlayerNoteDto {
  const anchor: AnchorRef | null =
    row.highlight_id &&
    row.target_type &&
    row.target_id &&
    row.paragraph_index !== null &&
    row.char_start !== null &&
    row.char_end !== null &&
    row.quote_text &&
    row.quote_sha256
      ? {
          targetType: row.target_type,
          targetId: row.target_id,
          paragraphIndex: row.paragraph_index,
          charStart: row.char_start,
          charEnd: row.char_end,
          quoteText: row.quote_text,
          quoteSha256: row.quote_sha256,
          prefixContext: row.prefix_context ?? "",
          suffixContext: row.suffix_context ?? ""
        }
      : null;

  return {
    noteId: row.id,
    saveId: row.save_id,
    tag: row.tag,
    body: row.body,
    sourceLabel: row.source_label,
    version: row.version,
    anchor,
    highlightId: row.highlight_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null
  };
}

function mapHighlightRow(row: RawHighlightDbRow): TextHighlightDto {
  return {
    highlightId: row.id,
    saveId: row.save_id,
    noteId: row.note_id,
    anchor: {
      targetType: row.target_type,
      targetId: row.target_id,
      paragraphIndex: row.paragraph_index,
      charStart: row.char_start,
      charEnd: row.char_end,
      quoteText: row.quote_text,
      quoteSha256: row.quote_sha256,
      prefixContext: row.prefix_context ?? "",
      suffixContext: row.suffix_context ?? ""
    },
    color: row.color,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null
  };
}

export function createNotesRepo(pool: Pool) {
  async function assertSaveOwnership(saveId: string, userId: string): Promise<void> {
    const res = await pool.query<{ user_id: string }>(
      `SELECT user_id FROM game_saves WHERE id = $1::uuid`,
      [saveId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
    }
    if (row.user_id !== userId) {
      throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
    }
  }

  return {
    async listNotes(params: {
      saveId: string;
      userId: string;
      updatedAfter?: string;
      includeDeleted?: boolean;
    }): Promise<PlayerNoteDto[]> {
      await assertSaveOwnership(params.saveId, params.userId);

      const values: unknown[] = [params.saveId];
      const filters = [`pn.save_id = $1::uuid`];
      if (!params.includeDeleted) {
        filters.push(`pn.deleted_at IS NULL`);
      }
      if (params.updatedAfter) {
        values.push(params.updatedAfter);
        filters.push(`pn.updated_at > $${values.length}::timestamptz`);
      }

      const orderBy = params.updatedAfter
        ? `pn.updated_at ASC`
        : `pn.updated_at DESC, pn.created_at DESC`;

      const res = await pool.query<RawNoteJoinDbRow>(
        `
          SELECT
            pn.id,
            pn.save_id,
            pn.tag,
            pn.body,
            pn.source_label,
            pn.version,
            pn.created_at,
            pn.updated_at,
            pn.deleted_at,
            hl.id AS highlight_id,
            hl.target_type,
            hl.target_id,
            hl.paragraph_index,
            hl.char_start,
            hl.char_end,
            hl.quote_text,
            hl.quote_sha256,
            hl.prefix_context,
            hl.suffix_context
          FROM player_notes pn
          LEFT JOIN LATERAL (
            SELECT *
            FROM text_highlights th
            WHERE th.note_id = pn.id
            ORDER BY th.created_at ASC
            LIMIT 1
          ) hl ON true
          WHERE ${filters.join(" AND ")}
          ORDER BY ${orderBy}
        `,
        values
      );
      return res.rows.map(mapNoteRow);
    },

    async listHighlights(params: {
      saveId: string;
      userId: string;
      updatedAfter?: string;
      includeDeleted?: boolean;
    }): Promise<TextHighlightDto[]> {
      await assertSaveOwnership(params.saveId, params.userId);

      const values: unknown[] = [params.saveId];
      const filters = [`save_id = $1::uuid`];
      if (!params.includeDeleted) {
        filters.push(`deleted_at IS NULL`);
      }
      if (params.updatedAfter) {
        values.push(params.updatedAfter);
        filters.push(`updated_at > $${values.length}::timestamptz`);
      }

      const res = await pool.query<RawHighlightDbRow>(
        `
          SELECT *
          FROM text_highlights
          WHERE ${filters.join(" AND ")}
          ORDER BY created_at ASC
        `,
        values
      );
      return res.rows.map(mapHighlightRow);
    },

    async createHighlight(params: {
      saveId: string;
      userId: string;
      anchor: AnchorRef;
      color: HighlightColor;
      noteId?: string | null;
    }): Promise<TextHighlightDto> {
      await assertSaveOwnership(params.saveId, params.userId);

      if (params.noteId) {
        const noteRes = await pool.query<{ id: string }>(
          `
            SELECT id
            FROM player_notes
            WHERE id = $1::uuid AND save_id = $2::uuid AND deleted_at IS NULL
          `,
          [params.noteId, params.saveId]
        );
        if (!noteRes.rows[0]) {
          throw new AppError("NOTE_NOT_FOUND", 404, "Note not found for this save");
        }
      }

      const hlRes = await pool.query<RawHighlightDbRow>(
        `
          INSERT INTO text_highlights (
            save_id,
            note_id,
            target_type,
            target_id,
            paragraph_index,
            char_start,
            char_end,
            quote_text,
            quote_sha256,
            prefix_context,
            suffix_context,
            color
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          RETURNING *
        `,
        [
          params.saveId,
          params.noteId ?? null,
          params.anchor.targetType,
          params.anchor.targetId,
          params.anchor.paragraphIndex,
          params.anchor.charStart,
          params.anchor.charEnd,
          params.anchor.quoteText,
          params.anchor.quoteSha256,
          params.anchor.prefixContext ?? "",
          params.anchor.suffixContext ?? "",
          params.color
        ]
      );
      const inserted = hlRes.rows[0];
      if (!inserted) {
        throw new Error("Failed to insert text_highlights row");
      }
      return mapHighlightRow(inserted);
    },

    async createNote(params: {
      saveId: string;
      userId: string;
      tag: NoteTag;
      body: string;
      sourceLabel: string;
      anchor?: AnchorRef;
      highlightColor?: HighlightColor;
      idempotencyKey?: string;
    }): Promise<{ note: PlayerNoteDto; highlight: TextHighlightDto | null }> {
      await assertSaveOwnership(params.saveId, params.userId);

      return withTransaction(pool, async (client) => {
        if (params.idempotencyKey) {
          const existing = await client.query<RawNoteJoinDbRow>(
            `
              SELECT
                pn.id,
                pn.save_id,
                pn.tag,
                pn.body,
                pn.source_label,
                pn.version,
                pn.created_at,
                pn.updated_at,
                pn.deleted_at,
                hl.id AS highlight_id,
                hl.target_type,
                hl.target_id,
                hl.paragraph_index,
                hl.char_start,
                hl.char_end,
                hl.quote_text,
                hl.quote_sha256,
                hl.prefix_context,
                hl.suffix_context
              FROM player_notes pn
              LEFT JOIN LATERAL (
                SELECT * FROM text_highlights th WHERE th.note_id = pn.id ORDER BY th.created_at ASC LIMIT 1
              ) hl ON true
              WHERE pn.save_id = $1::uuid AND pn.idempotency_key = $2
            `,
            [params.saveId, params.idempotencyKey]
          );
          if (existing.rows[0]) {
            const note = mapNoteRow(existing.rows[0]);
            let highlight: TextHighlightDto | null = null;
            if (existing.rows[0].highlight_id) {
              const hlRes = await client.query<RawHighlightDbRow>(
                `SELECT * FROM text_highlights WHERE id = $1::uuid`,
                [existing.rows[0].highlight_id]
              );
              if (hlRes.rows[0]) highlight = mapHighlightRow(hlRes.rows[0]);
            }
            return { note, highlight };
          }
        }

        const noteRes = await client.query<{
          id: string;
          save_id: string;
          tag: NoteTag;
          body: string;
          source_label: string;
          version: number;
          created_at: Date;
          updated_at: Date;
          deleted_at: Date | null;
        }>(
          `
            INSERT INTO player_notes (save_id, tag, body, source_label, idempotency_key)
            VALUES ($1::uuid, $2, $3, $4, $5)
            RETURNING id, save_id, tag, body, source_label, version, created_at, updated_at, deleted_at
          `,
          [
            params.saveId,
            params.tag,
            params.body,
            params.sourceLabel,
            params.idempotencyKey ?? null
          ]
        );
        const insertedNote = noteRes.rows[0];
        if (!insertedNote) {
          throw new Error("Failed to insert player_notes row");
        }

        let highlight: TextHighlightDto | null = null;
        if (params.anchor) {
          const hlRes = await client.query<RawHighlightDbRow>(
            `
              INSERT INTO text_highlights (
                save_id,
                note_id,
                target_type,
                target_id,
                paragraph_index,
                char_start,
                char_end,
                quote_text,
                quote_sha256,
                prefix_context,
                suffix_context,
                color
              )
              VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
              RETURNING *
            `,
            [
              params.saveId,
              insertedNote.id,
              params.anchor.targetType,
              params.anchor.targetId,
              params.anchor.paragraphIndex,
              params.anchor.charStart,
              params.anchor.charEnd,
              params.anchor.quoteText,
              params.anchor.quoteSha256,
              params.anchor.prefixContext ?? "",
              params.anchor.suffixContext ?? "",
              params.highlightColor ?? "amber"
            ]
          );
          if (hlRes.rows[0]) {
            highlight = mapHighlightRow(hlRes.rows[0]);
          }
        }

        const noteDto: PlayerNoteDto = {
          noteId: insertedNote.id,
          saveId: insertedNote.save_id,
          tag: insertedNote.tag,
          body: insertedNote.body,
          sourceLabel: insertedNote.source_label,
          version: insertedNote.version,
          anchor: highlight?.anchor ?? null,
          highlightId: highlight?.highlightId ?? null,
          createdAt: insertedNote.created_at.toISOString(),
          updatedAt: insertedNote.updated_at.toISOString(),
          deletedAt: null
        };

        return { note: noteDto, highlight };
      });
    },

    async patchNote(params: {
      saveId: string;
      userId: string;
      noteId: string;
      tag?: NoteTag;
      body?: string;
      expectedVersion?: number;
    }): Promise<PlayerNoteDto> {
      await assertSaveOwnership(params.saveId, params.userId);

      return withTransaction(pool, async (client) => {
        const updateRes = await client.query<{ id: string }>(
          params.expectedVersion !== undefined
            ? `
                UPDATE player_notes
                SET tag = COALESCE($3, tag),
                    body = COALESCE($4, body),
                    version = version + 1,
                    updated_at = now()
                WHERE id = $1::uuid
                  AND save_id = $2::uuid
                  AND deleted_at IS NULL
                  AND version = $5
                RETURNING id
              `
            : `
                UPDATE player_notes
                SET tag = COALESCE($3, tag),
                    body = COALESCE($4, body),
                    version = version + 1,
                    updated_at = now()
                WHERE id = $1::uuid
                  AND save_id = $2::uuid
                  AND deleted_at IS NULL
                RETURNING id
              `,
          params.expectedVersion !== undefined
            ? [
                params.noteId,
                params.saveId,
                params.tag ?? null,
                params.body ?? null,
                params.expectedVersion
              ]
            : [params.noteId, params.saveId, params.tag ?? null, params.body ?? null]
        );

        const currentRes = await client.query<RawNoteJoinDbRow>(
          `
            SELECT
              pn.id,
              pn.save_id,
              pn.tag,
              pn.body,
              pn.source_label,
              pn.version,
              pn.created_at,
              pn.updated_at,
              pn.deleted_at,
              hl.id AS highlight_id,
              hl.target_type,
              hl.target_id,
              hl.paragraph_index,
              hl.char_start,
              hl.char_end,
              hl.quote_text,
              hl.quote_sha256,
              hl.prefix_context,
              hl.suffix_context
            FROM player_notes pn
            LEFT JOIN LATERAL (
              SELECT * FROM text_highlights th WHERE th.note_id = pn.id ORDER BY th.created_at ASC LIMIT 1
            ) hl ON true
            WHERE pn.id = $1::uuid AND pn.save_id = $2::uuid
          `,
          [params.noteId, params.saveId]
        );
        const current = currentRes.rows[0];

        if (updateRes.rows.length === 0) {
          if (!current || current.deleted_at !== null) {
            throw new AppError("NOTE_NOT_FOUND", 404, "Note not found");
          }
          throw new AppError("VERSION_CONFLICT", 409, "Note version conflict", {
            details: { currentNote: mapNoteRow(current) }
          });
        }

        if (!current) {
          throw new AppError("NOTE_NOT_FOUND", 404, "Note not found");
        }
        return mapNoteRow(current);
      });
    },

    async softDeleteNote(params: {
      saveId: string;
      userId: string;
      noteId: string;
    }): Promise<boolean> {
      await assertSaveOwnership(params.saveId, params.userId);

      return withTransaction(pool, async (client) => {
        const res = await client.query(
          `
            UPDATE player_notes
            SET deleted_at = now(),
                version = version + 1,
                updated_at = now()
            WHERE id = $1::uuid AND save_id = $2::uuid AND deleted_at IS NULL
          `,
          [params.noteId, params.saveId]
        );
        if ((res.rowCount ?? 0) === 0) {
          return false;
        }
        await client.query(
          `
            UPDATE text_highlights
            SET deleted_at = now(),
                version = version + 1,
                updated_at = now()
            WHERE note_id = $1::uuid AND save_id = $2::uuid AND deleted_at IS NULL
          `,
          [params.noteId, params.saveId]
        );
        return true;
      });
    }
  };
}

export type NotesRepo = ReturnType<typeof createNotesRepo>;
