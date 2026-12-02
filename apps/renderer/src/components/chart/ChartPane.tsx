import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  PriceScaleMode,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type LogicalRange,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { formatAxisPickLabel } from '../../replay/replayDateUtils';
import type { CandleFeed, ChartBar, ChartScaleMode, ViewportCommand } from '../../chart/types';
import {
  DrawingOverlayPrimitive,
  type DrawingPerfStats,
} from '../../chart/overlays/DrawingOverlayPrimitive';
import { TradingChartOverlayPrimitive } from '../../chart/overlays/TradingChartOverlayPrimitive';
import type { OverlayHitResult, TradingOverlaySnapshot } from '../../chart/overlays/overlayTypes';
import type { DrawingAnchorSchema } from '@trading-astra/shared-types';
import type {
  ActiveDrawingDraft,
  ChartTimeMetrics,
  DrawingHitResult,
  DrawingOverlaySnapshot,
  MeasureMetrics,
} from '../../drawings/types';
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
  clearTransientDrawing: () => void;
  setCursorStyle: (cursor: string | null) => void;
  hitTestDrawing: (x: number, y: number) => DrawingHitResult | null;
  getDrawingTimeMetrics: () => ChartTimeMetrics | null;
  getLastDrawingPerf: () => DrawingPerfStats;
  yToPrice: (y: number) => number | null;
  priceToY: (price: number) => number | null;
  xToTimeSec: (x: number) => number | null;
  scrollToPrice: (priceNum: number) => void;
  setInteractionLocked: (locked: boolean) => void;
  getPlotRect: () => DOMRect | null;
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
}

interface ThemeColors {
  bg: string;
  text: string;
  border: string;
  grid: string;
  crosshair: string;
  up: string;
  down: string;
  volUp: string;
  volDown: string;
}

function getThemeColors(theme: 'dark' | 'light'): ThemeColors {
  if (theme === 'light') {
    return {
      bg: '#ffffff',
      text: '#334155',
      border: '#cbd5e1',
      grid: 'rgba(148, 163, 184, 0.28)',
      crosshair: '#64748b',
      up: '#16a34a',
      down: '#dc2626',
      volUp: 'rgba(22, 163, 74, 0.35)',
      volDown: 'rgba(220, 38, 38, 0.35)',
    };
  }
  return {
    bg: '#0e131b',
    text: '#9aa9be',
    border: '#273447',
    grid: 'rgba(45, 59, 80, 0.45)',
    crosshair: '#64748b',
    up: '#22c55e',
    down: '#ef4444',
    volUp: 'rgba(34, 197, 94, 0.42)',
    volDown: 'rgba(239, 68, 68, 0.42)',
  };
}

function toPriceScaleMode(mode: ChartScaleMode): PriceScaleMode {
  if (mode === 'log') return PriceScaleMode.Logarithmic;
  if (mode === 'percent') return PriceScaleMode.Percentage;
  return PriceScaleMode.Normal;
}

