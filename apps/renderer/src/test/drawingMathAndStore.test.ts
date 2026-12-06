import { describe, expect, it, vi } from 'vitest';
import type { ChartDrawingSchema } from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import type { ChartBar } from '../chart/types';
import {
  applyHandleDragNumeric,
  applyHandleDragToAnchors,
  applyMagnetSnap,
  computeFibExtensionLevels,
  computeFibRetracementLevels,
  computeMeasureMetrics,
  createFastPriceSnapper,
  epochSecToIsoUtc,
  getDrawingHandlePoints,
  hitTestDrawings,
  shiftDrawingByScreenDelta,
  timeSecToX,
  xToTimeSec,
} from '../drawings/drawingMath';
import { DrawingStore } from '../drawings/drawingStore';
import {
  deleteDrawingTemplate,
  DRAWING_TEMPLATES_STORAGE_KEY,
  extractTemplateStyleProps,
  loadDrawingTemplates,
  saveDrawingTemplate,
} from '../drawings/drawingTemplates';
import { DrawingOverlayPrimitive } from '../chart/overlays/DrawingOverlayPrimitive';
import {
  DEFAULT_BASE_DRAWING_PROPS,
  DEFAULT_FIB_EXTENSION_LEVELS,
  DEFAULT_FIB_RETRACEMENT_LEVELS,
  type ChartTimeMetrics,
} from '../drawings/types';

function makeContinuousBars(startSec: number, count: number, stepSec: number): ChartBar[] {
  const out: ChartBar[] = [];
  for (let i = 0; i < count; i += 1) {
    const op = 2300 + i * 2;
    out.push({
      time: startSec + i * stepSec,
      open: op,
      high: op + 5,
      low: op - 4,
      close: op + 1.5,
      volume: 100,
      spread: 0.2,
      spreadMax: 0.3,
      partial: false,
      anchorMismatch: false,
      nativeResolution: '1m',
    });
  }
  return out;
}

function makeLinearMetrics(params: {
  bars: readonly ChartBar[];
  tfSec: number;
  barSpacing?: number;
  originX?: number;
  priceScaleMode?: 'normal' | 'log' | 'invert';
}): ChartTimeMetrics {
  const spacing = params.barSpacing ?? 12;
  const originX = params.originX ?? 100;
  const pMin = 2250;
  const pMax = 2450;
  const height = 400;

  const priceToY = (price: number): number | null => {
    if (!Number.isFinite(price) || price <= 0) return null;
    if (params.priceScaleMode === 'log') {
      const lMin = Math.log(pMin);
      const lMax = Math.log(pMax);
      const t = (Math.log(price) - lMin) / (lMax - lMin);
      return height - t * height;
    }
    const t = (price - pMin) / (pMax - pMin);
    if (params.priceScaleMode === 'invert') {
      return t * height;
    }
    return height - t * height;
  };

  const yToPrice = (y: number): number | null => {
    if (!Number.isFinite(y)) return null;
    if (params.priceScaleMode === 'log') {
      const lMin = Math.log(pMin);
      const lMax = Math.log(pMax);
      const t = (height - y) / height;
      return Math.exp(lMin + t * (lMax - lMin));
    }
    if (params.priceScaleMode === 'invert') {
      const t = y / height;
      return pMin + t * (pMax - pMin);
    }
    const t = (height - y) / height;
    return pMin + t * (pMax - pMin);
  };

  return {
    bars: params.bars,
    barSpacing: spacing,
    lastBarTimeSec: params.bars.at(-1)?.time ?? null,
    lastBarX: params.bars.length > 0 ? originX + (params.bars.length - 1) * spacing : null,
    timeframeSeconds: params.tfSec,
    plotWidth: 1000,
    plotHeight: height,
    timeToCoordinate: (sec) => {
      const idx = params.bars.findIndex((b) => b.time === sec);
      return idx >= 0 ? originX + idx * spacing : null;
    },
    coordinateToTime: (x) => {
      const idx = Math.round((x - originX) / spacing);
      return params.bars[idx]?.time ?? null;
    },
    logicalToCoordinate: (logicalIdx) => originX + logicalIdx * spacing,
    coordinateToLogical: (x) => (x - originX) / spacing,
    priceToCoordinate: priceToY,
    coordinateToPrice: yToPrice,
  };
}

