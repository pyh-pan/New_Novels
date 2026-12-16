import type { Pool } from "pg";
import type { RuntimePorts } from "@new-novels/ports";
import { CoworkSsoAuthAdapter } from "./auth-cowork-sso";
import { PgLoBlobStorage } from "./blob-pg-lo";
import { CoworkConfigAdapter, type CoworkConfigOptions } from "./config-cowork";
import { CoworkGeminiImageAdapter } from "./image-cowork-gemini";
import { PgSkipLockedJobQueue } from "./job-queue-pg";
import { CoworkMaasLLMAdapter } from "./llm-cowork-maas";
import { ConsoleObservabilityAdapter } from "./obs-console";

export * from "./config-cowork";
export * from "./auth-cowork-sso";
export * from "./llm-cowork-maas";
export * from "./image-cowork-gemini";
export * from "./blob-pg-lo";
export * from "./job-queue-pg";
export * from "./obs-console";

export interface CreateCoworkPortsOptions extends CoworkConfigOptions {
  pool: Pool;
  config?: CoworkConfigAdapter;
  fetchImpl?: typeof fetch;
}

export function createCoworkPorts(options: CreateCoworkPortsOptions): RuntimePorts {
  const config = options.config ?? new CoworkConfigAdapter(options);
  return {
    config,
    auth: new CoworkSsoAuthAdapter({ pool: options.pool }),
    llm: new CoworkMaasLLMAdapter({ config, fetchImpl: options.fetchImpl }),
    imageGen: new CoworkGeminiImageAdapter({ config, fetchImpl: options.fetchImpl }),
    blobs: new PgLoBlobStorage(options.pool),
    jobs: new PgSkipLockedJobQueue(options.pool),
    obs: new ConsoleObservabilityAdapter("new-novels-cowork")
  };
}
