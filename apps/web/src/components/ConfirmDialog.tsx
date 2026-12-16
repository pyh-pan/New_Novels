import { useId, type ReactNode } from "react";
import { useOverlayLayer } from "../lib/overlay";
import { CloseIcon } from "./Icons";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "normal" | "danger";
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  variant = "normal",
  busy = false,
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();

  const { panelRef, backdropHandlers } = useOverlayLayer<HTMLDivElement>({
    open,
    blocked: busy,
    onClose: onCancel
  });

  if (!open) return null;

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
        aria-describedby={descId}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="关闭对话框"
            disabled={busy}
            onClick={onCancel}
          >
            <CloseIcon small />
          </button>
        </div>
        <div id={descId} className="modal-body">
          {description}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${variant === "danger" ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={() => {
              void onConfirm();
            }}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
