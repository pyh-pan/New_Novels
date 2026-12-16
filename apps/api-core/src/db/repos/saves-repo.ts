import type { Pool, PoolClient } from "pg";
import type {
  CasePackageV2,
  GameSaveSnapshot,
  Mood,
  PublicAgentCard,
  PublicSceneCard,
  SaveSummary
} from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import { withTransaction } from "../pool";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SaveStatus = "active" | "solved" | "abandoned";
export type DiscoveryType =
  | "clue"
  | "fact"
  | "contradiction"
  | "scene_interaction"
  | "act_unlocked"
  | "chapter_unlocked";
export type DiscoveredVia =
  | "opening_seed"
  | "chapter_read"
  | "agent_turn"
  | "scene_inspect"
  | "act_gate"
  | "system";

export interface GameSaveRow {
  id: string;
  userId: string;
  caseId: string;
  caseSlug: string;
  caseVersionId: string;
  slotNo: number;
  status: SaveStatus;
  currentActKey: string;
  currentChapterKey: string;
  stateVersion: number;
  lastTurnSeq: number;
  stats: Record<string, unknown>;
  startedAt: string;
  lastPlayedAt: string;
  solvedAt: string | null;
  updatedAt: string;
}

export interface AgentSessionRow {
  saveId: string;
  caseVersionId: string;
  agentKey: string;
  pressureLevel: number;
  mood: Mood;
  trustLevel: number;
  turnCount: number;
  confrontedAt: string | null;
  triggeredPressureRules: string[];
  askedTopics: string[];
  updatedAt: string;
}

export interface SaveDiscoveryRow {
  id: number;
  saveId: string;
  discoveryType: DiscoveryType;
  entityKey: string;
  discoveredVia: DiscoveredVia;
  sourceTurnId: string | null;
  metadata: Record<string, unknown>;
  discoveredAt: string;
}

export interface SaveAuthoritativeState {
  save: GameSaveRow;
  discoveries: SaveDiscoveryRow[];
  discoveredClueKeys: Set<string>;
  discoveredFactKeys: Set<string>;
  discoveredContradictionKeys: Set<string>;
  sceneInteractionKeys: Set<string>;
  unlockedActKeys: Set<string>;
  unlockedChapterKeys: Set<string>;
  agentSessions: Map<string, AgentSessionRow>;
}

interface RawGameSaveDbRow {
  id: string;
  user_id: string;
  case_id: string;
  case_slug: string;
  case_version_id: string;
  slot_no: number;
  status: SaveStatus;
  current_act_key: string;
  current_chapter_key: string;
  state_version: number;
  last_turn_seq: string | number;
  stats_jsonb: Record<string, unknown>;
  started_at: Date;
  last_played_at: Date;
  solved_at: Date | null;
  updated_at: Date;
}

interface RawAgentSessionDbRow {
  save_id: string;
  case_version_id: string;
  agent_key: string;
  pressure_level: number;
  mood: Mood;
  trust_level: number;
  turn_count: number;
  confronted_at: Date | null;
  triggered_pressure_rules: string[];
  asked_topics_jsonb: string[];
  updated_at: Date;
}

interface RawDiscoveryDbRow {
  id: string | number;
  save_id: string;
  discovery_type: DiscoveryType;
  entity_key: string;
  discovered_via: DiscoveredVia;
  source_turn_id: string | null;
  metadata_jsonb: Record<string, unknown>;
  discovered_at: Date;
}

function mapSaveRow(row: RawGameSaveDbRow): GameSaveRow {
  return {
    id: row.id,
    userId: row.user_id,
    caseId: row.case_id,
    caseSlug: row.case_slug,
    caseVersionId: row.case_version_id,
    slotNo: row.slot_no,
    status: row.status,
    currentActKey: row.current_act_key,
    currentChapterKey: row.current_chapter_key,
    stateVersion: row.state_version,
    lastTurnSeq: Number(row.last_turn_seq),
    stats: row.stats_jsonb ?? {},
    startedAt: row.started_at.toISOString(),
    lastPlayedAt: row.last_played_at.toISOString(),
    solvedAt: row.solved_at ? row.solved_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString()
  };
}

