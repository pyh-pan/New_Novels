import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { StudioJobDetail, StudioJobSseEvent, StudioJobStepDto } from "@new-novels/contracts";
import { useAppContext } from "../context/AppContext";
import { formatDurationMs } from "../lib/format";
import { formatApiError } from "../lib/labels";
import { ArrowRightIcon, CheckIcon, CloseIcon, RefreshIcon } from "./Icons";

interface AdaptationJobMonitorProps {
  jobId: string;
  onDismiss?: () => void;
  onCompleted?: (draftId: string) => void;
}

interface CompletionSummary {
  draftId: string;
  fatalCount?: number;
  warningCount?: number;
}

const STEP_STATUS_LABELS: Record<StudioJobStepDto["status"], string> = {
  pending: "等待中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  skipped: "已跳过"
};

export function AdaptationJobMonitor({
  jobId,
  onDismiss,
  onCompleted
}: AdaptationJobMonitorProps) {
  const { client, pushToast } = useAppContext();
  const navigate = useNavigate();

  const [job, setJob] = useState<StudioJobDetail | null>(null);
  const [stepSummaries, setStepSummaries] = useState<Record<string, string>>({});
  const [retrying, setRetrying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [subVersion, setSubVersion] = useState(0);
  const [completionSummary, setCompletionSummary] = useState<CompletionSummary | null>(null);
  const [autoRedirectPending, setAutoRedirectPending] = useState(false);

  const redirectTimerRef = useRef<number | null>(null);
  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;

  const clearRedirectTimer = useCallback(() => {
    if (redirectTimerRef.current !== null) {
      window.clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = null;
    }
    setAutoRedirectPending(false);
  }, []);

  const enterWorkbench = useCallback(
    (draftId: string) => {
      clearRedirectTimer();
      if (onCompletedRef.current) {
        onCompletedRef.current(draftId);
      } else {
        navigate(`/studio/cases/${encodeURIComponent(draftId)}`);
      }
    },
    [clearRedirectTimer, navigate]
  );

  const scheduleCompletionTransition = useCallback(
    (summary: CompletionSummary) => {
      clearRedirectTimer();
      setCompletionSummary(summary);
      setAutoRedirectPending(true);
      redirectTimerRef.current = window.setTimeout(() => {
        redirectTimerRef.current = null;
        setAutoRedirectPending(false);
        if (onCompletedRef.current) {
          onCompletedRef.current(summary.draftId);
        } else {
          navigate(`/studio/cases/${encodeURIComponent(summary.draftId)}`);
        }
      }, 1200);
    },
    [clearRedirectTimer, navigate]
  );

  useEffect(() => {
    return () => {
      clearRedirectTimer();
    };
  }, [clearRedirectTimer]);

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await client.getStudioJob(jobId);
      setJob(res.data);
      return res.data;
    } catch (err) {
      pushToast(formatApiError(err, "获取改编任务进度失败"), "error");
      return null;
    }
  }, [client, jobId, pushToast]);

  useEffect(() => {
    let active = true;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    void loadSnapshot();

    const handleEvent = (ev: StudioJobSseEvent) => {
      if (!active) return;
      if (ev.event === "job.snapshot") {
        setJob((prev) => ({
          jobId: ev.data.jobId,
          jobType: prev?.jobType ?? "source_to_case",
          status: ev.data.status,
          progressPct: ev.data.progressPct,
          currentStep: ev.data.currentStep,
          draftId: ev.data.draftId,
          steps: ev.data.steps,
          errorCode: prev?.errorCode ?? null,
          errorMessage: prev?.errorMessage ?? null,
          createdAt: prev?.createdAt ?? new Date().toISOString(),
          startedAt: prev?.startedAt ?? null,
          finishedAt: prev?.finishedAt ?? null
        }));
      } else if (ev.event === "step.started") {
        setJob((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            status: "running",
            progressPct: ev.data.progressPct,
            currentStep: ev.data.stepKey,
            steps: prev.steps.map((s) =>
              s.stepKey === ev.data.stepKey
                ? { ...s, status: "running", startedAt: ev.data.startedAt, errorMessage: null }
                : s
            )
          };
        });
      } else if (ev.event === "step.completed") {
        setStepSummaries((prev) => ({ ...prev, [ev.data.stepKey]: ev.data.summary }));
        setJob((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            progressPct: ev.data.progressPct,
            steps: prev.steps.map((s) =>
              s.stepKey === ev.data.stepKey
                ? {
                    ...s,
                    status: "succeeded",
                    latencyMs: ev.data.durationMs,
                    finishedAt: ev.data.completedAt
                  }
                : s
            )
          };
        });
      } else if (ev.event === "job.completed") {
        setJob((prev) =>
          prev
            ? {
                ...prev,
                status: "succeeded",
                progressPct: 100,
                draftId: ev.data.draftId,
                finishedAt: ev.data.completedAt
              }
            : prev
        );
        if (ev.data.draftId) {
          pushToast(
            `改编完成（${ev.data.fatalCount} 致命 · ${ev.data.warningCount} 警告），即将进入审阅工作台…`,
            "success"
          );
          scheduleCompletionTransition({
            draftId: ev.data.draftId,
            fatalCount: ev.data.fatalCount,
            warningCount: ev.data.warningCount
          });
        }
      } else if (ev.event === "job.failed") {
        setJob((prev) =>
          prev
            ? {
                ...prev,
                status: "failed",
                errorCode: ev.data.error.code,
                errorMessage: ev.data.error.message,
                finishedAt: ev.data.failedAt,
                steps: prev.steps.map((s) =>
                  s.stepKey === ev.data.failedStepKey
                    ? { ...s, status: "failed", errorMessage: ev.data.error.message }
                    : s
                )
              }
            : prev
        );
      }
    };

    const unsubscribe = client.subscribeStudioJob(jobId, handleEvent, () => {
      // Fallback poll if EventSource disconnects
      if (!pollTimer && active) {
        pollTimer = setInterval(() => {
          void loadSnapshot().then((latest) => {
            if (
              latest &&
              (latest.status === "succeeded" ||
                latest.status === "failed" ||
                latest.status === "cancelled")
            ) {
              if (pollTimer) clearInterval(pollTimer);
              if (latest.status === "succeeded" && latest.draftId) {
                scheduleCompletionTransition({ draftId: latest.draftId });
              }
            }
          });
        }, 2500);
      }
    });

    return () => {
      active = false;
      unsubscribe();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [client, jobId, loadSnapshot, pushToast, scheduleCompletionTransition, subVersion]);

  const handleRetry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await client.retryStudioJob(jobId);
      setCompletionSummary(null);
      clearRedirectTimer();
      pushToast("已从失败节点重新调度改编流水线", "info");
      setSubVersion((v) => v + 1);
    } catch (err) {
      pushToast(formatApiError(err, "重试改编任务失败"), "error");
    } finally {
      setRetrying(false);
    }
  };

  const handleCancel = async () => {
    if (cancelling || !job) return;
    setCancelling(true);
    try {
      await client.cancelStudioJob(jobId);
      clearRedirectTimer();
      setJob((prev) =>
        prev
          ? {
              ...prev,
              status: "cancelled",
              finishedAt: new Date().toISOString()
            }
          : prev
      );
      pushToast("已取消本次原著改编任务", "info");
    } catch (err) {
      pushToast(formatApiError(err, "取消改编任务失败"), "error");
    } finally {
      setCancelling(false);
    }
  };

  if (!job) {
    return (
      <section className="job-monitor" aria-label="改编任务进度">
        <div role="status">
          <span className="skeleton-line skeleton-line-sm" style={{ width: "36%" }} />
          <span className="skeleton-line" style={{ width: "100%", height: 6, marginTop: 12 }} />
          <p className="muted" style={{ margin: "10px 0 0", fontSize: 12.5 }}>
            正在连接 5 阶段改编流水线（Job {jobId.slice(0, 8)}）…
          </p>
        </div>
      </section>
    );
  }

  const isRunning = job.status === "queued" || job.status === "running";
  const isTerminal =
    job.status === "succeeded" || job.status === "failed" || job.status === "cancelled";
  const progressRatio = Math.max(0, Math.min(1, job.progressPct / 100));

  return (
    <section className="job-monitor" aria-label="改编任务进度">
      <div className="job-monitor-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontFamily: "var(--reader)", fontSize: 16 }}>
            5 阶段原著改编流水线
          </strong>
          {job.status === "succeeded" ? (
            <span className="stamp stamp-moss">
              <CheckIcon size={12} />
              已完成
            </span>
          ) : job.status === "failed" ? (
            <span className="stamp stamp-oxide">执行失败</span>
          ) : job.status === "cancelled" ? (
            <span className="stamp stamp-slate">已取消</span>
          ) : (
            <span className="stamp stamp-brass tnum">{job.progressPct}%</span>
          )}
          {completionSummary && (
            <span className="muted tnum" style={{ fontSize: 12 }}>
              {completionSummary.fatalCount !== undefined &&
              completionSummary.warningCount !== undefined
                ? `${completionSummary.fatalCount} 致命 · ${completionSummary.warningCount} 警告`
                : "已生成草稿"}
              {autoRedirectPending ? " · 正在进入工作台…" : ""}
            </span>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {isRunning && (
            <button
              type="button"
              className="btn btn-sm btn-danger-soft"
              disabled={cancelling}
              onClick={() => void handleCancel()}
            >
              <CloseIcon size={13} />
              <span>{cancelling ? "取消中…" : "取消任务"}</span>
            </button>
          )}
          {job.status === "failed" && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={retrying}
              onClick={() => void handleRetry()}
            >
              <RefreshIcon small />
              <span>{retrying ? "重试中…" : "重试失败步骤"}</span>
            </button>
          )}
          {job.status === "succeeded" && job.draftId && (
            <Link
              to={`/studio/cases/${encodeURIComponent(job.draftId)}`}
              className="btn btn-sm btn-primary"
              onClick={(ev) => {
                if (onCompletedRef.current) {
                  ev.preventDefault();
                  enterWorkbench(job.draftId!);
                } else {
                  clearRedirectTimer();
                }
              }}
            >
              <span>立即进入工作台</span>
              <ArrowRightIcon size={13} />
            </Link>
          )}
          {onDismiss && isTerminal && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                clearRedirectTimer();
                onDismiss();
              }}
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div
        className="job-progress-bar"
        role="progressbar"
        aria-valuenow={job.progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="job-progress-fill"
          style={{
            width: "100%",
            transformOrigin: "left center",
            transform: `scaleX(${progressRatio})`,
            transition: "transform 280ms var(--ease-editorial)"
          }}
        />
      </div>

      {job.errorMessage && (
        <div className="issue-item sev-fatal" style={{ marginBottom: 14 }} role="alert">
          <strong>执行中断：</strong>
          {job.errorMessage}
        </div>
      )}

      <div className="job-steps-grid">
        {[...job.steps]
          .sort((a, b) => a.stepOrder - b.stepOrder)
          .map((step) => (
            <article key={step.stepKey} className={`job-step-card status-${step.status}`}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 6,
                  marginBottom: 4
                }}
              >
                <strong>
                  {step.stepOrder + 1}. {step.label}
                </strong>
                <span
                  className="muted"
                  style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5 }}
                >
                  {step.status === "running" && (
                    <span
                      aria-hidden="true"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        background: "var(--brass-foil)",
                        display: "inline-block",
                        animation: "pulseDot 1.3s ease-in-out infinite"
                      }}
                    />
                  )}
                  {STEP_STATUS_LABELS[step.status]}
                </span>
              </div>
              {step.latencyMs !== null && (
                <div className="muted tnum" style={{ fontSize: 11.5 }}>
                  耗时 {formatDurationMs(step.latencyMs)}
                </div>
              )}
              {stepSummaries[step.stepKey] && (
                <div style={{ marginTop: 4, color: "var(--ink-soft)" }}>
                  {stepSummaries[step.stepKey]}
                </div>
              )}
              {step.errorMessage && (
                <div style={{ marginTop: 4, color: "var(--oxide)" }}>{step.errorMessage}</div>
              )}
            </article>
          ))}
      </div>
    </section>
  );
}
