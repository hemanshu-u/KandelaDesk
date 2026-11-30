import { useState } from 'react';
import type { HealthResponse, SystemInfoResponse } from '@trading-astra/shared-types';
import type { WsConnectionState } from '../api/wsClient';
import { formatUtcInTimeZone } from '../utils/timezone';

export interface HeartbeatSnapshot {
  seq: number;
  tsUtcMs: number;
  uptimeSeconds: number;
}

interface SystemPageProps {
  health: HealthResponse | null;
  systemInfo: SystemInfoResponse | null;
  apiError: string | null;
  loading: boolean;
  wsState: WsConnectionState;
  lastHeartbeat: HeartbeatSnapshot | null;
  lastPongTs: number | null;
  lastEchoReply: string | null;
  displayTimezone: string;
  onRefresh: () => void;
  onSendPing: () => void;
  onSendEcho: (text: string) => void;
  onOpenLogs: () => void;
}

export function SystemPage({
  health,
  systemInfo,
  apiError,
  loading,
  wsState,
  lastHeartbeat,
  lastPongTs,
  lastEchoReply,
  displayTimezone,
  onRefresh,
  onSendPing,
  onSendEcho,
  onOpenLogs,
}: SystemPageProps) {
  const [echoText, setEchoText] = useState('ping-from-system-ui');

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">System Diagnostics</h1>
          <p className="page-subtitle">
            Live verification of sidecar health, embedded stores, and WebSocket transport.
          </p>
        </div>

        <div className="actions-row">
          <button type="button" className="btn" onClick={onOpenLogs}>
            Open Logs Folder
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? 'Refreshing...' : 'Refresh Health'}
          </button>
        </div>
      </div>

      {apiError && (
        <div className="banner banner-error" style={{ borderRadius: 8, marginBottom: 16 }}>
          <span>API Error: {apiError}</span>
        </div>
      )}

      <div className="grid-2">
        <section className="card" aria-label="Backend Health">
          <h2 className="card-title">
            <span>Backend Health (/api/v1/health)</span>
            {health && (
              <span className={`badge ${health.status === 'ok' ? 'badge-ok' : 'badge-warn'}`}>
                <span className="dot" />
                {health.status.toUpperCase()}
              </span>
            )}
          </h2>
          {health ? (
            <dl className="kv-list">
              <dt>App Version</dt>
              <dd className="mono">{health.app_version}</dd>
              <dt>Backend Version</dt>
              <dd className="mono">{health.backend_version}</dd>
              <dt>Uptime</dt>
              <dd className="mono">{health.uptime_seconds.toFixed(1)}s</dd>
              <dt>SQLite Status</dt>
              <dd className="mono">
                {health.db_status.sqlite} (schema v{health.db_status.sqlite_schema_version})
              </dd>
              <dt>DuckDB Status</dt>
              <dd className="mono">{health.db_status.duckdb}</dd>
              <dt>Data Directory</dt>
              <dd className="mono">{health.data_dir}</dd>
            </dl>
          ) : (
            <p className="page-subtitle">Loading health status...</p>
          )}
        </section>

        <section className="card" aria-label="System Info">
          <h2 className="card-title">System Info (/api/v1/system/info)</h2>
          {systemInfo ? (
            <dl className="kv-list">
              <dt>Operating System</dt>
              <dd className="mono">
                {systemInfo.os} ({systemInfo.architecture})
              </dd>
              <dt>OS Build</dt>
              <dd className="mono">{systemInfo.os_version}</dd>
              <dt>Python Runtime</dt>
              <dd className="mono">{systemInfo.python_version}</dd>
              <dt>Sidecar PID</dt>
              <dd className="mono">{systemInfo.pid}</dd>
              <dt>Market Dir</dt>
              <dd className="mono">{systemInfo.market_dir}</dd>
              <dt>Logs Dir</dt>
              <dd className="mono">{systemInfo.logs_dir}</dd>
            </dl>
          ) : (
            <p className="page-subtitle">Loading system info...</p>
          )}
        </section>

        <section className="card" aria-label="WebSocket Live Stream">
          <h2 className="card-title">
            <span>WebSocket Pipe (/ws)</span>
            <span className={`badge ${wsState === 'connected' ? 'badge-ok' : 'badge-warn'}`}>
              <span className="dot" />
              {wsState}
            </span>
          </h2>
          <dl className="kv-list">
            <dt>Heartbeat Channel</dt>
            <dd className="mono">system.heartbeat</dd>
            <dt>Last Seq</dt>
            <dd className="mono">{lastHeartbeat ? `#${lastHeartbeat.seq}` : 'Waiting...'}</dd>
            <dt>Last Heartbeat</dt>
            <dd className="mono">
              {lastHeartbeat
                ? formatUtcInTimeZone(lastHeartbeat.tsUtcMs, displayTimezone)
                : 'Waiting...'}
            </dd>
            <dt>Last Pong</dt>
            <dd className="mono">
              {lastPongTs
                ? formatUtcInTimeZone(lastPongTs, displayTimezone)
                : 'Not pinged yet'}
            </dd>
            <dt>Last Echo Reply</dt>
            <dd className="mono">{lastEchoReply ?? 'None yet'}</dd>
          </dl>

          <div className="echo-row">
            <input
              type="text"
              className="input"
              aria-label="Echo test message"
              value={echoText}
              onChange={(e) => setEchoText(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              onClick={() => onSendEcho(echoText)}
              disabled={wsState !== 'connected'}
            >
              Send Echo
            </button>
            <button
              type="button"
              className="btn"
              onClick={onSendPing}
              disabled={wsState !== 'connected'}
            >
              Send Ping
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
