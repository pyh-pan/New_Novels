import type { Pool } from "pg";
import {
  casePackageV2Schema,
  type AccusationAnswerSpec,
  type CaseAccusationQuestionV2,
  type CaseActGateV2,
  type CaseActV2,
  type CaseAgentV2,
  type CaseChapterV2,
  type CaseClueV2,
  type CaseContradictionV2,
  type CaseFactV2,
  type CaseGlobalContextV2,
  type CaseManifestV2,
  type CasePackageV2,
  type CaseRelationshipV2,
  type CaseSceneV2,
  type CaseShelfSummary,
  type CaseVersionBundle,
  type CaseVictimV2,
  type CaseVisibility,
  type ChapterParagraph,
  type ClueTag,
  type ClueUnlockRuleV2,
  type CulpritKind,
  type FactVisibility,
  type ImmutableChapterDto,
  type PressureProfile,
  type PublicAgentCard,
  type PublicSceneCard,
  type RevealRuleV2,
  type RightsStatus
} from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import {
  computeCanonicalContentHash,
  insertCaseVersionInTx,
  type CaseSummaryStats
} from "../case-version-writer";
import { withTransaction } from "../pool";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PACKAGE_CACHE_ENTRIES = 64;

export interface CaseRow {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  synopsis: string;
  language: string;
  visibility: CaseVisibility;
  ownerUserId: string | null;
  publishedVersionId: string | null;
  coverBlobId: string | null;
  sourceTitle: string;
  sourceAuthor: string;
  rightsStatus: RightsStatus;
  rightsNote: string;
  tags: string[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CaseVersionMeta {
  versionId: string;
  caseId: string;
  slug: string;
  versionNo: number;
  contentHash: string;
  title: string;
  subtitle: string;
  sourceTitle: string;
  sourceAuthor: string;
  coverBlobId: string | null;
  visibility: CaseVisibility;
  ownerUserId: string | null;
  entryActKey: string;
  entryChapterKey: string;
  stats: CaseSummaryStats;
  publishedAt: string;
}

export interface PublicChapterLookup {
  chapter: ImmutableChapterDto;
  availableFromStart: boolean;
  unlockActKey: string | null;
}

interface RawCaseDbRow {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  synopsis: string;
  language: string;
  visibility: CaseVisibility;
  owner_user_id: string | null;
  published_version_id: string | null;
  cover_blob_id: string | null;
  source_title: string;
  source_author: string;
  rights_status: RightsStatus;
  rights_note: string;
  tags: string[];
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface RawShelfDbRow extends RawCaseDbRow {
  version_no: number;
  summary_stats_jsonb: CaseSummaryStats;
  save_id: string | null;
  save_case_version_id: string | null;
  save_slot_no: number | null;
  save_status: "active" | "solved" | "abandoned" | null;
  save_current_act_key: string | null;
  save_current_chapter_key: string | null;
  save_state_version: number | null;
  save_discovered_clues_count: number | null;
  save_last_played_at: Date | null;
}

interface AgentProfileJsonb {
  lieStrategy?: string[];
  personality: CaseAgentV2["personality"];
  emotionalArc: CaseAgentV2["emotionalArc"];
  styleAnchors: string[];
  publicBackground?: string[];
  coverStory?: string[];
  deflectionDirectives?: string[];
  guardrailSecrets?: string[];
}

interface ActConditionsJsonb {
  summary?: string;
  entryBeats?: string[];
}

interface GateRequirementsJsonb {
  requiredClueKeys?: string[];
  requiredFactKeys?: string[];
  requiredContradictionKeys?: string[];
  requiredNpcInteractions?: string[];
  requiredSceneInteractions?: string[];
}

function mapCaseRow(row: RawCaseDbRow): CaseRow {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    synopsis: row.synopsis,
    language: row.language,
    visibility: row.visibility,
    ownerUserId: row.owner_user_id,
    publishedVersionId: row.published_version_id,
    coverBlobId: row.cover_blob_id,
    sourceTitle: row.source_title,
    sourceAuthor: row.source_author,
    rightsStatus: row.rights_status,
    rightsNote: row.rights_note,
    tags: row.tags ?? [],
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

export function createCasesRepo(pool: Pool) {
  // Immutable versionId -> full internal CasePackageV2 LRU map (safe because versions never mutate).
  const packageCache = new Map<string, CasePackageV2>();

  function getCachedPackage(versionId: string): CasePackageV2 | undefined {
    const hit = packageCache.get(versionId);
    if (!hit) return undefined;
    packageCache.delete(versionId);
    packageCache.set(versionId, hit);
    return hit;
  }

  function setCachedPackage(versionId: string, pkg: CasePackageV2): void {
    if (packageCache.has(versionId)) {
      packageCache.delete(versionId);
    } else if (packageCache.size >= MAX_PACKAGE_CACHE_ENTRIES) {
      const oldestKey = packageCache.keys().next().value;
      if (oldestKey !== undefined) {
        packageCache.delete(oldestKey);
      }
    }
    packageCache.set(versionId, pkg);
  }

  return {
    clearCache(): void {
      packageCache.clear();
    },

    async listShelf(params: {
      userId: string;
      visibility?: CaseVisibility;
      q?: string;
    }): Promise<CaseShelfSummary[]> {
      const conditions: string[] = [
        `c.published_version_id IS NOT NULL`,
        `c.archived_at IS NULL`,
        `(c.visibility IN ('bundled', 'public') OR c.owner_user_id = $1)`
      ];
      const values: unknown[] = [params.userId];

      if (params.visibility) {
        values.push(params.visibility);
        conditions.push(`c.visibility = $${values.length}`);
      }

      if (params.q && params.q.trim().length > 0) {
        values.push(`%${params.q.trim()}%`);
        const p = `$${values.length}`;
        conditions.push(
          `(c.title ILIKE ${p} OR c.subtitle ILIKE ${p} OR c.synopsis ILIKE ${p} OR c.source_title ILIKE ${p} OR c.source_author ILIKE ${p})`
        );
      }

      const res = await pool.query<RawShelfDbRow>(
        `
          SELECT
            c.*,
            cv.version_no,
            cv.summary_stats_jsonb,
            s.id AS save_id,
            s.case_version_id AS save_case_version_id,
            s.slot_no AS save_slot_no,
            s.status AS save_status,
            s.current_act_key AS save_current_act_key,
            s.current_chapter_key AS save_current_chapter_key,
            s.state_version AS save_state_version,
            COALESCE(
              (SELECT COUNT(*)::int FROM save_discoveries sd WHERE sd.save_id = s.id AND sd.discovery_type = 'clue'),
              0
            ) AS save_discovered_clues_count,
            s.last_played_at AS save_last_played_at
          FROM cases c
          JOIN case_versions cv ON cv.id = c.published_version_id
          LEFT JOIN LATERAL (
            SELECT gs.*
            FROM game_saves gs
            WHERE gs.user_id = $1
              AND gs.case_id = c.id
              AND gs.status IN ('active', 'solved')
            ORDER BY (gs.status = 'active') DESC, gs.last_played_at DESC
            LIMIT 1
          ) s ON true
          WHERE ${conditions.join(" AND ")}
          ORDER BY (c.visibility = 'bundled') DESC, c.updated_at DESC, c.slug ASC
        `,
        values
      );

      return res.rows.map((row) => {
        const stats = row.summary_stats_jsonb ?? {
          chapters: 0,
          agents: 0,
          acts: 0,
          clues: 0,
          estimatedMinutes: 15
        };
        const myActiveSave =
          row.save_id &&
          row.save_case_version_id &&
          row.save_slot_no !== null &&
          row.save_status &&
          row.save_current_act_key &&
          row.save_current_chapter_key &&
          row.save_state_version !== null &&
          row.save_last_played_at
            ? {
                saveId: row.save_id,
                caseId: row.id,
                caseVersionId: row.save_case_version_id,
                slotNo: row.save_slot_no,
                status: row.save_status,
                currentActKey: row.save_current_act_key,
                currentChapterKey: row.save_current_chapter_key,
                stateVersion: row.save_state_version,
                discoveredCluesCount: Number(row.save_discovered_clues_count ?? 0),
                totalCluesCount: Number(stats.clues ?? 0),
                lastPlayedAt: row.save_last_played_at.toISOString()
              }
            : null;

        return {
          caseId: row.id,
          slug: row.slug,
          title: row.title,
          subtitle: row.subtitle,
          synopsis: row.synopsis,
          sourceTitle: row.source_title,
          sourceAuthor: row.source_author,
          visibility: row.visibility,
          rightsStatus: row.rights_status,
          tags: row.tags ?? [],
          publishedVersionId: row.published_version_id as string,
          versionNo: row.version_no,
          coverBlobId: row.cover_blob_id,
          stats,
          myActiveSave
        };
      });
    },

    async getCaseByIdOrSlug(idOrSlug: string, viewerUserId?: string): Promise<CaseRow | null> {
      const isUuid = UUID_REGEX.test(idOrSlug);
      const res = await pool.query<RawCaseDbRow>(
        isUuid
          ? `SELECT * FROM cases WHERE id = $1::uuid AND archived_at IS NULL`
          : `SELECT * FROM cases WHERE slug = $1 AND archived_at IS NULL`,
        [idOrSlug]
      );
      const row = res.rows[0];
      if (!row) return null;

      if (
        viewerUserId &&
        row.visibility === "private" &&
        row.owner_user_id !== viewerUserId
      ) {
        return null;
      }

      return mapCaseRow(row);
    },

    async getCaseVersionMeta(versionId: string): Promise<CaseVersionMeta | null> {
      const res = await pool.query<{
        version_id: string;
        case_id: string;
        slug: string;
        version_no: number;
        content_hash: string;
        title: string;
        subtitle: string;
        source_title: string;
        source_author: string;
        cover_blob_id: string | null;
        visibility: CaseVisibility;
        owner_user_id: string | null;
        entry_act_key: string;
        entry_chapter_key: string;
        summary_stats_jsonb: CaseSummaryStats;
        published_at: Date;
      }>(
        `
          SELECT
            cv.id AS version_id,
            cv.case_id,
            c.slug,
            cv.version_no,
            cv.content_hash,
            c.title,
            c.subtitle,
            c.source_title,
            c.source_author,
            c.cover_blob_id,
            c.visibility,
            c.owner_user_id,
            cv.entry_act_key,
            cv.entry_chapter_key,
            cv.summary_stats_jsonb,
            cv.published_at
          FROM case_versions cv
          JOIN cases c ON c.id = cv.case_id
          WHERE cv.id = $1::uuid
        `,
        [versionId]
      );
      const row = res.rows[0];
      if (!row) return null;

      return {
        versionId: row.version_id,
        caseId: row.case_id,
        slug: row.slug,
        versionNo: row.version_no,
        contentHash: row.content_hash,
        title: row.title,
        subtitle: row.subtitle,
        sourceTitle: row.source_title,
        sourceAuthor: row.source_author,
        coverBlobId: row.cover_blob_id,
        visibility: row.visibility,
        ownerUserId: row.owner_user_id,
        entryActKey: row.entry_act_key,
        entryChapterKey: row.entry_chapter_key,
        stats: row.summary_stats_jsonb,
        publishedAt: row.published_at.toISOString()
      };
    },

    /**
     * Public-safe read path for GET /api/v1/case-versions/:versionId/bundle.
     * Physically NEVER queries case_truths, case_facts, answer_spec_jsonb, or guardrailSecrets.
     */
    async getPublicCaseVersionBundle(versionId: string): Promise<CaseVersionBundle | null> {
      const versionRes = await pool.query<{
        version_id: string;
        case_id: string;
        slug: string;
        version_no: number;
        content_hash: string;
        title: string;
        subtitle: string;
        source_title: string;
        source_author: string;
        cover_blob_id: string | null;
        entry_act_key: string;
        entry_chapter_key: string;
        scenes_jsonb: CaseSceneV2[];
      }>(
        `
          SELECT
            cv.id AS version_id,
            cv.case_id,
            c.slug,
            cv.version_no,
            cv.content_hash,
            c.title,
            c.subtitle,
            c.source_title,
            c.source_author,
            c.cover_blob_id,
            cv.entry_act_key,
            cv.entry_chapter_key,
            cv.scenes_jsonb
          FROM case_versions cv
          JOIN cases c ON c.id = cv.case_id
          WHERE cv.id = $1::uuid
        `,
        [versionId]
      );
      const vRow = versionRes.rows[0];
      if (!vRow) return null;

      const [actsRes, chaptersRes, agentsRes, qCountRes] = await Promise.all([
        pool.query<{
          act_key: string;
          sort_order: number;
          title: string;
          available_agent_keys: string[];
          conditions_jsonb: ActConditionsJsonb;
        }>(
          `
            SELECT act_key, sort_order, title, available_agent_keys, conditions_jsonb
            FROM case_acts
            WHERE case_version_id = $1::uuid
            ORDER BY sort_order ASC
          `,
          [versionId]
        ),
        pool.query<{
          chapter_key: string;
          sort_order: number;
          title: string;
          subtitle: string;
          paragraphs_jsonb: ChapterParagraph[];
          char_count: number;
          available_from_start: boolean;
          unlock_act_key: string | null;
        }>(
          `
            SELECT
              chapter_key,
              sort_order,
              title,
              subtitle,
              paragraphs_jsonb,
              char_count,
              available_from_start,
              unlock_act_key
            FROM case_chapters
            WHERE case_version_id = $1::uuid
            ORDER BY sort_order ASC
          `,
          [versionId]
        ),
        pool.query<{
          agent_key: string;
          agent_type: "general" | "npc";
          sort_order: number;
          name: string;
          public_role: string;
          aliases: string[];
          avatar_blob_id: string | null;
        }>(
          `
            SELECT agent_key, agent_type, sort_order, name, public_role, aliases, avatar_blob_id
            FROM case_agents
            WHERE case_version_id = $1::uuid
            ORDER BY sort_order ASC
          `,
          [versionId]
        ),
        pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM case_accusation_questions WHERE case_version_id = $1::uuid`,
          [versionId]
        )
      ]);

      const entryAct = actsRes.rows.find((a) => a.act_key === vRow.entry_act_key);
      const entryAgentSet = new Set<string>(entryAct?.available_agent_keys ?? []);

      const initialAgents: PublicAgentCard[] = agentsRes.rows
        .filter((a) => a.agent_type === "general" || entryAgentSet.has(a.agent_key))
        .map((a) => ({
          key: a.agent_key,
          type: a.agent_type,
          name: a.name,
          publicRole: a.public_role,
          aliases: a.aliases ?? [],
          mood: "calm",
          avatarBlobId: a.avatar_blob_id
        }));

      const initialScenes: PublicSceneCard[] = (vRow.scenes_jsonb ?? [])
        .filter((scene) => scene.actKey === vRow.entry_act_key)
        .map((scene) => ({
          key: scene.key,
          actKey: scene.actKey,
          title: scene.title,
          location: scene.location,
          ambientText: scene.ambientText,
          illustrationBlobId: scene.illustrationBlobId ?? null,
          objects: (scene.interactableObjects ?? []).map((obj) => ({
            id: obj.id,
            name: obj.name,
            inspected: false
          }))
        }));

      return {
        versionId: vRow.version_id,
        caseId: vRow.case_id,
        slug: vRow.slug,
        versionNo: vRow.version_no,
        contentHash: vRow.content_hash,
        title: vRow.title,
        subtitle: vRow.subtitle,
        sourceTitle: vRow.source_title,
        sourceAuthor: vRow.source_author,
        coverBlobId: vRow.cover_blob_id,
        entryActKey: vRow.entry_act_key,
        entryChapterKey: vRow.entry_chapter_key,
        acts: actsRes.rows.map((a) => ({
          key: a.act_key,
          sortOrder: a.sort_order,
          title: a.title,
          summary: a.conditions_jsonb?.summary ?? "",
          entryBeats: a.conditions_jsonb?.entryBeats ?? []
        })),
        chapterOutline: chaptersRes.rows.map((ch) => ({
          key: ch.chapter_key,
          sortOrder: ch.sort_order,
          title: ch.title,
          subtitle: ch.subtitle,
          availableFromStart: ch.available_from_start,
          unlockActKey: ch.unlock_act_key,
          charCount: ch.char_count
        })),
        chapters: chaptersRes.rows
          .filter((ch) => ch.available_from_start)
          .map((ch) => ({
            key: ch.chapter_key,
            sortOrder: ch.sort_order,
            title: ch.title,
            subtitle: ch.subtitle,
            paragraphs: ch.paragraphs_jsonb,
            charCount: ch.char_count
          })),
        initialAgents,
        initialScenes,
        accusationQuestionCount: Math.max(1, Number(qCountRes.rows[0]?.cnt ?? 1))
      };
    },

    async getPublicChapter(
      versionId: string,
      chapterKey: string
    ): Promise<PublicChapterLookup | null> {
      const res = await pool.query<{
        chapter_key: string;
        sort_order: number;
        title: string;
        subtitle: string;
        paragraphs_jsonb: ChapterParagraph[];
        char_count: number;
        available_from_start: boolean;
        unlock_act_key: string | null;
      }>(
        `
          SELECT
            chapter_key,
            sort_order,
            title,
            subtitle,
            paragraphs_jsonb,
            char_count,
            available_from_start,
            unlock_act_key
          FROM case_chapters
          WHERE case_version_id = $1::uuid AND chapter_key = $2
        `,
        [versionId, chapterKey]
      );
      const row = res.rows[0];
      if (!row) return null;

      return {
        chapter: {
          key: row.chapter_key,
          sortOrder: row.sort_order,
          title: row.title,
          subtitle: row.subtitle,
          paragraphs: row.paragraphs_jsonb,
          charCount: row.char_count
        },
        availableFromStart: row.available_from_start,
        unlockActKey: row.unlock_act_key
      };
    },

    /**
     * Full internal CasePackageV2 loader for server-side engine & accusation grading ONLY.
     * Cached in an LRU Map by immutable versionId. Never return directly to public client APIs!
     */
    async getCaseVersionPackage(versionId: string): Promise<CasePackageV2 | null> {
      const cached = getCachedPackage(versionId);
      if (cached) return cached;

      const versionRes = await pool.query<{
        manifest_jsonb: CaseManifestV2;
        global_context_jsonb: CaseGlobalContextV2;
        victims_jsonb: CaseVictimV2[];
        scenes_jsonb: CaseSceneV2[];
        relationships_jsonb: CaseRelationshipV2[];
      }>(
        `
          SELECT
            manifest_jsonb,
            global_context_jsonb,
            victims_jsonb,
            scenes_jsonb,
            relationships_jsonb
          FROM case_versions
          WHERE id = $1::uuid
        `,
        [versionId]
      );
      const vRow = versionRes.rows[0];
      if (!vRow) return null;

      const [
        actsRes,
        chaptersRes,
        agentsRes,
        factsRes,
        cluesRes,
        contradictionsRes,
        gatesRes,
        questionsRes,
        truthRes
      ] = await Promise.all([
        pool.query<{
          act_key: string;
          sort_order: number;
          title: string;
          available_agent_keys: string[];
          locked_fact_keys: string[];
          conditions_jsonb: ActConditionsJsonb;
        }>(
          `SELECT act_key, sort_order, title, available_agent_keys, locked_fact_keys, conditions_jsonb FROM case_acts WHERE case_version_id = $1::uuid ORDER BY sort_order ASC`,
          [versionId]
        ),
        pool.query<{
          chapter_key: string;
          sort_order: number;
          title: string;
          subtitle: string;
          body_markdown: string;
          paragraphs_jsonb: ChapterParagraph[];
          available_from_start: boolean;
          unlock_act_key: string | null;
        }>(
          `SELECT chapter_key, sort_order, title, subtitle, body_markdown, paragraphs_jsonb, available_from_start, unlock_act_key FROM case_chapters WHERE case_version_id = $1::uuid ORDER BY sort_order ASC`,
          [versionId]
        ),
        pool.query<{
          agent_key: string;
          agent_type: "general" | "npc";
          sort_order: number;
          name: string;
          public_role: string;
          aliases: string[];
          prompt_version: string;
          profile_jsonb: AgentProfileJsonb;
          pressure_profile_jsonb: PressureProfile;
          reveal_rules_jsonb: RevealRuleV2[];
        }>(
          `SELECT agent_key, agent_type, sort_order, name, public_role, aliases, prompt_version, profile_jsonb, pressure_profile_jsonb, reveal_rules_jsonb FROM case_agents WHERE case_version_id = $1::uuid ORDER BY sort_order ASC`,
          [versionId]
        ),
        pool.query<{
          fact_key: string;
          text: string;
          visibility: FactVisibility;
          act_key: string | null;
          owner_agent_keys: string[];
          related_clue_keys: string[];
          keywords: string[];
        }>(
          `SELECT fact_key, text, visibility, act_key, owner_agent_keys, related_clue_keys, keywords FROM case_facts WHERE case_version_id = $1::uuid ORDER BY fact_key ASC`,
          [versionId]
        ),
        pool.query<{
          clue_key: string;
          sort_order: number;
          title: string;
          text: string;
          tag: ClueTag;
          source_label: string;
          unlock_hints: string[];
          unlock_rule_jsonb: ClueUnlockRuleV2;
        }>(
          `SELECT clue_key, sort_order, title, text, tag, source_label, unlock_hints, unlock_rule_jsonb FROM case_clues WHERE case_version_id = $1::uuid ORDER BY sort_order ASC`,
          [versionId]
        ),
        pool.query<{
          contradiction_key: string;
          title: string;
          description: string;
          fact_keys: string[];
          clue_keys: string[];
          agent_keys: string[];
        }>(
          `SELECT contradiction_key, title, description, fact_keys, clue_keys, agent_keys FROM case_contradictions WHERE case_version_id = $1::uuid ORDER BY contradiction_key ASC`,
          [versionId]
        ),
        pool.query<{
          gate_key: string;
          from_act_key: string;
          to_act_key: string;
          requirements_jsonb: GateRequirementsJsonb;
          unlock_narrative: string;
          unlock_chapter_key: string | null;
        }>(
          `SELECT gate_key, from_act_key, to_act_key, requirements_jsonb, unlock_narrative, unlock_chapter_key FROM case_act_gates WHERE case_version_id = $1::uuid ORDER BY gate_key ASC`,
          [versionId]
        ),
        pool.query<{
          question_key: string;
          sort_order: number;
          prompt: string;
          answer_spec_jsonb: AccusationAnswerSpec;
          explanation: string;
        }>(
          `SELECT question_key, sort_order, prompt, answer_spec_jsonb, explanation FROM case_accusation_questions WHERE case_version_id = $1::uuid ORDER BY sort_order ASC`,
          [versionId]
        ),
        pool.query<{
          culprit_kind: CulpritKind;
          culprit_agent_key: string | null;
          culprit_entity_name: string;
          victim_key: string;
          motive: string;
          method: string;
          decisive_evidence_jsonb: string[];
        }>(
          `SELECT culprit_kind, culprit_agent_key, culprit_entity_name, victim_key, motive, method, decisive_evidence_jsonb FROM case_truths WHERE case_version_id = $1::uuid`,
          [versionId]
        )
      ]);

      const truthRow = truthRes.rows[0];
      if (!truthRow) return null;

      const acts: CaseActV2[] = actsRes.rows.map((a) => ({
        key: a.act_key,
        sortOrder: a.sort_order,
        title: a.title,
        summary: a.conditions_jsonb?.summary ?? "",
        availableAgentKeys: a.available_agent_keys,
        lockedFactKeys: a.locked_fact_keys ?? [],
        entryBeats: a.conditions_jsonb?.entryBeats ?? []
      }));

      const chapters: CaseChapterV2[] = chaptersRes.rows.map((ch) => ({
        key: ch.chapter_key,
        sortOrder: ch.sort_order,
        title: ch.title,
        subtitle: ch.subtitle,
        bodyMarkdown: ch.body_markdown,
        paragraphs: ch.paragraphs_jsonb,
        availableFromStart: ch.available_from_start,
        unlockActKey: ch.unlock_act_key
      }));

      const agents: CaseAgentV2[] = agentsRes.rows.map((ag) => ({
        key: ag.agent_key,
        type: ag.agent_type,
        sortOrder: ag.sort_order,
        name: ag.name,
        publicRole: ag.public_role,
        aliases: ag.aliases ?? [],
        promptVersion: ag.prompt_version,
        lieStrategy: ag.profile_jsonb.lieStrategy ?? [],
        personality: ag.profile_jsonb.personality,
        emotionalArc: ag.profile_jsonb.emotionalArc,
        styleAnchors: ag.profile_jsonb.styleAnchors,
        publicBackground: ag.profile_jsonb.publicBackground ?? [],
        coverStory: ag.profile_jsonb.coverStory ?? [],
        deflectionDirectives: ag.profile_jsonb.deflectionDirectives ?? [],
        guardrailSecrets: ag.profile_jsonb.guardrailSecrets ?? [],
        pressureProfile: ag.pressure_profile_jsonb,
        revealRules: ag.reveal_rules_jsonb ?? []
      }));

      const facts: CaseFactV2[] = factsRes.rows.map((f) => ({
        key: f.fact_key,
        text: f.text,
        visibility: f.visibility,
        actKey: f.act_key,
        ownerAgentKeys: f.owner_agent_keys ?? [],
        relatedClueKeys: f.related_clue_keys ?? [],
        keywords: f.keywords ?? []
      }));

      const clues: CaseClueV2[] = cluesRes.rows.map((cl) => ({
        key: cl.clue_key,
        sortOrder: cl.sort_order,
        title: cl.title,
        text: cl.text,
        tag: cl.tag,
        sourceLabel: cl.source_label,
        unlockHints: cl.unlock_hints ?? [],
        unlockRule: cl.unlock_rule_jsonb
      }));

      const contradictions: CaseContradictionV2[] = contradictionsRes.rows.map((c) => ({
        key: c.contradiction_key,
        title: c.title,
        description: c.description,
        factKeys: c.fact_keys,
        clueKeys: c.clue_keys ?? [],
        agentKeys: c.agent_keys ?? []
      }));

      const actGates: CaseActGateV2[] = gatesRes.rows.map((g) => ({
        key: g.gate_key,
        fromActKey: g.from_act_key,
        toActKey: g.to_act_key,
        requiredClueKeys: g.requirements_jsonb?.requiredClueKeys ?? [],
        requiredFactKeys: g.requirements_jsonb?.requiredFactKeys ?? [],
        requiredContradictionKeys: g.requirements_jsonb?.requiredContradictionKeys ?? [],
        requiredNpcInteractions: g.requirements_jsonb?.requiredNpcInteractions ?? [],
        requiredSceneInteractions: g.requirements_jsonb?.requiredSceneInteractions ?? [],
        unlockNarrative: g.unlock_narrative,
        unlockChapterKey: g.unlock_chapter_key
      }));

      const accusationQuestions: CaseAccusationQuestionV2[] = questionsRes.rows.map((q) => ({
        key: q.question_key,
        sortOrder: q.sort_order,
        prompt: q.prompt,
        answerSpec: q.answer_spec_jsonb,
        explanation: q.explanation
      }));

      const pkg: CasePackageV2 = {
        manifest: vRow.manifest_jsonb,
        globalContext: vRow.global_context_jsonb,
        victims: vRow.victims_jsonb,
        acts,
        chapters,
        agents,
        facts,
        clues,
        contradictions,
        scenes: vRow.scenes_jsonb ?? [],
        relationships: vRow.relationships_jsonb ?? [],
        actGates,
        accusationQuestions,
        truth: {
          culpritKind: truthRow.culprit_kind,
          culpritAgentKey: truthRow.culprit_agent_key,
          culpritEntityName: truthRow.culprit_entity_name,
          victimKey: truthRow.victim_key,
          motive: truthRow.motive,
          method: truthRow.method,
          decisiveEvidenceKeys: truthRow.decisive_evidence_jsonb
        }
      };

      setCachedPackage(versionId, pkg);
      return pkg;
    },

    /**
     * Publishes a studio_draft to a new immutable case_version atomically.
     * Enforces DB-generated studio_drafts.is_publishable = true inside the transaction.
     */
    async publishDraftToVersion(params: {
      draftId: string;
      ownerUserId: string;
      visibility: "private" | "unlisted" | "public";
      expectedRevisionNo?: number;
      releaseNotes?: string;
      requestId?: string;
    }): Promise<{
      caseId: string;
      slug: string;
      versionId: string;
      versionNo: number;
      publishedAt: string;
      visibility: "private" | "unlisted" | "public";
    }> {
      return withTransaction(pool, async (client) => {
        const draftRes = await client.query<{
          id: string;
          case_id: string;
          owner_user_id: string;
          revision_no: number;
          status: string;
          is_publishable: boolean;
          fatal_issue_count: number;
          package_jsonb: unknown;
          validation_report_jsonb: Record<string, unknown>;
        }>(
          `
            SELECT id, case_id, owner_user_id, revision_no, status, is_publishable, fatal_issue_count,
                   package_jsonb, validation_report_jsonb
            FROM studio_drafts
            WHERE id = $1::uuid
            FOR UPDATE
          `,
          [params.draftId]
        );
        const draft = draftRes.rows[0];
        if (!draft) {
          throw new AppError("DRAFT_NOT_FOUND", 404, "Studio draft not found");
        }
        if (draft.owner_user_id !== params.ownerUserId) {
          throw new AppError("FORBIDDEN", 403, "You do not own this studio draft");
        }
        if (
          params.expectedRevisionNo !== undefined &&
          draft.revision_no !== params.expectedRevisionNo
        ) {
          throw new AppError("VERSION_CONFLICT", 409, "Draft revision conflict", {
            details: { currentRevisionNo: draft.revision_no }
          });
        }

        // Enforce DB-generated publishability gate via WHERE is_publishable = true.
        const gateCheck = await client.query<{ id: string }>(
          `SELECT id FROM studio_drafts WHERE id = $1::uuid AND is_publishable = true`,
          [params.draftId]
        );
        if (gateCheck.rows.length === 0) {
          throw new AppError(
            "PUBLISH_BLOCKED_BY_VALIDATION",
            422,
            "Draft has unresolved fatal validation issues and cannot be published",
            {
              details: {
                fatalCount: draft.fatal_issue_count,
                validationReport: draft.validation_report_jsonb
              }
            }
          );
        }

        const pkg = casePackageV2Schema.parse(draft.package_jsonb);
        const contentHash = computeCanonicalContentHash(pkg);

        const caseRes = await client.query<{ id: string; slug: string }>(
          `SELECT id, slug FROM cases WHERE id = $1::uuid FOR UPDATE`,
          [draft.case_id]
        );
        const caseRow = caseRes.rows[0];
        if (!caseRow) {
          throw new AppError("CASE_NOT_FOUND", 404, "Parent case not found");
        }

        const existingVersion = await client.query<{
          id: string;
          version_no: number;
          published_at: Date;
        }>(
          `SELECT id, version_no, published_at FROM case_versions WHERE case_id = $1::uuid AND content_hash = $2`,
          [draft.case_id, contentHash]
        );

        let versionId: string;
        let versionNo: number;
        let publishedAt: string;

        const existing = existingVersion.rows[0];
        if (existing) {
          versionId = existing.id;
          versionNo = existing.version_no;
          publishedAt = existing.published_at.toISOString();
        } else {
          const inserted = await insertCaseVersionInTx(client, {
            caseId: draft.case_id,
            pkg,
            contentHash,
            publishedByUserId: params.ownerUserId
          });
          versionId = inserted.versionId;
          versionNo = inserted.versionNo;
          publishedAt = inserted.publishedAt;
        }

        await client.query(
          `
            UPDATE cases
            SET published_version_id = $1::uuid,
                visibility = $2,
                title = $3,
                subtitle = $4,
                synopsis = $5,
                source_title = $6,
                source_author = $7,
                rights_status = $8,
                rights_note = $9,
                tags = $10,
                updated_at = now()
            WHERE id = $11::uuid
          `,
          [
            versionId,
            params.visibility,
            pkg.manifest.title,
            pkg.manifest.subtitle,
            pkg.manifest.synopsis,
            pkg.manifest.source.title,
            pkg.manifest.source.author,
            pkg.manifest.source.rightsStatus,
            pkg.manifest.source.rightsNote,
            pkg.manifest.tags,
            draft.case_id
          ]
        );

        await client.query(
          `
            UPDATE studio_drafts
            SET status = 'published',
                published_version_id = $1::uuid,
                updated_at = now()
            WHERE id = $2::uuid
          `,
          [versionId, params.draftId]
        );

        await client.query(
          `
            INSERT INTO audit_events (actor_user_id, event_type, entity_type, entity_id, request_id, payload_jsonb)
            VALUES ($1::uuid, 'studio.draft.published', 'case_version', $2::uuid, $3, $4::jsonb)
          `,
          [
            params.ownerUserId,
            versionId,
            params.requestId ?? null,
            JSON.stringify({
              draftId: params.draftId,
              caseId: draft.case_id,
              versionNo,
              visibility: params.visibility,
              releaseNotes: params.releaseNotes ?? ""
            })
          ]
        );

        return {
          caseId: draft.case_id,
          slug: caseRow.slug,
          versionId,
          versionNo,
          publishedAt,
          visibility: params.visibility
        };
      });
    }
  };
}

export type CasesRepo = ReturnType<typeof createCasesRepo>;
