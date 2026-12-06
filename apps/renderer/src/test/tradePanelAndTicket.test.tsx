import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AccountStateSchema,
  OrderSchema,
  PlaceOrderResponse,
  TradingPreviewResponse,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { TradePanel } from '../components/trading/TradePanel';
import { DEFAULT_TRADING_SETTINGS, type TradingStoreState } from '../trading/tradingStore';

function makeAccount(overrides: Partial<AccountStateSchema> = {}): AccountStateSchema {
  return {
    balance: '10000.00',
    equity: '10050.00',
    used_margin: '265.00',
    free_margin: '9785.00',
    margin_level: '37.92',
    floating_pnl: '50.00',
    realized_pnl: '0.00',
    currency: 'USD',
    mode: 'hedging',
    leverage: 100,
    label: '',
    ambiguous_fills: 0,
    updated_at_utc: '2025-01-06T08:00:00Z',
    commission_total: '0.40',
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
    lot_min: '0.05',
    lot_max: '10.00',
    lot_step: '0.05',
    base_currency: 'XAU',
    quote_currency: 'USD',
    margin_currency: 'XAU',
    ...overrides,
  };
}

function makeTradingStoreState(overrides: Partial<TradingStoreState> = {}): TradingStoreState {
  return {
    attached: true,
    mode: 'active',
    sessionId: 'ses-1',
    replayId: 'rep-1',
    runtimeId: 'rt-1',
    symbol: 'XAUUSD',
    readOnly: false,
    runtimeStatus: 'active',
    staleReason: null,
    faultError: null,
    lastRuntimeSeq: 1,
    lastReplaySeq: 1,
    cursorUtc: '2025-01-06T08:00:00Z',
    replayTimeUtc: '2025-01-06T08:01:00Z',
    account: makeAccount(),
    rules: null,
    quote: makeQuote(),
    openPositions: [],
    pendingOrders: [],
    closedPositions: [],
    orderHistory: [],
    chartMarkerClosed: [],
    chartMarkerOrders: [],
    chartMarkerRevision: 0,
    historyTotals: null,
    totalClosedCount: 0,
    totalOrderHistoryCount: 0,
    historyQuery: { limit: 200, offset: 0, sortBy: 'close_time', sortDesc: true },
    historyLoading: false,
    events: [],
    progress: null,
    loading: false,
    resyncing: false,
    lastError: null,
    ticketPrefs: {},
    selectedPositionId: null,
    challengeResultModal: null,
    notices: [],
    lastStepToPaintMs: null,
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
    volume: '0.05',
    entry_price: '2650.25',
    sl: null,
    tp: null,
    current_bid: '2650.00',
    current_ask: '2650.25',
    spread_price: '0.25',
    required_margin: '132.51',
    projected_used_margin: '397.51',
    free_margin_after: '9652.49',
    margin_level_after: '25.28',
    estimated_open_commission: '0.20',
    estimated_spread_cost: '1.25',
    pnl_at_sl: null,
    pnl_at_tp: null,
    risk_reward_ratio: null,
    pip_value: '0.05',
    pip_value_per_lot: '1.00',
    sl_pips: null,
    tp_pips: null,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<OrderSchema> = {}): OrderSchema {
  return {
    id: 'ord-1',
    symbol: 'XAUUSD',
    side: 'buy',
    type: 'market',
    volume: '0.05',
    price: '2650.25',
    status: 'filled',
    created_time: '2025-01-06T08:00:00Z',
    filled_volume: '0.05',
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

function makeMockClient() {
  const previewTradingOrder = vi.fn(async () => makePreview());
  const calculateRiskSize = vi.fn(async () => ({
    symbol: 'XAUUSD',
    account_currency: 'USD',
    risk_basis: 'balance',
    basis_amount: '10000.00',
    target_risk_amount: '100.00',
    sl_distance_price: '1.00',
    sl_pips: '100.00',
    raw_volume: '0.03',
    stepped_volume: '0.00',
    suggested_volume: '0.05',
    actual_risk_amount: '150.00',
    actual_risk_percent: '1.50',
    pip_value_per_lot: '1.00',
    pip_value_at_volume: '0.05',
    clamped: true,
    clamp_note: 'Floored volume 0.00 is below lot_min (0.05); clamped up to 0.05.',
  }));
  const convertSlTp = vi.fn(async (req: { input_unit: string; input_value: string }) => ({
    symbol: 'XAUUSD',
    target: 'sl' as const,
    entry_price: '2650.25',
    price: req.input_unit === 'rr' ? '2660.25' : '2645.25',
    pips: '500.00',
    ticks: '500',
    points: '500',
    money: req.input_unit === 'rr' ? '100.00' : '-25.00',
    abs_money: req.input_unit === 'rr' ? '100.00' : '25.00',
    percent_balance: '0.25',
    rr_multiple: req.input_unit === 'rr' ? '2.00' : null,
  }));
  const stateResp: TradingStateResponse = {
    runtime_id: 'rt-1',
    replay_id: 'rep-1',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: 'active',
    bound_data_version: 1,
    runtime_seq: 2,
    replay_seq: 2,
    cursor_utc: '2025-01-06T08:00:00Z',
    replay_time_utc: '2025-01-06T08:01:00Z',
    account: makeAccount(),
    open_positions: [],
    pending_orders: [],
    checkpoint_count: 1,
    journal_count: 1,
  };
  const placeTradingOrder = vi.fn(
    async (): Promise<PlaceOrderResponse> => ({
      order: makeOrder({ tag: 'momentum', comment: 'breakout' }),
      state: stateResp,
    }),
  );
  const client = {
    previewTradingOrder,
    calculateRiskSize,
    convertSlTp,
    placeTradingOrder,
  } as unknown as KandelaApiClient;
  return { client, previewTradingOrder, calculateRiskSize, convertSlTp, placeTradingOrder };
}

describe('TradePanel & OrderTicket UI behavior', () => {
  it('renders Explorer empty state with Dashboard CTA and read-only banner when locked', () => {
    const onGoToDashboard = vi.fn();
    const { rerender } = render(
      <TradePanel
        open={true}
        width={320}
        apiClient={null}
        trading={makeTradingStoreState({ attached: false, mode: 'no_session', symbol: '' })}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        displayTimezone="Asia/Kolkata"
        onToggleOpen={vi.fn()}
        onResizeWidth={vi.fn()}
        onGoToDashboard={onGoToDashboard}
        onViewAllPositions={vi.fn()}
        onUpdateTicketPrefs={vi.fn()}
        onUpdateTradingSettings={vi.fn(async () => {})}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
        onSelectPosition={vi.fn()}
      />,
    );
    expect(screen.getByText(/Open or create a session to trade/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open or Create Session' }));
    expect(onGoToDashboard).toHaveBeenCalledTimes(1);

    rerender(
      <TradePanel
        open={true}
        width={320}
        apiClient={null}
        trading={makeTradingStoreState({ mode: 'read_only', readOnly: true })}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        displayTimezone="Asia/Kolkata"
        onToggleOpen={vi.fn()}
        onResizeWidth={vi.fn()}
        onViewAllPositions={vi.fn()}
        onUpdateTicketPrefs={vi.fn()}
        onUpdateTradingSettings={vi.fn(async () => {})}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
        onSelectPosition={vi.fn()}
      />,
    );
    expect(screen.getByText(/Read-only ended session/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Place Buy Order' })).toBeDisabled();
  });

  it('handles filtered lot presets, risk mode + clamp note, manual revert, and /preview rejection', async () => {
    const { client, previewTradingOrder, calculateRiskSize } = makeMockClient();
    previewTradingOrder.mockImplementation(async (req?: { side?: string }) =>
      req?.side === 'sell'
        ? makePreview({
            valid: false,
            side: 'sell',
            rejection_code: 'INSUFFICIENT_MARGIN',
            rejection_reason: 'Not enough free margin.',
          })
        : makePreview({ valid: true, side: 'buy' }),
    );

    render(
      <TradePanel
        open={true}
        width={320}
        apiClient={client}
        trading={makeTradingStoreState()}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        displayTimezone="Asia/Kolkata"
        onToggleOpen={vi.fn()}
        onResizeWidth={vi.fn()}
        onViewAllPositions={vi.fn()}
        onUpdateTicketPrefs={vi.fn()}
        onUpdateTradingSettings={vi.fn(async () => {})}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
        onSelectPosition={vi.fn()}
      />,
    );

    // Filtered lot presets exclude 0.01 because lot_min is 0.05
    expect(screen.queryByRole('button', { name: '0.01' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '0.05' })).toBeInTheDocument();

    // Enter Risk Mode -> calls /risk-calc and surfaces clamp note
    fireEvent.click(screen.getByRole('button', { name: 'Risk Mode' }));
    await waitFor(() => {
      expect(calculateRiskSize).toHaveBeenCalled();
    });
    expect(await screen.findByText(/below lot_min/i)).toBeInTheDocument();

    // Typing directly in lot input returns immediately to manual mode & validates lot_step
    const lotBox = screen.getByLabelText('Lot size');
    fireEvent.change(lotBox, { target: { value: '0.07' } });
    expect(screen.getByText('Risk Mode')).toBeInTheDocument();
    expect(screen.getByText(/Lot must step by 0.05/i)).toBeInTheDocument();

    fireEvent.change(lotBox, { target: { value: '0.10' } });
    await waitFor(() => {
      expect(previewTradingOrder).toHaveBeenCalled();
    });

    // Switch preview side to Sell -> shows exact rejection code & disables Sell button
    fireEvent.click(screen.getByRole('button', { name: 'Sell' }));
    expect(await screen.findByText(/INSUFFICIENT_MARGIN:/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Place Sell Order' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Place Buy Order' })).not.toBeDisabled();
  });

  it('forwards advanced fields, SL/TP conversion, prevents double submit, and respects confirmation vs one-click', async () => {
    const { client, convertSlTp, placeTradingOrder } = makeMockClient();
    const onMutationState = vi.fn();
    const onUpdateTradingSettings = vi.fn(async () => {});

    // Keep submit in flight briefly to test double-submit prevention
    let resolveSubmit: (val: PlaceOrderResponse) => void = () => {};
    placeTradingOrder.mockImplementation(
      () =>
        new Promise<PlaceOrderResponse>((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    const { rerender } = render(
      <TradePanel
        open={true}
        width={320}
        apiClient={client}
        trading={makeTradingStoreState()}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        displayTimezone="Asia/Kolkata"
        onToggleOpen={vi.fn()}
        onResizeWidth={vi.fn()}
        onViewAllPositions={vi.fn()}
        onUpdateTicketPrefs={vi.fn()}
        onUpdateTradingSettings={onUpdateTradingSettings}
        onMutationState={onMutationState}
        onActionError={vi.fn()}
        onSelectPosition={vi.fn()}
      />,
    );

    // Enable SL and click 2R helper
    fireEvent.click(screen.getByLabelText('Stop Loss'));
    await waitFor(() => {
      expect(convertSlTp).toHaveBeenCalled();
    });
    fireEvent.click(screen.getByRole('button', { name: '2R' }));
    await waitFor(() => {
      expect(convertSlTp).toHaveBeenCalledWith(
        expect.objectContaining({ target: 'tp', input_unit: 'rr', input_value: '2' }),
      );
    });

    // Open Advanced & fill Tag + Comment
    fireEvent.click(screen.getByRole('button', { name: /Advanced/i }));
    fireEvent.change(screen.getByLabelText('Order tag'), { target: { value: 'momentum' } });
    fireEvent.change(screen.getByLabelText('Order comment'), { target: { value: 'breakout' } });

    // One-click OFF by default: BUY opens Confirmation modal; Esc cancels
    fireEvent.click(screen.getByRole('button', { name: 'Place Buy Order' }));
    expect(await screen.findByRole('dialog', { name: 'Confirm Order' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Confirm Order' })).not.toBeInTheDocument();

    // Open confirm modal again -> tick "Don't ask again" -> Enter confirms once; second Enter prevented while submitting!
    fireEvent.click(screen.getByRole('button', { name: 'Place Buy Order' }));
    fireEvent.click(await screen.findByLabelText(/Don't ask again/i));
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'Enter' });

    expect(placeTradingOrder).toHaveBeenCalledTimes(1);
    expect(placeTradingOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        side: 'buy',
        order_type: 'market',
        volume: '0.05',
        tag: 'momentum',
        comment: 'breakout',
      }),
    );

    resolveSubmit({
      order: makeOrder({ tag: 'momentum', comment: 'breakout' }),
      state: makeTradingStoreState() as unknown as TradingStateResponse,
    });
    await waitFor(() => {
      expect(onUpdateTradingSettings).toHaveBeenCalledWith(true);
    });
    expect(onMutationState).toHaveBeenCalledTimes(1);

    // With One-Click ON, BUY submits immediately without confirmation modal
    placeTradingOrder.mockClear();
    placeTradingOrder.mockResolvedValue({
      order: makeOrder({
        id: 'ord-2',
        type: 'limit',
        price: '2640.00',
        status: 'pending',
        filled_volume: '0',
      }),
      state: makeTradingStoreState() as unknown as TradingStateResponse,
    });
    rerender(
      <TradePanel
        open={true}
        width={320}
        apiClient={client}
        trading={makeTradingStoreState()}
        tradingSettings={{ ...DEFAULT_TRADING_SETTINGS, one_click_trading: true }}
        displayTimezone="Asia/Kolkata"
        onToggleOpen={vi.fn()}
        onResizeWidth={vi.fn()}
        onViewAllPositions={vi.fn()}
        onUpdateTicketPrefs={vi.fn()}
        onUpdateTradingSettings={onUpdateTradingSettings}
        onMutationState={onMutationState}
        onActionError={vi.fn()}
        onSelectPosition={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Place Buy Order' }));
    expect(screen.queryByRole('dialog', { name: 'Confirm Order' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(placeTradingOrder).toHaveBeenCalledTimes(1);
    });
  });
});
