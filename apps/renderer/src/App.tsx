import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AstraDesktopBridge,
  HealthResponse,
  SidecarStatusSnapshot,
  SystemInfoResponse,
  WsDataImportProgressPayload,
  WsHeartbeatPayload,
} from '@trading-astra/shared-types';
import { AstraApiClient } from './api/client';
import { AstraWebSocketClient, type WsConnectionState } from './api/wsClient';
import type { LiveImportWsEvent } from './components/data/ImportWizardView';
import { Sidebar, type NavPage } from './components/Sidebar';
import { StartupScreen } from './components/StartupScreen';
import { StatusBar } from './components/StatusBar';
import { DataPage } from './pages/DataPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { SystemPage, type HeartbeatSnapshot } from './pages/SystemPage';
import { DEFAULT_DISPLAY_TIMEZONE } from './utils/timezone';

interface AppProps {
  bridge?: AstraDesktopBridge;
  initialPage?: NavPage;
}

const FALLBACK_STATUS: SidecarStatusSnapshot = {
  state: 'error',
  attempt: 0,
  maxAttempts: 3,
  message: 'Electron preload bridge is unavailable in this environment.',
};

export function App({ bridge: injectedBridge, initialPage = 'system' }: AppProps) {
  const bridge = injectedBridge ?? window.astraDesktop;

  const [sidecarStatus, setSidecarStatus] = useState<SidecarStatusSnapshot>(() =>
    bridge
      ? {
          state: 'starting',
          attempt: 0,
          maxAttempts: 3,
          message: 'Connecting to desktop shell...',
        }
      : FALLBACK_STATUS
  );
  const [hasEverConnected, setHasEverConnected] = useState(false);
  const [activePage, setActivePage] = useState<NavPage>(initialPage);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemInfoResponse | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [wsState, setWsState] = useState<WsConnectionState>('disconnected');
  const [lastHeartbeat, setLastHeartbeat] = useState<HeartbeatSnapshot | null>(null);
  const [lastPongTs, setLastPongTs] = useState<number | null>(null);
  const [lastEchoReply, setLastEchoReply] = useState<string | null>(null);
  const [displayTimezone, setDisplayTimezone] = useState<string>(DEFAULT_DISPLAY_TIMEZONE);
  const [liveImportEvent, setLiveImportEvent] = useState<LiveImportWsEvent | null>(null);

  const preferredNonUtcTzRef = useRef<string>(DEFAULT_DISPLAY_TIMEZONE);
  const wsClientRef = useRef<AstraWebSocketClient | null>(null);

  useEffect(() => {
    if (!bridge) return;

    let mounted = true;
    void bridge.getSidecarStatus().then((initial) => {
      if (!mounted) return;
      setSidecarStatus(initial);
      if (initial.state === 'ready') {
        setHasEverConnected(true);
      }
    });

    const unsubscribe = bridge.onSidecarStatus((next) => {
      if (!mounted) return;
      setSidecarStatus(next);
      if (next.state === 'ready') {
        setHasEverConnected(true);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [bridge]);

  const activeConfig = sidecarStatus.state === 'ready' ? sidecarStatus.config : undefined;

  const apiClient = useMemo(() => {
    if (!activeConfig) return null;
    return new AstraApiClient(activeConfig);
  }, [activeConfig]);

  const refreshSystemData = useCallback(async () => {
    if (!apiClient) return;
    setLoading(true);
    setApiError(null);
    try {
      const [h, info] = await Promise.all([apiClient.getHealth(), apiClient.getSystemInfo()]);
      setHealth(h);
      setSystemInfo(info);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed to load backend diagnostics.');
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    if (!apiClient) return;
    let active = true;
    void Promise.all([apiClient.getHealth(), apiClient.getSystemInfo(), apiClient.getSettings()])
      .then(([h, info, settingsRes]) => {
        if (!active) return;
        setApiError(null);
        setHealth(h);
        setSystemInfo(info);
        if (settingsRes?.display_timezone) {
          setDisplayTimezone(settingsRes.display_timezone);
          if (settingsRes.display_timezone !== 'UTC') {
            preferredNonUtcTzRef.current = settingsRes.display_timezone;
          }
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setApiError(err instanceof Error ? err.message : 'Failed to load backend diagnostics.');
      });
    return () => {
      active = false;
    };
  }, [apiClient]);

  useEffect(() => {
    if (!activeConfig) {
      wsClientRef.current?.disconnect();
      wsClientRef.current = null;
      return;
    }

    const client = new AstraWebSocketClient({
      wsUrl: activeConfig.wsUrl,
      token: activeConfig.token,
      onStateChange: (nextState) => {
        setWsState(nextState);
      },
      onMessage: (envelope) => {
        if (envelope.channel === 'system.heartbeat') {
          if (envelope.type === 'heartbeat') {
            const payload = envelope.payload as unknown as WsHeartbeatPayload;
            setLastHeartbeat({
              seq: payload.seq,
              tsUtcMs: envelope.ts,
              uptimeSeconds: payload.uptime_seconds,
            });
          } else if (envelope.type === 'pong') {
            setLastPongTs(envelope.ts);
          }
        } else if (envelope.channel === 'system.echo' && envelope.type === 'echo') {
          setLastEchoReply(JSON.stringify(envelope.payload));
        } else if (envelope.channel.startsWith('data.import.')) {
          const payload = envelope.payload as Partial<WsDataImportProgressPayload> & {
            error?: string;
            report?: Record<string, unknown>;
          };
          if (typeof payload.job_id === 'string') {
            setLiveImportEvent({
              jobId: payload.job_id,
              eventType: envelope.type,
              progress:
                typeof payload.progress === 'number'
                  ? payload.progress
                  : envelope.type === 'completed'
                    ? 1
                    : 0,
              stage: typeof payload.stage === 'string' ? payload.stage : envelope.type,
              fileName: payload.file_name,
              symbol: payload.symbol,
              rowsProcessed: payload.rows_processed,
              error: payload.error,
              report: payload.report,
            });
          }
        }
      },
    });

    wsClientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      if (wsClientRef.current === client) {
        wsClientRef.current = null;
      }
    };
  }, [activeConfig]);

  const handleRetry = useCallback(() => {
    if (!bridge) return;
    void bridge.retryBackend();
  }, [bridge]);

  const handleOpenLogs = useCallback(() => {
    if (!bridge) return;
    void bridge.openLogsFolder();
  }, [bridge]);

  const handleChangeDisplayTimezone = useCallback(
    (nextTz: string) => {
      if (nextTz !== 'UTC' && nextTz !== 'Etc/UTC') {
        preferredNonUtcTzRef.current = nextTz;
      }
      setDisplayTimezone(nextTz);
      if (apiClient) {
        void apiClient
          .setDisplayTimezone(nextTz)
          .then((updated) => {
            setDisplayTimezone(updated.display_timezone);
          })
          .catch(() => {
            // Keep optimistic UI zone if transient offline; retried on reconnect
          });
      }
    },
    [apiClient],
  );

  const handleToggleUtc = useCallback(() => {
    const isUtc = displayTimezone === 'UTC' || displayTimezone === 'Etc/UTC';
    const nextTz = isUtc ? preferredNonUtcTzRef.current : 'UTC';
    handleChangeDisplayTimezone(nextTz);
  }, [displayTimezone, handleChangeDisplayTimezone]);

  if (!hasEverConnected && sidecarStatus.state !== 'ready') {
    return (
      <StartupScreen
        status={sidecarStatus}
        onRetry={handleRetry}
        onOpenLogs={handleOpenLogs}
      />
    );
  }

  const appVersion = activeConfig?.appVersion ?? health?.app_version ?? '0.1.0';

  return (
    <div className="app-shell">
      {sidecarStatus.state === 'reconnecting' && (
        <div className="banner banner-warn" role="status">
          <span>{sidecarStatus.message}</span>
        </div>
      )}

      {sidecarStatus.state === 'error' && (
        <div className="banner banner-error" role="alert">
          <span>{sidecarStatus.message}</span>
          <div className="actions-row">
            <button type="button" className="btn btn-primary" onClick={handleRetry}>
              Retry
            </button>
            <button type="button" className="btn" onClick={handleOpenLogs}>
              Open Logs
            </button>
          </div>
        </div>
      )}

      <div className="app-body">
        <Sidebar
          activePage={activePage}
          onSelectPage={setActivePage}
          onOpenLogs={handleOpenLogs}
        />

        <main className="main-content">
          {activePage === 'system' && (
            <SystemPage
              health={health}
              systemInfo={systemInfo}
              apiError={apiError}
              loading={loading}
              wsState={wsState}
              lastHeartbeat={lastHeartbeat}
              lastPongTs={lastPongTs}
              lastEchoReply={lastEchoReply}
              displayTimezone={displayTimezone}
              onRefresh={() => void refreshSystemData()}
              onSendPing={() => wsClientRef.current?.sendPing()}
              onSendEcho={(text) =>
                wsClientRef.current?.sendEcho({ message: text })
              }
              onOpenLogs={handleOpenLogs}
            />
          )}

          {activePage === 'dashboard' && (
            <PlaceholderPage
              title="Dashboard"
              phaseLabel="Phase 5"
              summary="Replay sessions, watchlists, and recent simulation performance will live here."
            />
          )}

          {activePage === 'data' && (
            <DataPage
              apiClient={apiClient}
              bridge={bridge}
              displayTimezone={displayTimezone}
              liveImportEvent={liveImportEvent}
            />
          )}

          {activePage === 'settings' && (
            <PlaceholderPage
              title="Settings"
              phaseLabel="Phase 2+"
              summary="Theme selection (dark/light), chart appearance, and workspace preferences will live here. Display timezone is live in the status bar."
            />
          )}
        </main>
      </div>

      <StatusBar
        sidecarState={sidecarStatus.state}
        wsState={wsState}
        appVersion={appVersion}
        displayTimezone={displayTimezone}
        onChangeDisplayTimezone={handleChangeDisplayTimezone}
        onToggleUtc={handleToggleUtc}
      />
    </div>
  );
}
