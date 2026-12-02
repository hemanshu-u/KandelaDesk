import { AlertTriangle, Check, X } from 'lucide-react';
import type { BulkConfirmRequest } from './dockUtils';

interface BulkConfirmModalProps {
  request: BulkConfirmRequest;
  busy: boolean;
  onCancel: () => void;
}

export function BulkConfirmModal({ request, busy, onCancel }: BulkConfirmModalProps) {
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={request.title}
    >
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className="modal-title-row">
            <AlertTriangle size={16} aria-hidden="true" />
            <h2>{request.title}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            onClick={onCancel}
            aria-label="Cancel confirmation"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body">
          <p className="muted-copy">{request.message}</p>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${request.danger ? 'btn-sell' : 'btn-primary'}`}
            disabled={busy}
            onClick={() => void request.onConfirm()}
          >
            <Check size={14} aria-hidden="true" />
            <span>{busy ? 'Executing...' : request.confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
