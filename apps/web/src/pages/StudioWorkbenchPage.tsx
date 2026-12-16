import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { JsonPatchOp, StudioDraftDetail } from "@new-novels/contracts";
import { ApiClientError } from "@new-novels/sdk";
import {
  AlertIcon,
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  EditIcon,
  HistoryIcon,
  SparklesIcon
} from "../components/Icons";
import { PublishDraftModal } from "../components/PublishDraftModal";
import { RevisionHistoryDrawer } from "../components/RevisionHistoryDrawer";
import { StudioCopilotPanel } from "../components/StudioCopilotPanel";
import { useAppContext } from "../context/AppContext";
import { formatApiError, RIGHTS_LABELS } from "../lib/labels";

type WorkbenchSelection =
  | { kind: "overview" }
  | { kind: "validation" }
  | { kind: "acts" }
  | { kind: "chapter"; index: number }
  | { kind: "agent"; index: number }
  | { kind: "evidence" }
  | { kind: "scenes" }
  | { kind: "accusation" };

interface InlineFieldEditorProps {
  label: string;
  path: string;
  value: string;
  multiline?: boolean;
  onSave: (path: string, nextValue: string, label: string) => Promise<void>;
}

function InlineFieldEditor({
  label,
  path,
  value,
  multiline = false,
  onSave
}: InlineFieldEditorProps) {
  const [editing, setEditing] = useState(false);
  const [draftVal, setDraftVal] = useState(value);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraftVal(value);
  }, [value]);

  const commit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave(path, draftVal, label);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="wb-field-card">
      <div className="wb-field-head">
        <div>
          <strong style={{ fontSize: 13 }}>{label}</strong>{" "}
          <span className="issue-path">{path}</span>
        </div>
        {!editing ? (
          <button
            type="button"
            className="icon-btn"
            aria-label={`编辑${label}`}
            onClick={() => setEditing(true)}
          >
            <EditIcon small />
          </button>
        ) : (
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              className="icon-btn"
              aria-label={`保存${label}`}
              disabled={saving}
              onClick={() => void commit()}
            >
              <CheckIcon small />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`取消编辑${label}`}
              disabled={saving}
              onClick={() => {
                setDraftVal(value);
                setEditing(false);
              }}
            >
              <CloseIcon small />
            </button>
          </div>
        )}
      </div>

      {editing ? (
        multiline ? (
          <textarea
            className="textarea"
            rows={5}
            aria-label={label}
            value={draftVal}
            onChange={(ev) => setDraftVal(ev.target.value)}
          />
        ) : (
          <input
            className="input"
            aria-label={label}
            value={draftVal}
            onChange={(ev) => setDraftVal(ev.target.value)}
          />
        )
      ) : (
        <p className="wb-field-value">{value || "（空）"}</p>
      )}
    </div>
  );
}

function mapIssuePathToSelection(issuePath: string, draft: StudioDraftDetail): WorkbenchSelection {
  const chapterMatch = /^\/chapters\/(\d+)/.exec(issuePath);
  if (chapterMatch) {
    const idx = Number(chapterMatch[1]);
    if (idx >= 0 && idx < draft.casePackage.chapters.length) return { kind: "chapter", index: idx };
  }
  const agentMatch = /^\/agents\/(\d+)/.exec(issuePath);
  if (agentMatch) {
    const idx = Number(agentMatch[1]);
    if (idx >= 0 && idx < draft.casePackage.agents.length) return { kind: "agent", index: idx };
  }
  if (issuePath.startsWith("/acts") || issuePath.startsWith("/actGates")) return { kind: "acts" };
  if (
    issuePath.startsWith("/facts") ||
    issuePath.startsWith("/clues") ||
    issuePath.startsWith("/contradictions")
  ) {
    return { kind: "evidence" };
  }
  if (issuePath.startsWith("/scenes")) return { kind: "scenes" };
  if (issuePath.startsWith("/accusationQuestions") || issuePath.startsWith("/truth")) {
    return { kind: "accusation" };
  }
  return { kind: "overview" };
}

