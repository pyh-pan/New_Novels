import type { MiddlewareHandler } from "hono";
import type { SecurityHeaderPolicy } from "@new-novels/ports";
import type { ApiEnv } from "./types";

/**
 * Security header middleware registered BEFORE all routes (covers /health, /api/*, static & SPA fallback).
 * Stage 1 CoWork MUST NOT set X-Frame-Options (iframe embedding requires frame-ancestors only).
 * Compression middleware is intentionally NOT used.
 */
export function securityHeadersMiddleware(
  policy: SecurityHeaderPolicy
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    await next();
    if (policy.contentSecurityPolicy) {
      c.header("Content-Security-Policy", policy.contentSecurityPolicy);
    }
    if (policy.xFrameOptions) {
      c.header("X-Frame-Options", policy.xFrameOptions);
    }
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  };
}
