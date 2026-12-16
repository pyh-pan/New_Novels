import type {
  ConfigPort,
  PostgresConnectionConfig,
  SecurityHeaderPolicy
} from "@new-novels/ports";

export interface S3HttpConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface EnvConfigOptions {
  env?: Record<string, string | undefined>;
}

export class EnvConfigAdapter implements ConfigPort {
  readonly deployTarget = "cloud" as const;
  readonly port: number;
  readonly hostname: string;
  readonly buildSha: string;
  readonly securityHeaders: SecurityHeaderPolicy;
  readonly maxSourceUploadBytes: number;
  readonly maxPackageUploadBytes: number;

  private readonly env: Record<string, string | undefined>;

  constructor(options: EnvConfigOptions = {}) {
    this.env = options.env ?? process.env;
    const rawPort = Number(this.read("APP_PORT") ?? 3000);
    this.port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;
    this.hostname = this.read("APP_HOSTNAME") || "0.0.0.0";
    this.buildSha = this.read("APP_BUILD_SHA") || "cloud";
    this.maxSourceUploadBytes = Number(this.read("APP_MAX_SOURCE_UPLOAD_BYTES") ?? 20 * 1024 * 1024);
    this.maxPackageUploadBytes = Number(this.read("APP_MAX_PACKAGE_UPLOAD_BYTES") ?? 50 * 1024 * 1024);
    this.securityHeaders = {
      contentSecurityPolicy:
        "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https:; font-src 'self' data:; frame-ancestors 'none';",
      xFrameOptions: "DENY"
    };
  }

  private read(key: string): string | undefined {
    const val = this.env[key];
    return val !== undefined && val.trim().length > 0 ? val.trim() : undefined;
  }

  getPostgresConfig(): PostgresConnectionConfig | null {
    const maxPoolSize = Number(this.read("APP_PG_MAX_POOL") ?? 20);
    const databaseUrl = this.read("APP_DATABASE_URL");
    if (databaseUrl) {
      const parsed = new URL(databaseUrl);
      const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
      return {
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 5432,
        database,
        user: decodeURIComponent(parsed.username),
        password: decodeURIComponent(parsed.password),
        maxPoolSize: Number.isFinite(maxPoolSize) && maxPoolSize > 0 ? maxPoolSize : 20
      };
    }

    const host = this.read("APP_PG_HOST");
    const database = this.read("APP_PG_DATABASE");
    const user = this.read("APP_PG_USER");
    if (!host || !database || !user) {
      return null;
    }

    const port = Number(this.read("APP_PG_PORT") ?? 5432);
    return {
      host,
      port: Number.isFinite(port) && port > 0 ? port : 5432,
      database,
      user,
      password: this.env["APP_PG_PASSWORD"] ?? "",
      maxPoolSize: Number.isFinite(maxPoolSize) && maxPoolSize > 0 ? maxPoolSize : 20
    };
  }

  getTextApiKey(): string | null {
    return this.read("APP_LLM_API_KEY") ?? null;
  }

  getImageApiKey(): string | null {
    return this.read("APP_IMAGE_API_KEY") ?? null;
  }

  isTextAiEnabled(): boolean {
    return this.getTextApiKey() !== null;
  }

  isImageAiEnabled(): boolean {
    return this.getImageApiKey() !== null;
  }

  getPrimaryModelName(): string {
    return this.read("APP_PRIMARY_MODEL") ?? "gpt-4.1";
  }

  getFastModelName(): string {
    return this.read("APP_FAST_MODEL") ?? "gpt-4.1-mini";
  }

  getPrimaryBaseUrl(): string {
    return (this.read("APP_LLM_PRIMARY_BASE_URL") ?? "https://api.openai.com/v1").replace(
      /\/+$/,
      ""
    );
  }

  getFastBaseUrl(): string {
    return (
      this.read("APP_LLM_FAST_BASE_URL") ?? this.getPrimaryBaseUrl()
    ).replace(/\/+$/, "");
  }

  getImageBaseUrl(): string {
    return (this.read("APP_IMAGE_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  }

  getImageModelName(): string {
    return this.read("APP_IMAGE_MODEL") ?? "gpt-image-1";
  }

  getJwtSecret(): string {
    const secret = this.read("APP_JWT_SECRET");
    if (!secret) {
      throw new Error("APP_JWT_SECRET is required in cloud deployment mode");
    }
    return secret;
  }

  getS3Config(): S3HttpConfig | null {
    const endpoint = this.read("APP_OBJECT_STORE_ENDPOINT");
    const bucket = this.read("APP_OBJECT_STORE_BUCKET");
    const accessKeyId = this.read("APP_OBJECT_STORE_ACCESS_KEY");
    const secretAccessKey = this.read("APP_OBJECT_STORE_SECRET_KEY");
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      return null;
    }
    return {
      endpoint: endpoint.replace(/\/+$/, ""),
      bucket,
      region: this.read("APP_OBJECT_STORE_REGION") ?? "auto",
      accessKeyId,
      secretAccessKey,
      forcePathStyle: this.read("APP_OBJECT_STORE_PATH_STYLE") !== "false"
    };
  }
}
