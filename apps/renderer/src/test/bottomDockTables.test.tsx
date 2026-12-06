import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AccountStateSchema,
  OrderSchema,
  PositionSchema,
  TradingActionResponse,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../api/client';
import { BottomDock } from '../components/chart/BottomDock';
import type { TradingStoreState } from '../trading/tradingStore';

function makeAccount(): AccountStateSchema {
  return {
    balance: '10000.00',
    equity: '10120.00',
    used_margin: '265.00',
    free_margin: '9855.00',
    margin_level: '38.19',
    floating_pnl: '120.00',
    realized_pnl: '0.00',
    currency: 'USD',
    mode: 'hedging',
    leverage: 100,
    label: '',
    ambiguous_fills: 0,
    updated_at_utc: '2025-01-06T08:00:00Z',
    commission_total: '4.00',
    swap_total: '-1.50',
    spread_cost_total: '12.50',
    slippage_cost_total: '0.00',
    gross_realized_pnl: '250.00',
    net_realized_pnl: '234.50',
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
    lot_max: '100.00',
    lot_step: '0.01',
    base_currency: 'XAU',
    quote_currency: 'USD',
    margin_currency: 'XAU',
  };
}

function makePosition(id: string, overrides: Partial<PositionSchema> = {}): PositionSchema {
  return {
    id,
    symbol: 'XAUUSD',
    side: 'buy',
    volume: '0.10',
    initial_volume: '0.10',
    open_price: '2640.00',
    open_time: '2025-01-06T08:00:00Z',
    status: 'open',
    realized_pnl: '0.00',
    floating_pnl: '120.00',
    margin: '264.00',
    commission: '0.40',
    swap: '-0.50',
    spread_cost: '2.50',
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
    tag: 'alpha',
    comment: '',
    mfe_money: '130.00',
    mae_money: '-10.00',
    current_price: '2652.00',
    floating_pips: '1200.0',
    r_multiple: '1.20',
    ...overrides,
  };
}

function makeOrder(id: string, overrides: Partial<OrderSchema> = {}): OrderSchema {
  return {
    id,
    symbol: 'XAUUSD',
    side: 'buy',
    type: 'limit',
    volume: '0.10',
    price: '2630.00',
    status: 'pending',
    created_time: '2025-01-06T08:00:00Z',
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

function makeTradingStateResponse(): TradingStateResponse {
  return {
    runtime_id: 'rt-1',
    replay_id: 'rep-1',
    symbol: 'XAUUSD',
    symbols: ['XAUUSD'],
    status: 'active',
    bound_data_version: 1,
    runtime_seq: 1,
    replay_seq: 1,
    cursor_utc: '2025-01-06T08:05:00Z',
    replay_time_utc: '2025-01-06T08:06:00Z',
    account: makeAccount(),
    open_positions: [],
    pending_orders: [],
    checkpoint_count: 1,
    journal_count: 0,
  };
}

function makeDockTradingState(overrides: Partial<TradingStoreState> = {}): TradingStoreState {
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
    cursorUtc: '2025-01-06T08:05:00Z',
    replayTimeUtc: '2025-01-06T08:06:00Z',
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
      risk: {
        enabled: true,
        open_positions_count: 2,
        total_open_lots: '0.20',
        daily_loss_basis: 'equity',
        max_daily_loss: '500.00',
        daily_loss_used: '25.00',
        total_drawdown_is_percent: false,
        drawdown_mode: 'static',
        breach_response: 'halt',
      },
      challenge: {
        enabled: true,
        status: 'active',
        profit_target: '1000.00',
        profit_target_is_percent: false,
        profit_achieved: '234.50',
        daily_loss_basis: 'equity',
        total_loss_is_percent: false,
        min_trading_days: 3,
        trading_days_done: 1,
      },
    },
    quote: makeQuote(),
    openPositions: [
      makePosition('pos-1', { floating_pnl: '120.00' }),
      makePosition('pos-2', { side: 'sell', floating_pnl: '-30.00' }),
    ],
    pendingOrders: [makeOrder('ord-1'), makeOrder('ord-2', { side: 'sell', price: '2680.00' })],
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
    events: [
      {
        seq: 1,
        time_utc: '2025-01-06T08:00:00Z',
        bar_close_utc: '2025-01-06T08:01:00Z',
        type: 'order_filled',
        payload: { order_id: 'ord-0', fill_price: '2640.00' },
      },
    ],
    progress: null,
    loading: false,
    resyncing: false,
    lastError: null,
    ticketPrefs: {},
    selectedPositionId: 'pos-1',
    challengeResultModal: null,
    notices: [],
    lastStepToPaintMs: null,
    ...overrides,
  };
}