export const ChartPane = forwardRef<ChartPaneHandle, ChartPaneProps>(function ChartPane(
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
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const drawingPrimitiveRef = useRef<DrawingOverlayPrimitive>(new DrawingOverlayPrimitive());
  const overlayPrimitiveRef = useRef<TradingChartOverlayPrimitive>(new TradingChartOverlayPrimitive());
  const timeframeSecondsRef = useRef<number>(timeframeSeconds);
  const drawingCursorRef = useRef<string | null>(null);
  const cursorOverrideRef = useRef<string | null | undefined>(cursorOverride);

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

  const colors = useMemo(() => getThemeColors(theme), [theme]);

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
        chartRef.current?.applyOptions({
          handleScroll: !locked,
          handleScale: !locked,
        });
      },
      getPlotRect: () => containerRef.current?.getBoundingClientRect() ?? null,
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

    const initialColors = getThemeColors(theme);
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
        borderUpColor: initialColors.up,
        borderDownColor: initialColors.down,
        wickUpColor: initialColors.up,
        wickDownColor: initialColors.down,
        priceFormat: {
          type: 'price',
          precision: digits,
          minMove: 10 ** -digits,
        },
      },
      0,
    );

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    const attachFn = (
      candleSeries as unknown as {
        attachPrimitive?: (p: ISeriesPrimitive<Time>) => void;
      }
    ).attachPrimitive;
    if (typeof attachFn === 'function') {
      attachFn.call(candleSeries, overlayPrimitiveRef.current);
      attachFn.call(candleSeries, drawingPrimitiveRef.current);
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
                }
              });
            }
          })
        : null;
    observer?.observe(container);

    return () => {
      if (resizeRafRef.current !== null) {
        window.cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      if (revealRafRef.current !== null) {
        window.cancelAnimationFrame(revealRafRef.current);
        revealRafRef.current = null;
      }
      observer?.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chartClickApi.unsubscribeClick?.(handleClick);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleLogicalRange);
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
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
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

    const prevMeta = prevMetaRef.current;
    const feedKey = feed?.key ?? '';
    const cmdSeq = viewportCommand?.seq ?? 0;
    const cmdChanged = cmdSeq > 0 && cmdSeq !== prevMeta.cmdSeq;
    const firstTime = bars[0]?.time ?? null;
    const lastTime = bars[bars.length - 1]?.time ?? null;
    const isLeftPrepend =
      !cmdChanged &&
      prevMeta.feedKey === feedKey &&
      prevMeta.length > 0 &&
      bars.length > prevMeta.length &&
      prevMeta.firstTime !== null &&
      firstTime !== null &&
      firstTime < prevMeta.firstTime;

    const hasSeriesUpdate =
      typeof (candleSeries as { update?: unknown }).update === 'function' &&
      (!volumeSeriesRef.current ||
        typeof (volumeSeriesRef.current as { update?: unknown }).update === 'function');
    const prevEdgeBar = prevMeta.length > 0 ? bars[prevMeta.length - 1] : undefined;
    const isTailIncrementalUpdate =
      hasSeriesUpdate &&
      !cmdChanged &&
      prevMeta.feedKey === feedKey &&
      prevMeta.length > 0 &&
      bars.length >= prevMeta.length &&
      bars.length <= prevMeta.length + 16 &&
      firstTime === prevMeta.firstTime &&
      prevMeta.lastTime !== null &&
      prevEdgeBar !== undefined &&
      prevEdgeBar.time >= prevMeta.lastTime &&
      prevMeta.hasAnyVolume === hasAnyVolume;

    if (isTailIncrementalUpdate) {
      const startIdx = Math.max(0, prevMeta.length - 1);
      for (let i = startIdx; i < candleData.length; i += 1) {
        const cItem = candleData[i];
        if (cItem) {
          candleSeries.update(cItem);
        }
        const vItem = volumeData[i];
        if (vItem && volumeSeriesRef.current) {
          volumeSeriesRef.current.update(vItem);
        }
      }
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
        hasAnyVolume,
        length: bars.length,
        cmdSeq,
      };
      return;
    }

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
      if (hasAnyVolume) {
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
      } else if (volumeSeriesRef.current) {
        chart.removeSeries(volumeSeriesRef.current);
        volumeSeriesRef.current = null;
      }

      candleSeries.setData(candleData);

      if (isLeftPrepend && prevRange) {
        const addedCount = bars.length - prevMeta.length;
        chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + addedCount,
          to: prevRange.to + addedCount,
        });
      } else if (preserveSameFeedViewport && prevRange) {
        if (bars.length > prevMeta.length && autoFollowRef.current) {
          const lastIdx = bars.length - 1;
          const added = bars.length - prevMeta.length;
          if (lastIdx > prevRange.to - 4 || lastIdx < prevRange.from) {
            chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + added,
              to: Math.max(prevRange.to + added, lastIdx + 6),
            });
          } else {
            chart.timeScale().setVisibleLogicalRange(prevRange);
          }
        } else {
          chart.timeScale().setVisibleLogicalRange(prevRange);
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
  }, [bars, colors, feed, loadingInitial, viewportCommand]);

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
        onPointerLeaveChart?.();
        if (hoverCutRef.current !== null) {
          hoverCutRef.current = null;
          setHoverCut(null);
        }
      }}
      aria-label="Market candlestick chart"
    >
      <div ref={containerRef} className="chart-canvas-host" data-testid="chart-canvas-host" />
      {overlayChildren}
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
});