function mapSessionRow(row: RawAgentSessionDbRow): AgentSessionRow {
  return {
    saveId: row.save_id,
    caseVersionId: row.case_version_id,
    agentKey: row.agent_key,
    pressureLevel: row.pressure_level,
    mood: row.mood,
    trustLevel: row.trust_level,
    turnCount: row.turn_count,
    confrontedAt: row.confronted_at ? row.confronted_at.toISOString() : null,
    triggeredPressureRules: row.triggered_pressure_rules ?? [],
    askedTopics: Array.isArray(row.asked_topics_jsonb) ? row.asked_topics_jsonb : [],
    updatedAt: row.updated_at.toISOString()
  };
}

function mapDiscoveryRow(row: RawDiscoveryDbRow): SaveDiscoveryRow {
  return {
    id: Number(row.id),
    saveId: row.save_id,
    discoveryType: row.discovery_type,
    entityKey: row.entity_key,
    discoveredVia: row.discovered_via,
    sourceTurnId: row.source_turn_id,
    metadata: row.metadata_jsonb ?? {},
    discoveredAt: row.discovered_at.toISOString()
  };
}

export function buildSaveSnapshotFromState(
  state: SaveAuthoritativeState,
  casePkg: CasePackageV2
): GameSaveSnapshot {
  const unlockedActSet = new Set<string>(state.unlockedActKeys);
  unlockedActSet.add(casePkg.manifest.entryActKey);
  unlockedActSet.add(state.save.currentActKey);

  const unlockedChapterSet = new Set<string>(state.unlockedChapterKeys);
  for (const ch of casePkg.chapters) {
    if (ch.availableFromStart || (ch.unlockActKey && unlockedActSet.has(ch.unlockActKey))) {
      unlockedChapterSet.add(ch.key);
    }
  }

  const allowedAgentKeys = new Set<string>();
  for (const act of casePkg.acts) {
    if (unlockedActSet.has(act.key)) {
      for (const agKey of act.availableAgentKeys) {
        allowedAgentKeys.add(agKey);
      }
    }
  }

  const availableAgents: PublicAgentCard[] = casePkg.agents
    .filter((ag) => ag.type === "general" || allowedAgentKeys.has(ag.key))
    .map((ag) => {
      const session = state.agentSessions.get(ag.key);
      return {
        key: ag.key,
        type: ag.type,
        name: ag.name,
        publicRole: ag.publicRole,
        aliases: ag.aliases,
        mood: session?.mood ?? "calm"
      };
    });

  const availableScenes: PublicSceneCard[] = casePkg.scenes
    .filter((scene) => unlockedActSet.has(scene.actKey))
    .map((scene) => ({
      key: scene.key,
      actKey: scene.actKey,
      title: scene.title,
      location: scene.location,
      ambientText: scene.ambientText,
      illustrationBlobId: scene.illustrationBlobId ?? null,
      objects: scene.interactableObjects.map((obj) => {
        const inspected =
          state.sceneInteractionKeys.has(`${scene.key}:${obj.id}`) ||
          state.sceneInteractionKeys.has(`${scene.key}:${obj.name}`);
        return {
          id: obj.id,
          name: obj.name,
          inspected,
          ...(inspected ? { inspectResult: obj.inspectResult } : {})
        };
      })
    }));

  const clueByKey = new Map(casePkg.clues.map((c) => [c.key, c]));
  const factByKey = new Map(casePkg.facts.map((f) => [f.key, f]));
  const contradictionByKey = new Map(casePkg.contradictions.map((c) => [c.key, c]));

  const orderedClues = state.discoveries
    .filter((d) => d.discoveryType === "clue")
    .map((d) => clueByKey.get(d.entityKey))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({
      key: c.key,
      title: c.title,
      text: c.text,
      tag: c.tag,
      sourceLabel: c.sourceLabel
    }));

  const orderedFacts = state.discoveries
    .filter((d) => d.discoveryType === "fact")
    .map((d) => factByKey.get(d.entityKey))
    .filter((f): f is NonNullable<typeof f> => Boolean(f))
    .map((f) => ({
      key: f.key,
      text: f.text
    }));

  const orderedContradictions = state.discoveries
    .filter((d) => d.discoveryType === "contradiction")
    .map((d) => contradictionByKey.get(d.entityKey))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({
      key: c.key,
      title: c.title,
      description: c.description,
      factKeys: c.factKeys
    }));

  return {
    saveId: state.save.id,
    caseId: state.save.caseId,
    caseSlug: state.save.caseSlug,
    caseVersionId: state.save.caseVersionId,
    slotNo: state.save.slotNo,
    status: state.save.status,
    stateVersion: state.save.stateVersion,
    latestTurnSeq: state.save.lastTurnSeq,
    currentActKey: state.save.currentActKey,
    currentChapterKey: state.save.currentChapterKey,
    unlockedActKeys: casePkg.acts.filter((a) => unlockedActSet.has(a.key)).map((a) => a.key),
    unlockedChapterKeys: casePkg.chapters
      .filter((ch) => unlockedChapterSet.has(ch.key))
      .map((ch) => ch.key),
    availableAgents,
    availableScenes,
    discoveries: {
      clues: orderedClues,
      facts: orderedFacts,
      contradictions: orderedContradictions,
      sceneInteractionKeys: Array.from(state.sceneInteractionKeys)
    },
    updatedAt: state.save.updatedAt
  };
}