function mustBar(bars: readonly ChartBar[], index: number): ChartBar {
  const b = bars[index];
  if (!b) throw new Error(`Missing bar at index ${index}`);
  return b;
}

describe('drawingMath anchor coordinate mapping, scale modes & tools', () => {
  it('maps (time_utc, price) across 1m, 1H, 1D, weekend gaps, and future margin', () => {
    const fridayBar = Date.UTC(2025, 5, 6, 17, 0, 0) / 1000;
    const sundayOpenBar = Date.UTC(2025, 5, 8, 22, 0, 0) / 1000; // 53h weekend gap
    const monNext = sundayOpenBar + 3600;
    const bars1H: ChartBar[] = [
      {
        time: fridayBar - 3600,
        open: 2310,
        high: 2315,
        low: 2305,
        close: 2312,
        volume: 10,
        spread: 0.2,
        spreadMax: 0.2,
        partial: false,
        anchorMismatch: false,
        nativeResolution: '1m',
      },
      {
        time: fridayBar,
        open: 2312,
        high: 2318,
        low: 2310,
        close: 2314,
        volume: 10,
        spread: 0.2,
        spreadMax: 0.2,
        partial: false,
        anchorMismatch: false,
        nativeResolution: '1m',
      },
      {
        time: sundayOpenBar,
        open: 2316,
        high: 2322,
        low: 2314,
        close: 2320,
        volume: 10,
        spread: 0.2,
        spreadMax: 0.2,
        partial: false,
        anchorMismatch: false,
        nativeResolution: '1m',
      },
      {
        time: monNext,
        open: 2320,
        high: 2325,
        low: 2318,
        close: 2324,
        volume: 10,
        spread: 0.2,
        spreadMax: 0.2,
        partial: false,
        anchorMismatch: false,
        nativeResolution: '1m',
      },
    ];

    const m1H = makeLinearMetrics({ bars: bars1H, tfSec: 3600, barSpacing: 20, originX: 100 });

    const satEarly = fridayBar + 6 * 3600;
    expect(timeSecToX(satEarly, m1H)).toBe(120);

    const sunAfternoon = sundayOpenBar - 2 * 3600;
    expect(timeSecToX(sunAfternoon, m1H)).toBe(140);

    const future3h = monNext + 3 * 3600;
    const futureX = timeSecToX(future3h, m1H);
    expect(futureX).toBe(160 + 3 * 20);
    expect(xToTimeSec(futureX ?? 0, m1H)).toBe(future3h);

    const continous1H = makeContinuousBars(Date.UTC(2025, 5, 2, 0, 0, 0) / 1000, 10, 3600);
    const mCont1H = makeLinearMetrics({ bars: continous1H, tfSec: 3600, barSpacing: 20, originX: 100 });
    const halfWaySec = mustBar(continous1H, 1).time + 1800;
    expect(timeSecToX(halfWaySec, mCont1H)).toBeCloseTo(130, 4);
  });

  it('snaps to OHLC + tickSize when Magnet enabled, and skips OHLC when disabled', () => {
    const startSec = Date.UTC(2025, 5, 2, 0, 0, 0) / 1000;
    const bars = makeContinuousBars(startSec, 10, 60);
    const metrics = makeLinearMetrics({ bars, tfSec: 60, barSpacing: 15, originX: 100 });
    const bar2 = mustBar(bars, 2);
    const bar2X = 100 + 2 * 15;
    const highY = metrics.priceToCoordinate(bar2.high);
    expect(highY).not.toBeNull();

    const snapped = applyMagnetSnap({
      pointerX: bar2X + 2,
      pointerY: (highY ?? 0) + 1,
      rawTimeSec: bar2.time,
      rawPriceNum: bar2.high - 0.13,
      magnetActive: true,
      tickSize: '0.01',
      digits: 2,
      metrics,
    });
    expect(snapped.snappedToOhlc).toBe(true);
    expect(snapped.timeSec).toBe(bar2.time);
    expect(snapped.priceStr).toBe(bar2.high.toFixed(2));

    const freeTickOnly = applyMagnetSnap({
      pointerX: bar2X + 2,
      pointerY: (highY ?? 0) + 1,
      rawTimeSec: bar2.time,
      rawPriceNum: bar2.high - 0.137,
      magnetActive: false,
      tickSize: '0.05',
      digits: 2,
      metrics,
    });
    expect(freeTickOnly.snappedToOhlc).toBe(false);
    expect(freeTickOnly.priceStr).toBe('2308.85');
  });

  it('computes Fib Retracement and 3-point Fib Extension in exact Decimal prices', () => {
    const ret = computeFibRetracementLevels(
      '2300.00',
      '2400.00',
      DEFAULT_FIB_RETRACEMENT_LEVELS,
      2,
      '0.01',
    );
    const fib50 = ret.find((l) => l.ratio === '0.5');
    const fib618 = ret.find((l) => l.ratio === '0.618');
    expect(fib50?.priceStr).toBe('2350.00');
    expect(fib50?.percentLabel).toBe('50%');
    expect(fib618?.priceStr).toBe('2338.20');
    expect(fib618?.percentLabel).toBe('61.8%');

    const ext = computeFibExtensionLevels(
      '2300.00',
      '2400.00',
      '2350.00',
      DEFAULT_FIB_EXTENSION_LEVELS,
      2,
      '0.01',
    );
    const ext1618 = ext.find((l) => l.ratio === '1.618');
    expect(ext1618?.priceStr).toBe('2511.80');
  });

  it('computes Measure metrics (price delta, pips, %, bars, duration)', () => {
    const t0 = Date.UTC(2025, 5, 2, 0, 0, 0) / 1000;
    const bars = makeContinuousBars(t0, 20, 60);
    const m = computeMeasureMetrics({
      start: { time_utc: epochSecToIsoUtc(mustBar(bars, 2).time), price: '2300.00' },
      end: { time_utc: epochSecToIsoUtc(mustBar(bars, 7).time), price: '2323.00' },
      bars,
      timeframeSeconds: 60,
      digits: 2,
      pipSize: '0.1',
    });
    expect(m.priceDeltaStr).toBe('+23.00');
    expect(m.percentDeltaStr).toBe('+1.00%');
    expect(m.pipsDeltaStr).toBe('+230.0p');
    expect(m.barCount).toBe(5);
    expect(m.durationLabel).toBe('5m');
    expect(m.isPositive).toBe(true);
  });

  it('hit-tests all tools with 8px tolerance and shifts uniformly in Normal, Log, and Invert modes', () => {
    const t0 = Date.UTC(2025, 5, 2, 0, 0, 0) / 1000;
    const bars = makeContinuousBars(t0, 20, 60);
    for (const mode of ['normal', 'log', 'invert'] as const) {
      const metrics = makeLinearMetrics({ bars, tfSec: 60, priceScaleMode: mode });
      const dTrend: ChartDrawingSchema = {
        id: 't1',
        schema_version: 1,
        scope_type: 'explorer',
        session_id: null,
        symbol: 'XAUUSD',
        tool_type: 'trendline',
        name: 'Trend 1',
        anchors: [
          { time_utc: epochSecToIsoUtc(mustBar(bars, 2).time), price: '2310.00' },
          { time_utc: epochSecToIsoUtc(mustBar(bars, 8).time), price: '2340.00' },
        ],
        props: {},
        visible_timeframes: [],
        z_order: 0,
        locked: false,
        hidden: false,
        created_at_utc: epochSecToIsoUtc(t0),
        updated_at_utc: epochSecToIsoUtc(t0),
      };

      const p1x = timeSecToX(mustBar(bars, 2).time, metrics) ?? 0;
      const p1y = metrics.priceToCoordinate(2310) ?? 0;
      const p2x = timeSecToX(mustBar(bars, 8).time, metrics) ?? 0;
      const p2y = metrics.priceToCoordinate(2340) ?? 0;
      const midX = (p1x + p2x) / 2;
      const midY = (p1y + p2y) / 2;

      const hitBody = hitTestDrawings({
        drawings: [dTrend],
        selectedIds: new Set(),
        x: midX,
        y: midY + 6,
        currentTimeframe: '1m',
        metrics,
        digits: 2,
        tickSize: '0.01',
        readOnly: false,
      });
      expect(hitBody?.kind).toBe('body');

      const miss = hitTestDrawings({
        drawings: [dTrend],
        selectedIds: new Set(),
        x: midX,
        y: midY + 14,
        currentTimeframe: '1m',
        metrics,
        digits: 2,
        tickSize: '0.01',
        readOnly: false,
      });
      expect(miss).toBeNull();

      const hitHandle = hitTestDrawings({
        drawings: [dTrend],
        selectedIds: new Set(['t1']),
        x: p2x + 3,
        y: p2y - 3,
        currentTimeframe: '1m',
        metrics,
        digits: 2,
        tickSize: '0.01',
        readOnly: false,
      });
      expect(hitHandle).toEqual({
        kind: 'handle',
        drawingId: 't1',
        anchorIndex: 1,
        cursor: 'grab',
      });

      const shifted = shiftDrawingByScreenDelta({
        originAnchors: dTrend.anchors,
        deltaX: 24,
        deltaY: -20,
        metrics,
        tickSize: '0.01',
        digits: 2,
      });
      expect(shifted).not.toBeNull();
      const firstShifted = shifted?.[0];
      expect(firstShifted).toBeDefined();
      const newY1 = metrics.priceToCoordinate(Number(firstShifted?.price ?? 0)) ?? 0;
      expect(Math.abs(newY1 - (p1y - 20))).toBeLessThan(1.5);
    }
  });

  it('provides 8-handle rectangle resizing in normal and inverted modes', () => {
    const t0 = Date.UTC(2025, 5, 2, 0, 0, 0) / 1000;
    const bars = makeContinuousBars(t0, 20, 60);
    const leftT = epochSecToIsoUtc(mustBar(bars, 2).time);
    const rightT = epochSecToIsoUtc(mustBar(bars, 8).time);
    const newRightT = epochSecToIsoUtc(mustBar(bars, 12).time);

    for (const mode of ['normal', 'invert'] as const) {
      const metrics = makeLinearMetrics({ bars, tfSec: 60, priceScaleMode: mode });
      const rect: ChartDrawingSchema = {
        id: 'rect-8',
        schema_version: 1,
        scope_type: 'explorer',
        session_id: null,
        symbol: 'XAUUSD',
        tool_type: 'rectangle',
        name: 'Rect 1',
        anchors: [
          { time_utc: leftT, price: '2340.00' },
          { time_utc: rightT, price: '2310.00' },
        ],
        props: {},
        visible_timeframes: [],
        z_order: 0,
        locked: false,
        hidden: false,
        created_at_utc: leftT,
        updated_at_utc: leftT,
      };
      const y1 = metrics.priceToCoordinate(2340) ?? 0;
      const y2 = metrics.priceToCoordinate(2310) ?? 0;
      const x1 = timeSecToX(mustBar(bars, 2).time, metrics) ?? 0;
      const x2 = timeSecToX(mustBar(bars, 8).time, metrics) ?? 0;

      const handles = getDrawingHandlePoints('rectangle', [
        { x: x1, y: y1 },
        { x: x2, y: y2 },
      ]);
      expect(handles).toHaveLength(8);
      expect(handles[4]?.cursor).toBe('ns-resize');
      expect(handles[7]?.cursor).toBe('ew-resize');

      // Drag handle 4 (visual top edge midpoint) -> changes only top edge price, keeps left/right times
      const topResized = applyHandleDragToAnchors({
        toolType: 'rectangle',
        origAnchors: rect.anchors,
        handleIndex: 4,
        resolvedAnchor: { time_utc: newRightT, price: mode === 'invert' ? '2300.00' : '2350.00' },
        metrics,
      });
      expect(topResized[0]?.time_utc).toBe(leftT);
      expect(topResized[1]?.time_utc).toBe(rightT);
      if (mode === 'invert') {
        expect(topResized[1]?.price).toBe('2300.00');
        expect(topResized[0]?.price).toBe('2340.00');
      } else {
        expect(topResized[0]?.price).toBe('2350.00');
        expect(topResized[1]?.price).toBe('2310.00');
      }

      // Drag handle 7 (right edge midpoint) -> changes right edge time only
      const rightResized = applyHandleDragToAnchors({
        toolType: 'rectangle',
        origAnchors: rect.anchors,
        handleIndex: 7,
        resolvedAnchor: { time_utc: newRightT, price: '2325.00' },
        metrics,
      });
      expect(rightResized[0]?.time_utc).toBe(leftT);
      expect(rightResized[1]?.time_utc).toBe(newRightT);
      expect(rightResized[0]?.price).toBe('2340.00');
      expect(rightResized[1]?.price).toBe('2310.00');
    }
  });
});

