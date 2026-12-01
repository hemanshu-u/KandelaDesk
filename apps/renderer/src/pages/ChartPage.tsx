import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type {
  DailyCandleAnchor,
  Timeframe,
  TimeframeCoverageSummary,
  UpdateDailyCandleAnchorRequest,
  WsEnvelope,
} from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import type { WsConnectionState } from '../api/wsClient';
import { ChartStore } from '../chart/chartStore';
import {
  getTimeframeStatusInWindow,
  isoDateToDdMmYyyy,
  parseJumpDateInput,
} from '../chart/coverageHonesty';
import type { ChartBar, ChartScaleMode } from '../chart/types';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { BottomDock } from '../components/chart/BottomDock';
import { ChartPane, type ChartPaneHandle } from '../components/chart/ChartPane';
import { ChartToolbar } from '../components/chart/ChartToolbar';
import { LeftToolRail } from '../components/chart/LeftToolRail';
import { OhlcLegend } from '../components/chart/OhlcLegend';
import { ToastContainer } from '../components/common/ToastContainer';
import type { ToastItem } from '../components/common/toastUtils';
import { ReplayControlsBar } from '../components/replay/ReplayControlsBar';
import { parseDisplayDateTimeToUtcIso } from '../replay/replayDateUtils';
import { ReplayStore } from '../replay/replayStore';
import {
  DEFAULT_PINNED_TIMEFRAMES,
  type BottomDockTab,
} from '../utils/layoutPrefs';

interface ChartPageProps {
  apiClient: AstraApiClient | null;
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  uiTheme: 'dark' | 'light';
  wsState?: WsConnectionState;
  pinnedTimeframes?: readonly Timeframe[];
  bottomDockOpen?: boolean;
  bottomDockTab?: BottomDockTab;
  onTogglePinTimeframe?: (tf: Timeframe) => void;
  onSelectDockTab?: (tab: BottomDockTab) => void;
  onCloseDock?: () => void;
  onSubscribeWs?: (listener: (envelope: WsEnvelope) => void) => () => void;
  onChangeAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
  onChangeDisplayTimezone?: (tz: string) => void;
  onToggleUtc?: () => void;
  onToggleTheme: () => void;
}

