import type {
  ChartCoverageResponse,
  ChartTemplateColorsSchema,
  ChartTemplateLegendOptionsSchema,
  DailyCandleAnchor,
  SymbolRangeInfo,
  Timeframe,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import {
  buildVisibleRangeHonestyNotice,
  computeCenteredJumpWindow,
} from './coverageHonesty';
import { HistoricalCandleFeed, type PageLruCache } from './historicalFeed';
import {
  DEFAULT_CHART_COLORS,
  DEFAULT_CHART_LEGEND,
  type CandleFeed,
  type ChartBar,
  type ChartScaleMode,
  type ChartStoreState,
} from './types';

function sanitizeChartColors(raw: unknown): ChartTemplateColorsSchema {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_CHART_COLORS };
  const obj = raw as Record<string, unknown>;
  const pickHex = (k: keyof ChartTemplateColorsSchema): string | null => {
    const val = obj[k];
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  };
  return {
    up_color: pickHex('up_color'),
    down_color: pickHex('down_color'),
    wick_up_color: pickHex('wick_up_color'),
    wick_down_color: pickHex('wick_down_color'),
    border_up_color: pickHex('border_up_color'),
    border_down_color: pickHex('border_down_color'),
    background_color: pickHex('background_color'),
    grid_color: pickHex('grid_color'),
  };
}

function sanitizeChartLegend(raw: unknown): ChartTemplateLegendOptionsSchema {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_CHART_LEGEND };
  const obj = raw as Record<string, unknown>;
  const mode = obj.chart_trade_label_mode;
  return {
    show_ohlc_legend:
      typeof obj.show_ohlc_legend === 'boolean' ? obj.show_ohlc_legend : true,
    show_indicator_legend:
      typeof obj.show_indicator_legend === 'boolean' ? obj.show_indicator_legend : true,
    chart_show_trade_lines:
      typeof obj.chart_show_trade_lines === 'boolean' ? obj.chart_show_trade_lines : true,
    chart_trade_label_mode:
      mode === 'money' || mode === 'pips' || mode === 'both' ? mode : 'both',
    chart_show_trade_markers:
      typeof obj.chart_show_trade_markers === 'boolean' ? obj.chart_show_trade_markers : true,
    chart_show_pending_markers:
      typeof obj.chart_show_pending_markers === 'boolean'
        ? obj.chart_show_pending_markers
        : false,
    chart_show_total_pnl_chip:
      typeof obj.chart_show_total_pnl_chip === 'boolean' ? obj.chart_show_total_pnl_chip : false,
  };
}

const DEFAULT_CHUNK_SIZE = 2000;

