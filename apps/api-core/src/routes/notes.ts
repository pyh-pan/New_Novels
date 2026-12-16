import { Hono } from "hono";
import {
  createHighlightRequestSchema,
  createNoteRequestSchema,
  patchNoteRequestSchema,
  type AnchorRef
} from "@new-novels/contracts";
import { validateAnchor } from "@new-novels/domain";
import { AppError } from "@new-novels/ports";
import {
  assertUuid,
  okJson,
  optionalIdempotencyKey,
  parseIfMatchVersion,
  requirePrincipal,
  type ApiEnv
} from "../middleware/types";

export function createNotesRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  async function assertValidAnchorForSave(
    repos: ApiEnv["Variables"]["repos"],
    saveId: string,
    userId: string,
    anchor: AnchorRef
  ): Promise<void> {
    const saveRow = await repos.saves.getSaveRow(saveId, userId);
    let paragraphs;

    if (anchor.targetType === "chapter") {
      const chapterLookup = await repos.cases.getPublicChapter(
        saveRow.caseVersionId,
        anchor.targetId
      );
      if (!chapterLookup) {
        throw new AppError(
          "ANCHOR_OUT_OF_BOUNDS",
          422,
          `Anchor target chapter "${anchor.targetId}" does not exist`
        );
      }
      paragraphs = chapterLookup.chapter.paragraphs;
    } else {
      assertUuid(anchor.targetId, "anchor.targetId");
      const turn = await repos.turns.getCompletedTurnById(saveId, anchor.targetId);
      if (!turn) {
        throw new AppError(
          "ANCHOR_OUT_OF_BOUNDS",
          422,
          `Anchor target turn "${anchor.targetId}" does not exist`
        );
      }
      paragraphs = turn.assistantParagraphs;
    }

    const check = validateAnchor(paragraphs, anchor);
    if (!check.ok) {
      throw new AppError("ANCHOR_OUT_OF_BOUNDS", 422, check.reason);
    }
  }

  routes.get("/:saveId/notes", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const updatedAfter = c.req.query("updatedAfter") || undefined;
    const includeDeleted = c.req.query("includeDeleted") === "true";

    const notes = await repos.notes.listNotes({
      saveId,
      userId: principal.userId,
      updatedAfter,
      includeDeleted
    });
    return okJson(c, notes, 200);
  });

  routes.post("/:saveId/notes", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const idempotencyKey = optionalIdempotencyKey(c);

    const rawBody = await c.req.json().catch(() => null);
    const body = createNoteRequestSchema.parse(rawBody);

    // Validate cross-platform UTF-16 NFC anchor against authoritative server text before persisting
    if (body.anchor) {
      await assertValidAnchorForSave(repos, saveId, principal.userId, body.anchor);
    }

    const result = await repos.notes.createNote({
      saveId,
      userId: principal.userId,
      tag: body.tag,
      body: body.body,
      sourceLabel: body.sourceLabel,
      anchor: body.anchor,
      highlightColor: body.highlightColor,
      idempotencyKey
    });

    c.header("ETag", `"v${result.note.version}"`);
    return okJson(c, result, 201);
  });

  routes.patch("/:saveId/notes/:noteId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const noteId = assertUuid(c.req.param("noteId"), "noteId");
    const expectedVersion = parseIfMatchVersion(c, "v");

    const rawBody = await c.req.json().catch(() => null);
    const body = patchNoteRequestSchema.parse(rawBody);
    if (body.tag === undefined && body.body === undefined) {
      throw new AppError("INVALID_REQUEST", 400, "At least one of tag or body must be provided");
    }

    const updated = await repos.notes.patchNote({
      saveId,
      userId: principal.userId,
      noteId,
      tag: body.tag,
      body: body.body,
      expectedVersion
    });
    c.header("ETag", `"v${updated.version}"`);
    return okJson(c, updated, 200);
  });

  routes.delete("/:saveId/notes/:noteId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const noteId = assertUuid(c.req.param("noteId"), "noteId");

    const deleted = await repos.notes.softDeleteNote({
      saveId,
      userId: principal.userId,
      noteId
    });
    if (!deleted) {
      throw new AppError("NOTE_NOT_FOUND", 404, "Note not found");
    }
    return c.body(null, 204);
  });

  routes.get("/:saveId/highlights", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const updatedAfter = c.req.query("updatedAfter") || undefined;
    const includeDeleted = c.req.query("includeDeleted") === "true";

    const highlights = await repos.notes.listHighlights({
      saveId,
      userId: principal.userId,
      updatedAfter,
      includeDeleted
    });
    return okJson(c, highlights, 200);
  });

  routes.post("/:saveId/highlights", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const rawBody = await c.req.json().catch(() => null);
    const body = createHighlightRequestSchema.parse(rawBody);

    await assertValidAnchorForSave(repos, saveId, principal.userId, body.anchor);

    const highlight = await repos.notes.createHighlight({
      saveId,
      userId: principal.userId,
      anchor: body.anchor,
      color: body.color,
      noteId: body.noteId ?? null
    });

    c.header("ETag", `"v${highlight.version}"`);
    return okJson(c, highlight, 201);
  });

  routes.delete("/:saveId/highlights/:highlightId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const pool = c.get("pool");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const highlightId = assertUuid(c.req.param("highlightId"), "highlightId");

    await repos.saves.getSaveRow(saveId, principal.userId);
    const res = await pool.query(
      `
        UPDATE text_highlights
        SET deleted_at = now(),
            version = version + 1,
            updated_at = now()
        WHERE id = $1::uuid AND save_id = $2::uuid AND deleted_at IS NULL
      `,
      [highlightId, saveId]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new AppError("HIGHLIGHT_NOT_FOUND", 404, "Highlight not found");
    }
    return c.body(null, 204);
  });

  return routes;
}
