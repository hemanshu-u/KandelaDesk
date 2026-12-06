import Decimal from 'decimal.js';
import type {
  ChartDrawingSchema,
  DrawingAnchorSchema,
  DrawingToolType,
  Timeframe,
} from '@trading-astra/shared-types';
import type { ChartBar } from '../chart/types';
import { formatPrice, parseDecimal, snapPriceToTick } from '../trading/decimalMath';
import {
  DEFAULT_BASE_DRAWING_PROPS,
  DEFAULT_FIB_EXTENSION_LEVELS,
  DEFAULT_FIB_RETRACEMENT_LEVELS,
  type ChartTimeMetrics,
  type DrawingHandlePoint,
  type DrawingHitResult,
  type DrawingProps,
  type FibLevelConfig,
  type MeasureMetrics,
} from './types';

export const DRAWING_HIT_TOLERANCE_PX = 8;

const TIMEFRAME_SECONDS_MAP: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1H': 3600,
  '2H': 7200,
  '4H': 14400,
  '1D': 86400,
  '1W': 604800,
  '1M': 2592000,
};

export function timeframeToSeconds(tf: Timeframe): number {
  return TIMEFRAME_SECONDS_MAP[tf] ?? 60;
}

export function isoUtcToEpochSec(iso: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 0;
  return Math.round(ms / 1000);
}

export function epochSecToIsoUtc(epochSec: number): string {
  const safe = Number.isFinite(epochSec) ? Math.round(epochSec) : 0;
  return new Date(safe * 1000).toISOString();
}

const EMPTY_FIB_LEVELS: FibLevelConfig[] = [];

export function normalizeDrawingProps(
  toolType: DrawingToolType,
  raw: Record<string, unknown> | undefined,
  toolDefault?: Partial<DrawingProps>,
): DrawingProps {
  const isFib = toolType === 'fib_retracement' || toolType === 'fib_extension';
  const fibDefault =
    toolType === 'fib_extension' ? DEFAULT_FIB_EXTENSION_LEVELS : DEFAULT_FIB_RETRACEMENT_LEVELS;
  const src: Record<string, unknown> = {
    ...DEFAULT_BASE_DRAWING_PROPS,
    ...(toolDefault ?? {}),
    ...(raw ?? {}),
  };

  let fibLevels = EMPTY_FIB_LEVELS;
  if (isFib) {
    const fibRaw = Array.isArray(src.fibLevels) ? src.fibLevels : fibDefault;
    const parsed = fibRaw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({
        ratio:
          typeof item.ratio === 'string' || typeof item.ratio === 'number'
            ? String(item.ratio)
            : '0',
        color: typeof item.color === 'string' && item.color ? item.color : '#94a3b8',
        enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
      }));
    fibLevels = parsed.length > 0 ? parsed : fibDefault.map((lvl) => ({ ...lvl }));
  }

  const widthNum = typeof src.width === 'number' && Number.isFinite(src.width) ? src.width : 2;
  const opacityNum =
    typeof src.opacity === 'number' && Number.isFinite(src.opacity) ? src.opacity : 1;
  const fillOpacityNum =
    typeof src.fillOpacity === 'number' && Number.isFinite(src.fillOpacity) ? src.fillOpacity : 0.14;
  const fontSizeNum =
    typeof src.fontSize === 'number' && Number.isFinite(src.fontSize) ? src.fontSize : 13;

  return {
    color: typeof src.color === 'string' && src.color ? src.color : DEFAULT_BASE_DRAWING_PROPS.color,
    width: Math.max(1, Math.min(8, Math.round(widthNum))),
    dash:
      src.dash === 'dashed' || src.dash === 'dotted' || src.dash === 'solid'
        ? src.dash
        : 'solid',
    opacity: Math.max(0.1, Math.min(1, opacityNum)),
    fillColor:
      typeof src.fillColor === 'string' && src.fillColor
        ? src.fillColor
        : typeof src.color === 'string' && src.color
          ? src.color
          : DEFAULT_BASE_DRAWING_PROPS.fillColor,
    fillOpacity: Math.max(0, Math.min(0.85, fillOpacityNum)),
    fontSize: Math.max(10, Math.min(28, Math.round(fontSizeNum))),
    text: typeof src.text === 'string' ? src.text : 'Note',
    extendLeft: Boolean(src.extendLeft),
    extendRight: Boolean(src.extendRight),
    showPriceLabels: src.showPriceLabels === undefined ? true : Boolean(src.showPriceLabels),
    showPercentLabels: src.showPercentLabels === undefined ? true : Boolean(src.showPercentLabels),
    fibLevels,
  };
}

export function isDrawingVisibleOnTimeframe(
  drawing: ChartDrawingSchema,
  tf: Timeframe,
): boolean {
  if (drawing.hidden) return false;
  if (!drawing.visible_timeframes || drawing.visible_timeframes.length === 0) return true;
  return drawing.visible_timeframes.includes(tf);
}

