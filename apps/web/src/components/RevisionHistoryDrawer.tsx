import { useCallback, useEffect, useState } from "react";
import type { StudioDraftDetail, StudioDraftRevisionDto } from "@new-novels/contracts";
import { useAppContext } from "../context/AppContext";
import { formatShortDate } from "../lib/format";
import { formatApiError, REVISION_SOURCE_LABELS } from "../lib/labels";
import { ConfirmDialog } from "./ConfirmDialog";
import { CloseIcon, HistoryIcon } from "./Icons";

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
      pushToast(`已恢复至 Rev #${restoreTarget.revisionNo}（新版本 Rev #${res.data.revisionNo}）`, "success");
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
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel" role="dialog" aria-modal="true" aria-label="修订历史与回滚">
        <header className="drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <HistoryIcon />
            <h2>修订历史</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭修订历史" onClick={onClose}>
            <CloseIcon small />
          </button>
        </header>

        <div className="drawer-content">
          {loading ? (
            <p className="muted">正在载入修订记录…</p>
          ) : revisions.length === 0 ? (
            <p className="muted">暂无修订历史记录。</p>
          ) : (
            revisions.map((rev) => {
              const isCurrent = rev.revisionNo === draft.revisionNo;
              return (
                <article key={rev.revisionId} className="scene-card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div>
                      <strong>Rev #{rev.revisionNo}</strong>{" "}
                      <span className="pill pill-slate">
                        {REVISION_SOURCE_LABELS[rev.source] ?? rev.source}
                      </span>
                    </div>
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {formatShortDate(rev.createdAt)}
                    </span>
                  </div>
                  {rev.targetNodeRef && (
                    <div className="issue-path" style={{ marginTop: 4 }}>
                      节点：{rev.targetNodeRef}
                    </div>
                  )}
                  <p style={{ margin: "6px 0 8px", fontSize: 13 }}>
                    {rev.comment || "（无修订说明）"}
                  </p>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {rev.patchOps.length} 项变更
                    </span>
                    {isCurrent ? (
                      <span className="pill pill-moss">当前版本</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRestoreTarget(rev)}
                      >
                        一键恢复此版本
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
