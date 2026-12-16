import type { Client } from "pg";
import type { PostgresConnectionConfig } from "@new-novels/ports";
import { createInitPgClient } from "./pool";

const INIT_LOCK_CLASS_ID = 724101;
const INIT_LOCK_OBJ_ID = 1;

export interface InitDbResult {
  tablesCreated: string[];
  tablesSkipped: string[];
  constraintsAdded: string[];
  triggersCreated: string[];
  indexesCreated: string[];
  indexesSkipped: string[];
}

export interface InitDbOptions {
  logger?: (message: string) => void;
}

interface TableDef {
  name: string;
  sql: string;
}

interface ConstraintDef {
  table: string;
  name: string;
  sql: string;
}

interface TriggerDef {
  table: string;
  name: string;
  sql: string;
}

interface IndexDef {
  name: string;
  sql: string;
}

const TABLES: TableDef[] = [
  /* ==================== Domain 1: Identity & Access (3) ==================== */
  {
    name: "users",
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
        role TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'creator', 'admin')),
        display_name TEXT NOT NULL,
        handle TEXT,
        email TEXT,
        avatar_url TEXT,
        password_hash TEXT,
        preferences_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        last_seen_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
  },
  {
    name: "user_identities",
    sql: `
      CREATE TABLE IF NOT EXISTS user_identities (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('cowork_sso', 'email_password', 'google', 'github', 'apple', 'wechat')),
        provider_subject TEXT NOT NULL,
        provider_email TEXT,
        profile_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (provider, provider_subject)
      )
    `
  },
  {
    name: "refresh_sessions",
    sql: `
      CREATE TABLE IF NOT EXISTS refresh_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        family_id UUID NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        client_platform TEXT NOT NULL CHECK (client_platform IN ('web', 'ios', 'android')),
        device_id TEXT,
        user_agent TEXT,
        expires_at TIMESTAMPTZ NOT NULL,
        rotated_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
  },

  /* ==================== Domain 5: Blob Storage & Audit (2) ==================== */
  {
    name: "blobs",
    sql: `
      CREATE TABLE IF NOT EXISTS blobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        purpose TEXT NOT NULL CHECK (purpose IN ('source_upload', 'package_import', 'case_cover', 'scene_illustration', 'case_export', 'avatar', 'attachment')),
        storage_driver TEXT NOT NULL DEFAULT 'pg_lo' CHECK (storage_driver IN ('pg_lo', 's3')),
        lo_oid OID,
        storage_key TEXT,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
        sha256 TEXT NOT NULL,
        owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK (
          (storage_driver = 'pg_lo' AND lo_oid IS NOT NULL AND storage_key IS NULL)
          OR (storage_driver = 's3' AND storage_key IS NOT NULL AND lo_oid IS NULL)
        )
      )
    `
  },
  {
    name: "audit_events",
    sql: `
      CREATE TABLE IF NOT EXISTS audit_events (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id UUID,
        request_id TEXT,
        payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
  },

  /* ==================== Domain 2: Immutable Versioned Content (11) ==================== */
  {
    name: "cases",
    sql: `
      CREATE TABLE IF NOT EXISTS cases (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        synopsis TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'zh-CN',
        visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('bundled', 'private', 'unlisted', 'public')),
        owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        published_version_id UUID,
        cover_blob_id UUID REFERENCES blobs(id) ON DELETE SET NULL,
        source_title TEXT NOT NULL,
        source_author TEXT NOT NULL,
        rights_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (rights_status IN ('public_domain', 'licensed', 'original', 'needs_review', 'restricted')),
        rights_note TEXT NOT NULL DEFAULT '',
        tags TEXT[] NOT NULL DEFAULT '{}'::text[],
        archived_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
  },
  {
    name: "case_versions",
    sql: `
      CREATE TABLE IF NOT EXISTS case_versions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        version_no INTEGER NOT NULL CHECK (version_no >= 1),
        schema_version TEXT NOT NULL DEFAULT 'case-package/v2',
        content_hash TEXT NOT NULL,
        entry_chapter_key TEXT NOT NULL,
        entry_act_key TEXT NOT NULL,
        manifest_jsonb JSONB NOT NULL,
        global_context_jsonb JSONB NOT NULL,
        victims_jsonb JSONB NOT NULL,
        scenes_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        relationships_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        summary_stats_jsonb JSONB NOT NULL,
        published_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (case_id, version_no),
        UNIQUE (case_id, content_hash)
      )
    `
  },
  {
    name: "case_acts",
    sql: `
      CREATE TABLE IF NOT EXISTS case_acts (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        act_key TEXT NOT NULL,
        sort_order SMALLINT NOT NULL CHECK (sort_order >= 0),
        title TEXT NOT NULL,
        available_agent_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        visible_clue_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        locked_fact_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        conditions_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        PRIMARY KEY (case_version_id, act_key),
        UNIQUE (case_version_id, sort_order)
      )
    `
  },
  {
    name: "case_chapters",
    sql: `
      CREATE TABLE IF NOT EXISTS case_chapters (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        chapter_key TEXT NOT NULL,
        sort_order SMALLINT NOT NULL CHECK (sort_order >= 0),
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        body_markdown TEXT NOT NULL,
        paragraphs_jsonb JSONB NOT NULL,
        char_count INTEGER NOT NULL CHECK (char_count >= 0),
        available_from_start BOOLEAN NOT NULL DEFAULT true,
        unlock_act_key TEXT,
        PRIMARY KEY (case_version_id, chapter_key),
        UNIQUE (case_version_id, sort_order),
        FOREIGN KEY (case_version_id, unlock_act_key) REFERENCES case_acts(case_version_id, act_key)
      )
    `
  },
  {
    name: "case_agents",
    sql: `
      CREATE TABLE IF NOT EXISTS case_agents (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        agent_key TEXT NOT NULL,
        agent_type TEXT NOT NULL CHECK (agent_type IN ('general', 'npc')),
        sort_order SMALLINT NOT NULL CHECK (sort_order >= 0),
        name TEXT NOT NULL,
        public_role TEXT NOT NULL,
        aliases TEXT[] NOT NULL DEFAULT '{}'::text[],
        prompt_version TEXT NOT NULL DEFAULT 'agent-runtime/v3',
        avatar_blob_id UUID REFERENCES blobs(id) ON DELETE SET NULL,
        profile_jsonb JSONB NOT NULL,
        pressure_profile_jsonb JSONB NOT NULL,
        reveal_rules_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        PRIMARY KEY (case_version_id, agent_key)
      )
    `
  },
  {
    name: "case_facts",
    sql: `
      CREATE TABLE IF NOT EXISTS case_facts (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        fact_key TEXT NOT NULL,
        text TEXT NOT NULL,
        visibility TEXT NOT NULL CHECK (visibility IN ('public', 'unlocked', 'private', 'truth')),
        act_key TEXT,
        owner_agent_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        related_clue_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        keywords TEXT[] NOT NULL DEFAULT '{}'::text[],
        PRIMARY KEY (case_version_id, fact_key),
        FOREIGN KEY (case_version_id, act_key) REFERENCES case_acts(case_version_id, act_key)
      )
    `
  },
  {
    name: "case_clues",
    sql: `
      CREATE TABLE IF NOT EXISTS case_clues (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        clue_key TEXT NOT NULL,
        sort_order SMALLINT NOT NULL CHECK (sort_order >= 0),
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        tag TEXT NOT NULL CHECK (tag IN ('clue', 'testimony', 'doubt', 'contradiction')),
        source_label TEXT NOT NULL,
        unlock_hints TEXT[] NOT NULL DEFAULT '{}'::text[],
        unlock_rule_jsonb JSONB,
        PRIMARY KEY (case_version_id, clue_key)
      )
    `
  },
  {
    name: "case_contradictions",
    sql: `
      CREATE TABLE IF NOT EXISTS case_contradictions (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        contradiction_key TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        fact_keys TEXT[] NOT NULL CHECK (cardinality(fact_keys) >= 2),
        clue_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        agent_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        PRIMARY KEY (case_version_id, contradiction_key)
      )
    `
  },
  {
    name: "case_act_gates",
    sql: `
      CREATE TABLE IF NOT EXISTS case_act_gates (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        gate_key TEXT NOT NULL,
        from_act_key TEXT NOT NULL,
        to_act_key TEXT NOT NULL,
        requirements_jsonb JSONB NOT NULL,
        unlock_narrative TEXT NOT NULL,
        unlock_chapter_key TEXT,
        PRIMARY KEY (case_version_id, gate_key),
        CHECK (from_act_key <> to_act_key),
        FOREIGN KEY (case_version_id, from_act_key) REFERENCES case_acts(case_version_id, act_key),
        FOREIGN KEY (case_version_id, to_act_key) REFERENCES case_acts(case_version_id, act_key),
        FOREIGN KEY (case_version_id, unlock_chapter_key) REFERENCES case_chapters(case_version_id, chapter_key)
      )
    `
  },
  {
    name: "case_accusation_questions",
    sql: `
      CREATE TABLE IF NOT EXISTS case_accusation_questions (
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE CASCADE,
        question_key TEXT NOT NULL,
        sort_order SMALLINT NOT NULL CHECK (sort_order >= 0),
        prompt TEXT NOT NULL,
        answer_spec_jsonb JSONB NOT NULL,
        explanation TEXT NOT NULL,
        PRIMARY KEY (case_version_id, question_key),
        UNIQUE (case_version_id, sort_order)
      )
    `
  },
  {
    name: "case_truths",
    sql: `
      CREATE TABLE IF NOT EXISTS case_truths (
        case_version_id UUID PRIMARY KEY REFERENCES case_versions(id) ON DELETE CASCADE,
        culprit_agent_key TEXT,
        culprit_entity_name TEXT NOT NULL,
        culprit_kind TEXT NOT NULL DEFAULT 'npc' CHECK (culprit_kind IN ('npc', 'non_npc_entity', 'conspiracy', 'accident')),
        victim_key TEXT NOT NULL,
        motive TEXT NOT NULL,
        method TEXT NOT NULL,
        decisive_evidence_jsonb JSONB NOT NULL,
        CHECK ((culprit_kind = 'npc' AND culprit_agent_key IS NOT NULL) OR culprit_kind <> 'npc'),
        FOREIGN KEY (case_version_id, culprit_agent_key) REFERENCES case_agents(case_version_id, agent_key)
      )
    `
  },

  /* ==================== Domain 3: Server-Authoritative Gameplay (7) ==================== */
  {
    name: "game_saves",
    sql: `
      CREATE TABLE IF NOT EXISTS game_saves (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        case_version_id UUID NOT NULL REFERENCES case_versions(id) ON DELETE RESTRICT,
        slot_no SMALLINT NOT NULL DEFAULT 1 CHECK (slot_no >= 1),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'solved', 'abandoned')),
        current_act_key TEXT NOT NULL,
        current_chapter_key TEXT NOT NULL,
        state_version INTEGER NOT NULL DEFAULT 1 CHECK (state_version >= 1),
        last_turn_seq BIGINT NOT NULL DEFAULT 0,
        idempotency_key TEXT,
        stats_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        solved_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (user_id, case_id, slot_no),
        FOREIGN KEY (case_version_id, current_act_key) REFERENCES case_acts(case_version_id, act_key),
        FOREIGN KEY (case_version_id, current_chapter_key) REFERENCES case_chapters(case_version_id, chapter_key)
      )
    `
  },
  {
    name: "agent_sessions",
    sql: `
      CREATE TABLE IF NOT EXISTS agent_sessions (
        save_id UUID NOT NULL REFERENCES game_saves(id) ON DELETE CASCADE,
        case_version_id UUID NOT NULL,
        agent_key TEXT NOT NULL,
        pressure_level SMALLINT NOT NULL DEFAULT 0 CHECK (pressure_level >= 0),
        mood TEXT NOT NULL DEFAULT 'calm' CHECK (mood IN ('calm', 'guarded', 'cornered')),
        trust_level SMALLINT NOT NULL DEFAULT 0,
        turn_count INTEGER NOT NULL DEFAULT 0,
        confronted_at TIMESTAMPTZ,
        triggered_pressure_rules TEXT[] NOT NULL DEFAULT '{}'::text[],
        asked_topics_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (save_id, agent_key),
        FOREIGN KEY (case_version_id, agent_key) REFERENCES case_agents(case_version_id, agent_key)
      )
    `
  },
  {
    name: "investigation_turns",
    sql: `
      CREATE TABLE IF NOT EXISTS investigation_turns (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        save_id UUID NOT NULL REFERENCES game_saves(id) ON DELETE CASCADE,
        case_version_id UUID NOT NULL,
        agent_key TEXT NOT NULL,
        seq_no BIGINT,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'failed')),
        user_message TEXT NOT NULL,
        assistant_reply TEXT NOT NULL DEFAULT '',
        assistant_paragraphs_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        revealed_fact_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        discovered_clue_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        discovered_contradiction_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        scene_interaction_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
        act_gate_unlocked_key TEXT,
        pressure_delta SMALLINT NOT NULL DEFAULT 0,
        mood_after TEXT CHECK (mood_after IN ('calm', 'guarded', 'cornered')),
        guard_status TEXT NOT NULL DEFAULT 'passed' CHECK (guard_status IN ('passed', 'repaired', 'fallback')),
        guard_violations_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        model_id TEXT,
        latency_ms INTEGER,
        token_usage_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (save_id, idempotency_key),
        CHECK (
          (status = 'completed' AND seq_no IS NOT NULL)
          OR (status <> 'completed' AND seq_no IS NULL)
        ),
        FOREIGN KEY (case_version_id, agent_key) REFERENCES case_agents(case_version_id, agent_key),
        FOREIGN KEY (case_version_id, act_gate_unlocked_key) REFERENCES case_act_gates(case_version_id, gate_key)
      )
    `
  },
  {
    name: "save_discoveries",
    sql: `
      CREATE TABLE IF NOT EXISTS save_discoveries (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        save_id UUID NOT NULL REFERENCES game_saves(id) ON DELETE CASCADE,
        discovery_type TEXT NOT NULL CHECK (discovery_type IN ('clue', 'fact', 'contradiction', 'scene_interaction', 'act_unlocked', 'chapter_unlocked')),
        entity_key TEXT NOT NULL,
        discovered_via TEXT NOT NULL CHECK (discovered_via IN ('opening_seed', 'chapter_read', 'agent_turn', 'scene_inspect', 'act_gate', 'system')),
        source_turn_id UUID REFERENCES investigation_turns(id) ON DELETE SET NULL,
        metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        discovered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (save_id, discovery_type, entity_key)
      )
    `
  },
  {
    name: "player_notes",
    sql: `
      CREATE TABLE IF NOT EXISTS player_notes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        save_id UUID NOT NULL REFERENCES game_saves(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        tag TEXT NOT NULL DEFAULT 'clue' CHECK (tag IN ('comment', 'clue', 'testimony', 'doubt', 'contradiction')),
        source_label TEXT NOT NULL DEFAULT '手动记录',
        idempotency_key TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        deleted_at TIMESTAMPTZ
      )
    `
  },
  {
    name: "text_highlights",
    sql: `
      CREATE TABLE IF NOT EXISTS text_highlights (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        save_id UUID NOT NULL REFERENCES game_saves(id) ON DELETE CASCADE,
        note_id UUID REFERENCES player_notes(id) ON DELETE SET NULL,
        target_type TEXT NOT NULL CHECK (target_type IN ('chapter', 'turn')),
        target_id TEXT NOT NULL,
        paragraph_index INTEGER NOT NULL CHECK (paragraph_index >= 0),
        char_start INTEGER NOT NULL CHECK (char_start >= 0),
        char_end INTEGER NOT NULL CHECK (char_end > char_start),
        quote_text TEXT NOT NULL,
        quote_sha256 TEXT NOT NULL,
        prefix_context TEXT NOT NULL DEFAULT '',
        suffix_context TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT 'amber' CHECK (color IN ('amber', 'sage', 'crimson', 'slate')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        deleted_at TIMESTAMPTZ
      )
    `
  },
  {
    name: "accusation_attempts",
    sql: `
      CREATE TABLE IF NOT EXISTS accusation_attempts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        save_id UUID NOT NULL REFERENCES game_saves(id) ON DELETE CASCADE,
        case_version_id UUID NOT NULL,
        attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
        question_key TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        submitted_answer TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK (verdict IN ('correct', 'partial', 'wrong')),
        score NUMERIC(4, 3) NOT NULL CHECK (score BETWEEN 0 AND 1),
        grading_mode TEXT NOT NULL CHECK (grading_mode IN ('deterministic', 'llm_rubric', 'hybrid')),
        feedback TEXT NOT NULL,
        solved_case BOOLEAN NOT NULL DEFAULT false,
        recap_snapshot_jsonb JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (save_id, idempotency_key),
        FOREIGN KEY (case_version_id, question_key) REFERENCES case_accusation_questions(case_version_id, question_key)
      )
    `
  },

  /* ==================== Domain 4: Studio Authoring & Async Job DAG (4) ==================== */
  {
    name: "studio_drafts",
    sql: `
      CREATE TABLE IF NOT EXISTS studio_drafts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        base_version_id UUID REFERENCES case_versions(id) ON DELETE SET NULL,
        origin TEXT NOT NULL CHECK (origin IN ('generated_from_source', 'uploaded_package', 'forked_version', 'manual')),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validating', 'ready', 'published', 'archived')),
        revision_no INTEGER NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
        idempotency_key TEXT,
        package_jsonb JSONB NOT NULL,
        adaptation_meta_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        validation_report_jsonb JSONB NOT NULL DEFAULT '{"ok":false,"fatalCount":1,"warningCount":0,"issues":[]}'::jsonb,
        fatal_issue_count INTEGER GENERATED ALWAYS AS (
          COALESCE((validation_report_jsonb->>'fatalCount')::int, 1)
        ) STORED,
        is_publishable BOOLEAN GENERATED ALWAYS AS (
          status IN ('ready', 'published')
          AND COALESCE((validation_report_jsonb->>'ok')::boolean, false) = true
          AND COALESCE((validation_report_jsonb->>'fatalCount')::int, 1) = 0
        ) STORED,
        published_version_id UUID REFERENCES case_versions(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
  },
  {
    name: "studio_draft_revisions",
    sql: `
      CREATE TABLE IF NOT EXISTS studio_draft_revisions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        draft_id UUID NOT NULL REFERENCES studio_drafts(id) ON DELETE CASCADE,
        revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
        parent_revision_no INTEGER,
        source TEXT NOT NULL CHECK (source IN ('initial_import', 'ai_adaptation', 'manual_edit', 'copilot_patch', 'undo_restore')),
        author_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        target_node_ref TEXT,
        comment TEXT NOT NULL DEFAULT '',
        patch_ops_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        reverse_patch_ops_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        snapshot_jsonb JSONB,
        diff_summary_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (draft_id, revision_no)
      )
    `
  },
  {
    name: "studio_jobs",
    sql: `
      CREATE TABLE IF NOT EXISTS studio_jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        job_type TEXT NOT NULL CHECK (job_type IN ('source_to_case', 'package_import', 'copilot_patch', 'fairness_validate', 'generate_cover_art', 'package_export')),
        owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        draft_id UUID REFERENCES studio_drafts(id) ON DELETE SET NULL,
        input_blob_id UUID REFERENCES blobs(id) ON DELETE SET NULL,
        output_blob_id UUID REFERENCES blobs(id) ON DELETE SET NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
        priority SMALLINT NOT NULL DEFAULT 100,
        attempt SMALLINT NOT NULL DEFAULT 0,
        max_attempts SMALLINT NOT NULL DEFAULT 3,
        progress_pct SMALLINT NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
        current_step TEXT NOT NULL DEFAULT 'queued',
        locked_by TEXT,
        locked_until TIMESTAMPTZ,
        run_after TIMESTAMPTZ NOT NULL DEFAULT now(),
        payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        result_jsonb JSONB,
        error_code TEXT,
        error_detail_jsonb JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        started_at TIMESTAMPTZ,
        finished_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (owner_user_id, idempotency_key)
      )
    `
  },
  {
    name: "studio_job_steps",
    sql: `
      CREATE TABLE IF NOT EXISTS studio_job_steps (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id UUID NOT NULL REFERENCES studio_jobs(id) ON DELETE CASCADE,
        step_key TEXT NOT NULL,
        step_order SMALLINT NOT NULL CHECK (step_order >= 0),
        label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'skipped')),
        attempt SMALLINT NOT NULL DEFAULT 0,
        output_jsonb JSONB,
        token_usage_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        latency_ms INTEGER,
        error_message TEXT,
        started_at TIMESTAMPTZ,
        finished_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (job_id, step_key),
        UNIQUE (job_id, step_order)
      )
    `
  }
];

