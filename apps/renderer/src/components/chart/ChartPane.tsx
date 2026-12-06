import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesPrimitive,
  type LineData,
  type LineWidth,
  type LogicalRange,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
  type WhitespaceData,
} from 'lightweight-charts';
import { Plus } from 'lucide-react';
import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { snapPriceToTick } from '../../trading/decimalMath';
import { formatAxisPickLabel } from '../../replay/replayDateUtils';
import type { CandleFeed, ChartBar, ChartScaleMode, ViewportCommand } from '../../chart/types';
import {
  AlertOverlayPrimitive,
  type AlertHitResult,
  type AlertOverlaySnapshot,
} from '../../chart/overlays/AlertOverlayPrimitive';
import {
  DrawingOverlayPrimitive,
  type DrawingPerfStats,
} from '../../chart/overlays/DrawingOverlayPrimitive';
import { TradingChartOverlayPrimitive } from '../../chart/overlays/TradingChartOverlayPrimitive';
import type { OverlayHitResult, TradingOverlaySnapshot } from '../../chart/overlays/overlayTypes';
import type {
  ChartTemplateColorsSchema,
  DrawingAnchorSchema,
  IndicatorTickPoint,
} from '@trading-astra/shared-types';
import type {
  ActiveDrawingDraft,
  ChartTimeMetrics,
  DrawingHitResult,
  DrawingOverlaySnapshot,
  MeasureMetrics,
} from '../../drawings/types';
import type {
  ComputedIndicatorSeries,
  IndicatorOutputSpec,
  IndicatorPaneLayout,
} from '../../indicators/types';
import { extractUtcEpochSeconds, formatChartTick, formatCrosshairTime } from '../../utils/chartTime';

export interface ChartPaneHandle {
  resetView: () => void;
  fitAllLoaded: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  setOverlaySnapshot: (snap: TradingOverlaySnapshot | null) => void;
  hitTestOverlay: (x: number, y: number) => OverlayHitResult | null;
  setDrawingSnapshot: (snap: DrawingOverlaySnapshot | null) => void;
  setTransientDrawingHover: (drawingId: string | null, handleIndex: number | null) => void;
  setTransientDrawingDraft: (
    draft: ActiveDrawingDraft | null | undefined,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ) => void;
  setTransientDrawingMeasure: (
    measure:
      | { anchors: [DrawingAnchorSchema, DrawingAnchorSchema]; metrics: MeasureMetrics }
      | null
      | undefined,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ) => void;
  setTransientDrawingDrag: (
    drawingId: string | null,
    anchors: DrawingAnchorSchema[] | null,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ) => void;
  setTransientDrawingDragFast: (
    drawingId: string | null,
    epochs: number[] | null,
    prices: number[] | null,
    magnet?: { timeSec: number; price: number } | null | undefined,
  ) => void;
  clearTransientDrawing: () => void;
  setCursorStyle: (cursor: string | null) => void;
  hitTestDrawing: (x: number, y: number) => DrawingHitResult | null;
  getDrawingTimeMetrics: () => ChartTimeMetrics | null;
  getLastDrawingPerf: () => DrawingPerfStats;
  setAlertSnapshot: (snap: AlertOverlaySnapshot | null) => void;
  setTransientAlertDrag: (ruleId: string | null, priceNum: number | null) => void;
  setHoveredAlertDelete: (ruleId: string | null) => void;
  hitTestAlert: (x: number, y: number) => AlertHitResult | null;
  yToPrice: (y: number) => number | null;
  priceToY: (price: number) => number | null;
  xToTimeSec: (x: number) => number | null;
  scrollToPrice: (priceNum: number) => void;
  setInteractionLocked: (locked: boolean) => void;
  getPlotRect: () => DOMRect | null;
  getMainPaneHeight: () => number | null;
  applyIndicatorTickUpdates: (updates: IndicatorTickPoint[]) => void;
  reapplyIndicatorSeries: (seriesById: Record<string, ComputedIndicatorSeries>) => void;
}

interface ChartPaneProps {
  feed: CandleFeed | null;
  bars: ChartBar[];
  hasMoreLeft: boolean;
  loadingInitial: boolean;
  loadingMore: boolean;
  viewportCommand?: ViewportCommand | null;
  digits: number;
  timeframeSeconds?: number;
  displayTimezone: string;
  theme: 'dark' | 'light';
  customColors?: ChartTemplateColorsSchema | null;
  scaleMode: ChartScaleMode;
  autoScale: boolean;
  invertScale: boolean;
  onCrosshairBar: (bar: ChartBar | null) => void;
  onNeedOlderHistory: () => void;
  onLiveBar?: (bar: ChartBar) => void;
  onVisibleTimeRangeChange?: (fromEpochSec: number, toEpochSec: number) => void;
  replayActive?: boolean;
  pickReplayStartMode?: boolean;
  onPickReplayStart?: (epochSec: number) => void;
  autoFollow?: boolean;
  onPointerDownChart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onContextMenuChart?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onPointerMoveChart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerLeaveChart?: () => void;
  onDoubleClickChart?: (e: React.MouseEvent<HTMLDivElement>) => void;
  cursorOverride?: string | null;
  overlayChildren?: React.ReactNode;
  indicatorHasAuthoritativeConfig?: boolean;
  allowLegacyVolumeFallback?: boolean;
  indicatorSeries?: ComputedIndicatorSeries[];
  onIndicatorPaneLayoutsChange?: (layouts: IndicatorPaneLayout[]) => void;
  quickAlertEnabled?: boolean;
  canShowQuickAlert?: () => boolean;
  quickAlertTickSize?: string;
  onQuickCreateAlert?: (priceStr: string) => void;
}

function pruneEmptySubPanes(chart: IChartApi): void {
  if (typeof chart.panes !== 'function' || typeof chart.removePane !== 'function') return;
  const currentPanes = chart.panes();
  for (let idx = currentPanes.length - 1; idx >= 1; idx -= 1) {
    const p = currentPanes[idx];
    if (p && p.getSeries().length === 0) {
      try {
        chart.removePane(idx);
      } catch {
        // Pane removed automatically
      }
    }
  }
}

const EMPTY_INDICATOR_SERIES: ComputedIndicatorSeries[] = [];

interface ManagedIndicatorOutput {
  series: ISeriesApi<'Line'> | ISeriesApi<'Histogram'>;
  seriesType: 'line' | 'histogram';
  priceLines: IPriceLine[];
}

interface ManagedIndicatorEntry {
  instanceId: string;
  placement: 'overlay' | 'pane';
  paneIndex: number;
  outputs: Map<string, ManagedIndicatorOutput>;
}

function clampLineWidth(raw: unknown, fallback = 2): LineWidth {
  const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : fallback;
  if (num <= 1) return 1;
  if (num === 2) return 2;
  if (num === 3) return 3;
  return 4;
}

function toLineDataList(
  ser: ComputedIndicatorSeries,
  outKey: string,
): Array<LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> {
  const vals = ser.values[outKey] ?? [];
  const cols = ser.colors[outKey] ?? [];
  const result: Array<LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> = [];
  for (let i = 0; i < ser.times.length; i += 1) {
    const t = ser.times[i];
    if (t === undefined) continue;
    const v = vals[i];
    const ts = t as UTCTimestamp;
    if (v === null || v === undefined || !Number.isFinite(v)) {
      result.push({ time: ts });
    } else {
      const c = cols[i];
      result.push(c ? { time: ts, value: v, color: c } : { time: ts, value: v });
    }
  }
  return result;
}

function toHistogramDataList(
  ser: ComputedIndicatorSeries,
  outKey: string,
): Array<HistogramData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> {
  const vals = ser.values[outKey] ?? [];
  const cols = ser.colors[outKey] ?? [];
  const result: Array<HistogramData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> = [];
  for (let i = 0; i < ser.times.length; i += 1) {
    const t = ser.times[i];
    if (t === undefined) continue;
    const v = vals[i];
    const ts = t as UTCTimestamp;
    if (v === null || v === undefined || !Number.isFinite(v)) {
      result.push({ time: ts });
    } else {
      const c = cols[i];
      result.push(c ? { time: ts, value: v, color: c } : { time: ts, value: v });
    }
  }
  return result;
}

