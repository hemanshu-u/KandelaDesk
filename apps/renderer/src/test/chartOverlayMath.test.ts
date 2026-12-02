import { describe, expect, it } from 'vitest';
import type { OrderSchema, PositionSchema, TradingQuoteResponse } from '@trading-astra/shared-types';
import { snapPriceToTick } from '../trading/decimalMath';
import {
  aggregatePositionsForOverlay,
  buildTradeMarkersForSeries,
  evaluateChartOrderContextActions,
  formatPositionPnlLabel,
  layoutRightEdgeTags,
  mapUtcIsoToBarTimeSec,
} from '../trading/chartOverlayMath';

const SAMPLE_QUOTE: TradingQuoteResponse = {
  symbol: 'XAUUSD',
  time_utc: '2025-06-02T10:15:00Z',
  bid: '3310.20',
  ask: '3310.50',
  spread_price: '0.30',
  spread_pips: '3.0',
  pip_value_per_lot: '10.00',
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

function makePos(overrides: Partial<PositionSchema> = {}): PositionSchema {
  return {
    id: 'pos-1',
    symbol: 'XAUUSD',
    side: 'buy',
    volume: '0.10',
    initial_volume: '0.10',
    open_price: '3300.00',
    open_time: '2025-06-02T10:02:00Z',
    sl: '3290.00',
    tp: '3320.00',
    status: 'open',
    floating_pnl: '102.00',
    floating_pips: '102.0',
    r_multiple: '1.02',
    margin: '330.00',
    commission: '0.00',
    swap: '0.00',
    spread_cost: '3.00',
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
    mfe_money: '110.00',
    mae_money: '-5.00',
    ...overrides,
  };
}

describe('snapPriceToTick & Phase 6B pure overlay math', () => {
  it('snaps arbitrary Decimal/number prices cleanly to instrument tick_size and digits', () => {
    expect(snapPriceToTick(3310.237, '0.01', 2)).toBe('3310.24');
    expect(snapPriceToTick('1.104567', '0.00001', 5)).toBe('1.10457');
    expect(snapPriceToTick(152.346, '0.001', 3)).toBe('152.346');
    expect(snapPriceToTick(5412.63, '0.25', 2)).toBe('5412.75');
    expect(snapPriceToTick('bad', '0.01', 2)).toBeNull();
  });

  it('stacks close right-edge tags without overlap and separates off-screen arrows', () => {
    const res = layoutRightEdgeTags(
      [
        {
          id: 't1',
          desiredY: 200,
          height: 20,
          price: 3310,
          priority: 10,
          kind: 'pos-entry',
          label: 'BUY 0.10',
          bgColor: '#111',
          textColor: '#fff',
          borderColor: '#0f0',
          closable: true,
          draggable: false,
        },
        {
          id: 't2',
          desiredY: 204,
          height: 20,
          price: 3309.5,
          priority: 5,
          kind: 'pos-sl',
          label: 'SL 3309.50',
          bgColor: '#111',
          textColor: '#fff',
          borderColor: '#f00',
          closable: true,
          draggable: true,
        },
        {
          id: 'above',
          desiredY: -25,
          height: 20,
          price: 3400,
          priority: 4,
          kind: 'pos-tp',
          label: 'TP 3400.00',
          bgColor: '#111',
          textColor: '#fff',
          borderColor: '#0f0',
          closable: true,
          draggable: true,
        },
        {
          id: 'below',
          desiredY: 520,
          height: 20,
          price: 3200,
          priority: 4,
          kind: 'pos-sl',
          label: 'SL 3200.00',
          bgColor: '#111',
          textColor: '#fff',
          borderColor: '#f00',
          closable: true,
          draggable: true,
        },
      ],
      { plotTop: 0, plotBottom: 400, gapPx: 4 },
    );

    const t1 = res.find((x) => x.id === 't1');
    const t2 = res.find((x) => x.id === 't2');
    expect(t1).toBeDefined();
    expect(t2).toBeDefined();
    if (!t1 || !t2) throw new Error('missing stacked tags');
    expect(Math.abs(t2.renderedY - t1.renderedY)).toBeGreaterThanOrEqual(24);
    expect(res.find((x) => x.id === 'above')?.offscreen).toBe('above');
    expect(res.find((x) => x.id === 'below')?.offscreen).toBe('below');
  });

  it('validates right-click order creation menu against live bid/ask strictly in Decimal', () => {
    const below = evaluateChartOrderContextActions({
      cursorPriceStr: '3305.00',
      quote: SAMPLE_QUOTE,
      digits: 2,
      disabled: false,
    });
    expect(below.find((a) => a.id === 'buy_limit')?.enabled).toBe(true);
    expect(below.find((a) => a.id === 'sell_stop')?.enabled).toBe(true);
    expect(below.find((a) => a.id === 'buy_stop')?.enabled).toBe(false);
    expect(below.find((a) => a.id === 'sell_limit')?.enabled).toBe(false);
    expect(below.find((a) => a.id === 'set_alert')?.enabled).toBe(false);
    expect(below.find((a) => a.id === 'set_alert')?.disabledReason).toBe('Phase 9');

    const above = evaluateChartOrderContextActions({
      cursorPriceStr: '3320.00',
      quote: SAMPLE_QUOTE,
      digits: 2,
      disabled: false,
    });
    expect(above.find((a) => a.id === 'sell_limit')?.enabled).toBe(true);
    expect(above.find((a) => a.id === 'buy_stop')?.enabled).toBe(true);
    expect(above.find((a) => a.id === 'buy_limit')?.enabled).toBe(false);
    expect(above.find((a) => a.id === 'sell_stop')?.enabled).toBe(false);
  });

  it('aggregates multiple open positions per symbol in netting mode and formats labels', () => {
    const p1 = makePos({ id: 'p1', volume: '0.10', open_price: '3300.00', floating_pnl: '50.00' });
    const p2 = makePos({ id: 'p2', volume: '0.30', open_price: '3304.00', floating_pnl: '90.00' });

    const hedged = aggregatePositionsForOverlay([p1, p2], 'hedging', 2, '0.01');
    expect(hedged).toHaveLength(2);

    const netted = aggregatePositionsForOverlay([p1, p2], 'netting', 2, '0.01');
    expect(netted).toHaveLength(1);
    const firstNet = netted[0];
    expect(firstNet?.volumeStr).toBe('0.40');
    expect(firstNet?.openPriceStr).toBe('3303.00');
    expect(firstNet?.floatingPnlStr).toBe('140.00');

    expect(
      formatPositionPnlLabel({
        floatingPnl: '140.00',
        floatingPips: '12.5',
        currency: 'USD',
        mode: 'money',
      }),
    ).toBe('+140.00 USD');
    expect(
      formatPositionPnlLabel({
        floatingPnl: '140.00',
        floatingPips: '12.5',
        currency: 'USD',
        mode: 'pips',
      }),
    ).toBe('+12.5p');
    expect(
      formatPositionPnlLabel({
        floatingPnl: '140.00',
        floatingPips: '12.5',
        currency: 'USD',
        mode: 'both',
      }),
    ).toBe('+140.00 USD (+12.5p)');
  });

  it('maps trade timestamps onto 1m, 15m, 1H, 1D bars and enforces zero look-ahead', () => {
    const t0 = Math.floor(Date.parse('2025-06-02T10:00:00Z') / 1000);
    const bars15m = [
      { timeSec: t0 },
      { timeSec: t0 + 900 },
      { timeSec: t0 + 1800 },
    ];
    const bars1H = [{ timeSec: t0 }, { timeSec: t0 + 3600 }];

    expect(mapUtcIsoToBarTimeSec(bars15m, '2025-06-02T10:18:42Z', 900, t0 + 2500)).toBe(t0 + 900);
    expect(mapUtcIsoToBarTimeSec(bars1H, '2025-06-02T10:42:00Z', 3600, t0 + 3600)).toBe(t0);
    // Look-ahead event strictly after replay cursor must be rejected
    expect(mapUtcIsoToBarTimeSec(bars15m, '2025-06-02T10:35:00Z', 900, t0 + 1000)).toBeNull();

    const closedPos = makePos({
      id: 'pos-closed-1',
      status: 'closed',
      open_time: '2025-06-02T10:05:00Z',
      close_time: '2025-06-02T10:20:00Z',
      close_price: '3312.50',
      close_reason: 'tp',
      net_realized_pnl: '125.00',
    });
    const pendingOrd: OrderSchema = {
      id: 'ord-1',
      symbol: 'XAUUSD',
      side: 'sell',
      type: 'limit',
      volume: '0.10',
      price: '3325.00',
      status: 'pending',
      created_time: '2025-06-02T10:12:00Z',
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
    };

    const built = buildTradeMarkersForSeries({
      bars: bars15m,
      timeframe: '15m',
      closedPositions: [closedPos],
      openPositions: [],
      orders: [pendingOrd],
      cursorUtc: '2025-06-02T10:30:00Z',
      showTradeMarkers: true,
      showPendingMarkers: true,
      digits: 2,
      lotStep: '0.01',
      currency: 'USD',
    });
    expect(built.markers.map((m) => m.id)).toEqual([
      'mk-open-pos-closed-1',
      'mk-close-pos-closed-1',
      'mk-ord-ord-1',
    ]);
    expect(built.connectors).toHaveLength(1);
    expect(built.connectors[0]?.entryTimeSec).toBe(t0);
    expect(built.connectors[0]?.exitTimeSec).toBe(t0 + 900);
  });
});
