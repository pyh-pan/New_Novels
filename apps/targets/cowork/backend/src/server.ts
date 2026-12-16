import path from "node:path";
import { CoworkConfigAdapter, createCoworkPorts } from "@new-novels/adapters-cowork";
import { createApiApp, createPgPool, startNodeHttpServer } from "@new-novels/api-core";
import { AppError, type AuthPort, type ConfigPort } from "@new-novels/ports";

// Cowork iframe + gateway UBA script policy (NO X-Frame-Options!)
const COWORK_STAGE1_CSP =
  "frame-ancestors 'self' https://*.xiaohongshu.com https://*.xhscdn.com";

function parseCoworkSsoHeader(headers: Headers): Record<string, unknown> | null {
  const raw = headers.get("Decrypted-Userinfo");
  if (!raw) return null;
  try {
    const utf8 = Buffer.from(raw, "latin1").toString("utf-8");
    const parsed = JSON.parse(utf8) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function wrapCoworkAuth(baseAuth: AuthPort): AuthPort {
  return {
    authMode: baseAuth.authMode,
    supportedProviders: baseAuth.supportedProviders,
    async authenticate(headers: Headers) {
      if (!parseCoworkSsoHeader(headers)) {
        throw new AppError("UNAUTHENTICATED", 401, "Missing or invalid Decrypted-Userinfo header");
      }
      return baseAuth.authenticate(headers);
    }
  };
}

function withCoworkStage1Csp(base: CoworkConfigAdapter): ConfigPort {
  return {
    deployTarget: base.deployTarget,
    port: base.port,
    hostname: base.hostname,
    buildSha: base.buildSha,
    securityHeaders: {
      contentSecurityPolicy: COWORK_STAGE1_CSP
    },
    maxSourceUploadBytes: base.maxSourceUploadBytes,
    maxPackageUploadBytes: base.maxPackageUploadBytes,
    getPostgresConfig: () => base.getPostgresConfig(),
    isTextAiEnabled: () => base.isTextAiEnabled(),
    isImageAiEnabled: () => base.isImageAiEnabled(),
    getTextApiKey: () => base.getTextApiKey(),
    getImageApiKey: () => base.getImageApiKey(),
    getPrimaryModelName: () => base.getPrimaryModelName(),
    getFastModelName: () => base.getFastModelName()
  };
}

function main() {
  // dist/server.cjs sits in <coworkRoot>/backend/dist -> ../.. is <coworkRoot>
  const coworkRoot = path.resolve(__dirname, "..", "..");
  const frontendDistDir = path.join(coworkRoot, "frontend", "dist");

  const baseConfig = new CoworkConfigAdapter({ rootDir: coworkRoot });
  const pgConfig = baseConfig.getPostgresConfig();
  if (!pgConfig) {
    throw new Error(
      `[server] db.properties not found or incomplete under ${coworkRoot}`
    );
  }

  const pool = createPgPool(pgConfig, { applicationName: "new-novels-cowork-api" });
  pool.on("error", (err) => {
    console.error("[pg_pool] idle client error:", err.message);
  });

  const basePorts = createCoworkPorts({
    pool,
    config: baseConfig
  });
  const ports = {
    ...basePorts,
    auth: wrapCoworkAuth(basePorts.auth),
    config: withCoworkStage1Csp(baseConfig)
  };

  const api = createApiApp({
    pool,
    ports,
    staticDistDir: frontendDistDir,
    startWorker: true
  });

  const listenPort = Number(process.env.APP_PORT || baseConfig.port || 3000);
  const listenHost = process.env.APP_HOSTNAME || "0.0.0.0";

  const server = startNodeHttpServer({
    app: api.app,
    port: listenPort,
    hostname: listenHost,
    onListening: (info) => {
      ports.obs.info("server.started", {
        address: info.address,
        port: info.port,
        textAiEnabled: ports.config.isTextAiEnabled(),
        imageAiEnabled: ports.config.isImageAiEnabled()
      });
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ports.obs.info("server.stopping", { signal });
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
