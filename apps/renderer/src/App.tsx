import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BRAND_RELEASES_URL,
  BRAND_VERSION,
  type CrashRecoveryStatus,
  type KandelaDesktopBridge,
  type DailyCandleAnchor,
  type HealthResponse,
  type SessionDuplicateRequest,
  type SessionOpenResponse,
  type SessionRecord,
  type SessionValidationWarningSchema,
  type SettingsSectionId,
  type SidecarStatusSnapshot,
  type SystemInfoResponse,
  type Timeframe,
  type TradingSettingsSchema,
  type UpdateDailyCandleAnchorRequest,
  type UpdateTradingSettingsRequest,
  type UpdateWorkspacePreferencesRequest,
  type WorkspacePreferencesSchema,
  type WsDataImportProgressPayload,
  type WsEnvelope,
  type WsHeartbeatPayload,
} from '@kandeladesk/shared-types';
import { KandelaApiClient, KandelaApiError } from './api/client';
import { KandelaWebSocketClient, type WsConnectionState } from './api/wsClient';
import { ToastContainer } from './components/common/ToastContainer';
import type { ToastItem } from './components/common/toastUtils';
import type { LiveImportWsEvent } from './components/data/ImportWizardView';
import { Sidebar, type NavPage } from './components/Sidebar';
import { StartupScreen } from './components/StartupScreen';
import {
  AboutLicensesModal,
  HelpMenuPopover,
  ShortcutsCheatSheetModal,
} from './components/help/HelpModals';
import { DuplicateSessionModal } from './components/sessions/SessionDialogs';
import { StatusBar } from './components/StatusBar';
import { TitleBar } from './components/TitleBar';
import { ChartPage } from './pages/ChartPage';
import { DashboardPage } from './pages/DashboardPage';
import { SettingsPage } from './pages/SettingsPage';
import type { HeartbeatSnapshot } from './pages/SystemPage';

const DataPage = lazy(() =>
  import('./pages/DataPage').then((m) => ({ default: m.DataPage })),
);
const SystemPage = lazy(() =>
  import('./pages/SystemPage').then((m) => ({ default: m.SystemPage })),
);
const SessionResultsView = lazy(() =>
  import('./components/analytics/SessionResultsView').then((m) => ({
    default: m.SessionResultsView,
  })),
);
const CompareSessionsView = lazy(() =>
  import('./components/analytics/CompareSessionsView').then((m) => ({
    default: m.CompareSessionsView,
  })),
);
const OnboardingTourModal = lazy(() =>
  import('./components/help/OnboardingTourModal').then((m) => ({
    default: m.OnboardingTourModal,
  })),
);
import { DEFAULT_TRADING_SETTINGS } from './trading/tradingStore';
import {
  LAYOUT_PREFS_STORAGE_KEY,
  loadLayoutPrefs,
  saveLayoutPrefs,
  togglePinnedTimeframe,
  type BottomDockTab,
  type UiLayoutPrefs,
} from './utils/layoutPrefs';
import {
  DEFAULT_WORKSPACE_PREFERENCES,
  layoutPrefsFromWorkspace,
  migrateAndSyncWorkspacePrefs,
} from './utils/settingsMigration';
import { DEFAULT_DISPLAY_TIMEZONE } from './utils/timezone';

const DEFAULT_DAILY_ANCHOR: DailyCandleAnchor = { tz: 'America/New_York', time: '17:00' };

function normalizeAnchorSetting(raw: unknown): DailyCandleAnchor {
  if (raw && typeof raw === 'object' && 'tz' in raw && 'time' in raw) {
    const obj = raw as { tz?: unknown; time?: unknown };
    if (typeof obj.tz === 'string' && typeof obj.time === 'string') {
      return { tz: obj.tz, time: obj.time };
    }
  }
  if (typeof raw === 'string' && /^\d{2}:\d{2}$/.test(raw.trim())) {
    return { tz: 'UTC', time: raw.trim() };
  }
  return DEFAULT_DAILY_ANCHOR;
}

interface AppProps {
  bridge?: KandelaDesktopBridge;
  initialPage?: NavPage;
}

const FALLBACK_STATUS: SidecarStatusSnapshot = {
  state: 'error',
  attempt: 0,
  maxAttempts: 3,
  message: 'Electron preload bridge is unavailable in this environment.',
};

