import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent
} from "react";
import { Link, useNavigate } from "react-router-dom";
import type {
  CaseShelfSummary,
  StudioDraftSummary,
  StudioJobDetail,
  ValidationReport
} from "@new-novels/contracts";
import { AdaptationJobMonitor } from "../components/AdaptationJobMonitor";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CloseIcon,
  FolderArchiveIcon,
  SparklesIcon,
  UploadIcon
} from "../components/Icons";
import { UserIdentityPill } from "../components/UserIdentityPill";
import { useAppContext } from "../context/AppContext";
import { formatShortDate } from "../lib/format";
import {
  DRAFT_ORIGIN_LABELS,
  DRAFT_STATUS_LABELS,
  formatApiError
} from "../lib/labels";

interface ZipPreviewState {
  valid: boolean;
  publishable: boolean;
  report: ValidationReport;
}

const RECENT_FAILED_JOB_WINDOW_MS = 24 * 60 * 60 * 1000;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pickRecoverableAdaptationJob(
  jobs: StudioJobDetail[],
  dismissedIds: Set<string>
): StudioJobDetail | null {
  const adaptationJobs = jobs
    .filter((j) => j.jobType === "source_to_case" && !dismissedIds.has(j.jobId))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

  const running = adaptationJobs.find((j) => j.status === "queued" || j.status === "running");
  if (running) return running;

  const now = Date.now();
  const recentFailed = adaptationJobs.find((j) => {
    if (j.status !== "failed") return false;
    const ts = Date.parse(j.finishedAt ?? j.createdAt) || 0;
    return now - ts <= RECENT_FAILED_JOB_WINDOW_MS;
  });
  return recentFailed ?? null;
}

