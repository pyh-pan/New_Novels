import fs from "node:fs";
import path from "node:path";
import type {
  ConfigPort,
  PostgresConnectionConfig,
  SecurityHeaderPolicy
} from "@new-novels/ports";

export const COWORK_PRIMARY_MODEL = "gpt-6.1-sol";
export const COWORK_FAST_MODEL = "glm-5.3-flash";
export const COWORK_IMAGE_MODEL = "gemini-3.1-flash-image";

/**
 * Parses Java-style `.properties` files (key=value, ignoring blank lines and # comments).
 * Returns null if the file does not exist so missing optional files (e.g. ai.properties)
 * never prevent startup.
 */
export function parsePropertiesFile(filePath: string): Record<string, string> | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }

  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

export interface CoworkConfigOptions {
  rootDir?: string;
  maxPoolSize?: number;
  maxSourceUploadBytes?: number;
  maxPackageUploadBytes?: number;
}

export class CoworkConfigAdapter implements ConfigPort {
  readonly deployTarget = "cowork" as const;
  readonly port: number;
  readonly hostname: string;
  readonly buildSha: string;
  readonly securityHeaders: SecurityHeaderPolicy;
  readonly maxSourceUploadBytes: number;
  readonly maxPackageUploadBytes: number;

  private readonly rootDir: string;
  private readonly maxPoolSize: number;

  constructor(options: CoworkConfigOptions = {}) {
    this.rootDir = options.rootDir ?? process.env.APP_ROOT_DIR ?? process.cwd();
    const parsedPort = Number(process.env.APP_PORT ?? 3000);
    this.port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
    this.hostname = process.env.APP_HOSTNAME || "0.0.0.0";
    this.buildSha = process.env.APP_BUILD_SHA || "cowork";
    this.maxPoolSize = options.maxPoolSize ?? 12;
    this.maxSourceUploadBytes = options.maxSourceUploadBytes ?? 20 * 1024 * 1024;
    this.maxPackageUploadBytes = options.maxPackageUploadBytes ?? 50 * 1024 * 1024;
    this.securityHeaders = {
      contentSecurityPolicy:
        "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'self';"
    };
  }

  /**
   * Reads ONLY the exact 6 platform-injected keys from `<rootDir>/db.properties`.
   * Never constructs URL strings; returns structured connection fields for pg Pool/Client.
   */
  getPostgresConfig(): PostgresConnectionConfig | null {
    const props = parsePropertiesFile(path.join(this.rootDir, "db.properties"));
    if (!props) {
      return null;
    }

    const dbType = props["db.type"];
    if (dbType && dbType.toLowerCase() !== "postgresql" && dbType.toLowerCase() !== "postgres") {
      throw new Error(`Unsupported database type in db.properties: ${dbType}`);
    }

    const host = props["db.host"];
    const rawPort = props["db.port"];
    const database = props["db.database"];
    const user = props["db.username"];
    const password = props["db.password"] ?? "";

    if (!host || !database || !user) {
      throw new Error(
        "Incomplete db.properties: required keys are db.host, db.port, db.username, db.password, db.database"
      );
    }

    const port = rawPort ? Number(rawPort) : 5432;
    if (!Number.isFinite(port) || port <= 0) {
      throw new Error(`Invalid port value in db.properties: ${rawPort}`);
    }

    return {
      host,
      port,
      database,
      user,
      password,
      maxPoolSize: this.maxPoolSize
    };
  }

  private readAiProps(): Record<string, string> | null {
    return parsePropertiesFile(path.join(this.rootDir, "ai.properties"));
  }

  /**
   * Reads ONLY `ai.api_key` from `ai.properties` (never `ai.base_url`).
   */
  getTextApiKey(): string | null {
    const props = this.readAiProps();
    const key = props?.["ai.api_key"]?.trim();
    return key ? key : null;
  }

  /**
   * Reads ONLY `ai.image_api_key` from `ai.properties` (never `ai.image_base_url` and NEVER falls back to `ai.api_key`).
   */
  getImageApiKey(): string | null {
    const props = this.readAiProps();
    const key = props?.["ai.image_api_key"]?.trim();
    return key ? key : null;
  }

  isTextAiEnabled(): boolean {
    return this.getTextApiKey() !== null;
  }

  isImageAiEnabled(): boolean {
    return this.getImageApiKey() !== null;
  }

  getPrimaryModelName(): string {
    return COWORK_PRIMARY_MODEL;
  }

  getFastModelName(): string {
    return COWORK_FAST_MODEL;
  }
}