export function ChartPage({
  apiClient,
  displayTimezone,
  dailyCandleAnchor,
  uiTheme,
  wsState = 'disconnected',
  pinnedTimeframes = DEFAULT_PINNED_TIMEFRAMES,
  bottomDockOpen = false,
  bottomDockTab = 'positions',
  onTogglePinTimeframe,
  onSelectDockTab,
  onCloseDock,
  onSubscribeWs,
  onChangeAnchor,
  onChangeDisplayTimezone,
  onToggleUtc,
  onToggleTheme,
}: ChartPageProps) {
  const [store] = useState(() => new ChartStore(dailyCandleAnchor));
  const [replayStore] = useState(() => new ReplayStore(store));
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const replay = useSyncExternalStore(
    replayStore.subscribe,
    replayStore.getState,
    replayStore.getState,
  );
  const paneRef = useRef<ChartPaneHandle | null>(null);

  const [jumpDateInput, setJumpDateInput] = useState('01-06-2021');
  const [jumpTimeInput, setJumpTimeInput] = useState('12:00');
  const [calendarIsoValue, setCalendarIsoValue] = useState('2021-06-01');
  const [dateError, setDateError] = useState<string | null>(null);
  const [savingAnchor, setSavingAnchor] = useState(false);
  const [replayPanelOpen, setReplayPanelOpen] = useState(false);

  const activeInstrument = useMemo(
    () => state.symbols.find((s) => s.symbol === state.activeSymbol),
    [state.symbols, state.activeSymbol],
  );
  const digits = activeInstrument?.digits ?? 2;

  useEffect(() => {
    replayStore.setApiClient(apiClient);
  }, [replayStore, apiClient]);

  useEffect(() => {
    if (!onSubscribeWs) return undefined;
    return onSubscribeWs((envelope) => {
      replayStore.handleWsMessage(envelope);
    });
  }, [onSubscribeWs, replayStore]);

  useEffect(() => {
    replayStore.handleWsStateChange(wsState);
  }, [replayStore, wsState]);

  useEffect(() => {
    if (!apiClient || !state.activeSymbol) return;
    if (!replay.active) {
      void replayStore.syncForSymbol(state.activeSymbol);
    }
  }, [apiClient, state.activeSymbol, replayStore, replay.active]);

  useEffect(() => {
    if (!replay.active && !replay.pickStartMode) return undefined;
    const handleGlobalKey = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'Escape') {
        if (replay.pickStartMode) {
          e.preventDefault();
          replayStore.setPickStartMode(false);
        } else if (replay.replayState?.status === 'playing') {
          e.preventDefault();
          void replayStore.pause();
        }
        return;
      }
      if (!replay.active) return;
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        void replayStore.togglePlayPause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void replayStore.stepBack(1);
      } else if (e.key === 'ArrowRight' && e.shiftKey) {
        e.preventDefault();
        void replayStore.nextDayOpen();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        void replayStore.stepForward(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        void replayStore.adjustSpeedStep(1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        void replayStore.adjustSpeedStep(-1);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [replay.active, replay.pickStartMode, replay.replayState?.status, replayStore]);

  useEffect(() => {
    store.setDisplayTimezone(displayTimezone);
  }, [store, displayTimezone]);

  useEffect(() => {
    store.setAnchor(dailyCandleAnchor);
  }, [store, dailyCandleAnchor]);

  useEffect(() => {
    if (!apiClient) return;
    void store.initializeSymbols(apiClient, dailyCandleAnchor);
    // Initialize symbols once when backend API becomes ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiClient]);

  const persistPrefs = useCallback(
    (next: {
      timeframe?: Timeframe;
      scaleMode?: ChartScaleMode;
      invertScale?: boolean;
    }) => {
      if (!apiClient || !state.activeSymbol) return;
      const firstBar = state.bars[0];
      const lastBar = state.bars[state.bars.length - 1];
      void apiClient
        .setChartSymbolPrefs(state.activeSymbol, {
          timeframe: next.timeframe ?? state.activeTimeframe,
          scale_mode: next.scaleMode ?? state.scaleMode,
          invert_scale: next.invertScale ?? state.invertScale,
          visible_from_utc: firstBar ? new Date(firstBar.time * 1000).toISOString() : null,
          visible_to_utc: lastBar ? new Date(lastBar.time * 1000).toISOString() : null,
        })
        .catch(() => {
          // Non-fatal preference sync error
        });
    },
    [
      apiClient,
      state.activeSymbol,
      state.activeTimeframe,
      state.scaleMode,
      state.invertScale,
      state.bars,
    ],
  );

  const handleSelectSymbol = (symbol: string) => {
    if (!apiClient || !symbol || symbol === state.activeSymbol) return;
    setDateError(null);
    if (replay.active) {
      setReplayPanelOpen(false);
      void replayStore.exitReplay().then(() =>
        store.loadSymbolAndTimeframe({
          apiClient,
          symbol,
          loadSavedPrefs: true,
          anchor: dailyCandleAnchor,
        }),
      );
      return;
    }
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol,
      loadSavedPrefs: true,
      anchor: dailyCandleAnchor,
    });
  };

  const resolveActiveJumpCenterSec = (): number | null => {
    if (state.focusTargetSec !== null) {
      return state.focusTargetSec;
    }
    if (state.bars.length === 0 && state.visibleRangeSec) {
      return Math.floor((state.visibleRangeSec.from + state.visibleRangeSec.to) / 2);
    }
    return null;
  };

  const handleSelectTimeframe = (tf: Timeframe, preserveCenterSec?: number | null) => {
    if (!apiClient || !state.activeSymbol) return;
    if (replay.active) {
      void replayStore.setViewedTimeframe(tf);
      return;
    }
    persistPrefs({ timeframe: tf });
    const jumpSec =
      preserveCenterSec !== undefined ? preserveCenterSec : resolveActiveJumpCenterSec();
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: tf,
      anchor: dailyCandleAnchor,
      jumpCenterSec: jumpSec,
    });
  };

  const handleAnchorChange = async (payload: UpdateDailyCandleAnchorRequest) => {
    if (!apiClient) return;
    setSavingAnchor(true);
    try {
      await onChangeAnchor(payload);
      store.invalidateCache();
      if (state.activeSymbol) {
        if (replay.active && replay.replayState) {
          await replayStore.syncForSymbol(state.activeSymbol);
        } else {
          await store.loadSymbolAndTimeframe({
            apiClient,
            symbol: state.activeSymbol,
            timeframe: state.activeTimeframe,
            jumpCenterSec: resolveActiveJumpCenterSec(),
          });
        }
      }
    } finally {
      setSavingAnchor(false);
    }
  };

  const handleDateTextChange = (nextText: string) => {
    setJumpDateInput(nextText);
    setDateError(null);
    const parsed = parseJumpDateInput(nextText);
    if (parsed.ok) {
      setCalendarIsoValue(parsed.isoDate);
    }
  };

  const handleCalendarPick = (isoValue: string) => {
    if (!isoValue) return;
    setCalendarIsoValue(isoValue);
    setJumpDateInput(isoDateToDdMmYyyy(isoValue));
    setDateError(null);
  };

  const handleJumpToDate = () => {
    if (!apiClient || !state.activeSymbol) return;
    const parsed = parseJumpDateInput(jumpDateInput);
    if (!parsed.ok) {
      setDateError(parsed.error);
      return;
    }
    const cleanTime = /^\d{2}:\d{2}$/.test(jumpTimeInput.trim())
      ? jumpTimeInput.trim()
      : '12:00';
    const dtParsed = parseDisplayDateTimeToUtcIso(`${parsed.ddMmYyyy} ${cleanTime}`, displayTimezone);
    if (!dtParsed.ok) {
      setDateError(dtParsed.error);
      return;
    }
    const targetSec = Math.floor(Date.parse(dtParsed.isoUtc) / 1000);
    if (replay.active && replay.replayState) {
      const cursorSec = Math.floor(Date.parse(replay.replayState.cursor_utc) / 1000);
      if (targetSec > cursorSec) {
        setDateError(
          'Replay active: requested date/time is after the current cursor. Use Replay Jump to advance.',
        );
        return;
      }
      setDateError(null);
      setJumpDateInput(parsed.ddMmYyyy);
      setCalendarIsoValue(parsed.isoDate);
      void replayStore.seek(dtParsed.isoUtc);
      return;
    }
    setDateError(null);
    setJumpDateInput(parsed.ddMmYyyy);
    setCalendarIsoValue(parsed.isoDate);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpCenterSec: Number.isFinite(targetSec) ? targetSec : parsed.epochMidSec,
    });
  };

  const handleJumpFirst = () => {
    if (!apiClient || !state.activeSymbol || !state.symbolRange?.first_bar_utc) return;
    setDateError(null);
    if (replay.active && replay.replayState) {
      void replayStore.seek(replay.replayState.range_start_utc);
      return;
    }
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpEdge: 'first',
    });
  };

  const handleJumpLast = () => {
    if (!apiClient || !state.activeSymbol || replay.active) return;
    setDateError(null);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpEdge: 'latest',
    });
  };

  const handleScaleModeChange = (mode: ChartScaleMode) => {
    store.setScaleMode(mode);
    persistPrefs({ scaleMode: mode });
  };

  const handleInvertToggle = () => {
    const next = !state.invertScale;
    store.toggleInvertScale();
    persistPrefs({ invertScale: next });
  };

  const handleCrosshairBar = useCallback(
    (bar: ChartBar | null) => {
      store.setHoveredBar(bar);
    },
    [store],
  );

  const handleNeedOlder = useCallback(() => {
    void store.loadOlderHistory();
  }, [store]);

  const handleLiveBar = useCallback(
    (bar: ChartBar) => {
      store.applyLiveBar(bar);
    },
    [store],
  );

  const handleVisibleRangeChange = useCallback(
    (fromSec: number, toSec: number) => {
      store.updateVisibleRangeHonesty(fromSec, toSec);
    },
    [store],
  );

  const coverageByTf = useMemo(() => {
    const map = new Map<Timeframe, TimeframeCoverageSummary>();
    for (const item of state.coverage?.timeframes ?? []) {
      map.set(item.timeframe, item);
    }
    return map;
  }, [state.coverage]);

  const getTimeframeWindowStatus = useCallback(
    (tf: Timeframe) => {
      const cov = coverageByTf.get(tf);
      if (!state.coverage) {
        return cov?.status ?? 'available';
      }
      return getTimeframeStatusInWindow(
        state.coverage,
        tf,
        state.visibleRangeSec?.from ?? null,
        state.visibleRangeSec?.to ?? null,
      );
    },
    [coverageByTf, state.coverage, state.visibleRangeSec],
  );

  const displayBar = state.hoveredBar ?? state.bars[state.bars.length - 1] ?? null;

  return (
    <div className="chart-page">
      <ChartToolbar
        symbols={state.symbols}
        activeSymbol={state.activeSymbol}
        activeTimeframe={state.activeTimeframe}
        pinnedTimeframes={pinnedTimeframes}
        coverageByTf={coverageByTf}
        visibleRangeSec={state.visibleRangeSec}
        getTimeframeWindowStatus={getTimeframeWindowStatus}
        dailyCandleAnchor={dailyCandleAnchor}
        savingAnchor={savingAnchor}
        displayTimezone={displayTimezone}
        uiTheme={uiTheme}
        scaleMode={state.scaleMode}
        autoScale={state.autoScale}
        invertScale={state.invertScale}
        hasFirstBar={Boolean(state.symbolRange?.first_bar_utc)}
        replayActive={replay.active}
        replayPanelOpen={replayPanelOpen}
        replayAvailableTimeframes={replay.availableTimeframes}
        replayNativeRes={replay.replayState?.native_resolution_at_cursor}
        replayCursorUtc={replay.replayState?.cursor_utc}
        jumpDateInput={jumpDateInput}
        jumpTimeInput={jumpTimeInput}
        calendarIsoValue={calendarIsoValue}
        dateError={dateError}
        onSelectSymbol={handleSelectSymbol}
        onSelectTimeframe={(tf) => handleSelectTimeframe(tf)}
        onTogglePinTimeframe={(tf) => onTogglePinTimeframe?.(tf)}
        onToggleReplay={() => {
          if (replay.active) {
            setReplayPanelOpen(true);
          } else {
            setReplayPanelOpen((prev) => !prev);
          }
        }}
        onChangeJumpDateText={handleDateTextChange}
        onChangeJumpTimeText={(val) => {
          setJumpTimeInput(val);
          setDateError(null);
        }}
        onCalendarPick={handleCalendarPick}
        onSubmitJumpToDate={handleJumpToDate}
        onJumpFirst={handleJumpFirst}
        onJumpLast={handleJumpLast}
        onResetView={() => paneRef.current?.resetView()}
        onChangeAnchor={handleAnchorChange}
        onToggleAutoScale={() => store.toggleAutoScale()}
        onChangeScaleMode={handleScaleModeChange}
        onToggleInvert={handleInvertToggle}
        onToggleTheme={onToggleTheme}
        onChangeDisplayTimezone={(tz) => onChangeDisplayTimezone?.(tz)}
        onToggleUtc={() => onToggleUtc?.()}
      />

      {state.error && (
        <div className="banner banner-error" role="alert">
          <div className="banner-body">{state.error}</div>
          <button
            type="button"
            className="btn btn-compact btn-nowrap"
            onClick={() => {
              if (apiClient && state.activeSymbol) {
                void store.loadSymbolAndTimeframe({
                  apiClient,
                  symbol: state.activeSymbol,
                  timeframe: state.activeTimeframe,
                });
              }
            }}
          >
            Retry
          </button>
        </div>
      )}

      <div className="chart-workspace-body">
        <LeftToolRail />

        <div className="chart-main-column">
          <div className="chart-stage">
            <OhlcLegend
              symbol={state.activeSymbol}
              timeframe={state.activeTimeframe}
              digits={digits}
              bar={displayBar}
              loading={state.loadingInitial}
              displayTimezone={displayTimezone}
              anchor={state.anchor}
              coverage={state.coverage}
              symbolRange={state.symbolRange}
              onJumpToResolution={(tf, centerSec) => handleSelectTimeframe(tf, centerSec)}
            />

            <div className="chart-buysell-slot" data-slot="buy-sell-overlay" aria-hidden="true" />

            <ErrorBoundary>
              <ChartPane
                ref={paneRef}
                feed={state.feed}
                bars={state.bars}
                hasMoreLeft={state.hasMoreLeft}
                loadingInitial={state.loadingInitial}
                loadingMore={state.loadingMore}
                viewportCommand={state.viewportCommand}
                digits={digits}
                displayTimezone={displayTimezone}
                theme={uiTheme}
                scaleMode={state.scaleMode}
                autoScale={state.autoScale}
                invertScale={state.invertScale}
                onCrosshairBar={handleCrosshairBar}
                onNeedOlderHistory={handleNeedOlder}
                onLiveBar={handleLiveBar}
                onVisibleTimeRangeChange={handleVisibleRangeChange}
                replayActive={replay.active}
                pickReplayStartMode={replay.pickStartMode}
                autoFollow={replay.autoFollow}
                onPickReplayStart={(epochSec) => {
                  if (!state.activeSymbol) return;
                  const startIso = new Date(epochSec * 1000).toISOString().replace('.000Z', 'Z');
                  void replayStore.startReplay({
                    symbol: state.activeSymbol,
                    startUtc: startIso,
                    viewedTimeframe: state.activeTimeframe,
                  });
                }}
              />
            </ErrorBoundary>

            <ToastContainer
              toasts={(() => {
                const items: ToastItem[] = [];
                if (state.bannerNotice) {
                  const bannerNotice = state.bannerNotice;
                  const targetTf = bannerNotice.suggestedTimeframe;
                  items.push({
                    id: `honesty-${bannerNotice.title}`,
                    dedupeKey: `honesty::${bannerNotice.title}::${bannerNotice.detail}`,
                    severity: bannerNotice.severity,
                    title: bannerNotice.title,
                    detail: bannerNotice.detail,
                    actionLabel: targetTf ? `Switch to ${targetTf}` : undefined,
                    onAction: targetTf
                      ? () => {
                          const targetCenter =
                            resolveActiveJumpCenterSec() ??
                            (state.visibleRangeSec
                              ? Math.floor(
                                  (state.visibleRangeSec.from + state.visibleRangeSec.to) / 2,
                                )
                              : null);
                          handleSelectTimeframe(targetTf, targetCenter);
                        }
                      : undefined,
                    onDismiss: () => store.dismissBannerNotice(),
                    autoDismissMs: 5500,
                  });
                }
                if (replay.notice) {
                  const rNotice = replay.notice;
                  items.push({
                    id: `replay-${rNotice.id}`,
                    dedupeKey: `replay::${rNotice.title}::${rNotice.detail}`,
                    severity: rNotice.severity,
                    title: rNotice.title,
                    detail: rNotice.detail,
                    onDismiss: () => replayStore.dismissNotice(),
                    autoDismissMs: 4500,
                  });
                }
                return items;
              })()}
            />
          </div>

          {(replayPanelOpen || replay.active) && (
            <ErrorBoundary>
              <ReplayControlsBar
                symbol={state.activeSymbol}
                viewedTimeframe={state.activeTimeframe}
                displayTimezone={displayTimezone}
                replay={replay}
                onEnterPickMode={() => replayStore.setPickStartMode(true)}
                onCancelPickMode={() => replayStore.setPickStartMode(false)}
                onResumeLast={() =>
                  void replayStore.startReplay({
                    symbol: state.activeSymbol,
                    resume: true,
                  })
                }
                onStartAtUtc={(utcIso) =>
                  void replayStore.startReplay({
                    symbol: state.activeSymbol,
                    startUtc: utcIso,
                    viewedTimeframe: state.activeTimeframe,
                  })
                }
                onPlayPause={() => void replayStore.togglePlayPause()}
                onStepBack={() => void replayStore.stepBack(1)}
                onStepForward={() => void replayStore.stepForward(1)}
                onNextDay={() => void replayStore.nextDayOpen()}
                onSeekUtc={(utcIso) => void replayStore.seek(utcIso)}
                onChangeSpeed={(speed, mode) => void replayStore.setSpeed(speed, mode)}
                onChangeStepUnit={(unit) => void replayStore.setStepUnit(unit)}
                onToggleAutoFollow={() => replayStore.setAutoFollow(!replay.autoFollow)}
                onToggleShortcuts={() => replayStore.setShortcutsOpen(!replay.shortcutsOpen)}
                onExitReplay={() => {
                  setReplayPanelOpen(false);
                  void replayStore.exitReplay();
                }}
              />
            </ErrorBoundary>
          )}

          <BottomDock
            open={bottomDockOpen}
            activeTab={bottomDockTab}
            onSelectTab={(tab) => onSelectDockTab?.(tab)}
            onClose={() => onCloseDock?.()}
          />
        </div>
      </div>
    </div>
  );
}