const POST_CONSTRAINTS: ConstraintDef[] = [
  {
    table: "cases",
    name: "fk_cases_published_version",
    sql: `
      ALTER TABLE cases
      ADD CONSTRAINT fk_cases_published_version
      FOREIGN KEY (published_version_id) REFERENCES case_versions(id) ON DELETE SET NULL
    `
  },
  {
    table: "case_versions",
    name: "fk_case_versions_entry_act",
    sql: `
      ALTER TABLE case_versions
      ADD CONSTRAINT fk_case_versions_entry_act
      FOREIGN KEY (id, entry_act_key) REFERENCES case_acts(case_version_id, act_key)
      DEFERRABLE INITIALLY DEFERRED
    `
  },
  {
    table: "case_versions",
    name: "fk_case_versions_entry_chapter",
    sql: `
      ALTER TABLE case_versions
      ADD CONSTRAINT fk_case_versions_entry_chapter
      FOREIGN KEY (id, entry_chapter_key) REFERENCES case_chapters(case_version_id, chapter_key)
      DEFERRABLE INITIALLY DEFERRED
    `
  }
];

const TRIGGERS: TriggerDef[] = [
  {
    table: "blobs",
    name: "trg_blobs_lo_cleanup",
    sql: `
      CREATE TRIGGER trg_blobs_lo_cleanup
      BEFORE UPDATE OR DELETE ON blobs
      FOR EACH ROW
      WHEN (OLD.lo_oid IS NOT NULL)
      EXECUTE FUNCTION lo_manage(lo_oid)
    `
  }
];

