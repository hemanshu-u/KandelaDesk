import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AccountStateSchema,
  ChartDrawingSchema,
  ChartIndicatorSchema,
  DailyCandleAnchor,
  DrawingListResponse,
  IndicatorComputeItem,
  IndicatorComputeRequest,
  IndicatorComputeResponse,
  IndicatorCreateRequest,
  IndicatorDefinitionSchema,
  IndicatorUpdateRequest,
  SessionOpenResponse,
  SessionRecord,
  TradingQuoteResponse,
  TradingStateResponse,
  WsEnvelope,
} from '@kandeladesk/shared-types';
import {
  HistogramSeries,
  type IChartApiBase,
  type ISeriesApi,
  type ISeriesPrimitive,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KandelaApiClient } from '../api/client';
import { ChartPage } from '../pages/ChartPage';
import { findHotkeyConflict, resolveTradingHotkeys } from '../trading/hotkeys';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

const mockIndChart = vi.hoisted(() => ({
  addedSeries: [] as Array<{
    type: unknown;
    paneIndex: number;
    options: Record<string, unknown>;
    setData: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    applyOptions: ReturnType<typeof vi.fn>;
    createPriceLine: ReturnType<typeof vi.fn>;
  }>,
  removeSeriesCount: 0,
  removePaneCalls: [] as number[],
  crosshairListeners: [] as Array<(p: { time?: number }) => void>,
  setHeightCalls: [] as Array<{ paneIdx: number; height: number }>,
}));

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: () => ({
      applyOptions: vi.fn(),
      addSeries: (def: unknown, opts: Record<string, unknown> = {}, paneIndex = 0) => {
        const entry = {
          type: def,
          paneIndex,
          options: opts,
          setData: vi.fn(),
          update: vi.fn(),
          applyOptions: vi.fn(),
          createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
          priceToCoordinate: (p: number) => (2350 - p) * 4,
          coordinateToPrice: (y: number) => 2350 - y * 0.25,
          attachPrimitive: (prim: ISeriesPrimitive<Time>) => {
            prim.attached?.({
              chart: {
                applyOptions: vi.fn(),
                priceScale: () => ({
                  getVisibleRange: () => ({ from: 2290, to: 2360 }),
                  setVisibleRange: vi.fn(),
                  applyOptions: vi.fn(),
                }),
                timeScale: () => ({
                  options: () => ({ barSpacing: 15 }),
                  timeToCoordinate: (t: number) => ((t - 1748822400) / 60) * 15 + 100,
                  coordinateToTime: (x: number) => 1748822400 + Math.round((x - 100) / 15) * 60,
                  logicalToCoordinate: (idx: number) => idx * 15 + 100,
                  coordinateToLogical: (x: number) => (x - 100) / 15,
                }),
              } as unknown as IChartApiBase<Time>,
              series: {
                priceToCoordinate: (p: number) => (2350 - p) * 4,
                coordinateToPrice: (y: number) => 2350 - y * 0.25,
              } as unknown as ISeriesApi<SeriesType, Time>,
              requestUpdate: vi.fn(),
              horzScaleBehavior: {} as never,
            });
          },
        };
        mockIndChart.addedSeries.push(entry);
        return entry;
      },
      removeSeries: () => {
        mockIndChart.removeSeriesCount += 1;
      },
      removePane: (idx: number) => {
        mockIndChart.removePaneCalls.push(idx);
      },
      panes: () =>
        [0, 1, 2, 3].map((idx) => ({
          getHeight: () => (idx === 0 ? 320 : 96),
          setHeight: (h: number) => {
            mockIndChart.setHeightCalls.push({ paneIdx: idx, height: h });
          },
          getSeries: () => [],
        })),
      priceScale: () => ({
        applyOptions: vi.fn(),
        getVisibleRange: () => ({ from: 2290, to: 2360 }),
        setVisibleRange: vi.fn(),
      }),
      timeScale: () => ({
        options: () => ({ barSpacing: 15 }),
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        getVisibleLogicalRange: () => ({ from: 0, to: 30 }),
        getVisibleRange: () => ({ from: 1748822400, to: 1748824200 }),
        timeToCoordinate: (t: number) => ((t - 1748822400) / 60) * 15 + 100,
        coordinateToTime: (x: number) => 1748822400 + Math.round((x - 100) / 15) * 60,
        logicalToCoordinate: (idx: number) => idx * 15 + 100,
        coordinateToLogical: (x: number) => (x - 100) / 15,
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
      }),
      subscribeCrosshairMove: (fn: (p: { time?: number }) => void) => {
        mockIndChart.crosshairListeners.push(fn);
      },
      unsubscribeCrosshairMove: vi.fn(),
      subscribeClick: vi.fn(),
      unsubscribeClick: vi.fn(),
      remove: vi.fn(),
    }),
  };
});

