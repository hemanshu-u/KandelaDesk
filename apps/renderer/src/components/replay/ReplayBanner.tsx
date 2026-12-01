import type { ReplayUiNotice } from '../../replay/replayStore';

interface ReplayBannerProps {
  notice: ReplayUiNotice | null;
  onDismiss: () => void;
}

export function ReplayBanner({ notice, onDismiss }: ReplayBannerProps) {
  if (!notice) return null;
  return (
    <div className={`replay-notice-banner severity-${notice.severity}`} role="status">
      <div className="replay-notice-copy">
        <strong>{notice.title}:</strong> <span>{notice.detail}</span>
      </div>
      <button type="button" className="btn btn-compact" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
