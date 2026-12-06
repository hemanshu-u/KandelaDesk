import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  AccountStateSchema,
  DailyCandleAnchor,
  PositionSchema,
  SessionOpenResponse,
  SessionRecord,
  TradingPreviewResponse,
  TradingQuoteResponse,
  TradingSettingsSchema,
  TradingStateResponse,
  WsEnvelope,
} from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
      subscribeClick: vi.fn(),
      unsubscribeClick: vi.fn(),
      remove: vi.fn(),
    }),
  };
});

import type { KandelaApiClient } from '../api/client';
import { ChartPage } from '../pages/ChartPage';
import { SettingsPage } from '../pages/SettingsPage';
import { DEFAULT_TRADING_HOTKEYS } from '../trading/hotkeys';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

const ANCHOR: DailyCandleAnchor = { tz: 'America/New_York', time: '17:00' };

function makeAccount(overrides: Partial<AccountStateSchema> = {}): AccountStateSchema {
  return {
    currency: 'USD',
    balance: '10000.00',
    equity: '10125.50',
    floating_pnl: '125.50',
    used_margin: '265.00',
    free_margin: '9860.50',
    margin_level: '38.21',
    leverage: 100,
    mode: 'hedging',
    label: '',
    ambiguous_fills: 0,
    updated_at_utc: '2025-01-06T08:05:00Z',
    commission_total: '2.00',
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
    pip_size: '0.01',
    tick_size: '0.01',
    tick_value: '1.00',
    lot_min: '0.01',
    lot_max: '100.00',
    lot_step: '0.01',
    base_currency: 'XAU',
    quote_currency: 'USD',
    margin_currency: 'XAU',
  };
}

function makeOpenPosition(): PositionSchema {
  return {
    id: 'pos-hotkey-1',
    symbol: 'XAUUSD',
    side: 'buy',
    volume: '0.25',
    initial_volume: '0.25',
    open_price: '2645.00',
    current_price: '2650.00',
    open_time: '2025-01-06T07:30:00Z',
    status: 'open',
    sl: null,
    tp: null,
    margin: '661.25',
    commission: '1.00',
    swap: '0.00',
    spread_cost: '0.25',
    slippage_cost: '0.00',
    floating_pnl: '125.00',
    floating_pips: '500.0',
    realized_pnl: '0.00',
    gross_realized_pnl: '0.00',
    net_realized_pnl: '0.00',
    closed_spread_cost: '0.00',
    closed_slippage_cost: '0.00',
    swap_days_charged: 0,
    r_multiple: null,
    mae_money: '-25.00',
    mfe_money: '150.00',
    tag: '',
    comment: '',
    trailing_activated: false,
    break_even_applied: false,
    gap_fill: false,
    intrabar: false,
    ambiguous: false,
  };
}

function makeSessionRecord(readOnly: boolean): SessionRecord {
  return {
    id: 'ses-6a-1',
    name: 'Phase 6A Session',
    strategy_name: 'ORB',
    notes: '',
    tags: [],
    symbol: 'XAUUSD',
    timeframe_last_used: '1H',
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
    created_at_utc: '2026-12-01T00:00:00Z',
    updated_at_utc: '2026-12-01T00:00:00Z',
    last_opened_at_utc: '2026-12-01T00:00:00Z',
    ended_at_utc: null,
  };
}

