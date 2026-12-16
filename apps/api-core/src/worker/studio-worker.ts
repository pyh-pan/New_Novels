import crypto from "node:crypto";
import type { Pool } from "pg";
import {
  casePackageV2Schema,
  type CasePackageV2
} from "@new-novels/contracts";
import { lintCasePackageV2, splitIntoNormalizedParagraphs } from "@new-novels/domain";
import { AppError, type ClaimedJob, type RuntimePorts } from "@new-novels/ports";
import type { Repositories } from "../db/index";
import { extractSourceText } from "../services/source-extractor";

export const SOURCE_TO_CASE_STEPS = [
  { stepKey: "ingest_and_spine", stepOrder: 0, label: "源码解析与故事骨架" },
  { stepKey: "world_and_evidence_graph", stepOrder: 1, label: "世界观与证据图谱" },
  { stepKey: "agents_and_runtime_rules", stepOrder: 2, label: "角色档案与交互规则" },
  { stepKey: "chapters_and_editorial_pass", stepOrder: 3, label: "分幕章节与文学润色" },
  { stepKey: "assemble_and_fairness_gate", stepOrder: 4, label: "合卷装配与公平性校验" }
] as const;

export interface StudioWorkerOptions {
  pool: Pool;
  repos: Repositories;
  ports: RuntimePorts;
  pollIntervalMs?: number;
  leaseSeconds?: number;
  workerId?: string;
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new AppError(
      "AI_UPSTREAM_UNAVAILABLE",
      502,
      "AI stage did not return a JSON object",
      { retryable: true }
    );
  }
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppError(
      "AI_UPSTREAM_UNAVAILABLE",
      502,
      "AI stage returned malformed JSON",
      { retryable: true }
    );
  }
}

function slugify(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned.length >= 2 && /^[a-z0-9]/.test(cleaned)
    ? cleaned
    : `adapted-${crypto.randomBytes(4).toString("hex")}`;
}