function upsertSortedBar(existing: ChartBar[], bar: ChartBar): ChartBar[] {
  let lo = 0;
  let hi = existing.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const midBar = existing[mid];
    if (midBar && midBar.time < bar.time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const atLo = existing[lo];
  if (atLo && atLo.time === bar.time) {
    const next = existing.slice();
    next[lo] = bar;
    return next;
  }
  return [...existing.slice(0, lo), bar, ...existing.slice(lo)];
}

function mergeSortedBars(existing: ChartBar[], incoming: ChartBar[]): ChartBar[] {
  if (incoming.length === 0) return existing;
  if (existing.length === 0) return incoming;
  const byTime = new Map<number, ChartBar>();
  for (const bar of existing) {
    byTime.set(bar.time, bar);
  }
  for (const bar of incoming) {
    byTime.set(bar.time, bar);
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

export class ChartStore {
  private state: ChartStoreState;
  private readonly listeners = new Set<() => void>();
  private readonly hoverListeners = new Set<() => void>();
  private hoveredBarRef: ChartBar | null = null;
  private readonly cache: PageLruCache = HistoricalCandleFeed.createSharedCache(16);
  private readonly coverageRangeCache = new Map<
    string,
    { coverage: ChartCoverageResponse; symbolRange: SymbolRangeInfo }
  >();
  private currentFeed: CandleFeed | null = null;

  getSharedCache(): PageLruCache {
    return this.cache;
  }
  private loadGeneration = 0;
  private initGeneration = 0;
  private viewportSeq = 0;
  private loadingMoreLock = false;
  private displayTimezone = 'Asia/Kolkata';
  private dismissedNoticeKey: string | null = null;

  constructor(initialAnchor: DailyCandleAnchor = { tz: 'America/New_York', time: '17:00' }) {
    this.state = {
      feed: null,
      symbols: [],
      activeSymbol: '',
      activeTimeframe: '1H',
      bars: [],
      hasMoreLeft: false,
      loadingInitial: false,
      loadingMore: false,
      error: null,
      coverage: null,
      symbolRange: null,
      spans: [],
      unavailableRanges: [],
      anchor: initialAnchor,
      dataVersion: 1,
      scaleMode: 'normal',
      autoScale: true,
      invertScale: false,
      chartColors: { ...DEFAULT_CHART_COLORS },
      chartLegend: { ...DEFAULT_CHART_LEGEND },
      activeTemplateId: null,
      activeTemplateName: null,
      hoveredBar: null,
      visibleRangeSec: null,
      focusTargetSec: null,
      viewportCommand: null,
      bannerNotice: null,
    };
  }

  getState = (): ChartStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getHoveredBar = (): ChartBar | null => this.hoveredBarRef;

  subscribeHover = (listener: () => void): (() => void) => {
    this.hoverListeners.add(listener);
    return () => {
      this.hoverListeners.delete(listener);
    };
  };

  setDisplayTimezone(tz: string): void {
    if (this.displayTimezone === tz) return;
    this.displayTimezone = tz;
    this.setState({
      bannerNotice: buildVisibleRangeHonestyNotice({
        timeframe: this.state.activeTimeframe,
        bars: this.state.bars,
        coverage: this.state.coverage,
        anchor: this.state.anchor,
        displayTimezone: tz,
        visibleRangeSec: this.state.visibleRangeSec,
      }),
    });
  }

  setAnchor(anchor: DailyCandleAnchor): void {
    if (this.state.anchor.tz === anchor.tz && this.state.anchor.time === anchor.time) return;
    this.setState({ anchor });
  }

  setHoveredBar(bar: ChartBar | null): void {
    if (this.hoveredBarRef === bar) return;
    this.hoveredBarRef = bar;
    for (const listener of this.hoverListeners) {
      listener();
    }
  }

  setScaleMode(scaleMode: ChartScaleMode): void {
    this.setState({ scaleMode });
  }

  toggleAutoScale(): void {
    this.setState({ autoScale: !this.state.autoScale });
  }

  toggleInvertScale(): void {
    this.setState({ invertScale: !this.state.invertScale });
  }

  setChartColors(chartColors: ChartTemplateColorsSchema): void {
    this.setState({ chartColors: sanitizeChartColors(chartColors) });
  }

  setChartLegend(chartLegend: ChartTemplateLegendOptionsSchema): void {
    this.setState({ chartLegend: sanitizeChartLegend(chartLegend) });
  }

  applyTemplateAppearance(params: {
    templateId: string | null;
    templateName: string | null;
    scaleMode: ChartScaleMode;
    autoScale: boolean;
    invertScale: boolean;
    colors: ChartTemplateColorsSchema;
    legend: ChartTemplateLegendOptionsSchema;
  }): void {
    this.setState({
      scaleMode: params.scaleMode,
      autoScale: params.autoScale,
      invertScale: params.invertScale,
      chartColors: sanitizeChartColors(params.colors),
      chartLegend: sanitizeChartLegend(params.legend),
      activeTemplateId: params.templateId,
      activeTemplateName: params.templateName,
    });
  }

  applySessionChartState(chartState: Record<string, unknown> | null | undefined): void {
    if (!chartState) return;
    const partial: Partial<ChartStoreState> = {};
    if (
      chartState.scale_mode === 'normal' ||
      chartState.scale_mode === 'log' ||
      chartState.scale_mode === 'percent'
    ) {
      partial.scaleMode = chartState.scale_mode;
    }
    if (typeof chartState.auto_scale === 'boolean') {
      partial.autoScale = chartState.auto_scale;
    }
    if (typeof chartState.invert_scale === 'boolean') {
      partial.invertScale = chartState.invert_scale;
    }
    if (chartState.colors && typeof chartState.colors === 'object') {
      partial.chartColors = sanitizeChartColors(chartState.colors);
    }
    if (chartState.legend && typeof chartState.legend === 'object') {
      partial.chartLegend = sanitizeChartLegend(chartState.legend);
    }
    if (typeof chartState.chart_template_id === 'string') {
      partial.activeTemplateId = chartState.chart_template_id;
    } else if ('chart_template_id' in chartState && chartState.chart_template_id === null) {
      partial.activeTemplateId = null;
    }
    if (typeof chartState.chart_template_name === 'string') {
      partial.activeTemplateName = chartState.chart_template_name;
    } else if ('chart_template_name' in chartState && chartState.chart_template_name === null) {
      partial.activeTemplateName = null;
    }
    if (Object.keys(partial).length > 0) {
      this.setState(partial);
    }
  }

  applyLiveBar(bar: ChartBar): void {
    const maxLiveBars = 5000;
    const trimTarget = 4000;
    const existing = this.state.bars;
    const last = existing[existing.length - 1];
    if (!last) {
      this.setState({ bars: [bar] });
      return;
    }
    if (bar.time === last.time) {
      const next = existing.slice();
      next[next.length - 1] = bar;
      this.setState({ bars: next });
      return;
    }
    if (bar.time > last.time) {
      const next = [...existing, bar];
      if (next.length > maxLiveBars) {
        this.setState({
          bars: next.slice(next.length - trimTarget),
          hasMoreLeft: true,
        });
        return;
      }
      this.setState({ bars: next });
      return;
    }
    const merged = upsertSortedBar(existing, bar);
    if (merged.length > maxLiveBars) {
      this.setState({
        bars: merged.slice(merged.length - trimTarget),
        hasMoreLeft: true,
      });
      return;
    }
    this.setState({ bars: merged });
  }

  replaceReplayBars(bars: ChartBar[]): void {
    this.setState({ bars });
  }

  updateVisibleRangeHonesty(fromSec: number, toSec: number): void {
    const visibleRangeSec = { from: fromSec, to: toSec };
    const notice = buildVisibleRangeHonestyNotice({
      timeframe: this.state.activeTimeframe,
      bars: this.state.bars,
      coverage: this.state.coverage,
      anchor: this.state.anchor,
      displayTimezone: this.displayTimezone,
      visibleRangeSec,
    });
    const prev = this.state.visibleRangeSec;
    if (
      prev &&
      Math.abs(prev.from - fromSec) < 1 &&
      Math.abs(prev.to - toSec) < 1 &&
      notice?.title === this.state.bannerNotice?.title &&
      notice?.detail === this.state.bannerNotice?.detail
    ) {
      return;
    }
    this.setState({
      visibleRangeSec,
      bannerNotice:
        notice && `${notice.title}::${notice.detail}` === this.dismissedNoticeKey
          ? null
          : notice,
    });
  }

  dismissBannerNotice(): void {
    if (this.state.bannerNotice) {
      this.dismissedNoticeKey = `${this.state.bannerNotice.title}::${this.state.bannerNotice.detail}`;
      this.setState({ bannerNotice: null });
    }
  }

  async initializeSymbols(
    apiClient: KandelaApiClient,
    anchor: DailyCandleAnchor,
    preferredSymbol?: string,
    options?: { skipInitialLoad?: boolean },
  ): Promise<void> {
    const initGen = ++this.initGeneration;
    this.setState({ loadingInitial: !options?.skipInitialLoad, error: null, anchor });
    try {
      const [instRes, libRes] = await Promise.all([
        apiClient.listInstruments(),
        options?.skipInitialLoad
          ? Promise.resolve({ symbols: [] })
          : apiClient.listLibrary().catch(() => ({ symbols: [] })),
      ]);
      if (initGen !== this.initGeneration) return;
      const dataSymbols = new Set(libRes.symbols.map((s) => s.symbol));
      const allInstruments = instRes.instruments.map((item) => item.instrument);
      const populatedInstruments = allInstruments.filter((inst) => dataSymbols.has(inst.symbol));
      const sortedSymbols = [
        ...populatedInstruments,
        ...allInstruments.filter((inst) => !dataSymbols.has(inst.symbol)),
      ];

      const chosenSymbol =
        (preferredSymbol &&
          sortedSymbols.some((s) => s.symbol === preferredSymbol) &&
          preferredSymbol) ||
        populatedInstruments[0]?.symbol ||
        sortedSymbols[0]?.symbol ||
        '';

      this.setState({ symbols: sortedSymbols, activeSymbol: chosenSymbol });
      if (chosenSymbol && !options?.skipInitialLoad) {
        await this.loadSymbolAndTimeframe({
          apiClient,
          symbol: chosenSymbol,
          loadSavedPrefs: true,
          anchor,
        });
      } else if (!chosenSymbol) {
        this.setState({ loadingInitial: false });
      }
    } catch (err) {
      if (initGen !== this.initGeneration) return;
      this.setState({
        loadingInitial: false,
        error: err instanceof Error ? err.message : 'Failed to initialize chart instruments.',
      });
    }
  }

  async loadSymbolAndTimeframe(params: {
    apiClient: KandelaApiClient;
    symbol: string;
    timeframe?: Timeframe;
    loadSavedPrefs?: boolean;
    anchor?: DailyCandleAnchor;
    jumpCenterSec?: number | null;
    jumpEdge?: 'first' | 'latest';
    replayId?: string;
    replayStateKey?: string;
    externalFeed?: CandleFeed;
  }): Promise<void> {
    const gen = ++this.loadGeneration;
    const anchor = params.anchor ?? this.state.anchor;
    this.loadingMoreLock = false;

    this.dismissedNoticeKey = null;
    const symbolChanged =
      this.state.activeSymbol !== '' && params.symbol !== this.state.activeSymbol;
    this.setState({
      activeSymbol: params.symbol,
      activeTimeframe: params.timeframe ?? this.state.activeTimeframe,
      ...(symbolChanged
        ? {
            bars: [],
            coverage: null,
            spans: [],
            unavailableRanges: [],
            visibleRangeSec: null,
            bannerNotice: null,
          }
        : {}),
      loadingInitial: true,
      loadingMore: false,
      error: null,
      anchor,
    });
    this.setHoveredBar(null);

    try {
      const chartOpts = params.replayId ? { replayId: params.replayId } : undefined;
      const covCacheKey =
        params.replayStateKey !== undefined
          ? `${params.symbol}|${anchor.tz}@${anchor.time}|${params.replayId ?? 'live'}|${params.replayStateKey}`
          : null;
      const cachedMeta = covCacheKey ? this.coverageRangeCache.get(covCacheKey) : undefined;
      if (covCacheKey && cachedMeta) {
        this.coverageRangeCache.delete(covCacheKey);
        this.coverageRangeCache.set(covCacheKey, cachedMeta);
      }

      const [coverage, symbolRange, prefs] = await Promise.all([
        cachedMeta
          ? Promise.resolve(cachedMeta.coverage)
          : params.apiClient.getChartCoverage(params.symbol, chartOpts),
        cachedMeta
          ? Promise.resolve(cachedMeta.symbolRange)
          : params.apiClient.getChartRange(params.symbol, chartOpts),
        params.loadSavedPrefs && !params.replayId
          ? params.apiClient.getChartSymbolPrefs(params.symbol).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (covCacheKey && !cachedMeta && coverage && symbolRange) {
        if (this.coverageRangeCache.size >= 16) {
          const oldest = this.coverageRangeCache.keys().next().value;
          if (oldest !== undefined) this.coverageRangeCache.delete(oldest);
        }
        this.coverageRangeCache.set(covCacheKey, { coverage, symbolRange });
      }

      if (gen !== this.loadGeneration) return;

      const resolvedTf = params.timeframe ?? prefs?.timeframe ?? this.state.activeTimeframe;
      const scaleMode =
        prefs?.scale_mode === 'log' || prefs?.scale_mode === 'percent' ? prefs.scale_mode : 'normal';
      const autoScale =
        typeof prefs?.auto_scale === 'boolean' ? prefs.auto_scale : this.state.autoScale;
      const invertScale = prefs?.invert_scale ?? this.state.invertScale;
      const prefAppearance =
        prefs?.appearance && typeof prefs.appearance === 'object'
          ? (prefs.appearance as Record<string, unknown>)
          : null;

      let queryFrom: number | undefined;
      let queryTo: number | undefined;
      let queryBefore: number | undefined;
      let nextFocusSec: number | null = null;
      let expectedRangeSec: { from: number; to: number } | null = null;
      let cmdMode: 'latest' | 'fit' | 'center' = 'latest';

      if (params.jumpEdge === 'first' && symbolRange.first_bar_utc) {
        const firstSec = Math.floor(Date.parse(symbolRange.first_bar_utc) / 1000);
        const win = computeCenteredJumpWindow(firstSec, resolvedTf);
        queryFrom = firstSec;
        queryTo = win.toSec;
        nextFocusSec = firstSec;
        expectedRangeSec = { from: firstSec, to: win.toSec };
        cmdMode = 'center';
      } else if (params.jumpEdge === 'latest') {
        nextFocusSec = null;
        cmdMode = 'latest';
      } else if (params.jumpCenterSec !== undefined && params.jumpCenterSec !== null) {
        const win = computeCenteredJumpWindow(params.jumpCenterSec, resolvedTf);
        queryFrom = win.fromSec;
        queryTo = win.toSec;
        nextFocusSec = win.centerSec;
        expectedRangeSec = { from: win.fromSec, to: win.toSec };
        cmdMode = 'center';
      }

      if (cmdMode === 'latest' && params.replayId && symbolRange.last_bar_utc) {
        const lastMs = Date.parse(symbolRange.last_bar_utc);
        if (Number.isFinite(lastMs)) {
          queryBefore = Math.floor(lastMs / 1000) + 1;
        }
      }

      const feed =
        params.externalFeed ??
        new HistoricalCandleFeed({
          apiClient: params.apiClient,
          symbol: params.symbol,
          timeframe: resolvedTf,
          anchor: coverage.anchor ?? anchor,
          dataVersion: coverage.data_version,
          replayId: params.replayId,
          sharedCache: this.cache,
        });
      this.currentFeed = feed;

      const page = await feed.loadHistory({
        limit: DEFAULT_CHUNK_SIZE,
        fromUtc: queryFrom,
        toUtc: queryTo,
        beforeEpochSec: queryBefore,
      });

      if (gen !== this.loadGeneration) return;

      const barsFirst = page.bars[0]?.time;
      const barsLast = page.bars[page.bars.length - 1]?.time;
      const resolvedVisibleRange =
        expectedRangeSec ??
        (barsFirst !== undefined && barsLast !== undefined
          ? { from: barsFirst, to: barsLast }
          : null);

      const notice = buildVisibleRangeHonestyNotice({
        timeframe: resolvedTf,
        bars: page.bars,
        coverage,
        anchor: page.anchor,
        displayTimezone: this.displayTimezone,
        visibleRangeSec: resolvedVisibleRange,
      });

      const nextCmdSeq = ++this.viewportSeq;

      this.setState({
        feed,
        activeSymbol: params.symbol,
        activeTimeframe: resolvedTf,
        bars: page.bars,
        hasMoreLeft: page.hasMoreLeft,
        loadingInitial: false,
        loadingMore: false,
        error: null,
        coverage,
        symbolRange,
        spans: page.spans,
        unavailableRanges: page.unavailableRanges,
        anchor: page.anchor,
        dataVersion: page.dataVersion,
        scaleMode: params.loadSavedPrefs ? scaleMode : this.state.scaleMode,
        autoScale: params.loadSavedPrefs ? autoScale : this.state.autoScale,
        invertScale: params.loadSavedPrefs ? invertScale : this.state.invertScale,
        ...(params.loadSavedPrefs && prefAppearance
          ? {
              chartColors: sanitizeChartColors(prefAppearance.colors),
              chartLegend: sanitizeChartLegend(prefAppearance.legend),
              activeTemplateId:
                typeof prefAppearance.chart_template_id === 'string'
                  ? prefAppearance.chart_template_id
                  : null,
              activeTemplateName:
                typeof prefAppearance.chart_template_name === 'string'
                  ? prefAppearance.chart_template_name
                  : null,
            }
          : {}),
        visibleRangeSec: resolvedVisibleRange,
        focusTargetSec: nextFocusSec,
        viewportCommand: {
          seq: nextCmdSeq,
          mode: cmdMode,
          centerSec: nextFocusSec ?? undefined,
        },
        bannerNotice: notice,
      });
    } catch (err) {
      if (gen !== this.loadGeneration) return;
      this.setState({
        loadingInitial: false,
        loadingMore: false,
        error: err instanceof Error ? err.message : 'Failed to load chart candles.',
      });
    }
  }

  async loadOlderHistory(): Promise<ChartBar[]> {
    const feed = this.currentFeed;
    if (!feed || !this.state.hasMoreLeft || this.state.loadingInitial || this.loadingMoreLock) {
      return [];
    }
    const oldest = this.state.bars[0];
    if (!oldest) return [];

    const gen = this.loadGeneration;
    this.loadingMoreLock = true;
    this.setState({ loadingMore: true });

    try {
      const page = await feed.loadHistory({
        beforeEpochSec: oldest.time,
        limit: DEFAULT_CHUNK_SIZE,
      });
      if (gen !== this.loadGeneration) return [];

      const merged = mergeSortedBars(this.state.bars, page.bars);
      this.setState({
        bars: merged,
        hasMoreLeft: page.hasMoreLeft,
        loadingMore: false,
      });
      return page.bars;
    } catch (err) {
      if (gen === this.loadGeneration) {
        this.setState({
          loadingMore: false,
          error: err instanceof Error ? err.message : 'Failed loading older candles.',
        });
      }
      return [];
    } finally {
      this.loadingMoreLock = false;
    }
  }

  invalidateCache(): void {
    this.cache.clear();
    this.coverageRangeCache.clear();
  }

  /** Cancel in-flight symbol/candle fetches when the owning ChartPage unmounts. */
  dispose(): void {
    this.initGeneration += 1;
    this.loadGeneration += 1;
    this.loadingMoreLock = false;
  }

  private setState(partial: Partial<ChartStoreState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener();
    }
  }
}