/** Binary search for the bar with greatest `time <= targetTime` (or `-1` if before first bar). */
export function findBarIndexAtOrBefore(bars: readonly ChartBar[], targetTime: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bar = bars[mid];
    if (!bar) break;
    if (bar.time <= targetTime) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function findNearestBarIndex(bars: readonly ChartBar[], targetTime: number): number {
  if (bars.length === 0) return -1;
  const idx = findBarIndexAtOrBefore(bars, targetTime);
  if (idx < 0) return 0;
  if (idx >= bars.length - 1) return bars.length - 1;
  const left = bars[idx];
  const right = bars[idx + 1];
  if (!left || !right) return idx;
  return Math.abs(targetTime - left.time) <= Math.abs(right.time - targetTime) ? idx : idx + 1;
}

function resolveEffectiveBarSpacing(metrics: ChartTimeMetrics): number {
  const len = metrics.bars.length;
  if (len >= 2) {
    const xLast = metrics.logicalToCoordinate(len - 1);
    const xPrev = metrics.logicalToCoordinate(len - 2);
    if (xLast !== null && xPrev !== null && Number.isFinite(xLast - xPrev) && xLast - xPrev > 0.25) {
      return xLast - xPrev;
    }
  }
  return metrics.barSpacing > 0.25 ? metrics.barSpacing : 8;
}

/**
 * Map a UTC epoch timestamp to chart X pixels across timeframes, gaps, weekends, and future space.
 * Handles exact bars, intra-bar multi-TF positions, weekend/gap nearest-bar snapping, and right-margin extrapolation.
 */
export function timeSecToX(timeSec: number, metrics: ChartTimeMetrics): number | null {
  const { bars, timeframeSeconds } = metrics;
  if (!Number.isFinite(timeSec) || timeframeSeconds <= 0) return null;
  if (bars.length === 0) {
    return metrics.timeToCoordinate(timeSec);
  }

  const firstBar = bars[0];
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  if (!firstBar || !lastBar) return null;

  const spacing = resolveEffectiveBarSpacing(metrics);

  // Left of first loaded bar -> extrapolate by bar spacing.
  if (timeSec < firstBar.time) {
    const firstX = metrics.logicalToCoordinate(0) ?? metrics.timeToCoordinate(firstBar.time);
    if (firstX === null) return null;
    const deltaBars = (firstBar.time - timeSec) / timeframeSeconds;
    return firstX - deltaBars * spacing;
  }

  // Future region right of last loaded bar -> extrapolate by bar spacing.
  if (timeSec > lastBar.time) {
    const lastX =
      metrics.logicalToCoordinate(lastIdx) ??
      metrics.timeToCoordinate(lastBar.time) ??
      metrics.lastBarX;
    if (lastX === null) return null;
    const deltaBars = (timeSec - lastBar.time) / timeframeSeconds;
    return lastX + deltaBars * spacing;
  }

  const lo = findBarIndexAtOrBefore(bars, timeSec);
  if (lo < 0) return null;
  const leftBar = bars[lo];
  if (!leftBar) return null;
  if (leftBar.time === timeSec || lo === lastIdx) {
    return metrics.logicalToCoordinate(lo) ?? metrics.timeToCoordinate(leftBar.time);
  }

  const hi = lo + 1;
  const rightBar = bars[hi];
  if (!rightBar) {
    return metrics.logicalToCoordinate(lo) ?? metrics.timeToCoordinate(leftBar.time);
  }

  const dt = rightBar.time - leftBar.time;
  // Weekend / holiday / sparse gap -> snap anchor visually to nearest bar position.
  if (dt > timeframeSeconds * 1.5 || dt <= 0) {
    const nearestIdx =
      Math.abs(timeSec - leftBar.time) <= Math.abs(rightBar.time - timeSec) ? lo : hi;
    const nearestBar = bars[nearestIdx];
    return (
      metrics.logicalToCoordinate(nearestIdx) ??
      (nearestBar ? metrics.timeToCoordinate(nearestBar.time) : null)
    );
  }

  // Normal continuous bars across lower/higher timeframes -> interpolate smoothly inside the bar span.
  const xLo = metrics.logicalToCoordinate(lo) ?? metrics.timeToCoordinate(leftBar.time);
  const xHi = metrics.logicalToCoordinate(hi) ?? metrics.timeToCoordinate(rightBar.time);
  if (xLo !== null && xHi !== null) {
    const frac = (timeSec - leftBar.time) / dt;
    return xLo + frac * (xHi - xLo);
  }
  if (xLo !== null) {
    const frac = (timeSec - leftBar.time) / dt;
    return xLo + frac * spacing;
  }
  if (xHi !== null) {
    const frac = (rightBar.time - timeSec) / dt;
    return xHi - frac * spacing;
  }
  return null;
}

/**
 * Map a chart pixel X back to UTC epoch seconds, snapping onto bars inside data,
 * resolving gaps cleanly, and extrapolating timestamps in future/past margins.
 */
export function xToTimeSec(x: number, metrics: ChartTimeMetrics): number | null {
  const { bars, timeframeSeconds } = metrics;
  if (!Number.isFinite(x) || timeframeSeconds <= 0) return null;

  if (bars.length === 0) {
    return metrics.coordinateToTime(x);
  }

  const firstBar = bars[0];
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  if (!firstBar || !lastBar) return null;

  const spacing = resolveEffectiveBarSpacing(metrics);
  const logical = metrics.coordinateToLogical(x);

  if (logical !== null && Number.isFinite(logical)) {
    if (logical > lastIdx + 0.5) {
      const futureBars = Math.round(logical - lastIdx);
      return lastBar.time + futureBars * timeframeSeconds;
    }
    if (logical < -0.5) {
      const pastBars = Math.round(-logical);
      return firstBar.time - pastBars * timeframeSeconds;
    }
    const clampedIdx = Math.max(0, Math.min(lastIdx, Math.round(logical)));
    const bar = bars[clampedIdx];
    return bar ? bar.time : null;
  }

  // Fallback for synthetic metrics without coordinateToLogical:
  const lastX =
    metrics.logicalToCoordinate(lastIdx) ??
    metrics.timeToCoordinate(lastBar.time) ??
    metrics.lastBarX;
  const firstX = metrics.logicalToCoordinate(0) ?? metrics.timeToCoordinate(firstBar.time);

  if (lastX !== null && x > lastX + spacing * 0.5) {
    const futureBars = Math.round((x - lastX) / spacing);
    return lastBar.time + futureBars * timeframeSeconds;
  }
  if (firstX !== null && x < firstX - spacing * 0.5) {
    const pastBars = Math.round((firstX - x) / spacing);
    return firstBar.time - pastBars * timeframeSeconds;
  }

  const direct = metrics.coordinateToTime(x);
  if (direct !== null) return direct;

  if (firstX !== null && lastX !== null && lastX > firstX) {
    const ratio = (x - firstX) / (lastX - firstX);
    const idx = Math.max(0, Math.min(lastIdx, Math.round(ratio * lastIdx)));
    return bars[idx]?.time ?? null;
  }
  return lastBar.time;
}

export interface FastPriceSnapper {
  snap: (rawPrice: number) => { priceNum: number; priceStr: string };
}

/**
 * Create a fast numeric tick snapper for live 60/120Hz mousemove frames.
 * Exact Decimal snapping runs on pointerdown/commit; this avoids Decimal heap allocations per pixel.
 */
export function createFastPriceSnapper(tickSize: string, digits: number): FastPriceSnapper {
  const dp = Math.max(0, Math.min(10, Math.trunc(digits)));
  const step = Number(tickSize);
  const useNumeric = Number.isFinite(step) && step > 0;
  const invStep = useNumeric ? 1 / step : 0;

  return {
    snap: (rawPrice: number) => {
      if (useNumeric && Number.isFinite(rawPrice)) {
        const snappedRaw = Math.round(rawPrice * invStep) / invStep;
        const priceStr = snappedRaw.toFixed(dp);
        const priceNum = Number(priceStr);
        if (Number.isFinite(priceNum)) {
          return { priceNum, priceStr };
        }
      }
      const priceStr =
        snapPriceToTick(rawPrice, tickSize, dp) ?? formatPrice(rawPrice, dp);
      const parsed = Number(priceStr);
      return {
        priceNum: Number.isFinite(parsed) ? parsed : rawPrice,
        priceStr,
      };
    },
  };
}

export interface MagnetSnapInput {
  pointerX: number;
  pointerY: number;
  rawTimeSec: number;
  rawPriceNum: number;
  magnetActive: boolean;
  tickSize: string;
  digits: number;
  metrics: ChartTimeMetrics;
  fastSnapper?: FastPriceSnapper;
}

export interface MagnetSnapOutput {
  timeSec: number;
  priceStr: string;
  priceNum: number;
  snappedToOhlc: boolean;
}

/** Snap pointer coordinates to tick size always, and to candle OHLC when magnet is active. */
export function applyMagnetSnap(input: MagnetSnapInput): MagnetSnapOutput {
  const snapValue = (val: number): { priceNum: number; priceStr: string } => {
    if (input.fastSnapper) {
      return input.fastSnapper.snap(val);
    }
    const tickSnapped =
      snapPriceToTick(val, input.tickSize, input.digits) ?? formatPrice(val, input.digits);
    const num = Number(tickSnapped);
    return {
      priceStr: tickSnapped,
      priceNum: Number.isFinite(num) ? num : val,
    };
  };

  const baseSnap = snapValue(input.rawPriceNum);

  if (!input.magnetActive || input.metrics.bars.length === 0) {
    return {
      timeSec: input.rawTimeSec,
      priceStr: baseSnap.priceStr,
      priceNum: baseSnap.priceNum,
      snappedToOhlc: false,
    };
  }

  const nearestIdx = findNearestBarIndex(input.metrics.bars, input.rawTimeSec);
  const bar = nearestIdx >= 0 ? input.metrics.bars[nearestIdx] : undefined;
  if (!bar) {
    return {
      timeSec: input.rawTimeSec,
      priceStr: baseSnap.priceStr,
      priceNum: baseSnap.priceNum,
      snappedToOhlc: false,
    };
  }

  // Only magnet-snap to OHLC if pointer is reasonably near that candle column (<= 40px horizontally).
  const barX = timeSecToX(bar.time, input.metrics);
  if (barX !== null && Math.abs(barX - input.pointerX) > 40) {
    return {
      timeSec: input.rawTimeSec,
      priceStr: baseSnap.priceStr,
      priceNum: baseSnap.priceNum,
      snappedToOhlc: false,
    };
  }

  const candidates = [bar.open, bar.high, bar.low, bar.close];
  let bestCandidate = bar.close;
  let bestDistPx = Infinity;

  for (const candPrice of candidates) {
    const candY = input.metrics.priceToCoordinate(candPrice);
    if (candY !== null) {
      const d = Math.abs(candY - input.pointerY);
      if (d < bestDistPx) {
        bestDistPx = d;
        bestCandidate = candPrice;
      }
    } else {
      const dPrice = Math.abs(candPrice - input.rawPriceNum);
      if (dPrice < bestDistPx) {
        bestDistPx = dPrice;
        bestCandidate = candPrice;
      }
    }
  }

  const ohlcSnap = snapValue(bestCandidate);

  return {
    timeSec: bar.time,
    priceStr: ohlcSnap.priceStr,
    priceNum: ohlcSnap.priceNum,
    snappedToOhlc: true,
  };
}

export interface ComputedFibLevel {
  ratio: string;
  ratioNum: number;
  color: string;
  priceStr: string;
  priceNum: number;
  percentLabel: string;
}

/**
 * Compute Fib Retracement price levels from `(p1, p2)` using exact Decimal math.
 * level(r) = p2 - r * (p2 - p1) so r=0 sits at anchor 2 (end) and r=1 sits at anchor 1 (start).
 */
export function computeFibRetracementLevels(
  p1Str: string,
  p2Str: string,
  levels: readonly FibLevelConfig[],
  digits: number,
  tickSize?: string,
): ComputedFibLevel[] {
  const p1 = parseDecimal(p1Str);
  const p2 = parseDecimal(p2Str);
  if (!p1 || !p2) return [];
  const diff = p2.minus(p1);
  const out: ComputedFibLevel[] = [];

  for (const lvl of levels) {
    if (!lvl.enabled) continue;
    const r = parseDecimal(lvl.ratio);
    if (!r) continue;
    const rawLevel = p2.minus(diff.times(r));
    const formatted =
      (tickSize ? snapPriceToTick(rawLevel, tickSize, digits) : null) ??
      rawLevel.toFixed(Math.max(0, Math.min(10, Math.trunc(digits))), Decimal.ROUND_HALF_UP);
    const pct = r.times(100);
    const pctLabel = `${pct.isInteger() ? pct.toFixed(0) : pct.toFixed(1)}%`;
    out.push({
      ratio: lvl.ratio,
      ratioNum: r.toNumber(),
      color: lvl.color,
      priceStr: formatted,
      priceNum: rawLevel.toNumber(),
      percentLabel: pctLabel,
    });
  }
  return out;
}

/**
 * Compute Trend-Based Fib Extension levels from 3 anchors `(p1, p2, p3)` using exact Decimal math.
 * level(r) = p3 + r * (p2 - p1).
 */
export function computeFibExtensionLevels(
  p1Str: string,
  p2Str: string,
  p3Str: string,
  levels: readonly FibLevelConfig[],
  digits: number,
  tickSize?: string,
): ComputedFibLevel[] {
  const p1 = parseDecimal(p1Str);
  const p2 = parseDecimal(p2Str);
  const p3 = parseDecimal(p3Str);
  if (!p1 || !p2 || !p3) return [];
  const impulse = p2.minus(p1);
  const out: ComputedFibLevel[] = [];

  for (const lvl of levels) {
    if (!lvl.enabled) continue;
    const r = parseDecimal(lvl.ratio);
    if (!r) continue;
    const rawLevel = p3.plus(impulse.times(r));
    const formatted =
      (tickSize ? snapPriceToTick(rawLevel, tickSize, digits) : null) ??
      rawLevel.toFixed(Math.max(0, Math.min(10, Math.trunc(digits))), Decimal.ROUND_HALF_UP);
    const pct = r.times(100);
    const pctLabel = `${pct.isInteger() ? pct.toFixed(0) : pct.toFixed(1)}%`;
    out.push({
      ratio: lvl.ratio,
      ratioNum: r.toNumber(),
      color: lvl.color,
      priceStr: formatted,
      priceNum: rawLevel.toNumber(),
      percentLabel: pctLabel,
    });
  }
  return out;
}

/** Compute Decimal price delta, signed pips, %, bars count, and elapsed time for Measure ruler. */
export function computeMeasureMetrics(params: {
  start: DrawingAnchorSchema;
  end: DrawingAnchorSchema;
  bars: readonly ChartBar[];
  timeframeSeconds: number;
  digits: number;
  pipSize: string;
}): MeasureMetrics {
  const p1 = parseDecimal(params.start.price) ?? new Decimal(0);
  const p2 = parseDecimal(params.end.price) ?? new Decimal(0);
  const diff = p2.minus(p1);
  const isPositive = diff.gte(0);
  const dp = Math.max(0, Math.min(10, Math.trunc(params.digits)));
  const sign = diff.isZero() ? '' : diff.gt(0) ? '+' : '-';

  const priceDeltaStr = `${sign}${diff.abs().toFixed(dp, Decimal.ROUND_HALF_UP)}`;

  let percentDeltaStr = '0.00%';
  if (!p1.isZero()) {
    const pct = diff.div(p1).times(100);
    percentDeltaStr = `${sign}${pct.abs().toFixed(2, Decimal.ROUND_HALF_UP)}%`;
  }

  const pip = parseDecimal(params.pipSize);
  let pipsDeltaStr = '0.0p';
  if (pip && pip.gt(0)) {
    const pips = diff.div(pip);
    pipsDeltaStr = `${sign}${pips.abs().toFixed(1, Decimal.ROUND_HALF_UP)}p`;
  }

  const t1 = isoUtcToEpochSec(params.start.time_utc);
  const t2 = isoUtcToEpochSec(params.end.time_utc);
  const minT = Math.min(t1, t2);
  const maxT = Math.max(t1, t2);

  let barCount = 0;
  if (params.bars.length > 0) {
    const i1 = findNearestBarIndex(params.bars, minT);
    const i2 = findNearestBarIndex(params.bars, maxT);
    if (i1 >= 0 && i2 >= 0) {
      barCount = Math.abs(i2 - i1);
    }
  } else if (params.timeframeSeconds > 0) {
    barCount = Math.round(Math.abs(t2 - t1) / params.timeframeSeconds);
  }

  const elapsedSec = Math.abs(t2 - t1);
  const durationLabel = formatDurationCompact(elapsedSec);

  return {
    priceDeltaStr,
    percentDeltaStr,
    pipsDeltaStr,
    barCount,
    durationLabel,
    isPositive,
  };
}

function formatDurationCompact(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  if (s < 60) return `${s}s`;
  const totalMin = Math.floor(s / 60);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export function anchorsToScreenPoints(
  anchors: readonly DrawingAnchorSchema[],
  metrics: ChartTimeMetrics,
): ScreenPoint[] | null {
  const out: ScreenPoint[] = [];
  for (const a of anchors) {
    const tSec = isoUtcToEpochSec(a.time_utc);
    const pNum = Number(a.price);
    const x = timeSecToX(tSec, metrics);
    const y = Number.isFinite(pNum) ? metrics.priceToCoordinate(pNum) : null;
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }
    out.push({ x, y });
  }
  return out;
}

/**
 * Zero-allocation screen point projector using pre-parsed epoch/price arrays
 * and a per-frame X cache map (`0` Date.parse, `0` heap objects).
 */
export function anchorsEpochToScreenPoints(
  epochs: readonly number[],
  prices: readonly number[],
  metrics: ChartTimeMetrics,
  scratch: ScreenPoint[],
  xCache?: Map<number, number | null>,
): number {
  const count = epochs.length;
  for (let i = 0; i < count; i += 1) {
    const tSec = epochs[i] ?? 0;
    const pNum = prices[i] ?? Number.NaN;
    let x: number | null;
    if (xCache) {
      const cached = xCache.get(tSec);
      if (cached !== undefined) {
        x = cached;
      } else {
        x = timeSecToX(tSec, metrics);
        xCache.set(tSec, x);
      }
    } else {
      x = timeSecToX(tSec, metrics);
    }
    const y = Number.isFinite(pNum) ? metrics.priceToCoordinate(pNum) : null;
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      return -1;
    }
    const slot = scratch[i];
    if (slot) {
      slot.x = x;
      slot.y = y;
    } else {
      scratch[i] = { x, y };
    }
  }
  return count;
}

