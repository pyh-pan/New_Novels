import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  AccusationStateDto,
  CaseRecapDto,
  SubmitAccusationResponse
} from "@new-novels/contracts";
import { ArrowLeftIcon, CheckIcon, RefreshIcon } from "../components/Icons";
import { useAppContext } from "../context/AppContext";
import { ENTITY_TYPE_LABELS, formatApiError } from "../lib/labels";

interface VerdictBanner {
  kind: "wrong" | "partial" | "next";
  feedback: string;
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
  const [stateVersion, setStateVersion] = useState<number | undefined>(undefined);
  const [accusation, setAccusation] = useState<AccusationStateDto | null>(null);
  const [recap, setRecap] = useState<CaseRecapDto | null>(null);

  const [answer, setAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [verdictBanner, setVerdictBanner] = useState<VerdictBanner | null>(null);
  const [awaitingRetry, setAwaitingRetry] = useState(false);
  const [replaying, setReplaying] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const syncedSaveIdRef = useRef<string | null>(null);

  const loadAccusation = useCallback(async () => {
    if (!caseId) return;
    setLoading(true);
    setError(null);
    try {
      const saveRes = saveIdParam
        ? await client.getSave(saveIdParam)
        : await client.createOrResumeSave({ caseId, slotMode: "resume_or_create" });
      const activeSaveId = saveRes.data.saveId;
      setSaveId(activeSaveId);
      setStateVersion(saveRes.data.stateVersion);
      if (!saveIdParam) {
        syncedSaveIdRef.current = activeSaveId;
        setSearchParams({ saveId: activeSaveId }, { replace: true });
      } else {
        syncedSaveIdRef.current = saveIdParam;
      }

      const accRes = await client.getAccusation(activeSaveId);
      setAccusation(accRes.data);

      if (accRes.data.status === "solved") {
        const recapRes = await client.getRecap(activeSaveId);
        setRecap(recapRes.data);
      }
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

  const handleSubmitAnswer = async () => {
    if (!accusation || !accusation.currentQuestion || !saveId || submitting) return;
    const trimmed = answer.trim();
    if (!trimmed) return;

    setSubmitting(true);
    try {
      const res = await client.submitAccusation(
        saveId,
        {
          questionIndex: accusation.currentQuestion.index,
          answer: trimmed
        },
        { ifMatchVersion: stateVersion }
      );
      const data: SubmitAccusationResponse = res.data;

      if (data.verdict === "wrong") {
        setVerdictBanner({ kind: "wrong", feedback: data.feedback });
        setAwaitingRetry(true);
        setAnswer("");
        // Refresh server accusation state so question index matches resetToQuestionIndex
        const fresh = await client.getAccusation(saveId).catch(() => null);
        if (fresh) {
          setAccusation(fresh.data);
        } else {
          setAccusation((prev) =>
            prev
              ? {
                  ...prev,
                  currentQuestionIndex: data.resetToQuestionIndex,
                  attemptsCount: data.attemptsCount
                }
              : prev
          );
        }
      } else if (data.verdict === "partial") {
        setVerdictBanner({ kind: "partial", feedback: data.feedback });
        setAwaitingRetry(false);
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
        setVerdictBanner({ kind: "next", feedback: data.feedback });
        setAwaitingRetry(false);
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
        setStateVersion(data.stateVersion);
        setVerdictBanner(null);
        setAwaitingRetry(false);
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
        const recapRes = await client.getRecap(saveId);
        setRecap(recapRes.data);
      }
    } catch (err) {
      pushToast(formatApiError(err, "提交指认失败，请稍后重试"), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartReplay = async () => {
    if (!caseId || replaying) return;
    setReplaying(true);
    try {
      const res = await client.createOrResumeSave({ caseId, slotMode: "new_replay" });
      navigate(`/cases/${encodeURIComponent(caseId)}?saveId=${encodeURIComponent(res.data.saveId)}`);
    } catch (err) {
      pushToast(formatApiError(err, "开启新存档失败"), "error");
    } finally {
      setReplaying(false);
    }
  };

  if (loading) {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>正在准备结案对质…</h1>
          <p>整理你已掌握的线索与证词。</p>
        </div>
      </div>
    );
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

  return (
    <div className="accusation-page">
      <header className="accusation-topbar">
        <div className="topbar-left">
          <Link to={workspaceHref} className="topbar-back">
            <ArrowLeftIcon small />
            <span>返回调查台</span>
          </Link>
          <span className="topbar-divider" aria-hidden="true" />
          <strong style={{ fontFamily: "var(--reader)", fontSize: 16 }}>
            {accusation.caseTitle}
          </strong>
        </div>
        <span className={`pill ${accusation.status === "solved" ? "pill-moss" : "pill-brass"}`}>
          {accusation.status === "solved" ? "已破案 · 结案复盘" : "最终指认"}
        </span>
      </header>

      <main className="accusation-main">
        {accusation.status === "solved" && recap ? (
          <div>
            <section className="recap-header">
              <span className="pill pill-moss">
                <CheckIcon small />
                案件告破
              </span>
              <h1>{recap.caseTitle} · 结案复盘</h1>
              <p className="muted">真相已水落石出。以下是完整真相与你的推理证据链对比。</p>
            </section>

            <section className="recap-stats-grid" aria-label="破案统计">
              <div className="recap-stat-cell">
                <span className="recap-stat-value">
                  {recap.stats.discoveredClues} / {recap.stats.totalClues}
                </span>
                <span className="recap-stat-label">发现线索</span>
              </div>
              <div className="recap-stat-cell">
                <span className="recap-stat-value">{recap.stats.discoveredFacts}</span>
                <span className="recap-stat-label">查明事实</span>
              </div>
              <div className="recap-stat-cell">
                <span className="recap-stat-value">{recap.stats.discoveredContradictions}</span>
                <span className="recap-stat-label">识破矛盾</span>
              </div>
              <div className="recap-stat-cell">
                <span className="recap-stat-value">{recap.stats.totalTurns}</span>
                <span className="recap-stat-label">调查对话轮次</span>
              </div>
              <div className="recap-stat-cell">
                <span className="recap-stat-value">{recap.stats.accusationAttempts}</span>
                <span className="recap-stat-label">指认尝试次数</span>
              </div>
            </section>

            <section className="truth-card" aria-label="案件真相">
              <h2>案件真相</h2>
              <dl className="truth-grid">
                <div className="truth-row">
                  <dt>真凶 / 责任主体</dt>
                  <dd>
                    <strong>{recap.truth.culpritName}</strong>
                  </dd>
                </div>
                <div className="truth-row">
                  <dt>作案手法</dt>
                  <dd>{recap.truth.method}</dd>
                </div>
                <div className="truth-row">
                  <dt>作案动机</dt>
                  <dd>{recap.truth.motive}</dd>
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
                              className={`pill ${ev.discoveredByPlayer ? "pill-moss" : "pill-oxide"}`}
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

            <section className="deduction-section" aria-label="推理证据链">
              <h2>推理证据链</h2>
              <div className="deduction-chain">
                {recap.deductionChain.map((node) => (
                  <article
                    key={`${node.step}-${node.key}`}
                    className={`chain-node ${node.discoveredByPlayer ? "" : "is-missed"}`}
                  >
                    <div className="chain-node-head">
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="pill">{`Step ${node.step}`}</span>
                        <span className="pill pill-slate">
                          {ENTITY_TYPE_LABELS[node.entityType]}
                        </span>
                        <span className="chain-node-title">{node.title}</span>
                      </div>
                      <span
                        className={`pill ${node.discoveredByPlayer ? "pill-moss" : "pill-oxide"}`}
                      >
                        {node.discoveredByPlayer ? "你已查明" : "本次遗漏"}
                      </span>
                    </div>
                    <p className="chain-node-text">{node.text}</p>
                  </article>
                ))}
              </div>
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

            <div style={{ display: "flex", justifyContent: "center", gap: 12, marginTop: 28 }}>
              <Link to="/" className="btn">
                返回故事书架
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                disabled={replaying}
                onClick={() => void handleStartReplay()}
              >
                <RefreshIcon small />
                {replaying ? "创建存档中…" : "重新体验本案"}
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div className="accusation-progress">
              <span style={{ fontWeight: 600 }}>
                第 {accusation.currentQuestionIndex + 1} / {accusation.totalQuestions} 题
              </span>
              <div className="progress-dots" aria-hidden="true">
                {Array.from({ length: accusation.totalQuestions }).map((_, idx) => (
                  <span
                    key={idx}
                    className={`progress-dot ${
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

            <section className="interrogation-card">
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
                        onClick={() => {
                          setAwaitingRetry(false);
                          setVerdictBanner(null);
                          window.setTimeout(() => textareaRef.current?.focus(), 0);
                        }}
                      >
                        重新作答
                      </button>
                      <Link to={workspaceHref} className="btn btn-sm">
                        返回调查台补充线索
                      </Link>
                    </div>
                  )}
                </div>
              )}

              {accusation.currentQuestion && (
                <>
                  <h1 className="interrogation-prompt">{accusation.currentQuestion.prompt}</h1>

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
                        className="textarea"
                        aria-label="你的推理回答"
                        placeholder="用自然语言陈述你的判断与关键依据（Cmd/Ctrl + Enter 提交）…"
                        value={answer}
                        disabled={submitting}
                        onChange={(ev) => setAnswer(ev.target.value)}
                        onKeyDown={(ev) => {
                          if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                            ev.preventDefault();
                            void handleSubmitAnswer();
                          }
                        }}
                      />
                      <div className="interrogation-footer">
                        <span className="muted" style={{ fontSize: 12 }}>
                          已尝试 {accusation.attemptsCount} 次 · 回答将根据案件客观事实逐一核验
                        </span>
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={!answer.trim() || submitting}
                        >
                          {submitting ? "核验中…" : "提交回答"}
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