const ANCHOR: DailyCandleAnchor = { tz: 'America/New_York', time: '17:00' };

const CATALOG: IndicatorDefinitionSchema[] = [
  {
    indicator_type: 'volume',
    name: 'Volume',
    short_name: 'Vol',
    category: 'volume',
    description: 'Directional volume bars with optional SMA.',
    placement: 'pane',
    params_schema: [
      { name: 'show_ma', label: 'Volume MA', kind: 'bool', default: false, group: 'inputs' },
      { name: 'ma_length', label: 'MA Length', kind: 'int', default: 20, group: 'inputs', min_val: 2, max_val: 200, step: 1 },
      { name: 'up_color', label: 'Up Color', kind: 'color', default: '#22c55e', group: 'style' },
      { name: 'down_color', label: 'Down Color', kind: 'color', default: '#ef4444', group: 'style' },
      { name: 'ma_color', label: 'MA Line Color', kind: 'color', default: '#f59e0b', group: 'style' },
      { name: 'opacity', label: 'Bar Opacity', kind: 'float', default: 0.65, group: 'style', min_val: 0.1, max_val: 1, step: 0.05 },
    ],
    outputs_schema: [
      { key: 'volume', label: 'Volume', series_type: 'histogram', default_color: '#22c55e', line_width: 1, pane_height_default: 84 },
      { key: 'volume_ma', label: 'Volume MA', series_type: 'line', default_color: '#f59e0b', line_width: 2, pane_height_default: 84 },
    ],
    guide_lines: [],
    price_scale_min: null,
    price_scale_max: null,
  },
  {
    indicator_type: 'ema',
    name: 'Exponential Moving Average',
    short_name: 'EMA',
    category: 'trend',
    description: 'Exponential Moving Average overlaid on candles.',
    placement: 'overlay',
    params_schema: [
      { name: 'length', label: 'Length', kind: 'int', default: 20, group: 'inputs', min_val: 1, max_val: 500, step: 1 },
      { name: 'source', label: 'Source', kind: 'source', default: 'close', group: 'inputs', options: ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] },
      { name: 'color', label: 'Color', kind: 'color', default: '#38bdf8', group: 'style' },
      { name: 'line_width', label: 'Line Width', kind: 'int', default: 2, group: 'style', min_val: 1, max_val: 4, step: 1 },
    ],
    outputs_schema: [
      { key: 'ema', label: 'EMA', series_type: 'line', default_color: '#38bdf8', line_width: 2, pane_height_default: 96 },
    ],
    guide_lines: [],
    price_scale_min: null,
    price_scale_max: null,
  },
  {
    indicator_type: 'rsi',
    name: 'Relative Strength Index',
    short_name: 'RSI',
    category: 'momentum',
    description: 'Wilder RSI oscillator with 70/50/30 guide lines.',
    placement: 'pane',
    params_schema: [
      { name: 'length', label: 'Length', kind: 'int', default: 14, group: 'inputs', min_val: 2, max_val: 200, step: 1 },
      { name: 'source', label: 'Source', kind: 'source', default: 'close', group: 'inputs', options: ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] },
      { name: 'show_ma', label: 'Show RSI MA', kind: 'bool', default: false, group: 'inputs' },
      { name: 'ma_length', label: 'MA Length', kind: 'int', default: 14, group: 'inputs', min_val: 2, max_val: 200, step: 1 },
      { name: 'color', label: 'RSI Color', kind: 'color', default: '#a855f7', group: 'style' },
      { name: 'line_width', label: 'Line Width', kind: 'int', default: 2, group: 'style', min_val: 1, max_val: 4, step: 1 },
    ],
    outputs_schema: [
      { key: 'rsi', label: 'RSI', series_type: 'line', default_color: '#a855f7', line_width: 2, pane_height_default: 110 },
      { key: 'rsi_ma', label: 'RSI MA', series_type: 'line', default_color: '#f59e0b', line_width: 1, pane_height_default: 110 },
    ],
    guide_lines: [
      { value: 70, label: 'OB', color: '#ef4444', dashed: true, param_key: 'overbought' },
      { value: 50, label: 'Mid', color: '#64748b', dashed: true, param_key: null },
      { value: 30, label: 'OS', color: '#22c55e', dashed: true, param_key: 'oversold' },
    ],
    price_scale_min: 0,
    price_scale_max: 100,
  },
];

