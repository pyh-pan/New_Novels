import type { MiddlewareHandler } from "hono";
import type { ApiEnv } from "./types";

export function authMiddleware(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const ports = c.get("ports");
    const principal = await ports.auth.authenticate(c.req.raw.headers);
    c.set("principal", principal);
    await next();
  };
}
