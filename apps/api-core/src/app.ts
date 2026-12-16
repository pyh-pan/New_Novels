import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Pool } from "pg";
import type { RuntimePorts } from "@new-novels/ports";
import { createRepositories, type Repositories } from "./db/index";
import { authMiddleware } from "./middleware/auth";
import { globalErrorHandler } from "./middleware/error-handler";
import { requestIdMiddleware } from "./middleware/request-id";
import { securityHeadersMiddleware } from "./middleware/security";
import { errorJson, type ApiEnv } from "./middleware/types";
import { createAccusationRoutes } from "./routes/accusation";
import { createBlobsRoutes } from "./routes/blobs";
import { createCasesRoutes } from "./routes/cases";
import { createHealthRoutes } from "./routes/health";
import { createNotesRoutes } from "./routes/notes";
import { createSavesRoutes } from "./routes/saves";
import { createSessionRoutes } from "./routes/session";
import { createStudioRoutes } from "./routes/studio";
import { createTurnsRoutes } from "./routes/turns";
import { StudioWorker } from "./worker/studio-worker";

export interface CreateApiAppOptions {
  pool: Pool;
  ports: RuntimePorts;
  staticDistDir?: string;
  startWorker?: boolean;
  workerPollIntervalMs?: number;
}

export interface ApiAppHandle {
  app: Hono<ApiEnv>;
  repos: Repositories;
  worker: StudioWorker;
  startBackgroundWorker: () => void;
  stopBackgroundWorker: () => Promise<void>;
}

/**
 * Headless Hono 4 application factory.
 * - Security headers registered BEFORE all routes (CSP from ports.config; NO compression middleware!)
 * - Top-level GET /health (no auth) for CoWork Guard health.sh
 * - Public GET /api/v1/healthz
 * - Authenticated /api/v1/* endpoints matching @new-novels/sdk 1:1
 * - Optional static SPA hosting + fallback registered AFTER all /api/* routes
 */
export function createApiApp(options: CreateApiAppOptions): ApiAppHandle {
  const { pool, ports, staticDistDir, startWorker = false, workerPollIntervalMs } = options;
  const repos = createRepositories(pool);
  const worker = new StudioWorker({
    pool,
    repos,
    ports,
    pollIntervalMs: workerPollIntervalMs
  });

  const app = new Hono<ApiEnv>();

  // 1. Security headers + request ID + DI context BEFORE all routes
  app.use("*", securityHeadersMiddleware(ports.config.securityHeaders));
  app.use("*", requestIdMiddleware());
  app.use("*", async (c, next) => {
    c.set("ports", ports);
    c.set("pool", pool);
    c.set("repos", repos);
    await next();
  });

  app.onError(globalErrorHandler);

  // 2. Top-level /health and /api/v1/healthz (unauthenticated)
  app.route("/", createHealthRoutes());

  // 3. Authenticated /api/v1/* routes (healthz already handled above)
  app.use("/api/v1/*", async (c, next) => {
    if (c.req.path === "/api/v1/healthz") {
      return next();
    }
    return authMiddleware()(c, next);
  });

  app.route("/api/v1/session", createSessionRoutes());
  app.route("/api/v1", createCasesRoutes());
  app.route("/api/v1/saves", createSavesRoutes());
  app.route("/api/v1/saves", createTurnsRoutes());
  app.route("/api/v1/saves", createNotesRoutes());
  app.route("/api/v1/saves", createAccusationRoutes());
  app.route("/api/v1/blobs", createBlobsRoutes());
  app.route("/api/v1/studio", createStudioRoutes());

  // 4. Static SPA hosting + fallback (MUST be registered AFTER all /api/* routes)
  const resolvedStaticDir = staticDistDir ? path.resolve(staticDistDir) : null;
  const indexHtmlPath = resolvedStaticDir ? path.join(resolvedStaticDir, "index.html") : null;

  if (resolvedStaticDir && fs.existsSync(resolvedStaticDir)) {
    app.use("/*", serveStatic({ root: resolvedStaticDir }));
  }

  app.notFound((c) => {
    if (c.req.path.startsWith("/api/")) {
      return errorJson(c, 404, "INVALID_REQUEST", `API endpoint not found: ${c.req.path}`, {
        retryable: false
      });
    }
    if (indexHtmlPath && fs.existsSync(indexHtmlPath)) {
      return c.html(fs.readFileSync(indexHtmlPath, "utf8"), 200);
    }
    return errorJson(c, 404, "INVALID_REQUEST", "Resource not found", { retryable: false });
  });

  if (startWorker) {
    worker.start();
  }

  return {
    app,
    repos,
    worker,
    startBackgroundWorker: () => worker.start(),
    stopBackgroundWorker: () => worker.stop()
  };
}

export function startNodeHttpServer(params: {
  app: Hono<ApiEnv>;
  port: number;
  hostname: string;
  onListening?: (info: { address: string; port: number }) => void;
}): ServerType {
  return serve(
    {
      fetch: params.app.fetch,
      port: params.port,
      hostname: params.hostname
    },
    (info) => {
      params.onListening?.({ address: info.address, port: info.port });
    }
  );
}