function formatInstanceName(type: string, params: Record<string, unknown>): string {
  if (type === 'volume') return params.show_ma ? `Volume (${String(params.ma_length ?? 20)})` : 'Volume';
  if (type === 'ema') return `EMA ${String(params.length ?? 20)} ${String(params.source ?? 'close')}`;
  if (type === 'rsi') return `RSI ${String(params.length ?? 14)} ${String(params.source ?? 'close')}`;
  return type;
}

function makeSampleCandles() {
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const v: Array<number | null> = [];
  const spread: Array<number | null> = [];
  const smax: Array<number | null> = [];
  const partial: boolean[] = [];
  const mismatch: boolean[] = [];
  const nres: string[] = [];

  for (let i = 0; i < 30; i += 1) {
    t.push(1748822400 + i * 60);
    const op = 2300 + i * 0.5;
    o.push(op);
    h.push(op + 2);
    l.push(op - 1.5);
    c.push(op + 1);
    v.push(100 + i * 10);
    spread.push(0.2);
    smax.push(0.25);
    partial.push(false);
    mismatch.push(false);
    nres.push('1m');
  }
  return {
    symbol: 'XAUUSD',
    timeframe: '1m',
    anchor: ANCHOR,
    data_version: 1,
    count: t.length,
    time: t,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: v,
    spread,
    spread_max: smax,
    partial,
    anchor_mismatch: mismatch,
    forming: t.map(() => false),
    native_resolution: nres,
    has_more_left: false,
    unavailable_ranges: [],
    native_resolution_by_range: [],
  };
}

function makeAccount(): AccountStateSchema {
  return {
    currency: 'USD',
    balance: '10000.00',
    equity: '10000.00',
    floating_pnl: '0.00',
    used_margin: '0.00',
    free_margin: '10000.00',
    margin_level: null,
    leverage: 100,
    mode: 'hedging',
    label: '',
    ambiguous_fills: 0,
    updated_at_utc: '2025-06-02T00:30:00Z',
    commission_total: '0.00',
    swap_total: '0.00',
    spread_cost_total: '0.00',
    slippage_cost_total: '0.00',
    gross_realized_pnl: '0.00',
    net_realized_pnl: '0.00',
    realized_pnl: '0.00',
    margin_call_active: false,
    risk_locked: false,
    risk_lock_reason: null,
    challenge_status: 'active',
    challenge_reason: null,
  };
}

function makeQuote(): TradingQuoteResponse {
  return {
    symbol: 'XAUUSD',
    time_utc: '2025-06-02T00:30:00Z',
    bid: '2315.00',
    ask: '2315.20',
    spread_price: '0.20',
    spread_pips: '20.0',
    pip_value_per_lot: '1.00',
    contract_size: '100',
    digits: 2,
    pip_size: '0.1',
    tick_size: '0.01',
    tick_value: '1.00',
    lot_min: '0.01',
    lot_max: '100.00',
    lot_step: '0.01',
    base_currency: 'XAU',
    quote_currency: 'USD',
    margin_currency: 'USD',
  };
}

