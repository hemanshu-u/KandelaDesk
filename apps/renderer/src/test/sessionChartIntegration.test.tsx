import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  KandelaDesktopBridge,
  SessionEndResponse,
  SessionOpenResponse,
  SessionRecord,
  SessionSummary,
  SidecarStatusSnapshot,
  WsEnvelope,
} from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { chartClickHandlers } = vi.hoisted(() => ({
  chartClickHandlers: [] as Array<(param: { time?: unknown; point?: { x?: number; y?: number } }) => void>,
}));

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: () => ({
      applyOptions: vi.fn(),
      addSeries: () => ({ setData: vi.fn(), update: vi.fn(), applyOptions: vi.fn() }),
      removeSeries: vi.fn(),
      panes: () => [{ setHeight: vi.fn() }, { setHeight: vi.fn() }],
      priceScale: () => ({ applyOptions: vi.fn() }),
      timeScale: () => ({
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
        getVisibleRange: () => null,
        timeToCoordinate: () => 120,
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
      }),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      subscribeClick: (
        cb: (param: { time?: unknown; point?: { x?: number; y?: number } }) => void,
      ) => {
        chartClickHandlers.push(cb);
      },
      unsubscribeClick: (
        cb: (param: { time?: unknown; point?: { x?: number; y?: number } }) => void,
      ) => {
        const idx = chartClickHandlers.indexOf(cb);
        if (idx >= 0) chartClickHandlers.splice(idx, 1);
      },
      remove: vi.fn(),
    }),
  };
});

import { KandelaApiClient } from '../api/client';
import { App } from '../App';
import { ChartPage } from '../pages/ChartPage';

function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: overrides.id ?? 'sess-chart-1',
    name: overrides.name ?? 'NY Session - XAUUSD',
    strategy_name: overrides.strategy_name ?? 'ORB Strategy',
    notes: '',
    tags: [],
    symbol: overrides.symbol ?? 'XAUUSD',
    timeframe_last_used: '1H',
    date_range_start_utc: '2026-06-01T00:00:00Z',
    date_range_end_utc: '2026-07-01T00:00:00Z',
    replay_start_utc: '2026-06-01T00:00:00Z',
    status: overrides.status ?? 'active',
    pre_archive_status: null,
    end_reason: overrides.end_reason ?? null,
    account_config: { starting_balance: '10000.00', currency: 'USD', leverage: 100, mode: 'hedging' },
    cost_config: {},
    risk_config: {},
    challenge_config: {},
    conversion_rates: {},
    schema_version: 1,
    data_version: 1,
    created_at_utc: '2026-12-01T08:00:00Z',
    updated_at_utc: '2026-12-01T09:00:00Z',
    last_opened_at_utc: '2026-12-01T09:00:00Z',
    ended_at_utc: overrides.ended_at_utc ?? null,
    summary: overrides.summary,
  };
}

function makeSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    net_pnl: '250.00',
    return_percent: '2.50',
    gross_pnl: '250.00',
    total_trades: 3,
    winning_trades: 2,
    losing_trades: 1,
    win_rate_percent: '66.67',
    profit_factor: '2.00',
    max_drawdown_money: '50.00',
    max_drawdown_percent: '0.50',
    total_commission: '0.00',
    total_swap: '0.00',
    total_spread_cost: '0.00',
    total_slippage_cost: '0.00',
    total_costs: '0.00',
    days_simulated: 10,
    open_trades_count: 0,
    closed_at_end_count: 0,
    final_balance: '10250.00',
    final_equity: '10250.00',
    progress_percent: 100,
    cursor_utc: '2026-07-01T00:00:00Z',
    equity_sparkline: [],
    ...overrides,
  };
}

