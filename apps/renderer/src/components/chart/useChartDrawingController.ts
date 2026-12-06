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
  applyHandleDragNumeric,
  applyMagnetSnap,
  computeMeasureMetrics,
  createFastPriceSnapper,
  epochSecToIsoUtc,
  hitTestSingleDrawing,
  isDrawingVisibleOnTimeframe,
  isoUtcToEpochSec,
  timeframeToSeconds,
  timeSecToX,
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
  toolType: ChartDrawingSchema['tool_type'];
  anchorIndex: number;
  startX: number;
  startY: number;
  startClientX: number;
  startClientY: number;
  hasMoved: boolean;
  startedEdit: boolean;
  origAnchors: DrawingAnchorSchema[];
  origEpochs: number[];
  origPrices: number[];
  origPts: Array<{ x: number; y: number }>;
  origTopIs0: boolean;
  origLeftIs0: boolean;
  plotRect: DOMRect;
  metrics: ChartTimeMetrics;
}

interface UseChartDrawingControllerParams {
  drawingStore: DrawingStore;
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
  const transientDragNumericRef = useRef<{
    drawingId: string;
    epochs: number[];
    prices: number[];
  } | null>(null);
  const pendingDragPtrRef = useRef<{
    clientX: number;
    clientY: number;
    invertMagnet: boolean;
  } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const pendingHoverPtrRef = useRef<{
    lx: number;
    ly: number;
    invertMagnet: boolean;
  } | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const hoverPlotRectRef = useRef<DOMRect | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number; timeMs: number } | null>(null);
  const lastMovePerfRef = useRef<number>(0);
  const barsRef = useRef<readonly ChartBar[]>(bars);
  const tfSeconds = useMemo(() => timeframeToSeconds(timeframe), [timeframe]);
  const fastSnapper = useMemo(() => createFastPriceSnapper(tickSize, digits), [tickSize, digits]);
  const configRef = useRef({
    timeframe,
    tfSeconds,
    digits,
    pipSize,
    tickSize,
    theme,
    displayTimezone,
  });
  const callbacksRef = useRef({ onClearPlanningTool, onEditTextDrawing });
  const lastSelectedIdsRef = useRef<readonly string[]>([]);
  const selectedSetRef = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => {
    callbacksRef.current = { onClearPlanningTool, onEditTextDrawing };
  }, [onClearPlanningTool, onEditTextDrawing]);

  const pushDrawingSnapshot = useCallback(
    (snap = drawingStore.getSnapshot()) => {
      const pane = paneRef.current;
      if (!pane) return;
      if (lastSelectedIdsRef.current !== snap.selectedIds) {
        lastSelectedIdsRef.current = snap.selectedIds;
        selectedSetRef.current = new Set(snap.selectedIds);
      }
      const cfg = configRef.current;
      pane.setDrawingSnapshot({
        drawings: snap.drawings,
        toolDefaults: snap.toolDefaults,
        selectedIds: selectedSetRef.current,
        hoveredDrawingId: null,
        hoveredHandleIndex: null,
        activeDraft: snap.draft,
        activeMeasureResult: snap.measureResult,
        magnetPreviewPoint: null,
        currentTimeframe: cfg.timeframe,
        bars: barsRef.current,
        timeframeSeconds: cfg.tfSeconds,
        digits: cfg.digits,
        pipSize: cfg.pipSize,
        tickSize: cfg.tickSize,
        theme: cfg.theme,
        displayTimezone: cfg.displayTimezone,
        readOnly: snap.scope.readOnly,
      });
      if (!snap.draft && !dragRef.current) {
        pane.clearTransientDrawing();
        if (snap.activeTool === 'cursor') {
          pane.setCursorStyle(null);
        }
      }
    },
    [drawingStore, paneRef],
  );

  // Synchronize canvas primitive snapshot imperatively without forcing parent React re-renders.
  useEffect(() => {
    barsRef.current = bars;
    configRef.current = {
      timeframe,
      tfSeconds,
      digits,
      pipSize,
      tickSize,
      theme,
      displayTimezone,
    };
    pushDrawingSnapshot();
  }, [
    bars,
    bars.length,
    timeframe,
    tfSeconds,
    digits,
    pipSize,
    tickSize,
    theme,
    displayTimezone,
    pushDrawingSnapshot,
  ]);

  useEffect(() => {
    pushDrawingSnapshot();
    return drawingStore.subscribe(() => {
      pushDrawingSnapshot();
    });
  }, [drawingStore, pushDrawingSnapshot]);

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
      const resolved = applyMagnetSnap({
        pointerX: lx,
        pointerY: ly,
        rawTimeSec,
        rawPriceNum,
        magnetActive,
        tickSize,
        digits,
        metrics,
        fastSnapper,
      });

      return {
        anchor: {
          time_utc: epochSecToIsoUtc(resolved.timeSec),
          price: resolved.priceStr,
        },
        snappedOhlc: resolved.snappedToOhlc,
        timeSec: resolved.timeSec,
        priceNum: resolved.priceNum,
      };
    },
    [paneRef, drawingStore, tickSize, digits, fastSnapper],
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
        callbacksRef.current.onEditTextDrawing?.(
          created,
          clientX !== undefined && clientY !== undefined ? { x: clientX, y: clientY } : undefined,
        );
      }
    },
    [bars, tfSeconds, digits, pipSize, drawingStore, paneRef],
  );

  const applyDragAtPointer = useCallback(
    (drag: ActiveDrawingDrag, clientX: number, clientY: number, invertMagnet: boolean) => {
      const pane = paneRef.current;
      if (!pane) return;
      if (!drag.hasMoved) {
        const moveDist = Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY);
        if (moveDist < 2) {
          return;
        }
        drag.hasMoved = true;
      }
      if (!drag.startedEdit) {
        drag.startedEdit = true;
        drawingStore.beginInteractiveEdit();
      }
      const t0 = performance.now();
      const lx = clientX - drag.plotRect.left;
      const ly = clientY - drag.plotRect.top;
      const metrics = drag.metrics;

      if (drag.kind === 'handle') {
        const rawTimeSec = xToTimeSec(lx, metrics);
        const rawPriceNum = metrics.coordinateToPrice(ly);
        if (rawTimeSec === null || rawPriceNum === null || !Number.isFinite(rawPriceNum)) return;
        const magnetActive = drawingStore.getSnapshot().magnetEnabled !== invertMagnet;
        const snapped = applyMagnetSnap({
          pointerX: lx,
          pointerY: ly,
          rawTimeSec,
          rawPriceNum,
          magnetActive,
          tickSize,
          digits,
          metrics,
          fastSnapper,
        });
        const next = applyHandleDragNumeric({
          toolType: drag.toolType,
          origEpochs: drag.origEpochs,
          origPrices: drag.origPrices,
          handleIndex: drag.anchorIndex,
          targetTimeSec: snapped.timeSec,
          targetPriceNum: snapped.priceNum,
          origTopIs0: drag.origTopIs0,
          origLeftIs0: drag.origLeftIs0,
        });
        transientDragNumericRef.current = {
          drawingId: drag.drawingId,
          epochs: next.epochs,
          prices: next.prices,
        };
        pane.setTransientDrawingDragFast(
          drag.drawingId,
          next.epochs,
          next.prices,
          snapped.snappedToOhlc ? { timeSec: snapped.timeSec, price: snapped.priceNum } : null,
        );
      } else {
        const dx = lx - drag.startX;
        const dy = ly - drag.startY;
        const epochs: number[] = [];
        const prices: number[] = [];
        for (let i = 0; i < drag.origPts.length; i += 1) {
          const pt = drag.origPts[i];
          if (!pt) return;
          const nextTimeSec = xToTimeSec(pt.x + dx, metrics);
          const nextPriceRaw = metrics.coordinateToPrice(pt.y + dy);
          if (nextTimeSec === null || nextPriceRaw === null || !Number.isFinite(nextPriceRaw)) {
            return;
          }
          const snapped = fastSnapper.snap(nextPriceRaw);
          epochs.push(nextTimeSec);
          prices.push(snapped.priceNum);
        }
        transientDragNumericRef.current = {
          drawingId: drag.drawingId,
          epochs,
          prices,
        };
        pane.setTransientDrawingDragFast(drag.drawingId, epochs, prices, null);
      }
      lastMovePerfRef.current = performance.now() - t0;
    },
    [paneRef, drawingStore, tickSize, digits, fastSnapper],
  );

  const finishActiveDrag = useCallback(
    (finalEvent?: { clientX: number; clientY: number; invertMagnet: boolean }) => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      pendingDragPtrRef.current = null;
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.hasMoved && finalEvent) {
        const dist = Math.hypot(
          finalEvent.clientX - drag.startClientX,
          finalEvent.clientY - drag.startClientY,
        );
        if (dist >= 2) {
          applyDragAtPointer(drag, finalEvent.clientX, finalEvent.clientY, finalEvent.invertMagnet);
        }
      } else if (finalEvent) {
        applyDragAtPointer(drag, finalEvent.clientX, finalEvent.clientY, finalEvent.invertMagnet);
      }
      const didMove = drag.hasMoved;
      const didStartEdit = drag.startedEdit;
      dragRef.current = null;
      const finalNumeric = transientDragNumericRef.current;
      transientDragNumericRef.current = null;
      const pane = paneRef.current;
      pane?.setInteractionLocked(false);
      if (!didMove) {
        return;
      }
      pane?.clearTransientDrawing();
      pane?.setCursorStyle(null);
      if (didStartEdit && finalNumeric && finalNumeric.drawingId === drag.drawingId) {
        const anchors: DrawingAnchorSchema[] = finalNumeric.epochs.map((epochSec, idx) => {
          const rawPrice = finalNumeric.prices[idx] ?? 0;
          const exactPrice =
            snapPriceToTick(rawPrice, tickSize, digits) ?? formatPrice(rawPrice, digits);
          return {
            time_utc: epochSecToIsoUtc(epochSec),
            price: exactPrice,
          };
        });
        drawingStore.updateAnchorsTransient(finalNumeric.drawingId, anchors);
        drawingStore.commitInteractiveEdit();
      } else if (didStartEdit) {
        drawingStore.cancelInteractiveEdit();
      }
    },
    [applyDragAtPointer, paneRef, drawingStore, tickSize, digits],
  );

  const cancelActiveDrag = useCallback(() => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragPtrRef.current = null;
    const drag = dragRef.current;
    if (!drag) return;
    const didStartEdit = drag.startedEdit;
    dragRef.current = null;
    transientDragNumericRef.current = null;
    const pane = paneRef.current;
    pane?.clearTransientDrawing();
    pane?.setInteractionLocked(false);
    pane?.setCursorStyle(null);
    if (didStartEdit) {
      drawingStore.cancelInteractiveEdit();
    }
  }, [paneRef, drawingStore]);

  // Global drag window listeners while moving or resizing an existing drawing (rAF coalesced, zero React renders)
  useEffect(() => {
    const handleWindowMove = (e: PointerEvent) => {
      if (!dragRef.current) return;
      pendingDragPtrRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        invertMagnet: e.ctrlKey || e.metaKey,
      };
      if (dragRafRef.current !== null) return;
      dragRafRef.current = window.requestAnimationFrame(() => {
        dragRafRef.current = null;
        const drag = dragRef.current;
        const ptr = pendingDragPtrRef.current;
        pendingDragPtrRef.current = null;
        if (drag && ptr) {
          applyDragAtPointer(drag, ptr.clientX, ptr.clientY, ptr.invertMagnet);
        }
      });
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
        finishActiveDrag(
          e.type === 'pointerup'
            ? {
                clientX: e.clientX,
                clientY: e.clientY,
                invertMagnet: e.ctrlKey || e.metaKey,
              }
            : undefined,
        );
      }
      if (drawingStore.getSnapshot().activeTool === 'cursor') {
        paneRef.current?.setInteractionLocked(false);
      }
    };

    const handleWindowCancel = () => {
      finishActiveDrag();
      if (drawingStore.getSnapshot().activeTool === 'cursor') {
        paneRef.current?.setInteractionLocked(false);
      }
    };

    const handleWindowResize = () => {
      hoverPlotRectRef.current = null;
    };

    window.addEventListener('pointermove', handleWindowMove);
    window.addEventListener('pointerup', handleWindowUp);
    window.addEventListener('pointercancel', handleWindowCancel);
    window.addEventListener('resize', handleWindowResize);
    return () => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      if (hoverRafRef.current !== null) {
        window.cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
      window.removeEventListener('pointermove', handleWindowMove);
      window.removeEventListener('pointerup', handleWindowUp);
      window.removeEventListener('pointercancel', handleWindowCancel);
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [
    paneRef,
    drawingStore,
    resolveAnchorAtPointer,
    completeCreation,
    applyDragAtPointer,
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
        callbacksRef.current.onClearPlanningTool?.();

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

      const buildDragContext = (
        kind: 'handle' | 'body',
        target: ChartDrawingSchema,
        anchorIndex: number,
      ): ActiveDrawingDrag | null => {
        const dragMetrics = pane.getDrawingTimeMetrics();
        if (!dragMetrics) return null;
        const origEpochs = target.anchors.map((a) => isoUtcToEpochSec(a.time_utc));
        const origPrices = target.anchors.map((a) => Number(a.price));
        const origPts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < origEpochs.length; i += 1) {
          const x = timeSecToX(origEpochs[i] ?? 0, dragMetrics);
          const p = origPrices[i];
          const y = p !== undefined && Number.isFinite(p) ? dragMetrics.priceToCoordinate(p) : null;
          origPts.push({ x: x ?? lx, y: y ?? ly });
        }
        const origTopIs0 =
          origPts[0] && origPts[1]
            ? origPts[0].y <= origPts[1].y
            : (origPrices[0] ?? 0) >= (origPrices[1] ?? 0);
        const origLeftIs0 = (origEpochs[0] ?? 0) <= (origEpochs[1] ?? 0);
        return {
          kind,
          drawingId: target.id,
          toolType: target.tool_type,
          anchorIndex,
          startX: lx,
          startY: ly,
          startClientX: e.clientX,
          startClientY: e.clientY,
          hasMoved: false,
          startedEdit: false,
          origAnchors: target.anchors.map((a) => ({ ...a })),
          origEpochs,
          origPrices,
          origPts,
          origTopIs0,
          origLeftIs0,
          plotRect: rect,
          metrics: dragMetrics,
        };
      };

      if (hit.kind === 'handle' && !liveState.scope.readOnly && !targetDrawing.locked) {
        e.preventDefault();
        drawingStore.selectOnly(targetDrawing.id);
        pane.setInteractionLocked(true);
        dragRef.current = buildDragContext('handle', targetDrawing, hit.anchorIndex);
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
        pane.setInteractionLocked(true);
        dragRef.current = buildDragContext('body', targetDrawing, 0);
      }
      return true;
    },
    [
      paneRef,
      drawingStore,
      resolveAnchorAtPointer,
      completeCreation,
    ],
  );

  const processHoverAtLocalPos = useCallback(
    (lx: number, ly: number, invertMagnet: boolean) => {
      const pane = paneRef.current;
      if (!pane || dragRef.current) return;
      const liveState = drawingStore.getSnapshot();

      if (liveState.activeTool !== 'cursor') {
        const resolved = resolveAnchorAtPointer(lx, ly, invertMagnet);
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

  const handlePointerMoveChart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (dragRef.current) return;
      const pane = paneRef.current;
      if (!pane) return;
      const rect = hoverPlotRectRef.current ?? pane.getPlotRect();
      if (!rect) return;
      hoverPlotRectRef.current = rect;
      pendingHoverPtrRef.current = {
        lx: e.clientX - rect.left,
        ly: e.clientY - rect.top,
        invertMagnet: e.ctrlKey || e.metaKey,
      };
      if (hoverRafRef.current !== null) return;
      hoverRafRef.current = window.requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const ptr = pendingHoverPtrRef.current;
        pendingHoverPtrRef.current = null;
        if (ptr) {
          processHoverAtLocalPos(ptr.lx, ptr.ly, ptr.invertMagnet);
        }
      });
    },
    [paneRef, processHoverAtLocalPos],
  );

  const handlePointerLeaveChart = useCallback(() => {
    hoverPlotRectRef.current = null;
    pendingHoverPtrRef.current = null;
    if (hoverRafRef.current !== null) {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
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
      const liveState = drawingStore.getSnapshot();
      if (liveState.scope.readOnly || liveState.activeTool !== 'cursor') return;
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      const metrics = pane?.getDrawingTimeMetrics();
      if (!pane || !rect || !metrics) return;
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;

      for (let i = liveState.drawings.length - 1; i >= 0; i -= 1) {
        const d = liveState.drawings[i];
        if (!d || d.locked || d.tool_type !== 'text') continue;
        if (!isDrawingVisibleOnTimeframe(d, configRef.current.timeframe)) continue;
        if (
          hitTestSingleDrawing(
            d,
            lx,
            ly,
            metrics,
            configRef.current.digits,
            configRef.current.tickSize,
          )
        ) {
          drawingStore.selectOnly(d.id);
          callbacksRef.current.onEditTextDrawing?.(d, { x: e.clientX, y: e.clientY });
          return;
        }
      }
    },
    [paneRef, drawingStore],
  );

  const getLastDragLatencyMs = useCallback(() => lastMovePerfRef.current, []);

  const isDragging = useCallback(
    () => Boolean(dragRef.current || pressOriginRef.current),
    [],
  );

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
    isDragging,
    getLastDragLatencyMs,
    snapPriceClean,
  };
}
