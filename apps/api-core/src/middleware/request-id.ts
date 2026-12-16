import crypto from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type { ApiEnv } from "./types";

export function requestIdMiddleware(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const incoming = c.req.header("x-request-id")?.trim();
    const requestId =
      incoming && incoming.length > 0 && incoming.length <= 128
        ? incoming
        : crypto.randomUUID();
    c.set("requestId", requestId);
    await next();
    c.header("X-Request-Id", requestId);
  };
}
