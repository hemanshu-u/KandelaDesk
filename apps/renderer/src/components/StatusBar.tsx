import type { SidecarLifecycleState } from '@trading-astra/shared-types';
import type { WsConnectionState } from '../api/wsClient';
import {
  COMMON_IANA_TIMEZONES,
  getTimeZoneDisplayLabel,
} from '../utils/timezone';

interface StatusBarProps {
  sidecarState: SidecarLifecycleState;
  wsState: WsConnectionState;
  appVersion: string;
  displayTimezone: string;
  onChangeDisplayTimezone: (tz: string) => void;
  onToggleUtc: () => void;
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

export function StatusBar({
  sidecarState,
  wsState,
  appVersion,
  displayTimezone,
  onChangeDisplayTimezone,
  onToggleUtc,
}: StatusBarProps) {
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

  const zoneOptions = COMMON_IANA_TIMEZONES.includes(displayTimezone)
    ? COMMON_IANA_TIMEZONES
    : [displayTimezone, ...COMMON_IANA_TIMEZONES];

  const isUtc = displayTimezone === 'UTC' || displayTimezone === 'Etc/UTC';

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
        <div className="tz-control">
          <button
            type="button"
            className={`tz-pill ${isUtc ? 'tz-pill-utc' : ''}`}
            onClick={onToggleUtc}
            title={
              isUtc
                ? 'Switch back to local display timezone'
                : 'One-click toggle to UTC display'
            }
          >
            {getTimeZoneDisplayLabel(displayTimezone)}
          </button>
          <select
            aria-label="Display timezone"
            className="tz-select"
            value={displayTimezone}
            onChange={(e) => onChangeDisplayTimezone(e.target.value)}
          >
            {zoneOptions.map((tz) => (
              <option key={tz} value={tz}>
                {getTimeZoneDisplayLabel(tz)}
              </option>
            ))}
          </select>
        </div>
        <span className="status-item mono">v{appVersion}</span>
      </div>
    </footer>
  );
}