describe('DrawingStore undo/redo, copy/paste, sticky tool, read-only & batch flush', () => {
  it('supports create, sticky reset, undo/redo, copy/paste, readOnly block, and debounced batch flush', async () => {
    const batchMutateDrawings = vi.fn(async (payload) => {
      const upserted = (payload.ops ?? [])
        .filter((o: { op: string; create?: ChartDrawingSchema }) => o.op === 'upsert' && o.create)
        .map((o: { create: ChartDrawingSchema }, idx: number) => ({
          ...o.create,
          z_order: idx,
          schema_version: 1,
          created_at_utc: '2025-06-02T00:00:00.000Z',
          updated_at_utc: '2025-06-02T00:00:00.000Z',
        }));
      return { drawings: upserted, deleted_ids: [] };
    });
    const listDrawings = vi.fn(async () => ({ drawings: [], tool_defaults: {} }));
    const mockClient = {
      listDrawings,
      batchMutateDrawings,
    } as unknown as KandelaApiClient;

    const store = new DrawingStore(mockClient);
    await store.setScope({
      scopeType: 'explorer',
      sessionId: null,
      symbol: 'XAUUSD',
      readOnly: false,
    });

    store.setActiveTool('trendline', false);
    const created = store.createDrawing({
      toolType: 'trendline',
      anchors: [
        { time_utc: '2025-06-02T00:00:00.000Z', price: '2310.00' },
        { time_utc: '2025-06-02T00:10:00.000Z', price: '2320.00' },
      ],
    });
    expect(created).not.toBeNull();
    expect(store.getSnapshot().activeTool).toBe('cursor');
    expect(store.getSnapshot().drawings).toHaveLength(1);

    store.setActiveTool('horizontal_line', true);
    store.createDrawing({
      toolType: 'horizontal_line',
      anchors: [{ time_utc: '2025-06-02T00:15:00.000Z', price: '2330.00' }],
    });
    expect(store.getSnapshot().activeTool).toBe('horizontal_line');
    expect(store.getSnapshot().drawings).toHaveLength(2);

    if (!created) throw new Error('Expected created drawing');
    store.selectOnly(created.id);
    expect(store.copySelected()).toBe(1);
    const pasted = store.pasteClipboard(60, '0.01', 2);
    expect(pasted).toHaveLength(1);
    expect(store.getSnapshot().drawings).toHaveLength(3);

    expect(store.undo()).toBe(true);
    expect(store.getSnapshot().drawings).toHaveLength(2);
    expect(store.redo()).toBe(true);
    expect(store.getSnapshot().drawings).toHaveLength(3);

    await store.flush();
    expect(batchMutateDrawings).toHaveBeenCalledTimes(1);

    await store.setScope({
      scopeType: 'explorer',
      sessionId: null,
      symbol: 'XAUUSD',
      readOnly: true,
    });
    expect(
      store.createDrawing({
        toolType: 'horizontal_line',
        anchors: [{ time_utc: '2025-06-02T00:20:00.000Z', price: '2340.00' }],
      }),
    ).toBeNull();
    expect(store.undo()).toBe(false);
    store.destroy();
  });

  it('supports fast numeric drag math, no-op redundant selectOnly, and single-undo transient slider previews', async () => {
    const snapper = createFastPriceSnapper('0.01', 2);
    expect(snapper.snap(2315.426)).toEqual({ priceNum: 2315.43, priceStr: '2315.43' });

    const stretched = applyHandleDragNumeric({
      toolType: 'rectangle',
      origEpochs: [1748822400, 1748823000],
      origPrices: [2320, 2305],
      handleIndex: 2,
      targetTimeSec: 1748823600,
      targetPriceNum: 2301.25,
      origTopIs0: true,
      origLeftIs0: true,
    });
    expect(stretched.epochs).toEqual([1748822400, 1748823600]);
    expect(stretched.prices).toEqual([2320, 2301.25]);

    const batchMutateDrawings = vi.fn(async (payload) => {
      const upserted = (payload.ops ?? [])
        .filter((o: { op: string; create?: ChartDrawingSchema }) => o.op === 'upsert' && o.create)
        .map((o: { create: ChartDrawingSchema }, idx: number) => ({
          ...o.create,
          z_order: idx,
          schema_version: 1,
          created_at_utc: '2025-06-02T00:00:00.000Z',
          updated_at_utc: '2025-06-02T00:00:00.000Z',
        }));
      return { drawings: upserted, deleted_ids: [] };
    });
    const mockClient = {
      listDrawings: vi.fn(async () => ({ drawings: [], tool_defaults: {} })),
      batchMutateDrawings,
    } as unknown as KandelaApiClient;

    const store = new DrawingStore(mockClient);
    await store.setScope({
      scopeType: 'explorer',
      sessionId: null,
      symbol: 'XAUUSD',
      readOnly: false,
    });

    const rect = store.createDrawing({
      toolType: 'rectangle',
      anchors: [
        { time_utc: '2025-06-02T00:00:00.000Z', price: '2320.00' },
        { time_utc: '2025-06-02T00:10:00.000Z', price: '2305.00' },
      ],
    });
    if (!rect) throw new Error('Expected created rectangle');

    const listener = vi.fn();
    store.subscribe(listener);

    // Selecting the already-selected rectangle is a zero-emit no-op
    store.selectOnly(rect.id);
    expect(listener).not.toHaveBeenCalled();

    // Sliding Fill Opacity smoothly updates state without creating N undo entries, then commits 1 undo step
    store.beginInteractiveEdit();
    store.updateSelectedPropsTransient({ fillOpacity: 0.35 });
    store.updateSelectedPropsTransient({ fillOpacity: 0.55 });
    store.commitInteractiveEdit();
    expect(store.getSnapshot().drawings[0]?.props?.fillOpacity).toBe(0.55);

    expect(store.undo()).toBe(true);
    expect(store.getSnapshot().drawings[0]?.props?.fillOpacity).not.toBe(0.55);

    const drawingsBeforeFlush = store.getSnapshot().drawings;
    await store.flush();
    // Flush does not needlessly replace local drawing array refs when content already matches server
    expect(store.getSnapshot().drawings).toBe(drawingsBeforeFlush);
    store.destroy();
  });

  it('persists customizable drawing templates per tool, overwrites by name, deletes cleanly, and extracts style-only props', () => {
    window.localStorage?.removeItem(DRAWING_TEMPLATES_STORAGE_KEY);
    const starter = loadDrawingTemplates('rectangle');
    expect(starter.map((t) => t.name)).toEqual(['BUY', 'SELL']);

    const extracted = extractTemplateStyleProps('rectangle', {
      ...DEFAULT_BASE_DRAWING_PROPS,
      color: '#a855f7',
      fillColor: '#f59e0b',
      fillOpacity: 0.3,
      text: 'Do not copy note',
    });
    expect(extracted.color).toBe('#a855f7');
    expect(extracted.fillColor).toBe('#f59e0b');
    expect(extracted.text).toBeUndefined();

    const afterDemand = saveDrawingTemplate('rectangle', 'DEMAND', {
      ...DEFAULT_BASE_DRAWING_PROPS,
      color: '#38bdf8',
      fillColor: '#38bdf8',
      fillOpacity: 0.25,
      width: 3,
    });
    expect(afterDemand.some((t) => t.name === 'DEMAND' && t.props.width === 3)).toBe(true);

    // Case-insensitive update keeps single entry instead of duplicating
    const afterOverwrite = saveDrawingTemplate('rectangle', 'buy', {
      ...DEFAULT_BASE_DRAWING_PROPS,
      color: '#10b981',
      fillColor: '#10b981',
      fillOpacity: 0.28,
    });
    expect(afterOverwrite.filter((t) => t.name.toLowerCase() === 'buy')).toHaveLength(1);
    expect(afterOverwrite.find((t) => t.name.toLowerCase() === 'buy')?.props.color).toBe('#10b981');

    // Deleting every template writes [] and does not resurrect starters
    let cur = afterOverwrite;
    for (const tpl of afterOverwrite) {
      cur = deleteDrawingTemplate(tpl.id, 'rectangle');
    }
    expect(cur).toEqual([]);
    expect(loadDrawingTemplates('rectangle')).toEqual([]);
    window.localStorage?.removeItem(DRAWING_TEMPLATES_STORAGE_KEY);
  });

  it('paints hover, draft, and multi-frame drag previews onto transient canvas without triggering LWC full-chart repaints', () => {
    const primitive = new DrawingOverlayPrimitive();
    const requestUpdate = vi.fn();
    const fakeChart = {
      timeScale: () => ({
        options: () => ({ barSpacing: 15 }),
        timeToCoordinate: (t: number) => ((t - 1748822400) / 60) * 15 + 100,
        coordinateToTime: (x: number) => 1748822400 + Math.round((x - 100) / 15) * 60,
        logicalToCoordinate: (idx: number) => idx * 15 + 100,
        coordinateToLogical: (x: number) => (x - 100) / 15,
      }),
    };
    const fakeSeries = {
      priceToCoordinate: (p: number) => (2350 - p) * 4,
      coordinateToPrice: (y: number) => 2350 - y * 0.25,
    };
    primitive.attached({
      chart: fakeChart as never,
      series: fakeSeries as never,
      requestUpdate,
      horzScaleBehavior: {} as never,
    });

    const createCtx = () =>
      ({
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        fill: vi.fn(),
        arc: vi.fn(),
        quadraticCurveTo: vi.fn(),
        closePath: vi.fn(),
        setLineDash: vi.fn(),
        fillText: vi.fn(),
        measureText: () => ({ width: 42 }),
        textBaseline: 'middle',
        font: '',
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
      }) as unknown as CanvasRenderingContext2D;

    const mainCtx = createCtx();
    const transientCtx = createCtx();
    const transientCanvas = {
      width: 0,
      height: 0,
      style: { width: '', height: '' },
      getContext: () => transientCtx,
    } as unknown as HTMLCanvasElement;
    primitive.setTransientCanvas(transientCanvas);

    const bars = makeContinuousBars(1748822400, 15, 60);
    const rectDrawing: ChartDrawingSchema = {
      id: 'rect-fast-1',
      schema_version: 1,
      scope_type: 'explorer',
      session_id: null,
      symbol: 'XAUUSD',
      tool_type: 'rectangle',
      name: 'Fast Rect',
      anchors: [
        { time_utc: epochSecToIsoUtc(1748822400), price: '2320.00' },
        { time_utc: epochSecToIsoUtc(1748822700), price: '2305.00' },
      ],
      props: { ...DEFAULT_BASE_DRAWING_PROPS },
      visible_timeframes: [],
      z_order: 0,
      locked: false,
      hidden: false,
      created_at_utc: '2025-06-02T00:00:00Z',
      updated_at_utc: '2025-06-02T00:00:00Z',
    };

    primitive.setSnapshot({
      drawings: [rectDrawing],
      selectedIds: new Set(),
      hoveredDrawingId: null,
      hoveredHandleIndex: null,
      activeDraft: null,
      activeMeasureResult: null,
      magnetPreviewPoint: null,
      currentTimeframe: '1m',
      bars,
      timeframeSeconds: 60,
      digits: 2,
      pipSize: '0.1',
      tickSize: '0.01',
      theme: 'dark',
      readOnly: false,
    });

    // Simulate initial LWC paint sizing transient canvas
    const drawWithTarget = (ctx: CanvasRenderingContext2D) => {
      const renderer = primitive.getRenderer();
      renderer?.draw({
        useBitmapCoordinateSpace: (
          fn: (scope: {
            context: CanvasRenderingContext2D;
            mediaSize: { width: number; height: number };
            bitmapSize: { width: number; height: number };
            horizontalPixelRatio: number;
            verticalPixelRatio: number;
          }) => void,
        ) =>
          fn({
            context: ctx,
            mediaSize: { width: 800, height: 480 },
            bitmapSize: { width: 800, height: 480 },
            horizontalPixelRatio: 1,
            verticalPixelRatio: 1,
          }),
        useMediaCoordinateSpace: vi.fn(),
      } as never);
    };
    drawWithTarget(mainCtx);
    requestUpdate.mockClear();

    // Hover updates transient canvas ONLY -> zero LWC chart repaints
    primitive.setTransientHover(rectDrawing.id, null);
    primitive.setTransientHover(null, null);
    expect(requestUpdate).not.toHaveBeenCalled();

    // Draft preview updates transient canvas ONLY -> zero LWC chart repaints
    primitive.setTransientDraft({
      toolType: 'rectangle',
      anchors: [{ time_utc: epochSecToIsoUtc(1748822460), price: '2318.00' }],
      previewAnchor: { time_utc: epochSecToIsoUtc(1748822640), price: '2310.00' },
    });
    expect(requestUpdate).not.toHaveBeenCalled();
    primitive.clearTransientInteraction();

    // Frame 1 of drag requests 1 LWC paint to hide static box; simulate that LWC frame executing
    primitive.setTransientDragFast(rectDrawing.id, [1748822460, 1748822760], [2320, 2305]);
    expect(requestUpdate).toHaveBeenCalledTimes(1);
    drawWithTarget(mainCtx);
    requestUpdate.mockClear();

    // Subsequent drag frames stay strictly on transient canvas -> ZERO LWC repaints
    primitive.setTransientDragFast(rectDrawing.id, [1748822520, 1748822820], [2321, 2306]);
    primitive.setTransientDragFast(rectDrawing.id, [1748822580, 1748822880], [2322, 2307]);
    expect(requestUpdate).not.toHaveBeenCalled();
  });
});
