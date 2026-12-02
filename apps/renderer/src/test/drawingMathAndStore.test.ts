import { describe, expect, it, vi } from 'vitest';
import type { ChartDrawingSchema } from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import type { ChartBar } from '../chart/types';
import {
  applyHandleDragToAnchors,
  applyMagnetSnap,
  computeFibExtensionLevels,
  computeFibRetracementLevels,
  computeMeasureMetrics,
  epochSecToIsoUtc,
  getDrawingHandlePoints,
  hitTestDrawings,
  shiftDrawingByScreenDelta,
  timeSecToX,
  xToTimeSec,
} from '../drawings/drawingMath';
import { DrawingStore } from '../drawings/drawingStore';
import {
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
    } as unknown as AstraApiClient;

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
});