export function StudioWorkbenchPage() {
  const { draftId = "" } = useParams<{ draftId: string }>();
  const { client, session, pushToast } = useAppContext();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<StudioDraftDetail | null>(null);
  const [selection, setSelection] = useState<WorkbenchSelection>({ kind: "overview" });
  const [copilotOverridePath, setCopilotOverridePath] = useState<string | null>(null);
  const [copilotPrefill, setCopilotPrefill] = useState("");
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);

  const [coverPromptHint, setCoverPromptHint] = useState("");
  const [generatingCover, setGeneratingCover] = useState(false);

  const loadDraft = useCallback(async () => {
    if (!draftId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await client.getStudioDraft(draftId);
      setDraft(res.data);
    } catch (err) {
      setError(formatApiError(err, "加载案件草稿失败"));
    } finally {
      setLoading(false);
    }
  }, [client, draftId]);

  useEffect(() => {
    void loadDraft();
  }, [loadDraft]);

  const handleManualPatch = async (path: string, nextValue: unknown, label: string) => {
    if (!draft) return;
    const operations: JsonPatchOp[] = [{ op: "replace", path, value: nextValue }];
    try {
      const res = await client.patchStudioDraft(
        draft.draftId,
        {
          operations,
          comment: `手动编辑：${label}`,
          targetNodeRef: path,
          source: "manual_edit"
        },
        draft.revisionNo
      );
      setDraft(res.data);
      pushToast(`已保存「${label}」（Rev #${res.data.revisionNo}）`, "success");
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "VERSION_CONFLICT") {
        void loadDraft();
      }
      pushToast(formatApiError(err, `保存「${label}」失败`), "error");
      throw err;
    }
  };

  const handleGenerateCover = async () => {
    if (!draft || generatingCover) return;
    setGeneratingCover(true);
    try {
      const res = await client.generateDraftCover(
        draft.draftId,
        coverPromptHint.trim() || undefined,
        draft.revisionNo
      );
      setDraft((prev) => (prev ? { ...prev, coverBlobId: res.data.blob.blobId } : prev));
      setCoverPromptHint("");
      pushToast("AI 封面已生成并关联至当前草稿", "success");
      void loadDraft();
    } catch (err) {
      pushToast(formatApiError(err, "生成 AI 封面失败"), "error");
    } finally {
      setGeneratingCover(false);
    }
  };

  const copilotContext = useMemo(() => {
    if (!draft) return { path: "/manifest", label: "清单", excerpt: "" };
    const pkg = draft.casePackage;
    if (copilotOverridePath) {
      return {
        path: copilotOverridePath,
        label: `指定节点 (${copilotOverridePath})`,
        excerpt: `当前聚焦路径：${copilotOverridePath}`
      };
    }
    switch (selection.kind) {
      case "overview":
        return {
          path: "/manifest",
          label: "案件清单与背景",
          excerpt: `${pkg.manifest.title}\n${pkg.manifest.synopsis}\n背景：${pkg.globalContext.casePremise}`
        };
      case "validation":
        return {
          path: draft.validationReport.issues[0]?.path ?? "/manifest",
          label: "公平性校验问题",
          excerpt: draft.validationReport.issues
            .slice(0, 3)
            .map((i) => `[${i.severity}] ${i.code} (${i.path}): ${i.message}`)
            .join("\n")
        };
      case "acts":
        return {
          path: "/acts/0",
          label: "幕结构与推进门禁",
          excerpt: pkg.acts.map((a) => `${a.title}: ${a.summary}`).join("\n")
        };
      case "chapter": {
        const ch = pkg.chapters[selection.index];
        return {
          path: `/chapters/${selection.index}`,
          label: ch ? `章节 · ${ch.title}` : "章节",
          excerpt: ch ? ch.bodyMarkdown.slice(0, 800) : ""
        };
      }
      case "agent": {
        const ag = pkg.agents[selection.index];
        return {
          path: `/agents/${selection.index}`,
          label: ag ? `角色 · ${ag.name}` : "角色",
          excerpt: ag
            ? `${ag.name} (${ag.publicRole})\n风格：${ag.personality.speechStyle}\n托词：${ag.coverStory.join("；")}`
            : ""
        };
      }
      case "evidence":
        return {
          path: "/clues/0",
          label: "事实、线索与矛盾",
          excerpt: pkg.clues
            .slice(0, 4)
            .map((c) => `${c.title}: ${c.text}`)
            .join("\n")
        };
      case "scenes":
        return {
          path: "/scenes/0",
          label: "可勘查现场",
          excerpt: pkg.scenes
            .slice(0, 3)
            .map((s) => `${s.title} (${s.location}): ${s.ambientText}`)
            .join("\n")
        };
      case "accusation":
        return {
          path: "/truth",
          label: "最终指认与真相",
          excerpt: `真凶：${pkg.truth.culpritEntityName}\n手法：${pkg.truth.method}\n动机：${pkg.truth.motive}`
        };
    }
  }, [draft, selection, copilotOverridePath]);

  const selectNode = (next: WorkbenchSelection) => {
    setSelection(next);
    setCopilotOverridePath(null);
  };

  if (loading) {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>正在载入 Studio 工作台…</h1>
          <p>读取案件包结构与公平性校验报告中。</p>
        </div>
      </div>
    );
  }

  if (error || !draft) {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>无法打开草稿工作台</h1>
          <p>{error ?? "草稿不存在或无访问权限。"}</p>
          <div className="state-card-actions">
            <Link to="/studio" className="btn">
              返回 Studio 首页
            </Link>
            <button type="button" className="btn btn-primary" onClick={() => void loadDraft()}>
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  const pkg = draft.casePackage;
  const coverUrl = draft.coverBlobId
    ? client.resolveUrl(`api/v1/blobs/${encodeURIComponent(draft.coverBlobId)}`)
    : null;
  const imageAiEnabled = Boolean(session?.capabilities.imageAiEnabled);

  return (
    <div className="workbench-root">
      <header className="workspace-topbar">
        <div className="topbar-left">
          <Link to="/studio" className="topbar-back">
            <ArrowLeftIcon small />
            <span>Studio</span>
          </Link>
          <span className="topbar-divider" aria-hidden="true" />
          <h1 className="topbar-case-title">{pkg.manifest.title}</h1>
          <span className="pill pill-slate">Rev #{draft.revisionNo}</span>
          {draft.validationReport.fatalCount > 0 ? (
            <button
              type="button"
              className="pill pill-oxide"
              style={{ borderStyle: "solid" }}
              onClick={() => selectNode({ kind: "validation" })}
            >
              <AlertIcon small />
              {draft.validationReport.fatalCount} 致命 · {draft.validationReport.warningCount} 警告
            </button>
          ) : (
            <button
              type="button"
              className="pill pill-moss"
              onClick={() => selectNode({ kind: "validation" })}
            >
              0 致命 · {draft.validationReport.warningCount} 警告
            </button>
          )}
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRevisionsOpen(true)}
          >
            <HistoryIcon small />
            修订历史
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => setPublishOpen(true)}
          >
            发布案件
          </button>
        </div>
      </header>

      <div className="workbench-shell">
        {/* Left Tree */}
        <nav className="wb-tree" aria-label="案件结构导航">
          <div className="wb-tree-group">
            <div className="wb-tree-label">案卷总览</div>
            <button
              type="button"
              className={`wb-tree-item ${selection.kind === "overview" ? "is-active" : ""}`}
              onClick={() => selectNode({ kind: "overview" })}
            >
              <span>概览与清单</span>
            </button>
            <button
              type="button"
              className={`wb-tree-item ${selection.kind === "validation" ? "is-active" : ""}`}
              onClick={() => selectNode({ kind: "validation" })}
            >
              <span>公平性校验报告</span>
              <span
                className={`pill ${
                  draft.validationReport.fatalCount > 0 ? "pill-oxide" : "pill-moss"
                }`}
              >
                {draft.validationReport.issues.length}
              </span>
            </button>
            <button
              type="button"
              className={`wb-tree-item ${selection.kind === "acts" ? "is-active" : ""}`}
              onClick={() => selectNode({ kind: "acts" })}
            >
              <span>幕与推进门禁</span>
              <span>{pkg.acts.length}</span>
            </button>
          </div>

          <div className="wb-tree-group">
            <div className="wb-tree-label">章节正文 ({pkg.chapters.length})</div>
            {pkg.chapters.map((ch, idx) => (
              <button
                key={ch.key}
                type="button"
                className={`wb-tree-item wb-tree-subitem ${
                  selection.kind === "chapter" && selection.index === idx ? "is-active" : ""
                }`}
                onClick={() => selectNode({ kind: "chapter", index: idx })}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {ch.title}
                </span>
              </button>
            ))}
          </div>

          <div className="wb-tree-group">
            <div className="wb-tree-label">角色与人设 ({pkg.agents.length})</div>
            {pkg.agents.map((ag, idx) => (
              <button
                key={ag.key}
                type="button"
                className={`wb-tree-item wb-tree-subitem ${
                  selection.kind === "agent" && selection.index === idx ? "is-active" : ""
                }`}
                onClick={() => selectNode({ kind: "agent", index: idx })}
              >
                <span>{ag.name}</span>
                <span style={{ fontSize: 11, opacity: 0.72 }}>
                  {ag.type === "general" ? "助手" : "NPC"}
                </span>
              </button>
            ))}
          </div>

          <div className="wb-tree-group">
            <div className="wb-tree-label">证据与真相</div>
            <button
              type="button"
              className={`wb-tree-item ${selection.kind === "evidence" ? "is-active" : ""}`}
              onClick={() => selectNode({ kind: "evidence" })}
            >
              <span>事实、线索与矛盾</span>
              <span>{pkg.clues.length}</span>
            </button>
            <button
              type="button"
              className={`wb-tree-item ${selection.kind === "scenes" ? "is-active" : ""}`}
              onClick={() => selectNode({ kind: "scenes" })}
            >
              <span>可勘查现场</span>
              <span>{pkg.scenes.length}</span>
            </button>
            <button
              type="button"
              className={`wb-tree-item ${selection.kind === "accusation" ? "is-active" : ""}`}
              onClick={() => selectNode({ kind: "accusation" })}
            >
              <span>最终指认与真相</span>
              <span>{pkg.accusationQuestions.length}</span>
            </button>
          </div>
        </nav>

        {/* Center Inspector */}
        <main className="wb-inspector" aria-label="节点审阅与编辑">
          <div className="wb-inspector-inner">
            {selection.kind === "overview" && (
              <>
                <div className="wb-section-head">
                  <h2>概览与清单 (Manifest)</h2>
                  <span className="pill">{RIGHTS_LABELS[pkg.manifest.source.rightsStatus]}</span>
                </div>

                <InlineFieldEditor
                  label="案件标题"
                  path="/manifest/title"
                  value={pkg.manifest.title}
                  onSave={handleManualPatch}
                />
                <InlineFieldEditor
                  label="副标题"
                  path="/manifest/subtitle"
                  value={pkg.manifest.subtitle}
                  onSave={handleManualPatch}
                />
                <InlineFieldEditor
                  label="内容简介"
                  path="/manifest/synopsis"
                  value={pkg.manifest.synopsis}
                  multiline
                  onSave={handleManualPatch}
                />
                <InlineFieldEditor
                  label="案件前提 (casePremise)"
                  path="/globalContext/casePremise"
                  value={pkg.globalContext.casePremise}
                  multiline
                  onSave={handleManualPatch}
                />
                <InlineFieldEditor
                  label="时代与舞台设定"
                  path="/globalContext/setting"
                  value={pkg.globalContext.setting}
                  multiline
                  onSave={handleManualPatch}
                />

                <div className="wb-field-card">
                  <div className="wb-field-head">
                    <strong style={{ fontSize: 13 }}>案件封面与 AI 封面生成</strong>
                    <span className={`pill ${imageAiEnabled ? "pill-moss" : "pill-slate"}`}>
                      {imageAiEnabled ? "图像生成可用" : "图像生成未启用"}
                    </span>
                  </div>
                  <div className="cover-preview-box">
                    {coverUrl ? (
                      <img className="cover-preview-thumb" src={coverUrl} alt="案件封面预览" />
                    ) : (
                      <div
                        className="cover-preview-thumb"
                        style={{
                          display: "grid",
                          placeItems: "center",
                          color: "#f6f0e4",
                          fontFamily: "var(--reader)",
                          padding: 12,
                          textAlign: "center"
                        }}
                      >
                        {pkg.manifest.title}
                      </div>
                    )}
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <label className="field-label" htmlFor="cover-prompt-hint">
                        封面风格提示词（可选）
                      </label>
                      <input
                        id="cover-prompt-hint"
                        className="input"
                        placeholder="例如：英伦荒原石屋、雨夜油灯、古典侦探书籍版画风格"
                        value={coverPromptHint}
                        disabled={!imageAiEnabled || generatingCover}
                        onChange={(ev) => setCoverPromptHint(ev.target.value)}
                      />
                      <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 10 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={!imageAiEnabled || generatingCover}
                          onClick={() => void handleGenerateCover()}
                        >
                          <SparklesIcon small />
                          {generatingCover ? "生成中…" : "生成 AI 封面"}
                        </button>
                        {!imageAiEnabled && (
                          <span className="muted" style={{ fontSize: 12 }}>
                            当前环境未启用图像生成能力（imageAiEnabled = false），发布时将展示排版封面。
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {selection.kind === "validation" && (
              <>
                <div className="wb-section-head">
                  <h2>公平性校验报告 (Fairness Linter)</h2>
                  <span
                    className={`pill ${draft.isPublishable ? "pill-moss" : "pill-oxide"}`}
                  >
                    {draft.isPublishable ? "可发布" : "需修复致命错误"}
                  </span>
                </div>

                {draft.validationReport.reachability && (
                  <div className="wb-field-card">
                    <strong style={{ display: "block", marginBottom: 8, fontSize: 13 }}>
                      逻辑可达性图谱摘要
                    </strong>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <span className="pill pill-moss">
                        可达幕：{draft.validationReport.reachability.reachableActKeys.length}
                      </span>
                      <span className="pill pill-moss">
                        可达线索：{draft.validationReport.reachability.reachableClueKeys.length}
                      </span>
                      <span className="pill pill-moss">
                        可达事实：{draft.validationReport.reachability.reachableFactKeys.length}
                      </span>
                      {draft.validationReport.reachability.unreachableActKeys.length > 0 && (
                        <span className="pill pill-oxide">
                          不可达幕：{draft.validationReport.reachability.unreachableActKeys.join(", ")}
                        </span>
                      )}
                      {draft.validationReport.reachability.missingDecisiveEvidenceKeys.length > 0 && (
                        <span className="pill pill-oxide">
                          缺失决定性证据：
                          {draft.validationReport.reachability.missingDecisiveEvidenceKeys.join(", ")}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {draft.validationReport.issues.length === 0 ? (
                  <p className="muted">全部公平性校验规则已通过，无致命错误或警告。</p>
                ) : (
                  draft.validationReport.issues.map((issue, idx) => (
                    <article key={`${issue.code}-${idx}`} className={`issue-item sev-${issue.severity}`}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <span className="issue-path">
                          [{issue.severity.toUpperCase()}] {issue.code} · {issue.path}
                        </span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => selectNode(mapIssuePathToSelection(issue.path, draft))}
                          >
                            定位节点
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => {
                              selectNode(mapIssuePathToSelection(issue.path, draft));
                              setCopilotOverridePath(issue.path);
                              setCopilotPrefill(
                                `请修复校验问题 ${issue.code}（${issue.message}）${
                                  issue.suggestion ? `。建议：${issue.suggestion}` : ""
                                }`
                              );
                            }}
                          >
                            Copilot 修复
                          </button>
                        </div>
                      </div>
                      <p style={{ margin: "6px 0 0", fontSize: 13.5 }}>{issue.message}</p>
                      {issue.suggestion && (
                        <p className="muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>
                          建议：{issue.suggestion}
                        </p>
                      )}
                    </article>
                  ))
                )}
              </>
            )}

            {selection.kind === "acts" && (
              <>
                <div className="wb-section-head">
                  <h2>幕结构与推进门禁</h2>
                </div>
                {pkg.acts.map((act, idx) => (
                  <div key={act.key} style={{ marginBottom: 18 }}>
                    <h3 style={{ margin: "0 0 8px", fontFamily: "var(--reader)" }}>
                      第 {idx + 1} 幕 · {act.title} ({act.key})
                    </h3>
                    <InlineFieldEditor
                      label="幕标题"
                      path={`/acts/${idx}/title`}
                      value={act.title}
                      onSave={handleManualPatch}
                    />
                    <InlineFieldEditor
                      label="幕摘要"
                      path={`/acts/${idx}/summary`}
                      value={act.summary}
                      multiline
                      onSave={handleManualPatch}
                    />
                  </div>
                ))}
                {pkg.actGates.length > 0 && (
                  <>
                    <h3 style={{ fontFamily: "var(--reader)" }}>推进门禁 (Act Gates)</h3>
                    {pkg.actGates.map((gate, idx) => (
                      <InlineFieldEditor
                        key={gate.key}
                        label={`门禁 ${gate.fromActKey} → ${gate.toActKey} 推进叙述`}
                        path={`/actGates/${idx}/unlockNarrative`}
                        value={gate.unlockNarrative}
                        multiline
                        onSave={handleManualPatch}
                      />
                    ))}
                  </>
                )}
              </>
            )}

            {selection.kind === "chapter" && pkg.chapters[selection.index] && (() => {
              const ch = pkg.chapters[selection.index]!;
              return (
                <>
                  <div className="wb-section-head">
                    <h2>{ch.title}</h2>
                    <span className="pill">
                      {ch.availableFromStart ? "开篇可阅读" : `解锁幕：${ch.unlockActKey ?? "-"}`}
                    </span>
                  </div>
                  <InlineFieldEditor
                    label="章节标题"
                    path={`/chapters/${selection.index}/title`}
                    value={ch.title}
                    onSave={handleManualPatch}
                  />
                  <InlineFieldEditor
                    label="章节副标题"
                    path={`/chapters/${selection.index}/subtitle`}
                    value={ch.subtitle}
                    onSave={handleManualPatch}
                  />
                  <InlineFieldEditor
                    label="章节正文 (Markdown)"
                    path={`/chapters/${selection.index}/bodyMarkdown`}
                    value={ch.bodyMarkdown}
                    multiline
                    onSave={handleManualPatch}
                  />
                </>
              );
            })()}

            {selection.kind === "agent" && pkg.agents[selection.index] && (() => {
              const ag = pkg.agents[selection.index]!;
              return (
                <>
                  <div className="wb-section-head">
                    <h2>
                      {ag.name} <span className="muted" style={{ fontSize: 14 }}>({ag.key})</span>
                    </h2>
                    <span className="pill">{ag.type === "general" ? "通用调查助手" : "登场 NPC"}</span>
                  </div>
                  <InlineFieldEditor
                    label="角色名"
                    path={`/agents/${selection.index}/name`}
                    value={ag.name}
                    onSave={handleManualPatch}
                  />
                  <InlineFieldEditor
                    label="公开身份"
                    path={`/agents/${selection.index}/publicRole`}
                    value={ag.publicRole}
                    onSave={handleManualPatch}
                  />
                  <InlineFieldEditor
                    label="说话风格 (speechStyle)"
                    path={`/agents/${selection.index}/personality/speechStyle`}
                    value={ag.personality.speechStyle}
                    multiline
                    onSave={handleManualPatch}
                  />
                  <div className="wb-field-card">
                    <strong style={{ fontSize: 13 }}>掩护说辞 (coverStory · 注入提示词)</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {ag.coverStory.length > 0 ? (
                        ag.coverStory.map((s, i) => <li key={i}>{s}</li>)
                      ) : (
                        <li className="muted">无</li>
                      )}
                    </ul>
                  </div>
                  <div className="wb-field-card">
                    <strong style={{ fontSize: 13 }}>护栏隔离秘密 (guardrailSecrets · 仅服务端确定性护栏使用)</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {ag.guardrailSecrets.length > 0 ? (
                        ag.guardrailSecrets.map((s, i) => <li key={i}>{s}</li>)
                      ) : (
                        <li className="muted">无</li>
                      )}
                    </ul>
                  </div>
                </>
              );
            })()}

            {selection.kind === "evidence" && (
              <>
                <div className="wb-section-head">
                  <h2>事实、线索与矛盾</h2>
                </div>
                <h3 style={{ fontFamily: "var(--reader)" }}>线索 ({pkg.clues.length})</h3>
                {pkg.clues.map((clue, idx) => (
                  <InlineFieldEditor
                    key={clue.key}
                    label={`线索 · ${clue.title} (${clue.key})`}
                    path={`/clues/${idx}/text`}
                    value={clue.text}
                    multiline
                    onSave={handleManualPatch}
                  />
                ))}
                <h3 style={{ fontFamily: "var(--reader)" }}>事实 ({pkg.facts.length})</h3>
                {pkg.facts.map((fact, idx) => (
                  <InlineFieldEditor
                    key={fact.key}
                    label={`事实 · ${fact.key} [${fact.visibility}]`}
                    path={`/facts/${idx}/text`}
                    value={fact.text}
                    multiline
                    onSave={handleManualPatch}
                  />
                ))}
                {pkg.contradictions.length > 0 && (
                  <>
                    <h3 style={{ fontFamily: "var(--reader)" }}>矛盾 ({pkg.contradictions.length})</h3>
                    {pkg.contradictions.map((c, idx) => (
                      <InlineFieldEditor
                        key={c.key}
                        label={`矛盾 · ${c.title} (${c.key})`}
                        path={`/contradictions/${idx}/description`}
                        value={c.description}
                        multiline
                        onSave={handleManualPatch}
                      />
                    ))}
                  </>
                )}
              </>
            )}

            {selection.kind === "scenes" && (
              <>
                <div className="wb-section-head">
                  <h2>可勘查现场 ({pkg.scenes.length})</h2>
                </div>
                {pkg.scenes.length === 0 ? (
                  <p className="muted">当前案件包暂未配置独立可勘查现场。</p>
                ) : (
                  pkg.scenes.map((scene, idx) => (
                    <div key={scene.key} style={{ marginBottom: 18 }}>
                      <h3 style={{ margin: "0 0 8px", fontFamily: "var(--reader)" }}>
                        {scene.title} · {scene.location}
                      </h3>
                      <InlineFieldEditor
                        label="环境描写"
                        path={`/scenes/${idx}/ambientText`}
                        value={scene.ambientText}
                        multiline
                        onSave={handleManualPatch}
                      />
                      {scene.interactableObjects.map((obj, oIdx) => (
                        <InlineFieldEditor
                          key={obj.id}
                          label={`可检查物件 · ${obj.name}`}
                          path={`/scenes/${idx}/interactableObjects/${oIdx}/inspectResult`}
                          value={obj.inspectResult}
                          multiline
                          onSave={handleManualPatch}
                        />
                      ))}
                    </div>
                  ))
                )}
              </>
            )}

            {selection.kind === "accusation" && (
              <>
                <div className="wb-section-head">
                  <h2>最终指认与真相</h2>
                </div>
                <InlineFieldEditor
                  label="真凶 / 责任主体"
                  path="/truth/culpritEntityName"
                  value={pkg.truth.culpritEntityName}
                  onSave={handleManualPatch}
                />
                <InlineFieldEditor
                  label="作案手法"
                  path="/truth/method"
                  value={pkg.truth.method}
                  multiline
                  onSave={handleManualPatch}
                />
                <InlineFieldEditor
                  label="作案动机"
                  path="/truth/motive"
                  value={pkg.truth.motive}
                  multiline
                  onSave={handleManualPatch}
                />

                <h3 style={{ fontFamily: "var(--reader)" }}>
                  指认问题 ({pkg.accusationQuestions.length})
                </h3>
                {pkg.accusationQuestions.map((q, idx) => (
                  <div key={q.key} style={{ marginBottom: 14 }}>
                    <InlineFieldEditor
                      label={`第 ${idx + 1} 题提问 (${q.key})`}
                      path={`/accusationQuestions/${idx}/prompt`}
                      value={q.prompt}
                      multiline
                      onSave={handleManualPatch}
                    />
                    <InlineFieldEditor
                      label={`第 ${idx + 1} 题解析`}
                      path={`/accusationQuestions/${idx}/explanation`}
                      value={q.explanation}
                      multiline
                      onSave={handleManualPatch}
                    />
                  </div>
                ))}
              </>
            )}
          </div>
        </main>

        {/* Right Copilot Panel */}
        <StudioCopilotPanel
          draft={draft}
          targetNodePath={copilotContext.path}
          targetNodeLabel={copilotContext.label}
          nodeExcerpt={copilotContext.excerpt}
          prefilledInstruction={copilotPrefill}
          onDraftUpdated={(next) => setDraft(next)}
        />
      </div>

      <RevisionHistoryDrawer
        open={revisionsOpen}
        draft={draft}
        onRestored={(next) => setDraft(next)}
        onClose={() => setRevisionsOpen(false)}
      />

      <PublishDraftModal
        open={publishOpen}
        draft={draft}
        onJumpToPath={(path) => {
          selectNode(mapIssuePathToSelection(path, draft));
          setCopilotOverridePath(path);
        }}
        onPublished={() => void loadDraft()}
        onClose={() => setPublishOpen(false)}
      />
    </div>
  );
}
