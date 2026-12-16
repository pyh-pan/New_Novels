import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  AccusationStateDto,
  CaseRecapDto,
  GameSaveSnapshot,
  PlayerNoteDto,
  SubmitAccusationResponse
} from "@new-novels/contracts";
import {
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  FolderArchiveIcon,
  NotebookIcon,
  PrinterIcon,
  RotateCcwIcon
} from "../components/Icons";
import { useAppContext } from "../context/AppContext";
import { ENTITY_TYPE_LABELS, formatApiError } from "../lib/labels";
import { useOverlayLayer } from "../lib/overlay";

interface VerdictBanner {
  kind: "wrong" | "partial" | "next";
  feedback: string;
}

interface TranscriptEntry {
  index: number;
  prompt: string;
  answer: string;
  feedback: string;
}

interface PendingResetState {
  resetToQuestionIndex: number;
  attemptsCount: number;
  freshAccusation: AccusationStateDto | null;
}

type RecapFilter = "all" | "missed";

function computeRank(pct: number): { title: string; subtitle: string } {
  if (pct >= 85) {
    return {
      title: "首席探案顾问",
      subtitle: "推理严丝合缝，几乎捕捉到全案每一处决定性伏笔。"
    };
  }
  if (pct >= 55) {
    return {
      title: "敏锐调查员",
      subtitle: "已牢牢抓住破案的核心线索链，仍有少许暗线值得回味。"
    };
  }
  return {
    title: "初露锋芒的侦探",
    subtitle: "凭直觉锁定了真凶与手法，重访现场将发现更多隐藏细节。"
  };
}

function buildRecapMarkdown(recap: CaseRecapDto, completionPct: number, rankTitle: string): string {
  const lines: string[] = [
    `# ${recap.caseTitle} · 结案复盘报告`,
    "",
    `- **侦探评级**：${rankTitle}（线索完成度 ${completionPct}%）`,
    `- **调查统计**：对话 ${recap.stats.totalTurns} 轮 · 查明线索 ${recap.stats.discoveredClues}/${recap.stats.totalClues} · 戳穿矛盾 ${recap.stats.discoveredContradictions} 处 · 指认尝试 ${recap.stats.accusationAttempts} 次`,
    "",
    "## 案件完整真相",
    "",
    `- **真凶 / 责任主体**：${recap.truth.culpritName}`,
    `- **作案动机**：${recap.truth.motive}`,
    `- **作案手法**：${recap.truth.method}`
  ];

  if (recap.truth.decisiveEvidence.length > 0) {
    lines.push("", "### 决定性证据");
    for (const ev of recap.truth.decisiveEvidence) {
      lines.push(
        `- [${ev.discoveredByPlayer ? "x" : " "}] **${ev.title}**：${ev.text}`
      );
    }
  }

  if (recap.deductionChain.length > 0) {
    lines.push("", "## 推理证据链");
    for (const node of recap.deductionChain) {
      const status = node.discoveredByPlayer ? "已查明" : "本次遗漏";
      lines.push(
        `${node.step}. **${node.title}**（${ENTITY_TYPE_LABELS[node.entityType]} · ${status}）：${node.text}`
      );
    }
  }

  return lines.join("\n");
}

function AccusationLoadingSkeleton() {
  return (
    <div className="accuse-shell">
      <header className="workspace-topbar">
        <div className="topbar-zone-left">
          <span className="skeleton-line skeleton-line-sm" style={{ width: 96 }} />
          <span className="topbar-sep" aria-hidden="true" />
          <span className="skeleton-line skeleton-line-sm" style={{ width: 160 }} />
        </div>
      </header>
      <main className="accuse-main" role="status" aria-label="正在准备结案对质">
        <div className="skeleton-card" style={{ padding: 28 }}>
          <span className="skeleton-line skeleton-line-sm" style={{ width: "28%" }} />
          <span className="skeleton-line skeleton-line-lg" style={{ width: "68%" }} />
          <span className="skeleton-line" style={{ width: "100%", height: 112, marginTop: 18 }} />
          <span className="skeleton-line skeleton-line-sm" style={{ width: "42%", marginTop: 14 }} />
        </div>
      </main>
    </div>
  );
}