function makeSessionOpen(readOnly = false): SessionOpenResponse {
  const session: SessionRecord = {
    id: 'sess-ind-1',
    name: 'Indicators Session',
    strategy_name: 'TrendFollow',
    notes: '',
    tags: [],
    symbol: 'XAUUSD',
    timeframe_last_used: '1m',
    date_range_start_utc: '2025-06-02T00:00:00Z',
    date_range_end_utc: '2025-06-02T05:00:00Z',
    replay_start_utc: '2025-06-02T00:30:00Z',
    status: readOnly ? 'ended' : 'active',
    pre_archive_status: null,
    end_reason: readOnly ? 'manual' : null,
    account_config: { starting_balance: '10000.00', currency: 'USD', leverage: 100, mode: 'hedging' },
    cost_config: {},
    risk_config: {},
    challenge_config: {},
    conversion_rates: {},
    schema_version: 1,
    data_version: 1,
    created_at_utc: '2025-06-02T00:00:00Z',
    updated_at_utc: '2025-06-02T00:00:00Z',
    last_opened_at_utc: '2025-06-02T00:00:00Z',
    ended_at_utc: readOnly ? '2025-06-02T05:00:00Z' : null,
  };
  const trading_state: TradingStateResponse = {
    runtime_id: 'rt-ind-1',
    replay_id: 'rep-ind-1',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: readOnly ? 'finished' : 'active',
    bound_data_version: 1,
    runtime_seq: 1,
    replay_seq: 1,
    cursor_utc: '2025-06-02T00:30:00Z',
    replay_time_utc: '2025-06-02T00:30:00Z',
    account: makeAccount(),
    rules: {
      account_mode: 'hedging',
      currency: 'USD',
      leverage: 100,
      starting_balance: '10000.00',
      margin_call_enabled: true,
      margin_call_level: '1.20',
      stop_out_enabled: true,
      stop_out_level: '0.50',
      stop_out_order: 'largest_loss_first',
    },
    open_positions: [],
    pending_orders: [],
    checkpoint_count: 1,
    journal_count: 0,
  };
  return {
    session,
    read_only: readOnly,
    saved_at_utc: '2025-06-02T00:30:00Z',
    state_version: 1,
    warnings: [],
    chart_state: { timeframe: '1m', scale_mode: 'normal', ticket_prefs: {} },
    replay_state: {
      state: {
        replay_id: 'rep-ind-1',
        symbol: 'XAUUSD',
        status: readOnly ? 'ended' : 'paused',
        cursor_utc: '2025-06-02T00:30:00Z',
        replay_time_utc: '2025-06-02T00:30:00Z',
        viewed_timeframe: '1m',
        native_resolution_at_cursor: '1m',
        speed: 1,
        speed_mode: 'bars_per_sec',
        step_unit: 'native',
        data_version: 1,
        seq: 1,
        range_start_utc: '2025-06-02T00:00:00Z',
        range_end_utc: '2025-06-02T05:00:00Z',
        range_end_close_utc: '2025-06-02T05:01:00Z',
        last_bar: null,
      },
      tail_candle: null,
      available_timeframes: ['1m', '5m', '15m', '1H', '1D'],
    },
    trading_state,
  };
}

