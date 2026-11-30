import type { SidecarLifecycleState } from '@trading-astra/shared-types';
import type { WsConnectionState } from '../api/wsClient';

interface StatusBarProps {
  sidecarState: SidecarLifecycleState;
  wsState: WsConnectionState;
  appVersion: string;
}

function backendBadgeClass(state: SidecarLifecycleState): string {
  if (state === 'ready') return 'badge badge-ok';
  if (state === 'error' || state === 'stopped') return 'badge badge-error';
  return 'badge badge-warn';
}

function wsBadgeClass(state: WsConnectionState): string {
  if (state === 'connected') return 'badge badge-ok';
  if (state === 'disconnected') return 'badge badge-error';
  return 'badge badge-warn';
}

export function StatusBar({ sidecarState, wsState, appVersion }: StatusBarProps) {
  const backendLabel =
    sidecarState === 'ready'
      ? 'Backend: Connected'
      : sidecarState === 'reconnecting'
        ? 'Backend: Reconnecting'
        : sidecarState === 'error'
          ? 'Backend: Error'
          : sidecarState === 'stopped'
            ? 'Backend: Stopped'
            : 'Backend: Starting';

  const wsLabel =
    wsState === 'connected'
      ? 'WebSocket: Connected'
      : wsState === 'reconnecting'
        ? 'WebSocket: Reconnecting'
        : wsState === 'connecting'
          ? 'WebSocket: Connecting'
          : 'WebSocket: Disconnected';

  return (
    <footer className="status-bar" aria-label="Application status">
      <div className="status-group">
        <span className={backendBadgeClass(sidecarState)}>
          <span className="dot" />
          {backendLabel}
        </span>
        <span className={wsBadgeClass(wsState)}>
          <span className="dot" />
          {wsLabel}
        </span>
      </div>

      <div className="status-group">
        <span className="status-item mono">v{appVersion}</span>
      </div>
    </footer>
  );
}
