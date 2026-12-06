import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  AccountStateSchema,
  AlertCreateRequest,
  AlertEventSchema,
  AlertRuleSchema,
  AlertUpdateRequest,
  KandelaDesktopBridge,
  ChartDrawingSchema,
  ChartIndicatorSchema,
  DailyCandleAnchor,
  DrawingListResponse,
  IndicatorComputeRequest,
  IndicatorDefinitionSchema,
  SessionOpenResponse,
  SessionRecord,
  TradingQuoteResponse,
  TradingStateResponse,
  WsEnvelope,
} from '@kandeladesk/shared-types';
import type { IChartApiBase, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from 'lightweight-charts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertStore } from '../alerts/alertStore';
import type { KandelaApiClient } from '../api/client';
import { AlertOverlayPrimitive } from '../chart/overlays/AlertOverlayPrimitive';
import { ChartPage } from '../pages/ChartPage';
import { DEFAULT_TRADING_HOTKEYS, findHotkeyConflict } from '../trading/hotkeys';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

const mockAlertChart = vi.hoisted(() => ({
  attachedPrimitives: [] as Array<{
    attached?: (param: unknown) => void;
    renderToTarget?: (target: unknown) => void;
  }>,
  triggerRenderAll: () => {
    const fakeCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arcTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      measureText: () => ({ width: 58 }),
      font: '',
      textBaseline: 'middle',
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
    };
    const target = {
      useMediaCoordinateSpace: (
        fn: (scope: { context: typeof fakeCtx; mediaSize: { width: number; height: number } }) => void,
      ) => {
        fn({ context: fakeCtx, mediaSize: { width: 900, height: 420 } });
      },
    };
    for (const prim of mockAlertChart.attachedPrimitives) {
      prim.renderToTarget?.(target);
    }
  },
}));

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: () => ({
      applyOptions: vi.fn(),
      addSeries: (_def: unknown, _opts: Record<string, unknown> = {}, _paneIndex = 0) => ({
        setData: vi.fn(),
        update: vi.fn(),
        applyOptions: vi.fn(),
        createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
        priceToCoordinate: (p: number) => (2350 - p) * 4,
        coordinateToPrice: (y: number) => 2350 - y * 0.25,
        attachPrimitive: (prim: ISeriesPrimitive<Time>) => {
          const entry = prim as unknown as {
            attached?: (param: unknown) => void;
            renderToTarget?: (target: unknown) => void;
          };
          mockAlertChart.attachedPrimitives.push(entry);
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
            requestUpdate: () => {
              mockAlertChart.triggerRenderAll();
            },
            horzScaleBehavior: {} as never,
          });
        },
      }),
      removeSeries: vi.fn(),
      removePane: vi.fn(),
      panes: () => [{ getHeight: () => 420, setHeight: vi.fn(), getSeries: () => [] }],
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
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      subscribeClick: vi.fn(),
      unsubscribeClick: vi.fn(),
      remove: vi.fn(),
    }),
  };
});

const ANCHOR: DailyCandleAnchor = { tz: 'America/New_York', time: '17:00' };

const RSI_CATALOG: IndicatorDefinitionSchema[] = [
  {
    indicator_type: 'rsi',
    name: 'Relative Strength Index',
    short_name: 'RSI',
    category: 'momentum',
    description: 'RSI',
    placement: 'pane',
    params_schema: [],
    outputs_schema: [
      { key: 'rsi', label: 'RSI', series_type: 'line', default_color: '#a855f7', line_width: 2, pane_height_default: 96 },
    ],
    guide_lines: [],
    price_scale_min: 0,
    price_scale_max: 100,
  },
];