function resolveOutputColor(
  ser: ComputedIndicatorSeries,
  outSpec: IndicatorOutputSpec,
): string {
  const styles = ser.instance.styles ?? {};
  if (outSpec.key.endsWith('_ma') && typeof styles.ma_color === 'string') {
    return styles.ma_color;
  }
  if (outSpec.key === 'volume' && typeof styles.up_color === 'string') {
    return styles.up_color;
  }
  if (typeof styles.color === 'string') {
    return styles.color;
  }
  return outSpec.default_color || '#38bdf8';
}

interface ThemeColors {
  bg: string;
  text: string;
  border: string;
  grid: string;
  crosshair: string;
  up: string;
  down: string;
  wickUp: string;
  wickDown: string;
  borderUp: string;
  borderDown: string;
  volUp: string;
  volDown: string;
}

function getThemeColors(
  theme: 'dark' | 'light',
  custom?: ChartTemplateColorsSchema | null,
): ThemeColors {
  const base: ThemeColors =
    theme === 'light'
      ? {
          bg: '#ffffff',
          text: '#334155',
          border: '#cbd5e1',
          grid: 'rgba(148, 163, 184, 0.28)',
          crosshair: '#64748b',
          up: '#16a34a',
          down: '#dc2626',
          wickUp: '#16a34a',
          wickDown: '#dc2626',
          borderUp: '#16a34a',
          borderDown: '#dc2626',
          volUp: 'rgba(22, 163, 74, 0.35)',
          volDown: 'rgba(220, 38, 38, 0.35)',
        }
      : {
          bg: '#0e131b',
          text: '#9aa9be',
          border: '#273447',
          grid: 'rgba(45, 59, 80, 0.45)',
          crosshair: '#64748b',
          up: '#22c55e',
          down: '#ef4444',
          wickUp: '#22c55e',
          wickDown: '#ef4444',
          borderUp: '#22c55e',
          borderDown: '#ef4444',
          volUp: 'rgba(34, 197, 94, 0.42)',
          volDown: 'rgba(239, 68, 68, 0.42)',
        };
  if (!custom) return base;
  const up = custom.up_color ?? base.up;
  const down = custom.down_color ?? base.down;
  return {
    ...base,
    bg: custom.background_color ?? base.bg,
    grid: custom.grid_color ?? base.grid,
    up,
    down,
    wickUp: custom.wick_up_color ?? up,
    wickDown: custom.wick_down_color ?? down,
    borderUp: custom.border_up_color ?? up,
    borderDown: custom.border_down_color ?? down,
  };
}

function toPriceScaleMode(mode: ChartScaleMode): PriceScaleMode {
  if (mode === 'log') return PriceScaleMode.Logarithmic;
  if (mode === 'percent') return PriceScaleMode.Percentage;
  return PriceScaleMode.Normal;
}

