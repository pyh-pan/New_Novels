import crypto from "node:crypto";
import type { Pool } from "pg";
import {
  AppError,
  type BlobPurpose,
  type BlobReadResult,
  type BlobRecord,
  type BlobSaveInput,
  type BlobStoragePort
} from "@new-novels/ports";
import type { S3HttpConfig } from "./config-env";

interface RawBlobDbRow {
  id: string;
  purpose: BlobPurpose;
  storage_driver: "pg_lo" | "s3";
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

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeS3Path(key: string): string {
  return key
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/**
 * Dependency-free S3/R2/OSS HTTP adapter signed with AWS Signature V4 (`node:crypto`)
 * paired with PostgreSQL `blobs` metadata (`storage_driver='s3'`).
 */
export class S3HttpBlobAdapter implements BlobStoragePort {
  readonly supportsDirectUpload = true;

  private readonly pool: Pool;
  private readonly s3: S3HttpConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { pool: Pool; s3: S3HttpConfig; fetchImpl?: typeof fetch }) {
    this.pool = options.pool;
    this.s3 = options.s3;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private buildObjectUrl(storageKey: string): URL {
    const encodedKey = encodeS3Path(storageKey);
    if (this.s3.forcePathStyle) {
      return new URL(`${this.s3.endpoint}/${encodeURIComponent(this.s3.bucket)}/${encodedKey}`);
    }
    const base = new URL(this.s3.endpoint);
    base.hostname = `${this.s3.bucket}.${base.hostname}`;
    base.pathname = `/${encodedKey}`;
    return base;
  }

  private signRequest(params: {
    method: "GET" | "PUT" | "DELETE";
    url: URL;
    payloadHash: string;
    contentType?: string;
  }): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);

    const headerMap: Record<string, string> = {
      host: params.url.host,
      "x-amz-content-sha256": params.payloadHash,
      "x-amz-date": amzDate
    };
    if (params.contentType) {
      headerMap["content-type"] = params.contentType;
    }

    const signedKeys = Object.keys(headerMap).sort();
    const canonicalHeaders = signedKeys.map((k) => `${k}:${headerMap[k]}\n`).join("");
    const signedHeaders = signedKeys.join(";");
    const canonicalRequest = [
      params.method,
      params.url.pathname,
      params.url.searchParams.toString(),
      canonicalHeaders,
      signedHeaders,
      params.payloadHash
    ].join("\n");

    const credentialScope = `${dateStamp}/${this.s3.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest)
    ].join("\n");

    const kDate = hmacSha256(`AWS4${this.s3.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.s3.region);
    const kService = hmacSha256(kRegion, "s3");
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = crypto
      .createHmac("sha256", kSigning)
      .update(stringToSign, "utf8")
      .digest("hex");

    const out: Record<string, string> = {
      "x-amz-date": amzDate,
      "x-amz-content-sha256": params.payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.s3.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    };
    if (params.contentType) {
      out["Content-Type"] = params.contentType;
    }
    return out;
  }

  async save(input: BlobSaveInput): Promise<BlobRecord> {
    const sha256 = sha256Hex(input.bytes);
    const objectId = crypto.randomUUID();
    const storageKey = `${input.purpose}/${objectId}/${input.filename.replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
    const url = this.buildObjectUrl(storageKey);

    const headers = this.signRequest({
      method: "PUT",
      url,
      payloadHash: sha256,
      contentType: input.mimeType
    });

    const putRes = await this.fetchImpl(url.toString(), {
      method: "PUT",
      headers,
      body: new Uint8Array(input.bytes)
    });
    if (!putRes.ok) {
      throw new AppError(
        "INTERNAL_ERROR",
        502,
        `Object storage PUT failed with HTTP ${putRes.status}`,
        { retryable: putRes.status >= 500 }
      );
    }

    const res = await this.pool.query<RawBlobDbRow>(
      `
        INSERT INTO blobs (
          id,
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
        VALUES ($1::uuid, $2, 's3', NULL, $3, $4, $5, $6, $7, $8::uuid)
        RETURNING *
      `,
      [
        objectId,
        input.purpose,
        storageKey,
        input.filename,
        input.mimeType,
        input.bytes.length,
        sha256,
        input.ownerUserId
      ]
    );
    return mapBlobRow(res.rows[0]!);
  }

  async read(blobId: string): Promise<BlobReadResult | null> {
    const res = await this.pool.query<RawBlobDbRow>(`SELECT * FROM blobs WHERE id = $1::uuid`, [
      blobId
    ]);
    const row = res.rows[0];
    if (!row || row.storage_driver !== "s3" || !row.storage_key) {
      return null;
    }

    const url = this.buildObjectUrl(row.storage_key);
    const headers = this.signRequest({
      method: "GET",
      url,
      payloadHash: sha256Hex("")
    });

    const getRes = await this.fetchImpl(url.toString(), { method: "GET", headers });
    if (getRes.status === 404) return null;
    if (!getRes.ok) {
      throw new AppError(
        "INTERNAL_ERROR",
        502,
        `Object storage GET failed with HTTP ${getRes.status}`,
        { retryable: getRes.status >= 500 }
      );
    }

    const arrayBuf = await getRes.arrayBuffer();
    return {
      record: mapBlobRow(row),
      bytes: Buffer.from(arrayBuf)
    };
  }

  async getMetadata(blobId: string): Promise<BlobRecord | null> {
    const res = await this.pool.query<RawBlobDbRow>(`SELECT * FROM blobs WHERE id = $1::uuid`, [
      blobId
    ]);
    const row = res.rows[0];
    return row ? mapBlobRow(row) : null;
  }

  async remove(blobId: string): Promise<boolean> {
    const res = await this.pool.query<{ storage_key: string | null }>(
      `DELETE FROM blobs WHERE id = $1::uuid RETURNING storage_key`,
      [blobId]
    );
    const row = res.rows[0];
    if (!row) return false;
    if (row.storage_key) {
      const url = this.buildObjectUrl(row.storage_key);
      const headers = this.signRequest({
        method: "DELETE",
        url,
        payloadHash: sha256Hex("")
      });
      await this.fetchImpl(url.toString(), { method: "DELETE", headers }).catch(() => {});
    }
    return true;
  }
}
