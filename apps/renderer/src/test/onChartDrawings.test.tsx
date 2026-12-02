import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AccountStateSchema,
  ChartDrawingSchema,
  DailyCandleAnchor,
  DrawingBatchRequest,
  DrawingBatchResponse,
  DrawingListResponse,
  SessionOpenResponse,
  SessionRecord,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@trading-astra/shared-types';
import type {
  IChartApiBase,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AstraApiClient } from '../api/client';
import type { DrawingOverlayPrimitive } from '../chart/overlays/DrawingOverlayPrimitive';
import { ChartPage } from '../pages/ChartPage';
import { findHotkeyConflict, resolveTradingHotkeys } from '../trading/hotkeys';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

const mockChartControl = vi.hoisted(() => ({
  applyOptions: vi.fn(),
  attachedPrimitives: [] as ISeriesPrimitive<Time>[],
  coordToPrice: (y: number) => 2350 - y * 0.25,
  priceToCoord: (p: number) => (2350 - p) * 4,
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
        getVisibleRange: () => ({ from: 2290, to: 2360 }),
        setVisibleRange: vi.fn(),
      }),
      timeScale: () => ({
        options: () => ({ barSpacing: 15 }),
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        getVisibleLogicalRange: () => ({ from: 0, to: 40 }),
        getVisibleRange: () => ({ from: 1748822400, to: 1748824800 }),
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
    h.push(op + 3.0);
    l.push(op - 2.0);
    c.push(op + 1.0);
    v.push(10);
    spread.push(0.2);
    smax.push(0.25);
    partial.push(false);
    mismatch.push(false);
    nres.push('1m');
  }
  return {
    t,
    o,
    h,
    l,
    c,
    v,
    spread,
    spread_max: smax,
    partial,
    anchor_mismatch: mismatch,
    native_resolution: nres,
    has_more_left: false,
    coverage: { spans: [], unavailable_ranges: [] },
    daily_candle_anchor: ANCHOR,
    data_version: 1,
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
    id: 'sess-draw-1',
    name: 'Drawing Session',
    strategy_name: 'Breakout',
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
    runtime_id: 'rt-draw-1',
    replay_id: 'rep-draw-1',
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
        replay_id: 'rep-draw-1',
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

function makeMockApiClient(initialDrawings: ChartDrawingSchema[] = []) {
  let dbDrawings = [...initialDrawings];
  const toolDefaults: Record<string, Record<string, unknown>> = {};

  const client = {
    getInstruments: vi.fn(async () => ({
      instruments: [
        {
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
      symbol_range: {
        symbol: 'XAUUSD',
        min_time_utc: '2025-06-02T00:00:00Z',
        max_time_utc: '2025-06-02T05:00:00Z',
        native_resolutions: ['1m'],
        data_version: 1,
      },
      timeframes: {},
    })),
    getChartCandles: vi.fn(async () => makeSampleCandles()),
    setChartSymbolPrefs: vi.fn(async () => ({})),
    getReplayState: vi.fn(async () => ({ active: false, state: null, last_position: null })),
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
    listDrawings: vi.fn(async (): Promise<DrawingListResponse> => ({
      drawings: dbDrawings,
      tool_defaults: toolDefaults,
    })),
    batchMutateDrawings: vi.fn(async (payload: DrawingBatchRequest): Promise<DrawingBatchResponse> => {
      const delSet = new Set<string>(
        (payload.ops ?? [])
          .filter((o): o is typeof o & { drawing_id: string } => o.op === 'delete' && Boolean(o.drawing_id))
          .map((o) => o.drawing_id),
      );
      const next = dbDrawings.filter((d) => !delSet.has(d.id));
      for (const op of payload.ops ?? []) {
        const created = op.create;
        if (op.op === 'upsert' && created) {
          const idx = next.findIndex((d) => d.id === created.id);
          const rec: ChartDrawingSchema = {
            id: created.id ?? `gen-${next.length}`,
            schema_version: 1,
            scope_type: created.scope_type,
            session_id: created.session_id ?? null,
            symbol: created.symbol,
            tool_type: created.tool_type,
            name: created.name ?? '',
            anchors: created.anchors,
            props: created.props ?? {},
            visible_timeframes: created.visible_timeframes ?? [],
            z_order: created.z_order ?? next.length,
            locked: Boolean(created.locked),
            hidden: Boolean(created.hidden),
            created_at_utc: '2025-06-02T00:00:00Z',
            updated_at_utc: '2025-06-02T00:00:00Z',
          };
          if (idx >= 0) next[idx] = rec;
          else next.push(rec);
        }
      }
      if (Array.isArray(payload.ordered_ids)) {
        const orderMap = new Map<string, number>(
          (payload.ordered_ids as string[]).map((id, idx) => [id, idx]),
        );
        next.sort((a, b) => (orderMap.get(a.id) ?? a.z_order ?? 0) - (orderMap.get(b.id) ?? b.z_order ?? 0));
        next.forEach((d, idx) => {
          d.z_order = idx;
        });
      }
      dbDrawings = next;
      return { drawings: next, deleted_ids: [...delSet] };
    }),
    updateDrawingToolDefault: vi.fn(async (toolType: string, props: Record<string, unknown>) => {
      toolDefaults[toolType] = props;
      return { tool_type: toolType, props, updated_at_utc: '2025-06-02T00:00:00Z' };
    }),
  };

  return { client: client as unknown as AstraApiClient, mock: client };
}

afterEach(() => {
  mockChartControl.attachedPrimitives.length = 0;
  vi.restoreAllMocks();
});

describe('Phase 7 On-Chart Drawings UI, Floating Toolbar, Objects Tab & Hotkeys', () => {
  it('supports click-click creation, double-click sticky tool, floating toolbar styling, Fib levels, Text modal, Save as default, Measure, Magnet, Objects tab, Undo/Redo, Copy/Paste & hotkeys', async () => {
    const { client, mock } = makeMockApiClient();
    const updateSettings = vi.fn(async () => {});

    render(
      <ChartPage
        apiClient={client}
        initialSessionOpenData={makeSessionOpen(false)}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        bottomDockOpen={true}
        bottomDockTab="objects"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onUpdateTradingSettings={updateSettings}
        onChangeAnchor={async () => {}}
        onChangeDisplayTimezone={() => {}}
        onToggleUtc={() => {}}
        onToggleTheme={() => {}}
      />,
    );

    const host = await screen.findByTestId('chart-canvas-host');
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 500));

    await waitFor(() => expect(mock.listDrawings).toHaveBeenCalled());

    // 1. Click Trendline -> click-click creation -> auto resets to cursor
    fireEvent.click(screen.getByTestId('tool-trendline'));
    fireEvent.pointerDown(host, { button: 0, clientX: 160, clientY: 160 });
    fireEvent.pointerUp(host, { button: 0, clientX: 160, clientY: 160 });
    fireEvent.pointerDown(host, { button: 0, clientX: 280, clientY: 100 });
    fireEvent.pointerUp(host, { button: 0, clientX: 280, clientY: 100 });

    await waitFor(() => expect(screen.getByTestId('drawing-floating-toolbar')).toBeInTheDocument());
    expect(screen.getByTestId('tool-cursor')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('tab', { name: 'Objects (1)' })).toBeInTheDocument();

    // 2. Style toolbar: change color via Stroke Color popover, save as default via More menu, clone
    fireEvent.click(screen.getByTestId('drawing-tb-color-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Set color #22c55e' }));
    fireEvent.click(screen.getByTestId('drawing-tb-more-btn'));
    fireEvent.click(screen.getByTestId('drawing-save-default-btn'));
    await waitFor(() =>
      expect(mock.updateDrawingToolDefault).toHaveBeenCalledWith(
        'trendline',
        expect.objectContaining({ color: '#22c55e' }),
      ),
    );

    fireEvent.click(screen.getByTestId('drawing-tb-clone'));
    expect(screen.getByRole('tab', { name: 'Objects (2)' })).toBeInTheDocument();

    // 3. Undo / Redo via keyboard shortcuts (Ctrl+Z / Ctrl+Y) and Copy/Paste (Ctrl+C / Ctrl+V)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(screen.getByRole('tab', { name: 'Objects (1)' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(screen.getByRole('tab', { name: 'Objects (2)' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    expect(screen.getByRole('tab', { name: 'Objects (3)' })).toBeInTheDocument();

    // 4. Double-click Horizontal Line tool keeps it sticky across two consecutive clicks
    fireEvent.doubleClick(screen.getByTestId('tool-horizontal_line'));
    fireEvent.pointerDown(host, { button: 0, clientX: 200, clientY: 120 });
    fireEvent.pointerUp(host, { button: 0, clientX: 200, clientY: 120 });
    expect(screen.getByTestId('tool-horizontal_line')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.pointerDown(host, { button: 0, clientX: 220, clientY: 140 });
    fireEvent.pointerUp(host, { button: 0, clientX: 220, clientY: 140 });
    expect(screen.getByRole('tab', { name: 'Objects (5)' })).toBeInTheDocument();
    expect(screen.getByTestId('tool-horizontal_line')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('tool-cursor')).toHaveAttribute('aria-pressed', 'true');

    // 5. Fib Retracement tool + Fib Levels popover configuration
    fireEvent.click(screen.getByTestId('tool-fib_retracement'));
    fireEvent.pointerDown(host, { button: 0, clientX: 150, clientY: 220 });
    fireEvent.pointerMove(host, { clientX: 300, clientY: 90 });
    fireEvent.pointerUp(host, { button: 0, clientX: 300, clientY: 90 });
    fireEvent.click(screen.getByTestId('drawing-fib-levels-btn'));
    expect(screen.getByTestId('drawing-fib-popover')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Objects (6)' })).toBeInTheDocument();

    // 6. Text annotation opens editor modal & saves custom note (and ignores hotkeys while typing!)
    fireEvent.click(screen.getByTestId('tool-text'));
    fireEvent.pointerDown(host, { button: 0, clientX: 250, clientY: 180 });
    fireEvent.pointerUp(host, { button: 0, clientX: 250, clientY: 180 });
    const textarea = await screen.findByLabelText('Annotation text content');
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    fireEvent.change(textarea, { target: { value: 'London Open Sweep' } });
    fireEvent.click(screen.getByTestId('drawing-text-save-btn'));
    expect(screen.getByRole('tab', { name: 'Objects (7)' })).toBeInTheDocument();

    // 7. Temporary Measure tool never saves into Objects count
    fireEvent.click(screen.getByTestId('tool-measure'));
    fireEvent.pointerDown(host, { button: 0, clientX: 140, clientY: 160 });
    fireEvent.pointerMove(host, { clientX: 260, clientY: 100 });
    fireEvent.pointerUp(host, { button: 0, clientX: 260, clientY: 100 });
    expect(screen.getByRole('tab', { name: 'Objects (7)' })).toBeInTheDocument();

    // 8. Objects tab: Trade-hit markers toggle calls onUpdateTradingSettings, and Confirm Delete All clears objects
    fireEvent.click(screen.getByTestId('objects-show-trade-markers-checkbox'));
    expect(updateSettings).toHaveBeenCalledWith({ chart_show_trade_markers: false });

    fireEvent.keyDown(window, { key: 'g', altKey: true });
    expect(screen.getByTestId('tool-magnet')).toHaveAttribute('aria-pressed', 'true');

    expect(screen.getByTestId('tool-brush-disabled')).toBeDisabled();

    const drawingPrim = mockChartControl.attachedPrimitives[1] as DrawingOverlayPrimitive | undefined;
    expect(drawingPrim).toBeDefined();

    // Debounced save persists created drawings before Delete All (count depends on event-loop speed)
    await waitFor(() => expect(mock.batchMutateDrawings).toHaveBeenCalled());
    const callsBeforeDeleteAll = mock.batchMutateDrawings.mock.calls.length;

    fireEvent.click(screen.getByTestId('tool-delete-all'));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Delete All Drawings' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete All' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Objects (0)' })).toBeInTheDocument());

    await waitFor(() =>
      expect(mock.batchMutateDrawings.mock.calls.length).toBeGreaterThan(callsBeforeDeleteAll),
    );
    const lastBatchArg =
      mock.batchMutateDrawings.mock.calls[mock.batchMutateDrawings.mock.calls.length - 1]?.[0];
    const lastOps = lastBatchArg?.ops ?? [];
    expect(lastOps.length).toBeGreaterThan(0);
    expect(lastOps.every((op) => op.op === 'delete')).toBe(true);
  });

  it('enforces read-only ended sessions (drawings visible in Objects tab, editing disabled) and validates hotkey non-collision', async () => {
    const hotkeys = resolveTradingHotkeys(DEFAULT_TRADING_SETTINGS.hotkeys);
    expect(findHotkeyConflict('buy', 'Alt+T', hotkeys)).toContain('Trendline');
    expect(findHotkeyConflict('buy', 'Alt+M', hotkeys)).toContain('Measure');

    const preExisting: ChartDrawingSchema = {
      id: 'ro-1',
      schema_version: 1,
      scope_type: 'session',
      session_id: 'sess-draw-1',
      symbol: 'XAUUSD',
      tool_type: 'trendline',
      name: 'Saved Ended Line',
      anchors: [
        { time_utc: '2025-06-02T00:02:00Z', price: '2305.00' },
        { time_utc: '2025-06-02T00:12:00Z', price: '2315.00' },
      ],
      props: { color: '#38bdf8' },
      visible_timeframes: [],
      z_order: 0,
      locked: false,
      hidden: false,
      created_at_utc: '2025-06-02T00:00:00Z',
      updated_at_utc: '2025-06-02T00:00:00Z',
    };

    const { client, mock } = makeMockApiClient([preExisting]);
    render(
      <ChartPage
        apiClient={client}
        initialSessionOpenData={makeSessionOpen(true)}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        bottomDockOpen={true}
        bottomDockTab="objects"
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onChangeAnchor={async () => {}}
        onChangeDisplayTimezone={() => {}}
        onToggleUtc={() => {}}
        onToggleTheme={() => {}}
      />,
    );

    await waitFor(() => expect(screen.getByText('Saved Ended Line')).toBeInTheDocument());
    expect(screen.getByTestId('tool-trendline')).toBeDisabled();
    expect(screen.getByTestId('tool-delete-all')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Saved Ended Line' })).toBeDisabled();
    expect(screen.queryByTestId('drawing-floating-toolbar')).not.toBeInTheDocument();
    expect(mock.batchMutateDrawings).not.toHaveBeenCalled();
  });
});
