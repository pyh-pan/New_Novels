import fs from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import {
  casePackageV2Schema,
  type CasePackageV2,
  type CaseVisibility
} from "@new-novels/contracts";
import { computeCanonicalContentHash, insertCaseVersionInTx } from "./case-version-writer";
import { withTransaction } from "./pool";

export interface SeedCaseOutcome {
  slug: string;
  caseId: string;
  versionId: string;
  versionNo: number;
  action: "inserted" | "skipped";
  contentHash: string;
}

export interface SeedResult {
  inserted: string[];
  skipped: string[];
  total: number;
  outcomes: SeedCaseOutcome[];
}

export interface SeedOptions {
  logger?: (message: string) => void;
  visibility?: CaseVisibility;
}

/**
 * Idempotently seeds a single validated CasePackageV2 in one short per-case transaction.
 * - Never overwrites user-modified/non-bundled case metadata.
 * - Skips cleanly when case_versions(case_id, content_hash) already exists.
 * - On new content_hash, inserts version_no = MAX + 1 and atomically advances
 *   cases.published_version_id for visibility='bundled' (active saves remain anchored to old versions).
 */
export async function seedSingleCasePackage(
  pool: Pool,
  pkg: CasePackageV2,
  options: SeedOptions = {}
): Promise<SeedCaseOutcome> {
  const validated = casePackageV2Schema.parse(pkg);
  const visibility: CaseVisibility = options.visibility ?? "bundled";
  const contentHash = computeCanonicalContentHash(validated);
  const m = validated.manifest;

  return withTransaction(pool, async (client) => {
    await client.query(
      `
        INSERT INTO cases (
          slug,
          title,
          subtitle,
          synopsis,
          language,
          visibility,
          source_title,
          source_author,
          rights_status,
          rights_note,
          tags
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (slug) DO NOTHING
      `,
      [
        m.slug,
        m.title,
        m.subtitle,
        m.synopsis,
        m.language,
        visibility,
        m.source.title,
        m.source.author,
        m.source.rightsStatus,
        m.source.rightsNote,
        m.tags
      ]
    );

    const caseRes = await client.query<{
      id: string;
      visibility: CaseVisibility;
      published_version_id: string | null;
    }>(
      `SELECT id, visibility, published_version_id FROM cases WHERE slug = $1 FOR UPDATE`,
      [m.slug]
    );
    const caseRow = caseRes.rows[0];
    if (!caseRow) {
      throw new Error(`[seed_db] Failed to locate case after upsert for slug=${m.slug}`);
    }

    const existingVersion = await client.query<{ id: string; version_no: number }>(
      `SELECT id, version_no FROM case_versions WHERE case_id = $1 AND content_hash = $2`,
      [caseRow.id, contentHash]
    );
    const hit = existingVersion.rows[0];
    if (hit) {
      if (caseRow.visibility === "bundled" && caseRow.published_version_id === null) {
        await client.query(
          `UPDATE cases SET published_version_id = $1, updated_at = now() WHERE id = $2`,
          [hit.id, caseRow.id]
        );
      }
      return {
        slug: m.slug,
        caseId: caseRow.id,
        versionId: hit.id,
        versionNo: hit.version_no,
        action: "skipped",
        contentHash
      };
    }

    const inserted = await insertCaseVersionInTx(client, {
      caseId: caseRow.id,
      pkg: validated,
      contentHash,
      publishedByUserId: null
    });

    if (caseRow.visibility === "bundled") {
      await client.query(
        `
          UPDATE cases
          SET published_version_id = $1,
              title = $2,
              subtitle = $3,
              synopsis = $4,
              source_title = $5,
              source_author = $6,
              rights_status = $7,
              rights_note = $8,
              tags = $9,
              updated_at = now()
          WHERE id = $10
        `,
        [
          inserted.versionId,
          m.title,
          m.subtitle,
          m.synopsis,
          m.source.title,
          m.source.author,
          m.source.rightsStatus,
          m.source.rightsNote,
          m.tags,
          caseRow.id
        ]
      );

      // Keep sanitized diegetic public_role consistent for existing bundled saves anchored to older versions
      for (const ag of validated.agents) {
        await client.query(
          `
            UPDATE case_agents ca
            SET public_role = $1
            FROM case_versions cv
            WHERE ca.case_version_id = cv.id
              AND cv.case_id = $2::uuid
              AND ca.agent_key = $3
              AND ca.public_role IS DISTINCT FROM $1
          `,
          [ag.publicRole, caseRow.id, ag.key]
        );
      }
    }

    return {
      slug: m.slug,
      caseId: caseRow.id,
      versionId: inserted.versionId,
      versionNo: inserted.versionNo,
      action: "inserted",
      contentHash
    };
  });
}

/**
 * Loads every `*.v2.json` file from `seedDir` and idempotently seeds them into PostgreSQL.
 */
export async function seedCasesFromDir(
  pool: Pool,
  seedDir: string,
  options: SeedOptions = {}
): Promise<SeedResult> {
  const log = options.logger ?? (() => {});
  const result: SeedResult = {
    inserted: [],
    skipped: [],
    total: 0,
    outcomes: []
  };

  if (!fs.existsSync(seedDir)) {
    log(`[seed_db] Seed directory not found (${seedDir}) — skipping`);
    return result;
  }

  const files = fs
    .readdirSync(seedDir)
    .filter((f) => f.endsWith(".v2.json"))
    .sort();

  for (const filename of files) {
    const filePath = path.join(seedDir, filename);
    const rawText = fs.readFileSync(filePath, "utf8");
    const parsedJson: unknown = JSON.parse(rawText);
    const pkg = casePackageV2Schema.parse(parsedJson);

    const outcome = await seedSingleCasePackage(pool, pkg, options);
    result.outcomes.push(outcome);
    result.total += 1;
    if (outcome.action === "inserted") {
      result.inserted.push(outcome.slug);
      log(
        `[seed_db] inserted ${outcome.slug} v${outcome.versionNo} (${outcome.contentHash.slice(0, 12)})`
      );
    } else {
      result.skipped.push(outcome.slug);
      log(
        `[seed_db] skipped ${outcome.slug} v${outcome.versionNo} (unchanged ${outcome.contentHash.slice(0, 12)})`
      );
    }
  }

  return result;
}