function makeMockClient() {
  const actionResp: TradingActionResponse = {
    ok: true,
    order_ids: [],
    position_ids: ['pos-1'],
    realized_pnl: '120.00',
    state: makeTradingStateResponse(),
  };
  const modifyTradingPosition = vi.fn(async () => actionResp);
  const closeAllTradingPositions = vi.fn(async () => actionResp);
  const linkTradingOrdersOco = vi.fn(async () => actionResp);
  const cancelAllTradingOrders = vi.fn(async () => actionResp);
  const deleteClosedTradingPosition = vi.fn(async () => actionResp);
  const client = {
    modifyTradingPosition,
    closeAllTradingPositions,
    linkTradingOrdersOco,
    cancelAllTradingOrders,
    deleteClosedTradingPosition,
  } as unknown as KandelaApiClient;
  return {
    client,
    modifyTradingPosition,
    closeAllTradingPositions,
    linkTradingOrdersOco,
    cancelAllTradingOrders,
    deleteClosedTradingPosition,
  };
}

describe('BottomDock tables (Positions, Orders, History virtualized, Account)', () => {
  it('supports inline SL edit error, netting tooltip, and confirmed bulk close in Positions tab', async () => {
    const { client, modifyTradingPosition, closeAllTradingPositions } = makeMockClient();
    modifyTradingPosition.mockRejectedValueOnce(
      new KandelaApiError({
        code: 'INVALID_STOP_LOSS',
        message: 'SL must be below bid for BUY.',
        status: 400,
      }),
    );

    const defaultState = makeDockTradingState();
    const nettingRules = defaultState.rules
      ? { ...defaultState.rules, account_mode: 'netting' as const }
      : null;

    render(
      <BottomDock
        open={true}
        height={260}
        activeTab="positions"
        apiClient={client}
        trading={makeDockTradingState({
          rules: nettingRules,
        })}
        displayTimezone="Asia/Kolkata"
        columnWidths={{}}
        historyVisibleColumns={null}
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onResizeHeight={vi.fn()}
        onResizeColumn={vi.fn()}
        onChangeVisibleColumns={vi.fn()}
        onSelectPosition={vi.fn()}
        onChangeHistoryQuery={vi.fn()}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
      />,
    );

    expect(screen.getByText('Netting Avg Mode')).toBeInTheDocument();

    // Inline SL edit -> backend rejects -> inline error rendered without crash
    const editSlButtons = screen.getAllByTitle('Edit Stop Loss (Enter saves)');
    const firstSlButton = editSlButtons[0];
    if (!firstSlButton) throw new Error('Expected SL edit button');
    fireEvent.click(firstSlButton);
    const input = screen.getByLabelText('Edit SL for pos-1');
    fireEvent.change(input, { target: { value: '2700.00' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText(/INVALID_STOP_LOSS/i)).toBeInTheDocument();

    // Close All always confirms before calling POST /positions/close-all
    fireEvent.click(screen.getByRole('button', { name: /Close All/i }));
    expect(closeAllTradingPositions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close All Open Positions' }));
    await waitFor(() => {
      expect(closeAllTradingPositions).toHaveBeenCalledWith({
        replay_id: 'rep-1',
        filter: 'all',
      });
    });
  });

  it('supports OCO multi-select linking and confirmed Cancel All in Orders tab', async () => {
    const { client, linkTradingOrdersOco, cancelAllTradingOrders } = makeMockClient();
    render(
      <BottomDock
        open={true}
        height={260}
        activeTab="orders"
        apiClient={client}
        trading={makeDockTradingState()}
        displayTimezone="Asia/Kolkata"
        columnWidths={{}}
        historyVisibleColumns={null}
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onResizeHeight={vi.fn()}
        onResizeColumn={vi.fn()}
        onChangeVisibleColumns={vi.fn()}
        onSelectPosition={vi.fn()}
        onChangeHistoryQuery={vi.fn()}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByLabelText('Select order ord-1 for OCO'));
    fireEvent.click(screen.getByLabelText('Select order ord-2 for OCO'));
    fireEvent.click(screen.getByRole('button', { name: /Link OCO \(2\)/i }));
    await waitFor(() => {
      expect(linkTradingOrdersOco).toHaveBeenCalledWith({
        replay_id: 'rep-1',
        order_ids: ['ord-1', 'ord-2'],
        cancel_on_manual_cancel: false,
      });
      expect(screen.getByRole('button', { name: /Cancel All \(2\)/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: /Cancel All \(2\)/i }));
    expect(cancelAllTradingOrders).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel All Orders' }));
    await waitFor(() => {
      expect(cancelAllTradingOrders).toHaveBeenCalledWith({ replay_id: 'rep-1' });
    });
  });

  it('virtualizes 5000 closed history rows, renders server totals, and filters/exports CSV', async () => {
    const rows5000: PositionSchema[] = Array.from({ length: 5000 }, (_, i) =>
      makePosition(`hist-${i + 1}`, {
        status: 'closed',
        close_price: '2655.00',
        close_time: '2025-01-06T08:15:00Z',
        close_reason: i % 2 === 0 ? 'tp' : 'sl',
        net_realized_pnl: i % 2 === 0 ? '50.00' : '-20.00',
        gross_realized_pnl: i % 2 === 0 ? '52.00' : '-18.00',
      }),
    );

    const saveExportFile = vi.fn(
      async (_name: string, _content: string, _filters: unknown) => ({
        ok: true,
        path: 'C:/tmp/history.csv',
      }),
    );
    const onChangeHistoryQuery = vi.fn();
    const onChangeVisibleColumns = vi.fn();

    render(
      <BottomDock
        open={true}
        height={260}
        activeTab="history"
        apiClient={null}
        bridge={{ saveExportFile } as never}
        trading={makeDockTradingState({
          closedPositions: rows5000,
          totalClosedCount: 5000,
          historyTotals: {
            count: 5000,
            volume: '500.00',
            gross_realized_pnl: '85000.00',
            commission: '2000.00',
            swap: '-100.00',
            spread_cost: '500.00',
            slippage_cost: '0.00',
            net_realized_pnl: '75000.00',
            pips: '15000.00',
          },
        })}
        displayTimezone="Asia/Kolkata"
        columnWidths={{}}
        historyVisibleColumns={null}
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onResizeHeight={vi.fn()}
        onResizeColumn={vi.fn()}
        onSelectPosition={vi.fn()}
        onChangeHistoryQuery={onChangeHistoryQuery}
        onChangeVisibleColumns={onChangeVisibleColumns}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
      />,
    );

    // Virtualized: renders tiny viewport slice (~25 rows), NOT 5000 DOM rows!
    const renderedRows = screen.getAllByText(/hist-\d+/);
    expect(renderedRows.length).toBeLessThan(60);
    expect(screen.getByText('Totals (5000)')).toBeInTheDocument();
    expect(screen.getByText('+75,000.00 USD')).toBeInTheDocument();

    // Only 8 default columns render initially, while Columns chooser exposes all 20 (12 unchecked)
    const headerTexts = Array.from(document.querySelectorAll('.dock-table thead th')).map(
      (th) => th.textContent?.trim() ?? '',
    );
    expect(headerTexts).toEqual([
      'ID',
      'Side',
      'Lots',
      'Open Px',
      'Close Px',
      'Net P&L',
      'Delete',
      'Journal',
    ]);

    fireEvent.click(screen.getByRole('button', { name: /Columns/i }));
    const chooser = await screen.findByRole('dialog', { name: 'Choose History Columns' });
    const chooserBoxes = Array.from(chooser.querySelectorAll('input[type="checkbox"]'));
    expect(chooserBoxes).toHaveLength(20);
    expect(chooserBoxes.filter((el) => (el as HTMLInputElement).checked)).toHaveLength(8);

    const maeCheckbox = screen.getByLabelText('MAE') as HTMLInputElement;
    expect(maeCheckbox.checked).toBe(false);
    fireEvent.click(maeCheckbox);
    expect(onChangeVisibleColumns).toHaveBeenCalledWith([
      'id',
      'side',
      'volume',
      'open_price',
      'close_price',
      'net',
      'delete',
      'mae',
      'journal',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Reset Default' }));
    expect(onChangeVisibleColumns).toHaveBeenLastCalledWith(null);

    fireEvent.change(screen.getByLabelText('Filter outcome'), { target: { value: 'win' } });
    expect(onChangeHistoryQuery).toHaveBeenCalledWith({ outcome: 'win', offset: 0 });

    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));
    await waitFor(() => {
      expect(saveExportFile).toHaveBeenCalledTimes(1);
    });
    const csvContent = String(saveExportFile.mock.calls[0]?.[1] ?? '');
    const csvHeaderLine = csvContent.split('\n')[0] ?? '';
    expect(csvHeaderLine).toBe(
      'ID,Open Time,Close Time,Side,Lots,Open Px,Close Px,Gross P&L,Comm,Swap,Spread Cost,Slip Cost,Net P&L,Close Reason,Pips,R Mult,MAE,MFE',
    );
    expect(csvContent).toContain('hist-1,');
    expect(csvContent).toContain('tp');
  });

  it('deletes a mistakenly opened closed trade via the X button right of Net P&L and respects read-only mode', async () => {
    const { client, deleteClosedTradingPosition } = makeMockClient();
    const onMutationState = vi.fn();
    const closedRows: PositionSchema[] = [
      makePosition('pos-mistake', {
        status: 'closed',
        close_price: '2642.00',
        close_time: '2025-01-06T08:12:00Z',
        close_reason: 'manual',
        net_realized_pnl: '-4.00',
        gross_realized_pnl: '-3.60',
      }),
    ];

    const { rerender } = render(
      <BottomDock
        open={true}
        height={260}
        activeTab="history"
        apiClient={client}
        trading={makeDockTradingState({
          mode: 'active',
          closedPositions: closedRows,
          totalClosedCount: 1,
        })}
        displayTimezone="Asia/Kolkata"
        columnWidths={{}}
        historyVisibleColumns={null}
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onResizeHeight={vi.fn()}
        onResizeColumn={vi.fn()}
        onChangeVisibleColumns={vi.fn()}
        onSelectPosition={vi.fn()}
        onChangeHistoryQuery={vi.fn()}
        onMutationState={onMutationState}
        onActionError={vi.fn()}
      />,
    );

    const deleteBtn = screen.getByRole('button', { name: 'Delete closed trade pos-mistake' });
    expect(deleteBtn).not.toBeDisabled();
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(deleteClosedTradingPosition).toHaveBeenCalledWith('pos-mistake', 'rep-1');
      expect(onMutationState).toHaveBeenCalledTimes(1);
    });

    rerender(
      <BottomDock
        open={true}
        height={260}
        activeTab="history"
        apiClient={client}
        trading={makeDockTradingState({
          mode: 'read_only',
          readOnly: true,
          closedPositions: closedRows,
          totalClosedCount: 1,
        })}
        displayTimezone="Asia/Kolkata"
        columnWidths={{}}
        historyVisibleColumns={null}
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onResizeHeight={vi.fn()}
        onResizeColumn={vi.fn()}
        onChangeVisibleColumns={vi.fn()}
        onSelectPosition={vi.fn()}
        onChangeHistoryQuery={vi.fn()}
        onMutationState={onMutationState}
        onActionError={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Delete closed trade pos-mistake' }),
    ).toBeDisabled();
  });

  it('displays full Account snapshot, Margin/Risk/Challenge progress, and filtered events', () => {
    render(
      <BottomDock
        open={true}
        height={260}
        activeTab="account"
        apiClient={null}
        trading={makeDockTradingState()}
        displayTimezone="Asia/Kolkata"
        columnWidths={{}}
        historyVisibleColumns={null}
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onResizeHeight={vi.fn()}
        onResizeColumn={vi.fn()}
        onChangeVisibleColumns={vi.fn()}
        onSelectPosition={vi.fn()}
        onChangeHistoryQuery={vi.fn()}
        onMutationState={vi.fn()}
        onActionError={vi.fn()}
      />,
    );

    expect(screen.getByText('+234.50 USD')).toBeInTheDocument();
    expect(screen.getByText('120.00% (OK)')).toBeInTheDocument();
    expect(screen.getByText('234.50 / 1000.00 USD')).toBeInTheDocument();
    expect(screen.getByText('order_filled')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter trading events'), {
      target: { value: 'closures' },
    });
    expect(screen.queryByText('order_filled')).not.toBeInTheDocument();
  });
});