export function AccusationPage() {
  const { caseId = "" } = useParams<{ caseId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { client, pushToast } = useAppContext();

  const saveIdParam = searchParams.get("saveId");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveId, setSaveId] = useState<string>(saveIdParam ?? "");
  const [save, setSave] = useState<GameSaveSnapshot | null>(null);
  const [notes, setNotes] = useState<PlayerNoteDto[]>([]);
  const [stateVersion, setStateVersion] = useState<number | undefined>(undefined);
  const [accusation, setAccusation] = useState<AccusationStateDto | null>(null);
  const [recap, setRecap] = useState<CaseRecapDto | null>(null);

  const [answer, setAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [generatingRecap, setGeneratingRecap] = useState(false);
  const [verdictBanner, setVerdictBanner] = useState<VerdictBanner | null>(null);
  const [awaitingRetry, setAwaitingRetry] = useState(false);
  const [pendingReset, setPendingReset] = useState<PendingResetState | null>(null);
  const [solvedTranscript, setSolvedTranscript] = useState<TranscriptEntry[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [recapFilter, setRecapFilter] = useState<RecapFilter>("all");
  const [replaying, setReplaying] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const syncedSaveIdRef = useRef<string | null>(null);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const { panelRef: drawerPanelRef, backdropHandlers: drawerBackdropHandlers } =
    useOverlayLayer<HTMLElement>({
      open: drawerOpen,
      onClose: closeDrawer,
      restoreFocus: false
    });

  const loadAccusation = useCallback(async () => {
    if (!caseId) return;
    setLoading(true);
    setError(null);
    try {
      let activeSave: GameSaveSnapshot;
      let accData: AccusationStateDto;
      let notesData: PlayerNoteDto[];

      if (saveIdParam) {
        const [saveRes, accRes, notesRes] = await Promise.all([
          client.getSave(saveIdParam),
          client.getAccusation(saveIdParam),
          client.listNotes(saveIdParam).catch(() => ({ data: [] as PlayerNoteDto[] }))
        ]);
        activeSave = saveRes.data;
        accData = accRes.data;
        notesData = notesRes.data;
        syncedSaveIdRef.current = saveIdParam;
      } else {
        const saveRes = await client.createOrResumeSave({ caseId, slotMode: "resume_or_create" });
        activeSave = saveRes.data;
        syncedSaveIdRef.current = activeSave.saveId;
        setSearchParams({ saveId: activeSave.saveId }, { replace: true });
        const [accRes, notesRes] = await Promise.all([
          client.getAccusation(activeSave.saveId),
          client.listNotes(activeSave.saveId).catch(() => ({ data: [] as PlayerNoteDto[] }))
        ]);
        accData = accRes.data;
        notesData = notesRes.data;
      }

      let recapData: CaseRecapDto | null = null;
      if (accData.status === "solved") {
        const recapRes = await client.getRecap(activeSave.saveId);
        recapData = recapRes.data;
      }

      setSaveId(activeSave.saveId);
      setSave(activeSave);
      setNotes(notesData);
      setStateVersion(activeSave.stateVersion);
      setAccusation(accData);
      setRecap(recapData);
      setPendingReset(null);
      setAwaitingRetry(false);
    } catch (err) {
      setError(formatApiError(err, "加载最终指认页面失败"));
    } finally {
      setLoading(false);
    }
  }, [caseId, saveIdParam, client, setSearchParams]);

  useEffect(() => {
    if (saveIdParam && syncedSaveIdRef.current === saveIdParam) {
      return;
    }
    void loadAccusation();
  }, [loadAccusation, saveIdParam]);

  const handleInsertSnippet = useCallback((snippet: string) => {
    const cleaned = snippet.trim();
    if (!cleaned) return;
    setAnswer((prev) => {
      if (!prev.trim()) return cleaned;
      const needsSpace = !/[\s，。、；：“「（]$/.test(prev);
      return `${prev}${needsSpace ? " " : ""}${cleaned}`;
    });
    setVerdictBanner((prev) => (prev?.kind === "next" ? null : prev));
    setDrawerOpen(false);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    }, 0);
  }, []);

  const handleCloseDrawerButton = useCallback(() => {
    setDrawerOpen(false);
    window.setTimeout(() => drawerTriggerRef.current?.focus(), 0);
  }, []);

  const handleSubmitAnswer = async () => {
    if (!accusation || !accusation.currentQuestion || !saveId || submitting) return;
    const trimmed = answer.trim();
    if (!trimmed) return;

    const submittedQuestion = accusation.currentQuestion;
    setSubmitting(true);
    try {
      const res = await client.submitAccusation(
        saveId,
        {
          questionIndex: submittedQuestion.index,
          answer: trimmed
        },
        { ifMatchVersion: stateVersion }
      );
      const data: SubmitAccusationResponse = res.data;

      if (data.verdict === "wrong") {
        // P0 fix: fetch reset state into pendingReset WITHOUT overwriting the visible failed prompt!
        const fresh = await client.getAccusation(saveId).catch(() => null);
        setPendingReset({
          resetToQuestionIndex: data.resetToQuestionIndex,
          attemptsCount: data.attemptsCount,
          freshAccusation: fresh ? fresh.data : null
        });
        setVerdictBanner({ kind: "wrong", feedback: data.feedback });
        setAwaitingRetry(true);
        setAnswer("");
        setAccusation((prev) =>
          prev
            ? {
                ...prev,
                attemptsCount: data.attemptsCount
              }
            : prev
        );
      } else if (data.verdict === "partial") {
        setVerdictBanner({ kind: "partial", feedback: data.feedback });
        setAwaitingRetry(false);
        setPendingReset(null);
        setAccusation((prev) =>
          prev
            ? {
                ...prev,
                currentQuestionIndex: data.currentQuestionIndex,
                attemptsCount: data.attemptsCount
              }
            : prev
        );
      } else if (data.verdict === "next") {
        setSolvedTranscript((prev) => [
          ...prev.filter((item) => item.index < submittedQuestion.index),
          {
            index: submittedQuestion.index,
            prompt: submittedQuestion.prompt,
            answer: trimmed,
            feedback: data.feedback
          }
        ]);
        setVerdictBanner({ kind: "next", feedback: data.feedback });
        setAwaitingRetry(false);
        setPendingReset(null);
        setAnswer("");
        setAccusation((prev) =>
          prev
            ? {
                ...prev,
                status: "in_progress",
                currentQuestionIndex: data.nextQuestionIndex,
                currentQuestion: data.nextQuestion,
                totalQuestions: data.totalQuestions
              }
            : prev
        );
        window.setTimeout(() => textareaRef.current?.focus(), 20);
      } else if (data.verdict === "solved") {
        // P0 fix: fetch recap BEFORE flipping accusation.status to "solved" so a blank card NEVER flashes!
        setGeneratingRecap(true);
        const recapRes = await client.getRecap(saveId);
        setRecap(recapRes.data);
        setStateVersion(data.stateVersion);
        setVerdictBanner(null);
        setAwaitingRetry(false);
        setPendingReset(null);
        setDrawerOpen(false);
        setAnswer("");
        setAccusation((prev) =>
          prev
            ? {
                ...prev,
                status: "solved",
                currentQuestion: null,
                solvedAt: data.solvedAt
              }
            : prev
        );
        pushToast("推理严密，真相大白！已生成完整结案复盘报告。", "success");
      }
    } catch (err) {
      pushToast(formatApiError(err, "提交指认失败，请稍后重试"), "error");
    } finally {
      setGeneratingRecap(false);
      setSubmitting(false);
    }
  };

  const handleRetryAfterWrong = async () => {
    const resetInfo = pendingReset;
    const targetIdx = resetInfo?.resetToQuestionIndex ?? 0;

    let nextAcc = resetInfo?.freshAccusation ?? null;
    if (!nextAcc && saveId) {
      const fresh = await client.getAccusation(saveId).catch(() => null);
      nextAcc = fresh ? fresh.data : null;
    }

    if (nextAcc) {
      setAccusation(nextAcc);
    } else {
      setAccusation((prev) =>
        prev
          ? {
              ...prev,
              currentQuestionIndex: targetIdx,
              attemptsCount: resetInfo?.attemptsCount ?? prev.attemptsCount
            }
          : prev
      );
    }

    setSolvedTranscript((prev) => prev.filter((item) => item.index < targetIdx));
    setPendingReset(null);
    setAwaitingRetry(false);
    setVerdictBanner(null);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const handleStartReplay = async () => {
    if (!caseId || replaying) return;
    setReplaying(true);
    try {
      const res = await client.createOrResumeSave({ caseId, slotMode: "new_replay" });
      navigate(
        `/cases/${encodeURIComponent(caseId)}?saveId=${encodeURIComponent(res.data.saveId)}`
      );
    } catch (err) {
      pushToast(formatApiError(err, "开启新存档失败"), "error");
    } finally {
      setReplaying(false);
    }
  };

  const npcRoster = useMemo(() => {
    const agents = save?.availableAgents ?? [];
    const npcs = agents.filter((a) => a.type === "npc");
    return npcs.length > 0 ? npcs : agents;
  }, [save]);

  const recapSummary = useMemo(() => {
    if (!recap) return null;
    const completionPct =
      recap.stats.totalClues > 0
        ? Math.min(100, Math.round((recap.stats.discoveredClues / recap.stats.totalClues) * 100))
        : 100;
    const rank = computeRank(completionPct);
    const missedCount = recap.deductionChain.filter((item) => !item.discoveredByPlayer).length;
    const visibleChain =
      recapFilter === "missed"
        ? recap.deductionChain.filter((item) => !item.discoveredByPlayer)
        : recap.deductionChain;
    return { completionPct, rank, missedCount, visibleChain };
  }, [recap, recapFilter]);

  const handleCopyRecapMarkdown = async () => {
    if (!recap || !recapSummary) return;
    const md = buildRecapMarkdown(recap, recapSummary.completionPct, recapSummary.rank.title);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(md);
        pushToast("已复制 Markdown 结案报告到剪贴板", "success");
      } else {
        pushToast("当前浏览器不支持一键复制，请使用打印导出功能", "warning");
      }
    } catch {
      pushToast("复制失败，请检查浏览器剪贴板权限", "error");
    }
  };

  if (loading) {
    return <AccusationLoadingSkeleton />;
  }

  if (error || !accusation) {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>无法进入最终指认</h1>
          <p>{error ?? "案件指认状态不可用。"}</p>
          <div className="state-card-actions">
            <Link to={`/cases/${encodeURIComponent(caseId)}`} className="btn">
              返回调查台
            </Link>
            <button type="button" className="btn btn-primary" onClick={() => void loadAccusation()}>
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  const workspaceHref = `/cases/${encodeURIComponent(caseId)}${
    saveId ? `?saveId=${encodeURIComponent(saveId)}` : ""
  }`;
  const isSolved = accusation.status === "solved" && recap !== null && recapSummary !== null;

  return (
    <div className="accuse-shell">
      <header className="workspace-topbar">
        <div className="topbar-zone-left">
          <Link to={workspaceHref} className="btn btn-ghost" style={{ padding: "0 8px" }}>
            <ArrowLeftIcon size={15} />
            <span>返回调查台</span>
          </Link>
          <span className="topbar-sep" aria-hidden="true" />
          <span className="topbar-case-name">{accusation.caseTitle}</span>
          <span className="topbar-slash desktop-only" aria-hidden="true">
            /
          </span>
          <span className="topbar-chapter-label desktop-only">
            {isSolved ? "结案复盘报告" : "客厅最终指认"}
          </span>
        </div>

        <div className="topbar-zone-right">
          {!isSolved ? (
            <button
              ref={drawerTriggerRef}
              type="button"
              className="btn"
              onClick={() => setDrawerOpen(true)}
            >
              <FolderArchiveIcon size={15} />
              <span>翻阅卷宗与笔记</span>
            </button>
          ) : (
            <span className="stamp stamp-moss">
              <CheckIcon size={12} />
              已破案 · 结案复盘
            </span>
          )}
        </div>
      </header>

      <main className="accuse-main">
        {isSolved && recap && recapSummary ? (
          <div>
            <section className="recap-hero" aria-label="侦探评级与结案摘要">
              <div
                className="rank-ring"
                style={{ ["--rank-pct" as string]: `${recapSummary.completionPct}%` } as CSSProperties}
                aria-label={`线索查明度 ${recapSummary.completionPct}%`}
              >
                <span className="rank-ring-val tnum">{recapSummary.completionPct}%</span>
              </div>
              <div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    marginBottom: 6
                  }}
                >
                  <span className="stamp stamp-moss">
                    <CheckIcon size={12} />
                    真相大白
                  </span>
                  <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                    {recap.caseTitle} · 结案复盘
                  </span>
                </div>
                <h1
                  style={{
                    margin: 0,
                    fontFamily: "var(--reader)",
                    fontSize: 26,
                    fontWeight: 600
                  }}
                >
                  {recapSummary.rank.title}
                </h1>
                <p style={{ margin: "4px 0 14px", color: "var(--ink-soft)", fontSize: 13.5 }}>
                  {recapSummary.rank.subtitle}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => void handleCopyRecapMarkdown()}
                  >
                    <CopyIcon size={13} />
                    <span>复制结案报告 (Markdown)</span>
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => window.print()}>
                    <PrinterIcon size={13} />
                    <span>打印 / 导出 PDF</span>
                  </button>
                  <Link to="/" className="btn btn-xs">
                    返回故事书架
                  </Link>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={replaying}
                    onClick={() => void handleStartReplay()}
                  >
                    <RotateCcwIcon size={13} />
                    <span>{replaying ? "创建存档中…" : "重新体验"}</span>
                  </button>
                </div>
              </div>
            </section>

            <section className="recap-stats-grid tnum" aria-label="破案统计">
              <div className="stat-box">
                <span className="stat-label">调查对话回合</span>
                <span className="stat-val">{recap.stats.totalTurns} 轮</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">查明关键线索</span>
                <span className="stat-val">
                  {recap.stats.discoveredClues} / {recap.stats.totalClues}
                </span>
              </div>
              <div className="stat-box">
                <span className="stat-label">戳穿核心矛盾</span>
                <span className="stat-val">{recap.stats.discoveredContradictions} 处</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">指认尝试次数</span>
                <span className="stat-val">{recap.stats.accusationAttempts} 次</span>
              </div>
            </section>

            <section className="truth-card" aria-label="案件完整真相">
              <h2>案件完整真相</h2>
              <dl className="truth-grid">
                <div className="truth-row">
                  <dt>真凶 / 责任主体</dt>
                  <dd>
                    <strong>{recap.truth.culpritName}</strong>
                  </dd>
                </div>
                <div className="truth-row">
                  <dt>作案动机</dt>
                  <dd>{recap.truth.motive}</dd>
                </div>
                <div className="truth-row">
                  <dt>作案手法</dt>
                  <dd>{recap.truth.method}</dd>
                </div>
                {recap.truth.decisiveEvidence.length > 0 && (
                  <div className="truth-row">
                    <dt>决定性证据</dt>
                    <dd>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                        {recap.truth.decisiveEvidence.map((ev) => (
                          <div
                            key={ev.key}
                            style={{
                              display: "flex",
                              alignItems: "flex-start",
                              justifyContent: "space-between",
                              gap: 10
                            }}
                          >
                            <span>
                              <strong>{ev.title}</strong>：{ev.text}
                            </span>
                            <span
                              className={`stamp ${ev.discoveredByPlayer ? "stamp-moss" : "stamp-oxide"}`}
                            >
                              {ev.discoveredByPlayer ? "已发现" : "未发现"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </dd>
                  </div>
                )}
              </dl>
            </section>

            <section className="deduction-section" aria-label="推理证据链复盘">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                  marginBottom: 14
                }}
              >
                <h2 style={{ margin: 0 }}>推理证据链</h2>
                <div className="seg-tabs" role="tablist" aria-label="筛选推理证据链">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={recapFilter === "all"}
                    className={`seg-tab ${recapFilter === "all" ? "is-active" : ""}`}
                    onClick={() => setRecapFilter("all")}
                  >
                    全部（{recap.deductionChain.length}）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={recapFilter === "missed"}
                    className={`seg-tab ${recapFilter === "missed" ? "is-active" : ""}`}
                    onClick={() => setRecapFilter("missed")}
                  >
                    仅看遗漏（{recapSummary.missedCount}）
                  </button>
                </div>
              </div>

              {recapSummary.visibleChain.length === 0 ? (
                <div className="explanation-card">
                  <p style={{ margin: 0 }}>本次调查没有遗漏任何核心证据链环节。</p>
                </div>
              ) : (
                recapSummary.visibleChain.map((node) => (
                  <article key={`${node.step}-${node.key}`} className="chain-item">
                    <span className="chain-num tnum">{node.step}</span>
                    <div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 6,
                          marginBottom: 4
                        }}
                      >
                        <strong style={{ fontSize: 14 }}>{node.title}</strong>
                        <span className="stamp stamp-slate">
                          {ENTITY_TYPE_LABELS[node.entityType]}
                        </span>
                      </div>
                      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.65, color: "var(--ink-soft)" }}>
                        {node.text}
                      </p>
                    </div>
                    <span className={`stamp ${node.discoveredByPlayer ? "stamp-moss" : "stamp-brass"}`}>
                      {node.discoveredByPlayer ? "你已查明" : "本次遗漏"}
                    </span>
                  </article>
                ))
              )}
            </section>

            {recap.missedClues.length > 0 && (
              <section className="deduction-section" aria-label="遗漏线索一览">
                <h2>遗漏线索</h2>
                <div className="explanation-list">
                  {recap.missedClues.map((clue) => (
                    <article key={clue.key} className="explanation-card">
                      <h3>
                        {clue.title}{" "}
                        <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
                          （{clue.sourceLabel}）
                        </span>
                      </h3>
                      <p>{clue.text}</p>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {recap.questionExplanations.length > 0 && (
              <section className="deduction-section" aria-label="逐题解析">
                <h2>指认逐题解析</h2>
                <div className="explanation-list">
                  {recap.questionExplanations.map((q, idx) => (
                    <article key={q.questionKey} className="explanation-card">
                      <h3>
                        第 {idx + 1} 题 · {q.prompt}
                      </h3>
                      <p>{q.explanation}</p>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : (
          <div>
            {solvedTranscript.map((entry) => (
              <article key={entry.index} className="transcript-card">
                <p className="transcript-q">
                  第 {entry.index + 1} 题 · 已通过 · {entry.prompt}
                </p>
                <p className="transcript-a">“{entry.answer}”</p>
                <p className="transcript-fb">{entry.feedback}</p>
              </article>
            ))}

            <section className="confrontation-card">
              <div className="accuse-step-bar">
                <span className="tnum" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-soft)" }}>
                  第 {accusation.currentQuestionIndex + 1} / {accusation.totalQuestions} 题
                </span>
                <div className="step-dots" aria-hidden="true">
                  {Array.from({ length: accusation.totalQuestions }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`step-dot ${
                        idx < accusation.currentQuestionIndex
                          ? "is-done"
                          : idx === accusation.currentQuestionIndex
                            ? "is-current"
                            : ""
                      }`}
                    />
                  ))}
                </div>
              </div>

              {verdictBanner && (
                <div
                  className={`verdict-box verdict-${verdictBanner.kind}`}
                  role="status"
                  aria-live="polite"
                >
                  <p style={{ margin: 0 }}>{verdictBanner.feedback}</p>
                  {verdictBanner.kind === "wrong" && (
                    <div className="verdict-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void handleRetryAfterWrong()}
                      >
                        重新作答
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setDrawerOpen(true)}
                      >
                        翻阅卷宗与笔记
                      </button>
                      <Link to={workspaceHref} className="btn btn-sm btn-ghost">
                        返回调查台补充线索
                      </Link>
                    </div>
                  )}
                </div>
              )}

              {accusation.currentQuestion && (
                <>
                  <h1 className="accuse-prompt">{accusation.currentQuestion.prompt}</h1>
                  <p className="accuse-hint">
                    用自然语言陈述你的推理与关键依据；可随时点击右上角「翻阅卷宗与笔记」一键引用人名与证据。
                  </p>

                  {!awaitingRetry && (
                    <form
                      className="interrogation-form"
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        void handleSubmitAnswer();
                      }}
                    >
                      <textarea
                        ref={textareaRef}
                        id="accuse-textarea"
                        className="accuse-textarea"
                        aria-label="你的推理回答"
                        placeholder="陈述真凶、关键动机或决定性破绽（Cmd/Ctrl + Enter 提交）…"
                        value={answer}
                        disabled={submitting}
                        onChange={(ev) => {
                          setAnswer(ev.target.value);
                          if (verdictBanner?.kind === "next") {
                            setVerdictBanner(null);
                          }
                        }}
                        onKeyDown={(ev) => {
                          if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                            ev.preventDefault();
                            void handleSubmitAnswer();
                          }
                        }}
                      />
                      <div className="accuse-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => setDrawerOpen(true)}
                        >
                          <NotebookIcon size={14} />
                          <span>
                            对照我的笔记（{notes.length}）
                          </span>
                        </button>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                          <span className="muted tnum" style={{ fontSize: 12 }}>
                            已尝试 {accusation.attemptsCount} 次
                          </span>
                          <button
                            type="submit"
                            className="btn btn-primary"
                            disabled={!answer.trim() || submitting}
                          >
                            {generatingRecap
                              ? "正在生成结案复盘…"
                              : submitting
                                ? "核验中…"
                                : "提交回答"}
                          </button>
                        </div>
                      </div>
                    </form>
                  )}
                </>
              )}
            </section>
          </div>
        )}
      </main>

      {drawerOpen && !isSolved && (
        <div
          className="drawer-backdrop"
          role="presentation"
          {...drawerBackdropHandlers}
        >
          <aside
            ref={drawerPanelRef}
            tabIndex={-1}
            className="drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-label="卷宗与笔记速查"
          >
            <header className="drawer-head">
              <div>
                <h2>卷宗与笔记速查</h2>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  点击任意人名、线索或笔记即可填入回答框
                </div>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="关闭速查抽屉"
                onClick={handleCloseDrawerButton}
              >
                <CloseIcon size={16} />
              </button>
            </header>

            <div className="drawer-content">
              {npcRoster.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <div className="dossier-section-title" style={{ paddingLeft: 0 }}>
                    <span>人物名录（{npcRoster.length}）</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {npcRoster.map((agent) => (
                      <button
                        key={agent.key}
                        type="button"
                        className="tag-chip"
                        onClick={() => handleInsertSnippet(agent.name)}
                      >
                        {agent.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {save && save.discoveries.contradictions.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <div className="dossier-section-title" style={{ paddingLeft: 0 }}>
                    <span>已发现矛盾（{save.discoveries.contradictions.length}）</span>
                  </div>
                  {save.discoveries.contradictions.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      className="contra-card"
                      style={{
                        width: "100%",
                        textAlign: "left",
                        marginBottom: 8,
                        cursor: "pointer"
                      }}
                      onClick={() => handleInsertSnippet(`「${c.title}」`)}
                    >
                      <div className="contra-title">{c.title}</div>
                      <p className="contra-desc">{c.description}</p>
                    </button>
                  ))}
                </div>
              )}

              {save && save.discoveries.clues.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <div className="dossier-section-title" style={{ paddingLeft: 0 }}>
                    <span>已获取线索（{save.discoveries.clues.length}）</span>
                  </div>
                  {save.discoveries.clues.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      className="clue-card"
                      style={{
                        width: "100%",
                        textAlign: "left",
                        marginBottom: 8,
                        cursor: "pointer"
                      }}
                      onClick={() => handleInsertSnippet(`「${c.title}」`)}
                    >
                      <div className="clue-title">{c.title}</div>
                      <p className="clue-text" style={{ marginBottom: 0 }}>
                        {c.text}
                      </p>
                    </button>
                  ))}
                </div>
              )}

              <div>
                <div className="dossier-section-title" style={{ paddingLeft: 0 }}>
                  <span>我的侦探笔记（{notes.length}）</span>
                </div>
                {notes.length === 0 ? (
                  <p className="muted" style={{ fontSize: 12.5, margin: "4px 0 0" }}>
                    暂未记录侦探笔记。
                  </p>
                ) : (
                  notes.map((n) => (
                    <button
                      key={n.noteId}
                      type="button"
                      className="clue-card"
                      style={{
                        width: "100%",
                        textAlign: "left",
                        marginBottom: 8,
                        cursor: "pointer"
                      }}
                      onClick={() => handleInsertSnippet(n.body)}
                    >
                      <p className="note-body" style={{ fontSize: 12.5, margin: 0 }}>
                        {n.body}
                      </p>
                    </button>
                  ))
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
