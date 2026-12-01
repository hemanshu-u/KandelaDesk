import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { deduplicateToasts, type ToastItem } from './toastUtils';

const DEFAULT_DISMISS_MS = 4500;

interface ToastCardProps {
  toast: ToastItem;
}

function ToastCard({ toast }: ToastCardProps) {
  const [hovered, setHovered] = useState(false);
  const onDismissRef = useRef(toast.onDismiss);

  useEffect(() => {
    onDismissRef.current = toast.onDismiss;
  }, [toast.onDismiss]);

  useEffect(() => {
    const duration = toast.autoDismissMs ?? DEFAULT_DISMISS_MS;
    if (duration <= 0 || hovered) return undefined;
    const timer = window.setTimeout(() => {
      onDismissRef.current();
    }, duration);
    return () => {
      window.clearTimeout(timer);
    };
  }, [toast.id, toast.dedupeKey, toast.autoDismissMs, hovered]);

  const Icon =
    toast.severity === 'error' ? XCircle : toast.severity === 'warn' ? AlertTriangle : Info;

  return (
    <div
      className={`toast-card severity-${toast.severity}`}
      role="status"
      aria-live={toast.severity === 'error' ? 'assertive' : 'polite'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
    >
      <div className="toast-icon">
        <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
      </div>
      <div className="toast-body">
        <div className="toast-title">{toast.title}</div>
        <div className="toast-detail">{toast.detail}</div>
        {toast.actionLabel && toast.onAction && (
          <div className="toast-actions">
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={toast.onAction}
            >
              {toast.actionLabel}
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className="icon-btn toast-close"
        onClick={toast.onDismiss}
        aria-label={`Dismiss ${toast.title}`}
        title="Dismiss notification"
      >
        <X size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}

interface ToastContainerProps {
  toasts: readonly ToastItem[];
}

export function ToastContainer({ toasts }: ToastContainerProps) {
  const visible = deduplicateToasts(toasts);
  if (visible.length === 0) return null;

  return (
    <div
      className="toast-stack"
      data-slot="toast-stack"
      aria-label="Chart notifications"
    >
      {visible.map((toast) => (
        <ToastCard key={toast.dedupeKey} toast={toast} />
      ))}
    </div>
  );
}
