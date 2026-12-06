import type { DailyCandleAnchor, Timeframe } from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import {
  buildVisibleRangeHonestyNotice,
  computeCenteredJumpWindow,
} from './coverageHonesty';
import { HistoricalCandleFeed, type PageLruCache } from './historicalFeed';
import type { CandleFeed, ChartBar, ChartScaleMode, ChartStoreState } from './types';

const DEFAULT_CHUNK_SIZE = 2000;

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
  private readonly cache: PageLruCache = HistoricalCandleFeed.createSharedCache(32);
  private currentFeed: CandleFeed | null = null;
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

  applySessionChartState(chartState: Record<string, unknown> | null | undefined): void {
    if (!chartState) return;
    const partial: Partial<{
      scaleMode: ChartScaleMode;
      autoScale: boolean;
      invertScale: boolean;
    }> = {};
    if (chartState.scale_mode === 'normal' || chartState.scale_mode === 'log') {
      partial.scaleMode = chartState.scale_mode;
    }
    if (typeof chartState.auto_scale === 'boolean') {
      partial.autoScale = chartState.auto_scale;
    }
    if (typeof chartState.invert_scale === 'boolean') {
      partial.invertScale = chartState.invert_scale;
    }
    if (Object.keys(partial).length > 0) {
      this.setState(partial);
    }
  }

  applyLiveBar(bar: ChartBar): void {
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
      this.setState({ bars: [...existing, bar] });
      return;
    }
    this.setState({ bars: mergeSortedBars(existing, [bar]) });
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
    apiClient: AstraApiClient,
    anchor: DailyCandleAnchor,
    preferredSymbol?: string,
    options?: { skipInitialLoad?: boolean },
  ): Promise<void> {
    const initGen = ++this.initGeneration;
    this.setState({ loadingInitial: !options?.skipInitialLoad, error: null, anchor });
    try {
      const [instRes, libRes] = await Promise.all([
        apiClient.listInstruments(),
        apiClient.listLibrary(),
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
    apiClient: AstraApiClient;
    symbol: string;
    timeframe?: Timeframe;
    loadSavedPrefs?: boolean;
    anchor?: DailyCandleAnchor;
    jumpCenterSec?: number | null;
    jumpEdge?: 'first' | 'latest';
    replayId?: string;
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
      const [coverage, symbolRange, prefs] = await Promise.all([
        params.apiClient.getChartCoverage(params.symbol, chartOpts),
        params.apiClient.getChartRange(params.symbol, chartOpts),
        params.loadSavedPrefs && !params.replayId
          ? params.apiClient.getChartSymbolPrefs(params.symbol).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (gen !== this.loadGeneration) return;

      const resolvedTf = params.timeframe ?? prefs?.timeframe ?? this.state.activeTimeframe;
      const scaleMode =
        prefs?.scale_mode === 'log' || prefs?.scale_mode === 'percent' ? prefs.scale_mode : 'normal';
      const invertScale = prefs?.invert_scale ?? this.state.invertScale;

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
        invertScale: params.loadSavedPrefs ? invertScale : this.state.invertScale,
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
