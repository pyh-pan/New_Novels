import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type {
  CaseShelfSummary,
  StudioDraftSummary,
  ValidationReport
} from "@new-novels/contracts";
import { AdaptationJobMonitor } from "../components/AdaptationJobMonitor";
import { ArrowLeftIcon, SparklesIcon, UploadIcon } from "../components/Icons";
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
  const [startingAdaptation, setStartingAdaptation] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  // Package ZIP state
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [validatingZip, setValidatingZip] = useState(false);
  const [importingZip, setImportingZip] = useState(false);
  const [zipPreview, setZipPreview] = useState<ZipPreviewState | null>(null);

  // Forking case state
  const [forkingVersionId, setForkingVersionId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [draftsRes, casesRes] = await Promise.all([
        client.listStudioDrafts(),
        client.listCases()
      ]);
      setDrafts(draftsRes.data);
      setCases(casesRes.data);
    } catch (err) {
      setError(formatApiError(err, "加载 Studio 草稿列表失败"));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleStartAdaptation = async () => {
    if (!sourceFile || startingAdaptation) return;
    setStartingAdaptation(true);
    try {
      const res = await client.startSourceAdaptation(
        sourceFile,
        sourceTitle.trim() || undefined
      );
      setActiveJobId(res.data.jobId);
      setSourceFile(null);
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

  return (
    <div className="studio-home-page">
      <header className="library-masthead">
        <div className="library-masthead-inner">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Link to="/" className="topbar-back">
              <ArrowLeftIcon small />
              <span>故事书架</span>
            </Link>
            <span className="topbar-divider" aria-hidden="true" />
            <span className="brand-title" style={{ fontSize: 19 }}>
              创作者 Studio
            </span>
          </div>
          {session && <UserIdentityPill user={session.user} />}
        </div>
      </header>

      <main className="studio-main">
        {activeJobId && (
          <AdaptationJobMonitor
            jobId={activeJobId}
            onDismiss={() => {
              setActiveJobId(null);
              void loadData();
            }}
          />
        )}

        <section className="studio-create-grid" aria-label="创建或导入案件">
          <article className="studio-card">
            <h2>上传小说原文改编</h2>
            <p className="studio-card-desc">
              上传 <code>.txt</code> / <code>.md</code> / <code>.pdf</code> 小说原稿，通过 5 阶段结构化流水线生成可审阅的 Case Package v2 草稿。
            </p>
            <input
              type="file"
              accept=".txt,.md,.pdf"
              aria-label="选择小说原文文件"
              className="file-drop-input"
              onChange={(ev) => setSourceFile(ev.target.files?.[0] ?? null)}
            />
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
                {startingAdaptation ? "提交中…" : "启动 5 阶段改编"}
              </button>
              {session && !session.capabilities.textAiEnabled && (
                <span className="muted" style={{ fontSize: 12 }}>
                  提示：当前环境文本 AI 未启用时，将使用降级或校验提示。
                </span>
              )}
            </div>
          </article>

          <article className="studio-card">
            <h2>导入案件包 (.zip)</h2>
            <p className="studio-card-desc">
              支持只读公平性校验预览，或直接导入为可编辑草稿（即使存在致命问题也可进入工作台借助 Copilot 修复）。
            </p>
            <input
              type="file"
              accept=".zip"
              aria-label="选择案件包 ZIP 文件"
              className="file-drop-input"
              onChange={(ev) => {
                setZipFile(ev.target.files?.[0] ?? null);
                setZipPreview(null);
              }}
            />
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
                {importingZip ? "导入中…" : "导入为草稿"}
              </button>
            </div>

            {zipPreview && (
              <div style={{ marginTop: 14 }} aria-label="案件包校验预览">
                <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                  <span className={`pill ${zipPreview.publishable ? "pill-moss" : "pill-oxide"}`}>
                    {zipPreview.publishable ? "可发布" : "存在阻断问题"}
                  </span>
                  <span className="pill pill-oxide">致命 {zipPreview.report.fatalCount}</span>
                  <span className="pill pill-brass">警告 {zipPreview.report.warningCount}</span>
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

        <section aria-label="我的案件草稿">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
            <h2 style={{ margin: 0, fontFamily: "var(--reader)", fontSize: 21 }}>我的案件草稿</h2>
            <span className="muted" style={{ fontSize: 12 }}>
              共 {drafts.length} 份草稿
            </span>
          </div>

          {loading ? (
            <div className="shelf-empty">正在载入草稿列表…</div>
          ) : error ? (
            <div className="shelf-empty" role="alert">
              <p style={{ marginTop: 0 }}>{error}</p>
              <button type="button" className="btn btn-primary" onClick={() => void loadData()}>
                重试
              </button>
            </div>
          ) : drafts.length === 0 ? (
            <div className="shelf-empty" style={{ marginBottom: 24 }}>
              尚无草稿。你可以上传原著、导入案件包，或从下方已有案件派生草稿。
            </div>
          ) : (
            <div className="draft-list">
              {drafts.map((draft) => (
                <article key={draft.draftId} className="draft-row">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontFamily: "var(--reader)", fontSize: 17 }}>
                        {draft.title}
                      </strong>
                      <span className="pill">
                        {DRAFT_STATUS_LABELS[draft.status] ?? draft.status}
                      </span>
                      <span className="pill pill-slate">Rev #{draft.revisionNo}</span>
                      {draft.fatalCount > 0 ? (
                        <span className="pill pill-oxide">{draft.fatalCount} 致命</span>
                      ) : (
                        <span className="pill pill-moss">可发布</span>
                      )}
                      {draft.warningCount > 0 && (
                        <span className="pill pill-brass">{draft.warningCount} 警告</span>
                      )}
                    </div>
                    <div className="draft-row-meta">
                      <span>{DRAFT_ORIGIN_LABELS[draft.origin] ?? draft.origin}</span>
                      <span>·</span>
                      <span>slug: {draft.slug}</span>
                      <span>·</span>
                      <span>更新于 {formatShortDate(draft.updatedAt)}</span>
                    </div>
                  </div>
                  <Link
                    to={`/studio/cases/${encodeURIComponent(draft.draftId)}`}
                    className="btn btn-sm btn-primary"
                  >
                    打开审阅工作台
                  </Link>
                </article>
              ))}
            </div>
          )}
        </section>

        {cases.length > 0 && (
          <section aria-label="派生已有案件">
            <h2 style={{ margin: "24px 0 12px", fontFamily: "var(--reader)", fontSize: 20 }}>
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
