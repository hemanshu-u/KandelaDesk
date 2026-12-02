import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  AccountStateSchema,
  DailyCandleAnchor,
  OrderSchema,
  PositionSchema,
  PositionToolPreviewResponse,
  SessionOpenResponse,
  SessionRecord,
  TradingPreviewResponse,
  TradingQuoteResponse,
  TradingStateResponse,
  WsEnvelope,
} from '@trading-astra/shared-types';
import type {
  IChartApiBase,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockChartControl = vi.hoisted(() => ({
  applyOptions: vi.fn(),
  setVisibleRange: vi.fn(),
  attachedPrimitives: [] as ISeriesPrimitive<Time>[],
  coordToPrice: (y: number) => 2660 - y * 0.1,
  priceToCoord: (p: number) => (2660 - p) * 10,
}));

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: () => ({
      applyOptions: mockChartControl.applyOptions,
      addSeries: () => ({
        setData: vi.fn(),
        update: vi.fn(),
        applyOptions: vi.fn(),
        priceToCoordinate: (p: number) => mockChartControl.priceToCoord(p),
        coordinateToPrice: (y: number) => mockChartControl.coordToPrice(y),
        attachPrimitive: (prim: ISeriesPrimitive<Time>) => {
          mockChartControl.attachedPrimitives.push(prim);
          prim.attached?.({
            chart: {
              applyOptions: mockChartControl.applyOptions,
              priceScale: () => ({
                getVisibleRange: () => ({ from: 2635, to: 2665 }),
                setVisibleRange: mockChartControl.setVisibleRange,
                applyOptions: vi.fn(),
              }),
              timeScale: () => ({
                timeToCoordinate: (t: number) => (t - 1736150400) / 60 + 100,
                coordinateToTime: (x: number) => 1736150400 + Math.round((x - 100) * 60),
              }),
            } as unknown as IChartApiBase<Time>,
            series: {
              priceToCoordinate: (p: number) => mockChartControl.priceToCoord(p),
              coordinateToPrice: (y: number) => mockChartControl.coordToPrice(y),
            } as unknown as ISeriesApi<SeriesType, Time>,
            requestUpdate: vi.fn(),
            horzScaleBehavior: {} as never,
          });
        },
      }),
      removeSeries: vi.fn(),
      panes: () => [{ setHeight: vi.fn() }, { setHeight: vi.fn() }],
      priceScale: () => ({
        applyOptions: vi.fn(),
        getVisibleRange: () => ({ from: 2635, to: 2665 }),
        setVisibleRange: mockChartControl.setVisibleRange,
      }),
      timeScale: () => ({
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
        getVisibleRange: () => ({ from: 1736150400, to: 1736154000 }),
        timeToCoordinate: (t: number) => (t - 1736150400) / 60 + 100,
        coordinateToTime: (x: number) => 1736150400 + Math.round((x - 100) * 60),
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

import type { AstraApiClient } from '../api/client';
import { TradingChartOverlayPrimitive } from '../chart/overlays/TradingChartOverlayPrimitive';
import type { TradingOverlaySnapshot } from '../chart/overlays/overlayTypes';
import { ChartPage } from '../pages/ChartPage';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

const ANCHOR: DailyCandleAnchor = { tz: 'America/New_York', time: '17:00' };

function makeAccount(overrides: Partial<AccountStateSchema> = {}): AccountStateSchema {
  return {
    currency: 'USD',
    balance: '10000.00',
    equity: '10085.00',
    floating_pnl: '85.00',
    used_margin: '265.00',
    free_margin: '9820.00',
    margin_level: '38.06',
    leverage: 100,
    mode: 'hedging',
    label: '',
    ambiguous_fills: 0,
    updated_at_utc: '2025-01-06T08:05:00Z',
    commission_total: '0.00',
    swap_total: '0.00',
    spread_cost_total: '0.25',
    slippage_cost_total: '0.00',
    gross_realized_pnl: '0.00',
    net_realized_pnl: '0.00',
    realized_pnl: '0.00',
    margin_call_active: false,
    risk_locked: false,
    risk_lock_reason: null,
    challenge_status: 'active',
    challenge_reason: null,
    ...overrides,
  };
}

function makeQuote(): TradingQuoteResponse {
  return {
    symbol: 'XAUUSD',
    time_utc: '2025-01-06T08:05:00Z',
    bid: '2650.00',
    ask: '2650.25',
    spread_price: '0.25',
    spread_pips: '25.0',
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

function makePosition(overrides: Partial<PositionSchema> = {}): PositionSchema {
  return {
    id: 'pos-1',
    symbol: 'XAUUSD',
    side: 'buy',
    volume: '0.10',
    initial_volume: '0.10',
    open_price: '2645.00',
    open_time: '2025-01-06T08:02:00Z',
    sl: '2638.00',
    tp: '2660.00',
    status: 'open',
    floating_pnl: '50.00',
    floating_pips: '50.0',
    r_multiple: '0.71',
    margin: '264.50',
    commission: '0.00',
    swap: '0.00',
    spread_cost: '2.50',
    slippage_cost: '0.00',
    gross_realized_pnl: '0.00',
    net_realized_pnl: '0.00',
    realized_pnl: '0.00',
    closed_spread_cost: '0.00',
    closed_slippage_cost: '0.00',
    swap_days_charged: 0,
    trailing_activated: false,
    break_even_applied: false,
    gap_fill: false,
    intrabar: false,
    ambiguous: false,
    tag: '',
    comment: '',
    mfe_money: '60.00',
    mae_money: '-5.00',
    current_price: '2650.00',
    ...overrides,
  };
}

function makePendingOrder(overrides: Partial<OrderSchema> = {}): OrderSchema {
  return {
    id: 'ord-lim-1',
    symbol: 'XAUUSD',
    side: 'buy',
    type: 'limit',
    volume: '0.10',
    price: '2642.00',
    sl: '2635.00',
    tp: '2655.00',
    status: 'pending',
    created_time: '2025-01-06T08:03:00Z',
    filled_volume: '0',
    tag: '',
    comment: '',
    stop_triggered: false,
    gap_fill: false,
    intrabar: false,
    ambiguous: false,
    slippage: '0',
    slippage_cost: '0.00',
    time_in_force: 'gtc',
    oco_cancel_on_manual_cancel: false,
    ...overrides,
  };
}

function makePreview(overrides: Partial<TradingPreviewResponse> = {}): TradingPreviewResponse {
  return {
    valid: true,
    rejection_code: null,
    rejection_reason: null,
    symbol: 'XAUUSD',
    action: 'new_order',
    side: 'buy',
    order_type: 'market',
    volume: '0.10',
    entry_price: '2650.25',
    sl: '2638.00',
    tp: '2660.00',
    current_bid: '2650.00',
    current_ask: '2650.25',
    spread_price: '0.25',
    required_margin: '265.03',
    projected_used_margin: '530.03',
    free_margin_after: '9554.97',
    margin_level_after: '19.03',
    estimated_open_commission: '0.00',
    estimated_spread_cost: '2.50',
    pnl_at_sl: '-70.00',
    pnl_at_tp: '150.00',
    risk_reward_ratio: '2.14',
    pip_value: '1.00',
    pip_value_per_lot: '10.00',
    sl_pips: '70.0',
    tp_pips: '150.0',
    ...overrides,
  };
}

function makeOpenData(opts?: {
  openPositions?: PositionSchema[];
  pendingOrders?: OrderSchema[];
  readOnly?: boolean;
  riskLocked?: boolean;
  ticketPrefs?: Record<string, unknown>;
}): SessionOpenResponse {
  const readOnly = Boolean(opts?.readOnly);
  const session: SessionRecord = {
    id: 'ses-6b-1',
    name: '6B Session',
    strategy_name: 'ORB',
    notes: '',
    tags: [],
    symbol: 'XAUUSD',
    timeframe_last_used: '1m',
    date_range_start_utc: '2025-01-01T00:00:00Z',
    date_range_end_utc: '2025-01-31T00:00:00Z',
    replay_start_utc: '2025-01-06T08:00:00Z',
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
    created_at_utc: '2025-01-06T08:00:00Z',
    updated_at_utc: '2025-01-06T08:05:00Z',
    last_opened_at_utc: '2025-01-06T08:05:00Z',
    ended_at_utc: readOnly ? '2025-01-06T09:00:00Z' : null,
  };

  const trState: TradingStateResponse = {
    runtime_id: 'rt-6b-1',
    replay_id: 'rep-6b-1',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: readOnly ? 'finished' : 'active',
    bound_data_version: 1,
    runtime_seq: 1,
    replay_seq: 1,
    cursor_utc: '2025-01-06T08:05:00Z',
    replay_time_utc: '2025-01-06T08:06:00Z',
    account: makeAccount({ risk_locked: Boolean(opts?.riskLocked) }),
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
    open_positions: opts?.openPositions ?? [],
    pending_orders: opts?.pendingOrders ?? [],
    checkpoint_count: 1,
    journal_count: 0,
  };

  return {
    session,
    read_only: readOnly,
    warnings: [],
    replay_state: {
      state: {
        replay_id: 'rep-6b-1',
        symbol: 'XAUUSD',
        cursor_utc: '2025-01-06T08:05:00Z',
        replay_time_utc: '2025-01-06T08:06:00Z',
        native_resolution_at_cursor: '1m',
        status: 'paused',
        speed: 1,
        speed_mode: 'bars_per_sec',
        step_unit: 'native',
        viewed_timeframe: '1m',
        data_version: 1,
        seq: 1,
        range_start_utc: '2025-01-01T00:00:00Z',
        range_end_utc: '2025-01-31T00:00:00Z',
        range_end_close_utc: '2025-01-31T00:01:00Z',
        last_bar: null,
      },
      tail_candle: null,
      available_timeframes: ['1m', '5m', '15m', '1H', '1D'],
    },
    trading_state: trState,
    chart_state: {
      timeframe: '1m',
      scale_mode: 'normal',
      ticket_prefs: opts?.ticketPrefs ?? {},
    },
    saved_at_utc: '2025-01-06T08:05:00Z',
    state_version: 1,
  };
}

function makeMockClient(overrides: Partial<Record<keyof AstraApiClient, unknown>> = {}): AstraApiClient {
  const defaultHistory = {
    runtime_id: 'rt-6b-1',
    replay_id: 'rep-6b-1',
    closed_positions: [],
    orders: [],
    total_closed_positions: 0,
    total_orders: 0,
    totals: {
      count: 0,
      volume: '0.00',
      gross_realized_pnl: '0.00',
      commission: '0.00',
      swap: '0.00',
      spread_cost: '0.00',
      slippage_cost: '0.00',
      net_realized_pnl: '0.00',
      pips: '0.00',
    },
  };
  return {
    listInstruments: vi.fn().mockResolvedValue({
      instruments: [
        {
          symbol: 'XAUUSD',
          display_name: 'Gold',
          asset_class: 'commodity',
          base_currency: 'XAU',
          quote_currency: 'USD',
          margin_currency: 'USD',
          digits: 2,
          pip_size: '0.1',
          tick_size: '0.01',
          contract_size: '100',
          lot_min: '0.01',
          lot_max: '100',
          lot_step: '0.01',
          commission_per_lot: '0',
          margin_mode: 'standard',
          is_custom: false,
        },
      ],
    }),
    getDataLibrary: vi.fn().mockResolvedValue({ symbols: [] }),
    getChartCoverage: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      anchor: ANCHOR,
      timeframes: [
        { timeframe: '1m', status: 'available', unavailable_ranges: [], finest_native_resolutions: ['1m'] },
      ],
      symbol_range: { first_bar_utc: '2025-01-01T00:00:00Z', last_bar_utc: '2025-01-31T23:59:00Z' },
    }),
    getChartSymbolPrefs: vi.fn().mockResolvedValue({ symbol: 'XAUUSD', timeframe: '1m' }),
    updateChartSymbolPrefs: vi.fn().mockResolvedValue({ symbol: 'XAUUSD', timeframe: '1m' }),
    updateSessionChartState: vi.fn().mockResolvedValue({ session_id: 'ses-6b-1', chart_state: {} }),
    getChartCandles: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1m',
      count: 6,
      t: [1736150400, 1736150460, 1736150520, 1736150580, 1736150640, 1736150700],
      o: [2645, 2646, 2647, 2648, 2649, 2650],
      h: [2647, 2648, 2649, 2650, 2651, 2652],
      l: [2644, 2645, 2646, 2647, 2648, 2649],
      c: [2646, 2647, 2648, 2649, 2650, 2651],
      v: [100, 100, 100, 100, 100, 100],
      has_more_left: false,
    }),
    getReplayState: vi.fn().mockResolvedValue(null),
    getTradingState: vi.fn().mockResolvedValue(makeOpenData().trading_state),
    getTradingQuote: vi.fn().mockResolvedValue(makeQuote()),
    getTradingEvents: vi.fn().mockResolvedValue({ runtime_id: 'rt-6b-1', replay_id: 'rep-6b-1', events: [] }),
    getTradingHistory: vi.fn().mockResolvedValue(defaultHistory),
    previewTradingOrder: vi.fn().mockResolvedValue(makePreview()),
    placeTradingOrder: vi.fn().mockResolvedValue({
      order: {
        id: 'ord-new-1',
        symbol: 'XAUUSD',
        side: 'buy',
        type: 'market',
        volume: '0.01',
        price: '2650.25',
        status: 'filled',
        created_time: '2025-01-06T08:05:00Z',
        filled_volume: '0.01',
        tag: '',
        comment: '',
        stop_triggered: false,
        gap_fill: false,
        intrabar: false,
        ambiguous: false,
        slippage: '0',
        slippage_cost: '0.00',
        time_in_force: 'gtc',
        oco_cancel_on_manual_cancel: false,
      },
      state: makeOpenData({ openPositions: [makePosition()] }).trading_state,
    }),
    modifyTradingPosition: vi.fn().mockResolvedValue({
      ok: true,
      state: makeOpenData({ openPositions: [makePosition({ sl: '2640.00' })] }).trading_state,
    }),
    modifyTradingOrder: vi.fn().mockResolvedValue({
      ok: true,
      state: makeOpenData({ pendingOrders: [makePendingOrder({ price: '2643.00' })] }).trading_state,
    }),
    cancelTradingOrder: vi.fn().mockResolvedValue({
      ok: true,
      state: makeOpenData({ pendingOrders: [] }).trading_state,
    }),
    closeTradingPosition: vi.fn().mockResolvedValue({
      ok: true,
      realized_pnl: '50.00',
      state: makeOpenData({ openPositions: [] }).trading_state,
    }),
    previewPositionTool: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      side: 'buy',
      order_type: 'limit',
      entry_price: '2644.00',
      sl_price: '2639.00',
      tp_price: '2654.00',
      suggested_volume: '0.20',
      raw_volume: '0.20',
      clamped: false,
      clamp_note: null,
      account_currency: 'USD',
      risk_basis: 'balance',
      actual_risk_amount: '100.00',
      actual_risk_percent: '1.00',
      pnl_at_sl: '-100.00',
      pnl_at_tp: '200.00',
      risk_reward_ratio: '2.00',
      sl_pips: '50.0',
      tp_pips: '100.0',
      required_margin: '528.80',
      free_margin_after: '9556.20',
      valid: true,
      rejection_code: null,
      rejection_reason: null,
      digits: 2,
      tick_size: '0.01',
    } satisfies PositionToolPreviewResponse),
    ...overrides,
  } as unknown as AstraApiClient;
}

describe('Phase 6B On-Chart Trading', () => {
  afterEach(() => {
    mockChartControl.attachedPrimitives.length = 0;
    mockChartControl.coordToPrice = (y) => 2660 - y * 0.1;
    mockChartControl.priceToCoord = (p) => (2660 - p) * 10;
    vi.clearAllMocks();
  });

  it('draws lines, stacked tags, markers & offscreen hits across Normal/Log/Percent/Inverted scales on canvas', () => {
    const prim = new TradingChartOverlayPrimitive();
    let curTransform = (p: number) => (2660 - p) * 10;
    const drawCalls: string[] = [];

    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arcTo: vi.fn(),
      arc: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      setLineDash: vi.fn(),
      measureText: (txt: string) => ({ width: txt.length * 6 }),
      fillText: (txt: string) => {
        drawCalls.push(txt);
      },
      font: '',
      textBaseline: '',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    const mockTarget = {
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
          context: mockCtx,
          mediaSize: { width: 900, height: 420 },
          bitmapSize: { width: 900, height: 420 },
          horizontalPixelRatio: 1,
          verticalPixelRatio: 1,
        }),
    };

    prim.attached({
      chart: {
        timeScale: () => ({ timeToCoordinate: () => 250 }),
      } as unknown as IChartApiBase<Time>,
      series: {
        priceToCoordinate: (p: number) => curTransform(p),
        coordinateToPrice: (y: number) => 2660 - y * 0.1,
      } as unknown as ISeriesApi<SeriesType, Time>,
      requestUpdate: vi.fn(),
      horzScaleBehavior: {} as never,
    });

    const snap: TradingOverlaySnapshot = {
      enabled: true,
      readOnly: false,
      disabled: false,
      theme: 'dark',
      symbol: 'XAUUSD',
      timeframe: '1m',
      digits: 2,
      lotStep: '0.01',
      currency: 'USD',
      cursorUtc: '2025-01-06T08:10:00Z',
      quote: makeQuote(),
      rules: null,
      openPositions: [makePosition({ sl: '2638.00', tp: '2800.00' })],
      pendingOrders: [makePendingOrder()],
      closedPositions: [
        makePosition({
          id: 'pos-cl-1',
          status: 'closed',
          open_time: '2025-01-06T08:01:00Z',
          close_time: '2025-01-06T08:04:00Z',
          close_price: '2651.00',
          close_reason: 'tp',
          net_realized_pnl: '60.00',
        }),
      ],
      historyOrders: [],
      selectedPositionId: 'pos-1',
      showTradeLines: true,
      labelMode: 'both',
      showTradeMarkers: true,
      showPendingMarkers: false,
      draftOrder: null,
      positionTool: null,
      activeDrag: null,
      hoveredTargetId: null,
      hoveredBarTimes: [{ timeSec: 1736150460 }, { timeSec: 1736150640 }],
      levelMetricsByKey: {
        'pos:pos-1|2638.00|2800.00|0.10': {
          pnlAtSl: '-70.00',
          pnlAtTp: '1550.00',
          rrRatio: '22.14',
        },
      },
    };

    prim.setState(snap);
    const view = prim.paneViews()[0];
    if (!view) throw new Error('missing view');
    view.renderer()?.draw(mockTarget as never);

    // Entry tag displays side, lots, signed money & pips; SL tag displays money & R; TP far offscreen shows arrow
    expect(drawCalls.some((t) => t.includes('BUY 0.10') && t.includes('+50.00 USD') && t.includes('+50.0p'))).toBe(true);
    expect(drawCalls.some((t) => t.includes('SL 2638.00') && t.includes('-70.00 USD'))).toBe(true);
    expect(drawCalls.some((t) => t.includes('▲ TP 2800.00'))).toBe(true);

    // Inverted scale places 2800 below viewport and draws downward offscreen arrow
    drawCalls.length = 0;
    curTransform = (p: number) => 420 - (2660 - p) * 10;
    view.renderer()?.draw(mockTarget as never);
    expect(drawCalls.some((t) => t.includes('▼ TP 2800.00'))).toBe(true);
  });

  it('hides Quick Buttons in Explorer, syncs lot bidirectionally, confirms vs one-click, and blocks when locked', async () => {
    const client = makeMockClient();
    const { rerender } = render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradePanelOpen={true}
        tradingSettings={{ ...DEFAULT_TRADING_SETTINGS, chart_show_total_pnl_chip: true }}
        initialSessionOpenData={null}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('quick-trade-bar')).not.toBeInTheDocument();

    rerender(
      <ChartPage
        key="ses-live"
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradePanelOpen={true}
        tradingSettings={{ ...DEFAULT_TRADING_SETTINGS, chart_show_total_pnl_chip: true }}
        initialSessionOpenData={makeOpenData({ openPositions: [makePosition()] })}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    const quickLot = (await screen.findByTestId('quick-lot-input')) as HTMLInputElement;
    const ticketLot = (await screen.findByLabelText('Lot size')) as HTMLInputElement;
    expect(screen.getByTestId('total-floating-pnl-chip')).toHaveTextContent('+85.00 USD');

    fireEvent.change(quickLot, { target: { value: '0.15' } });
    expect(ticketLot.value).toBe('0.15');
    expect(client.updateSessionChartState).toHaveBeenCalledWith('ses-6b-1', {
      ticket_prefs: expect.objectContaining({ last_lot: '0.15' }),
    });

    // Click Quick BUY with one-click OFF -> opens Confirmation modal
    fireEvent.click(screen.getByTestId('quick-buy-btn'));
    expect(await screen.findByRole('dialog', { name: /Confirm Order/i })).toBeInTheDocument();
    expect(client.placeTradingOrder).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Confirm BUY/i }));
    await waitFor(() => {
      expect(client.placeTradingOrder).toHaveBeenCalledWith(
        expect.objectContaining({ side: 'buy', order_type: 'market', volume: '0.15' }),
      );
    });

    // Risk-locked disables quick buttons with reason tooltip
    rerender(
      <ChartPage
        key="ses-locked"
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradePanelOpen={true}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        initialSessionOpenData={makeOpenData({ riskLocked: true })}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );
    expect(await screen.findByTestId('quick-buy-btn')).toBeDisabled();
    expect(screen.getByTestId('quick-sell-btn')).toBeDisabled();
  });

  it('handles chart SL drag, wrong-side rejection, Esc cancel, rollback on error, context menu, Position Tool, rewind & settings', async () => {
    const wsListeners = new Set<(env: WsEnvelope) => void>();
    const onUpdateTradingSettings = vi.fn().mockResolvedValue(undefined);
    const client = makeMockClient({
      modifyTradingPosition: vi.fn().mockRejectedValue(new Error('Backend rejected level')),
    });

    render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        wsState="connected"
        tradePanelOpen={true}
        bottomDockOpen={true}
        bottomDockTab="positions"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        initialSessionOpenData={makeOpenData({
          openPositions: [makePosition({ sl: '2638.00', tp: '2660.00' })],
          pendingOrders: [makePendingOrder()],
        })}
        onSubscribeWs={(cb) => {
          wsListeners.add(cb);
          return () => wsListeners.delete(cb);
        }}
        onUpdateTradingSettings={onUpdateTradingSettings}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    const canvasHost = await screen.findByTestId('chart-canvas-host');
    vi.spyOn(canvasHost, 'getBoundingClientRect').mockReturnValue({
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

    // Inject mock hit-test on attached primitive (SL line at y=220 corresponds to price 2638.00)
    const prim = mockChartControl.attachedPrimitives[0] as TradingChartOverlayPrimitive | undefined;
    expect(prim).toBeDefined();
    if (!prim) throw new Error('primitive missing');

    // Simulate hitTestOverlay returning SL line at y=220
    const hitSpy = vi.spyOn(prim, 'hitTestOverlay').mockImplementation((_x, y) => {
      if (Math.abs(y - 220) < 10) {
        return {
          type: 'drag-line',
          id: 'pos-sl-pos-1',
          ownerId: 'pos-1',
          ownerKind: 'position',
          field: 'sl',
          priceStr: '2638.00',
          priceNum: 2638,
          cursor: 'ns-resize',
        };
      }
      return null;
    });

    // 1) Drag SL & cancel with Escape -> zero PATCH calls & unlocks interaction
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 300, clientY: 220 });
    expect(mockChartControl.applyOptions).toHaveBeenCalledWith({
      handleScroll: false,
      handleScale: false,
    });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 200 }); // 2640.00
    expect(await screen.findByTestId('chart-drag-badge')).toHaveTextContent('2640.00');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(window, { clientX: 300, clientY: 200 });
    expect(client.modifyTradingPosition).not.toHaveBeenCalled();
    expect(mockChartControl.applyOptions).toHaveBeenCalledWith({
      handleScroll: true,
      handleScale: true,
    });

    // 2) Wrong-side SL drag shows red badge and blocks drop
    (client.previewTradingOrder as ReturnType<typeof vi.fn>).mockImplementation(
      async (req: { position_id?: string; sl?: string }) => {
        if (req.position_id === 'pos-1' && req.sl === '2655.00') {
          return makePreview({
            valid: false,
            rejection_code: 'INVALID_STOP_LOSS',
            rejection_reason: 'BUY SL must be below current bid',
          });
        }
        return makePreview({ valid: true, sl: req.sl ?? '2640.00', sl_pips: '50.0', pnl_at_sl: '-50.00' });
      },
    );
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 300, clientY: 220 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 50 }); // 2655.00 (> bid)
    await waitFor(() => {
      expect(screen.getByTestId('chart-drag-badge')).toHaveTextContent('BUY SL must be below current bid');
    });
    expect(screen.getByTestId('chart-drag-badge')).toHaveClass('is-invalid');
    fireEvent.pointerUp(window, { clientX: 300, clientY: 50 });
    expect(client.modifyTradingPosition).not.toHaveBeenCalled();

    // 3) Valid drop outside chart bounds cancels cleanly
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 300, clientY: 220 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: -20 });
    expect(await screen.findByTestId('chart-drag-badge')).toHaveTextContent('Outside chart — drop cancels');
    fireEvent.pointerUp(window, { clientX: 300, clientY: -20 });
    expect(client.modifyTradingPosition).not.toHaveBeenCalled();

    // 4) Valid drop triggers optimistic PATCH and rolls back when backend throws
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 300, clientY: 220 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 200 });
    await waitFor(() => {
      expect(screen.getByTestId('chart-drag-badge')).toHaveTextContent('-50.00 USD');
    });
    fireEvent.pointerUp(window, { clientX: 300, clientY: 200 });
    await waitFor(() => {
      expect(client.modifyTradingPosition).toHaveBeenCalledWith(
        'pos-1',
        expect.objectContaining({ sl: '2640.00' }),
      );
    });
    // Rolled back & error toast shown
    expect(await screen.findByText(/Modify Position Failed/i)).toBeInTheDocument();

    // 4b) Entry-tag click selects position in BottomDock & Pending cancel button cancels order
    hitSpy.mockImplementation((_x, y) => {
      if (Math.abs(y - 150) < 10) {
        return {
          type: 'select-position',
          id: 'pos-entry-pos-1',
          positionId: 'pos-1',
          cursor: 'pointer',
          rect: { x: 700, y: 140, w: 180, h: 20 },
        };
      }
      if (Math.abs(y - 180) < 10) {
        return {
          type: 'cancel-order',
          orderId: 'ord-lim-1',
          cursor: 'pointer',
          rect: { x: 860, y: 170, w: 20, h: 20 },
        };
      }
      return null;
    });
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 750, clientY: 150 });
    await waitFor(() => {
      const dockRow = document.querySelector('[data-slot="bottom-dock"] tr.dock-row-selected');
      expect(dockRow?.textContent).toContain('pos-1');
    });
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 870, clientY: 180 });
    await waitFor(() => {
      expect(client.cancelTradingOrder).toHaveBeenCalledWith('ord-lim-1', 'rep-6b-1');
    });

    hitSpy.mockRestore();

    // 5) Right-click context menu at 2642.00 (below bid 2650 -> Buy Limit & Sell Stop enabled, Phase 9 Alert disabled)
    fireEvent.contextMenu(canvasHost, { clientX: 250, clientY: 180 });
    const ctxMenu = await screen.findByTestId('chart-order-context-menu');
    expect(ctxMenu).toBeInTheDocument();
    expect(screen.getByTestId('ctx-order-buy_limit')).toBeEnabled();
    expect(screen.getByTestId('ctx-order-buy_stop')).toBeDisabled();
    expect(screen.getByTestId('ctx-order-set_alert')).toBeDisabled();
    fireEvent.click(screen.getByTestId('ctx-order-buy_limit'));
    expect(await screen.findByRole('dialog', { name: /Confirm Order/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Cancel order confirmation/i }));

    // 6) Long Position Tool placement + rewind cleanup
    fireEvent.click(screen.getByTestId('tool-long-position'));
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 320, clientY: 160 }); // 2644.00
    expect(await screen.findByTestId('position-tool-bar')).toBeInTheDocument();
    expect(client.previewPositionTool).toHaveBeenCalledWith(
      expect.objectContaining({ side: 'buy', entry_price: '2644.00' }),
    );

    // Emit trading.rewound WS message -> Position Tool clears cleanly
    act(() => {
      for (const listener of wsListeners) {
        listener({
          type: 'event',
          channel: 'trading.rewound',
          ts: Date.now(),
          payload: {
            replay_id: 'rep-6b-1',
            runtime_id: 'rt-6b-1',
            seq: 2,
            to_cursor_utc: '2025-01-06T08:03:00Z',
            state: makeOpenData({ openPositions: [], pendingOrders: [] }).trading_state,
          },
        });
      }
    });
    await waitFor(() => {
      expect(screen.queryByTestId('position-tool-bar')).not.toBeInTheDocument();
    });

    // 7) Chart Settings Trade Overlay toggles call onUpdateTradingSettings cleanly
    fireEvent.click(screen.getByLabelText('Chart settings'));
    const overlaySection = await screen.findByTestId('chart-trade-overlay-settings');
    expect(overlaySection).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pips' }));
    expect(onUpdateTradingSettings).toHaveBeenCalledWith({ chart_trade_label_mode: 'pips' });
  });

  it('draws inline [TP] and [SL] handles on unprotected position and pending order tags and lets users drag brackets out', async () => {
    const prim = new TradingChartOverlayPrimitive();
    const drawnTexts: Array<{ text: string; x: number; y: number }> = [];
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arcTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      arc: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn((txt: string, x: number, y: number) => drawnTexts.push({ text: txt, x, y })),
      measureText: vi.fn((txt: string) => ({ width: txt.length * 6.5 })),
      font: '',
      textBaseline: 'alphabetic',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    const mockTarget = {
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
          context: mockCtx,
          mediaSize: { width: 900, height: 420 },
          bitmapSize: { width: 900, height: 420 },
          horizontalPixelRatio: 1,
          verticalPixelRatio: 1,
        }),
    };

    prim.attached({
      chart: { timeScale: () => ({ timeToCoordinate: () => 250 }) } as unknown as IChartApiBase<Time>,
      series: {
        priceToCoordinate: (p: number) => 200 - (p - 2645) * 10,
        coordinateToPrice: (y: number) => 2645 + (200 - y) / 10,
      } as unknown as ISeriesApi<SeriesType, Time>,
      requestUpdate: vi.fn(),
      horzScaleBehavior: {} as never,
    });

    const baseSnap: TradingOverlaySnapshot = {
      enabled: true,
      readOnly: false,
      disabled: false,
      theme: 'dark',
      symbol: 'XAUUSD',
      timeframe: '1m',
      digits: 2,
      lotStep: '0.01',
      currency: 'USD',
      cursorUtc: '2025-01-06T08:10:00Z',
      quote: makeQuote(),
      rules: null,
      openPositions: [makePosition({ sl: null, tp: null })],
      pendingOrders: [makePendingOrder({ sl: null, tp: null, price: '2638.00' })],
      closedPositions: [],
      historyOrders: [],
      selectedPositionId: 'pos-1',
      showTradeLines: true,
      labelMode: 'both',
      showTradeMarkers: false,
      showPendingMarkers: false,
      draftOrder: null,
      positionTool: null,
      activeDrag: null,
      hoveredTargetId: null,
      hoveredBarTimes: [],
    };

    prim.setState(baseSnap);
    const view = prim.paneViews()[0];
    if (!view) throw new Error('missing view');
    view.renderer()?.draw(mockTarget as never);

    // Expect both TP and SL chips rendered next to position entry AND pending order entry
    const posY = 200; // open_price 2645 -> y = 200
    const ordY = 270; // price 2638 -> y = 270
    const tpPosText = drawnTexts.find((d) => d.text === 'TP' && Math.abs(d.y - posY) < 10);
    const slPosText = drawnTexts.find((d) => d.text === 'SL' && Math.abs(d.y - posY) < 10);
    const tpOrdText = drawnTexts.find((d) => d.text === 'TP' && Math.abs(d.y - ordY) < 10);
    const slOrdText = drawnTexts.find((d) => d.text === 'SL' && Math.abs(d.y - ordY) < 10);
    expect(tpPosText).toBeDefined();
    expect(slPosText).toBeDefined();
    expect(tpOrdText).toBeDefined();
    expect(slOrdText).toBeDefined();

    // Hit test on [TP] and [SL] handles returns ns-resize drag-line with ownerKind position/order
    const tpPosHit = tpPosText ? prim.hitTestOverlay(tpPosText.x + 2, posY) : null;
    const slPosHit = slPosText ? prim.hitTestOverlay(slPosText.x + 2, posY) : null;
    const slOrdHit = slOrdText ? prim.hitTestOverlay(slOrdText.x + 2, ordY) : null;
    expect(tpPosHit).toMatchObject({
      type: 'drag-line',
      ownerKind: 'position',
      ownerId: 'pos-1',
      field: 'tp',
      priceStr: '2645.00',
      cursor: 'ns-resize',
    });
    expect(slPosHit).toMatchObject({
      type: 'drag-line',
      ownerKind: 'position',
      ownerId: 'pos-1',
      field: 'sl',
      priceStr: '2645.00',
      cursor: 'ns-resize',
    });
    expect(slOrdHit).toMatchObject({
      type: 'drag-line',
      ownerKind: 'order',
      ownerId: 'ord-lim-1',
      field: 'sl',
      priceStr: '2638.00',
      cursor: 'ns-resize',
    });

    // While dragging SL out from Entry, live dashed SL line renders and [SL] handle hides while [TP] remains
    drawnTexts.length = 0;
    prim.setState({
      ...baseSnap,
      activeDrag: {
        ownerId: 'pos-1',
        ownerKind: 'position',
        field: 'sl',
        originalPriceStr: '2645.00',
        currentPriceStr: '2640.00',
        currentPriceNum: 2640,
        valid: true,
        rejectionReason: null,
        badgeText: '-50.00 USD · -50.0p',
        pipsText: '-50.0p',
        pnlText: '-50.00 USD',
        rrText: null,
        pointerX: 400,
        pointerY: 250,
      },
    });
    view.renderer()?.draw(mockTarget as never);
    expect(drawnTexts.some((d) => d.text.includes('SL 2640.00'))).toBe(true);
    expect(drawnTexts.some((d) => d.text === 'SL' && Math.abs(d.y - posY) < 10)).toBe(false);
    expect(drawnTexts.some((d) => d.text === 'TP' && Math.abs(d.y - posY) < 10)).toBe(true);

    // Read-only mode omits interactive [TP]/[SL] handles completely
    drawnTexts.length = 0;
    prim.setState({ ...baseSnap, readOnly: true, activeDrag: null });
    view.renderer()?.draw(mockTarget as never);
    expect(drawnTexts.some((d) => d.text === 'TP' || d.text === 'SL')).toBe(false);

    // End-to-end controller commit test: dragging [SL] from Entry commits PATCH /positions/{id}
    const client = makeMockClient({
      modifyTradingPosition: vi.fn().mockImplementation(async (_pid, payload) => {
        const nextPos = makePosition({ sl: payload.sl ?? null, tp: null });
        return {
          position: nextPos,
          state: makeOpenData({ openPositions: [nextPos] }).trading_state,
        };
      }),
    });
    render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        wsState="connected"
        tradePanelOpen={true}
        bottomDockOpen={false}
        bottomDockTab="positions"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        initialSessionOpenData={makeOpenData({ openPositions: [makePosition({ sl: null, tp: null })] })}
        onSubscribeWs={() => () => undefined}
        onUpdateTradingSettings={vi.fn().mockResolvedValue(undefined)}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    const canvasHost = await screen.findByTestId('chart-canvas-host');
    vi.spyOn(canvasHost, 'getBoundingClientRect').mockReturnValue({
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
    const mountedPrim = mockChartControl.attachedPrimitives[0] as TradingChartOverlayPrimitive;
    vi.spyOn(mountedPrim, 'hitTestOverlay').mockImplementation((x, y) =>
      x > 650 && Math.abs(y - 200) < 10
        ? {
            type: 'drag-line',
            id: 'pos-pos-1-add-sl',
            ownerId: 'pos-1',
            ownerKind: 'position',
            field: 'sl',
            priceStr: '2645.00',
            priceNum: 2645,
            cursor: 'ns-resize',
          }
        : null,
    );
    fireEvent.pointerDown(canvasHost, { button: 0, clientX: 700, clientY: 200 });
    fireEvent.pointerMove(window, { clientX: 700, clientY: 250 }); // price 2635.00 in mock scale (2660 - 250*0.1)
    fireEvent.pointerUp(window, { clientX: 700, clientY: 250 });

    await waitFor(() => {
      expect(client.modifyTradingPosition).toHaveBeenCalledWith(
        'pos-1',
        expect.objectContaining({ sl: '2635.00' }),
      );
    });
  });
});