export function StudioHomePage() {
  const { client, session, pushToast } = useAppContext();
  const navigate = useNavigate();

  const [drafts, setDrafts] = useState<StudioDraftSummary[]>([]);
  const [cases, setCases] = useState<CaseShelfSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Source adaptation state
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceDragOver, setSourceDragOver] = useState(false);
  const [startingAdaptation, setStartingAdaptation] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  // Package ZIP state
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipDragOver, setZipDragOver] = useState(false);
  const [validatingZip, setValidatingZip] = useState(false);
  const [importingZip, setImportingZip] = useState(false);
  const [zipPreview, setZipPreview] = useState<ZipPreviewState | null>(null);

  // Forking case state
  const [forkingVersionId, setForkingVersionId] = useState<string | null>(null);

  const sourceInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const dismissedJobIdsRef = useRef<Set<string>>(new Set());

  const maxSourceBytes = session?.capabilities.maxSourceUploadBytes ?? 20 * 1024 * 1024;
  const maxPackageBytes = session?.capabilities.maxPackageUploadBytes ?? 50 * 1024 * 1024;

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const jobsPromise =
        typeof client.listStudioJobs === "function"
          ? client.listStudioJobs().catch(() => ({ data: [] as StudioJobDetail[] }))
          : Promise.resolve({ data: [] as StudioJobDetail[] });

      const [draftsRes, casesRes, jobsRes] = await Promise.all([
        client.listStudioDrafts(),
        client.listCases(),
        jobsPromise
      ]);

      setDrafts(draftsRes.data);
      setCases(casesRes.data);

      const recovered = pickRecoverableAdaptationJob(jobsRes.data, dismissedJobIdsRef.current);
      if (recovered) {
        setActiveJobId((prev) => prev ?? recovered.jobId);
      }
    } catch (err) {
      setError(formatApiError(err, "加载 Studio 草稿列表失败"));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const acceptSourceFile = useCallback(
    (file: File | null) => {
      if (!file) {
        setSourceFile(null);
        return;
      }
      if (!/\.(txt|md|pdf)$/i.test(file.name)) {
        pushToast("仅支持 .txt / .md / .pdf 格式的小说原稿文件", "warning");
        return;
      }
      if (file.size > maxSourceBytes) {
        pushToast(
          `小说原稿超过大小限制（最大 ${formatBytes(maxSourceBytes)}，当前 ${formatBytes(file.size)}）`,
          "error"
        );
        return;
      }
      setSourceFile(file);
    },
    [maxSourceBytes, pushToast]
  );

  const acceptZipFile = useCallback(
    (file: File | null) => {
      if (!file) {
        setZipFile(null);
        setZipPreview(null);
        return;
      }
      if (!/\.zip$/i.test(file.name)) {
        pushToast("请选择 .zip 格式的 Case Package v2 案件包", "warning");
        return;
      }
      if (file.size > maxPackageBytes) {
        pushToast(
          `案件包超过大小限制（最大 ${formatBytes(maxPackageBytes)}，当前 ${formatBytes(file.size)}）`,
          "error"
        );
        return;
      }
      setZipFile(file);
      setZipPreview(null);
    },
    [maxPackageBytes, pushToast]
  );

  const handleSourceDrop = (ev: ReactDragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    setSourceDragOver(false);
    const file = ev.dataTransfer.files?.[0] ?? null;
    acceptSourceFile(file);
  };

  const handleZipDrop = (ev: ReactDragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    setZipDragOver(false);
    const file = ev.dataTransfer.files?.[0] ?? null;
    acceptZipFile(file);
  };

  const clearSourceFile = () => {
    setSourceFile(null);
    if (sourceInputRef.current) sourceInputRef.current.value = "";
  };

  const clearZipFile = () => {
    setZipFile(null);
    setZipPreview(null);
    if (zipInputRef.current) zipInputRef.current.value = "";
  };

  const handleStartAdaptation = async () => {
    if (!sourceFile || startingAdaptation) return;
    setStartingAdaptation(true);
    try {
      const res = await client.startSourceAdaptation(
        sourceFile,
        sourceTitle.trim() || undefined
      );
      dismissedJobIdsRef.current.delete(res.data.jobId);
      setActiveJobId(res.data.jobId);
      clearSourceFile();
      setSourceTitle("");
      pushToast("已启动 5 阶段原著改编流水线", "info");
    } catch (err) {
      pushToast(formatApiError(err, "提交原著改编任务失败"), "error");
    } finally {
      setStartingAdaptation(false);
    }
  };

  const handleValidateZip = async () => {
    if (!zipFile || validatingZip) return;
    setValidatingZip(true);
    try {
      const res = await client.validatePackageZip(zipFile);
      setZipPreview(res.data);
      pushToast(
        res.data.publishable
          ? "案件包校验通过，可直接导入并发布"
          : `校验发现 ${res.data.report.fatalCount} 项致命问题，仍可导入草稿在工作台修复`,
        res.data.publishable ? "success" : "warning"
      );
    } catch (err) {
      pushToast(formatApiError(err, "校验案件包失败"), "error");
    } finally {
      setValidatingZip(false);
    }
  };

  const handleImportZip = async () => {
    if (!zipFile || importingZip) return;
    setImportingZip(true);
    try {
      const res = await client.importPackageZip(zipFile);
      pushToast(`已导入案件草稿《${res.data.title}》`, "success");
      navigate(`/studio/cases/${encodeURIComponent(res.data.draftId)}`);
    } catch (err) {
      pushToast(formatApiError(err, "导入案件包失败"), "error");
    } finally {
      setImportingZip(false);
    }
  };

  const handleForkCase = async (item: CaseShelfSummary) => {
    if (forkingVersionId) return;
    setForkingVersionId(item.publishedVersionId);
    try {
      const res = await client.forkCaseToDraft(item.publishedVersionId);
      pushToast(`已派生《${item.title}》为新草稿`, "success");
      navigate(`/studio/cases/${encodeURIComponent(res.data.draftId)}`);
    } catch (err) {
      pushToast(formatApiError(err, "派生案件草稿失败"), "error");
    } finally {
      setForkingVersionId(null);
    }
  };

  const draftsSection = (
    <section aria-label="我的案件草稿">
      {loading ? (
        <div className="draft-list" role="status" aria-label="正在载入草稿列表">
          <div style={{ marginBottom: 4 }}>
            <span className="skeleton-line skeleton-line-lg" style={{ width: 160 }} />
          </div>
          {[0, 1].map((idx) => (
            <div key={idx} className="skeleton-card" style={{ padding: "14px 18px" }}>
              <span className="skeleton-line skeleton-line-lg" style={{ width: "44%" }} />
              <span className="skeleton-line skeleton-line-sm" style={{ width: "32%" }} />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "baseline",
              flexWrap: "wrap",
              gap: 8,
              marginBottom: 12
            }}
          >
            <h1 style={{ margin: 0, fontFamily: "var(--reader)", fontSize: 22, fontWeight: 600 }}>
              我的案件草稿
            </h1>
            <span className="muted" style={{ fontSize: 12 }}>
              共 {drafts.length} 份 · 随时续编、Copilot 协同修订与公平性验证
            </span>
          </div>

          {error ? (
            <div className="shelf-empty" role="alert" style={{ marginBottom: 24 }}>
              <p style={{ marginTop: 0 }}>{error}</p>
              <button type="button" className="btn btn-primary" onClick={() => void loadData()}>
                重试
              </button>
            </div>
          ) : drafts.length === 0 ? (
            <div className="shelf-empty" style={{ marginTop: 24 }}>
              尚无草稿。你可以上传原著、导入案件包，或从下方已有案件派生草稿。
            </div>
          ) : (
            <div className="draft-list">
              {drafts.map((draft) => {
                const workbenchHref = `/studio/cases/${encodeURIComponent(draft.draftId)}`;
                return (
                  <article
                    key={draft.draftId}
                    className="draft-row"
                    onClick={() => navigate(workbenchHref)}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          flexWrap: "wrap"
                        }}
                      >
                        <strong style={{ fontFamily: "var(--reader)", fontSize: 16.5 }}>
                          {draft.title}
                        </strong>
                        <span className="tnum muted" style={{ fontSize: 12 }}>
                          Rev #{draft.revisionNo}
                        </span>
                        {draft.fatalCount > 0 ? (
                          <span className="meta-dot is-cornered tnum">{draft.fatalCount} 致命</span>
                        ) : (
                          <span
                            className={`meta-dot tnum ${
                              draft.warningCount > 0 ? "is-guarded" : "is-calm"
                            }`}
                          >
                            {draft.warningCount > 0
                              ? `0 致命 · ${draft.warningCount} 警告`
                              : "可发布 · 0 警告"}
                          </span>
                        )}
                        {draft.fatalCount > 0 && draft.warningCount > 0 && (
                          <span className="meta-dot is-guarded tnum">{draft.warningCount} 警告</span>
                        )}
                      </div>
                      <div className="draft-row-meta">
                        <span>{DRAFT_ORIGIN_LABELS[draft.origin] ?? draft.origin}</span>
                        <span aria-hidden="true">·</span>
                        <span>{DRAFT_STATUS_LABELS[draft.status] ?? draft.status}</span>
                        <span aria-hidden="true">·</span>
                        <span>更新于 {formatShortDate(draft.updatedAt)}</span>
                      </div>
                    </div>

                    <Link
                      to={workbenchHref}
                      className="btn btn-sm btn-primary"
                      onClick={(ev) => ev.stopPropagation()}
                    >
                      <span>打开审阅工作台</span>
                      <ArrowRightIcon size={14} />
                    </Link>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );

  const creationSection = (
    <section className="dropzone-grid" aria-label="创建或导入案件">
      <article className="dropzone-card">
        <h2 style={{ margin: "0 0 4px", fontFamily: "var(--reader)", fontSize: 17 }}>
          上传小说原文改编
        </h2>
        <p className="studio-card-desc" style={{ marginBottom: 8 }}>
          支持拖拽 <code>.txt</code> / <code>.md</code> / <code>.pdf</code>，通过 5
          阶段结构化流水线生成 Case Package v2 草稿。
        </p>

        <input
          ref={sourceInputRef}
          type="file"
          accept=".txt,.md,.pdf"
          aria-label="选择小说原文文件"
          className="sr-only"
          onChange={(ev) => acceptSourceFile(ev.target.files?.[0] ?? null)}
        />

        <div
          role="button"
          tabIndex={0}
          className={`dropzone-area ${sourceDragOver ? "is-dragover" : ""}`}
          onClick={() => sourceInputRef.current?.click()}
          onKeyDown={(ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              sourceInputRef.current?.click();
            }
          }}
          onDragEnter={(ev) => {
            ev.preventDefault();
            setSourceDragOver(true);
          }}
          onDragOver={(ev) => {
            ev.preventDefault();
            setSourceDragOver(true);
          }}
          onDragLeave={() => setSourceDragOver(false)}
          onDrop={handleSourceDrop}
        >
          <UploadIcon size={22} />
          {sourceFile ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <span style={{ fontWeight: 600, fontSize: 13, color: "var(--ink)" }}>
                {sourceFile.name}
              </span>
              <span className="stamp stamp-warm tnum">{formatBytes(sourceFile.size)}</span>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="清除已选小说文件"
                onClick={(ev) => {
                  ev.stopPropagation();
                  clearSourceFile();
                }}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ) : (
            <>
              <div style={{ fontWeight: 500, fontSize: 13 }}>
                拖拽小说文稿至此，或点击选择文件
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                最大支持 {formatBytes(maxSourceBytes)} · 自动断章、抽取人物与公平性验证
              </div>
            </>
          )}
        </div>

        <label className="field-label" htmlFor="studio-source-title">
          案件标题（可选）
        </label>
        <input
          id="studio-source-title"
          className="input"
          placeholder="留空则由流水线根据原文自动拟定"
          value={sourceTitle}
          onChange={(ev) => setSourceTitle(ev.target.value)}
        />

        <div className="studio-action-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!sourceFile || startingAdaptation}
            onClick={() => void handleStartAdaptation()}
          >
            <SparklesIcon small />
            <span>{startingAdaptation ? "提交中…" : "启动 5 阶段改编"}</span>
          </button>
          {session && !session.capabilities.textAiEnabled && (
            <span className="muted" style={{ fontSize: 12 }}>
              提示：当前环境文本 AI 未启用时，将使用降级或校验提示。
            </span>
          )}
        </div>
      </article>

      <article className="dropzone-card">
        <h2 style={{ margin: "0 0 4px", fontFamily: "var(--reader)", fontSize: 17 }}>
          导入案件包 (.zip)
        </h2>
        <p className="studio-card-desc" style={{ marginBottom: 8 }}>
          支持只读公平性体检预览，或直接导入为可编辑草稿，借助 Copilot 修复阻塞项。
        </p>

        <input
          ref={zipInputRef}
          type="file"
          accept=".zip"
          aria-label="选择案件包文件"
          className="sr-only"
          onChange={(ev) => acceptZipFile(ev.target.files?.[0] ?? null)}
        />

        <div
          role="button"
          tabIndex={0}
          className={`dropzone-area ${zipDragOver ? "is-dragover" : ""}`}
          onClick={() => zipInputRef.current?.click()}
          onKeyDown={(ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              zipInputRef.current?.click();
            }
          }}
          onDragEnter={(ev) => {
            ev.preventDefault();
            setZipDragOver(true);
          }}
          onDragOver={(ev) => {
            ev.preventDefault();
            setZipDragOver(true);
          }}
          onDragLeave={() => setZipDragOver(false)}
          onDrop={handleZipDrop}
        >
          <FolderArchiveIcon size={22} />
          {zipFile ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <span style={{ fontWeight: 600, fontSize: 13, color: "var(--ink)" }}>
                {zipFile.name}
              </span>
              <span className="stamp stamp-warm tnum">{formatBytes(zipFile.size)}</span>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="清除已选案件包"
                onClick={(ev) => {
                  ev.stopPropagation();
                  clearZipFile();
                }}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ) : (
            <>
              <div style={{ fontWeight: 500, fontSize: 13 }}>
                拖拽 .zip 案件包至此，或点击导入
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                最大支持 {formatBytes(maxPackageBytes)} · 兼容 Case Package v2 规范
              </div>
            </>
          )}
        </div>

        <div className="studio-action-row">
          <button
            type="button"
            className="btn"
            disabled={!zipFile || validatingZip}
            onClick={() => void handleValidateZip()}
          >
            {validatingZip ? "校验中…" : "仅校验预览"}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!zipFile || importingZip}
            onClick={() => void handleImportZip()}
          >
            <UploadIcon small />
            <span>{importingZip ? "导入中…" : "导入为草稿"}</span>
          </button>
        </div>

        {zipPreview && (
          <div style={{ marginTop: 14 }} aria-label="案件包校验预览">
            <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <span className={`stamp ${zipPreview.publishable ? "stamp-moss" : "stamp-oxide"}`}>
                {zipPreview.publishable ? "可发布" : "存在阻断问题"}
              </span>
              <span className="stamp stamp-oxide tnum">致命 {zipPreview.report.fatalCount}</span>
              <span className="stamp stamp-brass tnum">警告 {zipPreview.report.warningCount}</span>
            </div>
            {zipPreview.report.issues.slice(0, 5).map((issue, idx) => (
              <div key={`${issue.code}-${idx}`} className={`issue-item sev-${issue.severity}`}>
                <div className="issue-path">
                  [{issue.severity}] {issue.code} · {issue.path}
                </div>
                <div>{issue.message}</div>
              </div>
            ))}
          </div>
        )}
      </article>
    </section>
  );

  const pinDraftsOnTop = loading || Boolean(error) || drafts.length > 0;

  return (
    <div className="studio-home-page">
      <header className="masthead">
        <div className="topbar-zone-left">
          <Link to="/" className="btn btn-ghost" style={{ padding: "0 8px" }}>
            <ArrowLeftIcon size={15} />
            <span>故事书架</span>
          </Link>
          <span className="topbar-sep" aria-hidden="true" />
          <span className="brand-wordmark" style={{ fontSize: 17 }}>
            创作者 Studio
          </span>
        </div>
        <div className="masthead-right">
          {session && <UserIdentityPill user={session.user} />}
        </div>
      </header>

      <main className="studio-main">
        {activeJobId && (
          <AdaptationJobMonitor
            jobId={activeJobId}
            onCompleted={(draftId) => {
              navigate(`/studio/cases/${encodeURIComponent(draftId)}`);
            }}
            onDismiss={() => {
              dismissedJobIdsRef.current.add(activeJobId);
              setActiveJobId(null);
              void loadData();
            }}
          />
        )}

        {pinDraftsOnTop ? (
          <>
            {draftsSection}
            {creationSection}
          </>
        ) : (
          <>
            {creationSection}
            {draftsSection}
          </>
        )}

        {cases.length > 0 && (
          <section aria-label="派生已有案件" style={{ marginTop: 28 }}>
            <h2
              style={{
                margin: "0 0 12px",
                fontFamily: "var(--reader)",
                fontSize: 19,
                fontWeight: 600
              }}
            >
              从已有案件派生草稿
            </h2>
            <div className="fork-grid">
              {cases.map((c) => (
                <article key={c.caseId} className="fork-card">
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: 14 }}>{c.title}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {c.sourceAuthor} · v{c.versionNo}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={Boolean(forkingVersionId)}
                    onClick={() => void handleForkCase(c)}
                  >
                    {forkingVersionId === c.publishedVersionId ? "派生中…" : "派生草稿"}
                  </button>
                </article>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
