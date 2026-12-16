import crypto from "node:crypto";
import type { Pool } from "pg";
import type {
  BlobPurpose,
  BlobReadResult,
  BlobRecord,
  BlobSaveInput,
  BlobStoragePort
} from "@new-novels/ports";

// PostgreSQL Large Object open flags (libpq/libpq-fs.h)
const INV_WRITE = 0x20000;
const INV_READ = 0x40000;
const LO_CHUNK_BYTES = 65536; // 64 KiB

interface RawBlobDbRow {
  id: string;
  purpose: BlobPurpose;
  storage_driver: "pg_lo" | "s3";
  lo_oid: string | number | null;
  storage_key: string | null;
  filename: string;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  owner_user_id: string | null;
  created_at: Date;
}

function mapBlobRow(row: RawBlobDbRow): BlobRecord {
  return {
    id: row.id,
    purpose: row.purpose,
    storageDriver: row.storage_driver,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    ownerUserId: row.owner_user_id,
    createdAt: row.created_at.toISOString()
  };
}

/**
 * Pure native PostgreSQL Large Object BlobStoragePort.
 * Uses lo_create / lo_open / chunked lowrite / loread / lo_close inside short transactions.
 * Deletion relies on `trg_blobs_lo_cleanup` (`lo_manage`) so LO unlink is atomic with row delete.
 */
export class PgLoBlobStorage implements BlobStoragePort {
  readonly supportsDirectUpload = false;

  constructor(private readonly pool: Pool) {}

  async save(input: BlobSaveInput): Promise<BlobRecord> {
    const sha256 = crypto.createHash("sha256").update(input.bytes).digest("hex");
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      // Idempotent dedup for system seed blobs (owner_user_id IS NULL).
      if (input.ownerUserId === null) {
        const existing = await client.query<RawBlobDbRow>(
          `
            SELECT *
            FROM blobs
            WHERE purpose = $1 AND sha256 = $2 AND owner_user_id IS NULL
            LIMIT 1
          `,
          [input.purpose, sha256]
        );
        if (existing.rows[0]) {
          await client.query("COMMIT");
          return mapBlobRow(existing.rows[0]);
        }
      }

      const createRes = await client.query<{ oid: string | number }>(
        `SELECT lo_create(0) AS oid`
      );
      const oid = createRes.rows[0]?.oid;
      if (oid === undefined || oid === null) {
        throw new Error("PostgreSQL lo_create(0) returned empty oid");
      }

      const openRes = await client.query<{ fd: number }>(`SELECT lo_open($1::oid, $2) AS fd`, [
        oid,
        INV_WRITE
      ]);
      const fd = openRes.rows[0]?.fd;
      if (fd === undefined) {
        throw new Error("PostgreSQL lo_open failed for write");
      }

      for (let offset = 0; offset < input.bytes.length; offset += LO_CHUNK_BYTES) {
        const chunk = input.bytes.subarray(offset, Math.min(offset + LO_CHUNK_BYTES, input.bytes.length));
        await client.query(`SELECT lowrite($1, $2)`, [fd, chunk]);
      }

      await client.query(`SELECT lo_close($1)`, [fd]);

      const insertRes = await client.query<RawBlobDbRow>(
        `
          INSERT INTO blobs (
            purpose,
            storage_driver,
            lo_oid,
            storage_key,
            filename,
            mime_type,
            size_bytes,
            sha256,
            owner_user_id
          )
          VALUES ($1, 'pg_lo', $2::oid, NULL, $3, $4, $5, $6, $7::uuid)
          RETURNING *
        `,
        [
          input.purpose,
          oid,
          input.filename,
          input.mimeType,
          input.bytes.length,
          sha256,
          input.ownerUserId
        ]
      );

      await client.query("COMMIT");
      const inserted = insertRes.rows[0];
      if (!inserted) {
        throw new Error("Failed to insert blobs metadata row");
      }
      return mapBlobRow(inserted);
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore secondary rollback failure.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async read(blobId: string): Promise<BlobReadResult | null> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN READ ONLY");

      const metaRes = await client.query<RawBlobDbRow>(
        `SELECT * FROM blobs WHERE id = $1::uuid`,
        [blobId]
      );
      const row = metaRes.rows[0];
      if (!row || row.storage_driver !== "pg_lo" || row.lo_oid === null) {
        await client.query("COMMIT");
        return null;
      }

      const openRes = await client.query<{ fd: number }>(`SELECT lo_open($1::oid, $2) AS fd`, [
        row.lo_oid,
        INV_READ
      ]);
      const fd = openRes.rows[0]?.fd;
      if (fd === undefined) {
        throw new Error(`PostgreSQL lo_open failed for blob ${blobId}`);
      }

      const chunks: Buffer[] = [];
      while (true) {
        const readRes = await client.query<{ chunk: Buffer }>(
          `SELECT loread($1, $2) AS chunk`,
          [fd, LO_CHUNK_BYTES]
        );
        const chunk = readRes.rows[0]?.chunk;
        if (!chunk || chunk.length === 0) {
          break;
        }
        chunks.push(chunk);
        if (chunk.length < LO_CHUNK_BYTES) {
          break;
        }
      }

      await client.query(`SELECT lo_close($1)`, [fd]);
      await client.query("COMMIT");

      return {
        record: mapBlobRow(row),
        bytes: Buffer.concat(chunks)
      };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getMetadata(blobId: string): Promise<BlobRecord | null> {
    const res = await this.pool.query<RawBlobDbRow>(`SELECT * FROM blobs WHERE id = $1::uuid`, [
      blobId
    ]);
    const row = res.rows[0];
    return row ? mapBlobRow(row) : null;
  }

  async remove(blobId: string): Promise<boolean> {
    // trg_blobs_lo_cleanup (lo_manage) automatically unlinks the LO atomically on DELETE.
    const res = await this.pool.query(`DELETE FROM blobs WHERE id = $1::uuid RETURNING id`, [
      blobId
    ]);
    return (res.rowCount ?? 0) > 0;
  }
}
