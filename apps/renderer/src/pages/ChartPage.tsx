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
  displayTimezone: string,
): string {
  if (!summary) return `${tf} coverage unknown`;
  if (summary.status === 'unavailable') {
    const gap = (summary.unavailable_ranges ?? [])[0];
    if (gap) {
      return `${tf} unavailable: ${gap.reason}`;
    }
    return `${tf} is unavailable for this symbol because finer stored data does not exist.`;
  }
  const fromStr = summary.available_from_utc
    ? formatUtcInTimeZone(summary.available_from_utc, displayTimezone, { includeSeconds: false })
    : '—';
  const toStr = summary.available_to_utc
    ? formatUtcInTimeZone(summary.available_to_utc, displayTimezone, { includeSeconds: false })
    : '—';
  const sources = (summary.finest_native_resolutions ?? []).join(', ') || 'native';
  if (summary.status === 'partial') {
    return `${tf} available (${fromStr} to ${toStr}, sources: ${sources}). Note: missing in some sub-ranges.`;
  }
  return `${tf} available (${fromStr} to ${toStr}, sources: ${sources}).`;
}

function estimateJumpWindowDays(tf: Timeframe): number {
  switch (tf) {
    case '1m':
      return 3;
    case '5m':
      return 10;
    case '15m':
    case '30m':
      return 25;
    case '1H':
    case '2H':
      return 90;
    case '4H':
      return 240;
    case '1D':
    case '1W':
    case '1M':
      return 1800;
  }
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
  const [jumpDateInput, setJumpDateInput] = useState('2020-06-01');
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
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol,
      loadSavedPrefs: true,
      anchor: dailyCandleAnchor,
    });
  };

  const handleSelectTimeframe = (tf: Timeframe) => {
    if (!apiClient || !state.activeSymbol) return;
    persistPrefs({ timeframe: tf });
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: tf,
      anchor: dailyCandleAnchor,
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
        });
      }
    } finally {
      setSavingAnchor(false);
    }
  };

  const handleJumpToDate = () => {
    if (!apiClient || !state.activeSymbol || !jumpDateInput) return;
    const parsed = Date.parse(`${jumpDateInput}T23:59:59Z`);
    if (!Number.isFinite(parsed)) return;
    const endSec = Math.floor(parsed / 1000);
    const windowDays = estimateJumpWindowDays(state.activeTimeframe);
    const startSec = Math.max(0, endSec - windowDays * 86_400);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpRange: { from: startSec, to: endSec },
    });
  };

  const handleJumpFirst = () => {
    if (!apiClient || !state.activeSymbol || !state.symbolRange?.first_bar_utc) return;
    const startMs = Date.parse(state.symbolRange.first_bar_utc);
    if (!Number.isFinite(startMs)) return;
    const fromSec = Math.floor(startMs / 1000);
    const toSec = fromSec + estimateJumpWindowDays(state.activeTimeframe) * 86_400;
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
      jumpRange: { from: fromSec, to: toSec },
    });
  };

  const handleJumpLast = () => {
    if (!apiClient || !state.activeSymbol) return;
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchor: dailyCandleAnchor,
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
              const isUnavailable = cov?.status === 'unavailable';
              const isPartial = cov?.status === 'partial';
              const isActive = state.activeTimeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  disabled={isUnavailable}
                  className={`tf-btn ${isActive ? 'active' : ''} ${isUnavailable ? 'unavailable' : ''}`}
                  title={formatCoverageTooltip(tf, cov, displayTimezone)}
                  onClick={() => handleSelectTimeframe(tf)}
                >
                  {tf}
                  {isPartial && <span className="tf-partial-dot" aria-hidden="true" />}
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
            <input
              aria-label="Go to date"
              type="date"
              className="chart-input"
              value={jumpDateInput}
              onChange={(e) => setJumpDateInput(e.target.value)}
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
          <span>{state.error}</span>
          <button
            type="button"
            className="btn btn-compact"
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
          <div>
            <strong>{state.bannerNotice.title}:</strong> {state.bannerNotice.detail}
          </div>
          {state.bannerNotice.suggestedTimeframe && (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={() => {
                if (state.bannerNotice?.suggestedTimeframe) {
                  handleSelectTimeframe(state.bannerNotice.suggestedTimeframe);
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