function makeOpenData(readOnly = false): SessionOpenResponse {
  return {
    session: makeSession({
      status: readOnly ? 'ended' : 'active',
      end_reason: readOnly ? 'manual' : null,
      summary: makeSummary(),
    }),
    read_only: readOnly,
    warnings: [],
    replay_state: {
      state: {
        replay_id: 'rep-s1',
        symbol: 'XAUUSD',
        cursor_utc: '2026-06-15T12:00:00Z',
        replay_time_utc: '2026-06-15T12:01:00Z',
        native_resolution_at_cursor: '1m',
        status: 'paused',
        speed: 1,
        speed_mode: 'bars_per_sec',
        step_unit: 'native',
        viewed_timeframe: '1H',
        data_version: 1,
        seq: 1,
        range_start_utc: '2026-06-01T00:00:00Z',
        range_end_utc: '2026-07-01T00:00:00Z',
        range_end_close_utc: '2026-07-01T00:01:00Z',
        last_bar: null,
      },
      tail_candle: null,
      available_timeframes: ['1m', '5m', '15m', '30m', '1H', '4H', '1D'],
    },
    trading_state: {
      runtime_id: 'rt-s1',
      replay_id: 'rep-s1',
      symbol: 'XAUUSD',
      symbols: ['XAUUSD'],
      status: readOnly ? 'finished' : 'active',
      bound_data_version: 1,
      runtime_seq: 1,
      replay_seq: 1,
      cursor_utc: '2026-06-15T12:00:00Z',
      replay_time_utc: '2026-06-15T12:01:00Z',
      account: {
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
        updated_at_utc: '2026-06-15T12:00:00Z',
        commission_total: '0.00',
        swap_total: '0.00',
        spread_cost_total: '0.00',
        slippage_cost_total: '0.00',
        gross_realized_pnl: '0.00',
        net_realized_pnl: '0.00',
        realized_pnl: '0.00',
        margin_call_active: false,
        risk_locked: false,
        challenge_status: 'disabled',
      },
      open_positions: [],
      pending_orders: [],
      checkpoint_count: 1,
      journal_count: 0,
    },
    chart_state: { timeframe: '1H', scale_mode: 'normal' },
    saved_at_utc: '2026-12-01T09:00:00Z',
    state_version: 1,
  };
}

