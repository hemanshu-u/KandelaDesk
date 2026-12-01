import { Anchor, PanelBottom } from 'lucide-react';
import type { DailyCandleAnchor, SidecarLifecycleState } from '@trading-astra/shared-types';
import type { WsConnectionState } from '../api/wsClient';
import { formatAnchorLabel } from '../chart/anchors';
import {
  COMMON_IANA_TIMEZONES,
  getTimeZoneDisplayLabel,
} from '../utils/timezone';

interface StatusBarProps {
  sidecarState: SidecarLifecycleState;
  wsState: WsConnectionState;
  appVersion: string;
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  bottomDockOpen: boolean;
  onToggleBottomDock: () => void;
  onChangeDisplayTimezone: (tz: string) => void;
  onToggleUtc: () => void;
}

function backendBadgeClass(state: SidecarLifecycleState): string {
  if (state === 'ready') return 'status-pill status-ok';
  if (state === 'error' || state === 'stopped') return 'status-pill status-error';
  return 'status-pill status-warn';
}

function wsBadgeClass(state: WsConnectionState): string {
  if (state === 'connected') return 'status-pill status-ok';
  if (state === 'disconnected') return 'status-pill status-error';
  return 'status-pill status-warn';
}

export function StatusBar({
  sidecarState,
  wsState,
  appVersion,
  displayTimezone,
  dailyCandleAnchor,
  bottomDockOpen,
  onToggleBottomDock,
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
        <button
          type="button"
          className={`status-dock-btn ${bottomDockOpen ? 'active' : ''}`}
          onClick={onToggleBottomDock}
          aria-pressed={bottomDockOpen}
          title="Toggle bottom trading panels dock (Phase 6)"
        >
          <PanelBottom size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>Trading Panel</span>
        </button>

        <span className={backendBadgeClass(sidecarState)}>
          <span className="dot" />
          <span>{backendLabel}</span>
        </span>
        <span className={wsBadgeClass(wsState)}>
          <span className="dot" />
          <span>{wsLabel}</span>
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

        <span
          className="status-item"
          title={`Daily/Weekly/Monthly candle boundary: ${dailyCandleAnchor.tz} ${dailyCandleAnchor.time}`}
        >
          <Anchor size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>Anchor: {formatAnchorLabel(dailyCandleAnchor)}</span>
        </span>

        <span className="status-item mono muted-note">v{appVersion}</span>
      </div>
    </footer>
  );
}
