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
} from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import { ChartStore } from '../chart/chartStore';
import {
  buildCoverageEraChips,
  getTimeframeStatusInWindow,
  isoDateToDdMmYyyy,
  parseJumpDateInput,
} from '../chart/coverageHonesty';
import { ALL_TIMEFRAMES, type ChartBar, type ChartScaleMode } from '../chart/types';
import { formatUtcInTimeZone } from '../utils/timezone';
import { AnchorControl } from '../components/AnchorControl';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { ChartPane, type ChartPaneHandle } from '../components/chart/ChartPane';
import { OhlcLegend } from '../components/chart/OhlcLegend';

interface ChartPageProps {
  apiClient: AstraApiClient | null;
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  uiTheme: 'dark' | 'light';
  onChangeAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
  onToggleTheme: () => void;
}

function formatCoverageTooltip(
  tf: Timeframe,
  summary: TimeframeCoverageSummary | undefined,
  windowStatus: 'available' | 'partial' | 'unavailable',
  displayTimezone: string,
): string {
  if (!summary) return `${tf} coverage unknown`;
  const dotPrefix =
    windowStatus === 'partial' || windowStatus === 'unavailable'
      ? 'Partial or unavailable in the visible range — '
      : '';

  if (summary.status === 'unavailable') {
    const gap = (summary.unavailable_ranges ?? [])[0];
    if (gap) {
      return `${dotPrefix}${tf} unavailable across symbol: ${gap.reason}`;
    }
    return `${dotPrefix}${tf} is unavailable for this symbol because finer stored data does not exist.`;
  }
  const fromStr = summary.available_from_utc
    ? formatUtcInTimeZone(summary.available_from_utc, displayTimezone, { includeSeconds: false })
    : '—';
  const toStr = summary.available_to_utc
    ? formatUtcInTimeZone(summary.available_to_utc, displayTimezone, { includeSeconds: false })
    : '—';
  const sources = (summary.finest_native_resolutions ?? []).join(', ') || 'native';
  return `${dotPrefix}${tf} stored range: ${fromStr} to ${toStr} (sources: ${sources}).`;
}

