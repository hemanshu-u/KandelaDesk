import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type {
  ChartDrawingSchema,
  DrawingAnchorSchema,
  Timeframe,
} from '@trading-astra/shared-types';
import type { ChartBar } from '../../chart/types';
import {
  applyHandleDragToAnchors,
  applyMagnetSnap,
  computeMeasureMetrics,
  epochSecToIsoUtc,
  hitTestSingleDrawing,
  isDrawingVisibleOnTimeframe,
  shiftDrawingByScreenDelta,
  timeframeToSeconds,
  xToTimeSec,
} from '../../drawings/drawingMath';
import type { DrawingStore } from '../../drawings/drawingStore';
import {
  DRAWING_TOOL_META,
  type ChartTimeMetrics,
  type DrawingStoreState,
} from '../../drawings/types';
import { formatPrice, snapPriceToTick } from '../../trading/decimalMath';
import type { ChartPaneHandle } from './ChartPane';

interface ActiveDrawingDrag {
  kind: 'handle' | 'body';
  drawingId: string;
  anchorIndex: number;
  startX: number;
  startY: number;
  origAnchors: DrawingAnchorSchema[];
}

interface UseChartDrawingControllerParams {
  drawingStore: DrawingStore;
  drawing: DrawingStoreState;
  paneRef: RefObject<ChartPaneHandle | null>;
  timeframe: Timeframe;
  bars: readonly ChartBar[];
  theme: 'dark' | 'light';
  displayTimezone?: string;
  digits: number;
  pipSize: string;
  tickSize: string;
  onClearPlanningTool?: () => void;
  onEditTextDrawing?: (drawing: ChartDrawingSchema, anchorClientPos?: { x: number; y: number }) => void;
}

