import crypto from "node:crypto";
import type { PoolClient } from "pg";
import type { CasePackageV2 } from "@new-novels/contracts";

export interface CaseSummaryStats {
  chapters: number;
  agents: number;
  acts: number;
  clues: number;
  estimatedMinutes: number;
}

export interface InsertedCaseVersion {
  versionId: string;
  versionNo: number;
  publishedAt: string;
  contentHash: string;
  stats: CaseSummaryStats;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const v = record[key];
      if (v !== undefined) {
        sorted[key] = canonicalizeValue(v);
      }
    }
    return sorted;
  }
  return value;
}

export function computeCanonicalContentHash(pkg: CasePackageV2): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(pkg));
  return crypto.createHash("sha256").update(canonicalJson, "utf8").digest("hex");
}

export function computeCaseSummaryStats(pkg: CasePackageV2): CaseSummaryStats {
  const totalChars = pkg.chapters.reduce(
    (acc, ch) => acc + ch.paragraphs.reduce((pAcc, p) => pAcc + p.charCount, 0),
    0
  );
  const readingMinutes = Math.ceil(totalChars / 500);
  const investigationMinutes = pkg.agents.filter((a) => a.type === "npc").length * 4;
  const estimatedMinutes = Math.max(10, readingMinutes + investigationMinutes);

  return {
    chapters: pkg.chapters.length,
    agents: pkg.agents.length,
    acts: pkg.acts.length,
    clues: pkg.clues.length,
    estimatedMinutes
  };
}

/**
 * Inserts an immutable case_version and all 9 normalized child tables atomically inside
 * the caller's short transaction. Deferred FKs on case_versions(id, entry_act_key) and
 * case_versions(id, entry_chapter_key) are verified by PostgreSQL on COMMIT.
 */