function normalizeAssembledPackage(
  spine: Record<string, unknown>,
  world: Record<string, unknown>,
  cast: Record<string, unknown>,
  editorial: Record<string, unknown>,
  fallbackTitle: string
): CasePackageV2 {
  // If stage 4 or stage 3 produced a full CasePackageV2 directly, normalize its paragraphs & validate.
  const directCandidate =
    (editorial.casePackage as Record<string, unknown> | undefined) ??
    (world.casePackage as Record<string, unknown> | undefined);

  const rawManifest = (directCandidate?.manifest ?? spine.manifest ?? {}) as Record<string, unknown>;
  const rawGlobal = (directCandidate?.globalContext ?? spine.globalContext ?? {}) as Record<string, unknown>;
  const title = String(rawManifest.title ?? spine.title ?? fallbackTitle).normalize("NFC");
  const slug = slugify(String(rawManifest.slug ?? spine.slug ?? title));

  const rawActs = (directCandidate?.acts ?? spine.acts ?? [
    {
      key: "act-1",
      sortOrder: 0,
      title: "第一幕：案发初探",
      summary: "勘查现场并访谈初步证人",
      availableAgentKeys: ["general", "suspect-1"],
      lockedFactKeys: [],
      entryBeats: ["核查现场证物"]
    }
  ]) as Array<Record<string, unknown>>;

  const acts = rawActs.map((a, idx) => ({
    key: String(a.key ?? `act-${idx + 1}`),
    sortOrder: typeof a.sortOrder === "number" ? a.sortOrder : idx,
    title: String(a.title ?? `第 ${idx + 1} 幕`).normalize("NFC"),
    summary: String(a.summary ?? "").normalize("NFC"),
    availableAgentKeys:
      Array.isArray(a.availableAgentKeys) && a.availableAgentKeys.length > 0
        ? a.availableAgentKeys.map(String)
        : ["general"],
    lockedFactKeys: Array.isArray(a.lockedFactKeys) ? a.lockedFactKeys.map(String) : [],
    entryBeats: Array.isArray(a.entryBeats) ? a.entryBeats.map(String) : []
  }));

  const rawChapters = (directCandidate?.chapters ?? editorial.chapters ?? [
    {
      key: "chapter-1",
      sortOrder: 0,
      title: "第一章 序幕",
      subtitle: "案发之夜",
      bodyMarkdown: `${title}的疑案就此展开，侦探翻开第一份卷宗。`,
      availableFromStart: true,
      unlockActKey: null
    }
  ]) as Array<Record<string, unknown>>;

  const chapters = rawChapters.map((ch, idx) => {
    const body = String(ch.bodyMarkdown ?? ch.content ?? `${title} 第 ${idx + 1} 章正文`).normalize("NFC");
    const paragraphs = splitIntoNormalizedParagraphs(body);
    const safeParagraphs =
      paragraphs.length > 0
        ? paragraphs
        : [{ index: 0, text: body || "正文内容。", charCount: (body || "正文内容。").length }];
    return {
      key: String(ch.key ?? `chapter-${idx + 1}`),
      sortOrder: typeof ch.sortOrder === "number" ? ch.sortOrder : idx,
      title: String(ch.title ?? `第 ${idx + 1} 章`).normalize("NFC"),
      subtitle: String(ch.subtitle ?? "").normalize("NFC"),
      bodyMarkdown: safeParagraphs.map((p) => p.text).join("\n\n"),
      paragraphs: safeParagraphs,
      availableFromStart: ch.availableFromStart !== false,
      unlockActKey: typeof ch.unlockActKey === "string" ? ch.unlockActKey : null
    };
  });

  const rawVictims = (directCandidate?.victims ?? spine.victims ?? [
    { key: "victim-1", name: "被害人", role: "当事人", causeOfDeath: "待查" }
  ]) as Array<Record<string, unknown>>;

  const rawAgents = (directCandidate?.agents ?? cast.agents ?? []) as Array<Record<string, unknown>>;
  const rawFacts = (directCandidate?.facts ?? world.facts ?? []) as Array<Record<string, unknown>>;
  const rawClues = (directCandidate?.clues ?? world.clues ?? []) as Array<Record<string, unknown>>;
  const rawContras = (directCandidate?.contradictions ?? world.contradictions ?? []) as Array<Record<string, unknown>>;
  const rawScenes = (directCandidate?.scenes ?? world.scenes ?? []) as Array<Record<string, unknown>>;
  const rawRels = (directCandidate?.relationships ?? cast.relationships ?? []) as Array<Record<string, unknown>>;
  const rawGates = (directCandidate?.actGates ?? world.actGates ?? []) as Array<Record<string, unknown>>;
  const rawQuestions = (directCandidate?.accusationQuestions ?? world.accusationQuestions ?? []) as Array<Record<string, unknown>>;
  const rawTruth = (directCandidate?.truth ?? world.truth ?? spine.truth ?? {}) as Record<string, unknown>;

  const sourceRaw = (rawManifest.source ?? spine.source ?? {}) as Record<string, unknown>;

  const assembled: unknown = {
    manifest: {
      schemaVersion: "case-package/v2",
      slug,
      title,
      subtitle: String(rawManifest.subtitle ?? spine.subtitle ?? ""),
      synopsis: String(rawManifest.synopsis ?? spine.synopsis ?? `${title} 推理改编案卷`),
      language: String(rawManifest.language ?? "zh-CN"),
      entryActKey: String(rawManifest.entryActKey ?? acts[0]?.key ?? "act-1"),
      entryChapterKey: String(rawManifest.entryChapterKey ?? chapters[0]?.key ?? "chapter-1"),
      tags: Array.isArray(rawManifest.tags) ? rawManifest.tags.map(String) : ["adapted"],
      source: {
        title: String(sourceRaw.title ?? title),
        author: String(sourceRaw.author ?? spine.sourceAuthor ?? "原著作者"),
        origin: "generated_from_source",
        rightsStatus:
          typeof sourceRaw.rightsStatus === "string" ? sourceRaw.rightsStatus : "needs_review",
        rightsNote: String(sourceRaw.rightsNote ?? "")
      }
    },
    globalContext: {
      era: String(rawGlobal.era ?? spine.era ?? ""),
      setting: String(rawGlobal.setting ?? spine.setting ?? title),
      casePremise: String(rawGlobal.casePremise ?? spine.casePremise ?? `${title} 核心疑案`),
      toneRules: Array.isArray(rawGlobal.toneRules) ? rawGlobal.toneRules.map(String) : [],
      generalKeywords: Array.isArray(rawGlobal.generalKeywords)
        ? rawGlobal.generalKeywords.map(String)
        : []
    },
    victims: rawVictims,
    acts,
    chapters,
    agents: rawAgents,
    facts: rawFacts,
    clues: rawClues,
    contradictions: rawContras,
    scenes: rawScenes,
    relationships: rawRels,
    actGates: rawGates,
    accusationQuestions: rawQuestions,
    truth: rawTruth
  };

  const parsed = casePackageV2Schema.safeParse(assembled);
  if (parsed.success) {
    return parsed.data;
  }
  return assembled as CasePackageV2;
}