function makeMockApiClient(initialInstances?: ChartIndicatorSchema[]) {
  const defaultVol: ChartIndicatorSchema = {
    id: 'ind-vol-1',
    schema_version: 1,
    scope_type: 'session',
    session_id: 'sess-ind-1',
    symbol: 'XAUUSD',
    indicator_type: 'volume',
    name: 'Volume',
    params: { show_ma: false, ma_length: 20 },
    styles: { up_color: '#22c55e', down_color: '#ef4444', ma_color: '#f59e0b', opacity: 0.65 },
    visible: true,
    z_order: 0,
    created_at_utc: '2025-06-02T00:00:00Z',
    updated_at_utc: '2025-06-02T00:00:00Z',
  };
  let dbInstances: ChartIndicatorSchema[] = initialInstances ? [...initialInstances] : [defaultVol];
  let seqId = 2;
  const candles = makeSampleCandles();

  const buildComputeItem = (inst: ChartIndicatorSchema): IndicatorComputeItem => {
    const def = CATALOG.find((d) => d.indicator_type === inst.indicator_type) ?? CATALOG[0];
    if (!def) throw new Error('Missing indicator definition in catalog');
    const len = candles.time.length;
    if (inst.indicator_type === 'volume') {
      const vals = candles.volume.map((x) => x ?? 0);
      return {
        instance: inst,
        definition: def,
        series: {
          values: { volume: vals, volume_ma: vals.map((x) => x * 0.9) },
          colors: { volume: vals.map(() => 'rgba(34, 197, 94, 0.65)') },
          display_label: inst.name,
          latest_values: { volume: vals[len - 1] ?? null, volume_ma: (vals[len - 1] ?? 0) * 0.9 },
        },
      };
    }
    if (inst.indicator_type === 'rsi') {
      const vals = candles.time.map((_, idx) => (idx < 3 ? null : 50 + idx * 0.5));
      return {
        instance: inst,
        definition: def,
        series: {
          values: { rsi: vals, rsi_ma: vals.map((x) => (x === null ? null : x - 2)) },
          colors: {},
          display_label: inst.name,
          latest_values: { rsi: vals[len - 1] ?? null, rsi_ma: (vals[len - 1] ?? 50) - 2 },
        },
      };
    }
    const offset = Number(inst.params?.length ?? 20) * 0.1;
    const vals = candles.time.map((_, idx) => (idx < 2 ? null : 2300 + idx * 0.4 + offset));
    return {
      instance: inst,
      definition: def,
      series: {
        values: { ema: vals },
        colors: {},
        display_label: inst.name,
        latest_values: { ema: vals[len - 1] ?? null },
      },
    };
  };

  const emptyDrawings: DrawingListResponse = {
    drawings: [] as ChartDrawingSchema[],
    tool_defaults: {},
  };

  const client = {
    listInstruments: vi.fn(async () => ({
      instruments: [
        {
          instrument: {
            symbol: 'XAUUSD',
            display_name: 'Gold vs US Dollar',
            asset_class: 'commodity',
            base_currency: 'XAU',
            quote_currency: 'USD',
            digits: 2,
            tick_size: '0.01',
            pip_size: '0.1',
            contract_size: '100',
            lot_min: '0.01',
            lot_max: '100.00',
            lot_step: '0.01',
            margin_mode: 'cfd_leverage',
            margin_currency: 'USD',
            custom: false,
          },
          last_imported_at_utc: null,
        },
      ],
    })),
    listLibrary: vi.fn(async () => ({
      symbols: [
        {
          symbol: 'XAUUSD',
          source_count: 1,
          segment_count: 1,
          min_time_utc: '2025-06-02T00:00:00Z',
          max_time_utc: '2025-06-02T05:00:00Z',
          native_resolutions: ['1m'],
        },
      ],
    })),
    getChartSymbolPrefs: vi.fn(async () => ({
      symbol: 'XAUUSD',
      timeframe: '1m',
      scale_mode: 'normal',
      invert_scale: false,
      visible_from_utc: null,
      visible_to_utc: null,
    })),
    getChartCoverage: vi.fn(async () => ({
      symbol: 'XAUUSD',
      data_version: 1,
      anchor: ANCHOR,
      timeframes: [],
    })),
    getChartRange: vi.fn(async () => ({
      symbol: 'XAUUSD',
      first_bar_utc: '2025-06-02T00:00:00Z',
      last_bar_utc: '2025-06-02T05:00:00Z',
      native_resolutions: ['1m'],
      data_version: 1,
    })),
    getChartCandles: vi.fn(async () => candles),
    setChartSymbolPrefs: vi.fn(async () => ({})),
    getReplayState: vi.fn(async () => ({ active: false, state: null, last_position: null })),
    getLastReplayPosition: vi.fn(async () => ({ symbol: 'XAUUSD', position: null })),
    getTradingHistory: vi.fn(async () => ({
      closed_positions: [],
      orders: [],
      totals: {
        net_pnl: '0.00',
        commission: '0.00',
        swap: '0.00',
        win_count: 0,
        loss_count: 0,
        breakeven_count: 0,
        total_trades: 0,
      },
      total_closed_count: 0,
    })),
    getTradingEquity: vi.fn(async () => ({ equity_curve: [] })),
    getTradingEvents: vi.fn(async () => ({ events: [] })),
    getTradingQuote: vi.fn(async () => makeQuote()),
    previewTradingOrder: vi.fn(async () => ({})),
    updateSessionChartState: vi.fn(async () => ({})),
    listDrawings: vi.fn(async () => emptyDrawings),
    getIndicatorCatalog: vi.fn(async () => ({ indicators: CATALOG })),
    listIndicators: vi.fn(async () => ({ instances: dbInstances })),
    createIndicator: vi.fn(async (payload: IndicatorCreateRequest): Promise<ChartIndicatorSchema> => {
      const def = CATALOG.find((d) => d.indicator_type === payload.indicator_type);
      if (!def) throw new Error(`Unknown indicator ${payload.indicator_type}`);
      const params: Record<string, unknown> = {};
      const styles: Record<string, unknown> = {};
      for (const spec of def.params_schema ?? []) {
        if (spec.group === 'style') {
          styles[spec.name] = payload.styles?.[spec.name] ?? spec.default;
        } else {
          params[spec.name] = payload.params?.[spec.name] ?? spec.default;
        }
      }
      const created: ChartIndicatorSchema = {
        id: `ind-${++seqId}`,
        schema_version: 1,
        scope_type: payload.scope_type,
        session_id: payload.session_id ?? null,
        symbol: payload.symbol,
        indicator_type: payload.indicator_type,
        name: formatInstanceName(payload.indicator_type, params),
        params,
        styles,
        visible: payload.visible ?? true,
        z_order: dbInstances.length,
        created_at_utc: '2025-06-02T00:00:00Z',
        updated_at_utc: `2025-06-02T00:00:${String(seqId).padStart(2, '0')}Z`,
      };
      dbInstances = [...dbInstances, created];
      return created;
    }),
    updateIndicator: vi.fn(
      async (id: string, patch: IndicatorUpdateRequest): Promise<ChartIndicatorSchema> => {
        dbInstances = dbInstances.map((item) => {
          if (item.id !== id) return item;
          const nextParams = patch.params ? { ...(item.params ?? {}), ...patch.params } : { ...(item.params ?? {}) };
          const nextStyles = patch.styles ? { ...(item.styles ?? {}), ...patch.styles } : { ...(item.styles ?? {}) };
          return {
            ...item,
            params: nextParams,
            styles: nextStyles,
            visible: patch.visible !== undefined && patch.visible !== null ? patch.visible : item.visible,
            name: patch.name?.trim() ? patch.name : formatInstanceName(item.indicator_type, nextParams),
            updated_at_utc: new Date().toISOString(),
          };
        });
        const found = dbInstances.find((i) => i.id === id);
        if (!found) throw new Error(`Missing updated instance ${id}`);
        return found;
      },
    ),
    deleteIndicator: vi.fn(async (id: string) => {
      dbInstances = dbInstances.filter((i) => i.id !== id);
      return { id, deleted: true };
    }),
    computeIndicators: vi.fn(
      async (_req: IndicatorComputeRequest): Promise<IndicatorComputeResponse> => ({
        symbol: 'XAUUSD',
        timeframe: '1m',
        data_version: 1,
        time: [...candles.time],
        items: dbInstances.filter((i) => i.visible).map(buildComputeItem),
      }),
    ),
  };

  return { client: client as unknown as KandelaApiClient, mock: client };
}

