import type { ToastItem } from "../context/AppContext";
import { CloseIcon } from "./Icons";

export type { ToastItem, ToastKind } from "../context/AppContext";

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-item toast-${toast.kind}`}>
          <span>{toast.message}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭提示"
            onClick={() => onDismiss(toast.id)}
          >
            <CloseIcon small />
          </button>
        </div>
      ))}
    </div>
  );
}
