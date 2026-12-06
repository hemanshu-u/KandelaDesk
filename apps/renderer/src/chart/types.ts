import type {
  Candle,
  ChartCoverageResponse,
  ChartTemplateColorsSchema,
  ChartTemplateLegendOptionsSchema,
  ColumnarCandles,
  CoverageSpan,
  DailyCandleAnchor,
  Instrument,
  SymbolRangeInfo,
  Timeframe,
  UnavailableRange,
} from '@trading-astra/shared-types';

export type ChartScaleMode = 'normal' | 'log' | 'percent';

export const DEFAULT_CHART_COLORS: ChartTemplateColorsSchema = {
  up_color: null,
  down_color: null,
  wick_up_color: null,
  wick_down_color: null,
  border_up_color: null,
  border_down_color: null,
  background_color: null,
  grid_color: null,
};

export const DEFAULT_CHART_LEGEND: ChartTemplateLegendOptionsSchema = {
  show_ohlc_legend: true,
  show_indicator_legend: true,
  chart_show_trade_lines: true,
  chart_trade_label_mode: 'both',
  chart_show_trade_markers: true,
  chart_show_pending_markers: false,
  chart_show_total_pnl_chip: false,
};

export const ALL_TIMEFRAMES: readonly Timeframe[] = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1H',
  '2H',
  '4H',
  '1D',
  '1W',
  '1M',
];

export interface ChartBar {
  /** Unix UTC epoch seconds (bar open time). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  spread: number | null;
  spreadMax: number | null;
  partial: boolean;
  anchorMismatch: boolean;
  forming?: boolean;
  nativeResolution: string;
}

export interface CandleFeedPage {
  bars: ChartBar[];
  hasMoreLeft: boolean;
  spans: CoverageSpan[];
  unavailableRanges: UnavailableRange[];
  anchor: DailyCandleAnchor;
  dataVersion: number;
}

export interface CandleFeedQueryOptions {
  beforeEpochSec?: number;
  fromUtc?: string | number;
  toUtc?: string | number;
  limit?: number;
  replayId?: string;
}

/**
 * Abstract market candle feed consumed by `<ChartPane>`.
 * Historical paging (Phase 2), Replay clock (Phase 3), and Live streaming (Phase 13)
 * all implement this contract so the chart UI requires zero rewrites.
 */
export interface CandleFeed {
  readonly key: string;
  loadHistory(options?: CandleFeedQueryOptions): Promise<CandleFeedPage>;
  subscribe(onBar: (bar: ChartBar) => void): () => void;
  reset(): void;
}

export interface RangeHonestyNotice {
  severity: 'warn' | 'info';
  title: string;
  detail: string;
  suggestedTimeframe?: Timeframe;
}

export interface ViewportCommand {
  seq: number;
  mode: 'latest' | 'fit' | 'center';
  centerSec?: number;
}

export interface ChartStoreState {
  feed: CandleFeed | null;
  symbols: Instrument[];
  activeSymbol: string;
  activeTimeframe: Timeframe;
  bars: ChartBar[];
  hasMoreLeft: boolean;
  loadingInitial: boolean;
  loadingMore: boolean;
  error: string | null;
  coverage: ChartCoverageResponse | null;
  symbolRange: SymbolRangeInfo | null;
  spans: CoverageSpan[];
  unavailableRanges: UnavailableRange[];
  anchor: DailyCandleAnchor;
  dataVersion: number;
  scaleMode: ChartScaleMode;
  autoScale: boolean;
  invertScale: boolean;
  chartColors: ChartTemplateColorsSchema;
  chartLegend: ChartTemplateLegendOptionsSchema;
  activeTemplateId: string | null;
  activeTemplateName: string | null;
  hoveredBar: ChartBar | null;
  visibleRangeSec: { from: number; to: number } | null;
  focusTargetSec: number | null;
  viewportCommand: ViewportCommand | null;
  bannerNotice: RangeHonestyNotice | null;
}

export function columnarToChartBars(payload: ColumnarCandles): ChartBar[] {
  const times = payload.time ?? [];
  const opens = payload.open ?? [];
  const highs = payload.high ?? [];
  const lows = payload.low ?? [];
  const closes = payload.close ?? [];
  const volumes = payload.volume ?? [];
  const spreads = payload.spread ?? [];
  const spreadMaxs = payload.spread_max ?? [];
  const partials = payload.partial ?? [];
  const mismatches = payload.anchor_mismatch ?? [];
  const formings = payload.forming ?? [];
  const resolutions = payload.native_resolution ?? [];

  const count = times.length;
  const out: ChartBar[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = times[i];
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (
      t === undefined ||
      o === undefined ||
      h === undefined ||
      l === undefined ||
      c === undefined
    ) {
      continue;
    }
    out.push({
      time: t,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: volumes[i] ?? null,
      spread: spreads[i] ?? null,
      spreadMax: spreadMaxs[i] ?? null,
      partial: partials[i] ?? false,
      anchorMismatch: mismatches[i] ?? false,
      forming: formings[i] ?? false,
      nativeResolution: resolutions[i] ?? payload.timeframe,
    });
  }
  return out;
}

export function candleToChartBar(candle: Candle): ChartBar {
  const epochSec = Math.floor(Date.parse(candle.time_utc) / 1000);
  return {
    time: Number.isFinite(epochSec) ? epochSec : 0,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume ?? null,
    spread: candle.spread ?? null,
    spreadMax: candle.spread_max ?? null,
    partial: candle.partial ?? false,
    anchorMismatch: candle.anchor_mismatch ?? false,
    forming: candle.forming ?? false,
    nativeResolution: candle.native_resolution,
  };
}
