import type {
  AccusationStateDto,
  ApiErrorEnvelope,
  BlobMetaDto,
  CaseRecapDto,
  CaseShelfSummary,
  CaseVersionBundle,
  CopilotProposalDto,
  CreateCopilotProposalRequest,
  CreateHighlightRequest,
  CreateNoteRequest,
  CreateSaveRequest,
  CreateTurnRequest,
  GameSaveSnapshot,
  ImmutableChapterDto,
  InspectSceneRequest,
  InspectSceneResponse,
  InvestigationTurnDto,
  PatchNoteRequest,
  PatchSaveRequest,
  PatchStudioDraftRequest,
  PlayerNoteDto,
  PublishStudioDraftRequest,
  SaveHintsResponse,
  SaveSummary,
  SessionMe,
  StudioDraftDetail,
  StudioDraftRevisionDto,
  StudioDraftSummary,
  StudioJobDetail,
  StudioJobSseEvent,
  SubmitAccusationRequest,
  SubmitAccusationResponse,
  TextHighlightDto,
  TurnSseEvent,
  ValidationReport
} from "@new-novels/contracts";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;

  constructor(status: number, envelope: ApiErrorEnvelope["error"]) {
    super(envelope.message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = envelope.code;
    this.retryable = envelope.retryable;
    this.details = envelope.details;
    this.requestId = envelope.requestId;
  }
}

export interface ApiResponse<T> {
  data: T;
  etag: string | null;
  status: number;
}

export interface NewNovelsClientOptions {
  /** Base URL (empty string uses relative URLs so CoWork router / document.baseURI handles subpaths). */
  baseUrl?: string;
  getHeaders?: () => Record<string, string>;
  fetchImpl?: typeof fetch;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function resolveClientUrl(path: string, baseUrl = ""): string {
  const clean = path.replace(/^\/+/, "");
  if (baseUrl) {
    return `${baseUrl.replace(/\/+$/, "")}/${clean}`;
  }
  if (typeof document !== "undefined") {
    const baseHref = document.querySelector("base")?.getAttribute("href");
    if (baseHref && baseHref.trim()) {
      const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
      return new URL(clean, new URL(baseHref, origin)).toString();
    }
  }
  return `/${clean}`;
}

export function createNewNovelsClient(options: NewNovelsClientOptions = {}) {
  const baseUrl = options.baseUrl ?? "";
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request<T>(
    method: string,
    path: string,
    opts?: {
      body?: unknown;
      formData?: FormData;
      idempotencyKey?: string;
      ifMatchVersion?: number | string;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    }
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(options.getHeaders?.() ?? {}),
      ...(opts?.headers ?? {})
    };
    if (opts?.idempotencyKey) {
      headers["Idempotency-Key"] = opts.idempotencyKey;
    }
    if (opts?.ifMatchVersion !== undefined) {
      headers["If-Match"] =
        typeof opts.ifMatchVersion === "number"
          ? `"v${opts.ifMatchVersion}"`
          : opts.ifMatchVersion;
    }
    let bodyInit: BodyInit | undefined;
    if (opts?.formData) {
      bodyInit = opts.formData;
    } else if (opts?.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyInit = JSON.stringify(opts.body);
    }

    const res = await fetchFn(resolveClientUrl(path, baseUrl), {
      method,
      headers,
      body: bodyInit,
      signal: opts?.signal
    });

    if (res.status === 204) {
      return { data: undefined as T, etag: res.headers.get("etag"), status: 204 };
    }

    const contentType = res.headers.get("content-type") ?? "";
    const json = (await res.json().catch(() => null)) as
      | { data?: T; error?: ApiErrorEnvelope["error"] }
      | null;

    if (!res.ok) {
      const err = json?.error ?? {
        code: "INTERNAL_ERROR" as const,
        message: `HTTP ${res.status}`,
        retryable: res.status >= 500,
        requestId: res.headers.get("x-request-id") ?? ""
      };
      throw new ApiClientError(res.status, err);
    }

    if (json === null && !contentType.includes("application/json")) {
      throw new ApiClientError(502, {
        code: "INTERNAL_ERROR",
        message: `Unexpected non-JSON response (${contentType || "unknown"}) for ${method} ${path}`,
        retryable: false,
        requestId: res.headers.get("x-request-id") ?? ""
      });
    }

    return {
      data: (json?.data ?? json) as T,
      etag: res.headers.get("etag"),
      status: res.status
    };
  }

