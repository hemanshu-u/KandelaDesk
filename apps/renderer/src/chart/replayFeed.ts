import type {
  Candle,
  DailyCandleAnchor,
  Timeframe,
  WsReplayTickPayload,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import type { PageLruCache } from './historicalFeed';
import {
  candleToChartBar,
  columnarToChartBars,
  type CandleFeed,
  type CandleFeedPage,
  type CandleFeedQueryOptions,
  type ChartBar,
} from './types';

export interface ReplayFeedParams {
  apiClient: Pick<KandelaApiClient, 'getChartCandles'>;
  replayId: string;
  symbol: string;
  timeframe: Timeframe;
  anchor: DailyCandleAnchor;
  dataVersion: number;
  initialSeq?: number;
  cacheStateKey?: string;
  sharedCache?: PageLruCache;
  onSeqGap?: (expectedSeq: number, actualSeq: number) => void;
}

/**
 * Replay CandleFeed implementing `CandleFeed` over server-enforced zero-look-ahead
 * historical pages and real-time `replay.tick` / step tail updates.
 */
export class ReplayCandleFeed implements CandleFeed {
  readonly key: string;
  readonly replayId: string;
  readonly symbol: string;
  readonly timeframe: Timeframe;

  private readonly apiClient: Pick<KandelaApiClient, 'getChartCandles'>;
  private readonly subscribers = new Set<(bar: ChartBar) => void>();
  private readonly onSeqGap?: (expectedSeq: number, actualSeq: number) => void;
  private readonly sharedCache?: PageLruCache;
  private readonly cacheStateKey?: string;
  private readonly inflight = new Map<string, Promise<CandleFeedPage>>();
  private lastSeq: number;

  constructor(params: ReplayFeedParams) {
    this.apiClient = params.apiClient;
    this.replayId = params.replayId;
    this.symbol = params.symbol;
    this.timeframe = params.timeframe;
    this.lastSeq = params.initialSeq ?? 0;
    this.cacheStateKey = params.cacheStateKey;
    this.sharedCache = params.sharedCache;
    this.onSeqGap = params.onSeqGap;
    this.key = `${params.symbol}|${params.timeframe}|${params.anchor.tz}@${params.anchor.time}|v${params.dataVersion}|rpl:${params.replayId}`;
  }

  async loadHistory(options?: CandleFeedQueryOptions): Promise<CandleFeedPage> {
    const limit = options?.limit ?? 2000;
    const stateTag = this.cacheStateKey ?? `seq:${this.lastSeq}`;
    const cacheKey = [
      this.key,
      stateTag,
      options?.beforeEpochSec ?? '',
      options?.fromUtc ?? '',
      options?.toUtc ?? '',
      limit,
    ].join('|');

    const cached = this.sharedCache?.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = this.inflight.get(cacheKey);
    if (pending) {
      return pending;
    }

    const req = this.apiClient
      .getChartCandles({
        symbol: this.symbol,
        timeframe: this.timeframe,
        before: options?.beforeEpochSec,
        from: options?.fromUtc,
        to: options?.toUtc,
        limit,
        replayId: this.replayId,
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
        this.sharedCache?.set(cacheKey, page);
        return page;
      })
      .finally(() => {
        this.inflight.delete(cacheKey);
      });

    this.inflight.set(cacheKey, req);
    return req;
  }

  subscribe(onBar: (bar: ChartBar) => void): () => void {
    this.subscribers.add(onBar);
    return () => {
      this.subscribers.delete(onBar);
    };
  }

  reset(): void {
    this.lastSeq = 0;
  }

  trackSeq(seq: number): boolean {
    if (this.lastSeq > 0 && seq > this.lastSeq + 1) {
      const expected = this.lastSeq + 1;
      this.lastSeq = seq;
      this.onSeqGap?.(expected, seq);
      return false;
    }
    if (seq > this.lastSeq) {
      this.lastSeq = seq;
    }
    return true;
  }

  emitTailCandle(candle: Candle): void {
    const chartBar = candleToChartBar(candle);
    for (const listener of this.subscribers) {
      listener(chartBar);
    }
  }

  ingestWsTick(payload: WsReplayTickPayload): void {
    this.trackSeq(payload.seq);
    if (payload.tail_candle) {
      this.emitTailCandle(payload.tail_candle);
    }
  }
}
