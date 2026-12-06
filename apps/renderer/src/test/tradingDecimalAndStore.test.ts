import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountStateSchema,
  PositionSchema,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import {
  compareDecimalStrings,
  filterLotPresets,
  formatLots,
  formatMarginLevelPercent,
  formatMoney,
  formatPrice,
  formatSignedPips,
  formatSpread,
  resolveInitialDefaultLot,
  stepLotInput,
  stepPrice,
  sumDecimalStrings,
  validateLotInput,
} from '../trading/decimalMath';
import {
  findHotkeyConflict,
  keyboardEventToCombo,
  matchesHotkeyCombo,
} from '../trading/hotkeys';
import { TradingStore } from '../trading/tradingStore';

function makeAccount(overrides: Partial<AccountStateSchema> = {}): AccountStateSchema {
  return {
    balance: '10000.00',
    equity: '10000.00',
    used_margin: '0.00',
    free_margin: '10000.00',
    margin_level: null,
    floating_pnl: '0.00',
    realized_pnl: '0.00',
    currency: 'USD',
    mode: 'hedging',
    leverage: 100,
    label: '',
    ambiguous_fills: 0,
    updated_at_utc: '2025-01-06T08:00:00Z',
    commission_total: '0.00',
    swap_total: '0.00',
    spread_cost_total: '0.00',
    slippage_cost_total: '0.00',
    gross_realized_pnl: '0.00',
    net_realized_pnl: '0.00',
    margin_call_active: false,
    risk_locked: false,
    risk_lock_reason: null,
    challenge_status: 'disabled',
    challenge_reason: null,
    ...overrides,
  };
}

function makePosition(overrides: Partial<PositionSchema> = {}): PositionSchema {
  return {
    id: 'pos-1',
    symbol: 'XAUUSD',
    side: 'buy',
    volume: '0.10',
    initial_volume: '0.10',
    open_price: '2650.00',
    open_time: '2025-01-06T08:05:00Z',
    status: 'open',
    realized_pnl: '0.00',
    floating_pnl: '25.00',
    margin: '265.00',
    commission: '0.40',
    swap: '0.00',
    spread_cost: '0.00',
    slippage_cost: '0.00',
    gross_realized_pnl: '0.00',
    net_realized_pnl: '0.00',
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
    mfe_money: '30.00',
    mae_money: '-5.00',
    current_price: '2652.50',
    floating_pips: '250.00',
    ...overrides,
  };
}

function makeQuote(overrides: Partial<TradingQuoteResponse> = {}): TradingQuoteResponse {
  return {
    symbol: 'XAUUSD',
    time_utc: '2025-01-06T08:00:00Z',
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
    lot_max: '50.00',
    lot_step: '0.01',
    base_currency: 'XAU',
    quote_currency: 'USD',
    margin_currency: 'XAU',
    ...overrides,
  };
}

function makeTradingState(overrides: Partial<TradingStateResponse> = {}): TradingStateResponse {
  return {
    runtime_id: 'rt-1',
    replay_id: 'rep-1',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: 'active',
    bound_data_version: 1,
    runtime_seq: 1,
    replay_seq: 1,
    cursor_utc: '2025-01-06T08:00:00Z',
    replay_time_utc: '2025-01-06T08:01:00Z',
    account: makeAccount(),
    open_positions: [],
    pending_orders: [],
    checkpoint_count: 1,
    journal_count: 0,
    ...overrides,
  };
}

