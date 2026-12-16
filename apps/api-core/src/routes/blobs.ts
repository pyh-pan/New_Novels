import { Hono } from "hono";
import type { BlobMetaDto } from "@new-novels/contracts";
import { AppError, type BlobPurpose } from "@new-novels/ports";
import {
  assertUuid,
  etagMatches,
  okJson,
  requirePrincipal,
  type ApiEnv
} from "../middleware/types";

const ALLOWED_PURPOSES = new Set<BlobPurpose>([
  "source_upload",
  "package_import",
  "case_cover",
  "scene_illustration",
  "case_export",
  "avatar",
  "attachment"
]);

export function toBlobMetaDto(record: {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  purpose: BlobPurpose;
  createdAt: string;
}): BlobMetaDto {
  return {
    blobId: record.id,
    filename: record.filename,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    sha256: record.sha256,
    purpose: record.purpose,
    downloadPath: `api/v1/blobs/${record.id}`,
    createdAt: record.createdAt
  };
}

export function createBlobsRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.post("/", async (c) => {
    const principal = requirePrincipal(c);
    const ports = c.get("ports");

    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      throw new AppError("INVALID_REQUEST", 400, "Expected multipart/form-data body");
    }

    const fileEntry = formData.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw new AppError("INVALID_REQUEST", 400, "Missing file field in multipart upload");
    }

    const rawPurpose = String(formData.get("purpose") ?? "attachment").trim() as BlobPurpose;
    if (!ALLOWED_PURPOSES.has(rawPurpose)) {
      throw new AppError("INVALID_REQUEST", 400, `Unsupported blob purpose: ${rawPurpose}`);
    }

    const maxBytes =
      rawPurpose === "package_import"
        ? ports.config.maxPackageUploadBytes
        : Math.max(ports.config.maxSourceUploadBytes, 25 * 1024 * 1024);

    if (fileEntry.size > maxBytes) {
      throw new AppError(
        "PAYLOAD_TOO_LARGE",
        413,
        `Uploaded file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))}MB)`
      );
    }

    const arrayBuf = await fileEntry.arrayBuffer();
    const bytes = Buffer.from(arrayBuf);
    if (bytes.byteLength > maxBytes) {
      throw new AppError("PAYLOAD_TOO_LARGE", 413, "Uploaded file exceeds maximum allowed size");
    }

    const saved = await ports.blobs.save({
      purpose: rawPurpose,
      filename: fileEntry.name || "upload.bin",
      mimeType: fileEntry.type || "application/octet-stream",
      bytes,
      ownerUserId: principal.userId
    });

    return okJson(c, toBlobMetaDto(saved), 201);
  });

  routes.get("/:blobId", async (c) => {
    requirePrincipal(c);
    const ports = c.get("ports");
    const blobId = assertUuid(c.req.param("blobId"), "blobId");

    const meta = await ports.blobs.getMetadata(blobId);
    if (!meta) {
      throw new AppError("BLOB_NOT_FOUND", 404, "Blob not found");
    }

    const etag = `"blob-${meta.sha256}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, max-age=31536000, immutable");
    c.header("X-Content-Type-Options", "nosniff");

    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    const loaded = await ports.blobs.read(blobId);
    if (!loaded) {
      throw new AppError("BLOB_NOT_FOUND", 404, "Blob content not found");
    }

    return new Response(new Uint8Array(loaded.bytes), {
      status: 200,
      headers: {
        "Content-Type": loaded.record.mimeType || "application/octet-stream",
        "Content-Length": String(loaded.bytes.byteLength),
        ETag: etag,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": c.get("requestId"),
        ...(ports.config.securityHeaders.contentSecurityPolicy
          ? { "Content-Security-Policy": ports.config.securityHeaders.contentSecurityPolicy }
          : {})
      }
    });
  });

  return routes;
}
