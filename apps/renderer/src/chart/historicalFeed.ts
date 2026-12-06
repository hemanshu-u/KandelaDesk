import type { DailyCandleAnchor, Timeframe } from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import {
  columnarToChartBars,
  type CandleFeed,
  type CandleFeedPage,
  type CandleFeedQueryOptions,
  type ChartBar,
} from './types';

class PageLruCache {
  private readonly entries = new Map<string, CandleFeedPage>();

  constructor(private readonly maxEntries = 24) {}

  get(key: string): CandleFeedPage | undefined {
    const existing = this.entries.get(key);
    if (!existing) return undefined;
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  set(key: string, page: CandleFeedPage): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, page);
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface HistoricalFeedParams {
  apiClient: Pick<KandelaApiClient, 'getChartCandles'>;
  symbol: string;
  timeframe: Timeframe;
  anchor: DailyCandleAnchor;
  dataVersion: number;
  replayId?: string;
  sharedCache?: PageLruCache;
}

/**
 * Historical CandleFeed querying `/api/v1/chart/candles` with in-memory LRU caching
 * and concurrent request deduplication.
 */
export class HistoricalCandleFeed implements CandleFeed {
  readonly key: string;
  private readonly apiClient: Pick<KandelaApiClient, 'getChartCandles'>;
  private readonly symbol: string;
  private readonly timeframe: Timeframe;
  private readonly replayId?: string;
  private readonly cache: PageLruCache;
  private readonly inflight = new Map<string, Promise<CandleFeedPage>>();
  private readonly subscribers = new Set<(bar: ChartBar) => void>();

  constructor(params: HistoricalFeedParams) {
    this.apiClient = params.apiClient;
    this.symbol = params.symbol;
    this.timeframe = params.timeframe;
    this.replayId = params.replayId;
    this.cache = params.sharedCache ?? new PageLruCache(24);
    this.key = `${params.symbol}|${params.timeframe}|${params.anchor.tz}@${params.anchor.time}|v${params.dataVersion}|rpl:${params.replayId ?? 'live'}`;
  }

  static createSharedCache(maxEntries = 24): PageLruCache {
    return new PageLruCache(maxEntries);
  }

  async loadHistory(options?: CandleFeedQueryOptions): Promise<CandleFeedPage> {
    const limit = options?.limit ?? 2000;
    const reqKey = [
      this.key,
      options?.beforeEpochSec ?? '',
      options?.fromUtc ?? '',
      options?.toUtc ?? '',
      limit,
    ].join(':');

    const cached = this.cache.get(reqKey);
    if (cached) {
      return cached;
    }

    const active = this.inflight.get(reqKey);
    if (active) {
      return active;
    }

    const promise = this.apiClient
      .getChartCandles({
        symbol: this.symbol,
        timeframe: this.timeframe,
        before: options?.beforeEpochSec,
        from: options?.fromUtc,
        to: options?.toUtc,
        limit,
        replayId: options?.replayId ?? this.replayId,
      })
      .then((res) => {
        const page: CandleFeedPage = {
          bars: columnarToChartBars(res),
          hasMoreLeft: res.has_more_left ?? false,
          spans: res.native_resolution_by_range ?? [],
          unavailableRanges: res.unavailable_ranges ?? [],
          anchor: res.anchor,
          dataVersion: res.data_version,
        };
        this.cache.set(reqKey, page);
        return page;
      })
      .finally(() => {
        this.inflight.delete(reqKey);
      });

    this.inflight.set(reqKey, promise);
    return promise;
  }

  subscribe(onBar: (bar: ChartBar) => void): () => void {
    this.subscribers.add(onBar);
    return () => {
      this.subscribers.delete(onBar);
    };
  }

  emitLiveBar(bar: ChartBar): void {
    for (const listener of this.subscribers) {
      listener(bar);
    }
  }

  reset(): void {
    this.inflight.clear();
  }
}

export type { PageLruCache };
