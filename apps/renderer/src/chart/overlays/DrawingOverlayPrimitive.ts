import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { ChartDrawingSchema, DrawingAnchorSchema, Timeframe } from '@kandeladesk/shared-types';
import type { ChartBar } from '../types';
import {
  anchorsEpochToScreenPoints,
  anchorsToScreenPoints,
  computeFibExtensionLevels,
  computeFibRetracementLevels,
  computeMeasureMetrics,
  DRAWING_HIT_TOLERANCE_PX,
  getDrawingHandlePoints,
  hitTestPreparedDrawing,
  isoUtcToEpochSec,
  normalizeDrawingProps,
  timeSecToX,
  type ComputedFibLevel,
  type ScreenPoint,
} from '../../drawings/drawingMath';
import type {
  ActiveDrawingDraft,
  ChartTimeMetrics,
  DrawingDashStyle,
  DrawingHitResult,
  DrawingOverlaySnapshot,
  DrawingProps,
  MeasureMetrics,
} from '../../drawings/types';
import { formatPrice } from '../../trading/decimalMath';
import { isValidIanaTimeZone } from '../../utils/timezone';

export interface DrawingPerfStats {
  durationMs: number;
  drawnCount: number;
}

function applyDash(ctx: CanvasRenderingContext2D, dash: DrawingDashStyle, width: number): void {
  if (dash === 'dashed') {
    ctx.setLineDash([Math.max(5, width * 3), Math.max(4, width * 2)]);
  } else if (dash === 'dotted') {
    ctx.setLineDash([Math.max(1.5, width), Math.max(3, width * 2)]);
  } else {
    ctx.setLineDash([]);
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function hexOrCssWithAlpha(color: string, alpha: number): string {
  const safeAlpha = Math.max(0, Math.min(1, alpha));
  const cleaned = color.trim();
  if (cleaned.startsWith('#')) {
    let hex = cleaned.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('');
    }
    if (hex.length === 6) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
      }
    }
  }
  return cleaned;
}

const AXIS_BADGE_BG = '#2962ff';
const AXIS_BAND_BG = 'rgba(41, 98, 255, 0.14)';
const HANDLE_ACCENT = '#2962ff';
const axisTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();
const axisTimeStringCache = new Map<string, string>();

function isLightHex(color: string): boolean {
  const cleaned = color.trim();
  if (!cleaned.startsWith('#')) return false;
  let hex = cleaned.slice(1);
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (hex.length !== 6) return false;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  return r * 0.299 + g * 0.587 + b * 0.114 > 165;
}

function formatCompactAxisEpoch(epochSec: number, tz: string): string {
  const safeTz = isValidIanaTimeZone(tz) ? tz : 'UTC';
  const roundedSec = Math.round(epochSec);
  const cacheKey = `${safeTz}::${roundedSec}`;
  const cached = axisTimeStringCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const d = new Date(roundedSec * 1000);
  if (Number.isNaN(d.getTime())) return String(roundedSec);

  let fmt = axisTimeFormatterCache.get(safeTz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    axisTimeFormatterCache.set(safeTz, fmt);
  }
  const formatted = fmt.format(d).replace(',', '');
  if (axisTimeStringCache.size > 256) {
    axisTimeStringCache.clear();
  }
  axisTimeStringCache.set(cacheKey, formatted);
  return formatted;
}

/**
 * Compute clipped endpoints inside extended viewport `[ -32, width+32 ] x [ -32, height+32 ]`
 * for rays or infinite lines so Canvas2D never receives huge offscreen coordinates.
 */
function clipInfiniteLineToViewport(
  p1: ScreenPoint,
  p2: ScreenPoint,
  extendStart: boolean,
  extendEnd: boolean,
  width: number,
  height: number,
): [ScreenPoint, ScreenPoint] | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  if (Math.hypot(dx, dy) < 1e-3) {
    return [p1, p2];
  }

  let tMin = extendStart ? -Infinity : 0;
  let tMax = extendEnd ? Infinity : 1;

  const minX = -32;
  const maxX = width + 32;
  const minY = -32;
  const maxY = height + 32;

  if (Math.abs(dx) > 1e-6) {
    const tx1 = (minX - p1.x) / dx;
    const tx2 = (maxX - p1.x) / dx;
    tMin = Math.max(tMin, Math.min(tx1, tx2));
    tMax = Math.min(tMax, Math.max(tx1, tx2));
  } else if (p1.x < minX || p1.x > maxX) {
    return null;
  }

  if (Math.abs(dy) > 1e-6) {
    const ty1 = (minY - p1.y) / dy;
    const ty2 = (maxY - p1.y) / dy;
    tMin = Math.max(tMin, Math.min(ty1, ty2));
    tMax = Math.min(tMax, Math.max(ty1, ty2));
  } else if (p1.y < minY || p1.y > maxY) {
    return null;
  }

  if (tMin > tMax) return null;
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [p1, p2];

  return [
    { x: p1.x + dx * tMin, y: p1.y + dy * tMin },
    { x: p1.x + dx * tMax, y: p1.y + dy * tMax },
  ];
}

class DrawingPaneView implements IPrimitivePaneView {
  private readonly owner: DrawingOverlayPrimitive;

  constructor(owner: DrawingOverlayPrimitive) {
    this.owner = owner;
  }

  zOrder(): 'normal' {
    return 'normal';
  }

  renderer(): IPrimitivePaneRenderer | null {
    return this.owner.getRenderer();
  }
}

interface PreparedDrawing {
  drawing: ChartDrawingSchema;
  props: DrawingProps;
  epochs: number[];
  prices: number[];
  visibleTfSet: Set<Timeframe> | null;
  fibLevels: ComputedFibLevel[] | null;
}