export function useChartDrawingController({
  drawingStore,
  drawing,
  paneRef,
  timeframe,
  bars,
  theme,
  displayTimezone = 'Asia/Kolkata',
  digits,
  pipSize,
  tickSize,
  onClearPlanningTool,
  onEditTextDrawing,
}: UseChartDrawingControllerParams) {
  const dragRef = useRef<ActiveDrawingDrag | null>(null);
  const transientDragAnchorsRef = useRef<{ drawingId: string; anchors: DrawingAnchorSchema[] } | null>(
    null,
  );
  const pressOriginRef = useRef<{ x: number; y: number; timeMs: number } | null>(null);
  const lastMovePerfRef = useRef<number>(0);
  const barsRef = useRef<readonly ChartBar[]>(bars);

  useEffect(() => {
    barsRef.current = bars;
  }, [bars]);

  const selectedSet = useMemo(() => new Set(drawing.selectedIds), [drawing.selectedIds]);
  const tfSeconds = useMemo(() => timeframeToSeconds(timeframe), [timeframe]);
  const hasBars = bars.length > 0;

  // Synchronize canvas primitive snapshot when committed drawing state or UI config changes.
  // High-frequency hover, magnet halo, creation preview, and dragging bypass React cleanly via imperative methods.
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    pane.setDrawingSnapshot({
      drawings: drawing.drawings,
      selectedIds: selectedSet,
      hoveredDrawingId: null,
      hoveredHandleIndex: null,
      activeDraft: drawing.draft,
      activeMeasureResult: drawing.measureResult,
      magnetPreviewPoint: null,
      currentTimeframe: timeframe,
      bars: barsRef.current,
      timeframeSeconds: tfSeconds,
      digits,
      pipSize,
      tickSize,
      theme,
      displayTimezone,
      readOnly: drawing.scope.readOnly,
    });
    if (!drawing.draft && !dragRef.current) {
      pane.clearTransientDrawing();
      if (drawing.activeTool === 'cursor') {
        pane.setCursorStyle(null);
      }
    }
  }, [
    paneRef,
    drawing.drawings,
    drawing.activeTool,
    drawing.draft,
    drawing.measureResult,
    drawing.scope.readOnly,
    selectedSet,
    timeframe,
    hasBars,
    tfSeconds,
    digits,
    pipSize,
    tickSize,
    theme,
    displayTimezone,
  ]);

  const resolveAnchorAtPointer = useCallback(
    (
      lx: number,
      ly: number,
      modifierInvertMagnet: boolean,
      metricsOverride?: ChartTimeMetrics | null,
    ): { anchor: DrawingAnchorSchema; snappedOhlc: boolean; timeSec: number; priceNum: number } | null => {
      const pane = paneRef.current;
      const metrics = metricsOverride ?? pane?.getDrawingTimeMetrics();
      if (!metrics) return null;

      const rawTimeSec = xToTimeSec(lx, metrics);
      const rawPriceNum = metrics.coordinateToPrice(ly);
      if (rawTimeSec === null || rawPriceNum === null || !Number.isFinite(rawPriceNum)) {
        return null;
      }

      const liveMagnet = drawingStore.getSnapshot().magnetEnabled;
      const magnetActive = liveMagnet !== modifierInvertMagnet;
      const snapped = applyMagnetSnap({
        pointerX: lx,
        pointerY: ly,
        rawTimeSec,
        rawPriceNum,
        magnetActive,
        tickSize,
        digits,
        metrics,
      });

      return {
        anchor: {
          time_utc: epochSecToIsoUtc(snapped.timeSec),
          price: snapped.priceStr,
        },
        snappedOhlc: snapped.snappedToOhlc,
        timeSec: snapped.timeSec,
        priceNum: snapped.priceNum,
      };
    },
    [paneRef, drawingStore, tickSize, digits],
  );

  const completeCreation = useCallback(
    (toolType: DrawingStoreState['activeTool'], anchors: DrawingAnchorSchema[], clientX?: number, clientY?: number) => {
      if (toolType === 'cursor') return;
      paneRef.current?.clearTransientDrawing();
      if (toolType === 'measure') {
        if (anchors[0] && anchors[1]) {
          const m = computeMeasureMetrics({
            start: anchors[0],
            end: anchors[1],
            bars,
            timeframeSeconds: tfSeconds,
            digits,
            pipSize,
          });
          drawingStore.setMeasureResult({
            anchors: [anchors[0], anchors[1]],
            metrics: m,
          });
        }
        drawingStore.setDraft(null);
        paneRef.current?.setCursorStyle(null);
        return;
      }

      const created = drawingStore.createDrawing({
        toolType,
        anchors,
      });
      if (drawingStore.getSnapshot().activeTool === 'cursor') {
        paneRef.current?.setCursorStyle(null);
      }
      if (created && created.tool_type === 'text') {
        onEditTextDrawing?.(created, clientX !== undefined && clientY !== undefined ? { x: clientX, y: clientY } : undefined);
      }
    },
    [bars, tfSeconds, digits, pipSize, drawingStore, paneRef, onEditTextDrawing],
  );

  const finishActiveDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    const finalDrag = transientDragAnchorsRef.current;
    transientDragAnchorsRef.current = null;
    const pane = paneRef.current;
    pane?.setInteractionLocked(false);
    pane?.clearTransientDrawing();
    pane?.setCursorStyle(null);
    if (finalDrag && finalDrag.drawingId === drag.drawingId) {
      drawingStore.updateAnchorsTransient(finalDrag.drawingId, finalDrag.anchors);
      drawingStore.commitInteractiveEdit();
    } else {
      drawingStore.cancelInteractiveEdit();
    }
  }, [paneRef, drawingStore]);

  const cancelActiveDrag = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    transientDragAnchorsRef.current = null;
    const pane = paneRef.current;
    pane?.clearTransientDrawing();
    pane?.setInteractionLocked(false);
    pane?.setCursorStyle(null);
    drawingStore.cancelInteractiveEdit();
  }, [paneRef, drawingStore]);

  // Global drag window listeners while moving or resizing an existing drawing (pure canvas, zero React renders)
  useEffect(() => {
    const handleWindowMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      if (!drag || !pane || !rect) return;

      const t0 = performance.now();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      const metrics = pane.getDrawingTimeMetrics();
      if (!metrics) return;

      const target = drawingStore.getSnapshot().drawings.find((d) => d.id === drag.drawingId);
      if (!target) return;

      if (drag.kind === 'handle') {
        const resolved = resolveAnchorAtPointer(lx, ly, e.ctrlKey || e.metaKey, metrics);
        if (!resolved) return;
        const nextAnchors = applyHandleDragToAnchors({
          toolType: target.tool_type,
          origAnchors: drag.origAnchors,
          handleIndex: drag.anchorIndex,
          resolvedAnchor: resolved.anchor,
          metrics,
        });
        transientDragAnchorsRef.current = { drawingId: drag.drawingId, anchors: nextAnchors };
        pane.setTransientDrawingDrag(
          drag.drawingId,
          nextAnchors,
          resolved.snappedOhlc ? { timeSec: resolved.timeSec, price: resolved.priceNum } : null,
        );
      } else {
        const dx = lx - drag.startX;
        const dy = ly - drag.startY;
        const shifted = shiftDrawingByScreenDelta({
          originAnchors: drag.origAnchors,
          deltaX: dx,
          deltaY: dy,
          metrics,
          tickSize,
          digits,
        });
        if (shifted) {
          transientDragAnchorsRef.current = { drawingId: drag.drawingId, anchors: shifted };
          pane.setTransientDrawingDrag(drag.drawingId, shifted, null);
        }
      }
      lastMovePerfRef.current = performance.now() - t0;
    };

    const handleWindowUp = (e: PointerEvent) => {
      // Handle click-drag completion during 2-point creation or measure
      const press = pressOriginRef.current;
      const draft = drawingStore.getSnapshot().draft;
      if (press && draft && e.button === 0) {
        pressOriginRef.current = null;
        const pane = paneRef.current;
        const rect = pane?.getPlotRect();
        if (pane && rect) {
          const lx = e.clientX - rect.left;
          const ly = e.clientY - rect.top;
          const dist = Math.hypot(lx - press.x, ly - press.y);
          const reqAnchors =
            draft.toolType === 'measure'
              ? 2
              : DRAWING_TOOL_META[draft.toolType].requiredAnchors;

          if (dist >= 8) {
            const resolved = resolveAnchorAtPointer(lx, ly, e.ctrlKey || e.metaKey);
            if (resolved) {
              const nextAnchors = [...draft.anchors, resolved.anchor];
              if (nextAnchors.length >= reqAnchors) {
                completeCreation(draft.toolType, nextAnchors, e.clientX, e.clientY);
                pane.setInteractionLocked(false);
              } else {
                // 3-point tool: drag completed leg 1->2, keep awaiting 3rd point
                drawingStore.setDraft({
                  toolType: draft.toolType,
                  anchors: nextAnchors,
                  previewAnchor: resolved.anchor,
                });
              }
            }
          }
        }
      }

      if (dragRef.current) {
        finishActiveDrag();
      }
      if (drawingStore.getSnapshot().activeTool === 'cursor') {
        paneRef.current?.setInteractionLocked(false);
      }
    };

    window.addEventListener('pointermove', handleWindowMove);
    window.addEventListener('pointerup', handleWindowUp);
    window.addEventListener('pointercancel', finishActiveDrag);
    return () => {
      window.removeEventListener('pointermove', handleWindowMove);
      window.removeEventListener('pointerup', handleWindowUp);
      window.removeEventListener('pointercancel', finishActiveDrag);
    };
  }, [
    paneRef,
    drawingStore,
    resolveAnchorAtPointer,
    tickSize,
    digits,
    completeCreation,
    finishActiveDrag,
  ]);

  /** Handle chart pointerdown; returns true if drawing tool/handle/body consumed the interaction. */
  const handlePointerDownChart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): boolean => {
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      if (!pane || !rect) return false;
      const liveState = drawingStore.getSnapshot();

      if (e.button === 2) {
        if (liveState.draft) {
          e.preventDefault();
          e.stopPropagation();
          drawingStore.cancelDraftOrTool();
          pane.setInteractionLocked(false);
          return true;
        }
        return false;
      }
      if (e.button !== 0) return false;

      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      if (lx < 0 || ly < 0 || lx > rect.width || ly > rect.height) {
        return false;
      }

      const activeTool = liveState.activeTool;

      // Active Creation Tool or Measure Tool
      if (activeTool !== 'cursor') {
        if (liveState.scope.readOnly && activeTool !== 'measure') {
          return false;
        }
        onClearPlanningTool?.();

        const resolved = resolveAnchorAtPointer(lx, ly, e.ctrlKey || e.metaKey);
        if (!resolved) return false;

        e.preventDefault();
        e.stopPropagation();

        const required =
          activeTool === 'measure' ? 2 : DRAWING_TOOL_META[activeTool].requiredAnchors;

        const currentDraft = liveState.draft;
        if (required === 1) {
          completeCreation(activeTool, [resolved.anchor], e.clientX, e.clientY);
          return true;
        }

        if (!currentDraft || currentDraft.toolType !== activeTool) {
          // 1st click: start draft (lock chart pan until pointerup decides click-click vs click-drag)
          if (activeTool === 'measure') {
            drawingStore.setMeasureResult(null);
          }
          pressOriginRef.current = { x: lx, y: ly, timeMs: Date.now() };
          pane.setInteractionLocked(true);
          drawingStore.setDraft({
            toolType: activeTool,
            anchors: [resolved.anchor],
            previewAnchor: resolved.anchor,
          });
          return true;
        }

        // Subsequent click in click-click creation
        const nextAnchors = [...currentDraft.anchors, resolved.anchor];
        if (nextAnchors.length >= required) {
          pressOriginRef.current = null;
          pane.setInteractionLocked(false);
          completeCreation(activeTool, nextAnchors, e.clientX, e.clientY);
        } else {
          pressOriginRef.current = { x: lx, y: ly, timeMs: Date.now() };
          drawingStore.setDraft({
            toolType: activeTool,
            anchors: nextAnchors,
            previewAnchor: resolved.anchor,
          });
        }
        return true;
      }

      // Cursor selection / drag-move / handle-resize mode
      const hit = pane.hitTestDrawing(lx, ly);
      if (!hit) {
        if (liveState.selectedIds.length > 0) {
          drawingStore.clearSelection();
        }
        return false;
      }

      e.stopPropagation();
      const targetDrawing = liveState.drawings.find((d) => d.id === hit.drawingId);
      if (!targetDrawing) return false;

      if (hit.kind === 'handle' && !liveState.scope.readOnly && !targetDrawing.locked) {
        e.preventDefault();
        drawingStore.selectOnly(targetDrawing.id);
        drawingStore.beginInteractiveEdit();
        pane.setInteractionLocked(true);
        dragRef.current = {
          kind: 'handle',
          drawingId: targetDrawing.id,
          anchorIndex: hit.anchorIndex,
          startX: lx,
          startY: ly,
          origAnchors: targetDrawing.anchors.map((a) => ({ ...a })),
        };
        return true;
      }

      if (e.shiftKey) {
        drawingStore.toggleSelect(targetDrawing.id);
        return true;
      }

      if (!liveState.selectedIds.includes(targetDrawing.id)) {
        drawingStore.selectOnly(targetDrawing.id);
      }

      if (hit.kind === 'body' && !hit.locked && !liveState.scope.readOnly) {
        e.preventDefault();
        drawingStore.beginInteractiveEdit();
        pane.setInteractionLocked(true);
        dragRef.current = {
          kind: 'body',
          drawingId: targetDrawing.id,
          anchorIndex: 0,
          startX: lx,
          startY: ly,
          origAnchors: targetDrawing.anchors.map((a) => ({ ...a })),
        };
      }
      return true;
    },
    [
      paneRef,
      drawingStore,
      onClearPlanningTool,
      resolveAnchorAtPointer,
      completeCreation,
    ],
  );

  const handlePointerMoveChart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (dragRef.current) return;
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      if (!pane || !rect) return;
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      const liveState = drawingStore.getSnapshot();

      if (liveState.activeTool !== 'cursor') {
        const resolved = resolveAnchorAtPointer(lx, ly, e.ctrlKey || e.metaKey);
        if (resolved) {
          const magnetPt = resolved.snappedOhlc
            ? { timeSec: resolved.timeSec, price: resolved.priceNum }
            : null;
          if (liveState.draft) {
            pane.setTransientDrawingDraft(
              {
                ...liveState.draft,
                previewAnchor: resolved.anchor,
              },
              magnetPt,
            );
          } else {
            pane.setTransientDrawingDraft(undefined, magnetPt);
          }
        }
        pane.setCursorStyle('crosshair');
        pane.setTransientDrawingHover(null, null);
        return;
      }

      const hit = pane.hitTestDrawing(lx, ly);
      if (!hit) {
        pane.setTransientDrawingHover(null, null);
        pane.setCursorStyle(null);
        return;
      }

      pane.setTransientDrawingHover(hit.drawingId, hit.kind === 'handle' ? hit.anchorIndex : null);
      pane.setCursorStyle(hit.cursor);
    },
    [paneRef, drawingStore, resolveAnchorAtPointer],
  );

  const handlePointerLeaveChart = useCallback(() => {
    const pane = paneRef.current;
    if (!pane) return;
    pane.setTransientDrawingHover(null, null);
    pane.setCursorStyle(null);
    if (!dragRef.current && !drawingStore.getSnapshot().draft) {
      pane.setTransientDrawingDraft(undefined, null);
    }
  }, [paneRef, drawingStore]);

  const handleDoubleClickChart = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (drawing.scope.readOnly || drawing.activeTool !== 'cursor') return;
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      const metrics = pane?.getDrawingTimeMetrics();
      if (!pane || !rect || !metrics) return;
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;

      for (let i = drawing.drawings.length - 1; i >= 0; i -= 1) {
        const d = drawing.drawings[i];
        if (!d || d.locked || d.tool_type !== 'text') continue;
        if (!isDrawingVisibleOnTimeframe(d, timeframe)) continue;
        if (hitTestSingleDrawing(d, lx, ly, metrics, digits, tickSize)) {
          drawingStore.selectOnly(d.id);
          onEditTextDrawing?.(d, { x: e.clientX, y: e.clientY });
          return;
        }
      }
    },
    [
      drawing.scope.readOnly,
      drawing.activeTool,
      drawing.drawings,
      paneRef,
      timeframe,
      digits,
      tickSize,
      drawingStore,
      onEditTextDrawing,
    ],
  );

  const getLastDragLatencyMs = useCallback(() => lastMovePerfRef.current, []);

  const snapPriceClean = useCallback(
    (val: number) => snapPriceToTick(val, tickSize, digits) ?? formatPrice(val, digits),
    [tickSize, digits],
  );

  return {
    cancelActiveDrag,
    handlePointerDownChart,
    handlePointerMoveChart,
    handlePointerLeaveChart,
    handleDoubleClickChart,
    getLastDragLatencyMs,
    snapPriceClean,
  };
}
