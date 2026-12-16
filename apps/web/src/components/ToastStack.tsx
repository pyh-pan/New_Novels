import { useOptionalAppContext, type ToastItem } from "../context/AppContext";
import { CloseIcon } from "./Icons";

export type { ToastAction, ToastItem, ToastKind } from "../context/AppContext";

export interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  onPause?: (id: string) => void;
  onResume?: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss, onPause, onResume }: ToastStackProps) {
  const ctx = useOptionalAppContext();
  const handlePause = onPause ?? ctx?.pauseToast;
  const handleResume = onResume ?? ctx?.resumeToast;

  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast-item is-${toast.kind} toast-${toast.kind}`}
          onMouseEnter={() => handlePause?.(toast.id)}
          onMouseLeave={() => handleResume?.(toast.id)}
          onFocus={() => handlePause?.(toast.id)}
          onBlur={() => handleResume?.(toast.id)}
        >
          <span className="toast-message">{toast.message}</span>
          <div className="toast-actions">
            {toast.action ? (
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  toast.action?.onClick();
                  onDismiss(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              aria-label="关闭提示"
              onClick={() => onDismiss(toast.id)}
            >
              <CloseIcon small />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
