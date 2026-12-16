import { Hono } from "hono";
import { caseVisibilitySchema } from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import {
  assertUuid,
  etagMatches,
  okJson,
  requirePrincipal,
  type ApiEnv
} from "../middleware/types";

export function createCasesRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/cases", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");

    const rawVis = c.req.query("visibility");
    let visibility: "bundled" | "private" | "unlisted" | "public" | undefined;
    if (rawVis) {
      const parsedVis = caseVisibilitySchema.safeParse(rawVis);
      if (!parsedVis.success) {
        throw new AppError("INVALID_REQUEST", 400, "Invalid visibility filter");
      }
      visibility = parsedVis.data;
    }

    const q = c.req.query("q");
    const list = await repos.cases.listShelf({
      userId: principal.userId,
      visibility,
      q: q || undefined
    });
    return okJson(c, list, 200);
  });

  routes.get("/cases/:caseId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const caseIdOrSlug = c.req.param("caseId");

    const found = await repos.cases.getCaseByIdOrSlug(caseIdOrSlug, principal.userId);
    if (!found || !found.publishedVersionId) {
      throw new AppError("CASE_NOT_FOUND", 404, "Published case not found");
    }

    const versionMeta = await repos.cases.getCaseVersionMeta(found.publishedVersionId);
    if (!versionMeta) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version not found");
    }

    const saves = await repos.saves.listByUser(principal.userId, found.id);
    const myActiveSave =
      saves.find((s) => s.status === "active") ??
      saves.find((s) => s.status === "solved") ??
      null;

    return okJson(
      c,
      {
        caseId: found.id,
        slug: found.slug,
        title: found.title,
        subtitle: found.subtitle,
        synopsis: found.synopsis,
        sourceTitle: found.sourceTitle,
        sourceAuthor: found.sourceAuthor,
        visibility: found.visibility,
        rightsStatus: found.rightsStatus,
        tags: found.tags,
        publishedVersionId: found.publishedVersionId,
        versionNo: versionMeta.versionNo,
        coverBlobId: found.coverBlobId,
        stats: versionMeta.stats,
        myActiveSave
      },
      200
    );
  });

  routes.get("/case-versions/:versionId/bundle", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const versionId = assertUuid(c.req.param("versionId"), "versionId");

    const meta = await repos.cases.getCaseVersionMeta(versionId);
    if (!meta) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version not found");
    }
    if (meta.visibility === "private" && meta.ownerUserId !== principal.userId) {
      throw new AppError("FORBIDDEN", 403, "You do not have access to this private case version");
    }

    const etag = `"case-${meta.contentHash}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, max-age=31536000, immutable");

    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    const bundle = await repos.cases.getPublicCaseVersionBundle(versionId);
    if (!bundle) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version bundle not found");
    }
    return okJson(c, bundle, 200);
  });

  routes.get("/case-versions/:versionId/chapters/:chapterKey", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const versionId = assertUuid(c.req.param("versionId"), "versionId");
    const chapterKey = c.req.param("chapterKey");
    const saveId = c.req.query("saveId");

    const meta = await repos.cases.getCaseVersionMeta(versionId);
    if (!meta) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version not found");
    }
    if (meta.visibility === "private" && meta.ownerUserId !== principal.userId) {
      throw new AppError("FORBIDDEN", 403, "You do not have access to this private case version");
    }

    const lookup = await repos.cases.getPublicChapter(versionId, chapterKey);
    if (!lookup) {
      throw new AppError("CASE_NOT_FOUND", 404, `Chapter "${chapterKey}" not found`);
    }

    if (!lookup.availableFromStart) {
      if (!saveId) {
        throw new AppError(
          "CHAPTER_LOCKED",
          403,
          "This chapter is locked and requires an unlocked saveId"
        );
      }
      assertUuid(saveId, "saveId");
      const authState = await repos.saves.getSaveAuthoritativeState(saveId, principal.userId);
      if (authState.save.caseVersionId !== versionId) {
        throw new AppError(
          "FORBIDDEN",
          403,
          "Save does not belong to this case version"
        );
      }
      const isUnlocked =
        authState.unlockedChapterKeys.has(chapterKey) ||
        (lookup.unlockActKey !== null &&
          (authState.unlockedActKeys.has(lookup.unlockActKey) ||
            authState.save.currentActKey === lookup.unlockActKey));
      if (!isUnlocked) {
        throw new AppError(
          "CHAPTER_LOCKED",
          403,
          `Chapter "${chapterKey}" has not been unlocked in this save yet`
        );
      }
    }

    const etag = `"ch-${meta.contentHash}-${chapterKey}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, max-age=31536000, immutable");
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    return okJson(c, lookup.chapter, 200);
  });

  return routes;
}