export function App({ bridge: injectedBridge, initialPage = 'system' }: AppProps) {
  const bridge = injectedBridge ?? window.kandelaDesktop;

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
  const [dailyCandleAnchor, setDailyCandleAnchor] =
    useState<DailyCandleAnchor>(DEFAULT_DAILY_ANCHOR);
  const [uiTheme, setUiTheme] = useState<'dark' | 'light'>('dark');
  const [tradingSettings, setTradingSettings] = useState<TradingSettingsSchema>(() => ({
    ...DEFAULT_TRADING_SETTINGS,
  }));
  const [liveImportEvent, setLiveImportEvent] = useState<LiveImportWsEvent | null>(null);
  const [layoutPrefs, setLayoutPrefs] = useState<UiLayoutPrefs>(() => loadLayoutPrefs());
  const [sessionWatchlistOpen, setSessionWatchlistOpen] = useState(false);
  const [workspacePrefs, setWorkspacePrefs] = useState<WorkspacePreferencesSchema>(
    DEFAULT_WORKSPACE_PREFERENCES,
  );
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [aboutModalOpen, setAboutModalOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const tourAutoShownRef = useRef(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSessionOpenData, setActiveSessionOpenData] = useState<SessionOpenResponse | null>(
    null,
  );
  const [resultsSessionId, setResultsSessionId] = useState<string | null>(null);
  const [compareState, setCompareState] = useState<{
    sessionIds?: string[];
    strategyName?: string | null;
  } | null>(null);
  const [dupTarget, setDupTarget] = useState<SessionRecord | null>(null);
  const [dupBusy, setDupBusy] = useState(false);
  const [dupError, setDupError] = useState<string | null>(null);
  const [appToasts, setAppToasts] = useState<ToastItem[]>([]);
  const [recoveryStatus, setRecoveryStatus] = useState<CrashRecoveryStatus | null>(null);
  const [settingsInitialCategory, setSettingsInitialCategory] = useState<
    SettingsSectionId | 'all'
  >('all');
  const [settingsMountKey, setSettingsMountKey] = useState(0);
  const recoveryResumeAttemptedRef = useRef(false);

  const pushAppToast = useCallback(
    (variant: 'info' | 'warning' | 'error', title: string, detail = '') => {
      const id = `app-toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const severity = variant === 'warning' ? 'warn' : variant;
      setAppToasts((prev) => [
        ...prev,
        {
          id,
          dedupeKey: `${severity}:${title}:${detail}`,
          severity,
          title,
          detail,
          onDismiss: () => {
            setAppToasts((curr) => curr.filter((t) => t.id !== id));
          },
        },
      ]);
    },
    [],
  );

  const handleDismissAppToast = useCallback((toastId: string) => {
    setAppToasts((curr) => curr.filter((t) => t.id !== toastId));
  }, []);

  const handleReturnToDashboard = useCallback(() => {
    setActiveSessionOpenData(null);
    setActiveSessionId(null);
    setActivePage('dashboard');
  }, []);

  const handleOpenSessionResults = useCallback((sid: string) => {
    setActiveSessionOpenData(null);
    setCompareState(null);
    setResultsSessionId(sid);
    setActivePage('dashboard');
  }, []);

  const handleOpenCompare = useCallback(
    (sessionIds?: string[], strategyName?: string | null) => {
      setActiveSessionOpenData(null);
      setResultsSessionId(null);
      setCompareState({ sessionIds, strategyName: strategyName ?? null });
      setActivePage('dashboard');
    },
    [],
  );

  const handleSessionOpened = useCallback(
    (openRes: SessionOpenResponse, warnings: SessionValidationWarningSchema[]) => {
      setResultsSessionId(null);
      setCompareState(null);
      setActiveSessionOpenData(openRes);
      setActiveSessionId(openRes.session.id);
      setActivePage('dashboard');
      if (openRes.read_only) {
        pushAppToast(
          'info',
          'Read-Only Session Opened',
          `"${openRes.session.name}" is ended — scrubbing enabled, new trades disabled.`,
        );
      } else {
        pushAppToast(
          'info',
          'Session started',
          `"${openRes.session.name}" (${openRes.session.symbol}) ready in Backtest Workspace.`,
        );
      }
      for (const w of [...warnings, ...(openRes.warnings ?? [])]) {
        pushAppToast('warning', w.code, w.message);
      }
    },
    [pushAppToast],
  );

  const updateLayoutPrefs = useCallback(
    (updater: (prev: UiLayoutPrefs) => UiLayoutPrefs) => {
      setLayoutPrefs((prev) => {
        const next = updater(prev);
        saveLayoutPrefs(next);
        return next;
      });
    },
    [],
  );

  const handleToggleRail = useCallback(() => {
    updateLayoutPrefs((prev) => ({ ...prev, railExpanded: !prev.railExpanded }));
  }, [updateLayoutPrefs]);

  const handleToggleBottomDock = useCallback(() => {
    updateLayoutPrefs((prev) => ({ ...prev, bottomDockOpen: !prev.bottomDockOpen }));
  }, [updateLayoutPrefs]);

  const handleSelectBottomDockTab = useCallback(
    (tab: BottomDockTab) => {
      updateLayoutPrefs((prev) => ({ ...prev, bottomDockTab: tab, bottomDockOpen: true }));
    },
    [updateLayoutPrefs],
  );

  const handleCloseBottomDock = useCallback(() => {
    updateLayoutPrefs((prev) => ({ ...prev, bottomDockOpen: false }));
  }, [updateLayoutPrefs]);

  const handleResizeBottomDock = useCallback(
    (heightPx: number) => {
      updateLayoutPrefs((prev) => ({
        ...prev,
        bottomDockHeight: Math.max(150, Math.min(540, Math.round(heightPx))),
      }));
    },
    [updateLayoutPrefs],
  );

  const handleToggleTradePanel = useCallback(() => {
    updateLayoutPrefs((prev) => ({ ...prev, tradePanelOpen: !prev.tradePanelOpen }));
  }, [updateLayoutPrefs]);

  const handleToggleWatchlist = useCallback(() => {
    updateLayoutPrefs((prev) => ({ ...prev, watchlistOpen: !prev.watchlistOpen }));
  }, [updateLayoutPrefs]);

  const handleSetTradePanelOpen = useCallback(
    (open: boolean) => {
      updateLayoutPrefs((prev) => ({ ...prev, tradePanelOpen: open }));
    },
    [updateLayoutPrefs],
  );

  const handleResizeTradePanel = useCallback(
    (widthPx: number) => {
      updateLayoutPrefs((prev) => ({
        ...prev,
        tradePanelWidth: Math.max(280, Math.min(420, Math.round(widthPx))),
      }));
    },
    [updateLayoutPrefs],
  );

  const handleResizeColumn = useCallback(
    (tableKey: string, columnKey: string, widthPx: number) => {
      updateLayoutPrefs((prev) => ({
        ...prev,
        columnWidths: {
          ...prev.columnWidths,
          [tableKey]: {
            ...(prev.columnWidths[tableKey] ?? {}),
            [columnKey]: widthPx,
          },
        },
      }));
    },
    [updateLayoutPrefs],
  );

  const handleChangeVisibleColumns = useCallback(
    (cols: string[] | null) => {
      updateLayoutPrefs((prev) => ({ ...prev, historyVisibleColumns: cols }));
    },
    [updateLayoutPrefs],
  );

  const handleTogglePinTimeframe = useCallback(
    (tf: Timeframe) => {
      updateLayoutPrefs((prev) => ({
        ...prev,
        pinnedTimeframes: togglePinnedTimeframe(prev.pinnedTimeframes, tf),
      }));
    },
    [updateLayoutPrefs],
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', uiTheme);
    void bridge?.setWindowTheme?.(uiTheme);
  }, [bridge, uiTheme]);

  const preferredNonUtcTzRef = useRef<string>(DEFAULT_DISPLAY_TIMEZONE);
  const wsClientRef = useRef<KandelaWebSocketClient | null>(null);
  const wsListenersRef = useRef<Set<(envelope: WsEnvelope) => void>>(new Set());

  const subscribeWsMessage = useCallback((listener: (envelope: WsEnvelope) => void) => {
    wsListenersRef.current.add(listener);
    return () => {
      wsListenersRef.current.delete(listener);
    };
  }, []);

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
    return new KandelaApiClient(activeConfig);
  }, [activeConfig]);

  const handleSelectPage = useCallback(
    (page: NavPage) => {
      if (page === 'settings') {
        setSettingsInitialCategory('all');
        setSettingsMountKey((k) => k + 1);
      }
      if (page === 'dashboard') {
        const fromAnalytics = resultsSessionId !== null || compareState !== null;
        setResultsSessionId(null);
        setCompareState(null);
        if (!fromAnalytics && activeSessionId && apiClient) {
          setActivePage('dashboard');
          void apiClient
            .openSession(activeSessionId)
            .then((res) => {
              setActiveSessionOpenData(res);
            })
            .catch((err: unknown) => {
              if (err instanceof KandelaApiError && err.status === 404) {
                setActiveSessionId(null);
                setActiveSessionOpenData(null);
              }
            });
          return;
        }
      }
      setActivePage(page);
    },
    [activeSessionId, apiClient, compareState, resultsSessionId],
  );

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

  const activeSessionIdRef = useRef<string | null>(null);
  const activeSessionOpenDataRef = useRef<SessionOpenResponse | null>(null);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    activeSessionOpenDataRef.current = activeSessionOpenData;
  }, [activeSessionOpenData]);

  useEffect(() => {
    if (!apiClient || !health || activePage !== 'dashboard') return;
    const id = window.setTimeout(() => {
      void import('./pages/ChartPage');
    }, 250);
    return () => window.clearTimeout(id);
  }, [apiClient, health, activePage]);

  useEffect(() => {
    if (!apiClient) return;
    let active = true;
    void apiClient
      .getSystemInfo()
      .then((info) => {
        if (active) setSystemInfo(info);
      })
      .catch(() => undefined);

    void Promise.all([
      apiClient.getHealth(),
      apiClient.getSettings(),
      apiClient.getActiveSession().catch(() => null),
    ])
      .then(async ([h, initialSettingsRes, activeRes]) => {
        if (!active) return;
        let settingsRes = initialSettingsRes;
        if (settingsRes && typeof apiClient.updateWorkspacePreferences === 'function') {
          try {
            settingsRes = await migrateAndSyncWorkspacePrefs(apiClient, settingsRes);
          } catch {
            // Keep existing settings if workspace sync transiently failed
          }
        }
        if (!active) return;
        setApiError(null);
        setHealth(h);
        if (settingsRes?.display_timezone) {
          setDisplayTimezone(settingsRes.display_timezone);
          if (settingsRes.display_timezone !== 'UTC') {
            preferredNonUtcTzRef.current = settingsRes.display_timezone;
          }
        }
        if (settingsRes?.daily_candle_anchor !== undefined) {
          setDailyCandleAnchor(normalizeAnchorSetting(settingsRes.daily_candle_anchor));
        }
        if (settingsRes?.ui_theme === 'light' || settingsRes?.ui_theme === 'dark') {
          setUiTheme(settingsRes.ui_theme);
        }
        if (settingsRes?.workspace) {
          setWorkspacePrefs(settingsRes.workspace);
          updateLayoutPrefs((prev) => layoutPrefsFromWorkspace(settingsRes.workspace, prev));
          if (!settingsRes.workspace.tour_completed && !tourAutoShownRef.current) {
            tourAutoShownRef.current = true;
            setTourOpen(true);
          }
        }
        if (settingsRes?.trading) {
          setTradingSettings(settingsRes.trading);
          const hasSavedLayout =
            (settingsRes.workspace && settingsRes.workspace.local_storage_migrated) ||
            (typeof window !== 'undefined' &&
              Boolean(window.localStorage?.getItem(LAYOUT_PREFS_STORAGE_KEY)));
          if (!hasSavedLayout) {
            updateLayoutPrefs((prev) => ({
              ...prev,
              tradePanelOpen: settingsRes.trading?.default_trade_panel_open ?? prev.tradePanelOpen,
              bottomDockOpen: settingsRes.trading?.default_bottom_dock_open ?? prev.bottomDockOpen,
            }));
          }
        }
        if (!active || !activeRes) return;
        const wasConnected = hasConnectedOnceRef.current;
        hasConnectedOnceRef.current = true;
        const openSnap = activeSessionOpenDataRef.current;
        if (activeRes.active && activeRes.session) {
          setActiveSessionId(activeRes.session.id);
          if (
            openSnap &&
            openSnap.session.id === activeRes.session.id &&
            activeRes.replay_id &&
            openSnap.replay_state.state.replay_id !== activeRes.replay_id
          ) {
            try {
              const reopened = await apiClient.openSession(activeRes.session.id);
              if (!active) return;
              setActiveSessionOpenData(reopened);
              setActiveSessionId(
                reopened.session.status === 'ended' ? null : reopened.session.id,
              );
              if (wasConnected) {
                pushAppToast('info', 'Backend Reconnected', `Resumed "${reopened.session.name}" cleanly.`);
              }
            } catch {
              // ChartPage onSessionNotFound recovery handles any remaining stale id
            }
          }
          return;
        }
        if (openSnap) {
          try {
            const reopened = await apiClient.openSession(openSnap.session.id);
            if (!active) return;
            setActiveSessionOpenData(reopened);
            setActiveSessionId(
              reopened.session.status === 'ended' ? null : reopened.session.id,
            );
            if (wasConnected) {
              pushAppToast('info', 'Backend Reconnected', `Resumed "${reopened.session.name}" cleanly.`);
            }
          } catch (err: unknown) {
            if (!active) return;
            if (err instanceof KandelaApiError && err.status === 404) {
              setActiveSessionId(null);
              setActiveSessionOpenData(null);
            }
          }
          return;
        }
        if (wasConnected && activeSessionIdRef.current) {
          try {
            const reopened = await apiClient.openSession(activeSessionIdRef.current);
            if (!active) return;
            setActiveSessionId(
              reopened.session.status === 'ended' ? null : reopened.session.id,
            );
          } catch (err: unknown) {
            if (!active) return;
            if (err instanceof KandelaApiError && err.status === 404) {
              setActiveSessionId(null);
            }
          }
          return;
        }
        if (!recoveryResumeAttemptedRef.current && bridge?.getRecoveryStatus) {
          recoveryResumeAttemptedRef.current = true;
          try {
            const recStatus = await bridge.getRecoveryStatus();
            if (!active) return;
            if (recStatus.unexpectedExit) {
              setRecoveryStatus(recStatus);
              const listed = await apiClient.listSessions({
                sortBy: 'last_opened',
                sortDesc: true,
                limit: 10,
              });
              if (!active) return;
              const lastActive = (listed.items ?? []).find(
                (item) => item.status === 'active' || item.status === 'paused',
              );
              if (lastActive) {
                const reopened = await apiClient.openSession(lastActive.id);
                if (!active) return;
                setActiveSessionOpenData(reopened);
                setActiveSessionId(reopened.session.id);
                setActivePage('dashboard');
                pushAppToast(
                  'info',
                  'Recovered Last Session',
                  `Automatically resumed "${reopened.session.name}" from autosave after unexpected exit.`,
                );
                return;
              }
            }
          } catch {
            // Fall through cleanly to normal dashboard state
          }
        }
        setActiveSessionId(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setApiError(err instanceof Error ? err.message : 'Failed to load backend diagnostics.');
      });
    return () => {
      active = false;
    };
  }, [apiClient, bridge, updateLayoutPrefs, pushAppToast]);

  useEffect(() => {
    if (!activeConfig) {
      wsClientRef.current?.disconnect();
      wsClientRef.current = null;
      return;
    }

    const client = new KandelaWebSocketClient({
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
        for (const listener of wsListenersRef.current) {
          listener(envelope);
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

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      if (bridge?.openExternalUrl) {
        void bridge.openExternalUrl(url).then((res) => {
          if (!res.ok && res.error) {
            pushAppToast('error', 'Could not open link', res.error);
          }
        });
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    [bridge, pushAppToast],
  );

  const handleCheckUpdates = useCallback(() => {
    handleOpenExternalUrl(BRAND_RELEASES_URL);
  }, [handleOpenExternalUrl]);

  const handleOpenBundledDoc = useCallback(
    (docName: 'LICENSE' | 'THIRD_PARTY_LICENSES.md') => {
      if (bridge?.openBundledDoc) {
        void bridge.openBundledDoc(docName).then((res) => {
          if (!res.ok && res.error) {
            pushAppToast('error', `Could not open ${docName}`, res.error);
          }
        });
      } else {
        pushAppToast('info', docName, `See ${docName} in the KandelaDesk installation directory.`);
      }
    },
    [bridge, pushAppToast],
  );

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

  const handleChangeUiTheme = useCallback(
    (nextTheme: 'dark' | 'light') => {
      setUiTheme(nextTheme);
      if (apiClient) {
        void apiClient
          .setUiTheme(nextTheme)
          .then((updated) => {
            if (updated.ui_theme === 'light' || updated.ui_theme === 'dark') {
              setUiTheme(updated.ui_theme);
            }
          })
          .catch(() => {
            // Keep optimistic UI theme
          });
      }
    },
    [apiClient],
  );

  const handleToggleTheme = useCallback(() => {
    handleChangeUiTheme(uiTheme === 'dark' ? 'light' : 'dark');
  }, [uiTheme, handleChangeUiTheme]);

  const handleChangeDailyAnchor = useCallback(
    async (payload: UpdateDailyCandleAnchorRequest) => {
      if (!apiClient) return;
      const updated = await apiClient.setDailyCandleAnchor(payload);
      setDailyCandleAnchor(normalizeAnchorSetting(updated.daily_candle_anchor));
    },
    [apiClient],
  );

  const handleUpdateTradingSettings = useCallback(
    async (payload: UpdateTradingSettingsRequest) => {
      if (!apiClient) return;
      const updated = await apiClient.updateTradingSettings(payload);
      if (updated.trading) {
        setTradingSettings(updated.trading);
      }
      if (
        (payload.default_trade_panel_open !== undefined &&
          payload.default_trade_panel_open !== null) ||
        (payload.default_bottom_dock_open !== undefined &&
          payload.default_bottom_dock_open !== null)
      ) {
        updateLayoutPrefs((prev) => ({
          ...prev,
          tradePanelOpen:
            payload.default_trade_panel_open !== undefined &&
            payload.default_trade_panel_open !== null
              ? payload.default_trade_panel_open
              : prev.tradePanelOpen,
          bottomDockOpen:
            payload.default_bottom_dock_open !== undefined &&
            payload.default_bottom_dock_open !== null
              ? payload.default_bottom_dock_open
              : prev.bottomDockOpen,
        }));
      }
    },
    [apiClient, updateLayoutPrefs],
  );

  const handleSetOneClickTrading = useCallback(
    async (oneClick: boolean) => {
      await handleUpdateTradingSettings({
        one_click_trading: oneClick,
        confirm_order_ticket: !oneClick,
      });
    },
    [handleUpdateTradingSettings],
  );

  const handleUpdateWorkspacePrefs = useCallback(
    async (payload: UpdateWorkspacePreferencesRequest) => {
      setWorkspacePrefs((prev) => ({
        ...prev,
        ...(payload as Partial<WorkspacePreferencesSchema>),
      }));
      if (!apiClient || typeof apiClient.updateWorkspacePreferences !== 'function') return;
      const updated = await apiClient.updateWorkspacePreferences(payload);
      if (updated.workspace) {
        setWorkspacePrefs(updated.workspace);
      }
    },
    [apiClient],
  );

  const handleResetSettingsSection = useCallback(
    async (section: SettingsSectionId) => {
      if (!apiClient || typeof apiClient.resetSettingsSection !== 'function') return;
      const updated = await apiClient.resetSettingsSection(section);
      if (updated.display_timezone) setDisplayTimezone(updated.display_timezone);
      if (updated.daily_candle_anchor) {
        setDailyCandleAnchor(normalizeAnchorSetting(updated.daily_candle_anchor));
      }
      if (updated.ui_theme === 'light' || updated.ui_theme === 'dark') {
        setUiTheme(updated.ui_theme);
      }
      if (updated.trading) setTradingSettings(updated.trading);
      if (updated.workspace) {
        setWorkspacePrefs(updated.workspace);
        updateLayoutPrefs((prev) => layoutPrefsFromWorkspace(updated.workspace, prev));
      }
    },
    [apiClient, updateLayoutPrefs],
  );

  const handleOpenSessionById = useCallback(
    async (sid: string) => {
      if (!apiClient) return;
      try {
        const openRes = await apiClient.openSession(sid);
        handleSessionOpened(openRes, openRes.warnings ?? []);
      } catch (err) {
        pushAppToast(
          'error',
          'Unable to open session chart',
          err instanceof Error ? err.message : undefined,
        );
      }
    },
    [apiClient, handleSessionOpened, pushAppToast],
  );

  const handleConfirmDuplicate = useCallback(
    async (payload: SessionDuplicateRequest) => {
      if (!apiClient || !dupTarget) return;
      setDupBusy(true);
      setDupError(null);
      try {
        const created = await apiClient.duplicateSession(dupTarget.id, payload);
        setDupTarget(null);
        const openRes = await apiClient.openSession(created.session.id);
        handleSessionOpened(openRes, openRes.warnings ?? []);
      } catch (err) {
        setDupError(err instanceof Error ? err.message : 'Unable to duplicate session.');
      } finally {
        setDupBusy(false);
      }
    },
    [apiClient, dupTarget, handleSessionOpened],
  );

  if (!hasEverConnected && sidecarStatus.state !== 'ready') {
    return (
      <div className="app-shell">
        <TitleBar
          uiTheme={uiTheme}
          contextLabel="Starting"
          onToggleTheme={handleToggleTheme}
        />
        <StartupScreen
          status={sidecarStatus}
          onRetry={handleRetry}
          onOpenLogs={handleOpenLogs}
        />
      </div>
    );
  }

  const appVersion = activeConfig?.appVersion ?? health?.app_version ?? BRAND_VERSION;
  const sessionWorkspaceActive =
    activePage === 'dashboard' &&
    activeSessionOpenData !== null &&
    !resultsSessionId &&
    !compareState;
  const showFullBleedChart = activePage === 'chart' || sessionWorkspaceActive;
  const titleContextLabel = sessionWorkspaceActive
    ? `${activeSessionOpenData.session.name} · ${activeSessionOpenData.session.symbol}`
    : resultsSessionId
      ? 'Session Results'
      : compareState
        ? 'Compare Sessions'
        : activePage === 'chart'
          ? 'Chart Workspace'
          : activePage === 'dashboard'
            ? 'Backtest Sessions'
            : activePage === 'data'
              ? 'Data Library'
              : activePage === 'settings'
                ? 'Settings'
                : 'System Diagnostics';

  return (
    <div className="app-shell">
      <TitleBar
        uiTheme={uiTheme}
        contextLabel={titleContextLabel}
        onToggleTheme={handleToggleTheme}
      />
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

      {recoveryStatus?.unexpectedExit && (
        <div className="banner banner-warn" role="alert" data-testid="crash-recovery-banner">
          <span>
            KandelaDesk exited unexpectedly during the previous run. Your autosaved data is intact
            and the last active session was resumed if available.
          </span>
          <div className="actions-row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="recovery-open-logs-btn"
              onClick={handleOpenLogs}
            >
              Open logs
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="recovery-open-health-btn"
              onClick={() => {
                setSettingsInitialCategory('advanced');
                setSettingsMountKey((k) => k + 1);
                setActivePage('settings');
              }}
            >
              Health Diagnostics
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="recovery-dismiss-btn"
              onClick={() => {
                setRecoveryStatus(null);
                void bridge?.dismissRecoveryBanner?.();
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="app-body">
        <Sidebar
          activePage={activePage}
          expanded={layoutPrefs.railExpanded}
          helpOpen={helpMenuOpen}
          onToggleExpand={handleToggleRail}
          onSelectPage={handleSelectPage}
          onOpenHelp={() => setHelpMenuOpen((v) => !v)}
          onOpenLogs={handleOpenLogs}
        />

        <main className={`main-content ${showFullBleedChart ? 'main-content-chart' : ''}`}>
          <Suspense fallback={<div className="empty-state">Loading workspace...</div>}>
          {activePage === 'chart' && (
            <ChartPage
              key="explorer"
              apiClient={apiClient}
              bridge={bridge}
              displayTimezone={displayTimezone}
              dailyCandleAnchor={dailyCandleAnchor}
              uiTheme={uiTheme}
              wsState={wsState}
              pinnedTimeframes={layoutPrefs.pinnedTimeframes}
              bottomDockOpen={layoutPrefs.bottomDockOpen}
              bottomDockTab={layoutPrefs.bottomDockTab}
              bottomDockHeight={layoutPrefs.bottomDockHeight}
              tradePanelOpen={layoutPrefs.tradePanelOpen}
              tradePanelWidth={layoutPrefs.tradePanelWidth}
              watchlistOpen={layoutPrefs.watchlistOpen}
              onToggleWatchlist={handleToggleWatchlist}
              columnWidths={layoutPrefs.columnWidths}
              historyVisibleColumns={layoutPrefs.historyVisibleColumns}
              tradingSettings={tradingSettings}
              showEmptyStateHints={workspacePrefs.show_empty_state_hints ?? true}
              onOpenData={() => handleSelectPage('data')}
              onLaunchTour={() => setTourOpen(true)}
              initialSessionOpenData={null}
              pendingSessionToasts={appToasts}
              onDismissPendingToast={handleDismissAppToast}
              onReturnToDashboard={() => handleSelectPage('dashboard')}
              onOpenSettings={() => handleSelectPage('settings')}
              onTogglePinTimeframe={handleTogglePinTimeframe}
              onSelectDockTab={handleSelectBottomDockTab}
              onToggleBottomDock={handleToggleBottomDock}
              onCloseDock={handleCloseBottomDock}
              onResizeBottomDock={handleResizeBottomDock}
              onToggleTradePanel={handleToggleTradePanel}
              onSetTradePanelOpen={handleSetTradePanelOpen}
              onResizeTradePanel={handleResizeTradePanel}
              onResizeColumn={handleResizeColumn}
              onChangeVisibleColumns={handleChangeVisibleColumns}
              onUpdateOneClickTrading={handleSetOneClickTrading}
              onUpdateTradingSettings={handleUpdateTradingSettings}
              onSubscribeWs={subscribeWsMessage}
              onChangeAnchor={handleChangeDailyAnchor}
              onChangeDisplayTimezone={handleChangeDisplayTimezone}
              onToggleUtc={handleToggleUtc}
              onToggleTheme={handleToggleTheme}
            />
          )}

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

          {activePage === 'dashboard' && activeSessionOpenData && (
            <ChartPage
              key={`session-${activeSessionOpenData.session.id}`}
              apiClient={apiClient}
              bridge={bridge}
              displayTimezone={displayTimezone}
              dailyCandleAnchor={dailyCandleAnchor}
              uiTheme={uiTheme}
              wsState={wsState}
              pinnedTimeframes={layoutPrefs.pinnedTimeframes}
              bottomDockOpen={layoutPrefs.bottomDockOpen}
              bottomDockTab={layoutPrefs.bottomDockTab}
              bottomDockHeight={layoutPrefs.bottomDockHeight}
              tradePanelOpen={layoutPrefs.tradePanelOpen}
              tradePanelWidth={layoutPrefs.tradePanelWidth}
              watchlistOpen={sessionWatchlistOpen}
              onToggleWatchlist={() => setSessionWatchlistOpen((v) => !v)}
              columnWidths={layoutPrefs.columnWidths}
              historyVisibleColumns={layoutPrefs.historyVisibleColumns}
              tradingSettings={tradingSettings}
              initialSessionOpenData={activeSessionOpenData}
              pendingSessionToasts={appToasts}
              onDismissPendingToast={handleDismissAppToast}
              onSessionUpdated={(updated) =>
                setActiveSessionId(updated.status === 'ended' ? null : updated.id)
              }
              onSessionReopened={(reopened) => {
                setActiveSessionOpenData(reopened);
                setActiveSessionId(
                  reopened.session.status === 'ended' ? null : reopened.session.id,
                );
              }}
              onReturnToDashboard={handleReturnToDashboard}
              onOpenSessionResults={handleOpenSessionResults}
              onOpenSettings={() => handleSelectPage('settings')}
              onTogglePinTimeframe={handleTogglePinTimeframe}
              onSelectDockTab={handleSelectBottomDockTab}
              onToggleBottomDock={handleToggleBottomDock}
              onCloseDock={handleCloseBottomDock}
              onResizeBottomDock={handleResizeBottomDock}
              onToggleTradePanel={handleToggleTradePanel}
              onSetTradePanelOpen={handleSetTradePanelOpen}
              onResizeTradePanel={handleResizeTradePanel}
              onResizeColumn={handleResizeColumn}
              onChangeVisibleColumns={handleChangeVisibleColumns}
              onUpdateOneClickTrading={handleSetOneClickTrading}
              onUpdateTradingSettings={handleUpdateTradingSettings}
              onSubscribeWs={subscribeWsMessage}
              onChangeAnchor={handleChangeDailyAnchor}
              onChangeDisplayTimezone={handleChangeDisplayTimezone}
              onToggleUtc={handleToggleUtc}
              onToggleTheme={handleToggleTheme}
            />
          )}

          {activePage === 'dashboard' && !activeSessionOpenData && resultsSessionId && apiClient && (
            <SessionResultsView
              sessionId={resultsSessionId}
              apiClient={apiClient}
              bridge={bridge}
              displayTimezone={displayTimezone}
              uiTheme={uiTheme}
              activeReplayId={null}
              isActiveSessionInChart={false}
              onBack={() => setResultsSessionId(null)}
              onOpenChart={(sid) => void handleOpenSessionById(sid)}
              onDuplicate={(sess) => {
                setDupError(null);
                setDupTarget(sess);
              }}
              onCompareSession={(sid, strat) => handleOpenCompare([sid], strat)}
              onNotify={pushAppToast}
            />
          )}
          {activePage === 'dashboard' &&
            !activeSessionOpenData &&
            !resultsSessionId &&
            compareState &&
            apiClient && (
              <CompareSessionsView
                apiClient={apiClient}
                initialSessionIds={compareState.sessionIds}
                initialStrategyName={compareState.strategyName}
                uiTheme={uiTheme}
                onBack={() => setCompareState(null)}
                onOpenResults={(sid) => handleOpenSessionResults(sid)}
              />
            )}
          {activePage === 'dashboard' &&
            !activeSessionOpenData &&
            !resultsSessionId &&
            !compareState && (
              <DashboardPage
              apiClient={apiClient}
              displayTimezone={displayTimezone}
              activeSessionId={activeSessionId}
              showEmptyStateHints={workspacePrefs.show_empty_state_hints ?? true}
              onLaunchTour={() => setTourOpen(true)}
              onSessionOpened={handleSessionOpened}
              onSessionDeleted={(deletedId) => {
                if (deletedId === activeSessionId) {
                  setActiveSessionId(null);
                  setActiveSessionOpenData(null);
                }
              }}
              onResumeActiveChart={() => {
                if (!apiClient || !activeSessionId) {
                  return;
                }
                void apiClient
                  .openSession(activeSessionId)
                  .then((res) => handleSessionOpened(res, res.warnings ?? []))
                  .catch((err: unknown) => {
                    if (err instanceof KandelaApiError && err.status === 404) {
                      setActiveSessionId(null);
                      setActiveSessionOpenData(null);
                    }
                  });
              }}
              onGoToData={() => setActivePage('data')}
              onOpenSessionResults={handleOpenSessionResults}
              onOpenCompare={handleOpenCompare}
              onSubscribeWs={subscribeWsMessage}
              onNotify={pushAppToast}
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
            <SettingsPage
              key={settingsMountKey}
              initialCategory={settingsInitialCategory}
              apiClient={apiClient}
              bridge={bridge}
              uiTheme={uiTheme}
              displayTimezone={displayTimezone}
              dailyCandleAnchor={dailyCandleAnchor}
              tradingSettings={tradingSettings}
              workspacePrefs={workspacePrefs}
              onChangeUiTheme={handleChangeUiTheme}
              onChangeDisplayTimezone={handleChangeDisplayTimezone}
              onToggleUtc={handleToggleUtc}
              onChangeDailyAnchor={handleChangeDailyAnchor}
              onUpdateTradingSettings={handleUpdateTradingSettings}
              onUpdateWorkspacePrefs={handleUpdateWorkspacePrefs}
              onResetSettingsSection={handleResetSettingsSection}
              onRelaunchTour={() => setTourOpen(true)}
            />
          )}
          </Suspense>
        </main>
      </div>

      <StatusBar
        sidecarState={sidecarStatus.state}
        wsState={wsState}
        appVersion={appVersion}
        displayTimezone={displayTimezone}
        dailyCandleAnchor={dailyCandleAnchor}
        bottomDockOpen={layoutPrefs.bottomDockOpen}
        onToggleBottomDock={handleToggleBottomDock}
        onChangeDisplayTimezone={handleChangeDisplayTimezone}
        onToggleUtc={handleToggleUtc}
      />

      {dupTarget && (
        <DuplicateSessionModal
          session={dupTarget}
          displayTimezone={displayTimezone}
          busy={dupBusy}
          error={dupError}
          onConfirm={handleConfirmDuplicate}
          onClose={() => {
            if (!dupBusy) {
              setDupTarget(null);
              setDupError(null);
            }
          }}
        />
      )}

      {!showFullBleedChart && <ToastContainer toasts={appToasts} />}

      <HelpMenuPopover
        open={helpMenuOpen}
        onOpenShortcuts={() => setShortcutsModalOpen(true)}
        onLaunchTour={() => setTourOpen(true)}
        onOpenAbout={() => setAboutModalOpen(true)}
        onCheckUpdates={handleCheckUpdates}
        onOpenLogs={handleOpenLogs}
        onClose={() => setHelpMenuOpen(false)}
      />

      {shortcutsModalOpen && (
        <Suspense fallback={null}>
          <ShortcutsCheatSheetModal
            open={shortcutsModalOpen}
            tradingHotkeys={tradingSettings.hotkeys}
            onOpenShortcutSettings={() => handleSelectPage('settings')}
            onClose={() => setShortcutsModalOpen(false)}
          />
        </Suspense>
      )}

      {aboutModalOpen && (
        <Suspense fallback={null}>
          <AboutLicensesModal
            open={aboutModalOpen}
            appVersion={appVersion}
            backendVersion={health?.backend_version ?? BRAND_VERSION}
            systemInfo={systemInfo}
            onOpenExternalUrl={handleOpenExternalUrl}
            onOpenBundledDoc={handleOpenBundledDoc}
            onClose={() => setAboutModalOpen(false)}
          />
        </Suspense>
      )}

      {tourOpen && (
        <Suspense fallback={null}>
          <OnboardingTourModal
            open={tourOpen}
            onNavigate={(page) => {
              setTourOpen(false);
              tourAutoShownRef.current = true;
              handleSelectPage(page);
              void handleUpdateWorkspacePrefs({ tour_completed: true }).catch(() => undefined);
            }}
            onSkip={() => {
              setTourOpen(false);
              tourAutoShownRef.current = true;
              void handleUpdateWorkspacePrefs({ tour_completed: true }).catch(() => undefined);
            }}
            onComplete={() => {
              setTourOpen(false);
              tourAutoShownRef.current = true;
              void handleUpdateWorkspacePrefs({ tour_completed: true }).catch(() => undefined);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
