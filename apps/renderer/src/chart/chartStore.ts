import type {
  ChartCoverageResponse,
  DailyCandleAnchor,
  Timeframe,
  UnavailableRange,
} from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import { formatUtcInTimeZone } from '../utils/timezone';
import { HistoricalCandleFeed, type PageLruCache } from './historicalFeed';
import type {
  ChartBar,
  ChartScaleMode,
  ChartStoreState,
  RangeHonestyNotice,
} from './types';

const DEFAULT_CHUNK_SIZE = 2000;

function mergeSortedBars(existing: ChartBar[], incoming: ChartBar[]): ChartBar[] {
  if (incoming.length === 0) return existing;
  if (existing.length === 0) return incoming;
  const byTime = new Map<number, ChartBar>();
  for (const bar of incoming) {
    byTime.set(bar.time, bar);
  }
  for (const bar of existing) {
    byTime.set(bar.time, bar);
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

function buildRangeHonestyNotice(params: {
  timeframe: Timeframe;
  bars: ChartBar[];
  unavailableRanges: UnavailableRange[];
  coverage: ChartCoverageResponse | null;
  anchor: DailyCandleAnchor;
  displayTimezone: string;
  visibleRangeSec?: { from: number; to: number } | null;
}): RangeHonestyNotice | null {
  const { timeframe, bars, unavailableRanges, coverage, anchor, displayTimezone, visibleRangeSec } =
    params;

  // 1. Complete unavailability for requested timeframe
  const tfCov = coverage?.timeframes.find((t) => t.timeframe === timeframe);
  if (bars.length === 0 && unavailableRanges.length > 0) {
    const first = unavailableRanges[0];
    if (first) {
      return {
        severity: 'warn',
        title: `${timeframe} candles are not available for this range`,
        detail: `${first.reason} (${formatUtcInTimeZone(first.start_utc, displayTimezone, { includeSeconds: false })} to ${formatUtcInTimeZone(first.end_utc, displayTimezone, { includeSeconds: false })})`,
        suggestedTimeframe: first.finest_available_resolution ?? undefined,
      };
    }
  }

  // 2. User panned/jumped or visible window sits inside / adjacent to an unavailable range
  if (unavailableRanges.length > 0) {
    const checkFrom = visibleRangeSec?.from ?? bars[0]?.time;
    const lastBar = bars[bars.length - 1];
    const checkTo = visibleRangeSec?.to ?? lastBar?.time;
    for (const gap of unavailableRanges) {
      const gapStartSec = Math.floor(Date.parse(gap.start_utc) / 1000);
      const gapEndSec = Math.floor(Date.parse(gap.end_utc) / 1000);
      if (
        bars.length === 0 ||
        (checkFrom !== undefined &&
          checkTo !== undefined &&
          checkTo >= gapStartSec - 3600 &&
          checkFrom <= gapEndSec + 3600 &&
          (tfCov?.status === 'partial' || !lastBar || lastBar.time < gapEndSec))
      ) {
        return {
          severity: 'warn',
          title: `${timeframe} ends where finer native data stops`,
          detail: `${timeframe} does not exist from ${formatUtcInTimeZone(gap.start_utc, displayTimezone, { includeSeconds: false })} to ${formatUtcInTimeZone(gap.end_utc, displayTimezone, { includeSeconds: false })} (finest stored: ${gap.finest_available_resolution ?? 'coarser'}). Never fabricated.`,
          suggestedTimeframe: gap.finest_available_resolution ?? undefined,
        };
      }
    }
  }

  // 3. Anchor mismatch when only UTC-midnight native 1D bars exist
  const hasMismatch = bars.some((b) => b.anchorMismatch);
  if (hasMismatch) {
    return {
      severity: 'info',
      title: `Source bars cannot align cleanly to ${anchor.tz} ${anchor.time}`,
      detail:
        'Some candles in this window were built solely from coarse UTC-aligned native bars and are flagged anchor_mismatch.',
    };
  }

  return null;
}

export class ChartStore {
  private state: ChartStoreState;
  private readonly listeners = new Set<() => void>();
  private readonly cache: PageLruCache = HistoricalCandleFeed.createSharedCache(32);
  private currentFeed: HistoricalCandleFeed | null = null;
  private loadGeneration = 0;
  private loadingMoreLock = false;
  private displayTimezone = 'Asia/Kolkata';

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

  setDisplayTimezone(tz: string): void {
    if (this.displayTimezone === tz) return;
    this.displayTimezone = tz;
    this.setState({
      bannerNotice: buildRangeHonestyNotice({
        timeframe: this.state.activeTimeframe,
        bars: this.state.bars,
        unavailableRanges: this.state.unavailableRanges,
        coverage: this.state.coverage,
        anchor: this.state.anchor,
        displayTimezone: tz,
      }),
    });
  }

  setAnchor(anchor: DailyCandleAnchor): void {
    this.setState({ anchor });
  }

  setHoveredBar(bar: ChartBar | null): void {
    if (this.state.hoveredBar === bar) return;
    this.setState({ hoveredBar: bar });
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

  applyLiveBar(bar: ChartBar): void {
    const nextBars = mergeSortedBars(this.state.bars, [bar]);
    this.setState({ bars: nextBars });
  }

  updateVisibleRangeHonesty(fromSec: number, toSec: number): void {
    const notice = buildRangeHonestyNotice({
      timeframe: this.state.activeTimeframe,
      bars: this.state.bars,
      unavailableRanges: this.state.unavailableRanges,
      coverage: this.state.coverage,
      anchor: this.state.anchor,
      displayTimezone: this.displayTimezone,
      visibleRangeSec: { from: fromSec, to: toSec },
    });
    if (
      notice?.title === this.state.bannerNotice?.title &&
      notice?.detail === this.state.bannerNotice?.detail
    ) {
      return;
    }
    this.setState({ bannerNotice: notice });
  }

  async initializeSymbols(
    apiClient: AstraApiClient,
    anchor: DailyCandleAnchor,
    preferredSymbol?: string,
  ): Promise<void> {
    this.setState({ loadingInitial: true, error: null, anchor });
    try {
      const [instRes, libRes] = await Promise.all([
        apiClient.listInstruments(),
        apiClient.listLibrary(),
      ]);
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
      if (chosenSymbol) {
        await this.loadSymbolAndTimeframe({
          apiClient,
          symbol: chosenSymbol,
          loadSavedPrefs: true,
          anchor,
        });
      } else {
        this.setState({ loadingInitial: false });
      }
    } catch (err) {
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
    jumpRange?: { from?: string | number; to?: string | number; before?: string | number };
  }): Promise<void> {
    const gen = ++this.loadGeneration;
    const anchor = params.anchor ?? this.state.anchor;
    this.loadingMoreLock = false;

    this.setState({
      activeSymbol: params.symbol,
      loadingInitial: true,
      loadingMore: false,
      error: null,
      hoveredBar: null,
      anchor,
    });

    try {
      const [coverage, symbolRange, prefs] = await Promise.all([
        params.apiClient.getChartCoverage(params.symbol),
        params.apiClient.getChartRange(params.symbol),
        params.loadSavedPrefs
          ? params.apiClient.getChartSymbolPrefs(params.symbol).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (gen !== this.loadGeneration) return;

      const resolvedTf = params.timeframe ?? prefs?.timeframe ?? this.state.activeTimeframe;
      const scaleMode =
        prefs?.scale_mode === 'log' || prefs?.scale_mode === 'percent' ? prefs.scale_mode : 'normal';
      const invertScale = prefs?.invert_scale ?? this.state.invertScale;

      const feed = new HistoricalCandleFeed({
        apiClient: params.apiClient,
        symbol: params.symbol,
        timeframe: resolvedTf,
        anchor: coverage.anchor ?? anchor,
        dataVersion: coverage.data_version,
        sharedCache: this.cache,
      });
      this.currentFeed = feed;

      const page = await feed.loadHistory({
        limit: DEFAULT_CHUNK_SIZE,
        fromUtc: params.jumpRange?.from,
        toUtc: params.jumpRange?.to,
        beforeEpochSec:
          params.jumpRange?.before !== undefined ? Number(params.jumpRange.before) : undefined,
      });

      if (gen !== this.loadGeneration) return;

      const notice = buildRangeHonestyNotice({
        timeframe: resolvedTf,
        bars: page.bars,
        unavailableRanges: page.unavailableRanges,
        coverage,
        anchor: page.anchor,
        displayTimezone: this.displayTimezone,
      });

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

  private setState(partial: Partial<ChartStoreState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener();
    }
  }
}