export function ChartPage({
  apiClient,
  displayTimezone,
  dailyCandleAnchor,
  uiTheme,
  onChangeAnchor,
  onToggleTheme,
}: ChartPageProps) {
  const [store] = useState(() => new ChartStore(dailyCandleAnchor));
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const paneRef = useRef<ChartPaneHandle | null>(null);
  const pickerRef = useRef<HTMLInputElement | null>(null);

  const [jumpDateInput, setJumpDateInput] = useState('01-06-2021');
  const [calendarIsoValue, setCalendarIsoValue] = useState('2021-06-01');
  const [dateError, setDateError] = useState<string | null>(null);
  const [savingAnchor, setSavingAnchor] = useState(false);

  const activeInstrument = useMemo(
    () => state.symbols.find((s) => s.symbol === state.activeSymbol),
    [state.symbols, state.activeSymbol],
  );
  const digits = activeInstrument?.digits ?? 2;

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
        await store.loadSymbolAndTimeframe({
          apiClient,
          symbol: state.activeSymbol,
          timeframe: state.activeTimeframe,
          jumpCenterSec: resolveActiveJumpCenterSec(),
        });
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
    setDateError(null);
    setJumpDateInput(parsed.ddMmYyyy);
    setCalendarIsoValue(parsed.isoDate);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpCenterSec: parsed.epochMidSec,
    });
  };

  const handleJumpFirst = () => {
    if (!apiClient || !state.activeSymbol || !state.symbolRange?.first_bar_utc) return;
    setDateError(null);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpEdge: 'first',
    });
  };

  const handleJumpLast = () => {
    if (!apiClient || !state.activeSymbol) return;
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

  const eraChips = useMemo(
    () => buildCoverageEraChips(state.coverage, displayTimezone),
    [state.coverage, displayTimezone],
  );

  const displayBar = state.hoveredBar ?? state.bars[state.bars.length - 1] ?? null;

  return (
    <div className="chart-page">
      <div className="chart-toolbar" role="toolbar" aria-label="Chart controls">
        <div className="toolbar-group">
          <select
            aria-label="Chart symbol"
            className="chart-select chart-symbol-select"
            value={state.activeSymbol}
            onChange={(e) => handleSelectSymbol(e.target.value)}
          >
            {state.symbols.map((inst) => (
              <option key={inst.symbol} value={inst.symbol}>
                {inst.symbol} — {inst.display_name}
              </option>
            ))}
          </select>

          <div className="tf-group" role="group" aria-label="Timeframes">
            {ALL_TIMEFRAMES.map((tf) => {
              const cov = coverageByTf.get(tf);
              const isGloballyUnavailable = cov?.status === 'unavailable';
              const windowStatus = state.coverage
                ? getTimeframeStatusInWindow(
                    state.coverage,
                    tf,
                    state.visibleRangeSec?.from ?? null,
                    state.visibleRangeSec?.to ?? null,
                  )
                : (cov?.status ?? 'available');
              const showOrangeDot =
                windowStatus === 'partial' || windowStatus === 'unavailable';
              const isActive = state.activeTimeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  disabled={isGloballyUnavailable}
                  className={`tf-btn ${isActive ? 'active' : ''} ${isGloballyUnavailable ? 'unavailable' : ''}`}
                  title={formatCoverageTooltip(tf, cov, windowStatus, displayTimezone)}
                  onClick={() => handleSelectTimeframe(tf)}
                >
                  {tf}
                  {showOrangeDot && (
                    <span
                      className="tf-partial-dot"
                      title="Partial or unavailable in the visible range"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="toolbar-group">
          <AnchorControl
            value={dailyCandleAnchor}
            saving={savingAnchor}
            compact
            onChange={handleAnchorChange}
          />

          <div className="jump-date-group">
            <label htmlFor="chart-goto-date" className="jump-date-label">
              Date (DD-MM-YYYY)
            </label>
            <input
              id="chart-goto-date"
              type="text"
              inputMode="numeric"
              placeholder="DD-MM-YYYY"
              aria-label="Go to date (DD-MM-YYYY)"
              className="chart-input chart-date-text mono"
              value={jumpDateInput}
              onChange={(e) => handleDateTextChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleJumpToDate();
                }
              }}
            />
            <input
              ref={pickerRef}
              type="date"
              aria-label="Calendar date picker"
              className="chart-date-picker-native"
              value={calendarIsoValue}
              onChange={(e) => handleCalendarPick(e.target.value)}
              title="Pick date from calendar (syncs as DD-MM-YYYY)"
            />
            <button type="button" className="btn btn-compact" onClick={handleJumpToDate}>
              Go
            </button>
          </div>

          <button
            type="button"
            className="btn btn-compact"
            onClick={handleJumpFirst}
            disabled={!state.symbolRange?.first_bar_utc}
            title="Jump to earliest stored candle"
          >
            First
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={handleJumpLast}
            title="Jump to latest candle"
          >
            Latest
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => paneRef.current?.resetView()}
            title="Reset zoom and auto-fit price scale"
          >
            Reset View
          </button>

          <div className="scale-group" role="group" aria-label="Price scale modes">
            <button
              type="button"
              className={`btn btn-compact ${state.autoScale ? 'btn-active' : ''}`}
              onClick={() => store.toggleAutoScale()}
            >
              Auto
            </button>
            <button
              type="button"
              className={`btn btn-compact ${state.scaleMode === 'normal' ? 'btn-active' : ''}`}
              onClick={() => handleScaleModeChange('normal')}
            >
              Reg
            </button>
            <button
              type="button"
              className={`btn btn-compact ${state.scaleMode === 'log' ? 'btn-active' : ''}`}
              onClick={() => handleScaleModeChange('log')}
            >
              Log
            </button>
            <button
              type="button"
              className={`btn btn-compact ${state.scaleMode === 'percent' ? 'btn-active' : ''}`}
              onClick={() => handleScaleModeChange('percent')}
            >
              Pct
            </button>
            <button
              type="button"
              className={`btn btn-compact ${state.invertScale ? 'btn-active' : ''}`}
              onClick={handleInvertToggle}
            >
              Invert
            </button>
          </div>

          <button
            type="button"
            className="btn btn-compact"
            onClick={onToggleTheme}
            title={`Switch to ${uiTheme === 'dark' ? 'Light' : 'Dark'} theme`}
          >
            {uiTheme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </div>
      </div>

      {dateError && (
        <div className="muted-note val-down" role="alert">
          {dateError}
        </div>
      )}

      {eraChips.length > 0 && (
        <div className="resolution-strip" aria-label="Stored native resolution coverage">
          <div className="strip-left">
            <span className="strip-label">Native coverage:</span>
            <div className="strip-chips">
              {eraChips.map((chip) => (
                <button
                  key={`${chip.label}-${chip.startSec}`}
                  type="button"
                  className={`res-chip ${state.activeTimeframe === chip.resolution ? 'active' : ''}`}
                  title={`${chip.tooltip} (click to switch & center)`}
                  onClick={() => {
                    const mid = Math.floor((chip.startSec + chip.endSec) / 2);
                    handleSelectTimeframe(chip.resolution, mid);
                  }}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
          <span
            className="strip-legend"
            title="Timeframes with an orange dot are partial or unavailable in the visible range"
          >
            <span className="tf-partial-dot inline-dot" aria-hidden="true" />
            partial or unavailable in visible range
          </span>
        </div>
      )}

      <OhlcLegend
        symbol={state.activeSymbol}
        timeframe={state.activeTimeframe}
        digits={digits}
        bar={displayBar}
        displayTimezone={displayTimezone}
        anchor={state.anchor}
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

      {state.bannerNotice && (
        <div
          className={`banner ${state.bannerNotice.severity === 'warn' ? 'banner-warn' : 'banner-info'}`}
          role="status"
        >
          <div className="banner-body">
            <strong>{state.bannerNotice.title}:</strong> {state.bannerNotice.detail}
          </div>
          {state.bannerNotice.suggestedTimeframe && (
            <button
              type="button"
              className="btn btn-primary btn-compact btn-nowrap"
              onClick={() => {
                if (state.bannerNotice?.suggestedTimeframe) {
                  const targetCenter =
                    resolveActiveJumpCenterSec() ??
                    (state.visibleRangeSec
                      ? Math.floor((state.visibleRangeSec.from + state.visibleRangeSec.to) / 2)
                      : null);
                  handleSelectTimeframe(state.bannerNotice.suggestedTimeframe, targetCenter);
                }
              }}
            >
              Switch to {state.bannerNotice.suggestedTimeframe}
            </button>
          )}
        </div>
      )}

      <div className="chart-stage">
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
          />
        </ErrorBoundary>
      </div>

      <div className="chart-footnote">
        <span>
          Stored Range:{' '}
          <strong className="mono">
            {state.symbolRange?.first_bar_utc
              ? formatUtcInTimeZone(state.symbolRange.first_bar_utc, displayTimezone, {
                  includeSeconds: false,
                })
              : '—'}
          </strong>{' '}
          to{' '}
          <strong className="mono">
            {state.symbolRange?.last_bar_utc
              ? formatUtcInTimeZone(state.symbolRange.last_bar_utc, displayTimezone, {
                  includeSeconds: false,
                })
              : '—'}
          </strong>
        </span>
        <span className="muted-note">
          Charting powered by TradingView Lightweight Charts™ (Apache-2.0 License)
        </span>
      </div>
    </div>
  );
}
