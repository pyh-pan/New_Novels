import path from "node:path";
import { serve } from "@hono/node-server";
import { createCloudPorts, EnvConfigAdapter } from "@new-novels/adapters-cloud";
import { createApiApp, createPgPool } from "@new-novels/api-core";

function main() {
  const config = new EnvConfigAdapter();
  const pgConfig = config.getPostgresConfig();
  if (!pgConfig) {
    throw new Error(
      "[cloud] PostgreSQL configuration missing (set APP_DB_HOST, APP_DB_NAME, APP_DB_USER, APP_DB_PASSWORD)"
    );
  }

  const pool = createPgPool(pgConfig, { applicationName: "new-novels-cloud-api" });
  pool.on("error", (err) => {
    console.error("[pg_pool] idle client error:", err.message);
  });

  const ports = createCloudPorts({
    pool,
    config
  });

  const staticDistDir = process.env.APP_STATIC_DIST_DIR
    ? path.resolve(process.env.APP_STATIC_DIST_DIR)
    : undefined;

  const api = createApiApp({
    pool,
    ports,
    staticDistDir,
    startWorker: process.env.APP_DISABLE_WORKER !== "true"
  });

  const server = serve(
    {
      fetch: api.app.fetch,
      port: config.port,
      hostname: config.hostname
    },
    (info) => {
      ports.obs.info("cloud_server.started", {
        address: info.address,
        port: info.port,
        textAiEnabled: ports.config.isTextAiEnabled(),
        imageAiEnabled: ports.config.isImageAiEnabled()
      });
    }
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ports.obs.info("cloud_server.stopping", { signal });
    try {
      await api.stopBackgroundWorker();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main();
