import type { Context } from "hono";
import type { Pool } from "pg";
import type { ApiErrorCode } from "@new-novels/contracts";
import { AppError, type AuthenticatedPrincipal, type RuntimePorts } from "@new-novels/ports";
import type { Repositories } from "../db/index";

export interface ApiEnv {
  Variables: {
    requestId: string;
    principal?: AuthenticatedPrincipal;
    ports: RuntimePorts;
    pool: Pool;
    repos: Repositories;
  };
}

export type ApiContext = Context<ApiEnv>;

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value: string, label = "id"): string {
  if (!UUID_RE.test(value)) {
    throw new AppError("INVALID_REQUEST", 400, `Invalid UUID format for ${label}`);
  }
  return value;
}

export function okJson<T>(c: ApiContext, data: T, status: 200 | 201 | 202 = 200) {
  return c.json(
    {
      data,
      meta: {
        requestId: c.get("requestId"),
        serverTime: new Date().toISOString()
      }
    },
    status
  );
}

export function errorJson(
  c: ApiContext,
  status: number,
  code: ApiErrorCode,
  message: string,
  options?: { retryable?: boolean; details?: Record<string, unknown> }
) {
  return c.json(
    {
      error: {
        code,
        message,
        retryable: options?.retryable ?? status >= 500,
        ...(options?.details ? { details: options.details } : {}),
        requestId: c.get("requestId") || ""
      }
    },
    status as 400
  );
}

export function requirePrincipal(c: ApiContext): AuthenticatedPrincipal {
  const principal = c.get("principal");
  if (!principal) {
    throw new AppError("UNAUTHENTICATED", 401, "Authentication required");
  }
  return principal;
}

/**
 * Parses `If-Match` version headers like `"v3"`, `W/"v3"`, `v3`, `"rev-2"`, or `2`.
 * Returns `undefined` when header is absent; throws 400 INVALID_REQUEST if malformed.
 */
export function parseIfMatchVersion(
  c: ApiContext,
  prefix: "v" | "rev-"
): number | undefined {
  const raw = c.req.header("if-match")?.trim();
  if (!raw || raw === "*") {
    return undefined;
  }
  const unquoted = raw.replace(/^W\//i, "").replace(/^"(.*)"$/, "$1").trim();
  const stripped = unquoted.startsWith(prefix)
    ? unquoted.slice(prefix.length)
    : unquoted;
  if (!/^[1-9][0-9]*$/.test(stripped)) {
    throw new AppError(
      "INVALID_REQUEST",
      400,
      `Malformed If-Match header; expected "${prefix}<positive-integer>"`
    );
  }
  return Number.parseInt(stripped, 10);
}

export function requireIdempotencyKey(c: ApiContext): string {
  const key = c.req.header("idempotency-key")?.trim();
  if (!key) {
    throw new AppError(
      "MISSING_IDEMPOTENCY_KEY",
      400,
      "Idempotency-Key header is required for this operation"
    );
  }
  if (key.length > 200) {
    throw new AppError("INVALID_REQUEST", 400, "Idempotency-Key exceeds maximum length of 200");
  }
  return key;
}

export function optionalIdempotencyKey(c: ApiContext): string | undefined {
  const key = c.req.header("idempotency-key")?.trim();
  if (!key) return undefined;
  if (key.length > 200) {
    throw new AppError("INVALID_REQUEST", 400, "Idempotency-Key exceeds maximum length of 200");
  }
  return key;
}

export function etagMatches(ifNoneMatchHeader: string | undefined, etag: string): boolean {
  if (!ifNoneMatchHeader) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (trimmed === "*") return true;
  const normalize = (v: string) => v.trim().replace(/^W\//i, "");
  const target = normalize(etag);
  return trimmed.split(",").some((part) => normalize(part) === target);
}