function makeOpenData(options?: {
  readOnly?: boolean;
  ticketPrefs?: Record<string, unknown>;
  openPositions?: PositionSchema[];
}): SessionOpenResponse {
  const readOnly = Boolean(options?.readOnly);
  const openPositions = options?.openPositions ?? [];
  const tradingState: TradingStateResponse = {
    runtime_id: 'rt-6a',
    replay_id: 'rep-6a',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: readOnly ? 'finished' : 'active',
    bound_data_version: 1,
    runtime_seq: 1,
    replay_seq: 1,
    cursor_utc: '2025-01-06T08:05:00Z',
    replay_time_utc: '2025-01-06T08:06:00Z',
    account: makeAccount(),
    open_positions: openPositions,
    pending_orders: [],
    checkpoint_count: 1,
    journal_count: 0,
  };
  return {
    session: makeSessionRecord(readOnly),
    read_only: readOnly,
    warnings: [],
    replay_state: {
      state: {
        replay_id: 'rep-6a',
        symbol: 'XAUUSD',
        cursor_utc: '2025-01-06T08:05:00Z',
        replay_time_utc: '2025-01-06T08:06:00Z',
        native_resolution_at_cursor: '1m',
        status: 'paused',
        speed: 1,
        speed_mode: 'bars_per_sec',
        step_unit: 'native',
        viewed_timeframe: '1H',
        data_version: 1,
        seq: 1,
        range_start_utc: '2025-01-01T00:00:00Z',
        range_end_utc: '2025-01-31T00:00:00Z',
        range_end_close_utc: '2025-01-31T00:01:00Z',
        last_bar: null,
      },
      tail_candle: null,
      available_timeframes: ['1m', '5m', '15m', '1H', '4H', '1D'],
    },
    trading_state: tradingState,
    chart_state: {
      timeframe: '1H',
      scale_mode: 'normal',
      ticket_prefs: options?.ticketPrefs ?? {},
    },
    saved_at_utc: '2026-12-01T00:00:00Z',
    state_version: 1,
  };
}

function makeMockApiClient(): KandelaApiClient {
  const stateRes = makeOpenData({ openPositions: [makeOpenPosition()] }).trading_state;
  const previewRes: TradingPreviewResponse = {
    valid: true,
    rejection_code: null,
    rejection_reason: null,
    symbol: 'XAUUSD',
    action: 'new_order',
    side: 'buy',
    order_type: 'market',
    volume: '0.25',
    entry_price: '2650.25',
    sl: null,
    tp: null,
    current_bid: '2650.00',
    current_ask: '2650.25',
    spread_price: '0.25',
    required_margin: '662.56',
    projected_used_margin: '927.56',
    free_margin_after: '9197.94',
    margin_level_after: '15.28',
    estimated_open_commission: '1.00',
    estimated_spread_cost: '0.25',
    pnl_at_sl: null,
    pnl_at_tp: null,
    risk_reward_ratio: null,
    pip_value: '0.25',
    pip_value_per_lot: '1.00',
    sl_pips: null,
    tp_pips: null,
  };
  return {
    getInstruments: vi.fn().mockResolvedValue({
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
    getDataLibrary: vi.fn().mockResolvedValue({ symbols: [{ symbol: 'XAUUSD', total_rows: 1000 }] }),
    getChartRange: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      first_bar_utc: '2025-01-01T00:00:00Z',
      last_bar_utc: '2025-01-31T00:00:00Z',
      available_resolutions: ['1m'],
      data_version: 1,
    }),
    getChartCoverage: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      data_version: 1,
      anchor: ANCHOR,
      timeframes: [
        { timeframe: '1H', status: 'available', finest_native_resolutions: ['1m'], spans: [], unavailable_ranges: [] },
      ],
    }),
    getChartCandles: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1H',
      anchor: ANCHOR,
      data_version: 1,
      count: 1,
      has_more_left: false,
      time: [1736150400],
      open: [2650],
      high: [2652],
      low: [2648],
      close: [2651],
      volume: [100],
      spread: [null],
      spread_max: [null],
      partial: [false],
      anchor_mismatch: [false],
      native_resolution: ['1m'],
      native_resolution_by_range: [],
      unavailable_ranges: [],
    }),
    getChartSymbolPrefs: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1H',
      scale_mode: 'normal',
      invert_scale: false,
    }),
    getReplayState: vi.fn().mockResolvedValue({
      active: false,
      state: null,
      tail_candle: null,
      available_timeframes: [],
      last_position: null,
    }),
    updateSessionChartState: vi.fn().mockResolvedValue({ session_id: 'ses-6a-1', chart_state: {} }),
    getTradingState: vi.fn().mockResolvedValue(stateRes),
    getTradingQuote: vi.fn().mockResolvedValue(makeQuote()),
    getTradingEvents: vi.fn().mockResolvedValue({ runtime_id: 'rt-6a', replay_id: 'rep-6a', events: [] }),
    getTradingHistory: vi.fn().mockResolvedValue({
      runtime_id: 'rt-6a',
      replay_id: 'rep-6a',
      closed_positions: [],
      order_history: [],
      total_closed: 0,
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
        pips: '0.0',
      },
    }),
    previewTradingOrder: vi.fn().mockResolvedValue(previewRes),
    closeAllTradingPositions: vi.fn(),
  } as unknown as KandelaApiClient;
}