export class DrawingOverlayPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdateFn: (() => void) | null = null;
  private state: DrawingOverlaySnapshot | null = null;
  private liveBars: readonly ChartBar[] = [];
  private liveTimeframeSec = 60;
  private lastPlotSize = { width: 800, height: 400 };
  private lastPerf: DrawingPerfStats = { durationMs: 0, drawnCount: 0 };
  private cachedDrawingsRef: readonly ChartDrawingSchema[] | null = null;
  private cachedDigits = -1;
  private cachedTickSize = '';
  private preparedBySchema = new WeakMap<ChartDrawingSchema, PreparedDrawing>();
  private preparedDrawings: PreparedDrawing[] = [];
  private readonly xCache = new Map<number, number | null>();
  private readonly scratchPts: ScreenPoint[] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  private transientHover: { drawingId: string | null; handleIndex: number | null } = {
    drawingId: null,
    handleIndex: null,
  };
  private transientDraft: ActiveDrawingDraft | null | undefined = undefined;
  private transientMeasure:
    | { anchors: [DrawingAnchorSchema, DrawingAnchorSchema]; metrics: MeasureMetrics }
    | null
    | undefined = undefined;
  private transientMagnet: { timeSec: number; price: number } | null | undefined = undefined;
  private transientDrag: {
    drawingId: string;
    epochs: number[];
    prices: number[];
    anchors: DrawingAnchorSchema[] | null;
    fibLevels: ComputedFibLevel[] | null;
  } | null = null;
  private lastHitMemo: {
    x: number;
    y: number;
    snapRef: DrawingOverlaySnapshot | null;
    barsLen: number;
    rangeKey: string;
    result: DrawingHitResult | null;
  } | null = null;
  private transientCanvas: HTMLCanvasElement | null = null;
  private transientCtx: CanvasRenderingContext2D | null = null;
  private transientSynced = false;
  private transientDpr = { h: 1, v: 1 };
  private hiddenInMainCanvasId: string | null = null;
  private suppressedMainDraft = false;
  private suppressedMainMeasure = false;
  private pendingMainCatchup = false;
  private readonly view: DrawingPaneView;
  private readonly paneViewsArr: readonly IPrimitivePaneView[];
  private paintParamsScratch: {
    ctx: CanvasRenderingContext2D;
    drawing: ChartDrawingSchema;
    props: DrawingProps;
    pts: readonly ScreenPoint[];
    ptCount: number;
    firstPriceFallback?: number;
    precomputedFibLevels: readonly ComputedFibLevel[] | null;
    metrics: ChartTimeMetrics;
    digits: number;
    tickSize: string;
    width: number;
    height: number;
    theme: 'dark' | 'light';
    isSelected: boolean;
    isHovered: boolean;
    hoveredHandleIndex: number | null;
    readOnly: boolean;
    isPreview?: boolean;
  } | null = null;

  constructor() {
    this.view = new DrawingPaneView(this);
    this.paneViewsArr = [this.view];
  }

  setTransientCanvas(canvas: HTMLCanvasElement | null): void {
    this.transientCanvas = canvas;
    this.transientCtx = canvas ? canvas.getContext('2d') : null;
    this.transientSynced = false;
  }

  private canUseFastTransientLayer(): boolean {
    return Boolean(
      this.transientCanvas &&
        this.transientCtx &&
        this.transientSynced &&
        this.chart &&
        this.series &&
        this.state &&
        this.lastPlotSize.width >= 20 &&
        this.lastPlotSize.height >= 20,
    );
  }

  private clearTransientCanvasPixels(): void {
    const canvas = this.transientCanvas;
    const ctx = this.transientCtx;
    if (!canvas || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  private syncTransientCanvasSize(
    width: number,
    height: number,
    horizontalPixelRatio: number,
    verticalPixelRatio: number,
  ): void {
    this.transientDpr = { h: horizontalPixelRatio, v: verticalPixelRatio };
    const canvas = this.transientCanvas;
    if (!canvas) return;
    if (!this.transientCtx) {
      this.transientCtx = canvas.getContext('2d');
    }
    const targetW = Math.max(1, Math.round(width * horizontalPixelRatio));
    const targetH = Math.max(1, Math.round(height * verticalPixelRatio));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    this.transientSynced = Boolean(this.transientCtx);
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdateFn = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdateFn = null;
  }

  private rebuildCacheIfNeeded(snap: DrawingOverlaySnapshot): void {
    if (
      this.cachedDrawingsRef === snap.drawings &&
      this.cachedDigits === snap.digits &&
      this.cachedTickSize === snap.tickSize
    ) {
      return;
    }
    if (this.cachedDigits !== snap.digits || this.cachedTickSize !== snap.tickSize) {
      this.preparedBySchema = new WeakMap<ChartDrawingSchema, PreparedDrawing>();
    }
    this.cachedDrawingsRef = snap.drawings;
    this.cachedDigits = snap.digits;
    this.cachedTickSize = snap.tickSize;
    this.preparedDrawings = snap.drawings.map((drawing) => {
      const cachedItem = this.preparedBySchema.get(drawing);
      if (cachedItem) {
        return cachedItem;
      }
      const props = normalizeDrawingProps(drawing.tool_type, drawing.props);
      const epochs = drawing.anchors.map((a) => isoUtcToEpochSec(a.time_utc));
      const prices = drawing.anchors.map((a) => Number(a.price));
      const tfs = drawing.visible_timeframes ?? [];
      const visibleTfSet = tfs.length > 0 ? new Set(tfs) : null;
      let fibLevels: ComputedFibLevel[] | null = null;
      if (drawing.tool_type === 'fib_retracement' && drawing.anchors[0] && drawing.anchors[1]) {
        fibLevels = computeFibRetracementLevels(
          drawing.anchors[0].price,
          drawing.anchors[1].price,
          props.fibLevels,
          snap.digits,
          snap.tickSize,
        );
      } else if (
        drawing.tool_type === 'fib_extension' &&
        drawing.anchors[0] &&
        drawing.anchors[1] &&
        drawing.anchors[2]
      ) {
        fibLevels = computeFibExtensionLevels(
          drawing.anchors[0].price,
          drawing.anchors[1].price,
          drawing.anchors[2].price,
          props.fibLevels,
          snap.digits,
          snap.tickSize,
        );
      }
      const prepared: PreparedDrawing = {
        drawing,
        props,
        epochs,
        prices,
        visibleTfSet,
        fibLevels,
      };
      this.preparedBySchema.set(drawing, prepared);
      return prepared;
    });
  }

  setSnapshot(next: DrawingOverlaySnapshot | null): void {
    this.state = next;
    this.lastHitMemo = null;
    if (next) {
      this.liveBars = next.bars;
      this.liveTimeframeSec = next.timeframeSeconds;
      this.rebuildCacheIfNeeded(next);
    } else {
      this.cachedDrawingsRef = null;
      this.preparedDrawings = [];
    }
    this.requestUpdateFn?.();
  }

  /** Synchronously update bar reference from `ChartPane` incremental candle updates. */
  setBarsMeta(bars: readonly ChartBar[], timeframeSeconds: number): void {
    this.liveBars = bars;
    this.liveTimeframeSec = timeframeSeconds;
    this.lastHitMemo = null;
  }

  /** Imperatively update hovered drawing/handle directly on canvas without React re-renders. */
  setTransientHover(drawingId: string | null, handleIndex: number | null): void {
    if (
      this.transientHover.drawingId === drawingId &&
      this.transientHover.handleIndex === handleIndex
    ) {
      return;
    }
    this.transientHover = { drawingId, handleIndex };
    if (this.canUseFastTransientLayer()) {
      this.paintTransientLayer();
    } else {
      this.requestUpdateFn?.();
    }
  }

  /** Imperatively update creation draft & magnet point at native mouse frequency without React renders. */
  setTransientDraft(
    draft: ActiveDrawingDraft | null | undefined,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ): void {
    this.transientDraft = draft;
    if (magnet !== undefined) {
      this.transientMagnet = magnet;
    }
    if (this.canUseFastTransientLayer()) {
      this.paintTransientLayer();
      if (draft && !this.suppressedMainDraft && this.state?.activeDraft) {
        this.requestUpdateFn?.();
      }
    } else {
      this.requestUpdateFn?.();
    }
  }

  /** Imperatively update transient Measure overlay during pointer move without React renders. */
  setTransientMeasure(
    measure:
      | { anchors: [DrawingAnchorSchema, DrawingAnchorSchema]; metrics: MeasureMetrics }
      | null
      | undefined,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ): void {
    this.transientMeasure = measure;
    if (magnet !== undefined) {
      this.transientMagnet = magnet;
    }
    if (this.canUseFastTransientLayer()) {
      this.paintTransientLayer();
      if (measure && !this.suppressedMainMeasure && this.state?.activeMeasureResult) {
        this.requestUpdateFn?.();
      }
    } else {
      this.requestUpdateFn?.();
    }
  }

  /** Zero-string fast transient drag update used by 60/120Hz rAF drag loop. */
  setTransientDragFast(
    drawingId: string | null,
    epochs: number[] | null,
    prices: number[] | null,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ): void {
    this.lastHitMemo = null;
    if (!drawingId || !epochs || !prices) {
      if (this.transientDrag !== null || magnet !== undefined) {
        this.transientDrag = null;
        if (magnet !== undefined) this.transientMagnet = magnet;
        if (this.canUseFastTransientLayer()) {
          if (this.hiddenInMainCanvasId !== null) {
            this.pendingMainCatchup = true;
            this.requestUpdateFn?.();
          } else {
            this.paintTransientLayer();
          }
        } else {
          this.requestUpdateFn?.();
        }
      }
      return;
    }

    const base = this.preparedDrawings.find((p) => p.drawing.id === drawingId);
    let fibLevels: ComputedFibLevel[] | null = null;
    if (base && (base.drawing.tool_type === 'fib_retracement' || base.drawing.tool_type === 'fib_extension')) {
      const digits = this.cachedDigits >= 0 ? this.cachedDigits : (this.state?.digits ?? 2);
      const tickSize = this.cachedTickSize || (this.state?.tickSize ?? '0.01');
      if (base.drawing.tool_type === 'fib_retracement' && prices[0] !== undefined && prices[1] !== undefined) {
        fibLevels = computeFibRetracementLevels(
          prices[0].toFixed(digits),
          prices[1].toFixed(digits),
          base.props.fibLevels,
          digits,
          tickSize,
        );
      } else if (
        base.drawing.tool_type === 'fib_extension' &&
        prices[0] !== undefined &&
        prices[1] !== undefined &&
        prices[2] !== undefined
      ) {
        fibLevels = computeFibExtensionLevels(
          prices[0].toFixed(digits),
          prices[1].toFixed(digits),
          prices[2].toFixed(digits),
          base.props.fibLevels,
          digits,
          tickSize,
        );
      }
    }
    this.transientDrag = {
      drawingId,
      epochs,
      prices,
      anchors: null,
      fibLevels,
    };
    if (magnet !== undefined) {
      this.transientMagnet = magnet;
    }
    if (this.canUseFastTransientLayer()) {
      this.paintTransientLayer();
      if (this.hiddenInMainCanvasId !== drawingId) {
        this.requestUpdateFn?.();
      }
    } else {
      this.requestUpdateFn?.();
    }
  }

  /** Imperatively update single dragged/resized drawing anchors cleanly on canvas without React renders. */
  setTransientDrag(
    drawingId: string | null,
    anchors: DrawingAnchorSchema[] | null,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ): void {
    this.lastHitMemo = null;
    if (!drawingId || !anchors) {
      if (this.transientDrag !== null || magnet !== undefined) {
        this.transientDrag = null;
        if (magnet !== undefined) this.transientMagnet = magnet;
        if (this.canUseFastTransientLayer()) {
          if (this.hiddenInMainCanvasId !== null) {
            this.pendingMainCatchup = true;
            this.requestUpdateFn?.();
          } else {
            this.paintTransientLayer();
          }
        } else {
          this.requestUpdateFn?.();
        }
      }
      return;
    }

    const base = this.preparedDrawings.find((p) => p.drawing.id === drawingId);
    const digits = this.cachedDigits >= 0 ? this.cachedDigits : (this.state?.digits ?? 2);
    const tickSize = this.cachedTickSize || (this.state?.tickSize ?? '0.01');
    let fibLevels: ComputedFibLevel[] | null = null;
    if (base) {
      if (base.drawing.tool_type === 'fib_retracement' && anchors[0] && anchors[1]) {
        fibLevels = computeFibRetracementLevels(
          anchors[0].price,
          anchors[1].price,
          base.props.fibLevels,
          digits,
          tickSize,
        );
      } else if (base.drawing.tool_type === 'fib_extension' && anchors[0] && anchors[1] && anchors[2]) {
        fibLevels = computeFibExtensionLevels(
          anchors[0].price,
          anchors[1].price,
          anchors[2].price,
          base.props.fibLevels,
          digits,
          tickSize,
        );
      }
    }
    this.transientDrag = {
      drawingId,
      anchors,
      epochs: anchors.map((a) => isoUtcToEpochSec(a.time_utc)),
      prices: anchors.map((a) => Number(a.price)),
      fibLevels,
    };
    if (magnet !== undefined) {
      this.transientMagnet = magnet;
    }
    if (this.canUseFastTransientLayer()) {
      this.paintTransientLayer();
      if (this.hiddenInMainCanvasId !== drawingId) {
        this.requestUpdateFn?.();
      }
    } else {
      this.requestUpdateFn?.();
    }
  }

  clearTransientInteraction(): void {
    this.lastHitMemo = null;
    const hadAny =
      this.transientDraft !== undefined ||
      this.transientMeasure !== undefined ||
      this.transientMagnet !== undefined ||
      this.transientDrag !== null;
    const hadHiddenInMain =
      this.hiddenInMainCanvasId !== null || this.suppressedMainDraft || this.suppressedMainMeasure;
    this.transientDraft = undefined;
    this.transientMeasure = undefined;
    this.transientMagnet = undefined;
    this.transientDrag = null;
    if (!hadAny && !hadHiddenInMain) return;
    if (this.canUseFastTransientLayer()) {
      if (hadHiddenInMain) {
        this.pendingMainCatchup = true;
        this.requestUpdateFn?.();
      } else {
        this.paintTransientLayer();
      }
    } else {
      this.requestUpdateFn?.();
    }
  }

  getTimeMetrics(widthOverride?: number, heightOverride?: number): ChartTimeMetrics | null {
    const chart = this.chart;
    const series = this.series;
    if (!chart || !series) return null;

    const timeScale = chart.timeScale();
    const bars = this.liveBars.length > 0 ? this.liveBars : (this.state?.bars ?? []);
    const timeframeSeconds = this.liveTimeframeSec || this.state?.timeframeSeconds || 60;
    const tsOptionsFn = (timeScale as unknown as { options?: () => { barSpacing?: number } })
      .options;
    const opts = typeof tsOptionsFn === 'function' ? tsOptionsFn.call(timeScale) : {};
    const barSpacing =
      typeof opts?.barSpacing === 'number' && opts.barSpacing > 0 ? opts.barSpacing : 8;

    const lastBar = bars[bars.length - 1] ?? null;
    const lastBarTimeSec = lastBar ? lastBar.time : null;
    const lastBarX =
      lastBar !== null
        ? (() => {
            const coord = timeScale.timeToCoordinate(lastBar.time as UTCTimestamp);
            return typeof coord === 'number' && Number.isFinite(coord) ? coord : null;
          })()
        : null;

    return {
      bars,
      barSpacing,
      lastBarTimeSec,
      lastBarX,
      timeframeSeconds,
      plotWidth: widthOverride ?? this.lastPlotSize.width,
      plotHeight: heightOverride ?? this.lastPlotSize.height,
      timeToCoordinate: (sec: number) => {
        const c = timeScale.timeToCoordinate(sec as UTCTimestamp);
        return typeof c === 'number' && Number.isFinite(c) ? c : null;
      },
      coordinateToTime: (x: number) => {
        const t = timeScale.coordinateToTime(x);
        return typeof t === 'number' && Number.isFinite(t) ? t : null;
      },
      logicalToCoordinate: (logicalIdx: number) => {
        const tsAny = timeScale as unknown as {
          logicalToCoordinate?: (idx: number) => number | null;
        };
        if (typeof tsAny.logicalToCoordinate === 'function') {
          const c = tsAny.logicalToCoordinate(logicalIdx);
          return typeof c === 'number' && Number.isFinite(c) ? c : null;
        }
        const bar = bars[Math.round(logicalIdx)];
        if (!bar) return null;
        const c = timeScale.timeToCoordinate(bar.time as UTCTimestamp);
        return typeof c === 'number' && Number.isFinite(c) ? c : null;
      },
      coordinateToLogical: (x: number) => {
        const tsAny = timeScale as unknown as {
          coordinateToLogical?: (coord: number) => number | null;
        };
        if (typeof tsAny.coordinateToLogical === 'function') {
          const l = tsAny.coordinateToLogical(x);
          return typeof l === 'number' && Number.isFinite(l) ? l : null;
        }
        return null;
      },
      priceToCoordinate: (price: number) => {
        const c = series.priceToCoordinate(price);
        return typeof c === 'number' && Number.isFinite(c) ? c : null;
      },
      coordinateToPrice: (y: number) => {
        const p = series.coordinateToPrice(y);
        return typeof p === 'number' && Number.isFinite(p) ? Number(p) : null;
      },
    };
  }

  hitTestDrawing(x: number, y: number): DrawingHitResult | null {
    const snap = this.state;
    const chart = this.chart;
    if (!snap || this.preparedDrawings.length === 0) return null;

    const ts = chart?.timeScale() as unknown as {
      getVisibleLogicalRange?: () => { from: number; to: number } | null;
    };
    const visRange = typeof ts?.getVisibleLogicalRange === 'function' ? ts.getVisibleLogicalRange() : null;
    const pScale = chart?.priceScale('right') as unknown as {
      getVisibleRange?: () => { from: number; to: number } | null;
    };
    const pRange = typeof pScale?.getVisibleRange === 'function' ? pScale.getVisibleRange() : null;
    const rangeKey = `${visRange ? `${visRange.from.toFixed(2)}:${visRange.to.toFixed(2)}` : 'n'}|${pRange ? `${pRange.from.toFixed(4)}:${pRange.to.toFixed(4)}` : 'n'}`;
    const barsLen = this.liveBars.length > 0 ? this.liveBars.length : snap.bars.length;

    const memo = this.lastHitMemo;
    if (
      memo &&
      memo.x === x &&
      memo.y === y &&
      memo.snapRef === snap &&
      memo.barsLen === barsLen &&
      memo.rangeKey === rangeKey
    ) {
      return memo.result;
    }

    const metrics = this.getTimeMetrics();
    if (!metrics) return null;

    this.xCache.clear();
    const currentTf = snap.currentTimeframe;
    const tol = DRAWING_HIT_TOLERANCE_PX;
    let found: DrawingHitResult | null = null;

    // 1. Check resize handles on currently selected editable drawings first using pre-parsed cache.
    if (!snap.readOnly && snap.selectedIds.size > 0) {
      for (let i = this.preparedDrawings.length - 1; i >= 0; i -= 1) {
        const item = this.preparedDrawings[i];
        if (!item) continue;
        const d = item.drawing;
        if (d.locked || d.hidden || !snap.selectedIds.has(d.id)) continue;
        if (item.visibleTfSet !== null && !item.visibleTfSet.has(currentTf)) continue;
        const ptCount = anchorsEpochToScreenPoints(
          item.epochs,
          item.prices,
          metrics,
          this.scratchPts,
          this.xCache,
        );
        if (ptCount <= 0) continue;
        const handles = getDrawingHandlePoints(d.tool_type, this.scratchPts, ptCount, metrics);
        for (const hp of handles) {
          if (Math.hypot(x - hp.x, y - hp.y) <= tol) {
            found = {
              kind: 'handle',
              drawingId: d.id,
              anchorIndex: hp.index,
              cursor: hp.cursor,
            };
            break;
          }
        }
        if (found) break;
      }
    }

    // 2. Check drawing bodies from frontmost to backmost using pre-parsed cache.
    if (!found) {
      for (let i = this.preparedDrawings.length - 1; i >= 0; i -= 1) {
        const item = this.preparedDrawings[i];
        if (!item) continue;
        const d = item.drawing;
        if (d.hidden) continue;
        if (item.visibleTfSet !== null && !item.visibleTfSet.has(currentTf)) continue;
        const ptCount = anchorsEpochToScreenPoints(
          item.epochs,
          item.prices,
          metrics,
          this.scratchPts,
          this.xCache,
        );
        if (ptCount <= 0) continue;
        if (
          hitTestPreparedDrawing({
            toolType: d.tool_type,
            props: item.props,
            pts: this.scratchPts,
            ptCount,
            anchors: d.anchors,
            fibLevels: item.fibLevels,
            px: x,
            py: y,
            metrics,
            digits: snap.digits,
            tickSize: snap.tickSize,
            tolerance: tol,
          })
        ) {
          found = {
            kind: 'body',
            drawingId: d.id,
            locked: d.locked || snap.readOnly,
            cursor: d.locked || snap.readOnly ? 'pointer' : 'move',
          };
          break;
        }
      }
    }

    this.lastHitMemo = {
      x,
      y,
      snapRef: snap,
      barsLen,
      rangeKey,
      result: found,
    };
    return found;
  }

  getLastPerfStats(): DrawingPerfStats {
    return this.lastPerf;
  }

  updateAllViews(): void {
    // Live conversion runs directly during paint using live scales.
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.paneViewsArr;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const hit = this.hitTestDrawing(x, y);
    if (!hit) return null;
    return {
      cursorStyle: hit.cursor,
      zOrder: 'top',
      hitTestPriority: hit.kind === 'handle' ? 3 : 2,
      externalId: hit.drawingId,
    };
  }

  getRenderer(): IPrimitivePaneRenderer | null {
    const snap = this.state;
    if (!snap || !this.chart || !this.series) return null;
    return {
      draw: (target: CanvasRenderingTarget2D) => {
        this.drawOverlay(target, snap);
      },
    };
  }

  private drawOverlay(target: CanvasRenderingTarget2D, snap: DrawingOverlaySnapshot): void {
    target.useBitmapCoordinateSpace(({ context, mediaSize, horizontalPixelRatio, verticalPixelRatio }) => {
      const width = mediaSize.width;
      const height = mediaSize.height;
      this.lastPlotSize = { width, height };
      this.syncTransientCanvasSize(width, height, horizontalPixelRatio, verticalPixelRatio);
      if (width < 20 || height < 20) return;

      const metrics = this.getTimeMetrics(width, height);
      if (!metrics) return;

      this.xCache.clear();
      const tStart = performance.now();
      let drawnCount = 0;
      const fastTransient = this.canUseFastTransientLayer();

      context.save();
      context.scale(horizontalPixelRatio, verticalPixelRatio);
      context.beginPath();
      context.rect(0, 0, width, height);
      context.clip();
      context.textBaseline = 'middle';

      // 1. Render all persisted visible drawings in Z-order using pre-parsed cache
      const currentTf = snap.currentTimeframe;
      const effectiveHoverId = fastTransient
        ? snap.hoveredDrawingId
        : (this.transientHover.drawingId ?? snap.hoveredDrawingId);
      const effectiveHoverHandle = fastTransient
        ? snap.hoveredHandleIndex
        : (this.transientHover.drawingId !== null
            ? this.transientHover.handleIndex
            : snap.hoveredHandleIndex);
      const activeDrag = this.transientDrag;
      this.hiddenInMainCanvasId = fastTransient && activeDrag ? activeDrag.drawingId : null;
      this.suppressedMainDraft = fastTransient && this.transientDraft !== undefined;
      this.suppressedMainMeasure = fastTransient && this.transientMeasure !== undefined;

      let axisTarget: {
        toolType: ChartDrawingSchema['tool_type'];
        epochs: readonly number[];
        prices: readonly number[];
        pts: ScreenPoint[];
      } | null = null;

      for (let i = 0; i < this.preparedDrawings.length; i += 1) {
        const item = this.preparedDrawings[i];
        if (!item) continue;
        const d = item.drawing;
        if (d.hidden) continue;
        if (item.visibleTfSet !== null && !item.visibleTfSet.has(currentTf)) continue;

        const isDragged = activeDrag !== null && activeDrag.drawingId === d.id;
        // When fast transient canvas handles active drag, hide only the dragged box on main LWC canvas.
        if (fastTransient && isDragged) {
          continue;
        }
        const epochs = isDragged ? activeDrag.epochs : item.epochs;
        const prices = isDragged ? activeDrag.prices : item.prices;
        const fibLevels = isDragged ? activeDrag.fibLevels : item.fibLevels;

        const ptCount = anchorsEpochToScreenPoints(
          epochs,
          prices,
          metrics,
          this.scratchPts,
          this.xCache,
        );
        if (ptCount <= 0) continue;

        const props = item.props;
        // Fast viewport cull for strictly bounded non-extended shapes
        if (
          !isDragged &&
          ptCount >= 2 &&
          !props.extendLeft &&
          !props.extendRight &&
          d.tool_type !== 'ray' &&
          d.tool_type !== 'horizontal_line' &&
          d.tool_type !== 'vertical_line'
        ) {
          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (let j = 0; j < ptCount; j += 1) {
            const pt = this.scratchPts[j];
            const sx = pt?.x ?? 0;
            const sy = pt?.y ?? 0;
            if (sx < minX) minX = sx;
            if (sx > maxX) maxX = sx;
            if (sy < minY) minY = sy;
            if (sy > maxY) maxY = sy;
          }
          if (maxX < -48 || minX > width + 48) {
            continue;
          }
          if (
            (d.tool_type === 'rectangle' || d.tool_type === 'trendline') &&
            (maxY < -48 || minY > height + 48)
          ) {
            continue;
          }
        }

        const isSelected = snap.selectedIds.has(d.id);
        const isHovered = effectiveHoverId === d.id;

        if ((isDragged || (isSelected && snap.selectedIds.size === 1)) && d.tool_type !== 'text') {
          const capturedPts: ScreenPoint[] = [];
          for (let j = 0; j < ptCount; j += 1) {
            const p = this.scratchPts[j];
            if (p) capturedPts.push({ x: p.x, y: p.y });
          }
          axisTarget = { toolType: d.tool_type, epochs, prices, pts: capturedPts };
        }

        let pScratch = this.paintParamsScratch;
        if (!pScratch) {
          pScratch = {
            ctx: context,
            drawing: d,
            props,
            pts: this.scratchPts,
            ptCount,
            firstPriceFallback: prices[0],
            precomputedFibLevels: fibLevels,
            metrics,
            digits: snap.digits,
            tickSize: snap.tickSize,
            width,
            height,
            theme: snap.theme,
            isSelected,
            isHovered,
            hoveredHandleIndex: isHovered ? effectiveHoverHandle : null,
            readOnly: snap.readOnly,
          };
          this.paintParamsScratch = pScratch;
        } else {
          pScratch.ctx = context;
          pScratch.drawing = d;
          pScratch.props = props;
          pScratch.pts = this.scratchPts;
          pScratch.ptCount = ptCount;
          pScratch.firstPriceFallback = prices[0];
          pScratch.precomputedFibLevels = fibLevels;
          pScratch.metrics = metrics;
          pScratch.digits = snap.digits;
          pScratch.tickSize = snap.tickSize;
          pScratch.width = width;
          pScratch.height = height;
          pScratch.theme = snap.theme;
          pScratch.isSelected = isSelected;
          pScratch.isHovered = isHovered;
          pScratch.hoveredHandleIndex = isHovered ? effectiveHoverHandle : null;
          pScratch.readOnly = snap.readOnly;
          pScratch.isPreview = undefined;
        }
        this.paintSingleDrawing(pScratch);
        drawnCount += 1;
      }

      // 2. Render active creation draft preview (or interactive measure draft) unless painted on transient canvas
      const effectiveDraft = fastTransient
        ? (this.transientDraft === undefined ? snap.activeDraft : null)
        : (this.transientDraft !== undefined ? this.transientDraft : snap.activeDraft);
      const effectiveMeasure = fastTransient
        ? (this.transientMeasure === undefined ? snap.activeMeasureResult : null)
        : (this.transientMeasure !== undefined ? this.transientMeasure : snap.activeMeasureResult);
      const effectiveMagnet = fastTransient
        ? (this.transientMagnet === undefined && !activeDrag && this.transientDraft === undefined
            ? snap.magnetPreviewPoint
            : null)
        : (this.transientMagnet !== undefined ? this.transientMagnet : snap.magnetPreviewPoint);

      if (effectiveDraft) {
        const draft = effectiveDraft;
        const previewAnchors = draft.previewAnchor
          ? [...draft.anchors, draft.previewAnchor]
          : [...draft.anchors];

        if (draft.toolType === 'measure') {
          if (previewAnchors.length >= 2 && previewAnchors[0] && previewAnchors[1]) {
            const metricsOut = computeMeasureMetrics({
              start: previewAnchors[0],
              end: previewAnchors[1],
              bars: metrics.bars,
              timeframeSeconds: metrics.timeframeSeconds,
              digits: snap.digits,
              pipSize: snap.pipSize,
            });
            this.paintMeasureBox(
              context,
              previewAnchors[0],
              previewAnchors[1],
              metricsOut,
              metrics,
              snap.theme,
              width,
              height,
            );
          }
        } else if (previewAnchors.length >= 1) {
          const previewProps = normalizeDrawingProps(
            draft.toolType,
            snap.toolDefaults?.[draft.toolType],
          );
          const pts = anchorsToScreenPoints(previewAnchors, metrics);
          if (pts && pts.length >= 1) {
            if (draft.toolType !== 'text') {
              axisTarget = {
                toolType: draft.toolType,
                epochs: previewAnchors.map((a) => isoUtcToEpochSec(a.time_utc)),
                prices: previewAnchors.map((a) => Number(a.price)),
                pts,
              };
            }
            // If 3-point tool only has 2 points so far, show preliminary leg
            if (
              (draft.toolType === 'parallel_channel' || draft.toolType === 'fib_extension') &&
              pts.length === 2 &&
              pts[0] &&
              pts[1]
            ) {
              context.save();
              context.strokeStyle = previewProps.color;
              context.lineWidth = previewProps.width;
              context.setLineDash([5, 4]);
              context.beginPath();
              context.moveTo(pts[0].x, pts[0].y);
              context.lineTo(pts[1].x, pts[1].y);
              context.stroke();
              context.restore();
            } else {
              const synthetic: ChartDrawingSchema = {
                id: '__draft__',
                schema_version: 1,
                scope_type: 'explorer',
                session_id: null,
                symbol: '',
                tool_type: draft.toolType,
                name: '',
                anchors: previewAnchors,
                props: previewProps as unknown as Record<string, unknown>,
                visible_timeframes: [],
                z_order: 999999,
                locked: false,
                hidden: false,
                created_at_utc: '',
                updated_at_utc: '',
              };
              this.paintSingleDrawing({
                ctx: context,
                drawing: synthetic,
                props: previewProps,
                pts,
                ptCount: pts.length,
                precomputedFibLevels: null,
                metrics,
                digits: snap.digits,
                tickSize: snap.tickSize,
                width,
                height,
                theme: snap.theme,
                isSelected: true,
                isHovered: false,
                hoveredHandleIndex: null,
                readOnly: false,
                isPreview: true,
              });
            }
          }
        }
      } else if (effectiveMeasure) {
        this.paintMeasureBox(
          context,
          effectiveMeasure.anchors[0],
          effectiveMeasure.anchors[1],
          effectiveMeasure.metrics,
          metrics,
          snap.theme,
          width,
          height,
        );
      }

      // 3. Price & time axis highlight pills for active selected/dragged/drafted drawing
      if (axisTarget && axisTarget.pts.length > 0 && axisTarget.prices.length > 0) {
        this.paintAxisSelectionBadges({
          ctx: context,
          toolType: axisTarget.toolType,
          epochs: axisTarget.epochs,
          prices: axisTarget.prices,
          pts: axisTarget.pts,
          digits: snap.digits,
          displayTimezone: snap.displayTimezone ?? 'Asia/Kolkata',
          width,
          height,
        });
      }

      // 4. Render Magnet Snap Target Halo
      if (effectiveMagnet) {
        const mx = timeSecToX(effectiveMagnet.timeSec, metrics);
        const my = metrics.priceToCoordinate(effectiveMagnet.price);
        if (mx !== null && my !== null && mx >= -12 && mx <= width + 12 && my >= -12 && my <= height + 12) {
          context.save();
          context.strokeStyle = HANDLE_ACCENT;
          context.fillStyle = 'rgba(41, 98, 255, 0.22)';
          context.lineWidth = 1.75;
          context.beginPath();
          context.arc(mx, my, 6.5, 0, Math.PI * 2);
          context.fill();
          context.stroke();
          context.restore();
        }
      }

      context.restore();
      this.lastPerf = {
        durationMs: performance.now() - tStart,
        drawnCount,
      };
      if (this.pendingMainCatchup) {
        this.pendingMainCatchup = false;
      }
      if (fastTransient) {
        this.paintTransientLayer(metrics);
      }
    });
  }

  /** Renders transient drag, draft, measure, magnet, and hover handles onto dedicated canvas at 120fps without LWC chart redraws. */
  private paintTransientLayer(metricsOverride?: ChartTimeMetrics | null): void {
    const canvas = this.transientCanvas;
    const ctx = this.transientCtx;
    const snap = this.state;
    if (!canvas || !ctx || !this.transientSynced || !snap) return;

    this.clearTransientCanvasPixels();

    const hoverId = this.transientHover.drawingId;
    const hoverHandle = this.transientHover.handleIndex;
    const activeDrag = this.transientDrag;
    const effectiveDraft = this.transientDraft;
    const effectiveMeasure = this.transientMeasure;
    const effectiveMagnet = this.transientMagnet;

    if (!activeDrag && !effectiveDraft && !effectiveMeasure && !effectiveMagnet && !hoverId) {
      return;
    }

    const width = this.lastPlotSize.width;
    const height = this.lastPlotSize.height;
    if (width < 20 || height < 20) return;

    const metrics = metricsOverride ?? this.getTimeMetrics(width, height);
    if (!metrics) return;

    this.xCache.clear();
    const { h: hpr, v: vpr } = this.transientDpr;

    ctx.save();
    ctx.setTransform(hpr, 0, 0, vpr, 0, 0);
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.textBaseline = 'middle';

    let axisTarget: {
      toolType: ChartDrawingSchema['tool_type'];
      epochs: readonly number[];
      prices: readonly number[];
      pts: ScreenPoint[];
    } | null = null;

    if (activeDrag) {
      const item = this.preparedDrawings.find((p) => p.drawing.id === activeDrag.drawingId);
      if (item && !item.drawing.hidden) {
        const ptCount = anchorsEpochToScreenPoints(
          activeDrag.epochs,
          activeDrag.prices,
          metrics,
          this.scratchPts,
          this.xCache,
        );
        if (ptCount > 0) {
          if (item.drawing.tool_type !== 'text') {
            const capturedPts: ScreenPoint[] = [];
            for (let j = 0; j < ptCount; j += 1) {
              const p = this.scratchPts[j];
              if (p) capturedPts.push({ x: p.x, y: p.y });
            }
            axisTarget = {
              toolType: item.drawing.tool_type,
              epochs: activeDrag.epochs,
              prices: activeDrag.prices,
              pts: capturedPts,
            };
          }
          const isHovered = hoverId === item.drawing.id;
          this.paintSingleDrawing({
            ctx,
            drawing: item.drawing,
            props: item.props,
            pts: this.scratchPts,
            ptCount,
            firstPriceFallback: activeDrag.prices[0],
            precomputedFibLevels: activeDrag.fibLevels,
            metrics,
            digits: snap.digits,
            tickSize: snap.tickSize,
            width,
            height,
            theme: snap.theme,
            isSelected: true,
            isHovered,
            hoveredHandleIndex: isHovered ? hoverHandle : null,
            readOnly: snap.readOnly,
          });
        }
      }
    } else if (hoverId) {
      const item = this.preparedDrawings.find((p) => p.drawing.id === hoverId);
      if (item && !item.drawing.hidden) {
        const ptCount = anchorsEpochToScreenPoints(
          item.epochs,
          item.prices,
          metrics,
          this.scratchPts,
          this.xCache,
        );
        if (ptCount > 0) {
          // Outline/handles only (no fill double-compositing on top of static LWC drawing)
          const isSelected = snap.selectedIds.has(item.drawing.id);
          const outlineOnlyProps =
            item.props.fillOpacity > 0 ? { ...item.props, fillOpacity: 0 } : item.props;
          this.paintSingleDrawing({
            ctx,
            drawing: item.drawing,
            props: outlineOnlyProps,
            pts: this.scratchPts,
            ptCount,
            firstPriceFallback: item.prices[0],
            precomputedFibLevels: item.fibLevels,
            metrics,
            digits: snap.digits,
            tickSize: snap.tickSize,
            width,
            height,
            theme: snap.theme,
            isSelected,
            isHovered: true,
            hoveredHandleIndex: hoverHandle,
            readOnly: snap.readOnly,
          });
        }
      }
    }

    if (effectiveDraft) {
      const previewAnchors = effectiveDraft.previewAnchor
        ? [...effectiveDraft.anchors, effectiveDraft.previewAnchor]
        : [...effectiveDraft.anchors];

      if (effectiveDraft.toolType === 'measure') {
        if (previewAnchors.length >= 2 && previewAnchors[0] && previewAnchors[1]) {
          const metricsOut = computeMeasureMetrics({
            start: previewAnchors[0],
            end: previewAnchors[1],
            bars: metrics.bars,
            timeframeSeconds: metrics.timeframeSeconds,
            digits: snap.digits,
            pipSize: snap.pipSize,
          });
          this.paintMeasureBox(
            ctx,
            previewAnchors[0],
            previewAnchors[1],
            metricsOut,
            metrics,
            snap.theme,
            width,
            height,
          );
        }
      } else if (previewAnchors.length >= 1) {
        const previewProps = normalizeDrawingProps(
          effectiveDraft.toolType,
          snap.toolDefaults?.[effectiveDraft.toolType],
        );
        const pts = anchorsToScreenPoints(previewAnchors, metrics);
        if (pts && pts.length >= 1) {
          if (effectiveDraft.toolType !== 'text') {
            axisTarget = {
              toolType: effectiveDraft.toolType,
              epochs: previewAnchors.map((a) => isoUtcToEpochSec(a.time_utc)),
              prices: previewAnchors.map((a) => Number(a.price)),
              pts,
            };
          }
          if (
            (effectiveDraft.toolType === 'parallel_channel' ||
              effectiveDraft.toolType === 'fib_extension') &&
            pts.length === 2 &&
            pts[0] &&
            pts[1]
          ) {
            ctx.save();
            ctx.strokeStyle = previewProps.color;
            ctx.lineWidth = previewProps.width;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            ctx.lineTo(pts[1].x, pts[1].y);
            ctx.stroke();
            ctx.restore();
          } else {
            const synthetic: ChartDrawingSchema = {
              id: '__draft__',
              schema_version: 1,
              scope_type: 'explorer',
              session_id: null,
              symbol: '',
              tool_type: effectiveDraft.toolType,
              name: '',
              anchors: previewAnchors,
              props: previewProps as unknown as Record<string, unknown>,
              visible_timeframes: [],
              z_order: 999999,
              locked: false,
              hidden: false,
              created_at_utc: '',
              updated_at_utc: '',
            };
            this.paintSingleDrawing({
              ctx,
              drawing: synthetic,
              props: previewProps,
              pts,
              ptCount: pts.length,
              precomputedFibLevels: null,
              metrics,
              digits: snap.digits,
              tickSize: snap.tickSize,
              width,
              height,
              theme: snap.theme,
              isSelected: true,
              isHovered: false,
              hoveredHandleIndex: null,
              readOnly: false,
              isPreview: true,
            });
          }
        }
      }
    } else if (effectiveMeasure) {
      this.paintMeasureBox(
        ctx,
        effectiveMeasure.anchors[0],
        effectiveMeasure.anchors[1],
        effectiveMeasure.metrics,
        metrics,
        snap.theme,
        width,
        height,
      );
    }

    if (axisTarget && axisTarget.pts.length > 0 && axisTarget.prices.length > 0) {
      this.paintAxisSelectionBadges({
        ctx,
        toolType: axisTarget.toolType,
        epochs: axisTarget.epochs,
        prices: axisTarget.prices,
        pts: axisTarget.pts,
        digits: snap.digits,
        displayTimezone: snap.displayTimezone ?? 'Asia/Kolkata',
        width,
        height,
      });
    }

    if (effectiveMagnet) {
      const mx = timeSecToX(effectiveMagnet.timeSec, metrics);
      const my = metrics.priceToCoordinate(effectiveMagnet.price);
      if (
        mx !== null &&
        my !== null &&
        mx >= -12 &&
        mx <= width + 12 &&
        my >= -12 &&
        my <= height + 12
      ) {
        ctx.save();
        ctx.strokeStyle = HANDLE_ACCENT;
        ctx.fillStyle = 'rgba(41, 98, 255, 0.22)';
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.arc(mx, my, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
  }

  private paintSingleDrawing(params: {
    ctx: CanvasRenderingContext2D;
    drawing: ChartDrawingSchema;
    props: DrawingProps;
    pts: readonly ScreenPoint[];
    ptCount: number;
    firstPriceFallback?: number;
    precomputedFibLevels: readonly ComputedFibLevel[] | null;
    metrics: ChartTimeMetrics;
    digits: number;
    tickSize: string;
    width: number;
    height: number;
    theme: 'dark' | 'light';
    isSelected: boolean;
    isHovered: boolean;
    hoveredHandleIndex: number | null;
    readOnly: boolean;
    isPreview?: boolean;
  }): void {
    const { ctx, drawing, props, pts, ptCount, metrics, width, height, theme } = params;
    const p1 = ptCount >= 1 ? pts[0] : undefined;
    const p2 = ptCount >= 2 ? pts[1] : undefined;
    const p3 = ptCount >= 3 ? pts[2] : undefined;
    if (!p1) return;

    const baseAlpha = params.isPreview ? props.opacity * 0.85 : props.opacity;
    ctx.globalAlpha = baseAlpha;
    ctx.strokeStyle = props.color;
    ctx.lineWidth = params.isHovered && !params.isSelected ? props.width + 0.75 : props.width;
    applyDash(ctx, props.dash, props.width);

    switch (drawing.tool_type) {
      case 'horizontal_line': {
        if (p1.y >= -20 && p1.y <= height + 20) {
          const snapY = ctx.lineWidth <= 1.25 ? Math.round(p1.y) + 0.5 : p1.y;
          ctx.beginPath();
          ctx.moveTo(0, snapY);
          ctx.lineTo(width, snapY);
          ctx.stroke();

          if (props.showPriceLabels) {
            ctx.setLineDash([]);
            const dp = Math.max(0, Math.min(10, Math.trunc(params.digits)));
            const label =
              params.firstPriceFallback !== undefined && Number.isFinite(params.firstPriceFallback)
                ? params.firstPriceFallback.toFixed(dp)
                : formatPrice(drawing.anchors[0]?.price ?? '0', dp);
            ctx.font = '600 10.5px "Plus Jakarta Sans Variable", system-ui, sans-serif';
            const padW = ctx.measureText(label).width + 12;
            const bx = Math.max(4, width - padW - 6);
            const by = Math.max(4, Math.min(height - 20, snapY - 9));
            drawRoundedRect(ctx, bx, by, padW, 18, 3);
            ctx.fillStyle = props.color;
            ctx.fill();
            ctx.fillStyle = isLightHex(props.color) ? '#0b1120' : '#ffffff';
            ctx.fillText(label, bx + 6, by + 9.5);
          }
        }
        break;
      }
      case 'vertical_line': {
        if (p1.x >= -20 && p1.x <= width + 20) {
          const snapX = ctx.lineWidth <= 1.25 ? Math.round(p1.x) + 0.5 : p1.x;
          ctx.beginPath();
          ctx.moveTo(snapX, 0);
          ctx.lineTo(snapX, height);
          ctx.stroke();
        }
        break;
      }
      case 'trendline': {
        if (!p2) break;
        const clipped = clipInfiniteLineToViewport(
          p1,
          p2,
          props.extendLeft,
          props.extendRight,
          width,
          height,
        );
        if (clipped) {
          ctx.beginPath();
          ctx.moveTo(clipped[0].x, clipped[0].y);
          ctx.lineTo(clipped[1].x, clipped[1].y);
          ctx.stroke();
        }
        break;
      }
      case 'ray': {
        if (!p2) break;
        const clipped = clipInfiniteLineToViewport(p1, p2, false, true, width, height);
        if (clipped) {
          ctx.beginPath();
          ctx.moveTo(clipped[0].x, clipped[0].y);
          ctx.lineTo(clipped[1].x, clipped[1].y);
          ctx.stroke();
        }
        break;
      }
      case 'arrow': {
        if (!p2) break;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();

        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const headLen = Math.max(9, props.width * 4.2);
        const spread = Math.PI / 7;
        ctx.setLineDash([]);
        ctx.fillStyle = props.color;
        ctx.beginPath();
        ctx.moveTo(p2.x, p2.y);
        ctx.lineTo(
          p2.x - headLen * Math.cos(angle - spread),
          p2.y - headLen * Math.sin(angle - spread),
        );
        ctx.lineTo(
          p2.x - headLen * Math.cos(angle + spread),
          p2.y - headLen * Math.sin(angle + spread),
        );
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'rectangle': {
        if (!p2) break;
        const rxRaw = Math.min(p1.x, p2.x);
        const ryRaw = Math.min(p1.y, p2.y);
        const rw = Math.abs(p2.x - p1.x);
        const rh = Math.abs(p2.y - p1.y);
        const rx = ctx.lineWidth <= 1.25 ? Math.round(rxRaw) + 0.5 : rxRaw;
        const ry = ctx.lineWidth <= 1.25 ? Math.round(ryRaw) + 0.5 : ryRaw;
        if (props.fillOpacity > 0) {
          ctx.fillStyle = hexOrCssWithAlpha(props.fillColor, props.fillOpacity);
          ctx.fillRect(rx, ry, rw, rh);
        }
        ctx.strokeRect(rx, ry, rw, rh);
        break;
      }
      case 'parallel_channel': {
        if (!p2 || !p3) break;
        const p4: ScreenPoint = { x: p3.x + (p2.x - p1.x), y: p3.y + (p2.y - p1.y) };
        const clipped1 = clipInfiniteLineToViewport(
          p1,
          p2,
          props.extendLeft,
          props.extendRight,
          width,
          height,
        );
        const clipped2 = clipInfiniteLineToViewport(
          p3,
          p4,
          props.extendLeft,
          props.extendRight,
          width,
          height,
        );
        if (props.fillOpacity > 0 && clipped1 && clipped2) {
          ctx.fillStyle = hexOrCssWithAlpha(props.fillColor, props.fillOpacity);
          ctx.beginPath();
          ctx.moveTo(clipped1[0].x, clipped1[0].y);
          ctx.lineTo(clipped1[1].x, clipped1[1].y);
          ctx.lineTo(clipped2[1].x, clipped2[1].y);
          ctx.lineTo(clipped2[0].x, clipped2[0].y);
          ctx.closePath();
          ctx.fill();
        }
        if (clipped1) {
          ctx.beginPath();
          ctx.moveTo(clipped1[0].x, clipped1[0].y);
          ctx.lineTo(clipped1[1].x, clipped1[1].y);
          ctx.stroke();
        }
        if (clipped2) {
          ctx.beginPath();
          ctx.moveTo(clipped2[0].x, clipped2[0].y);
          ctx.lineTo(clipped2[1].x, clipped2[1].y);
          ctx.stroke();
        }
        const mid1: ScreenPoint = { x: (p1.x + p3.x) / 2, y: (p1.y + p3.y) / 2 };
        const mid2: ScreenPoint = { x: (p2.x + p4.x) / 2, y: (p2.y + p4.y) / 2 };
        const clippedMid = clipInfiniteLineToViewport(
          mid1,
          mid2,
          props.extendLeft,
          props.extendRight,
          width,
          height,
        );
        if (clippedMid) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.globalAlpha *= 0.72;
          ctx.beginPath();
          ctx.moveTo(clippedMid[0].x, clippedMid[0].y);
          ctx.lineTo(clippedMid[1].x, clippedMid[1].y);
          ctx.stroke();
          ctx.restore();
        }
        break;
      }
      case 'fib_retracement': {
        if (!p2 || !drawing.anchors[0] || !drawing.anchors[1]) break;
        const lvls =
          params.precomputedFibLevels ??
          computeFibRetracementLevels(
            drawing.anchors[0].price,
            drawing.anchors[1].price,
            props.fibLevels,
            params.digits,
            params.tickSize,
          );
        const xLeft = Math.max(0, props.extendLeft ? 0 : Math.min(p1.x, p2.x));
        const xRight = Math.min(width, props.extendRight ? width : Math.max(p1.x, p2.x));

        // Base anchor diagonal
        ctx.setLineDash([4, 4]);
        ctx.globalAlpha = baseAlpha * 0.65;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.globalAlpha = baseAlpha;

        this.paintFibLevels({
          ctx,
          levels: lvls,
          xLeft,
          xRight,
          metrics,
          props,
          height,
          theme,
        });
        break;
      }
      case 'fib_extension': {
        if (!p2 || !p3 || !drawing.anchors[0] || !drawing.anchors[1] || !drawing.anchors[2]) {
          break;
        }
        const lvls =
          params.precomputedFibLevels ??
          computeFibExtensionLevels(
            drawing.anchors[0].price,
            drawing.anchors[1].price,
            drawing.anchors[2].price,
            props.fibLevels,
            params.digits,
            params.tickSize,
          );
        const xLeft = Math.max(0, props.extendLeft ? 0 : Math.min(p1.x, p2.x, p3.x));
        const xRight = Math.min(width, props.extendRight ? width : Math.max(p1.x, p2.x, p3.x));

        ctx.setLineDash([4, 4]);
        ctx.globalAlpha = baseAlpha * 0.65;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineTo(p3.x, p3.y);
        ctx.stroke();
        ctx.globalAlpha = baseAlpha;

        this.paintFibLevels({
          ctx,
          levels: lvls,
          xLeft,
          xRight,
          metrics,
          props,
          height,
          theme,
        });
        break;
      }
      case 'text': {
        ctx.setLineDash([]);
        ctx.font = `600 ${props.fontSize}px "Plus Jakarta Sans Variable", system-ui, sans-serif`;
        const lines = (props.text || 'Note').split('\n');
        let maxW = 40;
        for (const line of lines) {
          const w = ctx.measureText(line).width;
          if (w > maxW) maxW = w;
        }
        const lineH = props.fontSize + 5;
        const boxW = maxW + 16;
        const boxH = lines.length * lineH + 10;
        const bx = p1.x;
        const by = p1.y - boxH / 2;

        drawRoundedRect(ctx, bx, by, boxW, boxH, 5);
        const sameColorFill = props.color.toLowerCase() === props.fillColor.toLowerCase();
        ctx.fillStyle =
          props.fillOpacity > 0 && !sameColorFill
            ? hexOrCssWithAlpha(props.fillColor, Math.max(0.22, props.fillOpacity))
            : theme === 'light'
              ? 'rgba(255, 255, 255, 0.94)'
              : 'rgba(13, 19, 31, 0.92)';
        ctx.fill();
        ctx.strokeStyle = props.color;
        ctx.lineWidth = params.isSelected ? 1.75 : 1;
        ctx.stroke();

        ctx.fillStyle =
          theme === 'dark' && props.color.toLowerCase() === '#2962ff' ? '#93c5fd' : props.color;
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx] ?? '';
          ctx.fillText(line, bx + 8, by + 5 + lineH * idx + lineH / 2);
        }
        break;
      }
    }

    // Selection or Hover Handles (8-handle rectangles, mid-line handles for H/V lines, crisp rings)
    if (params.isSelected || params.isHovered) {
      ctx.setLineDash([]);
      const handles = getDrawingHandlePoints(drawing.tool_type, pts, ptCount, {
        plotWidth: width,
        plotHeight: height,
      });
      const handleFill = theme === 'light' ? '#ffffff' : '#0b1120';
      const handleRing = drawing.locked ? '#64748b' : HANDLE_ACCENT;
      for (let idx = 0; idx < handles.length; idx += 1) {
        const hp = handles[idx];
        if (!hp || hp.x < -16 || hp.x > width + 16 || hp.y < -16 || hp.y > height + 16) {
          continue;
        }
        const activeHandle = params.hoveredHandleIndex === hp.index;
        const radius = params.isSelected ? (activeHandle ? 5.75 : 4.5) : 3.5;
        if (activeHandle && !drawing.locked) {
          ctx.fillStyle = 'rgba(41, 98, 255, 0.25)';
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, radius + 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = drawing.locked ? '#94a3b8' : handleFill;
        ctx.strokeStyle = handleRing;
        ctx.lineWidth = activeHandle ? 2.25 : 1.75;
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  private paintAxisSelectionBadges(params: {
    ctx: CanvasRenderingContext2D;
    toolType: ChartDrawingSchema['tool_type'];
    epochs: readonly number[];
    prices: readonly number[];
    pts: readonly ScreenPoint[];
    digits: number;
    displayTimezone: string;
    width: number;
    height: number;
  }): void {
    const { ctx, toolType, epochs, prices, pts, digits, displayTimezone, width, height } = params;
    ctx.save();
    ctx.font = '600 10.5px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    const dp = Math.max(0, Math.min(10, Math.trunc(digits)));

    // Right price axis band + level badges
    if (toolType !== 'vertical_line') {
      const priceEntries: Array<{ y: number; text: string }> = [];
      for (let i = 0; i < pts.length && i < prices.length && priceEntries.length < 2; i += 1) {
        const pt = pts[i];
        const pVal = prices[i];
        if (!pt || pVal === undefined || !Number.isFinite(pVal)) continue;
        const formatted = pVal.toFixed(dp);
        if (!priceEntries.some((p) => p.text === formatted && Math.abs(p.y - pt.y) < 4)) {
          priceEntries.push({ y: pt.y, text: formatted });
        }
      }
      if (priceEntries.length === 2 && priceEntries[0] && priceEntries[1]) {
        const minY = Math.max(0, Math.min(priceEntries[0].y, priceEntries[1].y));
        const maxY = Math.min(height, Math.max(priceEntries[0].y, priceEntries[1].y));
        if (maxY > minY) {
          ctx.fillStyle = AXIS_BAND_BG;
          ctx.fillRect(width - 6, minY, 6, maxY - minY);
        }
      }
      let prevBadgeY: number | null = null;
      for (const entry of priceEntries) {
        if (entry.y < -12 || entry.y > height + 12) continue;
        const tw = ctx.measureText(entry.text).width + 12;
        const bx = Math.max(4, width - tw - 4);
        let by = Math.max(4, Math.min(height - 22, entry.y - 9));
        if (prevBadgeY !== null && Math.abs(by - prevBadgeY) < 19) {
          by = entry.y >= prevBadgeY ? Math.min(height - 22, prevBadgeY + 19) : Math.max(4, prevBadgeY - 19);
        }
        prevBadgeY = by;
        drawRoundedRect(ctx, bx, by, tw, 18, 3);
        ctx.fillStyle = AXIS_BADGE_BG;
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(entry.text, bx + 6, by + 9.5);
      }
    }

    // Bottom time axis band + timestamp badges
    if (toolType !== 'horizontal_line') {
      const timeEntries: Array<{ x: number; text: string }> = [];
      const indices = epochs.length >= 2 ? [0, epochs.length - 1] : [0];
      for (const idx of indices) {
        const pt = pts[idx];
        const tVal = epochs[idx];
        if (!pt || tVal === undefined || !Number.isFinite(tVal)) continue;
        const label = formatCompactAxisEpoch(tVal, displayTimezone);
        if (!timeEntries.some((t) => Math.abs(t.x - pt.x) < 4)) {
          timeEntries.push({ x: pt.x, text: label });
        }
      }
      if (timeEntries.length === 2 && timeEntries[0] && timeEntries[1]) {
        const minX = Math.max(0, Math.min(timeEntries[0].x, timeEntries[1].x));
        const maxX = Math.min(width, Math.max(timeEntries[0].x, timeEntries[1].x));
        if (maxX > minX) {
          ctx.fillStyle = AXIS_BAND_BG;
          ctx.fillRect(minX, height - 4, maxX - minX, 4);
        }
      }
      let prevBox: { left: number; right: number } | null = null;
      for (const entry of timeEntries) {
        if (entry.x < -40 || entry.x > width + 40) continue;
        const tw = ctx.measureText(entry.text).width + 12;
        const bx = Math.max(4, Math.min(width - tw - 4, entry.x - tw / 2));
        const by = Math.max(4, height - 22);
        if (prevBox && bx < prevBox.right + 6 && bx + tw > prevBox.left - 6) {
          continue;
        }
        prevBox = { left: bx, right: bx + tw };
        drawRoundedRect(ctx, bx, by, tw, 18, 3);
        ctx.fillStyle = AXIS_BADGE_BG;
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(entry.text, bx + 6, by + 9.5);
      }
    }

    ctx.restore();
  }

  private paintFibLevels(params: {
    ctx: CanvasRenderingContext2D;
    levels: readonly ComputedFibLevel[];
    xLeft: number;
    xRight: number;
    metrics: ChartTimeMetrics;
    props: DrawingProps;
    height: number;
    theme: 'dark' | 'light';
  }): void {
    const { ctx, levels, xLeft, xRight, metrics, props, height, theme } = params;
    if (xRight <= xLeft) return;

    const sortedLevels = levels
      .map((lvl) => ({ lvl, y: metrics.priceToCoordinate(lvl.priceNum) }))
      .filter((item): item is { lvl: (typeof levels)[number]; y: number } => item.y !== null)
      .sort((a, b) => a.y - b.y);

    // Subtle shaded bands between consecutive enabled Fib levels
    for (let i = 0; i < sortedLevels.length - 1; i += 1) {
      const top = sortedLevels[i];
      const bot = sortedLevels[i + 1];
      if (!top || !bot) continue;
      if (bot.y < -20 || top.y > height + 20) continue;
      ctx.fillStyle = hexOrCssWithAlpha(bot.lvl.color, i % 2 === 0 ? 0.06 : 0.03);
      ctx.fillRect(xLeft, top.y, xRight - xLeft, bot.y - top.y);
    }

    ctx.font = '600 10.5px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    for (const item of sortedLevels) {
      if (item.y < -16 || item.y > height + 16) continue;
      ctx.strokeStyle = item.lvl.color;
      ctx.lineWidth = props.width * 0.85;
      applyDash(ctx, props.dash, props.width);
      ctx.beginPath();
      ctx.moveTo(xLeft, item.y);
      ctx.lineTo(xRight, item.y);
      ctx.stroke();

      if (props.showPercentLabels || props.showPriceLabels) {
        const parts: string[] = [];
        if (props.showPercentLabels) parts.push(`${item.lvl.ratio} (${item.lvl.percentLabel})`);
        if (props.showPriceLabels) parts.push(item.lvl.priceStr);
        const text = parts.join(' · ');
        const tx = Math.max(4, Math.min(xRight - 140, xLeft + 6));
        ctx.fillStyle = theme === 'light' ? 'rgba(255,255,255,0.75)' : 'rgba(11,18,32,0.72)';
        const tw = ctx.measureText(text).width + 6;
        ctx.fillRect(tx - 2, item.y - 12, tw, 13);
        ctx.fillStyle = item.lvl.color;
        ctx.fillText(text, tx + 1, item.y - 5.5);
      }
    }
  }

  private paintMeasureBox(
    ctx: CanvasRenderingContext2D,
    start: DrawingAnchorSchema,
    end: DrawingAnchorSchema,
    metricsOut: MeasureMetrics,
    metrics: ChartTimeMetrics,
    theme: 'dark' | 'light',
    width: number,
    height: number,
  ): void {
    const pts = anchorsToScreenPoints([start, end], metrics);
    if (!pts || pts.length < 2 || !pts[0] || !pts[1]) return;
    const p1 = pts[0];
    const p2 = pts[1];

    const rx = Math.min(p1.x, p2.x);
    const ry = Math.min(p1.y, p2.y);
    const rw = Math.max(1, Math.abs(p2.x - p1.x));
    const rh = Math.max(1, Math.abs(p2.y - p1.y));
    const accent = metricsOut.isPositive ? '#22c55e' : '#ef4444';

    ctx.save();
    ctx.fillStyle = metricsOut.isPositive
      ? 'rgba(34, 197, 94, 0.14)'
      : 'rgba(239, 68, 68, 0.14)';
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25;
    ctx.strokeRect(rx, ry, rw, rh);

    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const line1 = `${metricsOut.priceDeltaStr} (${metricsOut.percentDeltaStr}) · ${metricsOut.pipsDeltaStr}`;
    const line2 = `${metricsOut.barCount} bars · ${metricsOut.durationLabel}`;
    ctx.font = '600 11px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    const boxW = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 18;
    const boxH = 38;
    const bx = Math.max(8, Math.min(width - boxW - 8, (p1.x + p2.x) / 2 - boxW / 2));
    const by = Math.max(8, Math.min(height - boxH - 8, p2.y + 12));

    drawRoundedRect(ctx, bx, by, boxW, boxH, 5);
    ctx.fillStyle = theme === 'light' ? 'rgba(255,255,255,0.96)' : 'rgba(15,23,42,0.96)';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillText(line1, bx + 9, by + 13);
    ctx.fillStyle = theme === 'light' ? '#334155' : '#cbd5e1';
    ctx.fillText(line2, bx + 9, by + 27);
    ctx.restore();
  }
}