/** Distance from point `(px, py)` to segment `(x1, y1)-(x2, y2)`. */
export function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/** Distance from point `(px, py)` to ray starting at `(x1, y1)` through `(x2, y2)`. */
export function distanceToRay(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, ((px - x1) * dx + (py - y1) * dy) / lenSq);
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/** Distance from point `(px, py)` to infinite line through `(x1, y1)` and `(x2, y2)`. */
export function distanceToLine(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) {
    return Math.hypot(px - x1, py - y1);
  }
  return Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / len;
}

function pointInParallelogram(
  px: number,
  py: number,
  p1: ScreenPoint,
  p2: ScreenPoint,
  p3: ScreenPoint,
): boolean {
  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  const wx = p3.x - p1.x;
  const wy = p3.y - p1.y;
  const det = vx * wy - vy * wx;
  if (Math.abs(det) < 1e-6) return false;
  const rx = px - p1.x;
  const ry = py - p1.y;
  const u = (rx * wy - ry * wx) / det;
  const v = (vx * ry - vy * rx) / det;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
}

/** Zero-allocation geometric hit-test operating directly on projected screen points & cached props. */
export function hitTestPreparedDrawing(params: {
  toolType: DrawingToolType;
  props: DrawingProps;
  pts: readonly ScreenPoint[];
  ptCount: number;
  anchors?: readonly DrawingAnchorSchema[];
  fibLevels?: readonly ComputedFibLevel[] | null;
  px: number;
  py: number;
  metrics: ChartTimeMetrics;
  digits: number;
  tickSize: string;
  tolerance?: number;
}): boolean {
  const {
    toolType,
    props,
    pts,
    ptCount,
    anchors,
    fibLevels,
    px,
    py,
    metrics,
    digits,
    tickSize,
    tolerance = DRAWING_HIT_TOLERANCE_PX,
  } = params;
  if (ptCount <= 0) return false;
  const p1 = pts[0];
  const p2 = ptCount >= 2 ? pts[1] : undefined;
  const p3 = ptCount >= 3 ? pts[2] : undefined;
  if (!p1) return false;

  switch (toolType) {
    case 'horizontal_line':
      return Math.abs(py - p1.y) <= tolerance;
    case 'vertical_line':
      return Math.abs(px - p1.x) <= tolerance;
    case 'trendline':
      if (!p2) return false;
      if (props.extendLeft && props.extendRight) {
        return distanceToLine(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance;
      }
      if (props.extendRight) {
        return distanceToRay(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance;
      }
      if (props.extendLeft) {
        return distanceToRay(px, py, p2.x, p2.y, p1.x, p1.y) <= tolerance;
      }
      return distanceToSegment(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance;
    case 'ray':
      if (!p2) return false;
      return distanceToRay(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance;
    case 'arrow':
      if (!p2) return false;
      return distanceToSegment(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance;
    case 'rectangle': {
      if (!p2) return false;
      const minX = Math.min(p1.x, p2.x);
      const maxX = Math.max(p1.x, p2.x);
      const minY = Math.min(p1.y, p2.y);
      const maxY = Math.max(p1.y, p2.y);
      if (props.fillOpacity > 0 && px >= minX && px <= maxX && py >= minY && py <= maxY) {
        return true;
      }
      return (
        distanceToSegment(px, py, minX, minY, maxX, minY) <= tolerance ||
        distanceToSegment(px, py, maxX, minY, maxX, maxY) <= tolerance ||
        distanceToSegment(px, py, maxX, maxY, minX, maxY) <= tolerance ||
        distanceToSegment(px, py, minX, maxY, minX, minY) <= tolerance
      );
    }
    case 'parallel_channel': {
      if (!p2 || !p3) return false;
      const p4: ScreenPoint = { x: p3.x + (p2.x - p1.x), y: p3.y + (p2.y - p1.y) };
      if (props.fillOpacity > 0 && pointInParallelogram(px, py, p1, p2, p3)) {
        return true;
      }
      const mid1: ScreenPoint = { x: (p1.x + p3.x) / 2, y: (p1.y + p3.y) / 2 };
      const mid2: ScreenPoint = { x: (p2.x + p4.x) / 2, y: (p2.y + p4.y) / 2 };
      const distCheck = props.extendRight
        ? (a: ScreenPoint, b: ScreenPoint) => distanceToRay(px, py, a.x, a.y, b.x, b.y) <= tolerance
        : (a: ScreenPoint, b: ScreenPoint) => distanceToSegment(px, py, a.x, a.y, b.x, b.y) <= tolerance;
      return distCheck(p1, p2) || distCheck(p3, p4) || distCheck(mid1, mid2);
    }
    case 'fib_retracement': {
      if (!p2) return false;
      if (distanceToSegment(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance) return true;
      const xLeft = props.extendLeft ? 0 : Math.min(p1.x, p2.x);
      const xRight = props.extendRight ? Math.max(metrics.plotWidth, xLeft) : Math.max(p1.x, p2.x);
      if (px < xLeft - tolerance || px > xRight + tolerance) return false;
      const lvls =
        fibLevels ??
        (anchors?.[0] && anchors[1]
          ? computeFibRetracementLevels(
              anchors[0].price,
              anchors[1].price,
              props.fibLevels,
              digits,
              tickSize,
            )
          : EMPTY_COMPUTED_FIB);
      for (const lvl of lvls) {
        const ly = metrics.priceToCoordinate(lvl.priceNum);
        if (ly !== null && Math.abs(py - ly) <= tolerance) return true;
      }
      return false;
    }
    case 'fib_extension': {
      if (!p2 || !p3) return false;
      if (
        distanceToSegment(px, py, p1.x, p1.y, p2.x, p2.y) <= tolerance ||
        distanceToSegment(px, py, p2.x, p2.y, p3.x, p3.y) <= tolerance
      ) {
        return true;
      }
      const xLeft = props.extendLeft ? 0 : Math.min(p1.x, p2.x, p3.x);
      const xRight = props.extendRight
        ? Math.max(metrics.plotWidth, xLeft)
        : Math.max(p1.x, p2.x, p3.x);
      if (px < xLeft - tolerance || px > xRight + tolerance) return false;
      const lvls =
        fibLevels ??
        (anchors?.[0] && anchors[1] && anchors[2]
          ? computeFibExtensionLevels(
              anchors[0].price,
              anchors[1].price,
              anchors[2].price,
              props.fibLevels,
              digits,
              tickSize,
            )
          : EMPTY_COMPUTED_FIB);
      for (const lvl of lvls) {
        const ly = metrics.priceToCoordinate(lvl.priceNum);
        if (ly !== null && Math.abs(py - ly) <= tolerance) return true;
      }
      return false;
    }
    case 'text': {
      const lines = (props.text || 'Note').split('\n');
      const maxChars = lines.reduce((m, line) => Math.max(m, line.length), 1);
      const boxW = Math.max(56, maxChars * props.fontSize * 0.62 + 16);
      const boxH = Math.max(24, lines.length * (props.fontSize + 4) + 10);
      return (
        px >= p1.x - tolerance &&
        px <= p1.x + boxW + tolerance &&
        py >= p1.y - boxH / 2 - tolerance &&
        py <= p1.y + boxH / 2 + tolerance
      );
    }
    default:
      return false;
  }
}

const EMPTY_COMPUTED_FIB: ComputedFibLevel[] = [];

export function hitTestSingleDrawing(
  drawing: ChartDrawingSchema,
  px: number,
  py: number,
  metrics: ChartTimeMetrics,
  digits: number,
  tickSize: string,
  tolerance = DRAWING_HIT_TOLERANCE_PX,
): boolean {
  const pts = anchorsToScreenPoints(drawing.anchors, metrics);
  if (!pts || pts.length === 0) return false;
  const props = normalizeDrawingProps(drawing.tool_type, drawing.props);
  return hitTestPreparedDrawing({
    toolType: drawing.tool_type,
    props,
    pts,
    ptCount: pts.length,
    anchors: drawing.anchors,
    px,
    py,
    metrics,
    digits,
    tickSize,
    tolerance,
  });
}

/** Compute screen-space resize/drag handle positions (including 8-handle rectangles). */
export function getDrawingHandlePoints(
  toolType: DrawingToolType,
  pts: readonly ScreenPoint[],
  ptCount = pts.length,
  metrics?: Pick<ChartTimeMetrics, 'plotWidth' | 'plotHeight'>,
): DrawingHandlePoint[] {
  if (ptCount <= 0) return [];
  if (toolType === 'rectangle' && ptCount >= 2 && pts[0] && pts[1]) {
    const minX = Math.min(pts[0].x, pts[1].x);
    const maxX = Math.max(pts[0].x, pts[1].x);
    const minY = Math.min(pts[0].y, pts[1].y);
    const maxY = Math.max(pts[0].y, pts[1].y);
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    return [
      { index: 0, x: minX, y: minY, cursor: 'nwse-resize' },
      { index: 1, x: maxX, y: minY, cursor: 'nesw-resize' },
      { index: 2, x: maxX, y: maxY, cursor: 'nwse-resize' },
      { index: 3, x: minX, y: maxY, cursor: 'nesw-resize' },
      { index: 4, x: midX, y: minY, cursor: 'ns-resize' },
      { index: 5, x: midX, y: maxY, cursor: 'ns-resize' },
      { index: 6, x: minX, y: midY, cursor: 'ew-resize' },
      { index: 7, x: maxX, y: midY, cursor: 'ew-resize' },
    ];
  }
  if (toolType === 'horizontal_line' && pts[0]) {
    const plotW = metrics?.plotWidth ?? 800;
    const cx = Math.max(48, Math.min(Math.max(48, plotW - 88), pts[0].x));
    return [{ index: 0, x: cx, y: pts[0].y, cursor: 'ns-resize' }];
  }
  if (toolType === 'vertical_line' && pts[0]) {
    const plotH = metrics?.plotHeight ?? 400;
    const cy = Math.max(36, Math.min(Math.max(36, plotH - 36), pts[0].y));
    return [{ index: 0, x: pts[0].x, y: cy, cursor: 'ew-resize' }];
  }
  const out: DrawingHandlePoint[] = [];
  for (let i = 0; i < ptCount; i += 1) {
    const pt = pts[i];
    if (!pt) continue;
    out.push({ index: i, x: pt.x, y: pt.y, cursor: 'grab' });
  }
  return out;
}

function getRectangleHandleEdges(handleIndex: number) {
  return {
    movesTop: handleIndex === 0 || handleIndex === 1 || handleIndex === 4,
    movesBottom: handleIndex === 2 || handleIndex === 3 || handleIndex === 5,
    movesLeft: handleIndex === 0 || handleIndex === 3 || handleIndex === 6,
    movesRight: handleIndex === 1 || handleIndex === 2 || handleIndex === 7,
  };
}

/** Update numeric epochs/prices for live drag without allocating ISO strings or Date objects. */
export function applyHandleDragNumeric(params: {
  toolType: DrawingToolType;
  origEpochs: readonly number[];
  origPrices: readonly number[];
  handleIndex: number;
  targetTimeSec: number;
  targetPriceNum: number;
  origTopIs0: boolean;
  origLeftIs0: boolean;
}): { epochs: number[]; prices: number[] } {
  const {
    toolType,
    origEpochs,
    origPrices,
    handleIndex,
    targetTimeSec,
    targetPriceNum,
    origTopIs0,
    origLeftIs0,
  } = params;
  if (toolType === 'rectangle' && origEpochs.length >= 2 && origPrices.length >= 2) {
    let e0 = origEpochs[0] ?? 0;
    let e1 = origEpochs[1] ?? 0;
    let p0 = origPrices[0] ?? 0;
    let p1 = origPrices[1] ?? 0;
    const { movesTop, movesBottom, movesLeft, movesRight } = getRectangleHandleEdges(handleIndex);
    if (movesTop) {
      if (origTopIs0) p0 = targetPriceNum;
      else p1 = targetPriceNum;
    }
    if (movesBottom) {
      if (origTopIs0) p1 = targetPriceNum;
      else p0 = targetPriceNum;
    }
    if (movesLeft) {
      if (origLeftIs0) e0 = targetTimeSec;
      else e1 = targetTimeSec;
    }
    if (movesRight) {
      if (origLeftIs0) e1 = targetTimeSec;
      else e0 = targetTimeSec;
    }
    return { epochs: [e0, e1], prices: [p0, p1] };
  }
  const epochs = [...origEpochs];
  const prices = [...origPrices];
  if (handleIndex >= 0 && handleIndex < epochs.length) {
    epochs[handleIndex] = targetTimeSec;
    prices[handleIndex] = targetPriceNum;
  }
  return { epochs, prices };
}

/** Update drawing anchors smoothly when dragging a handle (supports 8-handle rectangles). */
export function applyHandleDragToAnchors(params: {
  toolType: DrawingToolType;
  origAnchors: readonly DrawingAnchorSchema[];
  handleIndex: number;
  resolvedAnchor: DrawingAnchorSchema;
  metrics: ChartTimeMetrics;
}): DrawingAnchorSchema[] {
  const { toolType, origAnchors, handleIndex, resolvedAnchor, metrics } = params;
  if (toolType === 'rectangle' && origAnchors.length >= 2 && origAnchors[0] && origAnchors[1]) {
    const a0 = origAnchors[0];
    const a1 = origAnchors[1];
    const next0: DrawingAnchorSchema = { ...a0 };
    const next1: DrawingAnchorSchema = { ...a1 };
    const origPts = anchorsToScreenPoints(origAnchors, metrics);
    const origTopIs0 =
      origPts && origPts[0] && origPts[1]
        ? origPts[0].y <= origPts[1].y
        : Number(a0.price) >= Number(a1.price);
    const origLeftIs0 = isoUtcToEpochSec(a0.time_utc) <= isoUtcToEpochSec(a1.time_utc);
    const { movesTop, movesBottom, movesLeft, movesRight } = getRectangleHandleEdges(handleIndex);

    if (movesTop) {
      if (origTopIs0) next0.price = resolvedAnchor.price;
      else next1.price = resolvedAnchor.price;
    }
    if (movesBottom) {
      if (origTopIs0) next1.price = resolvedAnchor.price;
      else next0.price = resolvedAnchor.price;
    }
    if (movesLeft) {
      if (origLeftIs0) next0.time_utc = resolvedAnchor.time_utc;
      else next1.time_utc = resolvedAnchor.time_utc;
    }
    if (movesRight) {
      if (origLeftIs0) next1.time_utc = resolvedAnchor.time_utc;
      else next0.time_utc = resolvedAnchor.time_utc;
    }
    return [next0, next1];
  }
  return origAnchors.map((a, idx) => (idx === handleIndex ? resolvedAnchor : { ...a }));
}

/** Hit-test selection handles first (reverse order), then drawing bodies top-most down. */
export function hitTestDrawings(params: {
  drawings: readonly ChartDrawingSchema[];
  selectedIds: ReadonlySet<string>;
  x: number;
  y: number;
  currentTimeframe: Timeframe;
  metrics: ChartTimeMetrics;
  digits: number;
  tickSize: string;
  readOnly: boolean;
  tolerance?: number;
}): DrawingHitResult | null {
  const tol = params.tolerance ?? DRAWING_HIT_TOLERANCE_PX;

  // 1. Check resize handles on currently selected editable drawings first.
  if (!params.readOnly) {
    for (let i = params.drawings.length - 1; i >= 0; i -= 1) {
      const d = params.drawings[i];
      if (!d || d.locked || !params.selectedIds.has(d.id)) continue;
      if (!isDrawingVisibleOnTimeframe(d, params.currentTimeframe)) continue;
      const pts = anchorsToScreenPoints(d.anchors, params.metrics);
      if (!pts) continue;
      const handles = getDrawingHandlePoints(d.tool_type, pts, pts.length, params.metrics);
      for (const hp of handles) {
        if (Math.hypot(params.x - hp.x, params.y - hp.y) <= tol) {
          return {
            kind: 'handle',
            drawingId: d.id,
            anchorIndex: hp.index,
            cursor: hp.cursor,
          };
        }
      }
    }
  }

  // 2. Check bodies from frontmost (highest z_order / array end) to backmost.
  for (let i = params.drawings.length - 1; i >= 0; i -= 1) {
    const d = params.drawings[i];
    if (!d || !isDrawingVisibleOnTimeframe(d, params.currentTimeframe)) continue;
    if (
      hitTestSingleDrawing(
        d,
        params.x,
        params.y,
        params.metrics,
        params.digits,
        params.tickSize,
        tol,
      )
    ) {
      return {
        kind: 'body',
        drawingId: d.id,
        locked: d.locked || params.readOnly,
        cursor: d.locked || params.readOnly ? 'pointer' : 'move',
      };
    }
  }

  return null;
}

/**
 * Shift all anchors of a drawing uniformly using pixel deltas converted through live scale/time helpers.
 * Guarantees uniform behavior across Normal, Log, Percent, and Invert price scales as well as gaps/future margins.
 */
export function shiftDrawingByScreenDelta(params: {
  originAnchors: readonly DrawingAnchorSchema[];
  deltaX: number;
  deltaY: number;
  metrics: ChartTimeMetrics;
  tickSize: string;
  digits: number;
}): DrawingAnchorSchema[] | null {
  const originPts = anchorsToScreenPoints(params.originAnchors, params.metrics);
  if (!originPts) return null;

  const nextAnchors: DrawingAnchorSchema[] = [];
  for (let i = 0; i < params.originAnchors.length; i += 1) {
    const orig = params.originAnchors[i];
    const pt = originPts[i];
    if (!orig || !pt) return null;
    const nextTimeSec = xToTimeSec(pt.x + params.deltaX, params.metrics);
    const nextPriceRaw = params.metrics.coordinateToPrice(pt.y + params.deltaY);
    if (nextTimeSec === null || nextPriceRaw === null || !Number.isFinite(nextPriceRaw)) {
      return null;
    }
    const snapped =
      snapPriceToTick(nextPriceRaw, params.tickSize, params.digits) ??
      formatPrice(nextPriceRaw, params.digits);
    nextAnchors.push({
      time_utc: epochSecToIsoUtc(nextTimeSec),
      price: snapped,
    });
  }
  return nextAnchors;
}