function makeSampleCandles() {
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  const spread: number[] = [];
  const smax: number[] = [];
  const partial: boolean[] = [];
  const mismatch: boolean[] = [];
  const nres: string[] = [];

  for (let i = 0; i < 20; i += 1) {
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
    updated_at_utc: '2025-06-02T00:20:00Z',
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
    time_utc: '2025-06-02T00:20:00Z',
    bid: '2310.50',
    ask: '2310.70',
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
    id: 'sess-alrt-1',
    name: 'Alerts Session',
    strategy_name: 'Breakout',
    notes: '',
    tags: [],
    symbol: 'XAUUSD',
    timeframe_last_used: '1m',
    date_range_start_utc: '2025-06-02T00:00:00Z',
    date_range_end_utc: '2025-06-02T05:00:00Z',
    replay_start_utc: '2025-06-02T00:20:00Z',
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
    runtime_id: 'rt-alrt-1',
    replay_id: 'rep-alrt-1',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: readOnly ? 'finished' : 'active',
    bound_data_version: 1,
    runtime_seq: 1,
    replay_seq: 1,
    cursor_utc: '2025-06-02T00:20:00Z',
    replay_time_utc: '2025-06-02T00:20:00Z',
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
    saved_at_utc: '2025-06-02T00:20:00Z',
    state_version: 1,
    warnings: [],
    chart_state: { timeframe: '1m', scale_mode: 'normal', ticket_prefs: {} },
    replay_state: {
      state: {
        replay_id: 'rep-alrt-1',
        symbol: 'XAUUSD',
        status: readOnly ? 'ended' : 'paused',
        cursor_utc: '2025-06-02T00:20:00Z',
        replay_time_utc: '2025-06-02T00:20:00Z',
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

function makeAlertRule(overrides: Partial<AlertRuleSchema> = {}): AlertRuleSchema {
  return {
    id: 'alrt-1',
    schema_version: 1,
    scope_type: 'session',
    session_id: 'sess-alrt-1',
    symbol: 'XAUUSD',
    name: 'Gold Break 2325',
    source_kind: 'price',
    source_field: 'close',
    source_indicator_id: null,
    source_output_key: '',
    condition: 'cross_above',
    target_kind: 'value',
    threshold: '2325.00',
    target_indicator_id: null,
    target_output_key: '',
    timeframe: '1m',
    trigger_mode: 'once_only',
    enabled: true,
    triggered_count: 0,
    last_triggered_at_utc: null,
    last_triggered_bar_utc: null,
    message: 'Breakout above 2325',
    sound_enabled: true,
    sound_cue: 'alert_ping',
    desktop_notification: true,
    popup_toast: true,
    color: '#f59e0b',
    expires_at_utc: null,
    created_at_utc: '2025-06-02T00:20:00Z',
    updated_at_utc: '2025-06-02T00:20:00Z',
    ...overrides,
  };
}

function makeMockApiClient(
  initialRules: AlertRuleSchema[] = [],
  initialEvents: AlertEventSchema[] = [],
) {
  let dbRules = [...initialRules];
  let dbEvents = [...initialEvents];
  let seqId = 10;
  const candles = makeSampleCandles();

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
    getIndicatorCatalog: vi.fn(async () => ({ indicators: RSI_CATALOG })),
    listIndicators: vi.fn(async () => ({ instances: [] as ChartIndicatorSchema[] })),
    computeIndicators: vi.fn(async (_req: IndicatorComputeRequest) => ({
      symbol: 'XAUUSD',
      timeframe: '1m',
      data_version: 1,
      time: [...candles.time],
      items: [],
    })),
    listAlerts: vi.fn(async () => ({
      rules: dbRules,
      events: dbEvents,
      unacknowledged_count: dbEvents.filter((e) => !e.acknowledged).length,
    })),
    createAlert: vi.fn(async (payload: AlertCreateRequest): Promise<AlertRuleSchema> => {
      const rule = makeAlertRule({
        id: `alrt-${++seqId}`,
        scope_type: payload.scope_type,
        session_id: payload.session_id ?? null,
        symbol: payload.symbol,
        name: payload.name || `${payload.symbol} ${payload.condition} ${payload.threshold}`,
        source_kind: payload.source_kind ?? 'price',
        source_field: payload.source_field ?? 'close',
        source_indicator_id: payload.source_indicator_id ?? null,
        source_output_key: payload.source_output_key ?? '',
        condition: payload.condition,
        target_kind: payload.target_kind ?? 'value',
        threshold: String(payload.threshold ?? '0'),
        target_indicator_id: payload.target_indicator_id ?? null,
        target_output_key: payload.target_output_key ?? '',
        timeframe: payload.timeframe ?? '1m',
        trigger_mode: payload.trigger_mode ?? 'once_only',
        enabled: payload.enabled ?? true,
        message: payload.message ?? '',
        sound_enabled: payload.sound_enabled ?? true,
        sound_cue: payload.sound_cue ?? 'alert_ping',
        desktop_notification: payload.desktop_notification ?? true,
        popup_toast: payload.popup_toast ?? true,
        color: payload.color ?? '#f59e0b',
        expires_at_utc: payload.expires_at_utc ?? null,
      });
      dbRules = [...dbRules, rule];
      return rule;
    }),
    updateAlert: vi.fn(async (ruleId: string, patch: AlertUpdateRequest): Promise<AlertRuleSchema> => {
      dbRules = dbRules.map((r) => {
        if (r.id !== ruleId) return r;
        return {
          ...r,
          name: patch.name ?? r.name,
          condition: patch.condition ?? r.condition,
          threshold: patch.threshold !== undefined && patch.threshold !== null ? String(patch.threshold) : r.threshold,
          enabled: patch.enabled !== undefined && patch.enabled !== null ? patch.enabled : r.enabled,
          trigger_mode: patch.trigger_mode ?? r.trigger_mode,
          message: patch.message !== undefined && patch.message !== null ? patch.message : r.message,
          color: patch.color ?? r.color,
          updated_at_utc: new Date().toISOString(),
        };
      });
      const updated = dbRules.find((r) => r.id === ruleId);
      if (!updated) throw new Error('Missing rule');
      return updated;
    }),
    deleteAlert: vi.fn(async (ruleId: string) => {
      dbRules = dbRules.filter((r) => r.id !== ruleId);
      return { id: ruleId, deleted: true };
    }),
    acknowledgeAlertEvents: vi.fn(async (payload: { clear_all?: boolean | null }) => {
      if (payload.clear_all) {
        dbEvents = [];
      } else {
        dbEvents = dbEvents.map((e) => ({ ...e, acknowledged: true }));
      }
      return {
        updated_count: 1,
        unacknowledged_count: 0,
      };
    }),
  };

  return { client: client as unknown as KandelaApiClient, mock: client };
}

afterEach(() => {
  mockAlertChart.attachedPrimitives.length = 0;
  vi.restoreAllMocks();
});

describe('Phase 9 Alerts Store, Overlay Primitive & End-to-End UI', () => {
  it('AlertStore deduplicates triggered events and notifies desktop bridge once', async () => {
    const showNotification = vi.fn(async () => ({ shown: true }));
    const bridge = { showNotification } as unknown as KandelaDesktopBridge;
    const rule = makeAlertRule();
    const { client } = makeMockApiClient([rule]);

    const store = new AlertStore();
    store.setApiClient(client);
    store.setDesktopBridge(bridge);
    store.setTradingSettings({
      ...DEFAULT_TRADING_SETTINGS,
      alert_sound_enabled: false,
      alert_desktop_enabled: true,
    });
    await store.setScope({ scopeType: 'session', sessionId: 'sess-alrt-1', symbol: 'XAUUSD' }, false);

    const evt: AlertEventSchema = {
      id: 'evt-1',
      rule_id: rule.id,
      scope_type: 'session',
      session_id: 'sess-alrt-1',
      symbol: 'XAUUSD',
      timeframe: '1m',
      rule_name: rule.name,
      condition: 'cross_above',
      source_label: 'Price Close',
      target_label: '2325.00',
      trigger_price: '2325.10',
      source_value: '2325.10',
      target_value: '2325.00',
      bar_time_utc: '2025-06-02T00:25:00Z',
      triggered_at_utc: '2025-06-02T00:25:01Z',
      message: 'Triggered!',
      acknowledged: false,
    };

    const updatedRule = { ...rule, enabled: false, triggered_count: 1 };
    store.ingestTriggeredEvent(evt, updatedRule);
    // Duplicate delivery from WS after HTTP response is deduplicated
    store.handleWsMessage({
      type: 'alert.triggered',
      channel: 'alert.triggered',
      ts: Date.now(),
      payload: {
        scope_type: 'session',
        session_id: 'sess-alrt-1',
        symbol: 'XAUUSD',
        event: evt,
        updated_rule: updatedRule,
      },
    });

    const st = store.getState();
    expect(st.events).toHaveLength(1);
    expect(st.unacknowledgedCount).toBe(1);
    expect(st.notices).toHaveLength(1);
    expect(st.rules[0]?.enabled).toBe(false);
    expect(showNotification).toHaveBeenCalledTimes(1);

    await store.acknowledgeAll(false);
    expect(store.getState().unacknowledgedCount).toBe(0);
    expect(store.getState().events[0]?.acknowledged).toBe(true);
  });

  it('AlertOverlayPrimitive renders price alert pill lines and supports hit testing', () => {
    const primitive = new AlertOverlayPrimitive();
    const requestUpdate = vi.fn();
    primitive.attached({
      chart: {} as unknown as IChartApiBase<Time>,
      series: {
        priceToCoordinate: (p: number) => (2350 - p) * 4,
      } as unknown as ISeriesApi<SeriesType, Time>,
      requestUpdate,
      horzScaleBehavior: {} as never,
    });

    primitive.setSnapshot({
      rules: [makeAlertRule({ threshold: '2325.00' })],
      selectedRuleId: 'alrt-1',
      digits: 2,
      theme: 'dark',
      readOnly: false,
    });

    const fakeCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arcTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      measureText: () => ({ width: 58 }),
      font: '',
      textBaseline: 'middle',
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
    };

    primitive.renderToTarget({
      useMediaCoordinateSpace: (
        fn: (scope: { context: typeof fakeCtx; mediaSize: { width: number; height: number } }) => void,
      ) => {
        fn({ context: fakeCtx as unknown as typeof fakeCtx, mediaSize: { width: 800, height: 400 } });
      },
    } as unknown as CanvasRenderingTarget2D);

    // 2325.00 -> y = (2350 - 2325) * 4 = 100
    const hit = primitive.hitTestAlert(200, 102);
    expect(hit).toEqual({
      ruleId: 'alrt-1',
      priceNum: 2325,
      draggable: true,
      action: 'line',
    });
    // Inline cut (x) zone: width=800, textW=58, pillW=90, pillX=680, closeRect=752..770
    const deleteHit = primitive.hitTestAlert(761, 100);
    expect(deleteHit).toEqual({
      ruleId: 'alrt-1',
      priceNum: 2325,
      draggable: false,
      action: 'delete',
    });
    expect(primitive.hitTestAlert(200, 220)).toBeNull();

    // Read-only disables inline delete button
    primitive.setSnapshot({
      rules: [makeAlertRule({ threshold: '2325.00' })],
      selectedRuleId: 'alrt-1',
      digits: 2,
      theme: 'dark',
      readOnly: true,
    });
    primitive.renderToTarget({
      useMediaCoordinateSpace: (
        fn: (scope: { context: typeof fakeCtx; mediaSize: { width: number; height: number } }) => void,
      ) => {
        fn({ context: fakeCtx as unknown as typeof fakeCtx, mediaSize: { width: 800, height: 400 } });
      },
    } as unknown as CanvasRenderingTarget2D);
    expect(primitive.hitTestAlert(776, 100)?.action).toBe('line');
  });

  it('supports toolbar create/edit/delete, right-click Set Alert @ price, canvas drag reprice, WS toast/log & Alt+Shift+A', async () => {
    const showNotification = vi.fn(async () => ({ shown: true }));
    const { client, mock } = makeMockApiClient();
    const listeners: Array<(env: WsEnvelope) => void> = [];

    const openData = makeSessionOpen(false);
    render(
      <ChartPage
        apiClient={client}
        bridge={{ showNotification } as unknown as KandelaDesktopBridge}
        displayTimezone="UTC"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        wsState="connected"
        initialSessionOpenData={openData}
        tradingSettings={{
          ...DEFAULT_TRADING_SETTINGS,
          alert_sound_enabled: false,
          alert_desktop_enabled: true,
        }}
        bottomDockOpen
        bottomDockTab="alerts"
        onChangeAnchor={vi.fn()}
        onToggleTheme={vi.fn()}
        onSubscribeWs={(fn) => {
          listeners.push(fn);
          return () => {};
        }}
      />,
    );

    await waitFor(() => {
      expect(mock.listAlerts).toHaveBeenCalled();
    });

    // 1. Validate Alt+Shift+A collision detection with customizable hotkeys
    expect(findHotkeyConflict('buy', 'Alt+Shift+A', DEFAULT_TRADING_HOTKEYS)).toContain('alert shortcut');

    // 2. Open Alerts modal via Alt+Shift+A, create a rule, verify dock & edit
    fireEvent.keyDown(window, { key: 'A', altKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Alerts' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Alert threshold value'), {
      target: { value: '2325.00' },
    });
    fireEvent.change(screen.getByLabelText('Alert name'), {
      target: { value: 'Resistance Alert' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

    await waitFor(() => {
      expect(mock.createAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          threshold: '2325.00',
          name: 'Resistance Alert',
        }),
      );
    });
    expect(await screen.findByLabelText('Pause Resistance Alert')).toBeInTheDocument();

    // Close modal cleanly via Esc
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Alerts' })).not.toBeInTheDocument();
    });

    // 3. Canvas vertical drag on the alert line at y=100 (2325.00) down to y=120 (2320.00)
    const chartCanvasHost = screen.getByTestId('chart-canvas-host');
    vi.spyOn(chartCanvasHost, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 900,
      bottom: 420,
      width: 900,
      height: 420,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    act(() => {
      mockAlertChart.triggerRenderAll();
    });

    fireEvent.pointerDown(chartCanvasHost, { button: 0, clientX: 240, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 240, clientY: 120 });
    fireEvent.pointerUp(window, { clientX: 240, clientY: 120 });

    await waitFor(() => {
      expect(mock.updateAlert).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ threshold: '2320.00' }),
      );
    });

    // Double-clicking the alert line at y=120 opens Edit Alert modal directly
    act(() => {
      mockAlertChart.triggerRenderAll();
    });
    fireEvent.doubleClick(chartCanvasHost, { clientX: 240, clientY: 120 });
    expect(await screen.findByText('Edit Alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // 3b. Moving crosshair over plot reveals right-axis (+) quick-add button -> 1 click sets alert with ZERO modal
    fireEvent.pointerMove(chartCanvasHost, { clientX: 400, clientY: 80 }); // 2350 - 80*0.25 = 2330.00 (> last close 2310.50 -> cross_above)
    const quickPlusBtn = await screen.findByTestId('chart-quick-alert-plus');
    expect(quickPlusBtn).toHaveAttribute('aria-label', 'Quick add alert at 2330.00');
    fireEvent.click(quickPlusBtn);

    await waitFor(() => {
      expect(mock.createAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          threshold: '2330.00',
          condition: 'cross_above',
          trigger_mode: 'once_only',
        }),
      );
    });
    expect(screen.queryByRole('dialog', { name: 'Alerts' })).not.toBeInTheDocument();

    // 3c. Clicking the inline (x) cut button on the canvas alert pill (width=900 -> close center=861, y=80) deletes it in 1 click
    act(() => {
      mockAlertChart.triggerRenderAll();
    });
    fireEvent.pointerDown(chartCanvasHost, { button: 0, clientX: 861, clientY: 80 });
    await waitFor(() => {
      expect(mock.deleteAlert).toHaveBeenCalledTimes(1);
    });

    // 4. Right-click Set Alert @ <price> still opens advanced AlertsModal prefilled (below last close 2310.50 -> cross_below)
    fireEvent.contextMenu(chartCanvasHost, { clientX: 260, clientY: 180 }); // 2350 - 180*0.25 = 2305.00
    const setAlertMenu = await screen.findByTestId('ctx-order-set_alert');
    expect(setAlertMenu).toBeEnabled();
    fireEvent.click(setAlertMenu);

    expect(await screen.findByRole('dialog', { name: 'Alerts' })).toBeInTheDocument();
    expect(screen.getByLabelText('Alert threshold value')).toHaveValue('2305.00');
    expect(screen.getByLabelText('Alert condition')).toHaveValue('cross_below');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // 5. Simulate WS alert.triggered -> toast + desktop OS notify + dock Log & Mark Read
    const firedEvent: AlertEventSchema = {
      id: 'evt-live-1',
      rule_id: 'alrt-11',
      scope_type: 'session',
      session_id: 'sess-alrt-1',
      symbol: 'XAUUSD',
      timeframe: '1m',
      rule_name: 'Resistance Alert',
      condition: 'cross_above',
      source_label: 'Price Close',
      target_label: '2320.00',
      trigger_price: '2320.50',
      source_value: '2320.50',
      target_value: '2320.00',
      bar_time_utc: '2025-06-02T00:25:00Z',
      triggered_at_utc: '2025-06-02T00:25:01Z',
      message: 'Price crossed alert!',
      acknowledged: false,
    };

    act(() => {
      for (const listener of listeners) {
        listener({
          type: 'alert.triggered',
          channel: 'alert.triggered',
          ts: Date.now(),
          payload: {
            scope_type: 'session',
            session_id: 'sess-alrt-1',
            symbol: 'XAUUSD',
            event: firedEvent,
          },
        });
      }
    });

    expect(await screen.findByText(/Alert: Resistance Alert/)).toBeInTheDocument();
    expect(showNotification).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Log \(1/ }));
    expect(await screen.findByText('2320.50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Mark Read/ }));
    await waitFor(() => {
      expect(mock.acknowledgeAlertEvents).toHaveBeenCalled();
    });
  });

  it('keeps alerts visible and functional in Explorer mode and locks mutations on ended sessions', async () => {
    const explorerRule = makeAlertRule({
      id: 'alrt-exp-1',
      scope_type: 'explorer',
      session_id: null,
      name: 'Explorer Gold Alert',
    });
    const explorerMock = makeMockApiClient([explorerRule]);
    const explorerView = render(
      <ChartPage
        apiClient={explorerMock.client}
        displayTimezone="UTC"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        wsState="connected"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        bottomDockOpen
        bottomDockTab="alerts"
        onChangeAnchor={vi.fn()}
        onToggleTheme={vi.fn()}
      />,
    );
    expect(await screen.findByText('Explorer Gold Alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Alert' })).toBeEnabled();
    explorerView.unmount();

    const existing = makeAlertRule({ name: 'Ended Alert' });
    const { client } = makeMockApiClient([existing]);

    // Ended session -> read-only modal + read-only dock buttons
    render(
      <ChartPage
        apiClient={client}
        displayTimezone="UTC"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        wsState="connected"
        initialSessionOpenData={makeSessionOpen(true)}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        bottomDockOpen
        bottomDockTab="alerts"
        onChangeAnchor={vi.fn()}
        onToggleTheme={vi.fn()}
      />,
    );

    expect(await screen.findByText('Ended Alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Dock pause Ended Alert')).toBeDisabled();
    expect(screen.getByLabelText('Dock delete Ended Alert')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'New Alert' })).toBeDisabled();

    // Ended session hides the crosshair (+) quick-alert button
    const endedHost = screen.getByTestId('chart-canvas-host');
    fireEvent.pointerMove(endedHost, { clientX: 400, clientY: 80 });
    expect(screen.queryByTestId('chart-quick-alert-plus')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Alerts' }));
    expect(await screen.findByText(/Session is ended and read-only/i)).toBeInTheDocument();
  });
});