describe('Phase 6A hotkeys, Settings Trading UI & Session Integration', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('manages Trading Settings, conflict validation against Replay keys, and attribution in SettingsPage', async () => {
    let currentSettings: TradingSettingsSchema = { ...DEFAULT_TRADING_SETTINGS };
    const onUpdateTradingSettings = vi.fn(async (patch: Record<string, unknown>) => {
      currentSettings = {
        ...currentSettings,
        ...(patch as Partial<TradingSettingsSchema>),
        hotkeys: {
          ...currentSettings.hotkeys,
          ...((patch.hotkeys as Record<string, string> | undefined) ?? {}),
        },
      };
    });

    const { rerender } = render(
      <SettingsPage
        uiTheme="dark"
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        tradingSettings={currentSettings}
        onChangeUiTheme={vi.fn()}
        onChangeDisplayTimezone={vi.fn()}
        onToggleUtc={vi.fn()}
        onChangeDailyAnchor={vi.fn().mockResolvedValue(undefined)}
        onUpdateTradingSettings={onUpdateTradingSettings}
      />,
    );

    expect(screen.getByText(/decimal\.js/i)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/One-click trading/i));
    await waitFor(() => {
      expect(onUpdateTradingSettings).toHaveBeenCalledWith({
        one_click_trading: true,
        confirm_order_ticket: false,
      });
    });

    // Attempt colliding hotkey ('Space' is reserved for Replay Play/Pause)
    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    const firstEditBtn = editButtons[0];
    if (!firstEditBtn) throw new Error('Expected hotkey Edit button');
    fireEvent.click(firstEditBtn);
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(await screen.findByText(/Conflicts with reserved shortcut: Replay Play \/ Pause/i)).toBeInTheDocument();

    // Valid non-colliding hotkey ('Shift+Y')
    fireEvent.keyDown(window, { key: 'Y', shiftKey: true });
    await waitFor(() => {
      expect(onUpdateTradingSettings).toHaveBeenLastCalledWith({
        hotkeys: {
          ...DEFAULT_TRADING_HOTKEYS,
          buy: 'Shift+Y',
        },
      });
    });

    rerender(
      <SettingsPage
        uiTheme="dark"
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        tradingSettings={currentSettings}
        onChangeUiTheme={vi.fn()}
        onChangeDisplayTimezone={vi.fn()}
        onToggleUtc={vi.fn()}
        onChangeDailyAnchor={vi.fn().mockResolvedValue(undefined)}
        onUpdateTradingSettings={onUpdateTradingSettings}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/i }));
    await waitFor(() => {
      expect(onUpdateTradingSettings).toHaveBeenLastCalledWith({
        hotkeys: DEFAULT_TRADING_HOTKEYS,
      });
    });
  });

  it('shows Explorer callout with Dashboard link and enforces read-only controls on ended sessions', async () => {
    const client = makeMockApiClient();
    const onReturnToDashboard = vi.fn();

    const { rerender } = render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradePanelOpen={true}
        onReturnToDashboard={onReturnToDashboard}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    expect(await screen.findByText('Explorer Chart Mode')).toBeInTheDocument();
    expect(screen.getByText(/Open or create a session to trade/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open or Create Session' }));
    expect(onReturnToDashboard).toHaveBeenCalledTimes(1);

    rerender(
      <ChartPage
        key="readonly-ses"
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        tradePanelOpen={true}
        bottomDockOpen={true}
        bottomDockTab="account"
        initialSessionOpenData={makeOpenData({ readOnly: true })}
        onReturnToDashboard={onReturnToDashboard}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    expect(
      await screen.findByText(/Read-only ended session\. Inspect positions & history/i),
    ).toBeInTheDocument();
    const buyBtns = screen.getAllByLabelText(/Buy/i);
    expect(buyBtns.length).toBeGreaterThanOrEqual(1);
    for (const btn of buyBtns) expect(btn).toBeDisabled();
    const sellBtns = screen.getAllByLabelText(/Sell/i);
    expect(sellBtns.length).toBeGreaterThanOrEqual(1);
    for (const btn of sellBtns) expect(btn).toBeDisabled();
  });

  it('restores ticket_prefs on open, enforces hotkey & bulk confirmation rules, and links Challenge Modal to End Session', async () => {
    const client = makeMockApiClient();
    const wsListeners = new Set<(env: WsEnvelope) => void>();
    const onToggleTradePanel = vi.fn();

    render(
      <ChartPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={ANCHOR}
        uiTheme="dark"
        wsState="connected"
        tradePanelOpen={true}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        initialSessionOpenData={makeOpenData({
          openPositions: [makeOpenPosition()],
          ticketPrefs: { last_lot: '0.25', sl_unit: 'pips', tp_unit: 'rr' },
        })}
        onSubscribeWs={(cb) => {
          wsListeners.add(cb);
          return () => wsListeners.delete(cb);
        }}
        onToggleTradePanel={onToggleTradePanel}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    // Wait for TradingStore attach + ticket_prefs hydration
    const lotInput = (await screen.findByLabelText('Lot size')) as HTMLInputElement;
    await waitFor(() => {
      expect(lotInput.value).toBe('0.25');
    });

    // Session header mirrors TradingStore account balance & equity
    expect(screen.getByLabelText('Active session bar')).toHaveTextContent('10,000.00');
    expect(screen.getByLabelText('Active session bar')).toHaveTextContent('10,125.50');

    // Toggle panel hotkey works cleanly
    fireEvent.keyDown(window, { key: 'T', shiftKey: true });
    expect(onToggleTradePanel).toHaveBeenCalledTimes(1);

    // Hotkey must NOT fire while focused inside an input field
    fireEvent.focus(lotInput);
    fireEvent.keyDown(lotInput, { key: 'B', shiftKey: true });
    expect(screen.queryByRole('dialog', { name: /Confirm/i })).not.toBeInTheDocument();
    fireEvent.blur(lotInput);

    // Close All hotkey always opens confirmation dialog instead of executing immediately
    fireEvent.keyDown(window, { key: 'X', ctrlKey: true, shiftKey: true });
    expect(
      await screen.findByRole('dialog', { name: 'Confirm Close All Positions' }),
    ).toBeInTheDocument();
    expect(client.closeAllTradingPositions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Challenge passed WS event opens ChallengeResultModal linking directly to EndSessionConfirmModal
    act(() => {
      for (const cb of wsListeners) {
        cb({
          type: 'trading.event',
          channel: 'trading.event',
          ts: Date.now(),
          payload: {
            runtime_id: 'rt-6a',
            replay_id: 'rep-6a',
            event: {
              seq: 42,
              time_utc: '2025-01-06T08:06:00Z',
              type: 'challenge_passed',
              payload: { reason: 'Profit target 1000 reached' },
            },
          },
        });
      }
    });

    expect(await screen.findByRole('dialog', { name: 'Challenge Passed' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review & End Session' }));
    const endModal = await screen.findByRole('dialog', { name: 'End Backtest Session' });
    expect(endModal).toHaveTextContent('10,000.00 USD');
    expect(endModal).toHaveTextContent('10,125.50 USD');
  });
});
