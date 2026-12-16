import { useCallback, useEffect, useState } from "react";
import type { StudioDraftDetail, StudioDraftRevisionDto } from "@new-novels/contracts";
import { useAppContext } from "../context/AppContext";
import { formatShortDate } from "../lib/format";
import { formatApiError, REVISION_SOURCE_LABELS } from "../lib/labels";
import { useOverlayLayer } from "../lib/overlay";
import { ConfirmDialog } from "./ConfirmDialog";
import { CloseIcon, HistoryIcon, RotateCcwIcon } from "./Icons";

interface RevisionHistoryDrawerProps {
  open: boolean;
  draft: StudioDraftDetail;
  onRestored: (nextDraft: StudioDraftDetail) => void;
  onClose: () => void;
}

export function RevisionHistoryDrawer({
  open,
  draft,
  onRestored,
  onClose
}: RevisionHistoryDrawerProps) {
  const { client, pushToast } = useAppContext();

  const [loading, setLoading] = useState(false);
  const [revisions, setRevisions] = useState<StudioDraftRevisionDto[]>([]);
  const [restoreTarget, setRestoreTarget] = useState<StudioDraftRevisionDto | null>(null);
  const [restoring, setRestoring] = useState(false);

  const { panelRef, backdropHandlers } = useOverlayLayer<HTMLDivElement>({
    open,
    blocked: restoring,
    onClose
  });

  const loadRevisions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await client.listStudioRevisions(draft.draftId);
      setRevisions(res.data);
    } catch (err) {
      pushToast(formatApiError(err, "加载修订历史失败"), "error");
    } finally {
      setLoading(false);
    }
  }, [client, draft.draftId, pushToast]);

  useEffect(() => {
    if (open) {
      void loadRevisions();
    } else {
      setRestoreTarget(null);
    }
  }, [open, loadRevisions, draft.revisionNo]);

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      const res = await client.restoreStudioRevision(
        draft.draftId,
        restoreTarget.revisionId,
        draft.revisionNo
      );
      onRestored(res.data);
      setRestoreTarget(null);
      pushToast(
        `已恢复至 Rev #${restoreTarget.revisionNo}（新版本 Rev #${res.data.revisionNo}）`,
        "success"
      );
    } catch (err) {
      pushToast(formatApiError(err, "恢复修订版本失败"), "error");
    } finally {
      setRestoring(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="drawer-backdrop"
      role="presentation"
      {...backdropHandlers}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label="修订历史与回滚"
      >
        <header className="drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <HistoryIcon size={16} />
            <h2>修订历史</h2>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="关闭修订历史"
            disabled={restoring}
            onClick={onClose}
          >
            <CloseIcon small />
          </button>
        </header>

        <div className="drawer-content">
          {loading ? (
            <div role="status" aria-label="正在载入修订记录">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="studio-field-card">
                  <span className="skeleton-line skeleton-line-sm" style={{ width: "44%" }} />
                  <span className="skeleton-line" style={{ width: "86%" }} />
                  <span className="skeleton-line skeleton-line-sm" style={{ width: "36%" }} />
                </div>
              ))}
            </div>
          ) : revisions.length === 0 ? (
            <p className="muted">暂无修订历史记录。</p>
          ) : (
            revisions.map((rev) => {
              const isCurrent = rev.revisionNo === draft.revisionNo;
              return (
                <article key={rev.revisionId} className="studio-field-card">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8
                    }}
                  >
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <strong className="tnum">Rev #{rev.revisionNo}</strong>
                      <span className="stamp stamp-slate">
                        {REVISION_SOURCE_LABELS[rev.source] ?? rev.source}
                      </span>
                    </div>
                    <span className="muted tnum" style={{ fontSize: 11.5 }}>
                      {formatShortDate(rev.createdAt)}
                    </span>
                  </div>
                  {rev.targetNodeRef && (
                    <div className="issue-path" style={{ marginTop: 4 }}>
                      节点：{rev.targetNodeRef}
                    </div>
                  )}
                  <p style={{ margin: "6px 0 10px", fontSize: 13, lineHeight: 1.55 }}>
                    {rev.comment || "（无修订说明）"}
                  </p>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8
                    }}
                  >
                    <span className="muted tnum" style={{ fontSize: 12 }}>
                      {rev.patchOps.length} 项变更
                    </span>
                    {isCurrent ? (
                      <span className="stamp stamp-moss">当前版本</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setRestoreTarget(rev)}
                      >
                        <RotateCcwIcon size={12} />
                        <span>一键恢复此版本</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>

      <ConfirmDialog
        open={restoreTarget !== null}
        title="恢复历史版本"
        description={
          restoreTarget
            ? `确定要将草稿内容恢复至 Rev #${restoreTarget.revisionNo} 吗？系统将生成一个新的修订记录以便随时再次回退。`
            : null
        }
        confirmLabel="确认恢复"
        variant="normal"
        busy={restoring}
        onCancel={() => setRestoreTarget(null)}
        onConfirm={handleConfirmRestore}
      />
    </div>
  );
}