describe('decimalMath UI helpers (zero float arithmetic)', () => {
  it('formats prices for XAUUSD (2), EURUSD (5), USDJPY (3), and hides zero spread', () => {
    expect(formatPrice('2650.5', 2)).toBe('2650.50');
    expect(formatPrice('1.098765', 5)).toBe('1.09877');
    expect(formatPrice('152.3', 3)).toBe('152.300');
    expect(formatSpread('0.00', 2)).toBe('');
    expect(formatSpread('0.25', 2)).toBe('0.25');
  });

  it('formats USD and non-USD (JPY, EUR) money strings accurately without float rounding issues', () => {
    expect(formatMoney('1234567.895', 'USD', { signed: true })).toBe('+1,234,567.90 USD');
    expect(formatMoney('-42.5', 'EUR', { signed: true })).toBe('-42.50 EUR');
    expect(formatMoney('1500000', 'JPY')).toBe('1,500,000.00 JPY');
    expect(formatMarginLevelPercent('1.5234')).toBe('152.34%');
    expect(formatSignedPips('25.35')).toBe('+25.4');
    expect(formatLots('0.1', '0.01')).toBe('0.10');
  });

  it('validates lots, steps prices/lots, filters presets, and resolves initial default lot', () => {
    const limits = { lot_min: '0.05', lot_max: '2.00', lot_step: '0.05' };
    expect(validateLotInput('0.15', limits).valid).toBe(true);
    expect(validateLotInput('0.01', limits).valid).toBe(false);
    expect(validateLotInput('0.07', limits).valid).toBe(false);
    expect(validateLotInput('3.00', limits).valid).toBe(false);

    expect(stepLotInput('0.10', limits, 1)).toBe('0.15');
    expect(stepLotInput('0.05', limits, -1)).toBe('0.05');
    expect(stepPrice('1.10000', undefined, '0.00001', 5, 1)).toBe('1.10001');

    expect(filterLotPresets(limits)).toEqual(['0.05', '0.1', '0.5', '1']);
    expect(resolveInitialDefaultLot('0.01', { lot_min: '0.10', lot_max: '10', lot_step: '0.05' })).toBe('0.10');
    expect(resolveInitialDefaultLot('0.05', { lot_min: '0.01', lot_max: '10', lot_step: '0.01' })).toBe('0.05');

    expect(compareDecimalStrings('-10.00', '-2.00')).toBe(-1);
    expect(sumDecimalStrings(['0.1', '0.2', '0.30'], 2)).toBe('0.60');
  });
});