const INDEXES: IndexDef[] = [
  /* Identity & Access */
  {
    name: "uq_users_email_active",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_email_active ON users (lower(email)) WHERE email IS NOT NULL AND status <> 'deleted'`
  },
  {
    name: "idx_user_identities_user",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_user_identities_user ON user_identities (user_id)`
  },
  {
    name: "idx_refresh_sessions_user_active",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_refresh_sessions_user_active ON refresh_sessions (user_id, expires_at) WHERE revoked_at IS NULL`
  },
  {
    name: "idx_refresh_sessions_family",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_refresh_sessions_family ON refresh_sessions (family_id)`
  },

  /* Blobs & Audit */
  {
    name: "uq_blobs_system_seed_sha256",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_blobs_system_seed_sha256 ON blobs (purpose, sha256) WHERE owner_user_id IS NULL`
  },
  {
    name: "idx_blobs_owner_created",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_blobs_owner_created ON blobs (owner_user_id, created_at DESC) WHERE owner_user_id IS NOT NULL`
  },
  {
    name: "idx_blobs_sha256_purpose",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_blobs_sha256_purpose ON blobs (sha256, purpose)`
  },
  {
    name: "idx_audit_events_entity",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_events_entity ON audit_events (entity_type, entity_id, created_at DESC)`
  },
  {
    name: "idx_audit_events_actor",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_events_actor ON audit_events (actor_user_id, created_at DESC) WHERE actor_user_id IS NOT NULL`
  },

  /* Immutable Versioned Content */
  {
    name: "idx_cases_shelf",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cases_shelf ON cases (visibility, updated_at DESC) WHERE published_version_id IS NOT NULL AND archived_at IS NULL`
  },
  {
    name: "idx_cases_owner",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cases_owner ON cases (owner_user_id, updated_at DESC) WHERE archived_at IS NULL`
  },
  {
    name: "idx_case_versions_case_ver",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_case_versions_case_ver ON case_versions (case_id, version_no DESC)`
  },
  {
    name: "uq_case_agents_one_general",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_case_agents_one_general ON case_agents (case_version_id) WHERE agent_type = 'general'`
  },
  {
    name: "idx_case_facts_version_vis",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_case_facts_version_vis ON case_facts (case_version_id, visibility)`
  },

  /* Server-Authoritative Gameplay */
  {
    name: "idx_game_saves_user_played",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_game_saves_user_played ON game_saves (user_id, last_played_at DESC)`
  },
  {
    name: "idx_game_saves_user_case_status",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_game_saves_user_case_status ON game_saves (user_id, case_id, status, last_played_at DESC)`
  },
  {
    name: "uq_game_saves_idempotency",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_game_saves_idempotency ON game_saves (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
  },
  {
    name: "idx_save_discoveries_save_time",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_save_discoveries_save_time ON save_discoveries (save_id, discovered_at ASC)`
  },
  {
    name: "uq_turns_save_seq",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_turns_save_seq ON investigation_turns (save_id, seq_no) WHERE seq_no IS NOT NULL`
  },
  {
    name: "uq_turns_one_in_progress",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_turns_one_in_progress ON investigation_turns (save_id) WHERE status = 'in_progress'`
  },
  {
    name: "idx_turns_save_agent_seq",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_turns_save_agent_seq ON investigation_turns (save_id, agent_key, seq_no DESC) WHERE status = 'completed'`
  },
  {
    name: "idx_turns_save_seq_completed",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_turns_save_seq_completed ON investigation_turns (save_id, seq_no ASC) WHERE status = 'completed'`
  },
  {
    name: "idx_player_notes_active",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_player_notes_active ON player_notes (save_id, updated_at DESC) WHERE deleted_at IS NULL`
  },
  {
    name: "idx_player_notes_sync",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_player_notes_sync ON player_notes (save_id, updated_at ASC)`
  },
  {
    name: "uq_player_notes_idempotency",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_player_notes_idempotency ON player_notes (save_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
  },
  {
    name: "idx_text_highlights_target",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_text_highlights_target ON text_highlights (save_id, target_type, target_id, paragraph_index, char_start) WHERE deleted_at IS NULL`
  },
  {
    name: "idx_text_highlights_sync",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_text_highlights_sync ON text_highlights (save_id, updated_at ASC)`
  },
  {
    name: "idx_text_highlights_note",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_text_highlights_note ON text_highlights (note_id) WHERE note_id IS NOT NULL`
  },
  {
    name: "idx_accusation_attempts_save",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accusation_attempts_save ON accusation_attempts (save_id, attempt_no DESC, created_at ASC)`
  },

  /* Studio Authoring & Async Job DAG */
  {
    name: "idx_studio_drafts_owner",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_drafts_owner ON studio_drafts (owner_user_id, status, updated_at DESC)`
  },
  {
    name: "idx_studio_drafts_case",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_drafts_case ON studio_drafts (case_id, updated_at DESC)`
  },
  {
    name: "uq_studio_drafts_idempotency",
    sql: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_studio_drafts_idempotency ON studio_drafts (owner_user_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
  },
  {
    name: "idx_studio_draft_revisions_draft",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_draft_revisions_draft ON studio_draft_revisions (draft_id, revision_no DESC)`
  },
  {
    name: "idx_studio_jobs_claimable",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_jobs_claimable ON studio_jobs (priority ASC, run_after ASC, created_at ASC) WHERE status IN ('queued', 'running')`
  },
  {
    name: "idx_studio_jobs_owner",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_jobs_owner ON studio_jobs (owner_user_id, created_at DESC)`
  },
  {
    name: "idx_studio_jobs_draft",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_jobs_draft ON studio_jobs (draft_id, created_at DESC) WHERE draft_id IS NOT NULL`
  },
  {
    name: "idx_studio_job_steps_order",
    sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_studio_job_steps_order ON studio_job_steps (job_id, step_order ASC)`
  }
];

async function ensureLoExtension(client: Client, log: (msg: string) => void): Promise<void> {
  const existing = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'lo') AS exists`
  );
  if (!existing.rows[0]?.exists) {
    log("[init_db] step: extension lo");
    await client.query(`CREATE EXTENSION IF NOT EXISTS lo`);
  }
}

async function ensureTable(
  client: Client,
  def: TableDef,
  log: (msg: string) => void
): Promise<boolean> {
  const check = await client.query<{ oid: string | null }>(
    `SELECT to_regclass($1) AS oid`,
    [`public.${def.name}`]
  );
  if (check.rows[0]?.oid !== null && check.rows[0]?.oid !== undefined) {
    return false;
  }
  log(`[init_db] step: table ${def.name}`);
  await client.query(def.sql);
  return true;
}

async function ensureConstraint(
  client: Client,
  def: ConstraintDef,
  log: (msg: string) => void
): Promise<boolean> {
  const check = await client.query<{ exists: boolean }>(
    `
      SELECT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public' AND t.relname = $1 AND c.conname = $2
      ) AS exists
    `,
    [def.table, def.name]
  );
  if (check.rows[0]?.exists) {
    return false;
  }
  log(`[init_db] step: constraint ${def.table}.${def.name}`);
  await client.query(def.sql);
  return true;
}

async function ensureTrigger(
  client: Client,
  def: TriggerDef,
  log: (msg: string) => void
): Promise<boolean> {
  const check = await client.query<{ exists: boolean }>(
    `
      SELECT EXISTS (
        SELECT 1
        FROM pg_trigger tg
        JOIN pg_class t ON t.oid = tg.tgrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = $1
          AND tg.tgname = $2
          AND NOT tg.tgisinternal
      ) AS exists
    `,
    [def.table, def.name]
  );
  if (check.rows[0]?.exists) {
    return false;
  }
  log(`[init_db] step: trigger ${def.table}.${def.name}`);
  await client.query(def.sql);
  return true;
}

async function ensureIndex(
  client: Client,
  def: IndexDef,
  log: (msg: string) => void
): Promise<boolean> {
  const check = await client.query<{ indisvalid: boolean | null }>(
    `
      SELECT i.indisvalid
      FROM pg_class c
      LEFT JOIN pg_index i ON i.indexrelid = c.oid
      WHERE c.oid = to_regclass($1)
    `,
    [`public.${def.name}`]
  );
  if (check.rows.length === 0) {
    log(`[init_db] step: index ${def.name}`);
    await client.query(def.sql);
    return true;
  }
  if (check.rows[0]?.indisvalid !== true) {
    throw new Error(
      `[init_db] Index ${def.name} exists but is invalid (indisvalid=${String(check.rows[0]?.indisvalid)}). ` +
        `Drop it with "DROP INDEX CONCURRENTLY IF EXISTS ${def.name}" and re-run init_db.`
    );
  }
  return false;
}

/**
 * Rolling-upgrade safe PostgreSQL 16 schema initializer.
 * - Acquires a constant session advisory lock (fails loud if another init_db holds it).
 * - Checks pg catalogs before every DDL step to avoid lock queuing against active old pods.
 * - Executes every statement in standalone autocommit (ZERO DO $$, ZERO big BEGIN blocks).
 * - Creates every secondary/partial index with CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS.
 *
 * Caller is responsible for closing the dedicated pg.Client in a finally block so the
 * session advisory lock is always released.
 */
export async function initDb(
  client: Client,
  options: InitDbOptions = {}
): Promise<InitDbResult> {
  const log = options.logger ?? (() => {});

  const lockRes = await client.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_lock($1, $2) AS locked`,
    [INIT_LOCK_CLASS_ID, INIT_LOCK_OBJ_ID]
  );
  if (!lockRes.rows[0]?.locked) {
    throw new Error(
      `[init_db] Another init_db process currently holds advisory lock (${INIT_LOCK_CLASS_ID}, ${INIT_LOCK_OBJ_ID}); aborting deploy.`
    );
  }

  const result: InitDbResult = {
    tablesCreated: [],
    tablesSkipped: [],
    constraintsAdded: [],
    triggersCreated: [],
    indexesCreated: [],
    indexesSkipped: []
  };

  await ensureLoExtension(client, log);

  for (const tableDef of TABLES) {
    const created = await ensureTable(client, tableDef, log);
    if (created) {
      result.tablesCreated.push(tableDef.name);
    } else {
      result.tablesSkipped.push(tableDef.name);
    }
  }

  for (const constraintDef of POST_CONSTRAINTS) {
    const added = await ensureConstraint(client, constraintDef, log);
    if (added) {
      result.constraintsAdded.push(constraintDef.name);
    }
  }

  for (const triggerDef of TRIGGERS) {
    const created = await ensureTrigger(client, triggerDef, log);
    if (created) {
      result.triggersCreated.push(triggerDef.name);
    }
  }

  for (const indexDef of INDEXES) {
    const created = await ensureIndex(client, indexDef, log);
    if (created) {
      result.indexesCreated.push(indexDef.name);
    } else {
      result.indexesSkipped.push(indexDef.name);
    }
  }

  return result;
}

/**
 * Convenience entry point for install.sh / CLI scripts:
 * opens a dedicated bounded-timeout Client, runs initDb, and always closes it in finally.
 */
export async function runInitDb(
  config: PostgresConnectionConfig,
  options: InitDbOptions = {}
): Promise<InitDbResult> {
  const client = createInitPgClient(config);
  try {
    await client.connect();
    return await initDb(client, options);
  } finally {
    await client.end();
  }
}

export const EXPECTED_TABLE_NAMES: readonly string[] = TABLES.map((t) => t.name);
