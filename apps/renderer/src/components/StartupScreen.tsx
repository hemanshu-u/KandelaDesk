import type { SidecarStatusSnapshot } from '@trading-astra/shared-types';

interface StartupScreenProps {
  status: SidecarStatusSnapshot;
  onRetry: () => void;
  onOpenLogs: () => void;
}

export function StartupScreen({ status, onRetry, onOpenLogs }: StartupScreenProps) {
  const isError = status.state === 'error';

  return (
    <div className="center-screen">
      <div className="splash-card">
        <div className="brand" style={{ padding: 0, marginBottom: 14 }}>
          <div className="brand-mark">TA</div>
          <div>
            <div className="brand-name">Trading Astra</div>
            <div className="brand-sub">Desktop Backtesting &amp; Replay Engine</div>
          </div>
        </div>

        <h1 className="page-title">
          {isError ? 'Backend Startup Failed' : 'Starting Trading Astra...'}
        </h1>
        <p className="page-subtitle">{status.message}</p>

        {!isError && (
          <div style={{ marginTop: 16 }}>
            <span className="badge badge-warn">
              <span className="dot" />
              Waiting for local engine health check
            </span>
          </div>
        )}

        {isError && status.errorDetails && (
          <pre className="error-details mono">{status.errorDetails}</pre>
        )}

        {isError && (
          <div className="actions-row" style={{ marginTop: 18 }}>
            <button type="button" className="btn btn-primary" onClick={onRetry}>
              Retry
            </button>
            <button type="button" className="btn" onClick={onOpenLogs}>
              Open Logs
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
