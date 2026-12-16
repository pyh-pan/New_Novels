import { Hono } from "hono";
import { checkPgHealth } from "../db/index";
import { okJson, type ApiEnv } from "../middleware/types";

export function createHealthRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  // Top-level /health — NO auth, required by CoWork Guard health.sh
  routes.get("/health", (c) => {
    return c.json({ ok: true, status: "ok" }, 200);
  });

  // Public diagnostic readiness probe (checks PG + AI availability flags without leaking secrets)
  routes.get("/api/v1/healthz", async (c) => {
    const pool = c.get("pool");
    const ports = c.get("ports");
    const pg = await checkPgHealth(pool);
    const textAiEnabled = ports.config.isTextAiEnabled();
    const imageAiEnabled = ports.config.isImageAiEnabled();

    const status = pg.ok ? "ok" : "degraded";
    return okJson(
      c,
      {
        status,
        service: "new-novels-api",
        apiVersion: "v1",
        deployTarget: ports.config.deployTarget,
        buildSha: ports.config.buildSha,
        checks: {
          postgres: pg.ok ? "ok" : "error",
          textAi: textAiEnabled ? "enabled" : "disabled",
          imageAi: imageAiEnabled ? "enabled" : "disabled"
        }
      },
      200
    );
  });

  return routes;
}