afterEach(() => {
  mockIndChart.addedSeries.length = 0;
  mockIndChart.crosshairListeners.length = 0;
  mockIndChart.setHeightCalls.length = 0;
  mockIndChart.removeSeriesCount = 0;
  mockIndChart.removePaneCalls.length = 0;
  vi.restoreAllMocks();
});

describe('Phase 8 Indicators Picker, Settings, Multi-Pane & Streaming UI', () => {
  it('supports catalog add (EMA, multiple EMAs, RSI guides), settings edit, eye toggle, remove, crosshair readout & Alt+I hotkey', async () => {
    const { client, mock } = makeMockApiClient();
    let wsListener: ((env: WsEnvelope) => void) | null = null;

    render(
      <ChartPage
        apiClient={client}
        initialSessionOpenData={makeSessionOpen(false)}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onSubscribeWs={(cb) => {
          wsListener = cb;
          return () => {
            wsListener = null;
          };
        }}
        onChangeAnchor={async () => {}}
        onChangeDisplayTimezone={() => {}}
        onToggleUtc={() => {}}
        onToggleTheme={() => {}}
      />,
    );

    // 1. Default auto-seeded Volume renders in its sub-pane and shows pane legend
    await waitFor(() => {
      expect(mock.computeIndicators).toHaveBeenCalled();
      expect(screen.getByText('Volume')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Indicators' })).toHaveTextContent('Indicators (1)');

    // 2. Open Indicators Modal via Alt+I shortcut
    fireEvent.keyDown(window, { key: 'i', altKey: true });
    const modal = await screen.findByRole('dialog', { name: 'Indicators' });
    expect(within(modal).getByText('Exponential Moving Average')).toBeInTheDocument();
    expect(within(modal).getByText('Relative Strength Index')).toBeInTheDocument();

    // Alt+I ignored inside search input
    const searchInput = within(modal).getByLabelText('Search indicators');
    fireEvent.keyDown(searchInput, { key: 'i', altKey: true });
    expect(screen.getByRole('dialog', { name: 'Indicators' })).toBeInTheDocument();

    // Category filter works cleanly
    fireEvent.click(within(modal).getByRole('tab', { name: 'Momentum' }));
    expect(within(modal).getByText('Relative Strength Index')).toBeInTheDocument();
    expect(within(modal).queryByText('Exponential Moving Average')).not.toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('tab', { name: 'All' }));

    // 3. Add two EMAs and RSI
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Exponential Moving Average' }));
    await waitFor(() => expect(within(modal).getByText('1 on chart')).toBeInTheDocument());

    fireEvent.click(within(modal).getByRole('button', { name: 'Add Exponential Moving Average' }));
    await waitFor(() => expect(within(modal).getByText('2 on chart')).toBeInTheDocument());

    fireEvent.click(within(modal).getByRole('button', { name: 'Add Relative Strength Index' }));
    await waitFor(() => expect(mock.createIndicator).toHaveBeenCalledTimes(3));

    // Close picker via Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Indicators' })).not.toBeInTheDocument();

    // Verify RSI created 70/50/30 guide lines on its sub-pane series
    await waitFor(() => {
      const rsiSeries = mockIndChart.addedSeries.find(
        (s) => s.paneIndex >= 2 && s.createPriceLine.mock.calls.length === 3,
      );
      expect(rsiSeries).toBeDefined();
    });

    // 4. Open Settings for first EMA, change length to 50 and color, then Apply
    const settingsBtns = screen.getAllByRole('button', { name: 'Settings for EMA 20 close' });
    const firstSettingsBtn = settingsBtns[0];
    if (!firstSettingsBtn) throw new Error('Expected EMA 20 settings button');
    fireEvent.click(firstSettingsBtn);
    const settingsDialog = await screen.findByRole('dialog', { name: 'Indicator Settings: EMA 20 close' });
    const lengthInput = within(settingsDialog).getByLabelText('Length') as HTMLInputElement;
    fireEvent.change(lengthInput, { target: { value: '50' } });
    fireEvent.click(within(settingsDialog).getByRole('tab', { name: 'Style' }));
    fireEvent.click(within(settingsDialog).getByRole('button', { name: 'Select color #ec4899' }));
    fireEvent.click(within(settingsDialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(mock.updateIndicator).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          params: expect.objectContaining({ length: 50 }),
          styles: expect.objectContaining({ color: '#ec4899' }),
        }),
      );
      expect(screen.getByText('EMA 50 close')).toBeInTheDocument();
    });

    // 5. Crosshair hover updates legend readout dynamically to hovered historical bar
    const prevComputeCount = mock.computeIndicators.mock.calls.length;
    await act(async () => {
      for (const cb of mockIndChart.crosshairListeners) {
        cb({ time: 1748822400 + 5 * 60 });
      }
    });
    expect(screen.getByText('52.50')).toBeInTheDocument(); // RSI idx 5 = 50 + 5 * 0.5 = 52.50

    // 6. Live O(1) replay.tick indicator_updates updates series cleanly WITHOUT calling /compute again
    const latestTs = 1748822400 + 30 * 60;
    await act(async () => {
      wsListener?.({
        type: 'replay.tick',
        channel: 'replay.tick',
        ts: Date.now(),
        payload: {
          seq: 2,
          state: {
            replay_id: 'rep-ind-1',
            symbol: 'XAUUSD',
            status: 'playing',
            cursor_utc: '2025-06-02T00:31:00Z',
            replay_time_utc: '2025-06-02T00:31:00Z',
            viewed_timeframe: '1m',
            native_resolution_at_cursor: '1m',
            speed: 60,
            speed_mode: 'bars_per_sec',
            step_unit: 'native',
            data_version: 1,
            seq: 2,
            range_start_utc: '2025-06-02T00:00:00Z',
            range_end_utc: '2025-06-02T05:00:00Z',
            range_end_close_utc: '2025-06-02T05:01:00Z',
            last_bar: null,
          },
          revealed_bars: [],
          tail_candle: {
            time_utc: '2025-06-02T00:30:00Z',
            open: 2315,
            high: 2317,
            low: 2314,
            close: 2316.5,
            volume: 250,
            spread: 0.2,
            spread_max: 0.25,
            native_resolution: '1m',
            partial: false,
            anchor_mismatch: false,
            forming: false,
          },
          available_timeframes: ['1m', '5m', '15m', '1H', '1D'],
          indicator_updates: [
            {
              indicator_id: 'ind-vol-1',
              time: latestTs,
              values: { volume: 250 },
              colors: { volume: 'rgba(34, 197, 94, 0.65)' },
            },
          ],
        },
      });
    });
    expect(mock.computeIndicators.mock.calls.length).toBe(prevComputeCount);
    const updatedVolSeries = mockIndChart.addedSeries.filter((s) => s.update.mock.calls.length > 0);
    expect(updatedVolSeries.length).toBeGreaterThanOrEqual(1);

    // 7. Toggle hide + remove indicator
    fireEvent.click(screen.getByRole('button', { name: 'Hide Volume' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Show Volume' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove RSI 14 close' }));
    await waitFor(() => {
      expect(mock.deleteIndicator).toHaveBeenCalled();
      expect(screen.queryByText('RSI 14 close')).not.toBeInTheDocument();
    });
  });

  it('enforces read-only ended sessions and hotkey non-collision with Alt+I', async () => {
    const presetVol: ChartIndicatorSchema = {
      id: 'ind-ro-1',
      schema_version: 1,
      scope_type: 'session',
      session_id: 'sess-ind-1',
      symbol: 'XAUUSD',
      indicator_type: 'ema',
      name: 'EMA 20 close',
      params: { length: 20, source: 'close' },
      styles: { color: '#38bdf8', line_width: 2 },
      visible: true,
      z_order: 0,
      created_at_utc: '2025-06-02T00:00:00Z',
      updated_at_utc: '2025-06-02T00:00:00Z',
    };
    const { client } = makeMockApiClient([presetVol]);

    render(
      <ChartPage
        apiClient={client}
        initialSessionOpenData={makeSessionOpen(true)}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="light"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onChangeAnchor={async () => {}}
        onChangeDisplayTimezone={() => {}}
        onToggleUtc={() => {}}
        onToggleTheme={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('EMA 20 close')).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Hide EMA 20 close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Settings for EMA 20 close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove EMA 20 close' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Indicators' }));
    const modal = await screen.findByRole('dialog', { name: 'Indicators' });
    expect(within(modal).getByText(/read-only/i)).toBeInTheDocument();
    expect(within(modal).getByRole('button', { name: 'Add Exponential Moving Average' })).toBeDisabled();

    // Hotkey conflict detection catches Alt+I cleanly
    const conflict = findHotkeyConflict('buy', 'Alt+I', resolveTradingHotkeys(DEFAULT_TRADING_SETTINGS.hotkeys));
    expect(conflict).toContain('Open Indicators Picker');
  });

  it('never renders legacy zombie Volume histogram while loading or after Volume indicator is removed', async () => {
    const { client, mock } = makeMockApiClient([]);
    let resolveList!: (res: { instances: ChartIndicatorSchema[] }) => void;
    mock.listIndicators.mockImplementationOnce(
      () =>
        new Promise<{ instances: ChartIndicatorSchema[] }>((resolve) => {
          resolveList = resolve;
        }),
    );

    render(
      <ChartPage
        apiClient={client}
        initialSessionOpenData={makeSessionOpen(false)}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onChangeAnchor={async () => {}}
        onChangeDisplayTimezone={() => {}}
        onToggleUtc={() => {}}
        onToggleTheme={() => {}}
      />,
    );

    // Wait for candles to mount before listIndicators resolves
    await waitFor(() => {
      expect(mock.getChartCandles).toHaveBeenCalled();
      expect(mockIndChart.addedSeries.length).toBeGreaterThanOrEqual(1);
    });

    // Strictly NO fallback HistogramSeries / sub-pane may spawn while indicators load
    expect(mockIndChart.addedSeries.filter((s) => s.type === HistogramSeries || s.paneIndex > 0)).toHaveLength(0);

    // Resolve empty (user previously removed Volume)
    await act(async () => {
      resolveList({ instances: [] });
    });
    expect(mockIndChart.addedSeries.filter((s) => s.type === HistogramSeries || s.paneIndex > 0)).toHaveLength(0);
    expect(screen.queryByText('Volume')).not.toBeInTheDocument();

    // Add Volume explicitly, verify it renders in pane 1, then remove it cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Indicators' }));
    const modal = await screen.findByRole('dialog', { name: 'Indicators' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Volume' }));

    await waitFor(() => {
      expect(mockIndChart.addedSeries.some((s) => s.type === HistogramSeries && s.paneIndex === 1)).toBe(true);
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByText('Volume')).toBeInTheDocument();
    const countBeforeRemove = mockIndChart.addedSeries.length;
    fireEvent.click(screen.getByRole('button', { name: 'Remove Volume' }));

    await waitFor(() => {
      expect(mock.deleteIndicator).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Volume')).not.toBeInTheDocument();
      expect(mockIndChart.removeSeriesCount).toBeGreaterThanOrEqual(1);
      expect(mockIndChart.removePaneCalls).toContain(1);
    });
    expect(mockIndChart.addedSeries.length).toBe(countBeforeRemove);
  });
});