  async function* streamTurn(
    saveId: string,
    payload: CreateTurnRequest,
    opts?: {
      idempotencyKey?: string;
      ifMatchVersion?: number;
      signal?: AbortSignal;
    }
  ): AsyncGenerator<TurnSseEvent, void, void> {
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      "Idempotency-Key": opts?.idempotencyKey ?? generateIdempotencyKey(),
      ...(options.getHeaders?.() ?? {})
    };
    if (opts?.ifMatchVersion !== undefined) {
      headers["If-Match"] = `"v${opts.ifMatchVersion}"`;
    }

    const res = await fetchFn(
      resolveClientUrl(`api/v1/saves/${encodeURIComponent(saveId)}/turns`, baseUrl),
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: opts?.signal
      }
    );

    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as ApiErrorEnvelope | null;
      throw new ApiClientError(
        res.status,
        json?.error ?? {
          code: "INTERNAL_ERROR",
          message: `HTTP ${res.status}`,
          retryable: res.status >= 500,
          requestId: res.headers.get("x-request-id") ?? ""
        }
      );
    }

    const reader = res.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const parsed = parseSseBlock<TurnSseEvent>(block);
        if (parsed) yield parsed;
      }
    }
    if (buffer.trim()) {
      const parsed = parseSseBlock<TurnSseEvent>(buffer);
      if (parsed) yield parsed;
    }
  }

  return {
    resolveUrl: (path: string) => resolveClientUrl(path, baseUrl),

    getHealthz: () =>
      request<{
        status: string;
        service: string;
        apiVersion: string;
        checks: Record<string, string>;
      }>("GET", "api/v1/healthz"),

    getSessionMe: () => request<SessionMe>("GET", "api/v1/session/me"),

    listCases: (params?: { visibility?: string; q?: string }) => {
      const sp = new URLSearchParams();
      if (params?.visibility) sp.set("visibility", params.visibility);
      if (params?.q) sp.set("q", params.q);
      const qs = sp.toString();
      return request<CaseShelfSummary[]>("GET", `api/v1/cases${qs ? `?${qs}` : ""}`);
    },

    getCaseBundle: (versionId: string) =>
      request<CaseVersionBundle>(
        "GET",
        `api/v1/case-versions/${encodeURIComponent(versionId)}/bundle`
      ),

    getChapter: (versionId: string, chapterKey: string, saveId?: string) => {
      const qs = saveId ? `?saveId=${encodeURIComponent(saveId)}` : "";
      return request<ImmutableChapterDto>(
        "GET",
        `api/v1/case-versions/${encodeURIComponent(versionId)}/chapters/${encodeURIComponent(chapterKey)}${qs}`
      );
    },

    listSaves: (caseId?: string) => {
      const qs = caseId ? `?caseId=${encodeURIComponent(caseId)}` : "";
      return request<SaveSummary[]>("GET", `api/v1/saves${qs}`);
    },

    createOrResumeSave: (body: CreateSaveRequest, idempotencyKey = generateIdempotencyKey()) =>
      request<GameSaveSnapshot>("POST", "api/v1/saves", { body, idempotencyKey }),

    getSave: (saveId: string) =>
      request<GameSaveSnapshot>("GET", `api/v1/saves/${encodeURIComponent(saveId)}`),

    patchSave: (saveId: string, body: PatchSaveRequest, ifMatchVersion?: number) =>
      request<GameSaveSnapshot>("PATCH", `api/v1/saves/${encodeURIComponent(saveId)}`, {
        body,
        ifMatchVersion
      }),

    deleteSave: (saveId: string) =>
      request<void>("DELETE", `api/v1/saves/${encodeURIComponent(saveId)}`),

    getSaveHints: (saveId: string) =>
      request<SaveHintsResponse>("GET", `api/v1/saves/${encodeURIComponent(saveId)}/hints`),

    listTurns: (saveId: string, params?: { afterSeq?: number; agentKey?: string }) => {
      const sp = new URLSearchParams();
      if (params?.afterSeq !== undefined) sp.set("afterSeq", String(params.afterSeq));
      if (params?.agentKey) sp.set("agentKey", params.agentKey);
      const qs = sp.toString();
      return request<InvestigationTurnDto[]>(
        "GET",
        `api/v1/saves/${encodeURIComponent(saveId)}/turns${qs ? `?${qs}` : ""}`
      );
    },

    streamTurn,

    submitTurnJson: (
      saveId: string,
      body: CreateTurnRequest,
      opts?: { idempotencyKey?: string; ifMatchVersion?: number }
    ) =>
      request<{
        turn: InvestigationTurnDto;
        stateVersion: number;
        actUnlocked: unknown;
      }>("POST", `api/v1/saves/${encodeURIComponent(saveId)}/turns`, {
        body,
        idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        ifMatchVersion: opts?.ifMatchVersion
      }),

    inspectScene: (
      saveId: string,
      sceneKey: string,
      body: InspectSceneRequest,
      opts?: { idempotencyKey?: string; ifMatchVersion?: number }
    ) =>
      request<InspectSceneResponse>(
        "POST",
        `api/v1/saves/${encodeURIComponent(saveId)}/scenes/${encodeURIComponent(sceneKey)}/inspect`,
        {
          body,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
          ifMatchVersion: opts?.ifMatchVersion
        }
      ),

    listNotes: (saveId: string) =>
      request<PlayerNoteDto[]>("GET", `api/v1/saves/${encodeURIComponent(saveId)}/notes`),

    createNote: (
      saveId: string,
      body: CreateNoteRequest,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<{ note: PlayerNoteDto; highlight: TextHighlightDto | null }>(
        "POST",
        `api/v1/saves/${encodeURIComponent(saveId)}/notes`,
        { body, idempotencyKey }
      ),

    patchNote: (saveId: string, noteId: string, body: PatchNoteRequest, ifMatchVersion: number) =>
      request<PlayerNoteDto>(
        "PATCH",
        `api/v1/saves/${encodeURIComponent(saveId)}/notes/${encodeURIComponent(noteId)}`,
        { body, ifMatchVersion }
      ),

    deleteNote: (saveId: string, noteId: string) =>
      request<void>(
        "DELETE",
        `api/v1/saves/${encodeURIComponent(saveId)}/notes/${encodeURIComponent(noteId)}`
      ),

    listHighlights: (saveId: string) =>
      request<TextHighlightDto[]>("GET", `api/v1/saves/${encodeURIComponent(saveId)}/highlights`),

    createHighlight: (
      saveId: string,
      body: Omit<CreateHighlightRequest, "color"> & { color?: CreateHighlightRequest["color"] },
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<TextHighlightDto>(
        "POST",
        `api/v1/saves/${encodeURIComponent(saveId)}/highlights`,
        { body, idempotencyKey }
      ),

    getAccusation: (saveId: string) =>
      request<AccusationStateDto>("GET", `api/v1/saves/${encodeURIComponent(saveId)}/accusation`),

    submitAccusation: (
      saveId: string,
      body: SubmitAccusationRequest,
      opts?: { idempotencyKey?: string; ifMatchVersion?: number }
    ) =>
      request<SubmitAccusationResponse>(
        "POST",
        `api/v1/saves/${encodeURIComponent(saveId)}/accusations`,
        {
          body,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
          ifMatchVersion: opts?.ifMatchVersion
        }
      ),

    getRecap: (saveId: string) =>
      request<CaseRecapDto>("GET", `api/v1/saves/${encodeURIComponent(saveId)}/recap`),

    /* ---------------- Studio v2 ---------------- */

    listStudioDrafts: () => request<StudioDraftSummary[]>("GET", "api/v1/studio/drafts"),

    getStudioDraft: (draftId: string) =>
      request<StudioDraftDetail>("GET", `api/v1/studio/drafts/${encodeURIComponent(draftId)}`),

    forkCaseToDraft: (fromCaseVersionId: string, idempotencyKey = generateIdempotencyKey()) =>
      request<StudioDraftDetail>("POST", "api/v1/studio/drafts", {
        body: { fromCaseVersionId },
        idempotencyKey
      }),

    validatePackageZip: (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      return request<{ valid: boolean; publishable: boolean; report: ValidationReport }>(
        "POST",
        "api/v1/studio/packages/validate",
        { formData }
      );
    },

    importPackageZip: (file: File, idempotencyKey = generateIdempotencyKey()) => {
      const formData = new FormData();
      formData.append("file", file);
      return request<StudioDraftDetail>("POST", "api/v1/studio/drafts/import", {
        formData,
        idempotencyKey
      });
    },

    startSourceAdaptation: (
      file: File,
      title?: string,
      idempotencyKey = generateIdempotencyKey()
    ) => {
      const formData = new FormData();
      formData.append("file", file);
      if (title) formData.append("title", title);
      return request<{ jobId: string; status: string; eventsPath: string; pollPath: string }>(
        "POST",
        "api/v1/studio/adaptations",
        { formData, idempotencyKey }
      );
    },

    listStudioJobs: () => request<StudioJobDetail[]>("GET", "api/v1/studio/jobs"),

    getStudioJob: (jobId: string) =>
      request<StudioJobDetail>("GET", `api/v1/studio/jobs/${encodeURIComponent(jobId)}`),

    retryStudioJob: (jobId: string, idempotencyKey = generateIdempotencyKey()) =>
      request<{ jobId: string; status: string }>(
        "POST",
        `api/v1/studio/jobs/${encodeURIComponent(jobId)}/retry`,
        { idempotencyKey }
      ),

    cancelStudioJob: (jobId: string) =>
      request<{ jobId: string; status: string }>(
        "POST",
        `api/v1/studio/jobs/${encodeURIComponent(jobId)}/cancel`
      ),

    subscribeStudioJob: (
      jobId: string,
      onEvent: (ev: StudioJobSseEvent) => void,
      onError?: (err: unknown) => void
    ): (() => void) => {
      if (typeof EventSource === "undefined") {
        return () => {};
      }
      const es = new EventSource(
        resolveClientUrl(`api/v1/studio/jobs/${encodeURIComponent(jobId)}/events`, baseUrl)
      );
      const eventTypes: Array<StudioJobSseEvent["event"]> = [
        "job.snapshot",
        "step.started",
        "step.completed",
        "job.completed",
        "job.failed"
      ];
      for (const type of eventTypes) {
        es.addEventListener(type, (msg) => {
          try {
            const data = JSON.parse((msg as MessageEvent).data);
            onEvent({ event: type, data } as StudioJobSseEvent);
            if (type === "job.completed" || type === "job.failed") {
              es.close();
            }
          } catch (e) {
            onError?.(e);
          }
        });
      }
      es.onerror = (err) => onError?.(err);
      return () => es.close();
    },

    patchStudioDraft: (
      draftId: string,
      body: PatchStudioDraftRequest,
      ifMatchRevision: number,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<StudioDraftDetail>("PATCH", `api/v1/studio/drafts/${encodeURIComponent(draftId)}`, {
        body,
        ifMatchVersion: `"rev-${ifMatchRevision}"`,
        idempotencyKey
      }),

    listStudioRevisions: (draftId: string) =>
      request<StudioDraftRevisionDto[]>(
        "GET",
        `api/v1/studio/drafts/${encodeURIComponent(draftId)}/revisions`
      ),

    restoreStudioRevision: (
      draftId: string,
      revisionId: string,
      ifMatchRevision: number,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<StudioDraftDetail>(
        "POST",
        `api/v1/studio/drafts/${encodeURIComponent(draftId)}/revisions/${encodeURIComponent(revisionId)}/restore`,
        {
          ifMatchVersion: `"rev-${ifMatchRevision}"`,
          idempotencyKey
        }
      ),

    createCopilotProposal: (
      draftId: string,
      body: CreateCopilotProposalRequest,
      ifMatchRevision: number,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<CopilotProposalDto>(
        "POST",
        `api/v1/studio/drafts/${encodeURIComponent(draftId)}/copilot/proposals`,
        {
          body,
          ifMatchVersion: `"rev-${ifMatchRevision}"`,
          idempotencyKey
        }
      ),

    applyCopilotProposal: (
      draftId: string,
      proposalId: string,
      ifMatchRevision: number,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<StudioDraftDetail>(
        "POST",
        `api/v1/studio/drafts/${encodeURIComponent(draftId)}/copilot/proposals/${encodeURIComponent(proposalId)}/apply`,
        {
          ifMatchVersion: `"rev-${ifMatchRevision}"`,
          idempotencyKey
        }
      ),

    generateDraftCover: (
      draftId: string,
      promptHint: string | undefined,
      ifMatchRevision: number,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<{ blob: BlobMetaDto; draftId: string }>(
        "POST",
        `api/v1/studio/drafts/${encodeURIComponent(draftId)}/cover/generate`,
        {
          body: { promptHint },
          ifMatchVersion: `"rev-${ifMatchRevision}"`,
          idempotencyKey
        }
      ),

    publishStudioDraft: (
      draftId: string,
      body: PublishStudioDraftRequest,
      ifMatchRevision: number,
      idempotencyKey = generateIdempotencyKey()
    ) =>
      request<{
        caseId: string;
        slug: string;
        versionId: string;
        versionNo: number;
        publishedAt: string;
        visibility: string;
      }>("POST", `api/v1/studio/drafts/${encodeURIComponent(draftId)}/publish`, {
        body,
        ifMatchVersion: `"rev-${ifMatchRevision}"`,
        idempotencyKey
      })
  };
}

function parseSseBlock<T>(block: string): T | null {
  let eventName = "";
  const dataLines: string[] = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (!eventName || dataLines.length === 0) return null;
  try {
    return { event: eventName, data: JSON.parse(dataLines.join("\n")) } as T;
  } catch {
    return null;
  }
}

export type NewNovelsClient = ReturnType<typeof createNewNovelsClient>;