export async function insertDiscoveriesInTx(
  client: PoolClient,
  saveId: string,
  items: Array<{
    discoveryType: DiscoveryType;
    entityKey: string;
    discoveredVia: DiscoveredVia;
    sourceTurnId?: string | null;
    metadata?: Record<string, unknown>;
  }>
): Promise<string[]> {
  const insertedKeys: string[] = [];
  for (const item of items) {
    const res = await client.query<{ entity_key: string }>(
      `
        INSERT INTO save_discoveries (
          save_id,
          discovery_type,
          entity_key,
          discovered_via,
          source_turn_id,
          metadata_jsonb
        )
        VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6::jsonb)
        ON CONFLICT (save_id, discovery_type, entity_key) DO NOTHING
        RETURNING entity_key
      `,
      [
        saveId,
        item.discoveryType,
        item.entityKey,
        item.discoveredVia,
        item.sourceTurnId ?? null,
        JSON.stringify(item.metadata ?? {})
      ]
    );
    if (res.rows[0]) {
      insertedKeys.push(res.rows[0].entity_key);
    }
  }
  return insertedKeys;
}

export async function upsertAgentSessionInTx(
  client: PoolClient,
  params: {
    saveId: string;
    caseVersionId: string;
    agentKey: string;
    pressureLevel: number;
    mood: Mood;
    trustDelta?: number;
    incrementTurnCount?: boolean;
    confronted?: boolean;
    triggeredPressureRules: string[];
    askedTopics: string[];
  }
): Promise<AgentSessionRow> {
  const res = await client.query<RawAgentSessionDbRow>(
    `
      INSERT INTO agent_sessions (
        save_id,
        case_version_id,
        agent_key,
        pressure_level,
        mood,
        trust_level,
        turn_count,
        confronted_at,
        triggered_pressure_rules,
        asked_topics_jsonb,
        updated_at
      )
      VALUES (
        $1::uuid,
        $2::uuid,
        $3,
        $4,
        $5,
        $6,
        $7,
        CASE WHEN $8 THEN now() ELSE NULL END,
        $9,
        $10::jsonb,
        now()
      )
      ON CONFLICT (save_id, agent_key) DO UPDATE
      SET pressure_level = EXCLUDED.pressure_level,
          mood = EXCLUDED.mood,
          trust_level = agent_sessions.trust_level + $6,
          turn_count = agent_sessions.turn_count + $7,
          confronted_at = CASE
            WHEN $8 THEN COALESCE(agent_sessions.confronted_at, now())
            ELSE agent_sessions.confronted_at
          END,
          triggered_pressure_rules = EXCLUDED.triggered_pressure_rules,
          asked_topics_jsonb = EXCLUDED.asked_topics_jsonb,
          updated_at = now()
      RETURNING *
    `,
    [
      params.saveId,
      params.caseVersionId,
      params.agentKey,
      params.pressureLevel,
      params.mood,
      params.trustDelta ?? 0,
      params.incrementTurnCount ? 1 : 0,
      params.confronted ?? false,
      params.triggeredPressureRules,
      JSON.stringify(params.askedTopics)
    ]
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to upsert agent_sessions row");
  }
  return mapSessionRow(row);
}

