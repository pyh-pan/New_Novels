import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from "react";
import { Link, useParams } from "react-router-dom";
import type {
  CaseChapterV2,
  JsonPatchOp,
  StudioDraftDetail
} from "@new-novels/contracts";
import { ApiClientError } from "@new-novels/sdk";
import { BookJacket } from "../components/BookJacket";
import {
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  EditIcon,
  FolderArchiveIcon,
  HistoryIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PlayIcon,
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

type StudioMobileTab = "tree" | "editor" | "copilot";

interface CopilotOverride {
  path: string;
  label: string;
  excerpt: string;
}

interface TreeIssueCounts {
  fatal: number;
  warning: number;
}

interface InlineFieldEditorProps {
  label: string;
  path: string;
  value: string;
  multiline?: boolean;
  tall?: boolean;
  onSave: (path: string, nextValue: string, label: string) => Promise<void>;
  onAskCopilot?: (path: string, label: string, excerpt: string) => void;
}

function InlineFieldEditor({
  label,
  path,
  value,
  multiline = false,
  tall = false,
  onSave,
  onAskCopilot
}: InlineFieldEditorProps) {
  const [editing, setEditing] = useState(false);
  const [draftVal, setDraftVal] = useState(value);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!editing) {
      setDraftVal(value);
    }
  }, [value, editing]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const cancelEdit = () => {
    setDraftVal(value);
    setEditing(false);
  };

  const commit = async () => {
    if (saving) return;
    // Dirty-check skip if unchanged
    if (draftVal === value) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(path, draftVal, label);
      setEditing(false);
      setJustSaved(true);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setJustSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="studio-field-card">
      <div className="studio-field-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span className="studio-field-label" title={path}>
            {label}
          </span>
          {justSaved && <span className="stamp stamp-moss">已保存</span>}
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {!editing && onAskCopilot && (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => onAskCopilot(path, label, value)}
            >
              <SparklesIcon size={13} />
              <span>交给 Copilot</span>
            </button>
          )}
          {!editing ? (
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              aria-label={`编辑${label}`}
              title={`编辑${label}`}
              onClick={() => setEditing(true)}
            >
              <EditIcon small />
            </button>
          ) : (
            <>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label={`保存${label}`}
                title="保存（Cmd/Ctrl + Enter）"
                disabled={saving}
                onClick={() => void commit()}
              >
                <CheckIcon small />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label={`取消编辑${label}`}
                title="取消（Esc）"
                disabled={saving}
                onClick={cancelEdit}
              >
                <CloseIcon small />
              </button>
            </>
          )}
        </div>
      </div>

      {editing ? (
        multiline ? (
          <div>
            <textarea
              className="textarea"
              autoFocus
              rows={tall ? 14 : 5}
              style={
                tall
                  ? {
                      minHeight: "36vh",
                      fontFamily: "var(--reader)",
                      fontSize: 15,
                      lineHeight: 1.8
                    }
                  : undefined
              }
              aria-label={label}
              value={draftVal}
              disabled={saving}
              onChange={(ev) => setDraftVal(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === "Escape") {
                  ev.preventDefault();
                  cancelEdit();
                } else if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                  ev.preventDefault();
                  void commit();
                }
              }}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginTop: 6,
                fontSize: 11.5,
                color: "var(--ink-muted)"
              }}
            >
              <span>Cmd/Ctrl + Enter 保存 · Esc 取消</span>
              <span>{saving ? "保存中…" : ""}</span>
            </div>
          </div>
        ) : (
          <input
            className="input"
            autoFocus
            aria-label={label}
            value={draftVal}
            disabled={saving}
            onChange={(ev) => setDraftVal(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Escape") {
                ev.preventDefault();
                cancelEdit();
              } else if (ev.key === "Enter") {
                ev.preventDefault();
                void commit();
              }
            }}
          />
        )
      ) : (
        <p
          className="wb-field-value"
          style={{
            cursor: "text",
            fontFamily: tall ? "var(--reader)" : undefined,
            fontSize: tall ? 15 : undefined,
            lineHeight: tall ? 1.85 : undefined
          }}
          title="单击进入内联编辑"
          onClick={() => setEditing(true)}
        >
          {value || "（空，点击编辑）"}
        </p>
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

function mapIssuePathToTreeKey(issuePath: string): string {
  const ch = /^\/chapters\/(\d+)/.exec(issuePath);
  if (ch) return `chapter:${ch[1]}`;
  const ag = /^\/agents\/(\d+)/.exec(issuePath);
  if (ag) return `agent:${ag[1]}`;
  if (issuePath.startsWith("/acts") || issuePath.startsWith("/actGates")) return "acts";
  if (
    issuePath.startsWith("/facts") ||
    issuePath.startsWith("/clues") ||
    issuePath.startsWith("/contradictions")
  ) {
    return "evidence";
  }
  if (issuePath.startsWith("/scenes")) return "scenes";
  if (issuePath.startsWith("/accusationQuestions") || issuePath.startsWith("/truth")) {
    return "accusation";
  }
  return "overview";
}

function renderTreeIssueDot(counts: TreeIssueCounts | undefined) {
  if (!counts || (counts.fatal === 0 && counts.warning === 0)) return null;
  const isFatal = counts.fatal > 0;
  const title = isFatal
    ? `${counts.fatal} 项致命问题${counts.warning > 0 ? `，${counts.warning} 项警告` : ""}`
    : `${counts.warning} 项公平性警告`;
  return (
    <span
      className="tree-issue-dot"
      style={isFatal ? { background: "var(--oxide)" } : undefined}
      title={title}
      aria-label={title}
    />
  );
}

function WorkbenchLoadingSkeleton() {
  return (
    <div className="workspace-root">
      <header className="workspace-topbar">
        <div className="topbar-zone-left">
          <span className="skeleton-line skeleton-line-sm" style={{ width: 84 }} />
          <span className="topbar-sep" aria-hidden="true" />
          <span className="skeleton-line skeleton-line-sm" style={{ width: 180 }} />
        </div>
      </header>
      <div
        className="workspace-shell"
        style={
          {
            "--left-track": "256px",
            "--left-handle": "1px",
            "--right-handle": "1px",
            "--right-track": "368px"
          } as CSSProperties
        }
        role="status"
        aria-label="正在载入 Studio 工作台"
      >
        <div className="pane-slot pane-slot-left">
          <div className="rail-pane" style={{ padding: 14 }}>
            <span className="skeleton-line skeleton-line-sm" style={{ width: "60%" }} />
            <span className="skeleton-line" style={{ width: "86%" }} />
            <span className="skeleton-line" style={{ width: "74%" }} />
            <span className="skeleton-line" style={{ width: "80%" }} />
          </div>
        </div>
        <div className="pane-splitter" />
        <div className="pane-slot is-mobile-active">
          <div className="studio-editor-pane">
            <span className="skeleton-line skeleton-line-lg" style={{ width: "42%" }} />
            <div className="skeleton-card" style={{ marginTop: 18 }}>
              <span className="skeleton-line skeleton-line-sm" style={{ width: "26%" }} />
              <span className="skeleton-line" style={{ width: "92%" }} />
              <span className="skeleton-line" style={{ width: "76%" }} />
            </div>
            <div className="skeleton-card" style={{ marginTop: 14 }}>
              <span className="skeleton-line skeleton-line-sm" style={{ width: "26%" }} />
              <span className="skeleton-line" style={{ width: "88%" }} />
              <span className="skeleton-line" style={{ width: "64%" }} />
            </div>
          </div>
        </div>
        <div className="pane-splitter" />
        <div className="pane-slot pane-slot-right">
          <div className="rail-pane" style={{ padding: 14 }}>
            <span className="skeleton-line skeleton-line-sm" style={{ width: "52%" }} />
            <span className="skeleton-line" style={{ width: "100%", height: 96, marginTop: 12 }} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function StudioWorkbenchPage() {
  const { draftId = "" } = useParams<{ draftId: string }>();
  const { client, session, pushToast } = useAppContext();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<StudioDraftDetail | null>(null);
  const [selection, setSelection] = useState<WorkbenchSelection>({ kind: "overview" });
  const [copilotOverride, setCopilotOverride] = useState<CopilotOverride | null>(null);
  const [copilotPrefill, setCopilotPrefill] = useState("");
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);

  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState<StudioMobileTab>("editor");

  const [coverPromptHint, setCoverPromptHint] = useState("");
  const [generatingCover, setGeneratingCover] = useState(false);

  const latestDraftRef = useRef<StudioDraftDetail | null>(null);
  latestDraftRef.current = draft;

  // P0 fix: `silent = true` refreshes draft data in background WITHOUT calling `setLoading(true)`
  // so PublishDraftModal's "发布成功（vN）" screen and active inline edits are NEVER unmounted!
  const loadDraft = useCallback(
    async (silent = false) => {
      if (!draftId) return;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await client.getStudioDraft(draftId);
        setDraft(res.data);
      } catch (err) {
        if (!silent) {
          setError(formatApiError(err, "加载案件草稿失败"));
        } else {
          pushToast(formatApiError(err, "后台同步草稿失败"), "warning");
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [client, draftId, pushToast]
  );

  useEffect(() => {
    void loadDraft(false);
  }, [loadDraft]);

  const handleManualPatch = useCallback(
    async (path: string, nextValue: unknown, label: string) => {
      const current = latestDraftRef.current;
      if (!current) return;
      const operations: JsonPatchOp[] = [{ op: "replace", path, value: nextValue }];
      try {
        const res = await client.patchStudioDraft(
          current.draftId,
          {
            operations,
            comment: `手动编辑：${label}`,
            targetNodeRef: path,
            source: "manual_edit"
          },
          current.revisionNo
        );
        setDraft(res.data);
        pushToast(`已保存「${label}」（Rev #${res.data.revisionNo}）`, "success");
      } catch (err) {
        if (err instanceof ApiClientError && err.code === "VERSION_CONFLICT") {
          void loadDraft(true);
        }
        pushToast(formatApiError(err, `保存「${label}」失败`), "error");
        throw err;
      }
    },
    [client, loadDraft, pushToast]
  );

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
      void loadDraft(true);
    } catch (err) {
      pushToast(formatApiError(err, "生成 AI 封面失败"), "error");
    } finally {
      setGeneratingCover(false);
    }
  };

  const handleRestorePreviousRevision = useCallback(
    async (previousRevisionNo: number) => {
      const current = latestDraftRef.current;
      if (!current) return;
      try {
        const revsRes = await client.listStudioRevisions(current.draftId);
        const target = revsRes.data.find((r) => r.revisionNo === previousRevisionNo);
        if (!target) {
          pushToast(`未找到 Rev #${previousRevisionNo} 历史快照`, "warning");
          return;
        }
        const restored = await client.restoreStudioRevision(
          current.draftId,
          target.revisionId,
          current.revisionNo
        );
        setDraft(restored.data);
        pushToast(
          `已撤销并恢复至 Rev #${previousRevisionNo}（当前 Rev #${restored.data.revisionNo}）`,
          "info"
        );
      } catch (err) {
        pushToast(formatApiError(err, "撤销修订失败"), "error");
      }
    },
    [client, pushToast]
  );

  const askCopilotOnField = useCallback(
    (path: string, label: string, excerpt: string) => {
      setCopilotOverride({ path, label, excerpt });
      setRightOpen(true);
      setMobileTab("copilot");
    },
    []
  );

  const selectNode = useCallback((next: WorkbenchSelection) => {
    setSelection(next);
    setCopilotOverride(null);
    setMobileTab("editor");
  }, []);

  const dupChapterTitles = useMemo(() => {
    if (!draft) return new Set<string>();
    const counts = new Map<string, number>();
    for (const ch of draft.casePackage.chapters) {
      counts.set(ch.title, (counts.get(ch.title) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [title, count] of counts) {
      if (count > 1) dups.add(title);
    }
    return dups;
  }, [draft]);

  const getChapterDisplayLabel = useCallback(
    (ch: CaseChapterV2): string => {
      if (!draft) return ch.title;
      const shouldUseSubtitle =
        (dupChapterTitles.has(ch.title) ||
          ch.title === draft.title ||
          ch.title === draft.casePackage.manifest.title) &&
        Boolean(ch.subtitle.trim());
      return shouldUseSubtitle ? ch.subtitle : ch.title;
    },
    [draft, dupChapterTitles]
  );

  const treeIssues = useMemo(() => {
    const map = new Map<string, TreeIssueCounts>();
    if (!draft) return map;
    for (const issue of draft.validationReport.issues) {
      const key = mapIssuePathToTreeKey(issue.path);
      const entry = map.get(key) ?? { fatal: 0, warning: 0 };
      if (issue.severity === "fatal") {
        entry.fatal += 1;
      } else {
        entry.warning += 1;
      }
      map.set(key, entry);
    }
    return map;
  }, [draft]);

  const copilotContext = useMemo(() => {
    if (!draft) return { path: "/manifest", label: "清单", excerpt: "" };
    const pkg = draft.casePackage;
    if (copilotOverride) {
      return copilotOverride;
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
          path: "/acts",
          label: "幕结构与推进门禁",
          excerpt: pkg.acts.map((a) => `${a.title}: ${a.summary}`).join("\n")
        };
      case "chapter": {
        const ch = pkg.chapters[selection.index];
        return {
          path: `/chapters/${selection.index}`,
          label: ch ? `章节 · ${getChapterDisplayLabel(ch)}` : "章节",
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
          path: "/clues",
          label: "事实、线索与矛盾",
          excerpt: pkg.clues
            .slice(0, 4)
            .map((c) => `${c.title}: ${c.text}`)
            .join("\n")
        };
      case "scenes":
        return {
          path: "/scenes",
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
  }, [draft, selection, copilotOverride, getChapterDisplayLabel]);

  const actLookup = useMemo(() => {
    const clueNames = new Map<string, string>();
    const factNames = new Map<string, string>();
    const contraNames = new Map<string, string>();
    const agentNames = new Map<string, string>();
    const chapterNames = new Map<string, string>();
    const actNames = new Map<string, string>();
    const sceneObjectNames = new Map<string, string>();

    if (!draft) {
      return {
        clueNames,
        factNames,
        contraNames,
        agentNames,
        chapterNames,
        actNames,
        sceneObjectNames
      };
    }

    const pkg = draft.casePackage;
    for (const c of pkg.clues) clueNames.set(c.key, c.title);
    for (const f of pkg.facts) {
      const clean = f.text.length > 22 ? `${f.text.slice(0, 22)}…` : f.text;
      factNames.set(f.key, clean);
    }
    for (const c of pkg.contradictions) contraNames.set(c.key, c.title);
    for (const a of pkg.agents) agentNames.set(a.key, a.name);
    for (const ch of pkg.chapters) chapterNames.set(ch.key, getChapterDisplayLabel(ch));
    for (const a of pkg.acts) actNames.set(a.key, a.title);
    for (const sc of pkg.scenes) {
      sceneObjectNames.set(sc.key, sc.title);
      for (const obj of sc.interactableObjects) {
        sceneObjectNames.set(`${sc.key}:${obj.id}`, `${sc.title} · ${obj.name}`);
        sceneObjectNames.set(`${sc.key}/${obj.id}`, `${sc.title} · ${obj.name}`);
        sceneObjectNames.set(obj.id, `${sc.title} · ${obj.name}`);
      }
    }

    return {
      clueNames,
      factNames,
      contraNames,
      agentNames,
      chapterNames,
      actNames,
      sceneObjectNames
    };
  }, [draft, getChapterDisplayLabel]);

  if (loading) {
    return <WorkbenchLoadingSkeleton />;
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
            <button type="button" className="btn btn-primary" onClick={() => void loadDraft(false)}>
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
  const fatalCount = draft.validationReport.fatalCount;
  const warningCount = draft.validationReport.warningCount;

  const shellStyle = {
    "--left-track": leftOpen ? "256px" : "0px",
    "--left-handle": leftOpen ? "1px" : "0px",
    "--right-handle": rightOpen ? "1px" : "0px",
    "--right-track": rightOpen ? "368px" : "0px"
  } as CSSProperties;

  const sortedActs = [...pkg.acts]
    .map((act, originalIndex) => ({ act, originalIndex }))
    .sort((a, b) => a.act.sortOrder - b.act.sortOrder);

  const actKeySet = new Set(pkg.acts.map((a) => a.key));
  const gatesWithIndex = pkg.actGates.map((gate, originalIndex) => ({ gate, originalIndex }));
  const orphanGates = gatesWithIndex.filter(({ gate }) => !actKeySet.has(gate.fromActKey));

  return (
    <div className="workspace-root">
      <header className="workspace-topbar">
        <div className="topbar-zone-left">
          <Link to="/studio" className="btn btn-ghost" style={{ padding: "0 8px" }}>
            <ArrowLeftIcon size={15} />
            <span>Studio</span>
          </Link>

          <button
            type="button"
            className={`icon-btn desktop-only ${leftOpen ? "is-active" : ""}`}
            aria-label={leftOpen ? "收起结构树" : "展开结构树"}
            title={leftOpen ? "收起结构树" : "展开结构树"}
            onClick={() => setLeftOpen((prev) => !prev)}
          >
            <PanelLeftIcon active={leftOpen} />
          </button>

          <span className="topbar-sep" aria-hidden="true" />

          <span
            className="topbar-case-name"
            style={{ overflow: "hidden", textOverflow: "ellipsis" }}
            title={pkg.manifest.title}
          >
            {pkg.manifest.title}
          </span>
          <span
            className="tnum"
            style={{ fontSize: 12, color: "var(--ink-muted)", marginLeft: 6, flexShrink: 0 }}
          >
            Rev #{draft.revisionNo}
          </span>

          <button
            type="button"
            className={`meta-dot desktop-only ${
              fatalCount > 0 ? "is-cornered" : warningCount > 0 ? "is-guarded" : "is-calm"
            }`}
            style={{
              border: 0,
              background: "transparent",
              padding: "4px 8px",
              borderRadius: "var(--radius-xs)",
              marginLeft: 4
            }}
            onClick={() => selectNode({ kind: "validation" })}
          >
            {fatalCount} 致命 · {warningCount} 警告
          </button>
        </div>

        <div className="topbar-zone-right">
          {draft.publishedVersionId && (
            <Link
              to={`/cases/${encodeURIComponent(draft.caseId)}`}
              className="btn btn-ghost desktop-only"
              title="体验已发布版本"
            >
              <PlayIcon size={13} />
              <span>体验已发布版本</span>
            </Link>
          )}
          <button
            type="button"
            className="btn"
            aria-label="修订历史"
            title="查看修订历史与一键回滚"
            onClick={() => setRevisionsOpen(true)}
          >
            <HistoryIcon size={14} />
            <span className="desktop-only">修订历史</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setPublishOpen(true)}
          >
            发布案件
          </button>

          <span className="topbar-sep desktop-only" aria-hidden="true" />

          <button
            type="button"
            className={`icon-btn desktop-only ${rightOpen ? "is-active" : ""}`}
            aria-label={rightOpen ? "收起 Copilot 助手" : "展开 Copilot 助手"}
            title={rightOpen ? "收起 Copilot 助手" : "展开 Copilot 助手"}
            onClick={() => setRightOpen((prev) => !prev)}
          >
            <PanelRightIcon active={rightOpen} />
          </button>
        </div>
      </header>

      <div className="workspace-shell" style={shellStyle}>
        {/* LEFT PANE: Case Package Structure Tree */}
        <div
          className={`pane-slot pane-slot-left ${leftOpen ? "" : "is-collapsed"} ${
            mobileTab === "tree" ? "is-mobile-active" : ""
          }`}
        >
          <div className="pane-inner-fixed">
            <aside className="rail-pane" aria-label="案件结构导航">
              <nav className="tree-scroll" aria-label="案件节点树">
                <div className="tree-group-label">案卷总览</div>
                <button
                  type="button"
                  className={`tree-btn ${selection.kind === "overview" ? "is-active" : ""}`}
                  onClick={() => selectNode({ kind: "overview" })}
                >
                  <span>概览与封面</span>
                  {renderTreeIssueDot(treeIssues.get("overview"))}
                </button>
                <button
                  type="button"
                  className={`tree-btn ${selection.kind === "validation" ? "is-active" : ""}`}
                  onClick={() => selectNode({ kind: "validation" })}
                >
                  <span>公平性校验报告</span>
                  <span
                    className={`stamp tnum ${
                      fatalCount > 0 ? "stamp-oxide" : warningCount > 0 ? "stamp-brass" : "stamp-moss"
                    }`}
                  >
                    {draft.validationReport.issues.length}
                  </span>
                </button>
                <button
                  type="button"
                  className={`tree-btn ${selection.kind === "acts" ? "is-active" : ""}`}
                  onClick={() => selectNode({ kind: "acts" })}
                >
                  <span>幕与推进门禁图</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {renderTreeIssueDot(treeIssues.get("acts"))}
                    <span className="tnum" style={{ fontSize: 11, opacity: 0.72 }}>
                      {pkg.acts.length}
                    </span>
                  </span>
                </button>

                <div className="tree-group-label">章节正文（{pkg.chapters.length}）</div>
                {pkg.chapters.map((ch, idx) => {
                  const displayLabel = getChapterDisplayLabel(ch);
                  return (
                    <button
                      key={ch.key}
                      type="button"
                      className={`tree-btn ${
                        selection.kind === "chapter" && selection.index === idx ? "is-active" : ""
                      }`}
                      title={displayLabel}
                      onClick={() => selectNode({ kind: "chapter", index: idx })}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {displayLabel}
                      </span>
                      {renderTreeIssueDot(treeIssues.get(`chapter:${idx}`))}
                    </button>
                  );
                })}

                <div className="tree-group-label">角色与人设（{pkg.agents.length}）</div>
                {pkg.agents.map((ag, idx) => (
                  <button
                    key={ag.key}
                    type="button"
                    className={`tree-btn ${
                      selection.kind === "agent" && selection.index === idx ? "is-active" : ""
                    }`}
                    onClick={() => selectNode({ kind: "agent", index: idx })}
                  >
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                    >
                      {ag.name}
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      {renderTreeIssueDot(treeIssues.get(`agent:${idx}`))}
                      <span style={{ fontSize: 11, opacity: 0.68 }}>
                        {ag.type === "general" ? "助手" : "NPC"}
                      </span>
                    </span>
                  </button>
                ))}

                <div className="tree-group-label">证据与真相</div>
                <button
                  type="button"
                  className={`tree-btn ${selection.kind === "evidence" ? "is-active" : ""}`}
                  onClick={() => selectNode({ kind: "evidence" })}
                >
                  <span>事实、线索与矛盾</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {renderTreeIssueDot(treeIssues.get("evidence"))}
                    <span className="tnum" style={{ fontSize: 11, opacity: 0.72 }}>
                      {pkg.clues.length}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className={`tree-btn ${selection.kind === "scenes" ? "is-active" : ""}`}
                  onClick={() => selectNode({ kind: "scenes" })}
                >
                  <span>可勘查现场</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {renderTreeIssueDot(treeIssues.get("scenes"))}
                    <span className="tnum" style={{ fontSize: 11, opacity: 0.72 }}>
                      {pkg.scenes.length}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className={`tree-btn ${selection.kind === "accusation" ? "is-active" : ""}`}
                  onClick={() => selectNode({ kind: "accusation" })}
                >
                  <span>最终指认与真相</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {renderTreeIssueDot(treeIssues.get("accusation"))}
                    <span className="tnum" style={{ fontSize: 11, opacity: 0.72 }}>
                      {pkg.accusationQuestions.length}
                    </span>
                  </span>
                </button>
              </nav>
            </aside>
          </div>
        </div>

        <div className={`pane-splitter ${leftOpen ? "" : "is-hidden"}`} aria-hidden="true" />

        {/* CENTER PANE: Node Inspector & Visual Act-Gate Flow */}
        <div className={`pane-slot ${mobileTab === "editor" ? "is-mobile-active" : ""}`}>
          <main className="studio-editor-pane" aria-label="节点审阅与编辑">
            <div className="wb-inspector-inner">
              {selection.kind === "overview" && (
                <>
                  <div className="wb-section-head">
                    <div>
                      <h2>概览与清单 (Manifest)</h2>
                      <p className="muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>
                        单击任意内容卡片即可直接内联编辑（Enter / Cmd+Enter 保存 · Esc 取消）
                      </p>
                    </div>
                    <span className="stamp stamp-slate">
                      {RIGHTS_LABELS[pkg.manifest.source.rightsStatus]}
                    </span>
                  </div>

                  <InlineFieldEditor
                    label="案件标题"
                    path="/manifest/title"
                    value={pkg.manifest.title}
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />
                  <InlineFieldEditor
                    label="副标题"
                    path="/manifest/subtitle"
                    value={pkg.manifest.subtitle}
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />
                  <InlineFieldEditor
                    label="内容简介"
                    path="/manifest/synopsis"
                    value={pkg.manifest.synopsis}
                    multiline
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />
                  <InlineFieldEditor
                    label="案件前提"
                    path="/globalContext/casePremise"
                    value={pkg.globalContext.casePremise}
                    multiline
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />
                  <InlineFieldEditor
                    label="时代与舞台设定"
                    path="/globalContext/setting"
                    value={pkg.globalContext.setting}
                    multiline
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />

                  <div className="studio-field-card">
                    <div className="studio-field-head">
                      <span className="studio-field-label">案件封面预览与 AI 封面生成</span>
                      <span
                        className={`stamp ${imageAiEnabled ? "stamp-moss" : "stamp-slate"}`}
                      >
                        {imageAiEnabled ? "图像生成可用" : "图像生成未启用"}
                      </span>
                    </div>
                    <div className="cover-preview-box">
                      <div style={{ width: 176, flexShrink: 0 }}>
                        <BookJacket
                          title={pkg.manifest.title}
                          sourceTitle={pkg.manifest.source.title}
                          sourceAuthor={pkg.manifest.source.author}
                          slug={pkg.manifest.slug}
                          tags={pkg.manifest.tags}
                          actsCount={pkg.acts.length}
                          editionLabel={RIGHTS_LABELS[pkg.manifest.source.rightsStatus]}
                          coverUrl={coverUrl}
                          compact
                        />
                      </div>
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
                        <div
                          style={{
                            marginTop: 10,
                            display: "flex",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 10
                          }}
                        >
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={!imageAiEnabled || generatingCover}
                            onClick={() => void handleGenerateCover()}
                          >
                            <SparklesIcon small />
                            <span>{generatingCover ? "生成中…" : "生成 AI 封面"}</span>
                          </button>
                          {!imageAiEnabled && (
                            <span className="muted" style={{ fontSize: 12 }}>
                              当前环境未启用图像生成能力（imageAiEnabled = false），发布时将自动展示布面烫金排版封面。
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
                    <h2>公平性校验报告</h2>
                    <span
                      className={`stamp ${draft.isPublishable ? "stamp-moss" : "stamp-oxide"}`}
                    >
                      {draft.isPublishable ? "可发布" : "需修复致命错误"}
                    </span>
                  </div>

                  {draft.validationReport.reachability && (
                    <div className="studio-field-card">
                      <div className="studio-field-head">
                        <span className="studio-field-label">逻辑可达性图谱摘要</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        <span className="stamp stamp-moss tnum">
                          可达幕：{draft.validationReport.reachability.reachableActKeys.length}
                        </span>
                        <span className="stamp stamp-moss tnum">
                          可达线索：{draft.validationReport.reachability.reachableClueKeys.length}
                        </span>
                        <span className="stamp stamp-moss tnum">
                          可达事实：{draft.validationReport.reachability.reachableFactKeys.length}
                        </span>
                        {draft.validationReport.reachability.unreachableActKeys.length > 0 && (
                          <span className="stamp stamp-oxide">
                            不可达幕：
                            {draft.validationReport.reachability.unreachableActKeys
                              .map((k) => actLookup.actNames.get(k) ?? k)
                              .join("、")}
                          </span>
                        )}
                        {draft.validationReport.reachability.missingDecisiveEvidenceKeys.length >
                          0 && (
                          <span className="stamp stamp-oxide">
                            缺失决定性证据：
                            {draft.validationReport.reachability.missingDecisiveEvidenceKeys
                              .map(
                                (k) =>
                                  actLookup.clueNames.get(k) ?? actLookup.factNames.get(k) ?? k
                              )
                              .join("、")}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {draft.validationReport.issues.length === 0 ? (
                    <div className="studio-field-card">
                      <p className="muted" style={{ margin: 0 }}>
                        全部公平性校验规则已通过，无致命错误或警告。
                      </p>
                    </div>
                  ) : (
                    draft.validationReport.issues.map((issue, idx) => (
                      <article
                        key={`${issue.code}-${idx}`}
                        className={`issue-item sev-${issue.severity}`}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8
                          }}
                        >
                          <span className="issue-path" title={issue.path}>
                            [{issue.severity === "fatal" ? "致命" : "警告"}] {issue.code}
                          </span>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => selectNode(mapIssuePathToSelection(issue.path, draft))}
                            >
                              定位节点
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              onClick={() => {
                                selectNode(mapIssuePathToSelection(issue.path, draft));
                                setCopilotOverride({
                                  path: issue.path,
                                  label: `校验修复 · ${issue.code}`,
                                  excerpt: `[${issue.severity}] ${issue.code}\n${issue.message}${
                                    issue.suggestion ? `\n建议：${issue.suggestion}` : ""
                                  }`
                                });
                                setCopilotPrefill(
                                  `请修复校验问题 ${issue.code}（${issue.message}）${
                                    issue.suggestion ? `。建议：${issue.suggestion}` : ""
                                  }`
                                );
                                setRightOpen(true);
                                setMobileTab("copilot");
                              }}
                            >
                              <SparklesIcon size={12} />
                              <span>Copilot 修复</span>
                            </button>
                          </div>
                        </div>
                        <p style={{ margin: "6px 0 0", fontSize: 13.5, lineHeight: 1.6 }}>
                          {issue.message}
                        </p>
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
                    <div>
                      <h2>幕与推进门禁流程图</h2>
                      <p className="muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>
                        直观检视每一幕的开放内容与推进门禁条件（共 {pkg.acts.length} 幕 ·{" "}
                        {pkg.actGates.length} 道门禁）
                      </p>
                    </div>
                  </div>

                  <div className="act-flow">
                    {sortedActs.map(({ act, originalIndex }, orderIdx) => {
                      const outgoingGates = gatesWithIndex.filter(
                        ({ gate }) => gate.fromActKey === act.key
                      );
                      const availableAgentNames = act.availableAgentKeys.map(
                        (k) => actLookup.agentNames.get(k) ?? k
                      );
                      const unlockedChapters = pkg.chapters
                        .filter((ch) =>
                          orderIdx === 0
                            ? ch.availableFromStart || ch.unlockActKey === act.key
                            : ch.unlockActKey === act.key
                        )
                        .map((ch) => getChapterDisplayLabel(ch));

                      return (
                        <div key={act.key} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          <section className="act-flow-node">
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                flexWrap: "wrap",
                                gap: 8,
                                marginBottom: 10
                              }}
                            >
                              <strong style={{ fontFamily: "var(--reader)", fontSize: 17 }}>
                                第 {orderIdx + 1} 幕 · {act.title}
                              </strong>
                              <span className="stamp stamp-warm">
                                {availableAgentNames.length} 位登场人物
                              </span>
                            </div>

                            <div
                              className="muted"
                              style={{ fontSize: 12.5, lineHeight: 1.6, marginBottom: 12 }}
                            >
                              {unlockedChapters.length > 0 && (
                                <div>开放章节：{unlockedChapters.join("、")}</div>
                              )}
                              {availableAgentNames.length > 0 && (
                                <div>可询问人物：{availableAgentNames.join("、")}</div>
                              )}
                            </div>

                            <InlineFieldEditor
                              label="幕标题"
                              path={`/acts/${originalIndex}/title`}
                              value={act.title}
                              onSave={handleManualPatch}
                              onAskCopilot={askCopilotOnField}
                            />
                            <InlineFieldEditor
                              label="幕摘要"
                              path={`/acts/${originalIndex}/summary`}
                              value={act.summary}
                              multiline
                              onSave={handleManualPatch}
                              onAskCopilot={askCopilotOnField}
                            />
                          </section>

                          {outgoingGates.map(({ gate, originalIndex: gateIdx }) => {
                            const toTitle = actLookup.actNames.get(gate.toActKey) ?? gate.toActKey;
                            const conditions: string[] = [];
                            for (const ck of gate.requiredClueKeys) {
                              conditions.push(`线索「${actLookup.clueNames.get(ck) ?? ck}」`);
                            }
                            for (const fk of gate.requiredFactKeys) {
                              conditions.push(`事实「${actLookup.factNames.get(fk) ?? fk}」`);
                            }
                            for (const conk of gate.requiredContradictionKeys) {
                              conditions.push(`矛盾「${actLookup.contraNames.get(conk) ?? conk}」`);
                            }
                            for (const ak of gate.requiredNpcInteractions) {
                              conditions.push(`询问「${actLookup.agentNames.get(ak) ?? ak}」`);
                            }
                            for (const sk of gate.requiredSceneInteractions) {
                              conditions.push(
                                `勘查「${actLookup.sceneObjectNames.get(sk) ?? sk}」`
                              );
                            }
                            const unlockChapterTitle = gate.unlockChapterKey
                              ? actLookup.chapterNames.get(gate.unlockChapterKey) ??
                                gate.unlockChapterKey
                              : null;

                            return (
                              <div key={gate.key} className="act-gate-connector">
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    flexWrap: "wrap",
                                    gap: 6,
                                    marginBottom: 8
                                  }}
                                >
                                  <strong>
                                    推进门禁：{act.title} → {toTitle}
                                  </strong>
                                  {unlockChapterTitle && (
                                    <span className="stamp stamp-moss">
                                      解锁《{unlockChapterTitle}》
                                    </span>
                                  )}
                                </div>
                                <div style={{ marginBottom: 10, color: "var(--ink-soft)" }}>
                                  <strong>触发条件：</strong>
                                  {conditions.length > 0
                                    ? conditions.join(" + ")
                                    : "推进至本阶段后自动解锁"}
                                </div>
                                <InlineFieldEditor
                                  label="推进过场叙述"
                                  path={`/actGates/${gateIdx}/unlockNarrative`}
                                  value={gate.unlockNarrative}
                                  multiline
                                  onSave={handleManualPatch}
                                  onAskCopilot={askCopilotOnField}
                                />
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                    {orphanGates.map(({ gate, originalIndex: gateIdx }) => (
                      <div key={gate.key} className="act-gate-connector">
                        <div style={{ marginBottom: 8 }}>
                          <strong>
                            未关联起始幕门禁：{gate.fromActKey} →{" "}
                            {actLookup.actNames.get(gate.toActKey) ?? gate.toActKey}
                          </strong>
                        </div>
                        <InlineFieldEditor
                          label="推进过场叙述"
                          path={`/actGates/${gateIdx}/unlockNarrative`}
                          value={gate.unlockNarrative}
                          multiline
                          onSave={handleManualPatch}
                          onAskCopilot={askCopilotOnField}
                        />
                      </div>
                    ))}
                  </div>
                </>
              )}

              {selection.kind === "chapter" &&
                pkg.chapters[selection.index] &&
                (() => {
                  const ch = pkg.chapters[selection.index]!;
                  const chLabel = getChapterDisplayLabel(ch);
                  const unlockActTitle = ch.unlockActKey
                    ? actLookup.actNames.get(ch.unlockActKey) ?? ch.unlockActKey
                    : null;
                  return (
                    <>
                      <div className="wb-section-head">
                        <div>
                          <h2>{chLabel}</h2>
                          <p className="muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>
                            共 {ch.paragraphs.length} 段 · 单击正文即可直接展开宽幅编辑
                          </p>
                        </div>
                        <span className="stamp stamp-moss">
                          {ch.availableFromStart
                            ? "开篇可读"
                            : `解锁于：${unlockActTitle ?? "后续幕"}`}
                        </span>
                      </div>
                      <InlineFieldEditor
                        label="章节标题"
                        path={`/chapters/${selection.index}/title`}
                        value={ch.title}
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                      <InlineFieldEditor
                        label="章节副标题"
                        path={`/chapters/${selection.index}/subtitle`}
                        value={ch.subtitle}
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                      <InlineFieldEditor
                        label="章节正文"
                        path={`/chapters/${selection.index}/bodyMarkdown`}
                        value={ch.bodyMarkdown}
                        multiline
                        tall
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                    </>
                  );
                })()}

              {selection.kind === "agent" &&
                pkg.agents[selection.index] &&
                (() => {
                  const ag = pkg.agents[selection.index]!;
                  return (
                    <>
                      <div className="wb-section-head">
                        <h2>{ag.name}</h2>
                        <span className="stamp stamp-slate">
                          {ag.type === "general" ? "通用调查助手" : "登场 NPC"}
                        </span>
                      </div>
                      <InlineFieldEditor
                        label="角色名"
                        path={`/agents/${selection.index}/name`}
                        value={ag.name}
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                      <InlineFieldEditor
                        label="公开身份"
                        path={`/agents/${selection.index}/publicRole`}
                        value={ag.publicRole}
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                      <InlineFieldEditor
                        label="说话风格"
                        path={`/agents/${selection.index}/personality/speechStyle`}
                        value={ag.personality.speechStyle}
                        multiline
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                      <div className="studio-field-card">
                        <div className="studio-field-head">
                          <span className="studio-field-label">掩护说辞（注入角色提示词）</span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() =>
                              askCopilotOnField(
                                `/agents/${selection.index}/coverStory`,
                                `${ag.name} · 掩护说辞`,
                                ag.coverStory.join("\n")
                              )
                            }
                          >
                            <SparklesIcon size={13} />
                            <span>交给 Copilot</span>
                          </button>
                        </div>
                        <ul style={{ margin: "6px 0 0", paddingLeft: 18, lineHeight: 1.7 }}>
                          {ag.coverStory.length > 0 ? (
                            ag.coverStory.map((s, i) => <li key={i}>{s}</li>)
                          ) : (
                            <li className="muted">无</li>
                          )}
                        </ul>
                      </div>
                      <div className="studio-field-card">
                        <div className="studio-field-head">
                          <span className="studio-field-label">
                            护栏隔离秘密（仅服务端确定性护栏校验，永不注入模型）
                          </span>
                        </div>
                        <ul style={{ margin: "6px 0 0", paddingLeft: 18, lineHeight: 1.7 }}>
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

                  <h3 style={{ fontFamily: "var(--reader)", marginTop: 0 }}>
                    线索（{pkg.clues.length}）
                  </h3>
                  {pkg.clues.map((clue, idx) => (
                    <InlineFieldEditor
                      key={clue.key}
                      label={`线索 · ${clue.title}`}
                      path={`/clues/${idx}/text`}
                      value={clue.text}
                      multiline
                      onSave={handleManualPatch}
                      onAskCopilot={askCopilotOnField}
                    />
                  ))}

                  <h3 style={{ fontFamily: "var(--reader)" }}>事实（{pkg.facts.length}）</h3>
                  {pkg.facts.map((fact, idx) => (
                    <InlineFieldEditor
                      key={fact.key}
                      label={`事实 #${idx + 1}（${fact.visibility}）`}
                      path={`/facts/${idx}/text`}
                      value={fact.text}
                      multiline
                      onSave={handleManualPatch}
                      onAskCopilot={askCopilotOnField}
                    />
                  ))}

                  {pkg.contradictions.length > 0 && (
                    <>
                      <h3 style={{ fontFamily: "var(--reader)" }}>
                        矛盾（{pkg.contradictions.length}）
                      </h3>
                      {pkg.contradictions.map((c, idx) => (
                        <InlineFieldEditor
                          key={c.key}
                          label={`矛盾 · ${c.title}`}
                          path={`/contradictions/${idx}/description`}
                          value={c.description}
                          multiline
                          onSave={handleManualPatch}
                          onAskCopilot={askCopilotOnField}
                        />
                      ))}
                    </>
                  )}
                </>
              )}

              {selection.kind === "scenes" && (
                <>
                  <div className="wb-section-head">
                    <h2>可勘查现场（{pkg.scenes.length}）</h2>
                  </div>
                  {pkg.scenes.length === 0 ? (
                    <div className="studio-field-card">
                      <p className="muted" style={{ margin: 0 }}>
                        当前案件包暂未配置独立可勘查现场。
                      </p>
                    </div>
                  ) : (
                    pkg.scenes.map((scene, idx) => (
                      <div key={scene.key} style={{ marginBottom: 22 }}>
                        <h3 style={{ margin: "0 0 10px", fontFamily: "var(--reader)" }}>
                          {scene.title} · {scene.location}
                        </h3>
                        <InlineFieldEditor
                          label="环境描写"
                          path={`/scenes/${idx}/ambientText`}
                          value={scene.ambientText}
                          multiline
                          onSave={handleManualPatch}
                          onAskCopilot={askCopilotOnField}
                        />
                        {scene.interactableObjects.map((obj, oIdx) => (
                          <InlineFieldEditor
                            key={obj.id}
                            label={`可检查物件 · ${obj.name}`}
                            path={`/scenes/${idx}/interactableObjects/${oIdx}/inspectResult`}
                            value={obj.inspectResult}
                            multiline
                            onSave={handleManualPatch}
                            onAskCopilot={askCopilotOnField}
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
                    onAskCopilot={askCopilotOnField}
                  />
                  <InlineFieldEditor
                    label="作案手法"
                    path="/truth/method"
                    value={pkg.truth.method}
                    multiline
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />
                  <InlineFieldEditor
                    label="作案动机"
                    path="/truth/motive"
                    value={pkg.truth.motive}
                    multiline
                    onSave={handleManualPatch}
                    onAskCopilot={askCopilotOnField}
                  />

                  <h3 style={{ fontFamily: "var(--reader)" }}>
                    指认问题（{pkg.accusationQuestions.length}）
                  </h3>
                  {pkg.accusationQuestions.map((q, idx) => (
                    <div key={q.key} style={{ marginBottom: 16 }}>
                      <InlineFieldEditor
                        label={`第 ${idx + 1} 题提问`}
                        path={`/accusationQuestions/${idx}/prompt`}
                        value={q.prompt}
                        multiline
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                      <InlineFieldEditor
                        label={`第 ${idx + 1} 题解析`}
                        path={`/accusationQuestions/${idx}/explanation`}
                        value={q.explanation}
                        multiline
                        onSave={handleManualPatch}
                        onAskCopilot={askCopilotOnField}
                      />
                    </div>
                  ))}
                </>
              )}
            </div>
          </main>
        </div>

        <div className={`pane-splitter ${rightOpen ? "" : "is-hidden"}`} aria-hidden="true" />

        {/* RIGHT PANE: Copilot Rewrite Assistant */}
        <div
          className={`pane-slot pane-slot-right ${rightOpen ? "" : "is-collapsed"} ${
            mobileTab === "copilot" ? "is-mobile-active" : ""
          }`}
        >
          <div className="pane-inner-fixed">
            <StudioCopilotPanel
              draft={draft}
              targetNodePath={copilotContext.path}
              targetNodeLabel={copilotContext.label}
              nodeExcerpt={copilotContext.excerpt}
              prefilledInstruction={copilotPrefill}
              onDraftUpdated={(next) => setDraft(next)}
              onRestorePrevious={handleRestorePreviousRevision}
            />
          </div>
        </div>
      </div>

      {/* Narrow-Screen 3-Tab Switcher (<= 1023px) */}
      <nav className="mobile-tabbar" aria-label="Studio 移动端视图切换">
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "tree" ? "is-active" : ""}`}
          onClick={() => setMobileTab("tree")}
        >
          <FolderArchiveIcon size={18} />
          <span>结构树</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "editor" ? "is-active" : ""}`}
          onClick={() => setMobileTab("editor")}
        >
          <EditIcon size={18} />
          <span>编辑区</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "copilot" ? "is-active" : ""}`}
          onClick={() => setMobileTab("copilot")}
        >
          <SparklesIcon size={18} />
          <span>Copilot</span>
        </button>
      </nav>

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
          setCopilotOverride({
            path,
            label: `发布阻断项 (${path})`,
            excerpt: `待修复路径：${path}`
          });
        }}
        onPublished={() => void loadDraft(true)}
        onClose={() => setPublishOpen(false)}
      />
    </div>
  );
}
