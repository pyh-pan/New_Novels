import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { StudioDraftDetail } from "@new-novels/contracts";
import { ApiClientError } from "@new-novels/sdk";
import { useAppContext } from "../context/AppContext";
import { formatApiError } from "../lib/labels";
import { useOverlayLayer } from "../lib/overlay";
import { AlertIcon, CheckIcon, CloseIcon } from "./Icons";

interface PublishDraftModalProps {
  open: boolean;
  draft: StudioDraftDetail;
  onJumpToPath: (issuePath: string) => void;
  onPublished: () => void;
  onClose: () => void;
}

interface PublishedResult {
  caseId: string;
  slug: string;
  versionId: string;
  versionNo: number;
  visibility: string;
}

export function PublishDraftModal({
  open,
  draft,
  onJumpToPath,
  onPublished,
  onClose
}: PublishDraftModalProps) {
  const { client, pushToast } = useAppContext();
  const titleId = useId();
  const prevOpenRef = useRef(false);

  const [visibility, setVisibility] = useState<"private" | "unlisted" | "public">("private");
  const [releaseNotes, setReleaseNotes] = useState("");
  const [confirmRightsCleared, setConfirmRightsCleared] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [published, setPublished] = useState<PublishedResult | null>(null);

  // Reset modal form & previous publish state cleanly whenever `open` transitions false -> true
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setVisibility("private");
      setReleaseNotes("");
      setConfirmRightsCleared(false);
      setServerError(null);
      setPublished(null);
    }
    prevOpenRef.current = open;
  }, [open]);

  const { panelRef, backdropHandlers } = useOverlayLayer<HTMLDivElement>({
    open,
    blocked: submitting,
    onClose
  });

  if (!open) return null;

  const fatalIssues = draft.validationReport.issues.filter((i) => i.severity === "fatal");
  const blockedByValidation = !draft.isPublishable || draft.validationReport.fatalCount > 0;

  const handlePublish = async () => {
    if (blockedByValidation || !confirmRightsCleared || submitting) return;
    setSubmitting(true);
    setServerError(null);
    try {
      const res = await client.publishStudioDraft(
        draft.draftId,
        {
          visibility,
          releaseNotes: releaseNotes.trim(),
          confirmRightsCleared
        },
        draft.revisionNo
      );
      setPublished(res.data);
      onPublished();
      pushToast(`案件已发布为 v${res.data.versionNo}`, "success");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 422) {
        setServerError(err.message || "服务端公平性校验拦截了本次发布，请先修复致命问题。");
      } else {
        setServerError(formatApiError(err, "发布案件失败"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="overlay-backdrop modal-backdrop"
      role="presentation"
      {...backdropHandlers}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-head">
          <h2 id={titleId}>发布案件版本</h2>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="关闭发布弹窗"
            disabled={submitting}
            onClick={onClose}
          >
            <CloseIcon small />
          </button>
        </div>

        {published ? (
          <div>
            <div className="verdict-box verdict-next" role="status" aria-live="polite">
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                <CheckIcon small />
                <strong>发布成功（v{published.versionNo}）</strong>
              </div>
              <p style={{ margin: 0 }}>
                案件 <code>{published.slug}</code> 已作为不可变版本上架书架。
              </p>
            </div>
            <div className="modal-actions">
              <Link to="/" className="btn">
                返回书架
              </Link>
              <Link
                to={`/cases/${encodeURIComponent(published.caseId)}`}
                className="btn btn-primary"
              >
                立即体验本案
              </Link>
            </div>
          </div>
        ) : (
          <div>
            {blockedByValidation && (
              <div className="issue-item sev-fatal" role="alert" style={{ marginBottom: 14 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontWeight: 600,
                    marginBottom: 6
                  }}
                >
                  <AlertIcon small />
                  <span>
                    存在 {Math.max(fatalIssues.length, draft.validationReport.fatalCount)}{" "}
                    项致命校验问题，发布已拦截
                  </span>
                </div>
                {fatalIssues.map((issue, idx) => (
                  <div key={`${issue.code}-${idx}`} style={{ marginTop: 8, fontSize: 12.5 }}>
                    <div className="issue-path">
                      {issue.code} · {issue.path}
                    </div>
                    <div style={{ marginTop: 2 }}>{issue.message}</div>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      style={{ padding: "0 4px", marginTop: 4 }}
                      onClick={() => {
                        onJumpToPath(issue.path);
                        onClose();
                      }}
                    >
                      定位并修复 →
                    </button>
                  </div>
                ))}
              </div>
            )}

            {serverError && (
              <div className="issue-item sev-fatal" role="alert" style={{ marginBottom: 14 }}>
                {serverError}
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <label className="field-label" htmlFor="publish-visibility">
                可见范围
              </label>
              <select
                id="publish-visibility"
                className="select"
                value={visibility}
                disabled={submitting}
                onChange={(ev) =>
                  setVisibility(ev.target.value as "private" | "unlisted" | "public")
                }
              >
                <option value="private">仅自己可见 (private)</option>
                <option value="unlisted">凭链接访问 (unlisted)</option>
                <option value="public">公开书架 (public)</option>
              </select>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label className="field-label" htmlFor="publish-release-notes">
                版本说明（可选）
              </label>
              <textarea
                id="publish-release-notes"
                className="textarea"
                rows={2}
                placeholder="记录本次修订要点…"
                value={releaseNotes}
                disabled={submitting}
                onChange={(ev) => setReleaseNotes(ev.target.value)}
              />
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                fontSize: 13,
                color: "var(--ink-soft)",
                cursor: "pointer"
              }}
            >
              <input
                type="checkbox"
                checked={confirmRightsCleared}
                disabled={submitting}
                onChange={(ev) => setConfirmRightsCleared(ev.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>我确认该案件的改编内容符合版权/公版声明，允许按所选可见范围发布。</span>
            </label>

            <div className="modal-actions">
              <button type="button" className="btn" disabled={submitting} onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={blockedByValidation || !confirmRightsCleared || submitting}
                onClick={() => void handlePublish()}
              >
                {submitting ? "发布中…" : "确认发布"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
