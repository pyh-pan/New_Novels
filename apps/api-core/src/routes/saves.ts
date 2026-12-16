import { Hono } from "hono";
import {
  createSaveRequestSchema,
  inspectSceneRequestSchema,
  patchSaveRequestSchema,
  type InspectSceneResponse,
  type SaveHintsResponse
} from "@new-novels/contracts";
import {
  computeNonSpoilerHints,
  createInitialPlayerState,
  evaluateSceneInspect
} from "@new-novels/domain";
import { AppError } from "@new-novels/ports";
import { insertDiscoveriesInTx, withTransaction } from "../db/index";
import {
  assertUuid,
  okJson,
  optionalIdempotencyKey,
  parseIfMatchVersion,
  requirePrincipal,
  type ApiEnv
} from "../middleware/types";
import { buildPlayerProgressState } from "../services/turn-engine";

export function createSavesRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const caseId = c.req.query("caseId") || undefined;
    const list = await repos.saves.listByUser(principal.userId, caseId);
    return okJson(c, list, 200);
  });

  routes.post("/", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const pool = c.get("pool");
    const rawBody = await c.req.json().catch(() => null);
    const body = createSaveRequestSchema.parse(rawBody);
    const idempotencyKey = optionalIdempotencyKey(c);

    const { save, created } = await repos.saves.createOrResumeSave({
      userId: principal.userId,
      caseIdOrSlug: body.caseId,
      slotMode: body.slotMode,
      idempotencyKey
    });

    const casePkg = await repos.cases.getCaseVersionPackage(save.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }

    // Seed initial public facts, story clues, and any initial contradictions for brand-new saves
    if (created) {
      const initial = createInitialPlayerState(casePkg);
      const seedItems: Parameters<typeof insertDiscoveriesInTx>[2] = [];
      for (const fk of initial.discoveredFactKeys) {
        seedItems.push({
          discoveryType: "fact",
          entityKey: fk,
          discoveredVia: "opening_seed"
        });
      }
      for (const ck of initial.discoveredClueKeys) {
        seedItems.push({
          discoveryType: "clue",
          entityKey: ck,
          discoveredVia: "opening_seed"
        });
      }
      for (const ctrk of initial.discoveredContradictionKeys) {
        seedItems.push({
          discoveryType: "contradiction",
          entityKey: ctrk,
          discoveredVia: "opening_seed"
        });
      }
      if (seedItems.length > 0) {
        await withTransaction(pool, async (client) => {
          await insertDiscoveriesInTx(client, save.id, seedItems);
        });
      }
    }

    const snapshot = await repos.saves.getSaveSnapshot(save.id, principal.userId, casePkg);
    c.header("ETag", `"v${snapshot.stateVersion}"`);
    return okJson(c, snapshot, created ? 201 : 200);
  });

  routes.get("/:saveId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const saveRow = await repos.saves.getSaveRow(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(saveRow.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }
    const snapshot = await repos.saves.getSaveSnapshot(saveId, principal.userId, casePkg);
    c.header("ETag", `"v${snapshot.stateVersion}"`);
    return okJson(c, snapshot, 200);
  });

  routes.patch("/:saveId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const expectedStateVersion = parseIfMatchVersion(c, "v");
    const rawBody = await c.req.json().catch(() => null);
    const body = patchSaveRequestSchema.parse(rawBody);

    const saveRow = await repos.saves.getSaveRow(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(saveRow.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }

    const snapshot = await repos.saves.patchSave({
      saveId,
      userId: principal.userId,
      currentChapterKey: body.currentChapterKey,
      status: body.status,
      expectedStateVersion,
      casePkg
    });
    c.header("ETag", `"v${snapshot.stateVersion}"`);
    return okJson(c, snapshot, 200);
  });

  routes.delete("/:saveId", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const deleted = await repos.saves.deleteSave(saveId, principal.userId);
    if (!deleted) {
      throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
    }
    return c.body(null, 204);
  });

  routes.get("/:saveId/hints", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const authState = await repos.saves.getSaveAuthoritativeState(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(authState.save.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }

    const playerState = buildPlayerProgressState(authState, casePkg);
    const hints = computeNonSpoilerHints(casePkg, playerState);

    const sortedActs = [...casePkg.acts].sort((a, b) => a.sortOrder - b.sortOrder);
    const foundActIndex = sortedActs.findIndex((a) => a.key === playerState.currentActKey);
    const currentActIndex = foundActIndex >= 0 ? foundActIndex : 0;
    const totalActs = Math.max(1, sortedActs.length);

    const unlockedActSet = new Set([...playerState.unlockedActKeys, playerState.currentActKey]);
    const hasRemainingOutgoingGate = casePkg.actGates.some(
      (g) => g.fromActKey === playerState.currentActKey && !unlockedActSet.has(g.toActKey)
    );
    const discoveredClues = new Set(playerState.discoveredClueKeys);
    const discoveredFacts = new Set(playerState.discoveredFactKeys);
    const discoveredContradictions = new Set(playerState.discoveredContradictionKeys);
    const allDecisiveFound = casePkg.truth.decisiveEvidenceKeys.every(
      (k) => discoveredClues.has(k) || discoveredFacts.has(k) || discoveredContradictions.has(k)
    );
    const readyForAccusation =
      authState.save.status === "solved" || (!hasRemainingOutgoingGate && allDecisiveFound);

    const payload: SaveHintsResponse = {
      hints,
      currentActKey: playerState.currentActKey,
      currentActIndex,
      totalActs,
      readyForAccusation
    };
    return okJson(c, payload, 200);
  });

  routes.post("/:saveId/scenes/:sceneKey/inspect", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const sceneKey = c.req.param("sceneKey");
    const expectedStateVersion = parseIfMatchVersion(c, "v");
    const rawBody = await c.req.json().catch(() => null);
    const body = inspectSceneRequestSchema.parse(rawBody);

    const authState = await repos.saves.getSaveAuthoritativeState(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(authState.save.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }

    const scene = casePkg.scenes.find((s) => s.key === sceneKey);
    if (!scene) {
      throw new AppError("INVALID_REQUEST", 404, `Scene "${sceneKey}" not found`);
    }

    const playerState = buildPlayerProgressState(authState, casePkg);
    if (!playerState.unlockedActKeys.includes(scene.actKey)) {
      throw new AppError("FORBIDDEN", 403, `Scene "${sceneKey}" is not unlocked yet`);
    }

    const obj = scene.interactableObjects.find(
      (o) => o.id === body.objectId || o.name === body.objectId
    );
    if (!obj) {
      throw new AppError(
        "INVALID_REQUEST",
        400,
        `Object "${body.objectId}" not found in scene "${sceneKey}"`
      );
    }

    const evalRes = evaluateSceneInspect({
      casePkg,
      sceneKey: scene.key,
      objectId: obj.id,
      state: playerState
    });

    const commitRes = await repos.saves.recordDiscoveriesAndUpdateSave({
      saveId,
      userId: principal.userId,
      discoveredVia: "scene_inspect",
      clueKeys: evalRes.addedClues.map((cl) => cl.key),
      factKeys: evalRes.addedFacts.map((f) => f.key),
      contradictionKeys: evalRes.addedContradictions.map((ct) => ct.key),
      sceneInteractionKeys: [evalRes.sceneInteractionKey],
      unlockedActKeys: evalRes.actUnlocked ? [evalRes.actUnlocked.toActKey] : [],
      unlockedChapterKeys: evalRes.actUnlocked?.unlockedChapterKeys ?? [],
      nextActKey: evalRes.actUnlocked?.toActKey ?? null,
      expectedStateVersion,
      totalCluesCount: casePkg.clues.length
    });

    c.header("ETag", `"v${commitRes.stateVersion}"`);
    const payload: InspectSceneResponse = {
      sceneKey: evalRes.sceneKey,
      objectId: evalRes.objectId,
      objectName: evalRes.objectName,
      description: evalRes.description,
      alreadyInspected: evalRes.alreadyInspected,
      stateVersion: commitRes.stateVersion,
      addedClues: evalRes.addedClues,
      addedFacts: evalRes.addedFacts,
      addedContradictions: evalRes.addedContradictions,
      actUnlocked: evalRes.actUnlocked
    };
    return okJson(c, payload, 200);
  });

  return routes;
}