describe('Trading hotkey matcher & conflict checks', () => {
  it('matches configured combos and catches reserved replay key & sibling conflicts', () => {
    expect(keyboardEventToCombo({ key: 'b', code: 'KeyB', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toBe('Shift+B');
    expect(matchesHotkeyCombo({ key: 'B', code: 'KeyB', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }, 'Shift+B')).toBe(true);
    expect(findHotkeyConflict('buy', 'Space', { buy: 'Shift+B', sell: 'Shift+S' })).toContain('reserved');
    expect(findHotkeyConflict('buy', 'Shift+S', { buy: 'Shift+B', sell: 'Shift+S' })).toContain('Sell');
    expect(findHotkeyConflict('buy', 'Shift+B', { buy: 'Shift+B', sell: 'Shift+S' })).toBeNull();
  });
});

describe('TradingStore incremental WS alignment, rewind clearing, throttling & alerts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createMockClient() {
    const getTradingState = vi.fn(async () => makeTradingState({ runtime_seq: 10, replay_seq: 10 }));
    const getTradingQuote = vi.fn(async () => makeQuote());
    const getTradingEvents = vi.fn(async () => ({ runtime_id: 'rt-1', replay_id: 'rep-1', events: [] }));
    const getTradingHistory = vi.fn(async () => ({
      runtime_id: 'rt-1',
      replay_id: 'rep-1',
      closed_positions: [],
      orders: [],
      total_closed_positions: 0,
      total_orders: 0,
    }));
    const updateSessionChartState = vi.fn(async () => ({ session_id: 'ses-1', chart_state: {} }));
    const client = {
      getTradingState,
      getTradingQuote,
      getTradingEvents,
      getTradingHistory,
      updateSessionChartState,
    } as unknown as KandelaApiClient;
    return { client, getTradingState, getTradingQuote, getTradingEvents, getTradingHistory };
  }

  it('loads state + quote on attach, preserves unchanged row references, and exposes panel states', async () => {
    const store = new TradingStore();
    const { client, getTradingState, getTradingQuote } = createMockClient();
    store.setApiClient(client);

    expect(store.getState().mode).toBe('no_session');

    const posA = makePosition({ id: 'p-1', floating_pnl: '10.00' });
    const posB = makePosition({ id: 'p-2', floating_pnl: '5.00' });
    await store.attachSession({
      sessionId: 'ses-1',
      replayId: 'rep-1',
      symbol: 'XAUUSD',
      readOnly: false,
      initialState: makeTradingState({ open_positions: [posA, posB], runtime_seq: 1, replay_seq: 1 }),
    });

    expect(getTradingState).not.toHaveBeenCalled(); // used initialState cleanly
    expect(getTradingQuote).toHaveBeenCalledTimes(1);
    const snap1 = store.getState();
    expect(snap1.mode).toBe('active');
    const refA = snap1.openPositions[0];
    const refB = snap1.openPositions[1];

    // Advance clock past throttle window so update applies immediately
    vi.advanceTimersByTime(100);

    // Update changes ONLY p-2 floating_pnl, keeps p-1 unchanged -> refA reused!
    store.handleWsMessage({
      type: 'trading.update',
      channel: 'trading.update',
      ts: Date.now(),
      payload: {
        runtime_id: 'rt-1',
        replay_id: 'rep-1',
        symbol: 'XAUUSD',
        seq: 2,
        runtime_seq: 2,
        status: 'active',
        cursor_utc: '2025-01-06T08:01:00Z',
        bar_close_utc: '2025-01-06T08:02:00Z',
        account: makeAccount({ equity: '10020.00', floating_pnl: '20.00' }),
        quote_bid: '2651.00',
        quote_ask: '2651.25',
        quote_spread_price: '0.25',
        open_positions: [
          { ...posA },
          { ...posB, floating_pnl: '15.00' },
        ],
        pending_orders: [],
        events: [],
      },
    });
    const snap2 = store.getState();
    expect(snap2.openPositions[0]).toBe(refA);
    expect(snap2.openPositions[1]).not.toBe(refB);
    expect(snap2.quote?.bid).toBe('2651.00');

    // Status modes: stale, faulted, locked (risk & challenge), finished, read_only
    store.handleWsMessage({
      type: 'trading.state',
      channel: 'trading.state',
      ts: Date.now(),
      payload: {
        state: makeTradingState({ status: 'stale', stale_reason: 'Data edited', runtime_seq: 3 }),
      },
    });
    expect(store.getState().mode).toBe('stale');

    store.handleWsMessage({
      type: 'trading.state',
      channel: 'trading.state',
      ts: Date.now(),
      payload: {
        state: makeTradingState({
          status: 'faulted',
          fault_error: { code: 'ERR', message: 'Boom' },
          runtime_seq: 4,
        }),
      },
    });
    expect(store.getState().mode).toBe('faulted');

    store.handleWsMessage({
      type: 'trading.state',
      channel: 'trading.state',
      ts: Date.now(),
      payload: {
        state: makeTradingState({
          status: 'active',
          runtime_seq: 5,
          account: makeAccount({ risk_locked: true, risk_lock_reason: 'Max daily loss' }),
        }),
      },
    });
    expect(store.getState().mode).toBe('locked');

    store.handleWsMessage({
      type: 'trading.state',
      channel: 'trading.state',
      ts: Date.now(),
      payload: { state: makeTradingState({ status: 'finished', runtime_seq: 6 }) },
    });
    expect(store.getState().mode).toBe('finished');

    store.setReadOnly(true);
    expect(store.getState().mode).toBe('read_only');
  });

  it('resyncs on runtime_seq gap and clears future artifacts cleanly on trading.rewound', async () => {
    const store = new TradingStore();
    const { client, getTradingState, getTradingHistory, getTradingEvents } = createMockClient();
    store.setApiClient(client);
    store.setDisplayTimezone('Asia/Kolkata');

    await store.attachSession({
      sessionId: 'ses-1',
      replayId: 'rep-1',
      symbol: 'XAUUSD',
      readOnly: false,
      initialState: makeTradingState({ runtime_seq: 5, replay_seq: 5 }),
    });

    // Jump runtime_seq from 5 -> 8 -> triggers GET /trading/state resync
    store.handleWsMessage({
      type: 'trading.update',
      channel: 'trading.update',
      ts: Date.now(),
      payload: {
        runtime_id: 'rt-1',
        replay_id: 'rep-1',
        symbol: 'XAUUSD',
        seq: 8,
        runtime_seq: 8,
        status: 'active',
        cursor_utc: '2025-01-06T08:05:00Z',
        bar_close_utc: '2025-01-06T08:06:00Z',
        account: makeAccount(),
        open_positions: [],
        pending_orders: [],
        events: [],
      },
    });
    await vi.runAllTimersAsync();
    expect(getTradingState).toHaveBeenCalledTimes(1);

    // Rewound event clears old future closed positions / events & re-fetches exact backend state
    getTradingHistory.mockResolvedValueOnce({
      runtime_id: 'rt-1',
      replay_id: 'rep-1',
      closed_positions: [],
      orders: [],
      total_closed_positions: 0,
      total_orders: 0,
    });
    store.handleWsMessage({
      type: 'trading.rewound',
      channel: 'trading.rewound',
      ts: Date.now(),
      payload: {
        replay_id: 'rep-1',
        from_cursor_utc: '2025-01-06T08:10:00Z',
        to_cursor_utc: '2025-01-06T08:02:00Z',
        to_bar_close_utc: '2025-01-06T08:03:00Z',
        restored_checkpoint_cursor_utc: '2025-01-06T08:00:00Z',
        replayed_bars: 2,
        replayed_commands: 0,
        discarded_commands: 1,
        seq: 9,
        state: makeTradingState({ runtime_seq: 11, replay_seq: 9, open_positions: [], pending_orders: [] }),
      },
    });
    await vi.runAllTimersAsync();
    const rewoundSnap = store.getState();
    expect(rewoundSnap.closedPositions).toEqual([]);
    expect(rewoundSnap.openPositions).toEqual([]);
    expect(getTradingHistory).toHaveBeenCalledTimes(3);
    expect(getTradingEvents).toHaveBeenCalledTimes(3);
    expect(
      rewoundSnap.notices.some(
        (n) => n.detail.includes('Rewound to') && n.detail.includes('later trades undone'),
      ),
    ).toBe(true);
  });

  it('throttles rapid 60 bars/s updates to ~15 fps and collapses burst close notifications cleanly', async () => {
    const store = new TradingStore();
    const { client } = createMockClient();
    store.setApiClient(client);

    const emitListener = vi.fn();
    store.subscribe(emitListener);

    await store.attachSession({
      sessionId: 'ses-1',
      replayId: 'rep-1',
      symbol: 'XAUUSD',
      readOnly: false,
      initialState: makeTradingState({ runtime_seq: 1, replay_seq: 1 }),
    });
    emitListener.mockClear();

    // Send 15 rapid updates 16ms apart (~240ms total -> ~4 throttled paints, not 15)
    for (let i = 2; i <= 16; i += 1) {
      vi.advanceTimersByTime(16);
      store.handleWsMessage({
        type: 'trading.update',
        channel: 'trading.update',
        ts: Date.now(),
        payload: {
          runtime_id: 'rt-1',
          replay_id: 'rep-1',
          symbol: 'XAUUSD',
          seq: i,
          runtime_seq: i,
          status: 'active',
          cursor_utc: '2025-01-06T08:01:00Z',
          bar_close_utc: '2025-01-06T08:02:00Z',
          account: makeAccount({ equity: `${10000 + i}.00` }),
          open_positions: [makePosition({ floating_pnl: `${i}.00` })],
          pending_orders: [],
          events: [],
        },
      });
    }
    vi.advanceTimersByTime(100);
    expect(emitListener.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(emitListener.mock.calls.length).toBeLessThanOrEqual(6);
    expect(store.getState().lastStepToPaintMs).not.toBeNull();
    expect(store.getState().lastStepToPaintMs ?? 999).toBeLessThan(100);

    // Burst close >=3 triggers summary toast, margin call fires once per crossing, stop_out is sticky
    store.handleWsMessage({
      type: 'trading.event',
      channel: 'trading.event',
      ts: Date.now(),
      payload: {
        replay_id: 'rep-1',
        event: { seq: 101, time_utc: '2025-01-06T08:02:00Z', bar_close_utc: '2025-01-06T08:03:00Z', type: 'position_closed', payload: { position_id: 'p-1', net_realized_pnl: '10.00', close_reason: 'tp' } },
      },
    });
    store.handleWsMessage({
      type: 'trading.event',
      channel: 'trading.event',
      ts: Date.now(),
      payload: {
        replay_id: 'rep-1',
        event: { seq: 102, time_utc: '2025-01-06T08:02:00Z', bar_close_utc: '2025-01-06T08:03:00Z', type: 'position_closed', payload: { position_id: 'p-2', net_realized_pnl: '20.00', close_reason: 'tp' } },
      },
    });
    store.handleWsMessage({
      type: 'trading.event',
      channel: 'trading.event',
      ts: Date.now(),
      payload: {
        replay_id: 'rep-1',
        event: { seq: 103, time_utc: '2025-01-06T08:02:00Z', bar_close_utc: '2025-01-06T08:03:00Z', type: 'position_closed', payload: { position_id: 'p-3', net_realized_pnl: '-5.00', close_reason: 'sl' } },
      },
    });
    store.handleWsMessage({
      type: 'trading.event',
      channel: 'trading.event',
      ts: Date.now(),
      payload: {
        replay_id: 'rep-1',
        event: { seq: 104, time_utc: '2025-01-06T08:02:00Z', bar_close_utc: '2025-01-06T08:03:00Z', type: 'stop_out', payload: {} },
      },
    });
    store.handleWsMessage({
      type: 'trading.event',
      channel: 'trading.event',
      ts: Date.now(),
      payload: {
        replay_id: 'rep-1',
        event: { seq: 105, time_utc: '2025-01-06T08:02:00Z', bar_close_utc: '2025-01-06T08:03:00Z', type: 'challenge_passed', payload: { reason: 'Target hit' } },
      },
    });
    vi.advanceTimersByTime(100);

    const alerts = store.getState().notices;
    expect(alerts.some((n) => n.title === '3 trades closed')).toBe(true);
    expect(alerts.find((n) => n.title === 'STOP OUT TRIGGERED')?.autoDismissMs).toBe(0);
    expect(store.getState().challengeResultModal).toEqual({ status: 'passed', reason: 'Target hit' });
  });
});
