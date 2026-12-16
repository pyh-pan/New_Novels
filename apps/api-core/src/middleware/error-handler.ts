import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { AppError } from "@new-novels/ports";
import { errorJson, type ApiEnv } from "./types";

interface PgLikeError {
  code?: string;
}

const PG_UNAVAILABLE_CODES = new Set([
  "57P01",
  "57P02",
  "57P03",
  "08000",
  "08003",
  "08006",
  "08001",
  "53300"
]);

/**
 * Standardized error handler.
 * NEVER leaks raw PostgreSQL/upstream exception details, SQL strings, or secret keys.
 */
export const globalErrorHandler: ErrorHandler<ApiEnv> = (err, c) => {
  const ports = c.get("ports");
  const requestId = c.get("requestId") || "";

  if (err instanceof AppError) {
    const hasIfMatch = Boolean(c.req.header("if-match"));
    const status =
      err.code === "VERSION_CONFLICT" && hasIfMatch ? 412 : err.status;

    if (status >= 500) {
      ports?.obs.error("api.app_error", {
        requestId,
        code: err.code,
        status,
        path: c.req.path
      });
    }

    return errorJson(c, status, err.code, err.message, {
      retryable: err.retryable,
      details: err.details
    });
  }

  if (err instanceof ZodError) {
    return errorJson(c, 400, "INVALID_REQUEST", "Request validation failed", {
      retryable: false,
      details: {
        issues: err.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message
        }))
      }
    });
  }

  if (err instanceof HTTPException) {
    const status = err.status;
    const code =
      status === 401
        ? "UNAUTHENTICATED"
        : status === 403
          ? "FORBIDDEN"
          : status === 404
            ? "INVALID_REQUEST"
            : status === 413
              ? "PAYLOAD_TOO_LARGE"
              : status === 415
                ? "UNSUPPORTED_MEDIA_TYPE"
                : status >= 500
                  ? "INTERNAL_ERROR"
                  : "INVALID_REQUEST";
    return errorJson(c, status, code, err.message || `HTTP ${status}`, {
      retryable: status >= 500
    });
  }

  const pgCode = (err as PgLikeError)?.code;
  if (pgCode === "22P02") {
    return errorJson(c, 400, "INVALID_REQUEST", "Invalid identifier format", {
      retryable: false
    });
  }
  if (pgCode && PG_UNAVAILABLE_CODES.has(pgCode)) {
    ports?.obs.error("api.pg_unavailable", {
      requestId,
      pgCode,
      path: c.req.path
    });
    return errorJson(
      c,
      503,
      "DB_UNAVAILABLE",
      "Database service is temporarily unavailable",
      { retryable: true }
    );
  }

  const nodeCode = (err as NodeJS.ErrnoException)?.code;
  if (nodeCode === "ECONNREFUSED" || nodeCode === "ETIMEDOUT") {
    ports?.obs.error("api.conn_error", {
      requestId,
      nodeCode,
      path: c.req.path
    });
    return errorJson(
      c,
      503,
      "DB_UNAVAILABLE",
      "Backend service dependency is temporarily unavailable",
      { retryable: true }
    );
  }

  ports?.obs.error("api.unhandled_error", {
    requestId,
    path: c.req.path,
    errorName: err instanceof Error ? err.name : typeof err
  });

  return errorJson(c, 500, "INTERNAL_ERROR", "An internal server error occurred", {
    retryable: true
  });
};