function makeMockFetch() {
  return vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/api/v1/instruments')) {
      return new Response(
        JSON.stringify({
          instruments: [
            {
              instrument: {
                symbol: 'XAUUSD',
                display_name: 'Gold Spot',
                asset_class: 'commodities',
                digits: 2,
                pip_size: 0.01,
                tick_size: 0.01,
                tick_value: 1,
                contract_size: 100,
                lot_min: 0.01,
                lot_max: 100,
                lot_step: 0.01,
                base_currency: 'XAU',
                quote_currency: 'USD',
              },
              has_data: true,
            },
          ],
          presets: [],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/api/v1/data/library')) {
      return new Response(JSON.stringify({ symbols: [{ symbol: 'XAUUSD', total_rows: 1000 }] }), {
        status: 200,
      });
    }
    if (url.includes('/api/v1/chart/range')) {
      return new Response(
        JSON.stringify({
          symbol: 'XAUUSD',
          first_bar_utc: '2026-06-01T00:00:00Z',
          last_bar_utc: '2026-07-01T00:00:00Z',
          available_resolutions: ['1m'],
          data_version: 1,
        }),
        { status: 200 },
      );
    }
    if (url.includes('/api/v1/chart/coverage')) {
      return new Response(
        JSON.stringify({
          symbol: 'XAUUSD',
          data_version: 1,
          anchor: { tz: 'America/New_York', time: '17:00' },
          timeframes: [
            { timeframe: '1H', status: 'available', finest_native_resolutions: ['1m'], spans: [], unavailable_ranges: [] },
            { timeframe: '4H', status: 'available', finest_native_resolutions: ['1m'], spans: [], unavailable_ranges: [] },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes('/api/v1/chart/candles')) {
      return new Response(
        JSON.stringify({
          symbol: 'XAUUSD',
          timeframe: '1H',
          anchor: { tz: 'America/New_York', time: '17:00' },
          data_version: 1,
          count: 1,
          has_more_left: false,
          time: [1781524800],
          open: [2650],
          high: [2660],
          low: [2645],
          close: [2655],
          volume: [100],
          spread: [null],
          spread_max: [null],
          partial: [false],
          anchor_mismatch: [false],
          native_resolution: ['1m'],
          native_resolution_by_range: [],
          unavailable_ranges: [],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/api/v1/replay/seek')) {
      return new Response(
        JSON.stringify({
          state: { ...makeOpenData().replay_state.state, seq: 2, cursor_utc: '2026-06-10T00:00:00Z' },
          revealed_bars: [],
          events: [],
          tail_candle: null,
          available_timeframes: ['1m', '5m', '15m', '30m', '1H', '4H', '1D'],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/api/v1/replay/step')) {
      return new Response(
        JSON.stringify({
          state: { ...makeOpenData().replay_state.state, seq: 2, status: 'paused' },
          revealed_bars: [],
          events: [],
          tail_candle: null,
          available_timeframes: ['1m', '5m', '15m', '30m', '1H', '4H', '1D'],
        }),
        { status: 200 },
      );
    }
    if (url.includes('/api/v1/sessions/') && url.endsWith('/end')) {
      const endRes: SessionEndResponse = {
        session: makeSession({ status: 'ended', end_reason: 'end_of_data', summary: makeSummary() }),
        summary: makeSummary(),
        trades: [],
        equity_curve: [],
      };
      return new Response(JSON.stringify(endRes), { status: 200 });
    }
    if (url.endsWith('/api/v1/sessions/close-active')) {
      return new Response(JSON.stringify({ active: false }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
}

describe('ChartPage Session Integration (Phase 5 Step 6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays SessionHeader, locks symbol selector, updates live balance via WS, handles End-of-Range & Back to Dashboard', async () => {
    const fetchMock = makeMockFetch();
    const client = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' }, fetchMock);
    const listeners = new Set<(env: WsEnvelope) => void>();
    const onReturn = vi.fn();

    render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="dark"
        wsState="connected"
        initialSessionOpenData={makeOpenData(false)}
        onSubscribeWs={(fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        }}
        onReturnToDashboard={onReturn}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    // Session header displays strategy, name, Balance, Equity, and locks symbol selector
    expect(await screen.findByText('ORB Strategy')).toBeInTheDocument();
    expect(screen.getByText('NY Session - XAUUSD')).toBeInTheDocument();
    expect(screen.getByLabelText('Chart symbol')).toBeDisabled();

    // trading.update WS live updates Balance & Equity
    act(() => {
      for (const fn of listeners) {
        fn({
          type: 'trading.update',
          channel: 'trading.update',
          ts: Date.now(),
          payload: {
            runtime_id: 'rt-s1',
            replay_id: 'rep-s1',
            symbol: 'XAUUSD',
            seq: 2,
            runtime_seq: 2,
            status: 'active',
            cursor_utc: '2026-06-15T12:05:00Z',
            bar_close_utc: '2026-06-15T12:06:00Z',
            account: {
              ...makeOpenData().trading_state.account,
              balance: '10120.50',
              equity: '10240.00',
            },
          },
        });
      }
    });

    expect(await screen.findByText('10,120.50')).toBeInTheDocument();
    expect(await screen.findByText('10,240.00')).toBeInTheDocument();

    // End of range WS opens EndOfRangeDialog -> Finish Session transitions to Results + Read-Only
    act(() => {
      for (const fn of listeners) {
        fn({
          type: 'session.end_of_range',
          channel: 'session.end_of_range',
          ts: Date.now(),
          payload: {
            session_id: 'sess-chart-1',
            replay_id: 'rep-s1',
            cursor_utc: '2026-07-01T00:00:00Z',
            open_trades_count: 1,
          },
        });
      }
    });

    expect(await screen.findByText('Reached End of Range')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish Session' }));

    const resultsDialog = await screen.findByRole('dialog', { name: 'Session Results' });
    fireEvent.click(within(resultsDialog).getByRole('button', { name: 'Back to Dashboard' }));
    await waitFor(() => {
      expect(onReturn).toHaveBeenCalledTimes(1);
    });
  });

  it('enforces read-only replay controls on ended session while still allowing Jump scrubbing', async () => {
    const fetchMock = makeMockFetch();
    const client = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' }, fetchMock);

    render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="light"
        wsState="connected"
        initialSessionOpenData={makeOpenData(true)}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    expect(await screen.findByText(/Ended · Read-Only/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play replay' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Step forward 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Step back 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next day open' })).toBeDisabled();

    // Jump scrubbing stays enabled on ended sessions!
    const jumpBtn = screen.getByRole('button', { name: 'Jump replay cursor' });
    expect(jumpBtn).not.toBeDisabled();

    fireEvent.click(jumpBtn);
    const jumpInput = screen.getByPlaceholderText('DD-MM-YYYY HH:MM');
    fireEvent.change(jumpInput, { target: { value: '10-06-2026 12:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/replay/seek'),
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  it('supports Replay toolbar toggle, Select bar pick-mode, Select date/time seek, and trading.rewound in active sessions', async () => {
    const fetchMock = makeMockFetch();
    const client = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' }, fetchMock);
    const listeners = new Set<(env: WsEnvelope) => void>();

    render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="dark"
        wsState="connected"
        initialSessionOpenData={makeOpenData(false)}
        onSubscribeWs={(fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        }}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    expect(await screen.findByText('ORB Strategy')).toBeInTheDocument();

    // Top Replay button toggles the bottom Replay controls bar cleanly in active session mode
    const replayToggle = screen.getByRole('button', { name: 'Replay' });
    expect(replayToggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Bar replay controls')).toBeInTheDocument();

    fireEvent.click(replayToggle);
    expect(replayToggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByLabelText('Bar replay controls')).not.toBeInTheDocument();

    fireEvent.click(replayToggle);
    expect(replayToggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Bar replay controls')).toBeInTheDocument();

    // Select bar + options dropdown stay enabled and seek within active session
    const selectBarBtn = screen.getByRole('button', { name: 'Select bar' });
    const selectOptionsBtn = screen.getByRole('button', { name: 'Select bar options' });
    expect(selectBarBtn).not.toBeDisabled();
    expect(selectOptionsBtn).not.toBeDisabled();

    // Picking a candle on the chart uses /api/v1/replay/seek (never /replay/start)
    fireEvent.click(selectBarBtn);
    expect(screen.getByTestId('replay-status-pill')).toHaveTextContent('Click a candle');

    await act(async () => {
      for (const cb of chartClickHandlers) {
        cb({ time: 1781136000, point: { x: 120, y: 80 } });
      }
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/replay/seek'),
        expect.objectContaining({ method: 'POST' }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/replay/start'),
      expect.anything(),
    );

    // Select date and time option from the chevron menu also seeks cleanly
    fireEvent.click(selectOptionsBtn);
    expect(screen.queryByRole('menuitem', { name: /Resume/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Select date and time' }));

    const jumpStartInput = screen.getByPlaceholderText('DD-MM-YYYY HH:MM');
    fireEvent.change(jumpStartInput, { target: { value: '12-06-2026 12:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Jump Replay' }));

    await waitFor(() => {
      const seekCalls = fetchMock.mock.calls.filter(([u]) =>
        String(u).endsWith('/api/v1/replay/seek'),
      );
      expect(seekCalls.length).toBeGreaterThanOrEqual(2);
    });

    // trading.rewound WS message refreshes account balance/equity in SessionHeader
    act(() => {
      for (const fn of listeners) {
        fn({
          type: 'trading.rewound',
          channel: 'trading.rewound',
          ts: Date.now(),
          payload: {
            replay_id: 'rep-s1',
            from_cursor_utc: '2026-06-15T12:00:00Z',
            to_cursor_utc: '2026-06-10T00:00:00Z',
            to_bar_close_utc: '2026-06-10T00:01:00Z',
            restored_checkpoint_cursor_utc: '2026-06-10T00:00:00Z',
            replayed_bars: 0,
            replayed_commands: 0,
            discarded_commands: 1,
            seq: 3,
            state: {
              ...makeOpenData().trading_state,
              account: {
                ...makeOpenData().trading_state.account,
                balance: '9950.00',
                equity: '9950.00',
              },
            },
          },
        });
      }
    });

    expect(screen.getAllByText('9,950.00').length).toBeGreaterThanOrEqual(1);
  });

  it('opens sessions inside Dashboard view while keeping Main Chart separate in pure Explorer mode', async () => {
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    class LocalWs {
      readyState = 1;
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onclose: ((ev: unknown) => void) | null = null;
      constructor() {
        queueMicrotask(() => this.onopen?.({}));
      }
      send = vi.fn();
      close = vi.fn();
    }
    globalThis.WebSocket = LocalWs as unknown as typeof WebSocket;

    const sessionRec = makeSession({ id: 'sess-sep-1', name: 'London Breakout', status: 'paused' });
    const openPayload: SessionOpenResponse = {
      ...makeOpenData(false),
      session: { ...sessionRec, status: 'active' },
    };

    const requestedUrls: string[] = [];
    const baseMock = makeMockFetch();
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/api/v1/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_version: '0.1.0',
            backend_version: '0.1.0',
            uptime_seconds: 1,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 7 },
            data_dir: 'C:/data',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/system/info')) {
        return new Response(
          JSON.stringify({
            os: 'Windows',
            os_version: '11',
            architecture: 'x64',
            python_version: '3.13',
            data_dir: 'C:/data',
            db_dir: 'C:/data/db',
            market_dir: 'C:/data/market',
            logs_dir: 'C:/data/logs',
            pid: 1,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'America/New_York', time: '17:00' },
            daily_candle_anchor_label: 'NY 17:00',
            ui_theme: 'dark',
            values: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/sessions/active')) {
        return new Response(JSON.stringify({ active: false }), { status: 200 });
      }
      if (url.includes('/api/v1/sessions/sess-sep-1/open')) {
        return new Response(JSON.stringify(openPayload), { status: 200 });
      }
      if (url.includes('/api/v1/sessions?')) {
        return new Response(
          JSON.stringify({
            items: [sessionRec],
            total: 1,
            limit: 24,
            offset: 0,
            sort_by: 'last_opened',
            sort_desc: true,
            filter_status: null,
            active_session_id: null,
            stats: {
              total_sessions: 1,
              active_sessions: 0,
              paused_sessions: 1,
              draft_sessions: 0,
              ended_sessions: 0,
              archived_sessions: 0,
              total_net_pnl: '0.00',
              best_strategy: 'ORB Strategy',
              best_strategy_net_pnl: '0.00',
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/replay/state')) {
        return new Response(
          JSON.stringify({
            active: false,
            state: null,
            tail_candle: null,
            available_timeframes: [],
            last_position: null,
          }),
          { status: 200 },
        );
      }
      return baseMock(input, init);
    });

    const readySnap: SidecarStatusSnapshot = {
      state: 'ready',
      attempt: 0,
      maxAttempts: 3,
      message: 'Ready',
      config: {
        baseUrl: 'http://127.0.0.1:49999',
        wsUrl: 'ws://127.0.0.1:49999/ws',
        token: 'tok',
        appVersion: '0.1.0',
      },
    };
    const bridge: KandelaDesktopBridge = {
      getSidecarStatus: vi.fn().mockResolvedValue(readySnap),
      onSidecarStatus: vi.fn().mockReturnValue(() => undefined),
      retryBackend: vi.fn().mockResolvedValue(readySnap),
      openLogsFolder: vi.fn().mockResolvedValue({ ok: true, path: 'C:/logs' }),
      getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
      selectFiles: vi.fn().mockResolvedValue([]),
      selectFolder: vi.fn().mockResolvedValue(null),
      saveExportFile: vi.fn().mockResolvedValue({ ok: true }),
    };

    try {
      render(<App bridge={bridge} initialPage="dashboard" />);

      // Open a saved session from Dashboard -> renders inside Dashboard view (not Chart tab)
      const openCardBtn = await screen.findByRole('button', { name: 'Open' });
      fireEvent.click(openCardBtn);

      expect(await screen.findByLabelText('Active session bar')).toBeInTheDocument();
      expect(screen.getByText('London Breakout')).toBeInTheDocument();
      expect(screen.getByLabelText('Chart symbol')).toBeDisabled();

      // Switch to Main Chart -> pure normal Explorer chart (no SessionHeader, symbol unlocked, no replay_id param)
      const callsBeforeMainChart = requestedUrls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      await waitFor(() => {
        expect(screen.queryByLabelText('Active session bar')).not.toBeInTheDocument();
      });
      expect(screen.getByLabelText('Chart symbol')).not.toBeDisabled();

      await waitFor(() => {
        const mainChartCalls = requestedUrls
          .slice(callsBeforeMainChart)
          .filter((u) => u.includes('/api/v1/chart/candles'));
        expect(mainChartCalls.length).toBeGreaterThanOrEqual(1);
        expect(mainChartCalls.every((u) => !u.includes('replay_id='))).toBe(true);
      });

      // Switch back to Dashboard -> resumes right back into the open Backtest Session workspace
      fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
      expect(await screen.findByLabelText('Active session bar')).toBeInTheDocument();
      expect(screen.getByText('London Breakout')).toBeInTheDocument();

      // Session -> Back to Dashboard closes session and returns to Dashboard list
      fireEvent.click(screen.getByRole('button', { name: 'Session menu' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Back to Dashboard/i }));
      expect(await screen.findByText('Dashboard — Backtest Sessions')).toBeInTheDocument();
    } finally {
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('renders a header Back button before strategy chip and returns to Dashboard in one click', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = makeMockFetch();
    try {
      const onReturn = vi.fn();
      render(
        <ChartPage
          apiClient={new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' })}
          displayTimezone="Asia/Kolkata"
          dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
          uiTheme="dark"
          initialSessionOpenData={makeOpenData(true)}
          onReturnToDashboard={onReturn}
          onChangeAnchor={async () => undefined}
          onToggleTheme={() => undefined}
        />,
      );

      const headerBar = await screen.findByLabelText('Active session bar');
      const backBtn = within(headerBar).getByRole('button', { name: 'Back' });
      const strategyChip = within(headerBar).getByText('ORB Strategy');
      expect(
        Boolean(backBtn.compareDocumentPosition(strategyChip) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true);

      fireEvent.click(backBtn);
      await waitFor(() => {
        expect(onReturn).toHaveBeenCalledTimes(1);
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('recovers stale 404 replay_id on Play and re-opens active session when sidecar reconnects', async () => {
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    class LocalWs {
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onclose: ((ev: unknown) => void) | null = null;
      constructor(public url: string) {
        queueMicrotask(() => this.onopen?.({}));
      }
      send = vi.fn();
      close = vi.fn();
    }
    globalThis.WebSocket = LocalWs as unknown as typeof WebSocket;

    const sessionRec = makeSession({ id: 'sess-rec-1', name: 'NOV', strategy_name: 'M5', status: 'paused' });
    let openCount = 0;
    const buildOpenPayload = (replayId: string): SessionOpenResponse => {
      const base = makeOpenData(false);
      return {
        ...base,
        session: { ...sessionRec, status: 'active' },
        replay_state: {
          ...base.replay_state,
          state: {
            ...base.replay_state.state,
            replay_id: replayId,
            status: 'paused',
          },
        },
        ...(base.trading_state
          ? {
              trading_state: {
                ...base.trading_state,
                replay_id: replayId,
              },
            }
          : {}),
      };
    };

    const playReplayIds: string[] = [];
    const candleBaseUrls: string[] = [];
    const baseMock = makeMockFetch();
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/v1/chart/candles')) {
        candleBaseUrls.push(url);
      }
      if (url.endsWith('/api/v1/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_version: '0.1.0',
            backend_version: '0.1.0',
            uptime_seconds: 1,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 7 },
            data_dir: 'C:/data',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/system/info')) {
        return new Response(
          JSON.stringify({
            os: 'Windows',
            os_version: '11',
            architecture: 'x64',
            python_version: '3.13',
            data_dir: 'C:/data',
            db_dir: 'C:/data/db',
            market_dir: 'C:/data/market',
            logs_dir: 'C:/data/logs',
            pid: 1,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'America/New_York', time: '17:00' },
            daily_candle_anchor_label: 'NY 17:00',
            ui_theme: 'dark',
            values: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/sessions/active')) {
        return new Response(JSON.stringify({ active: false }), { status: 200 });
      }
      if (url.includes('/api/v1/sessions/sess-rec-1/open')) {
        openCount += 1;
        const rid =
          openCount === 1 ? 'rep-stale' : openCount === 2 ? 'rep-fresh' : 'rep-reconnected';
        return new Response(JSON.stringify(buildOpenPayload(rid)), { status: 200 });
      }
      if (url.includes('/api/v1/sessions?')) {
        return new Response(
          JSON.stringify({
            items: [sessionRec],
            total: 1,
            limit: 24,
            offset: 0,
            sort_by: 'last_opened',
            sort_desc: true,
            filter_status: null,
            active_session_id: null,
            stats: {
              total_sessions: 1,
              active_sessions: 0,
              paused_sessions: 1,
              draft_sessions: 0,
              ended_sessions: 0,
              archived_sessions: 0,
              total_net_pnl: '0.00',
              best_strategy: 'M5',
              best_strategy_net_pnl: '0.00',
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/play')) {
        const body = init?.body ? (JSON.parse(String(init.body)) as { replay_id?: string }) : {};
        const rid = body.replay_id ?? '';
        playReplayIds.push(rid);
        if (rid === 'rep-stale') {
          return new Response(
            JSON.stringify({
              error: {
                code: 'NOT_FOUND',
                message: "Replay session 'rep-stale' not found.",
                details: {},
              },
            }),
            { status: 404 },
          );
        }
        const openSnap = buildOpenPayload(rid);
        return new Response(
          JSON.stringify({
            state: {
              ...openSnap.replay_state.state,
              status: 'playing',
            },
            tail_candle: null,
            available_timeframes: ['1H'],
          }),
          { status: 200 },
        );
      }
      return baseMock(input, init);
    });

    const statusRef: { listener: ((snap: SidecarStatusSnapshot) => void) | null } = {
      listener: null,
    };
    const readySnap1: SidecarStatusSnapshot = {
      state: 'ready',
      attempt: 0,
      maxAttempts: 3,
      message: 'Ready',
      config: {
        baseUrl: 'http://127.0.0.1:49999',
        wsUrl: 'ws://127.0.0.1:49999/ws',
        token: 'tok1',
        appVersion: '0.1.0',
      },
    };
    const bridge: KandelaDesktopBridge = {
      getSidecarStatus: vi.fn().mockResolvedValue(readySnap1),
      onSidecarStatus: vi.fn().mockImplementation((cb: (s: SidecarStatusSnapshot) => void) => {
        statusRef.listener = cb;
        return () => undefined;
      }),
      retryBackend: vi.fn().mockResolvedValue(readySnap1),
      openLogsFolder: vi.fn().mockResolvedValue({ ok: true, path: 'C:/logs' }),
      getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
      selectFiles: vi.fn().mockResolvedValue([]),
      selectFolder: vi.fn().mockResolvedValue(null),
      saveExportFile: vi.fn().mockResolvedValue({ ok: true }),
    };

    try {
      render(<App bridge={bridge} initialPage="dashboard" />);

      fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
      expect(await screen.findByLabelText('Active session bar')).toBeInTheDocument();
      expect(openCount).toBe(1);

      // Click Play when backend holds stale replay_id -> recovers session & retries Play automatically
      fireEvent.click(screen.getByRole('button', { name: 'Play replay' }));

      await waitFor(() => {
        expect(playReplayIds).toEqual(['rep-stale', 'rep-fresh']);
      });
      expect(screen.queryByText('Play failed')).not.toBeInTheDocument();
      expect(await screen.findByTestId('replay-status-pill')).toHaveTextContent('Playing');

      // Simulate backend recovery onto a new ephemeral port where restarted backend lost RAM state
      expect(statusRef.listener).not.toBeNull();
      act(() => {
        statusRef.listener?.({
          state: 'ready',
          attempt: 0,
          maxAttempts: 3,
          message: 'Ready',
          config: {
            baseUrl: 'http://127.0.0.1:49998',
            wsUrl: 'ws://127.0.0.1:49998/ws',
            token: 'tok2',
            appVersion: '0.1.0',
          },
        });
      });

      await waitFor(() => {
        expect(openCount).toBeGreaterThanOrEqual(3);
        expect(
          candleBaseUrls.some((u) => u.startsWith('http://127.0.0.1:49998') && u.includes('rep-reconnected')),
        ).toBe(true);
      });
      expect(screen.queryByText('Failed to fetch')).not.toBeInTheDocument();
    } finally {
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });
});