export const ChartPane = memo(forwardRef<ChartPaneHandle, ChartPaneProps>(function ChartPane(
  {
    feed,
    bars,
    hasMoreLeft,
    loadingInitial,
    loadingMore,
    viewportCommand = null,
    digits,
    timeframeSeconds = 60,
    displayTimezone,
    theme,
    customColors = null,
    scaleMode,
    autoScale,
    invertScale,
    onCrosshairBar,
    onNeedOlderHistory,
    onLiveBar,
    onVisibleTimeRangeChange,
    replayActive = false,
    pickReplayStartMode = false,
    onPickReplayStart,
    autoFollow = false,
    onPointerDownChart,
    onContextMenuChart,
    onPointerMoveChart,
    onPointerLeaveChart,
    onDoubleClickChart,
    cursorOverride = null,
    overlayChildren,
    indicatorHasAuthoritativeConfig = false,
    allowLegacyVolumeFallback = false,
    indicatorSeries = EMPTY_INDICATOR_SERIES,
    onIndicatorPaneLayoutsChange,
    quickAlertEnabled = false,
    canShowQuickAlert,
    quickAlertTickSize = '0.01',
    onQuickCreateAlert,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const transientDrawingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const interactionLockedRef = useRef<boolean>(false);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const managedIndicatorsRef = useRef<Map<string, ManagedIndicatorEntry>>(new Map());
  const indicatorTopologyKeyRef = useRef<string>('');
  const paneLayoutsKeyRef = useRef<string>('');
  const indicatorPaneRafRef = useRef<number | null>(null);
  const drawingPrimitiveRef = useRef<DrawingOverlayPrimitive>(new DrawingOverlayPrimitive());
  const overlayPrimitiveRef = useRef<TradingChartOverlayPrimitive>(new TradingChartOverlayPrimitive());
  const alertPrimitiveRef = useRef<AlertOverlayPrimitive>(new AlertOverlayPrimitive());
  const timeframeSecondsRef = useRef<number>(timeframeSeconds);
  const drawingCursorRef = useRef<string | null>(null);
  const cursorOverrideRef = useRef<string | null | undefined>(cursorOverride);
  const [quickPlusHover, setQuickPlusHover] = useState<{
    left: number;
    y: number;
    priceStr: string;
  } | null>(null);
  const quickPlusPinnedRef = useRef(false);
  const quickPlusRafRef = useRef<number | null>(null);
  const quickPlusPendingClientRef = useRef<{ x: number; y: number } | null>(null);

  const visibleQuickPlus =
    quickAlertEnabled && !pickReplayStartMode && bars.length > 0 ? quickPlusHover : null;

  const updateQuickPlusAtClient = (clientX: number, clientY: number) => {
    if (
      !quickAlertEnabled ||
      pickReplayStartMode ||
      bars.length === 0 ||
      (canShowQuickAlert && !canShowQuickAlert())
    ) {
      setQuickPlusHover((prev) => (prev === null ? prev : null));
      return;
    }
    if (quickPlusPinnedRef.current) return;

    const host = containerRef.current;
    const chart = chartRef.current;
    if (!host || !chart) return;
    const rect = host.getBoundingClientRect();
    const chartApi = chart as unknown as {
      paneSize?: (idx?: number) => { width?: number; height?: number };
      panes?: () => Array<{ getHeight?: () => number }>;
    };
    const paneSz = typeof chartApi.paneSize === 'function' ? chartApi.paneSize(0) : null;
    const mainH =
      typeof paneSz?.height === 'number' && paneSz.height > 0
        ? paneSz.height
        : (chartApi.panes?.()[0]?.getHeight?.() ?? Math.max(0, rect.height - 28));
    const plotW =
      typeof paneSz?.width === 'number' && paneSz.width > 0
        ? paneSz.width
        : Math.max(80, rect.width - 56);

    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    if (localX < 0 || localX > plotW + 2 || localY < 14 || localY > mainH - 14) {
      setQuickPlusHover((prev) => (prev === null ? prev : null));
      return;
    }

    const rawPrice = overlayPrimitiveRef.current.yToPrice(localY);
    if (rawPrice === null || !Number.isFinite(rawPrice)) {
      setQuickPlusHover((prev) => (prev === null ? prev : null));
      return;
    }
    const snapped = snapPriceToTick(rawPrice, quickAlertTickSize, digits);
    if (!snapped) return;

    const roundedY = Math.round(localY);
    const nextLeft = Math.max(8, Math.round(plotW - 26));
    setQuickPlusHover((prev) =>
      prev && prev.y === roundedY && prev.left === nextLeft && prev.priceStr === snapped
        ? prev
        : { left: nextLeft, y: roundedY, priceStr: snapped },
    );
  };

  const scheduleQuickPlusAtClient = (clientX: number, clientY: number) => {
    if (
      !quickAlertEnabled ||
      pickReplayStartMode ||
      bars.length === 0 ||
      (canShowQuickAlert && !canShowQuickAlert())
    ) {
      if (quickPlusHover !== null) setQuickPlusHover(null);
      return;
    }
    quickPlusPendingClientRef.current = { x: clientX, y: clientY };
    if (quickPlusRafRef.current !== null) return;
    quickPlusRafRef.current = window.requestAnimationFrame(() => {
      quickPlusRafRef.current = null;
      const pending = quickPlusPendingClientRef.current;
      quickPlusPendingClientRef.current = null;
      if (pending) {
        updateQuickPlusAtClient(pending.x, pending.y);
      }
    });
  };

  useEffect(() => {
    timeframeSecondsRef.current = timeframeSeconds;
  }, [timeframeSeconds]);

  useEffect(() => {
    cursorOverrideRef.current = cursorOverride;
    if (wrapRef.current) {
      wrapRef.current.style.cursor = cursorOverride ?? drawingCursorRef.current ?? '';
    }
  }, [cursorOverride]);

  const barMapRef = useRef<Map<number, ChartBar>>(new Map());
  const prevMetaRef = useRef<{
    feedKey: string;
    firstTime: number | null;
    lastTime: number | null;
    hasAnyVolume: boolean;
    length: number;
    cmdSeq: number;
  }>({
    feedKey: '',
    firstTime: null,
    lastTime: null,
    hasAnyVolume: false,
    length: 0,
    cmdSeq: 0,
  });

  const [hoverCut, setHoverCut] = useState<{ x: number; timeSec: number } | null>(null);
  const [confirmWipeX, setConfirmWipeX] = useState<number | null>(null);
  const hoverCutRef = useRef<{ x: number; timeSec: number } | null>(null);
  const wipeTimerRef = useRef<number | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const resizeRafRef = useRef<number | null>(null);
  const revealRafRef = useRef<number | null>(null);
  const suppressRangeRef = useRef<boolean>(false);
  const didMountOptionsRef = useRef<boolean>(false);
  const didMountTzRef = useRef<boolean>(false);
  const displayTzRef = useRef(displayTimezone);
  const hasMoreLeftRef = useRef(hasMoreLeft);
  const onCrosshairRef = useRef(onCrosshairBar);
  const onNeedOlderRef = useRef(onNeedOlderHistory);
  const onVisibleChangeRef = useRef(onVisibleTimeRangeChange);
  const onIndicatorPaneLayoutsRef = useRef(onIndicatorPaneLayoutsChange);
  const replayActiveRef = useRef(replayActive);
  const pickModeRef = useRef(pickReplayStartMode);
  const onPickStartRef = useRef(onPickReplayStart);
  const autoFollowRef = useRef(autoFollow);

  useEffect(() => {
    replayActiveRef.current = replayActive;
  }, [replayActive]);

  useEffect(() => {
    pickModeRef.current = pickReplayStartMode;
    if (!pickReplayStartMode) {
      hoverCutRef.current = null;
      setHoverCut(null);
    }
  }, [pickReplayStartMode]);

  useEffect(() => {
    return () => {
      if (wipeTimerRef.current !== null) {
        window.clearTimeout(wipeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    onPickStartRef.current = onPickReplayStart;
  }, [onPickReplayStart]);

  useEffect(() => {
    const wasEnabled = autoFollowRef.current;
    autoFollowRef.current = autoFollow;
    const chart = chartRef.current;
    if (!chart || !autoFollow || wasEnabled) return;
    const ts = chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    const len = barMapRef.current.size;
    if (range && len > 0) {
      const lastIdx = len - 1;
      if (lastIdx > range.to - 1 || lastIdx < range.from) {
        ts.setVisibleLogicalRange({
          from: range.from + (lastIdx - range.to + 6),
          to: lastIdx + 6,
        });
      }
    }
  }, [autoFollow]);

  useEffect(() => {
    displayTzRef.current = displayTimezone;
    if (!didMountTzRef.current) {
      didMountTzRef.current = true;
      return;
    }
    chartRef.current?.applyOptions({
      localization: {
        timeFormatter: (t: Parameters<typeof formatCrosshairTime>[0]) =>
          formatCrosshairTime(t, displayTzRef.current),
      },
      timeScale: {
        tickMarkFormatter: (
          t: Parameters<typeof formatChartTick>[0],
          tickMarkType: Parameters<typeof formatChartTick>[1],
        ) => formatChartTick(t, tickMarkType, displayTzRef.current),
      },
    });
  }, [displayTimezone]);

  useEffect(() => {
    hasMoreLeftRef.current = hasMoreLeft;
  }, [hasMoreLeft]);

  useEffect(() => {
    onCrosshairRef.current = onCrosshairBar;
  }, [onCrosshairBar]);

  useEffect(() => {
    onNeedOlderRef.current = onNeedOlderHistory;
  }, [onNeedOlderHistory]);

  useEffect(() => {
    onVisibleChangeRef.current = onVisibleTimeRangeChange;
  }, [onVisibleTimeRangeChange]);

  useEffect(() => {
    onIndicatorPaneLayoutsRef.current = onIndicatorPaneLayoutsChange;
  }, [onIndicatorPaneLayoutsChange]);

  const reportIndicatorPaneLayouts = useRef<() => void>(() => {});
  reportIndicatorPaneLayouts.current = () => {
    const chart = chartRef.current;
    const hostEl = containerRef.current;
    if (!chart || !hostEl) return;
    const panes = typeof chart.panes === 'function' ? chart.panes() : [];
    const hostRect = hostEl.getBoundingClientRect();
    const layouts: IndicatorPaneLayout[] = [];
    for (const entry of managedIndicatorsRef.current.values()) {
      if (entry.placement !== 'pane' || entry.paneIndex <= 0) continue;
      const paneApi = panes[entry.paneIndex];
      if (!paneApi) continue;
      let topPx = 0;
      const paneEl =
        typeof paneApi.getHTMLElement === 'function' ? paneApi.getHTMLElement() : null;
      if (paneEl) {
        const paneRect = paneEl.getBoundingClientRect();
        topPx = Math.max(0, paneRect.top - hostRect.top);
      } else {
        for (let i = 0; i < entry.paneIndex; i += 1) {
          topPx += panes[i]?.getHeight?.() ?? 0;
        }
      }
      const heightPx = paneApi.getHeight?.() ?? 0;
      layouts.push({
        instanceId: entry.instanceId,
        paneIndex: entry.paneIndex,
        topPx,
        heightPx,
      });
    }
    layouts.sort((a, b) => a.paneIndex - b.paneIndex);
    const key = layouts
      .map((l) => `${l.instanceId}:${l.paneIndex}:${Math.round(l.topPx)}:${Math.round(l.heightPx)}`)
      .join('|');
    if (key !== paneLayoutsKeyRef.current) {
      paneLayoutsKeyRef.current = key;
      onIndicatorPaneLayoutsRef.current?.(layouts);
    }
  };

  const colors = useMemo(
    () => getThemeColors(theme, customColors),
    [theme, customColors],
  );

  useImperativeHandle(
    ref,
    () => ({
      resetView: () => {
        const chart = chartRef.current;
        if (!chart) return;
        const len = barMapRef.current.size;
        if (len > 140) {
          chart.timeScale().setVisibleLogicalRange({ from: len - 140, to: len + 4 });
        } else {
          chart.timeScale().fitContent();
        }
        chart.priceScale('right').applyOptions({ autoScale: true });
      },
      fitAllLoaded: () => {
        chartRef.current?.timeScale().fitContent();
      },
      zoomIn: () => {
        const ts = chartRef.current?.timeScale();
        const range = ts?.getVisibleLogicalRange();
        if (!ts || !range) return;
        const span = Math.max(10, range.to - range.from);
        const mid = (range.from + range.to) / 2;
        const nextHalf = (span * 0.72) / 2;
        ts.setVisibleLogicalRange({ from: mid - nextHalf, to: mid + nextHalf });
      },
      zoomOut: () => {
        const ts = chartRef.current?.timeScale();
        const range = ts?.getVisibleLogicalRange();
        if (!ts || !range) return;
        const span = range.to - range.from;
        const mid = (range.from + range.to) / 2;
        const nextHalf = (span * 1.38) / 2;
        ts.setVisibleLogicalRange({ from: mid - nextHalf, to: mid + nextHalf });
      },
      setOverlaySnapshot: (snap) => {
        overlayPrimitiveRef.current.setState(snap);
      },
      hitTestOverlay: (x, y) => overlayPrimitiveRef.current.hitTestOverlay(x, y),
      setDrawingSnapshot: (snap) => {
        drawingPrimitiveRef.current.setSnapshot(snap);
      },
      setTransientDrawingHover: (drawingId, handleIndex) => {
        drawingPrimitiveRef.current.setTransientHover(drawingId, handleIndex);
      },
      setTransientDrawingDraft: (draft, magnet) => {
        drawingPrimitiveRef.current.setTransientDraft(draft, magnet);
      },
      setTransientDrawingMeasure: (measure, magnet) => {
        drawingPrimitiveRef.current.setTransientMeasure(measure, magnet);
      },
      setTransientDrawingDrag: (drawingId, anchors, magnet) => {
        drawingPrimitiveRef.current.setTransientDrag(drawingId, anchors, magnet);
      },
      setTransientDrawingDragFast: (drawingId, epochs, prices, magnet) => {
        drawingPrimitiveRef.current.setTransientDragFast(drawingId, epochs, prices, magnet);
      },
      clearTransientDrawing: () => {
        drawingPrimitiveRef.current.clearTransientInteraction();
      },
      setCursorStyle: (cursor) => {
        drawingCursorRef.current = cursor;
        const el = wrapRef.current;
        if (!el) return;
        el.style.cursor = cursor ?? cursorOverrideRef.current ?? '';
      },
      hitTestDrawing: (x, y) => drawingPrimitiveRef.current.hitTestDrawing(x, y),
      getDrawingTimeMetrics: () => drawingPrimitiveRef.current.getTimeMetrics(),
      getLastDrawingPerf: () => drawingPrimitiveRef.current.getLastPerfStats(),
      setAlertSnapshot: (snap) => {
        alertPrimitiveRef.current.setSnapshot(snap);
      },
      setTransientAlertDrag: (ruleId, priceNum) => {
        alertPrimitiveRef.current.setTransientDrag(ruleId, priceNum);
      },
      setHoveredAlertDelete: (ruleId) => {
        alertPrimitiveRef.current.setHoveredDelete(ruleId);
      },
      hitTestAlert: (x, y) => alertPrimitiveRef.current.hitTestAlert(x, y),
      yToPrice: (y) => overlayPrimitiveRef.current.yToPrice(y),
      priceToY: (price) => overlayPrimitiveRef.current.priceToY(price),
      xToTimeSec: (x) => {
        const ts = chartRef.current?.timeScale() as
          | { coordinateToTime?: (cx: number) => Parameters<typeof extractUtcEpochSeconds>[0] | null }
          | undefined;
        if (!ts || typeof ts.coordinateToTime !== 'function') return null;
        const t = ts.coordinateToTime(x);
        return t !== null && t !== undefined ? extractUtcEpochSeconds(t) : null;
      },
      scrollToPrice: (priceNum) => {
        const chart = chartRef.current;
        if (!chart || !Number.isFinite(priceNum)) return;
        const ps = chart.priceScale('right') as {
          getVisibleRange?: () => { from: number; to: number } | null;
          setVisibleRange?: (range: { from: number; to: number }) => void;
          applyOptions?: (opts: Record<string, unknown>) => void;
        };
        const cur = typeof ps.getVisibleRange === 'function' ? ps.getVisibleRange() : null;
        if (cur && typeof ps.setVisibleRange === 'function') {
          const span = Math.max(Math.abs(cur.to - cur.from), Math.abs(priceNum) * 0.005);
          const half = span / 2;
          const nextFrom = Math.min(cur.from, priceNum - half * 0.35);
          const nextTo = Math.max(cur.to, priceNum + half * 0.35);
          ps.applyOptions?.({ autoScale: false });
          ps.setVisibleRange({ from: nextFrom, to: nextTo });
        } else {
          ps.applyOptions?.({ autoScale: true });
        }
      },
      setInteractionLocked: (locked) => {
        if (interactionLockedRef.current === locked) return;
        interactionLockedRef.current = locked;
        chartRef.current?.applyOptions({
          handleScroll: !locked,
          handleScale: !locked,
        });
      },
      getPlotRect: () => containerRef.current?.getBoundingClientRect() ?? null,
      getMainPaneHeight: () => {
        const panes = typeof chartRef.current?.panes === 'function' ? chartRef.current.panes() : [];
        return panes[0]?.getHeight?.() ?? null;
      },
      applyIndicatorTickUpdates: (updates) => {
        if (!updates || updates.length === 0) return;
        for (const u of updates) {
          const entry = managedIndicatorsRef.current.get(u.indicator_id);
          if (!entry) continue;
          const ts = u.time as UTCTimestamp;
          for (const [outKey, outMeta] of entry.outputs.entries()) {
            if (typeof outMeta.series.update !== 'function') continue;
            const rawVal = u.values?.[outKey];
            const customCol = u.colors?.[outKey];
            if (rawVal === null || rawVal === undefined || !Number.isFinite(rawVal)) {
              outMeta.series.update({ time: ts } as WhitespaceData<UTCTimestamp>);
            } else if (outMeta.seriesType === 'histogram') {
              const pt: HistogramData<UTCTimestamp> = customCol
                ? { time: ts, value: rawVal, color: customCol }
                : { time: ts, value: rawVal };
              (outMeta.series as ISeriesApi<'Histogram'>).update(pt);
            } else {
              const pt: LineData<UTCTimestamp> = customCol
                ? { time: ts, value: rawVal, color: customCol }
                : { time: ts, value: rawVal };
              (outMeta.series as ISeriesApi<'Line'>).update(pt);
            }
          }
        }
      },
      reapplyIndicatorSeries: (seriesById) => {
        for (const [instId, entry] of managedIndicatorsRef.current.entries()) {
          const ser = seriesById[instId];
          if (!ser) continue;
          for (const outSpec of ser.definition.outputs_schema ?? []) {
            const outMeta = entry.outputs.get(outSpec.key);
            if (!outMeta || typeof outMeta.series.setData !== 'function') continue;
            if (outMeta.seriesType === 'histogram') {
              (outMeta.series as ISeriesApi<'Histogram'>).setData(
                toHistogramDataList(ser, outSpec.key),
              );
            } else {
              (outMeta.series as ISeriesApi<'Line'>).setData(toLineDataList(ser, outSpec.key));
            }
          }
        }
      },
    }),
    [],
  );

  // Create chart instance once per mount at exact layout size before first paint
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.style.opacity = '0';
    const rect = container.getBoundingClientRect();
    const initWidth = Math.max(320, Math.floor(rect.width || container.clientWidth || 800));
    const initHeight = Math.max(240, Math.floor(rect.height || container.clientHeight || 480));
    lastSizeRef.current = { width: initWidth, height: initHeight };

    const initialColors = getThemeColors(theme, customColors);
    const chart = createChart(container, {
      width: initWidth,
      height: initHeight,
      layout: {
        background: { type: ColorType.Solid, color: initialColors.bg },
        textColor: initialColors.text,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: initialColors.grid },
        horzLines: { color: initialColors.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: initialColors.crosshair, width: 1, style: 2 },
        horzLine: { color: initialColors.crosshair, width: 1, style: 2 },
      },
      rightPriceScale: {
        borderColor: initialColors.border,
        mode: toPriceScaleMode(scaleMode),
        autoScale,
        invertScale,
      },
      localization: {
        timeFormatter: (t: Time) => formatCrosshairTime(t, displayTzRef.current),
      },
      timeScale: {
        borderColor: initialColors.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        shiftVisibleRangeOnNewBar: false,
        allowShiftVisibleRangeOnWhitespaceReplacement: false,
        tickMarkFormatter: (t: Time, tickMarkType: TickMarkType) =>
          formatChartTick(t, tickMarkType, displayTzRef.current),
      },
    });

    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: initialColors.up,
        downColor: initialColors.down,
        borderUpColor: initialColors.borderUp,
        borderDownColor: initialColors.borderDown,
        wickUpColor: initialColors.wickUp,
        wickDownColor: initialColors.wickDown,
        priceFormat: {
          type: 'price',
          precision: digits,
          minMove: 10 ** -digits,
        },
      },
      0,
    );

    chartRef.current = chart;
    interactionLockedRef.current = false;
    candleSeriesRef.current = candleSeries;
    drawingPrimitiveRef.current.setTransientCanvas(transientDrawingCanvasRef.current);
    const attachFn = (
      candleSeries as unknown as {
        attachPrimitive?: (p: ISeriesPrimitive<Time>) => void;
      }
    ).attachPrimitive;
    if (typeof attachFn === 'function') {
      attachFn.call(candleSeries, overlayPrimitiveRef.current);
      attachFn.call(candleSeries, drawingPrimitiveRef.current);
      attachFn.call(candleSeries, alertPrimitiveRef.current);
    }

    const handleCrosshair = (param: {
      time?: Parameters<typeof extractUtcEpochSeconds>[0];
      point?: { x?: number; y?: number };
    }) => {
      const tsApi = chart.timeScale() as unknown as {
        timeToCoordinate?: (t: Parameters<typeof extractUtcEpochSeconds>[0]) => number | null;
        coordinateToTime?: (x: number) => Parameters<typeof extractUtcEpochSeconds>[0] | null;
      };
      let resolvedTime = param.time;
      if (
        resolvedTime === undefined &&
        pickModeRef.current &&
        typeof param.point?.x === 'number' &&
        typeof tsApi.coordinateToTime === 'function'
      ) {
        resolvedTime = tsApi.coordinateToTime(param.point.x) ?? undefined;
      }

      if (resolvedTime === undefined) {
        onCrosshairRef.current(null);
        if (pickModeRef.current) {
          hoverCutRef.current = null;
          setHoverCut(null);
        }
        return;
      }
      const sec = extractUtcEpochSeconds(resolvedTime);
      if (sec === null) {
        onCrosshairRef.current(null);
        if (pickModeRef.current) {
          hoverCutRef.current = null;
          setHoverCut(null);
        }
        return;
      }
      onCrosshairRef.current(barMapRef.current.get(sec) ?? null);
      if (pickModeRef.current) {
        const coordX =
          typeof tsApi.timeToCoordinate === 'function'
            ? tsApi.timeToCoordinate(resolvedTime)
            : null;
        const resolvedX =
          typeof coordX === 'number' && Number.isFinite(coordX)
            ? coordX
            : typeof param.point?.x === 'number' && Number.isFinite(param.point.x)
              ? param.point.x
              : null;
        if (resolvedX !== null) {
          const next = { x: resolvedX, timeSec: sec };
          hoverCutRef.current = next;
          setHoverCut(next);
        } else {
          hoverCutRef.current = null;
          setHoverCut(null);
        }
      }
    };
    chart.subscribeCrosshairMove(handleCrosshair);

    const handleClick = (param: {
      time?: Parameters<typeof extractUtcEpochSeconds>[0];
      point?: { x?: number; y?: number };
    }) => {
      if (!pickModeRef.current) return;
      const tsApi = chart.timeScale() as unknown as {
        timeToCoordinate?: (t: Parameters<typeof extractUtcEpochSeconds>[0]) => number | null;
        coordinateToTime?: (x: number) => Parameters<typeof extractUtcEpochSeconds>[0] | null;
      };
      let resolvedTime = param.time;
      if (
        resolvedTime === undefined &&
        typeof param.point?.x === 'number' &&
        typeof tsApi.coordinateToTime === 'function'
      ) {
        resolvedTime = tsApi.coordinateToTime(param.point.x) ?? undefined;
      }
      if (resolvedTime === undefined) return;
      const sec = extractUtcEpochSeconds(resolvedTime);
      if (sec !== null) {
        const coordX =
          typeof tsApi.timeToCoordinate === 'function'
            ? tsApi.timeToCoordinate(resolvedTime)
            : null;
        const wipeX =
          typeof coordX === 'number' && Number.isFinite(coordX)
            ? coordX
            : typeof param.point?.x === 'number' && Number.isFinite(param.point.x)
              ? param.point.x
              : hoverCutRef.current?.x ?? null;
        if (wipeX !== null) {
          setConfirmWipeX(wipeX);
          if (wipeTimerRef.current !== null) {
            window.clearTimeout(wipeTimerRef.current);
          }
          wipeTimerRef.current = window.setTimeout(() => {
            setConfirmWipeX(null);
            wipeTimerRef.current = null;
          }, 260);
        }
        hoverCutRef.current = null;
        setHoverCut(null);
        onPickStartRef.current?.(sec);
      }
    };
    const chartClickApi = chart as unknown as {
      subscribeClick?: (fn: typeof handleClick) => void;
      unsubscribeClick?: (fn: typeof handleClick) => void;
    };
    chartClickApi.subscribeClick?.(handleClick);

    const handleLogicalRange = (range: LogicalRange | null) => {
      if (suppressRangeRef.current || !range || barMapRef.current.size === 0) return;
      if (hasMoreLeftRef.current && range.from < 35) {
        onNeedOlderRef.current();
      }
      const visibleTimeRange = chart.timeScale().getVisibleRange();
      if (visibleTimeRange) {
        const f = extractUtcEpochSeconds(visibleTimeRange.from);
        const t = extractUtcEpochSeconds(visibleTimeRange.to);
        if (f !== null && t !== null) {
          onVisibleChangeRef.current?.(f, t);
        }
      }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleLogicalRange);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            const nextW = Math.floor(entry.contentRect.width);
            const nextH = Math.floor(entry.contentRect.height);
            if (
              nextW > 50 &&
              nextH > 50 &&
              (nextW !== lastSizeRef.current.width || nextH !== lastSizeRef.current.height)
            ) {
              if (resizeRafRef.current !== null) {
                window.cancelAnimationFrame(resizeRafRef.current);
              }
              resizeRafRef.current = window.requestAnimationFrame(() => {
                resizeRafRef.current = null;
                if (
                  nextW !== lastSizeRef.current.width ||
                  nextH !== lastSizeRef.current.height
                ) {
                  lastSizeRef.current = { width: nextW, height: nextH };
                  chart.applyOptions({ width: nextW, height: nextH });
                  reportIndicatorPaneLayouts.current();
                }
              });
            }
          })
        : null;
    observer?.observe(container);
    const drawingPrimitive = drawingPrimitiveRef.current;
    const managedInds = managedIndicatorsRef.current;

    return () => {
      if (resizeRafRef.current !== null) {
        window.cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      if (revealRafRef.current !== null) {
        window.cancelAnimationFrame(revealRafRef.current);
        revealRafRef.current = null;
      }
      if (indicatorPaneRafRef.current !== null) {
        window.cancelAnimationFrame(indicatorPaneRafRef.current);
        indicatorPaneRafRef.current = null;
      }
      if (quickPlusRafRef.current !== null) {
        window.cancelAnimationFrame(quickPlusRafRef.current);
        quickPlusRafRef.current = null;
      }
      observer?.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chartClickApi.unsubscribeClick?.(handleClick);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleLogicalRange);
      managedInds.clear();
      indicatorTopologyKeyRef.current = '';
      paneLayoutsKeyRef.current = '';
      drawingPrimitive.setTransientCanvas(null);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
    // Mount/unmount lifecycle only; dynamic props synchronize via effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to CandleFeed real-time / replay push channel
  useEffect(() => {
    if (!feed || !onLiveBar) return undefined;
    return feed.subscribe(onLiveBar);
  }, [feed, onLiveBar]);

  // Synchronize theme & scale options cleanly when changed after mount
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;
    if (!didMountOptionsRef.current) {
      didMountOptionsRef.current = true;
      return;
    }
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: colors.bg },
        textColor: colors.text,
      },
      grid: {
        vertLines: { color: colors.grid },
        horzLines: { color: colors.grid },
      },
      crosshair: {
        vertLine: { color: colors.crosshair },
        horzLine: { color: colors.crosshair },
      },
      rightPriceScale: {
        borderColor: colors.border,
        mode: toPriceScaleMode(scaleMode),
        autoScale,
        invertScale,
      },
      timeScale: {
        borderColor: colors.border,
      },
    });
    candleSeries.applyOptions({
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.borderUp,
      borderDownColor: colors.borderDown,
      wickUpColor: colors.wickUp,
      wickDownColor: colors.wickDown,
      priceFormat: {
        type: 'price',
        precision: digits,
        minMove: 10 ** -digits,
      },
    });
  }, [colors, digits, scaleMode, autoScale, invertScale]);

  // Push OHLC + optional volume histogram data while preserving scroll position on left prepend
  useLayoutEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const prevMeta = prevMetaRef.current;
    const feedKey = feed?.key ?? '';
    const cmdSeq = viewportCommand?.seq ?? 0;
    const cmdChanged = cmdSeq > 0 && cmdSeq !== prevMeta.cmdSeq;
    const firstTime = bars[0]?.time ?? null;
    const lastTime = bars[bars.length - 1]?.time ?? null;

    const hasSeriesUpdate =
      typeof (candleSeries as { update?: unknown }).update === 'function' &&
      (!volumeSeriesRef.current ||
        typeof (volumeSeriesRef.current as { update?: unknown }).update === 'function');
    const prevEdgeBar = prevMeta.length > 0 ? bars[prevMeta.length - 1] : undefined;

    if (
      hasSeriesUpdate &&
      !cmdChanged &&
      prevMeta.feedKey === feedKey &&
      prevMeta.length > 0 &&
      bars.length >= prevMeta.length &&
      bars.length <= prevMeta.length + 16 &&
      firstTime !== null &&
      firstTime === prevMeta.firstTime &&
      prevMeta.lastTime !== null &&
      prevEdgeBar !== undefined &&
      prevEdgeBar.time >= prevMeta.lastTime
    ) {
      const startIdx = Math.max(0, prevMeta.length - 1);
      let tailHasVolume = false;
      for (let i = startIdx; i < bars.length; i += 1) {
        if (bars[i]?.volume !== null) {
          tailHasVolume = true;
          break;
        }
      }
      const nextHasAnyVolume = prevMeta.hasAnyVolume || tailHasVolume;
      const shouldUseLegacyVolume =
        nextHasAnyVolume && allowLegacyVolumeFallback && !indicatorHasAuthoritativeConfig;
      const legacySeriesPresent = volumeSeriesRef.current !== null;

      if (nextHasAnyVolume === prevMeta.hasAnyVolume && legacySeriesPresent === shouldUseLegacyVolume) {
        for (let i = startIdx; i < bars.length; i += 1) {
          const bar = bars[i];
          if (!bar) continue;
          barMapRef.current.set(bar.time, bar);
          const ts = bar.time as UTCTimestamp;
          candleSeries.update({
            time: ts,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
          });
          if (bar.volume !== null && volumeSeriesRef.current) {
            volumeSeriesRef.current.update({
              time: ts,
              value: bar.volume,
              color: bar.close >= bar.open ? colors.volUp : colors.volDown,
            });
          }
        }
        drawingPrimitiveRef.current.setBarsMeta(bars, timeframeSecondsRef.current);

        if (bars.length > prevMeta.length && autoFollowRef.current) {
          const ts = chart.timeScale();
          const curRange = ts.getVisibleLogicalRange();
          const lastIdx = bars.length - 1;
          const added = bars.length - prevMeta.length;
          if (curRange && (lastIdx > curRange.to - 4 || lastIdx < curRange.from)) {
            ts.setVisibleLogicalRange({
              from: curRange.from + added,
              to: Math.max(curRange.to + added, lastIdx + 6),
            });
          }
        }
        prevMetaRef.current = {
          feedKey,
          firstTime,
          lastTime,
          hasAnyVolume: nextHasAnyVolume,
          length: bars.length,
          cmdSeq,
        };
        return;
      }
    }

    let headRemovedCount = 0;
    if (
      !cmdChanged &&
      prevMeta.feedKey === feedKey &&
      prevMeta.length > 0 &&
      firstTime !== null &&
      prevMeta.firstTime !== null &&
      firstTime > prevMeta.firstTime &&
      lastTime !== null &&
      prevMeta.lastTime !== null &&
      lastTime >= prevMeta.lastTime
    ) {
      for (const k of barMapRef.current.keys()) {
        if (k < firstTime) {
          headRemovedCount += 1;
        } else {
          break;
        }
      }
    }

    const nextMap = new Map<number, ChartBar>();
    const candleData: CandlestickData<UTCTimestamp>[] = [];
    const volumeData: HistogramData<UTCTimestamp>[] = [];
    let hasAnyVolume = false;

    for (const bar of bars) {
      nextMap.set(bar.time, bar);
      const ts = bar.time as UTCTimestamp;
      candleData.push({
        time: ts,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
      });
      if (bar.volume !== null) {
        hasAnyVolume = true;
        volumeData.push({
          time: ts,
          value: bar.volume,
          color: bar.close >= bar.open ? colors.volUp : colors.volDown,
        });
      }
    }
    barMapRef.current = nextMap;
    drawingPrimitiveRef.current.setBarsMeta(bars, timeframeSecondsRef.current);

    const isLeftPrepend =
      !cmdChanged &&
      prevMeta.feedKey === feedKey &&
      prevMeta.length > 0 &&
      bars.length > prevMeta.length &&
      prevMeta.firstTime !== null &&
      firstTime !== null &&
      firstTime < prevMeta.firstTime;

    const shouldUseLegacyVolume =
      hasAnyVolume && allowLegacyVolumeFallback && !indicatorHasAuthoritativeConfig;

    const preserveSameFeedViewport =
      !cmdChanged && prevMeta.length > 0 && prevMeta.feedKey === feedKey;
    const prevRange = preserveSameFeedViewport
      ? chart.timeScale().getVisibleLogicalRange()
      : null;
    const isInitialOrFeedSwitch = prevMeta.length === 0 || prevMeta.feedKey !== feedKey;
    const hostEl = containerRef.current;

    if ((isInitialOrFeedSwitch || (loadingInitial && bars.length === 0)) && hostEl) {
      if (revealRafRef.current !== null) {
        window.cancelAnimationFrame(revealRafRef.current);
        revealRafRef.current = null;
      }
      hostEl.style.opacity = '0';
    }

    // Suppress intermediate logical-range events while updating pane count, series data,
    // and target visible range atomically so initial load never triggers double renders or jumps.
    suppressRangeRef.current = true;
    try {
      if (!shouldUseLegacyVolume) {
        if (volumeSeriesRef.current) {
          chart.removeSeries(volumeSeriesRef.current);
          volumeSeriesRef.current = null;
          pruneEmptySubPanes(chart);
        }
      } else {
        if (!volumeSeriesRef.current) {
          volumeSeriesRef.current = chart.addSeries(
            HistogramSeries,
            {
              priceFormat: { type: 'volume' },
              priceLineVisible: false,
              lastValueVisible: false,
            },
            1,
          );
          chart.panes()[1]?.setHeight(88);
        }
        volumeSeriesRef.current.setData(volumeData);
      }

      candleSeries.setData(candleData);

      if (isLeftPrepend && prevRange) {
        const addedCount = bars.length - prevMeta.length;
        chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + addedCount,
          to: prevRange.to + addedCount,
        });
      } else if (preserveSameFeedViewport && prevRange) {
        const adjustedFrom = prevRange.from - headRemovedCount;
        const adjustedTo = prevRange.to - headRemovedCount;
        const netAdded = bars.length - (prevMeta.length - headRemovedCount);
        if (netAdded > 0 && autoFollowRef.current) {
          const lastIdx = bars.length - 1;
          if (lastIdx > adjustedTo - 4 || lastIdx < adjustedFrom) {
            chart.timeScale().setVisibleLogicalRange({
              from: adjustedFrom + netAdded,
              to: Math.max(adjustedTo + netAdded, lastIdx + 6),
            });
          } else {
            chart.timeScale().setVisibleLogicalRange({
              from: adjustedFrom,
              to: adjustedTo,
            });
          }
        } else {
          chart.timeScale().setVisibleLogicalRange({
            from: adjustedFrom,
            to: adjustedTo,
          });
        }
      } else if ((cmdChanged || prevMeta.feedKey !== feedKey) && bars.length > 0) {
        if (viewportCommand?.mode === 'center' && viewportCommand.centerSec !== undefined) {
          const targetSec = viewportCommand.centerSec;
          let closestIdx = 0;
          let bestDist = Infinity;
          for (let i = 0; i < bars.length; i += 1) {
            const b = bars[i];
            if (!b) continue;
            const d = Math.abs(b.time - targetSec);
            if (d < bestDist) {
              bestDist = d;
              closestIdx = i;
            }
          }
          const halfVisible = 65;
          chart.timeScale().setVisibleLogicalRange({
            from: Math.max(-2, closestIdx - halfVisible),
            to: Math.min(bars.length + 4, closestIdx + halfVisible),
          });
        } else if (bars.length > 140) {
          chart.timeScale().setVisibleLogicalRange({
            from: bars.length - 140,
            to: bars.length + 4,
          });
        } else {
          chart.timeScale().fitContent();
        }
      }
    } finally {
      suppressRangeRef.current = false;
    }

    if (bars.length > 0) {
      const settledRange = chart.timeScale().getVisibleRange();
      if (settledRange) {
        const f = extractUtcEpochSeconds(settledRange.from);
        const t = extractUtcEpochSeconds(settledRange.to);
        if (f !== null && t !== null) {
          onVisibleChangeRef.current?.(f, t);
        }
      }
      if (isInitialOrFeedSwitch && hostEl) {
        // Wait 2 frames for Lightweight Charts internal pane heights & price-scale width to settle cleanly.
        revealRafRef.current = window.requestAnimationFrame(() => {
          revealRafRef.current = window.requestAnimationFrame(() => {
            revealRafRef.current = null;
            if (containerRef.current) {
              containerRef.current.style.opacity = '1';
            }
          });
        });
      }
    } else if (!loadingInitial && hostEl) {
      hostEl.style.opacity = '1';
    }

    prevMetaRef.current = {
      feedKey,
      firstTime,
      lastTime,
      hasAnyVolume,
      length: bars.length,
      cmdSeq,
    };
  }, [
    bars,
    colors,
    feed,
    loadingInitial,
    viewportCommand,
    allowLegacyVolumeFallback,
    indicatorHasAuthoritativeConfig,
  ]);

  // Synchronize Python-computed overlay and multi-pane indicator series onto Lightweight Charts v5 panes.
  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    if ((indicatorHasAuthoritativeConfig || !allowLegacyVolumeFallback) && volumeSeriesRef.current) {
      try {
        chart.removeSeries(volumeSeriesRef.current);
      } catch {
        // Ignore already detached legacy series
      }
      volumeSeriesRef.current = null;
      pruneEmptySubPanes(chart);
    }

    if (!indicatorHasAuthoritativeConfig) {
      if (managedIndicatorsRef.current.size > 0) {
        for (const entry of managedIndicatorsRef.current.values()) {
          for (const outMeta of entry.outputs.values()) {
            try {
              chart.removeSeries(outMeta.series);
            } catch {
              // Series already detached
            }
          }
        }
        managedIndicatorsRef.current.clear();
        indicatorTopologyKeyRef.current = '';
        pruneEmptySubPanes(chart);
        reportIndicatorPaneLayouts.current();
      }
      return;
    }

    const visibleList = indicatorSeries.filter((s) => s.instance.visible);
    const topologyKey = visibleList
      .map((s) => {
        const showMa = Boolean((s.instance.params ?? {}).show_ma);
        const guideKey = (s.definition.guide_lines ?? [])
          .map((g) => `${g.value}:${g.color}:${g.dashed}`)
          .join(',');
        return `${s.instanceId}:${s.definition.indicator_type}:${s.definition.placement}:${showMa}:${guideKey}`;
      })
      .join('|');

    const cleanupManaged = () => {
      for (const entry of managedIndicatorsRef.current.values()) {
        for (const outMeta of entry.outputs.values()) {
          for (const pl of outMeta.priceLines) {
            try {
              outMeta.series.removePriceLine?.(pl);
            } catch {
              // Ignore removed line
            }
          }
          try {
            chart.removeSeries(outMeta.series);
          } catch {
            // Ignore already removed series
          }
        }
      }
      managedIndicatorsRef.current.clear();
      pruneEmptySubPanes(chart);
    };

    if (topologyKey !== indicatorTopologyKeyRef.current) {
      cleanupManaged();
      indicatorTopologyKeyRef.current = topologyKey;

      let nextPaneIdx = 1;
      const paneHeights = new Map<number, { height: number; indicatorType: string }>();

      for (const ser of visibleList) {
        const def = ser.definition;
        const outputsSchema = def.outputs_schema ?? [];
        const params = ser.instance.params ?? {};
        const styles = ser.instance.styles ?? {};
        const isOverlay = def.placement === 'overlay';
        const targetPaneIdx = isOverlay ? 0 : nextPaneIdx++;
        if (!isOverlay) {
          const h = outputsSchema[0]?.pane_height_default ?? 96;
          paneHeights.set(targetPaneIdx, { height: h, indicatorType: def.indicator_type });
        }

        const outputsMap = new Map<string, ManagedIndicatorOutput>();
        const activeOutputs = outputsSchema.filter(
          (outSpec) => !outSpec.key.endsWith('_ma') || Boolean(params.show_ma),
        );

        activeOutputs.forEach((outSpec, outIdx) => {
          const color = resolveOutputColor(ser, outSpec);
          const lineWidth = clampLineWidth(
            styles.line_width,
            outSpec.line_width || 2,
          );
          const hasFixedBounds =
            def.price_scale_min !== null &&
            def.price_scale_min !== undefined &&
            def.price_scale_max !== null &&
            def.price_scale_max !== undefined;
          const fixedMin = Number(def.price_scale_min ?? 0);
          const fixedMax = Number(def.price_scale_max ?? 100);
          const autoscaleProvider = hasFixedBounds
            ? () => ({
                priceRange: { minValue: fixedMin, maxValue: fixedMax },
              })
            : undefined;

          if (outSpec.series_type === 'histogram') {
            const histSeries = chart.addSeries(
              HistogramSeries,
              {
                color,
                priceFormat:
                  def.indicator_type === 'volume' ? { type: 'volume' } : undefined,
                priceLineVisible: false,
                lastValueVisible: false,
              },
              targetPaneIdx,
            );
            histSeries.setData(toHistogramDataList(ser, outSpec.key));
            outputsMap.set(outSpec.key, {
              series: histSeries,
              seriesType: 'histogram',
              priceLines: [],
            });
          } else {
            const lineSeries = chart.addSeries(
              LineSeries,
              {
                color,
                lineWidth: outSpec.key.endsWith('_ma') ? 1 : lineWidth,
                priceLineVisible: false,
                lastValueVisible: isOverlay || outIdx === 0,
                crosshairMarkerVisible: true,
                ...(hasFixedBounds
                  ? {
                      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
                      autoscaleInfoProvider: autoscaleProvider,
                    }
                  : {}),
              },
              targetPaneIdx,
            );
            lineSeries.setData(toLineDataList(ser, outSpec.key));

            const priceLines: IPriceLine[] = [];
            if (outIdx === 0 && typeof lineSeries.createPriceLine === 'function') {
              for (const guide of def.guide_lines ?? []) {
                const pl = lineSeries.createPriceLine({
                  price: guide.value,
                  color: guide.color || colors.border,
                  lineWidth: 1,
                  lineStyle: guide.dashed ? LineStyle.Dashed : LineStyle.Solid,
                  axisLabelVisible: false,
                  title: '',
                });
                priceLines.push(pl);
              }
            }
            outputsMap.set(outSpec.key, {
              series: lineSeries,
              seriesType: 'line',
              priceLines,
            });
          }
        });

        managedIndicatorsRef.current.set(ser.instanceId, {
          instanceId: ser.instanceId,
          placement: def.placement,
          paneIndex: targetPaneIdx,
          outputs: outputsMap,
        });
      }

      if (typeof chart.panes === 'function') {
        const panes = chart.panes();
        for (const [pIdx, meta] of paneHeights.entries()) {
          panes[pIdx]?.setHeight(meta.height);
          try {
            const ps = chart.priceScale('right', pIdx);
            if (meta.indicatorType === 'volume') {
              ps?.applyOptions({ scaleMargins: { top: 0.14, bottom: 0.0 } });
            } else {
              ps?.applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
            }
          } catch {
            // Optional on lightweight test mocks
          }
        }
      }
    } else {
      for (const ser of visibleList) {
        const entry = managedIndicatorsRef.current.get(ser.instanceId);
        if (!entry) continue;
        const styles = ser.instance.styles ?? {};
        const lineWidth = clampLineWidth(styles.line_width, 2);
        for (const outSpec of ser.definition.outputs_schema ?? []) {
          const outMeta = entry.outputs.get(outSpec.key);
          if (!outMeta) continue;
          const color = resolveOutputColor(ser, outSpec);
          if (outMeta.seriesType === 'histogram') {
            (outMeta.series as ISeriesApi<'Histogram'>).applyOptions({ color });
            (outMeta.series as ISeriesApi<'Histogram'>).setData(
              toHistogramDataList(ser, outSpec.key),
            );
          } else {
            (outMeta.series as ISeriesApi<'Line'>).applyOptions({
              color,
              lineWidth: outSpec.key.endsWith('_ma') ? 1 : lineWidth,
            });
            (outMeta.series as ISeriesApi<'Line'>).setData(toLineDataList(ser, outSpec.key));
          }
        }
      }
    }

    reportIndicatorPaneLayouts.current();
    if (indicatorPaneRafRef.current !== null) {
      window.cancelAnimationFrame(indicatorPaneRafRef.current);
    }
    indicatorPaneRafRef.current = window.requestAnimationFrame(() => {
      indicatorPaneRafRef.current = null;
      reportIndicatorPaneLayouts.current();
    });
  }, [indicatorHasAuthoritativeConfig, allowLegacyVolumeFallback, indicatorSeries, colors]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const ts = chartRef.current?.timeScale();
    if (!ts) return;
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const span = Math.max(10, range.to - range.from);
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      const mid = (range.from + range.to) / 2;
      ts.setVisibleLogicalRange({ from: mid - span * 0.36, to: mid + span * 0.36 });
    } else if (e.key === '-') {
      e.preventDefault();
      const mid = (range.from + range.to) / 2;
      ts.setVisibleLogicalRange({ from: mid - span * 0.69, to: mid + span * 0.69 });
    } else if (e.key === 'ArrowLeft' && !replayActiveRef.current) {
      e.preventDefault();
      const shift = Math.max(2, Math.floor(span * 0.12));
      ts.setVisibleLogicalRange({ from: range.from - shift, to: range.to - shift });
    } else if (e.key === 'ArrowRight' && !replayActiveRef.current) {
      e.preventDefault();
      const shift = Math.max(2, Math.floor(span * 0.12));
      ts.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    }
  };

  return (
    <div
      ref={wrapRef}
      className={`chart-canvas-wrap ${pickReplayStartMode ? 'pick-start-cursor' : ''}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerDownCapture={(e) => {
        if (onPointerDownChart && containerRef.current?.contains(e.target as Node)) {
          onPointerDownChart(e);
        }
      }}
      onPointerMove={(e) => {
        if (onPointerMoveChart && containerRef.current?.contains(e.target as Node)) {
          onPointerMoveChart(e);
        }
        if (e.buttons === 0) {
          scheduleQuickPlusAtClient(e.clientX, e.clientY);
        } else if (quickPlusHover !== null) {
          setQuickPlusHover(null);
        }
      }}
      onContextMenu={(e) => {
        if (onContextMenuChart && containerRef.current?.contains(e.target as Node)) {
          onContextMenuChart(e);
        }
      }}
      onDoubleClick={(e) => {
        if (onDoubleClickChart && containerRef.current?.contains(e.target as Node)) {
          onDoubleClickChart(e);
        }
      }}
      onMouseLeave={() => {
        quickPlusPinnedRef.current = false;
        quickPlusPendingClientRef.current = null;
        if (quickPlusRafRef.current !== null) {
          window.cancelAnimationFrame(quickPlusRafRef.current);
          quickPlusRafRef.current = null;
        }
        setQuickPlusHover(null);
        onPointerLeaveChart?.();
        if (hoverCutRef.current !== null) {
          hoverCutRef.current = null;
          setHoverCut(null);
        }
      }}
      aria-label="Market candlestick chart"
    >
      <div ref={containerRef} className="chart-canvas-host" data-testid="chart-canvas-host" />
      <canvas
        ref={transientDrawingCanvasRef}
        className="chart-transient-drawing-canvas"
        aria-hidden="true"
      />
      {overlayChildren}
      {visibleQuickPlus && onQuickCreateAlert && (
        <button
          type="button"
          className="chart-quick-alert-plus"
          data-testid="chart-quick-alert-plus"
          aria-label={`Quick add alert at ${visibleQuickPlus.priceStr}`}
          title={`Add alert @ ${visibleQuickPlus.priceStr}`}
          style={{
            left: `${visibleQuickPlus.left}px`,
            top: `${visibleQuickPlus.y}px`,
          }}
          onMouseEnter={() => {
            quickPlusPinnedRef.current = true;
          }}
          onMouseLeave={(e) => {
            quickPlusPinnedRef.current = false;
            updateQuickPlusAtClient(e.clientX, e.clientY);
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onQuickCreateAlert(visibleQuickPlus.priceStr);
          }}
        >
          <span className="chart-quick-alert-plus-circle" aria-hidden="true">
            <Plus size={10} strokeWidth={2.4} />
          </span>
        </button>
      )}
      {pickReplayStartMode && hoverCut !== null && (
        <>
          <div
            className="chart-replay-cut-line"
            style={{ left: `${hoverCut.x}px` }}
            aria-hidden="true"
          />
          <div
            className="chart-replay-cut-mask"
            style={{ left: `${hoverCut.x}px` }}
            aria-hidden="true"
          >
            <span className="chart-replay-cut-label">Future candles hidden in replay</span>
          </div>
          <div
            className="chart-replay-cut-axis-pill"
            data-testid="replay-cut-axis-pill"
            style={{ left: `${hoverCut.x}px` }}
          >
            Replay from: {formatAxisPickLabel(hoverCut.timeSec, displayTimezone)}
          </div>
        </>
      )}
      {confirmWipeX !== null && (
        <div
          className="chart-replay-cut-wipe"
          style={{ left: `${confirmWipeX}px` }}
          aria-hidden="true"
        />
      )}
      {loadingInitial && (
        <div className="chart-overlay-pill" role="status">
          Loading candles...
        </div>
      )}
      {!loadingInitial && loadingMore && (
        <div className="chart-overlay-pill chart-overlay-left" role="status">
          Loading older history...
        </div>
      )}
      {!loadingInitial && bars.length === 0 && (
        <div className="chart-empty-state">
          <div className="empty-title">No bars in this range</div>
          <div className="muted-note">
            Adjust timeframe, jump to an available date, or import data in Data Manager.
          </div>
        </div>
      )}
    </div>
  );
}));