export class StudioWorker {
  private readonly repos: Repositories;
  private readonly ports: RuntimePorts;
  private readonly pollIntervalMs: number;
  private readonly leaseSeconds: number;
  private readonly workerId: string;

  private running = false;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  private activeJobPromise: Promise<void> | null = null;

  constructor(options: StudioWorkerOptions) {
    this.repos = options.repos;
    this.ports = options.ports;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.leaseSeconds = options.leaseSeconds ?? 120;
    this.workerId = options.workerId ?? `studio-worker-${crypto.randomBytes(4).toString("hex")}`;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.ports.obs.info("studio_worker.started", { workerId: this.workerId });
    this.scheduleNext(10);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.activeJobPromise) {
      await this.activeJobPromise.catch(() => {});
    }
    this.ports.obs.info("studio_worker.stopped", { workerId: this.workerId });
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.loopTimer = setTimeout(() => {
      this.loopTimer = null;
      if (!this.running) return;
      this.activeJobPromise = this.tick()
        .catch((err) => {
          this.ports.obs.error("studio_worker.tick_error", {
            workerId: this.workerId,
            error: err instanceof Error ? err.message : String(err)
          });
        })
        .finally(() => {
          this.activeJobPromise = null;
          if (this.running) {
            this.scheduleNext(this.pollIntervalMs);
          }
        });
    }, delayMs);
    this.loopTimer.unref?.();
  }

  private async tick(): Promise<void> {
    while (this.running) {
      const processed = await this.processOneJobOnce();
      if (!processed) break;
    }
  }

  /**
   * Claims and executes at most one queued Studio job.
   * Returns true if a job was claimed and processed, false if the queue was empty.
   */
  async processOneJobOnce(): Promise<boolean> {
    const job = await this.ports.jobs.claimNext(this.workerId, this.leaseSeconds);
    if (!job) return false;

    const leaseTimer = setInterval(() => {
      void this.ports.jobs.renewLease(job.jobId, this.workerId, this.leaseSeconds).catch(() => {});
    }, Math.max(5_000, Math.floor((this.leaseSeconds * 1000) / 4)));
    leaseTimer.unref?.();

    try {
      if (job.jobType === "source_to_case") {
        await this.runSourceToCaseJob(job);
      } else {
        await this.repos.studio.markJobFailed(job.jobId, "INVALID_REQUEST", {
          message: `Unsupported job type: ${job.jobType}`,
          retryable: false
        });
      }
    } finally {
      clearInterval(leaseTimer);
    }

    return true;
  }

  private async runSourceToCaseJob(job: ClaimedJob): Promise<void> {
    const steps = await this.repos.studio.getJobSteps(job.jobId);
    const checkpoints = new Map<string, Record<string, unknown>>();
    for (const s of steps) {
      if (s.status === "succeeded" && s.output) {
        checkpoints.set(s.stepKey, s.output);
      }
    }

    const fallbackTitle =
      typeof job.payload.title === "string" && job.payload.title.trim()
        ? job.payload.title.trim()
        : typeof job.payload.filename === "string"
          ? job.payload.filename.replace(/\.[^.]+$/, "")
          : "改编推理案卷";

    for (const stageDef of SOURCE_TO_CASE_STEPS) {
      if (checkpoints.has(stageDef.stepKey)) {
        continue;
      }

      // Check cancellation before starting each step
      const latestJob = await this.repos.studio.getJob(job.jobId);
      if (!latestJob || latestJob.status === "cancelled") {
        return;
      }

      const startPct = stageDef.stepOrder * 20 + 5;
      const donePct = (stageDef.stepOrder + 1) * 20;
      const stepStart = Date.now();
      await this.repos.studio.markStepRunning(job.jobId, stageDef.stepKey, startPct);

      try {
        if (stageDef.stepKey === "ingest_and_spine") {
          if (!job.inputBlobId) {
            throw new AppError("BLOB_NOT_FOUND", 404, "Source upload blob is missing for adaptation job");
          }
          const blob = await this.ports.blobs.read(job.inputBlobId);
          if (!blob) {
            throw new AppError("BLOB_NOT_FOUND", 404, "Source upload blob could not be read");
          }
          const extracted = await extractSourceText(
            blob.bytes,
            blob.record.filename,
            blob.record.mimeType
          );
          if (!this.ports.llm.isEnabled()) {
            throw new AppError(
              "TEXT_AI_UNAVAILABLE",
              503,
              "Text AI service is unavailable for adaptation"
            );
          }
          const excerpt = extracted.text.slice(0, 14_000);
          const llmRes = await this.ports.llm.complete({
            tier: "primary",
            maxTokens: 2000,
            temperature: 0.3,
            messages: [
              {
                role: "system",
                content:
                  "你是推理小说改编导演（Stage 1: ingest_and_spine）。根据原文提取案件核心骨架，输出严格 JSON 对象，包含 title, subtitle, synopsis, slug, era, setting, casePremise, sourceAuthor, victims, acts, truthSummary。"
              },
              {
                role: "user",
                content: `期望标题：${fallbackTitle}\n原文节选（${extracted.charCount} 字）：\n${excerpt}`
              }
            ]
          });
          const spine = extractJsonObject(llmRes.text);
          const output = {
            sourceExcerpt: excerpt.slice(0, 6000),
            charCount: extracted.charCount,
            format: extracted.format,
            spine
          };
          checkpoints.set(stageDef.stepKey, output);
          await this.repos.studio.markStepSucceeded(job.jobId, stageDef.stepKey, output, {
            progressPct: donePct,
            latencyMs: Date.now() - stepStart,
            tokenUsage: { ...llmRes.usage }
          });
        } else if (stageDef.stepKey === "world_and_evidence_graph") {
          if (!this.ports.llm.isEnabled()) {
            throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI service is unavailable");
          }
          const stage0 = checkpoints.get("ingest_and_spine") ?? {};
          const llmRes = await this.ports.llm.complete({
            tier: "primary",
            maxTokens: 3000,
            temperature: 0.3,
            messages: [
              {
                role: "system",
                content:
                  "你是推理案件图谱设计师（Stage 2: world_and_evidence_graph）。基于故事骨架构建无死锁的事实、线索、矛盾、现场、幕推进门禁、最终指认问题与真相，输出严格 JSON 对象：facts, clues, contradictions, scenes, actGates, accusationQuestions, truth。"
              },
              {
                role: "user",
                content: JSON.stringify({
                  spine: stage0.spine,
                  sourceExcerpt: stage0.sourceExcerpt
                })
              }
            ]
          });
          const world = extractJsonObject(llmRes.text);
          const output = { world };
          checkpoints.set(stageDef.stepKey, output);
          await this.repos.studio.markStepSucceeded(job.jobId, stageDef.stepKey, output, {
            progressPct: donePct,
            latencyMs: Date.now() - stepStart,
            tokenUsage: { ...llmRes.usage }
          });
        } else if (stageDef.stepKey === "agents_and_runtime_rules") {
          if (!this.ports.llm.isEnabled()) {
            throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI service is unavailable");
          }
          const stage0 = checkpoints.get("ingest_and_spine") ?? {};
          const stage1 = checkpoints.get("world_and_evidence_graph") ?? {};
          const llmRes = await this.ports.llm.complete({
            tier: "primary",
            maxTokens: 3000,
            temperature: 0.3,
            messages: [
              {
                role: "system",
                content:
                  "你是推理角色与防剧透规则设计师（Stage 3: agents_and_runtime_rules）。必须包含 general 助理与可盘问 NPC，严格分离 coverStory 与 guardrailSecrets，输出严格 JSON 对象：agents, relationships。"
              },
              {
                role: "user",
                content: JSON.stringify({
                  spine: stage0.spine,
                  world: stage1.world
                })
              }
            ]
          });
          const cast = extractJsonObject(llmRes.text);
          const output = { cast };
          checkpoints.set(stageDef.stepKey, output);
          await this.repos.studio.markStepSucceeded(job.jobId, stageDef.stepKey, output, {
            progressPct: donePct,
            latencyMs: Date.now() - stepStart,
            tokenUsage: { ...llmRes.usage }
          });
        } else if (stageDef.stepKey === "chapters_and_editorial_pass") {
          if (!this.ports.llm.isEnabled()) {
            throw new AppError("TEXT_AI_UNAVAILABLE", 503, "Text AI service is unavailable");
          }
          const stage0 = checkpoints.get("ingest_and_spine") ?? {};
          const stage1 = checkpoints.get("world_and_evidence_graph") ?? {};
          const stage2 = checkpoints.get("agents_and_runtime_rules") ?? {};
          const llmRes = await this.ports.llm.complete({
            tier: "primary",
            maxTokens: 3500,
            temperature: 0.4,
            messages: [
              {
                role: "system",
                content:
                  "你是文学编辑（Stage 4: chapters_and_editorial_pass）。撰写优雅克制的中文推理章节，首章绝不剧透真凶，输出严格 JSON 对象：chapters, adaptationNotes。"
              },
              {
                role: "user",
                content: JSON.stringify({
                  spine: stage0.spine,
                  world: stage1.world,
                  cast: stage2.cast
                })
              }
            ]
          });
          const editorial = extractJsonObject(llmRes.text);
          const output = { editorial };
          checkpoints.set(stageDef.stepKey, output);
          await this.repos.studio.markStepSucceeded(job.jobId, stageDef.stepKey, output, {
            progressPct: donePct,
            latencyMs: Date.now() - stepStart,
            tokenUsage: { ...llmRes.usage }
          });
        } else if (stageDef.stepKey === "assemble_and_fairness_gate") {
          const stage0 = checkpoints.get("ingest_and_spine") ?? {};
          const stage1 = checkpoints.get("world_and_evidence_graph") ?? {};
          const stage2 = checkpoints.get("agents_and_runtime_rules") ?? {};
          const stage3 = checkpoints.get("chapters_and_editorial_pass") ?? {};

          const spine = (stage0.spine ?? {}) as Record<string, unknown>;
          const world = (stage1.world ?? {}) as Record<string, unknown>;
          const cast = (stage2.cast ?? {}) as Record<string, unknown>;
          const editorial = (stage3.editorial ?? {}) as Record<string, unknown>;

          const pkg = normalizeAssembledPackage(spine, world, cast, editorial, fallbackTitle);
          const report = lintCasePackageV2(pkg);

          // Optional cover generation if independent image AI key is configured (non-fatal)
          let coverBlobId: string | null = null;
          if (this.ports.imageGen.isEnabled()) {
            try {
              const img = await this.ports.imageGen.generate({
                prompt: `Classic vintage detective novel book cover art, moody editorial illustration, no text. Title theme: ${pkg.manifest.title}. Setting: ${pkg.globalContext.setting}.`,
                aspectRatio: "3:4"
              });
              const savedBlob = await this.ports.blobs.save({
                purpose: "case_cover",
                filename: `${pkg.manifest.slug}-cover.png`,
                mimeType: img.mimeType,
                bytes: img.bytes,
                ownerUserId: job.ownerUserId
              });
              coverBlobId = savedBlob.id;
            } catch (imgErr) {
              this.ports.obs.warn("studio_worker.cover_gen_skipped", {
                jobId: job.jobId,
                reason: imgErr instanceof Error ? imgErr.message : String(imgErr)
              });
            }
          }

          const adaptationNotes =
            typeof editorial.adaptationNotes === "string" ? editorial.adaptationNotes : "";

          const draft = await this.repos.studio.createDraft({
            ownerUserId: job.ownerUserId,
            origin: "generated_from_source",
            casePackage: pkg,
            validationReport: report,
            adaptationNotes,
            coverBlobId,
            idempotencyKey: `job:${job.jobId}`,
            ensureUniqueSlug: true
          });

          const output = {
            draftId: draft.draftId,
            caseId: draft.caseId,
            isPublishable: draft.isPublishable,
            fatalCount: report.fatalCount,
            warningCount: report.warningCount,
            coverBlobId
          };

          await this.repos.studio.markStepSucceeded(job.jobId, stageDef.stepKey, output, {
            progressPct: 100,
            latencyMs: Date.now() - stepStart
          });
          await this.repos.studio.markJobSucceeded(job.jobId, {
            draftId: draft.draftId,
            resultJson: output
          });
        }
      } catch (err) {
        const latencyMs = Date.now() - stepStart;
        const errorCode = err instanceof AppError ? err.code : "AI_UPSTREAM_UNAVAILABLE";
        const errorMessage =
          err instanceof AppError
            ? err.message
            : "Adaptation step failed unexpectedly";
        const retryable = err instanceof AppError ? err.retryable : true;

        await this.repos.studio.markStepFailed(
          job.jobId,
          stageDef.stepKey,
          errorMessage,
          latencyMs
        );
        await this.repos.studio.markJobFailed(job.jobId, errorCode, {
          message: errorMessage,
          failedStepKey: stageDef.stepKey,
          retryable
        });
        return;
      }
    }
  }
}
