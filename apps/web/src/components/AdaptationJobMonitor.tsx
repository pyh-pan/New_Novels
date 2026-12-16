import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { StudioJobDetail, StudioJobSseEvent, StudioJobStepDto } from "@new-novels/contracts";
import { useAppContext } from "../context/AppContext";
import { formatDurationMs } from "../lib/format";
import { formatApiError } from "../lib/labels";
import { RefreshIcon } from "./Icons";

interface AdaptationJobMonitorProps {
  jobId: string;
  onDismiss?: () => void;
}

const STEP_STATUS_LABELS: Record<StudioJobStepDto["status"], string> = {
  pending: "等待中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  skipped: "已跳过"
};

export function AdaptationJobMonitor({ jobId, onDismiss }: AdaptationJobMonitorProps) {
  const { client, pushToast } = useAppContext();
  const navigate = useNavigate();

  const [job, setJob] = useState<StudioJobDetail | null>(null);
  const [stepSummaries, setStepSummaries] = useState<Record<string, string>>({});
  const [retrying, setRetrying] = useState(false);
  const [subVersion, setSubVersion] = useState(0);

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
            `改编完成（${ev.data.fatalCount} 致命 · ${ev.data.warningCount} 警告），正在进入工作台…`,
            "success"
          );
          navigate(`/studio/cases/${encodeURIComponent(ev.data.draftId)}`);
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
            if (latest && (latest.status === "succeeded" || latest.status === "failed")) {
              if (pollTimer) clearInterval(pollTimer);
              if (latest.status === "succeeded" && latest.draftId) {
                navigate(`/studio/cases/${encodeURIComponent(latest.draftId)}`);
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
  }, [client, jobId, loadSnapshot, navigate, pushToast, subVersion]);

  const handleRetry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await client.retryStudioJob(jobId);
      pushToast("已从失败节点重新调度改编流水线", "info");
      setSubVersion((v) => v + 1);
    } catch (err) {
      pushToast(formatApiError(err, "重试改编任务失败"), "error");
    } finally {
      setRetrying(false);
    }
  };

  if (!job) {
    return (
      <section className="job-monitor" aria-label="改编任务进度">
        <p className="muted" style={{ margin: 0 }}>
          正在连接 5 阶段改编流水线（Job {jobId.slice(0, 8)}）…
        </p>
      </section>
    );
  }

  return (
    <section className="job-monitor" aria-label="改编任务进度">
      <div className="job-monitor-head">
        <div>
          <strong style={{ fontSize: 15 }}>5 阶段原著改编流水线</strong>{" "}
          <span
            className={`pill ${
              job.status === "succeeded"
                ? "pill-moss"
                : job.status === "failed"
                  ? "pill-oxide"
                  : "pill-brass"
            }`}
          >
            {job.status === "succeeded"
              ? "已完成"
              : job.status === "failed"
                ? "执行失败"
                : `${job.progressPct}%`}
          </span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {job.status === "failed" && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={retrying}
              onClick={() => void handleRetry()}
            >
              <RefreshIcon small />
              {retrying ? "重试中…" : "重试失败步骤"}
            </button>
          )}
          {job.status === "succeeded" && job.draftId && (
            <Link to={`/studio/cases/${encodeURIComponent(job.draftId)}`} className="btn btn-sm btn-primary">
              打开审阅工作台
            </Link>
          )}
          {onDismiss && (job.status === "succeeded" || job.status === "failed") && (
            <button type="button" className="btn btn-sm" onClick={onDismiss}>
              收起
            </button>
          )}
        </div>
      </div>

      <div className="job-progress-bar" role="progressbar" aria-valuenow={job.progressPct} aria-valuemin={0} aria-valuemax={100}>
        <div className="job-progress-fill" style={{ width: `${job.progressPct}%` }} />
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
              <div style={{ display: "flex", justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                <strong>
                  {step.stepOrder + 1}. {step.label}
                </strong>
                <span className="muted">{STEP_STATUS_LABELS[step.status]}</span>
              </div>
              {step.latencyMs !== null && (
                <div className="muted" style={{ fontSize: 11.5 }}>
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