export async function insertCaseVersionInTx(
  client: PoolClient,
  params: {
    caseId: string;
    pkg: CasePackageV2;
    contentHash?: string;
    publishedByUserId: string | null;
  }
): Promise<InsertedCaseVersion> {
  const { caseId, pkg, publishedByUserId } = params;
  const contentHash = params.contentHash ?? computeCanonicalContentHash(pkg);
  const stats = computeCaseSummaryStats(pkg);

  // Serialize version_no allocation per case.
  await client.query(`SELECT id FROM cases WHERE id = $1 FOR UPDATE`, [caseId]);

  const maxVerRes = await client.query<{ next_ver: number }>(
    `SELECT COALESCE(MAX(version_no), 0) + 1 AS next_ver FROM case_versions WHERE case_id = $1`,
    [caseId]
  );
  const nextVersionNo = Number(maxVerRes.rows[0]?.next_ver ?? 1);

  const versionRes = await client.query<{ id: string; published_at: Date }>(
    `
      INSERT INTO case_versions (
        case_id,
        version_no,
        schema_version,
        content_hash,
        entry_chapter_key,
        entry_act_key,
        manifest_jsonb,
        global_context_jsonb,
        victims_jsonb,
        scenes_jsonb,
        relationships_jsonb,
        summary_stats_jsonb,
        published_by_user_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, $13)
      RETURNING id, published_at
    `,
    [
      caseId,
      nextVersionNo,
      pkg.manifest.schemaVersion,
      contentHash,
      pkg.manifest.entryChapterKey,
      pkg.manifest.entryActKey,
      JSON.stringify(pkg.manifest),
      JSON.stringify(pkg.globalContext),
      JSON.stringify(pkg.victims),
      JSON.stringify(pkg.scenes),
      JSON.stringify(pkg.relationships),
      JSON.stringify(stats),
      publishedByUserId
    ]
  );

  const versionRow = versionRes.rows[0];
  if (!versionRow) {
    throw new Error("Failed to insert case_versions row");
  }
  const versionId = versionRow.id;

  // 1. case_acts
  for (const act of pkg.acts) {
    await client.query(
      `
        INSERT INTO case_acts (
          case_version_id,
          act_key,
          sort_order,
          title,
          available_agent_keys,
          visible_clue_keys,
          locked_fact_keys,
          conditions_jsonb
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
      `,
      [
        versionId,
        act.key,
        act.sortOrder,
        act.title,
        act.availableAgentKeys,
        [],
        act.lockedFactKeys,
        JSON.stringify({
          summary: act.summary,
          entryBeats: act.entryBeats
        })
      ]
    );
  }

  // 2. case_chapters
  for (const ch of pkg.chapters) {
    const charCount = ch.paragraphs.reduce((acc, p) => acc + p.charCount, 0);
    await client.query(
      `
        INSERT INTO case_chapters (
          case_version_id,
          chapter_key,
          sort_order,
          title,
          subtitle,
          body_markdown,
          paragraphs_jsonb,
          char_count,
          available_from_start,
          unlock_act_key
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
      `,
      [
        versionId,
        ch.key,
        ch.sortOrder,
        ch.title,
        ch.subtitle,
        ch.bodyMarkdown,
        JSON.stringify(ch.paragraphs),
        charCount,
        ch.availableFromStart,
        ch.unlockActKey
      ]
    );
  }

  // 3. case_agents
  for (const agent of pkg.agents) {
    const profilePayload = {
      lieStrategy: agent.lieStrategy,
      personality: agent.personality,
      emotionalArc: agent.emotionalArc,
      styleAnchors: agent.styleAnchors,
      publicBackground: agent.publicBackground,
      coverStory: agent.coverStory,
      deflectionDirectives: agent.deflectionDirectives,
      guardrailSecrets: agent.guardrailSecrets
    };
    await client.query(
      `
        INSERT INTO case_agents (
          case_version_id,
          agent_key,
          agent_type,
          sort_order,
          name,
          public_role,
          aliases,
          prompt_version,
          avatar_blob_id,
          profile_jsonb,
          pressure_profile_jsonb,
          reveal_rules_jsonb
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9::jsonb, $10::jsonb, $11::jsonb)
      `,
      [
        versionId,
        agent.key,
        agent.type,
        agent.sortOrder,
        agent.name,
        agent.publicRole,
        agent.aliases,
        agent.promptVersion,
        JSON.stringify(profilePayload),
        JSON.stringify(agent.pressureProfile),
        JSON.stringify(agent.revealRules)
      ]
    );
  }

  // 4. case_facts
  for (const fact of pkg.facts) {
    await client.query(
      `
        INSERT INTO case_facts (
          case_version_id,
          fact_key,
          text,
          visibility,
          act_key,
          owner_agent_keys,
          related_clue_keys,
          keywords
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `,
      [
        versionId,
        fact.key,
        fact.text,
        fact.visibility,
        fact.actKey,
        fact.ownerAgentKeys,
        fact.relatedClueKeys,
        fact.keywords
      ]
    );
  }

  // 5. case_clues
  for (const clue of pkg.clues) {
    await client.query(
      `
        INSERT INTO case_clues (
          case_version_id,
          clue_key,
          sort_order,
          title,
          text,
          tag,
          source_label,
          unlock_hints,
          unlock_rule_jsonb
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
      `,
      [
        versionId,
        clue.key,
        clue.sortOrder,
        clue.title,
        clue.text,
        clue.tag,
        clue.sourceLabel,
        clue.unlockHints,
        JSON.stringify(clue.unlockRule)
      ]
    );
  }

  // 6. case_contradictions
  for (const c of pkg.contradictions) {
    await client.query(
      `
        INSERT INTO case_contradictions (
          case_version_id,
          contradiction_key,
          title,
          description,
          fact_keys,
          clue_keys,
          agent_keys
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [versionId, c.key, c.title, c.description, c.factKeys, c.clueKeys, c.agentKeys]
    );
  }

  // 7. case_act_gates
  for (const gate of pkg.actGates) {
    const requirements = {
      requiredClueKeys: gate.requiredClueKeys,
      requiredFactKeys: gate.requiredFactKeys,
      requiredContradictionKeys: gate.requiredContradictionKeys,
      requiredNpcInteractions: gate.requiredNpcInteractions,
      requiredSceneInteractions: gate.requiredSceneInteractions
    };
    await client.query(
      `
        INSERT INTO case_act_gates (
          case_version_id,
          gate_key,
          from_act_key,
          to_act_key,
          requirements_jsonb,
          unlock_narrative,
          unlock_chapter_key
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
      `,
      [
        versionId,
        gate.key,
        gate.fromActKey,
        gate.toActKey,
        JSON.stringify(requirements),
        gate.unlockNarrative,
        gate.unlockChapterKey
      ]
    );
  }

  // 8. case_accusation_questions
  for (const q of pkg.accusationQuestions) {
    await client.query(
      `
        INSERT INTO case_accusation_questions (
          case_version_id,
          question_key,
          sort_order,
          prompt,
          answer_spec_jsonb,
          explanation
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
      `,
      [versionId, q.key, q.sortOrder, q.prompt, JSON.stringify(q.answerSpec), q.explanation]
    );
  }

  // 9. case_truths
  await client.query(
    `
      INSERT INTO case_truths (
        case_version_id,
        culprit_agent_key,
        culprit_entity_name,
        culprit_kind,
        victim_key,
        motive,
        method,
        decisive_evidence_jsonb
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
    `,
    [
      versionId,
      pkg.truth.culpritAgentKey,
      pkg.truth.culpritEntityName,
      pkg.truth.culpritKind,
      pkg.truth.victimKey,
      pkg.truth.motive,
      pkg.truth.method,
      JSON.stringify(pkg.truth.decisiveEvidenceKeys)
    ]
  );

  return {
    versionId,
    versionNo: nextVersionNo,
    publishedAt: versionRow.published_at.toISOString(),
    contentHash,
    stats
  };
}
