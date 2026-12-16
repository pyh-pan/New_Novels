import type { ApiErrorCode, AuthMode, BlobMetaDto } from "@new-novels/contracts";

export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    status: number,
    message: string,
    options?: { retryable?: boolean; details?: Record<string, unknown>; cause?: unknown }
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.retryable = options?.retryable ?? false;
    this.details = options?.details;
  }
}

export interface PostgresConnectionConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  maxPoolSize: number;
}

export interface SecurityHeaderPolicy {
  contentSecurityPolicy: string;
  xFrameOptions?: string;
}

export interface ConfigPort {
  readonly deployTarget: "cowork" | "cloud";
  readonly port: number;
  readonly hostname: string;
  readonly buildSha: string;
  readonly securityHeaders: SecurityHeaderPolicy;
  readonly maxSourceUploadBytes: number;
  readonly maxPackageUploadBytes: number;
  getPostgresConfig(): PostgresConnectionConfig | null;
  isTextAiEnabled(): boolean;
  isImageAiEnabled(): boolean;
  getTextApiKey(): string | null;
  getImageApiKey(): string | null;
  getPrimaryModelName(): string;
  getFastModelName(): string;
}

export interface AuthenticatedPrincipal {
  userId: string;
  displayName: string;
  handle: string | null;
  email: string | null;
  avatarUrl: string | null;
  role: "player" | "creator" | "admin";
  authMode: AuthMode;
}

export interface AuthPort {
  readonly authMode: AuthMode;
  readonly supportedProviders: string[];
  authenticate(headers: Headers): Promise<AuthenticatedPrincipal>;
}

export type LLMModelTier = "primary" | "fast";

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMJsonSchemaSpec {
  name: string;
  schema: Record<string, unknown>;
}

export interface LLMCompleteInput {
  tier: LLMModelTier;
  messages: LLMMessage[];
  maxTokens: number;
  temperature?: number;
  jsonSchema?: LLMJsonSchemaSpec;
  signal?: AbortSignal;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LLMCompleteResult {
  text: string;
  model: string;
  finishReason: string | null;
  usage: LLMUsage;
}

export interface LLMStreamChunk {
  type: "delta" | "done";
  text?: string;
  model?: string;
  finishReason?: string | null;
  usage?: LLMUsage;
}

export interface LLMProviderPort {
  isEnabled(): boolean;
  complete(input: LLMCompleteInput): Promise<LLMCompleteResult>;
  stream(input: LLMCompleteInput): AsyncIterable<LLMStreamChunk>;
}

export interface ImageGenerateInput {
  prompt: string;
  aspectRatio?: "3:4" | "16:9" | "1:1";
  signal?: AbortSignal;
}

export interface ImageGenerateResult {
  bytes: Buffer;
  mimeType: string;
  model: string;
}

export interface ImageGenerationPort {
  isEnabled(): boolean;
  generate(input: ImageGenerateInput): Promise<ImageGenerateResult>;
}

export type BlobPurpose = BlobMetaDto["purpose"];

export interface BlobSaveInput {
  purpose: BlobPurpose;
  filename: string;
  mimeType: string;
  bytes: Buffer;
  ownerUserId: string | null;
}

export interface BlobRecord {
  id: string;
  purpose: BlobPurpose;
  storageDriver: "pg_lo" | "s3";
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  ownerUserId: string | null;
  createdAt: string;
}

export interface BlobReadResult {
  record: BlobRecord;
  bytes: Buffer;
}

export interface BlobStoragePort {
  readonly supportsDirectUpload: boolean;
  save(input: BlobSaveInput): Promise<BlobRecord>;
  read(blobId: string): Promise<BlobReadResult | null>;
  getMetadata(blobId: string): Promise<BlobRecord | null>;
  remove(blobId: string): Promise<boolean>;
}

export type StudioJobType =
  | "source_to_case"
  | "package_import"
  | "copilot_patch"
  | "fairness_validate"
  | "generate_cover_art"
  | "package_export";

export interface EnqueueJobInput {
  jobType: StudioJobType;
  ownerUserId: string;
  draftId?: string | null;
  inputBlobId?: string | null;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  steps: Array<{ stepKey: string; stepOrder: number; label: string }>;
}

export interface ClaimedJob {
  jobId: string;
  jobType: StudioJobType;
  ownerUserId: string;
  draftId: string | null;
  inputBlobId: string | null;
  attempt: number;
  maxAttempts: number;
  payload: Record<string, unknown>;
}

export interface JobQueuePort {
  enqueue(input: EnqueueJobInput): Promise<{ jobId: string; replayed: boolean }>;
  claimNext(workerId: string, leaseSeconds: number): Promise<ClaimedJob | null>;
  renewLease(jobId: string, workerId: string, leaseSeconds: number): Promise<void>;
  notifyJobChanged(jobId: string): Promise<void>;
}

export interface ObservabilityPort {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export interface RuntimePorts {
  config: ConfigPort;
  auth: AuthPort;
  llm: LLMProviderPort;
  imageGen: ImageGenerationPort;
  blobs: BlobStoragePort;
  jobs: JobQueuePort;
  obs: ObservabilityPort;
}