export function createSavesRepo(pool: Pool) {
  async function getSaveRowOwned(saveId: string, userId: string): Promise<GameSaveRow> {
    const res = await pool.query<RawGameSaveDbRow>(
      `
        SELECT gs.*, c.slug AS case_slug
        FROM game_saves gs
        JOIN cases c ON c.id = gs.case_id
        WHERE gs.id = $1::uuid
      `,
      [saveId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
    }
    if (row.user_id !== userId) {
      throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
    }
    return mapSaveRow(row);
  }

  async function getSaveAuthoritativeState(
    saveId: string,
    userId: string
  ): Promise<SaveAuthoritativeState> {
    const save = await getSaveRowOwned(saveId, userId);
    const [discoveriesRes, sessionsRes] = await Promise.all([
      pool.query<RawDiscoveryDbRow>(
        `SELECT * FROM save_discoveries WHERE save_id = $1::uuid ORDER BY discovered_at ASC, id ASC`,
        [saveId]
      ),
      pool.query<RawAgentSessionDbRow>(
        `SELECT * FROM agent_sessions WHERE save_id = $1::uuid`,
        [saveId]
      )
    ]);

    const discoveries = discoveriesRes.rows.map(mapDiscoveryRow);
    const discoveredClueKeys = new Set<string>();
    const discoveredFactKeys = new Set<string>();
    const discoveredContradictionKeys = new Set<string>();
    const sceneInteractionKeys = new Set<string>();
    const unlockedActKeys = new Set<string>([save.currentActKey]);
    const unlockedChapterKeys = new Set<string>([save.currentChapterKey]);

    for (const d of discoveries) {
      switch (d.discoveryType) {
        case "clue":
          discoveredClueKeys.add(d.entityKey);
          break;
        case "fact":
          discoveredFactKeys.add(d.entityKey);
          break;
        case "contradiction":
          discoveredContradictionKeys.add(d.entityKey);
          break;
        case "scene_interaction":
          sceneInteractionKeys.add(d.entityKey);
          break;
        case "act_unlocked":
          unlockedActKeys.add(d.entityKey);
          break;
        case "chapter_unlocked":
          unlockedChapterKeys.add(d.entityKey);
          break;
      }
    }

    const agentSessions = new Map<string, AgentSessionRow>();
    for (const row of sessionsRes.rows) {
      const mapped = mapSessionRow(row);
      agentSessions.set(mapped.agentKey, mapped);
    }

    return {
      save,
      discoveries,
      discoveredClueKeys,
      discoveredFactKeys,
      discoveredContradictionKeys,
      sceneInteractionKeys,
      unlockedActKeys,
      unlockedChapterKeys,
      agentSessions
    };
  }

  return {
    async listByUser(userId: string, caseIdOrSlug?: string): Promise<SaveSummary[]> {
      const values: unknown[] = [userId];
      let caseFilter = "";
      if (caseIdOrSlug) {
        if (UUID_REGEX.test(caseIdOrSlug)) {
          values.push(caseIdOrSlug);
          caseFilter = `AND gs.case_id = $${values.length}::uuid`;
        } else {
          values.push(caseIdOrSlug);
          caseFilter = `AND c.slug = $${values.length}`;
        }
      }

      const res = await pool.query<{
        id: string;
        case_id: string;
        case_version_id: string;
        slot_no: number;
        status: SaveStatus;
        current_act_key: string;
        current_chapter_key: string;
        state_version: number;
        discovered_clues_count: number;
        total_clues_count: number;
        last_played_at: Date;
      }>(
        `
          SELECT
            gs.id,
            gs.case_id,
            gs.case_version_id,
            gs.slot_no,
            gs.status,
            gs.current_act_key,
            gs.current_chapter_key,
            gs.state_version,
            (
              SELECT COUNT(*)::int
              FROM save_discoveries sd
              WHERE sd.save_id = gs.id AND sd.discovery_type = 'clue'
            ) AS discovered_clues_count,
            COALESCE((cv.summary_stats_jsonb->>'clues')::int, 0) AS total_clues_count,
            gs.last_played_at
          FROM game_saves gs
          JOIN cases c ON c.id = gs.case_id
          JOIN case_versions cv ON cv.id = gs.case_version_id
          WHERE gs.user_id = $1::uuid ${caseFilter}
          ORDER BY gs.last_played_at DESC
        `,
        values
      );

      return res.rows.map((r) => ({
        saveId: r.id,
        caseId: r.case_id,
        caseVersionId: r.case_version_id,
        slotNo: r.slot_no,
        status: r.status,
        currentActKey: r.current_act_key,
        currentChapterKey: r.current_chapter_key,
        stateVersion: r.state_version,
        discoveredCluesCount: Number(r.discovered_clues_count ?? 0),
        totalCluesCount: Number(r.total_clues_count ?? 0),
        lastPlayedAt: r.last_played_at.toISOString()
      }));
    },

    async createOrResumeSave(params: {
      userId: string;
      caseIdOrSlug: string;
      slotMode: "resume_or_create" | "new_replay";
      idempotencyKey?: string;
    }): Promise<{ save: GameSaveRow; created: boolean }> {
      return withTransaction(pool, async (client) => {
        if (params.idempotencyKey) {
          const idemRes = await client.query<RawGameSaveDbRow>(
            `
              SELECT gs.*, c.slug AS case_slug
              FROM game_saves gs
              JOIN cases c ON c.id = gs.case_id
              WHERE gs.user_id = $1::uuid AND gs.idempotency_key = $2
            `,
            [params.userId, params.idempotencyKey]
          );
          if (idemRes.rows[0]) {
            return { save: mapSaveRow(idemRes.rows[0]), created: false };
          }
        }

        const isUuid = UUID_REGEX.test(params.caseIdOrSlug);
        const caseRes = await client.query<{
          id: string;
          slug: string;
          visibility: string;
          owner_user_id: string | null;
          published_version_id: string | null;
        }>(
          isUuid
            ? `SELECT id, slug, visibility, owner_user_id, published_version_id FROM cases WHERE id = $1::uuid AND archived_at IS NULL`
            : `SELECT id, slug, visibility, owner_user_id, published_version_id FROM cases WHERE slug = $1 AND archived_at IS NULL`,
          [params.caseIdOrSlug]
        );
        const caseRow = caseRes.rows[0];
        if (!caseRow || !caseRow.published_version_id) {
          throw new AppError("CASE_NOT_FOUND", 404, "Published case not found");
        }
        if (caseRow.visibility === "private" && caseRow.owner_user_id !== params.userId) {
          throw new AppError("FORBIDDEN", 403, "You do not have access to this private case");
        }

        if (params.slotMode === "resume_or_create") {
          const existingActive = await client.query<RawGameSaveDbRow>(
            `
              SELECT gs.*, c.slug AS case_slug
              FROM game_saves gs
              JOIN cases c ON c.id = gs.case_id
              WHERE gs.user_id = $1::uuid
                AND gs.case_id = $2::uuid
                AND gs.status = 'active'
              ORDER BY gs.last_played_at DESC
              LIMIT 1
            `,
            [params.userId, caseRow.id]
          );
          if (existingActive.rows[0]) {
            return { save: mapSaveRow(existingActive.rows[0]), created: false };
          }
        }

        const verRes = await client.query<{
          id: string;
          entry_act_key: string;
          entry_chapter_key: string;
          summary_stats_jsonb: Record<string, unknown>;
        }>(
          `SELECT id, entry_act_key, entry_chapter_key, summary_stats_jsonb FROM case_versions WHERE id = $1::uuid`,
          [caseRow.published_version_id]
        );
        const verRow = verRes.rows[0];
        if (!verRow) {
          throw new AppError("CASE_NOT_FOUND", 404, "Published case version not found");
        }

        const maxSlotRes = await client.query<{ next_slot: number }>(
          `
            SELECT COALESCE(MAX(slot_no), 0) + 1 AS next_slot
            FROM game_saves
            WHERE user_id = $1::uuid AND case_id = $2::uuid
          `,
          [params.userId, caseRow.id]
        );
        const nextSlot = Number(maxSlotRes.rows[0]?.next_slot ?? 1);

        const initialStats = {
          discoveredClues: 0,
          totalClues: Number((verRow.summary_stats_jsonb as { clues?: number })?.clues ?? 0)
        };

        const insertRes = await client.query<RawGameSaveDbRow>(
          `
            INSERT INTO game_saves (
              user_id,
              case_id,
              case_version_id,
              slot_no,
              status,
              current_act_key,
              current_chapter_key,
              idempotency_key,
              stats_jsonb
            )
            VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'active', $5, $6, $7, $8::jsonb)
            RETURNING *, $9::text AS case_slug
          `,
          [
            params.userId,
            caseRow.id,
            verRow.id,
            nextSlot,
            verRow.entry_act_key,
            verRow.entry_chapter_key,
            params.idempotencyKey ?? null,
            JSON.stringify(initialStats),
            caseRow.slug
          ]
        );
        const newSave = insertRes.rows[0];
        if (!newSave) {
          throw new Error("Failed to insert game_saves row");
        }

        const startChapters = await client.query<{ chapter_key: string }>(
          `SELECT chapter_key FROM case_chapters WHERE case_version_id = $1::uuid AND available_from_start = true`,
          [verRow.id]
        );

        const seedDiscoveries: Array<{
          discoveryType: DiscoveryType;
          entityKey: string;
          discoveredVia: DiscoveredVia;
        }> = [
          {
            discoveryType: "act_unlocked",
            entityKey: verRow.entry_act_key,
            discoveredVia: "opening_seed"
          }
        ];
        for (const ch of startChapters.rows) {
          seedDiscoveries.push({
            discoveryType: "chapter_unlocked",
            entityKey: ch.chapter_key,
            discoveredVia: "opening_seed"
          });
        }
        await insertDiscoveriesInTx(client, newSave.id, seedDiscoveries);

        return { save: mapSaveRow(newSave), created: true };
      });
    },

    getSaveRow: getSaveRowOwned,
    getSaveAuthoritativeState,

    async getSaveSnapshot(
      saveId: string,
      userId: string,
      casePkg: CasePackageV2
    ): Promise<GameSaveSnapshot> {
      const state = await getSaveAuthoritativeState(saveId, userId);
      return buildSaveSnapshotFromState(state, casePkg);
    },

    async patchSave(params: {
      saveId: string;
      userId: string;
      currentChapterKey?: string;
      status?: "active" | "abandoned";
      expectedStateVersion?: number;
      casePkg: CasePackageV2;
    }): Promise<GameSaveSnapshot> {
      const state = await getSaveAuthoritativeState(params.saveId, params.userId);

      if (params.currentChapterKey) {
        const snapshot = buildSaveSnapshotFromState(state, params.casePkg);
        if (!snapshot.unlockedChapterKeys.includes(params.currentChapterKey)) {
          throw new AppError(
            "CHAPTER_LOCKED",
            403,
            `Chapter ${params.currentChapterKey} is not unlocked yet`
          );
        }
      }

      await withTransaction(pool, async (client) => {
        const lockRes = await client.query<{ state_version: number; user_id: string }>(
          `SELECT state_version, user_id FROM game_saves WHERE id = $1::uuid FOR UPDATE`,
          [params.saveId]
        );
        const locked = lockRes.rows[0];
        if (!locked) {
          throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
        }
        if (locked.user_id !== params.userId) {
          throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
        }
        if (
          params.expectedStateVersion !== undefined &&
          locked.state_version !== params.expectedStateVersion
        ) {
          throw new AppError("VERSION_CONFLICT", 409, "Save state version conflict", {
            details: { currentStateVersion: locked.state_version }
          });
        }

        await client.query(
          `
            UPDATE game_saves
            SET current_chapter_key = COALESCE($2, current_chapter_key),
                status = COALESCE($3, status),
                state_version = state_version + 1,
                last_played_at = now(),
                updated_at = now()
            WHERE id = $1::uuid
          `,
          [params.saveId, params.currentChapterKey ?? null, params.status ?? null]
        );
      });

      const updatedState = await getSaveAuthoritativeState(params.saveId, params.userId);
      return buildSaveSnapshotFromState(updatedState, params.casePkg);
    },

    async deleteSave(saveId: string, userId: string): Promise<boolean> {
      const res = await pool.query(
        `DELETE FROM game_saves WHERE id = $1::uuid AND user_id = $2::uuid`,
        [saveId, userId]
      );
      return (res.rowCount ?? 0) > 0;
    },

    async recordDiscoveriesAndUpdateSave(params: {
      saveId: string;
      userId: string;
      discoveredVia: DiscoveredVia;
      sourceTurnId?: string | null;
      clueKeys?: string[];
      factKeys?: string[];
      contradictionKeys?: string[];
      sceneInteractionKeys?: string[];
      unlockedActKeys?: string[];
      unlockedChapterKeys?: string[];
      nextActKey?: string | null;
      expectedStateVersion?: number;
      totalCluesCount?: number;
    }): Promise<{ stateVersion: number; newlyAddedCount: number }> {
      return withTransaction(pool, async (client) => {
        const lockRes = await client.query<{
          user_id: string;
          state_version: number;
          stats_jsonb: Record<string, unknown>;
        }>(
          `SELECT user_id, state_version, stats_jsonb FROM game_saves WHERE id = $1::uuid FOR UPDATE`,
          [params.saveId]
        );
        const locked = lockRes.rows[0];
        if (!locked) {
          throw new AppError("SAVE_NOT_FOUND", 404, "Save not found");
        }
        if (locked.user_id !== params.userId) {
          throw new AppError("FORBIDDEN", 403, "Save does not belong to current user");
        }
        if (
          params.expectedStateVersion !== undefined &&
          locked.state_version !== params.expectedStateVersion
        ) {
          throw new AppError("VERSION_CONFLICT", 409, "Save state version conflict", {
            details: { currentStateVersion: locked.state_version }
          });
        }

        const items: Array<{
          discoveryType: DiscoveryType;
          entityKey: string;
          discoveredVia: DiscoveredVia;
          sourceTurnId?: string | null;
        }> = [];
        for (const k of params.clueKeys ?? []) {
          items.push({
            discoveryType: "clue",
            entityKey: k,
            discoveredVia: params.discoveredVia,
            sourceTurnId: params.sourceTurnId
          });
        }
        for (const k of params.factKeys ?? []) {
          items.push({
            discoveryType: "fact",
            entityKey: k,
            discoveredVia: params.discoveredVia,
            sourceTurnId: params.sourceTurnId
          });
        }
        for (const k of params.contradictionKeys ?? []) {
          items.push({
            discoveryType: "contradiction",
            entityKey: k,
            discoveredVia: params.discoveredVia,
            sourceTurnId: params.sourceTurnId
          });
        }
        for (const k of params.sceneInteractionKeys ?? []) {
          items.push({
            discoveryType: "scene_interaction",
            entityKey: k,
            discoveredVia: params.discoveredVia,
            sourceTurnId: params.sourceTurnId
          });
        }
        for (const k of params.unlockedActKeys ?? []) {
          items.push({
            discoveryType: "act_unlocked",
            entityKey: k,
            discoveredVia: "act_gate",
            sourceTurnId: params.sourceTurnId
          });
        }
        for (const k of params.unlockedChapterKeys ?? []) {
          items.push({
            discoveryType: "chapter_unlocked",
            entityKey: k,
            discoveredVia: "act_gate",
            sourceTurnId: params.sourceTurnId
          });
        }

        const added = await insertDiscoveriesInTx(client, params.saveId, items);

        const clueCountRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM save_discoveries WHERE save_id = $1::uuid AND discovery_type = 'clue'`,
          [params.saveId]
        );
        const discoveredClues = Number(clueCountRes.rows[0]?.cnt ?? 0);
        const nextStats = {
          ...(locked.stats_jsonb ?? {}),
          discoveredClues,
          ...(params.totalCluesCount !== undefined ? { totalClues: params.totalCluesCount } : {})
        };

        const bumpRes = await client.query<{ state_version: number }>(
          `
            UPDATE game_saves
            SET current_act_key = COALESCE($2, current_act_key),
                state_version = state_version + 1,
                stats_jsonb = $3::jsonb,
                last_played_at = now(),
                updated_at = now()
            WHERE id = $1::uuid
            RETURNING state_version
          `,
          [params.saveId, params.nextActKey ?? null, JSON.stringify(nextStats)]
        );

        return {
          stateVersion: bumpRes.rows[0]?.state_version ?? locked.state_version + 1,
          newlyAddedCount: added.length
        };
      });
    },

    async upsertAgentSession(params: Parameters<typeof upsertAgentSessionInTx>[1]): Promise<AgentSessionRow> {
      return withTransaction(pool, (client) => upsertAgentSessionInTx(client, params));
    }
  };
}

export type SavesRepo = ReturnType<typeof createSavesRepo>;
