import type {
  Candle,
  DailyCandleAnchor,
  Timeframe,
  WsReplayTickPayload,
} from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import {
  candleToChartBar,
  columnarToChartBars,
  type CandleFeed,
  type CandleFeedPage,
  type CandleFeedQueryOptions,
  type ChartBar,
} from './types';

export interface ReplayFeedParams {
  apiClient: Pick<AstraApiClient, 'getChartCandles'>;
  replayId: string;
  symbol: string;
  timeframe: Timeframe;
  anchor: DailyCandleAnchor;
  dataVersion: number;
  initialSeq?: number;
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

  private readonly apiClient: Pick<AstraApiClient, 'getChartCandles'>;
  private readonly subscribers = new Set<(bar: ChartBar) => void>();
  private readonly onSeqGap?: (expectedSeq: number, actualSeq: number) => void;
  private lastSeq: number;

  constructor(params: ReplayFeedParams) {
    this.apiClient = params.apiClient;
    this.replayId = params.replayId;
    this.symbol = params.symbol;
    this.timeframe = params.timeframe;
    this.lastSeq = params.initialSeq ?? 0;
    this.onSeqGap = params.onSeqGap;
    this.key = `${params.symbol}|${params.timeframe}|${params.anchor.tz}@${params.anchor.time}|v${params.dataVersion}|rpl:${params.replayId}`;
  }

  async loadHistory(options?: CandleFeedQueryOptions): Promise<CandleFeedPage> {
    const res = await this.apiClient.getChartCandles({
      symbol: this.symbol,
      timeframe: this.timeframe,
      before: options?.beforeEpochSec,
      from: options?.fromUtc,
      to: options?.toUtc,
      limit: options?.limit ?? 2000,
      replayId: this.replayId,
    });
    return {
      bars: columnarToChartBars(res),
      hasMoreLeft: res.has_more_left ?? false,
      spans: res.native_resolution_by_range ?? [],
      unavailableRanges: res.unavailable_ranges ?? [],
      anchor: res.anchor,
      dataVersion: res.data_version,
    };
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
