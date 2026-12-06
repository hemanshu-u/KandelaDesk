import Decimal from 'decimal.js';
import type {
  OrderSchema,
  OrderSide,
  OrderType,
  PositionSchema,
  TradingQuoteResponse,
} from '@trading-astra/shared-types';
import {
  formatLots,
  formatMoney,
  formatPrice,
  formatRMultiple,
  formatSignedPips,
  parseDecimal,
} from './decimalMath';

export type ChartTradeLabelMode = 'money' | 'pips' | 'both';

export type TimelineBarRef = { timeSec: number } | { time: number };

function getTimelineBarTimeSec(bar: TimelineBarRef): number {
  return 'timeSec' in bar ? bar.timeSec : bar.time;
}

export interface OverlayTagBracketHandle {
  id: string;
  ownerId: string;
  ownerKind: 'position' | 'order';
  field: 'sl' | 'tp';
  text: 'SL' | 'TP';
  priceStr: string;
  price: number;
  color: string;
}

export interface OverlayTagInput {
  id: string;
  desiredY: number;
  height: number;
  price: number;
  priority: number;
  kind: 'pos-entry' | 'pos-sl' | 'pos-tp' | 'ord-entry' | 'ord-sl' | 'ord-tp' | 'draft';
  label: string;
  dragPrefix?: string;
  bgColor: string;
  textColor: string;
  borderColor: string;
  closable: boolean;
  draggable: boolean;
  bracketHandles?: readonly OverlayTagBracketHandle[];
}

export interface OverlayTagLayout extends OverlayTagInput {
  renderedY: number;
  offscreen: 'none' | 'above' | 'below';
  leaderOffset: boolean;
}

export interface RightClickOrderAction {
  id: 'buy_limit' | 'sell_limit' | 'buy_stop' | 'sell_stop' | 'buy_market' | 'sell_market' | 'set_alert';
  label: string;
  side: OrderSide | null;
  orderType: OrderType | null;
  enabled: boolean;
  disabledReason?: string;
}

export interface MappedTradeMarker {
  id: string;
  positionId: string;
  kind: 'entry' | 'exit' | 'pending';
  side: OrderSide;
  timeSec: number;
  exactTimeUtc: string;
  price: number;
  priceStr: string;
  lotsStr: string;
  label: string;
  subLabel: string;
  closeReason?: string | null;
  netPnlStr?: string | null;
  pipsStr?: string | null;
  rMultipleStr?: string | null;
  positive?: boolean;
}

export interface MappedTradeConnector {
  id: string;
  entryTimeSec: number;
  entryPrice: number;
  exitTimeSec: number;
  exitPrice: number;
  positive: boolean;
  side: OrderSide;
}

export interface PositionOverlayAggregation {
  id: string;
  representativePositionId: string;
  memberIds: string[];
  symbol: string;
  side: OrderSide;
  volumeStr: string;
  openPriceStr: string;
  slStr: string | null;
  tpStr: string | null;
  floatingPnlStr: string;
  floatingPipsStr: string | null;
  rMultipleStr: string | null;
  breakEvenPriceStr: string | null;
  trailingPriceStr: string | null;
  trailingActivated: boolean;
  breakEvenApplied: boolean;
}

const TIMEFRAME_DEFAULT_SEC: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1H': 3600,
  '4H': 14400,
  '1D': 86400,
  '1W': 604800,
  '1M': 2592000,
};

export function timeframeToApproxSeconds(timeframe: string): number {
  return TIMEFRAME_DEFAULT_SEC[timeframe] ?? 60;
}

/**
 * Lay out right-edge canvas pill tags so labels never overlap each other or exit the plot pane.
 * Vertical lines above/below the plot pane become compact clickable offscreen indicators.
 */
export function layoutRightEdgeTags(
  items: readonly OverlayTagInput[],
  bounds: { plotTop: number; plotBottom: number; gapPx?: number },
): OverlayTagLayout[] {
  const { plotTop, plotBottom, gapPx = 3 } = bounds;
  if (plotBottom <= plotTop + 20) {
    return items.map((item) => ({
      ...item,
      renderedY: item.desiredY,
      offscreen: 'none',
      leaderOffset: false,
    }));
  }

  const above: OverlayTagInput[] = [];
  const below: OverlayTagInput[] = [];
  const onscreen: OverlayTagInput[] = [];

  for (const item of items) {
    const half = item.height / 2;
    if (item.desiredY < plotTop + half * 0.4) {
      above.push(item);
    } else if (item.desiredY > plotBottom - half * 0.4) {
      below.push(item);
    } else {
      onscreen.push(item);
    }
  }

  const resolved: OverlayTagLayout[] = [];
  const sorted = [...onscreen].sort((a, b) => {
    const dy = a.desiredY - b.desiredY;
    if (Math.abs(dy) > 0.5) return dy;
    return b.priority - a.priority;
  });

  const positions: number[] = sorted.map((t) => {
    const half = t.height / 2;
    return Math.max(plotTop + half + 2, Math.min(plotBottom - half - 2, t.desiredY));
  });

  for (let i = 1; i < sorted.length; i += 1) {
    const prevItem = sorted[i - 1];
    const curItem = sorted[i];
    const prevY = positions[i - 1];
    const curY = positions[i];
    if (!prevItem || !curItem || prevY === undefined || curY === undefined) continue;
    const minCenter = prevY + prevItem.height / 2 + gapPx + curItem.height / 2;
    if (curY < minCenter) {
      positions[i] = minCenter;
    }
  }

  if (sorted.length > 0) {
    const lastIdx = sorted.length - 1;
    const lastItem = sorted[lastIdx];
    const lastY = positions[lastIdx];
    if (lastItem && lastY !== undefined) {
      const maxLastCenter = plotBottom - lastItem.height / 2 - 2;
      if (lastY > maxLastCenter) {
        positions[lastIdx] = maxLastCenter;
      }
    }
    for (let i = sorted.length - 2; i >= 0; i -= 1) {
      const nextItem = sorted[i + 1];
      const curItem = sorted[i];
      const nextY = positions[i + 1];
      const curY = positions[i];
      if (!nextItem || !curItem || nextY === undefined || curY === undefined) continue;
      const maxCenter = nextY - nextItem.height / 2 - gapPx - curItem.height / 2;
      const minCenter = plotTop + curItem.height / 2 + 2;
      let clamped = curY > maxCenter ? maxCenter : curY;
      if (clamped < minCenter) clamped = minCenter;
      positions[i] = clamped;
    }
  }

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    const renderedY = positions[i];
    if (!item || renderedY === undefined) continue;
    resolved.push({
      ...item,
      renderedY,
      offscreen: 'none',
      leaderOffset: Math.abs(renderedY - item.desiredY) > 1.5,
    });
  }

  const sortedAbove = [...above].sort((a, b) => b.priority - a.priority || b.price - a.price);
  sortedAbove.forEach((item, idx) => {
    resolved.push({
      ...item,
      renderedY: plotTop + 12 + idx * (item.height + 2),
      offscreen: 'above',
      leaderOffset: false,
    });
  });

  const sortedBelow = [...below].sort((a, b) => b.priority - a.priority || a.price - b.price);
  sortedBelow.forEach((item, idx) => {
    resolved.push({
      ...item,
      renderedY: plotBottom - 12 - idx * (item.height + 2),
      offscreen: 'below',
      leaderOffset: false,
    });
  });

  return resolved;
}

/**
 * Determine chart right-click order creation options & disabled reasons strictly from live Decimal bid/ask.
 */
export function evaluateChartOrderContextActions(params: {
  cursorPriceStr: string;
  quote: TradingQuoteResponse | null;
  digits: number;
  disabled: boolean;
  disabledReason?: string;
  alertDisabled?: boolean;
  alertDisabledReason?: string;
}): RightClickOrderAction[] {
  const {
    cursorPriceStr,
    quote,
    digits,
    disabled,
    disabledReason,
    alertDisabled = false,
    alertDisabledReason,
  } = params;
  const cursorDec = parseDecimal(cursorPriceStr);
  const bidDec = parseDecimal(quote?.bid);
  const askDec = parseDecimal(quote?.ask);
  const pxLabel = cursorDec ? formatPrice(cursorPriceStr, digits) : '—';
  const bidLabel = bidDec ? formatPrice(quote?.bid, digits) : '—';
  const askLabel = askDec ? formatPrice(quote?.ask, digits) : '—';

  const blocked = disabled || !cursorDec || !bidDec || !askDec;
  const baseBlock = disabledReason || 'Trading unavailable in current state.';

  const buyLimitValid = !blocked && Boolean(cursorDec && askDec && cursorDec.lt(askDec));
  const sellLimitValid = !blocked && Boolean(cursorDec && bidDec && cursorDec.gt(bidDec));
  const buyStopValid = !blocked && Boolean(cursorDec && askDec && cursorDec.gt(askDec));
  const sellStopValid = !blocked && Boolean(cursorDec && bidDec && cursorDec.lt(bidDec));

  return [
    {
      id: 'buy_limit',
      label: `Buy Limit @ ${pxLabel}`,
      side: 'buy',
      orderType: 'limit',
      enabled: buyLimitValid,
      disabledReason: buyLimitValid
        ? undefined
        : disabled
          ? baseBlock
          : `Buy Limit must be below Ask (${askLabel})`,
    },
    {
      id: 'sell_limit',
      label: `Sell Limit @ ${pxLabel}`,
      side: 'sell',
      orderType: 'limit',
      enabled: sellLimitValid,
      disabledReason: sellLimitValid
        ? undefined
        : disabled
          ? baseBlock
          : `Sell Limit must be above Bid (${bidLabel})`,
    },
    {
      id: 'buy_stop',
      label: `Buy Stop @ ${pxLabel}`,
      side: 'buy',
      orderType: 'stop',
      enabled: buyStopValid,
      disabledReason: buyStopValid
        ? undefined
        : disabled
          ? baseBlock
          : `Buy Stop must be above Ask (${askLabel})`,
    },
    {
      id: 'sell_stop',
      label: `Sell Stop @ ${pxLabel}`,
      side: 'sell',
      orderType: 'stop',
      enabled: sellStopValid,
      disabledReason: sellStopValid
        ? undefined
        : disabled
          ? baseBlock
          : `Sell Stop must be below Bid (${bidLabel})`,
    },
    {
      id: 'buy_market',
      label: `Buy Market @ ${askLabel}`,
      side: 'buy',
      orderType: 'market',
      enabled: !disabled && Boolean(askDec),
      disabledReason: !disabled && askDec ? undefined : baseBlock,
    },
    {
      id: 'sell_market',
      label: `Sell Market @ ${bidLabel}`,
      side: 'sell',
      orderType: 'market',
      enabled: !disabled && Boolean(bidDec),
      disabledReason: !disabled && bidDec ? undefined : baseBlock,
    },
    {
      id: 'set_alert',
      label: `Set Alert @ ${pxLabel}`,
      side: null,
      orderType: null,
      enabled: !alertDisabled && Boolean(cursorDec),
      disabledReason:
        !alertDisabled && cursorDec
          ? undefined
          : alertDisabledReason || 'Alerts disabled in current state.',
    },
  ];
}

function resolveBreakEvenTargetStr(pos: PositionSchema, digits: number): string | null {
  if (!pos.break_even || pos.break_even_applied) return null;
  const trigPx = parseDecimal(
    typeof pos.break_even.trigger_price === 'string'
      ? pos.break_even.trigger_price
      : null,
  );
  if (trigPx) return trigPx.toFixed(digits, Decimal.ROUND_HALF_UP);
  const openDec = parseDecimal(pos.open_price);
  return openDec ? openDec.toFixed(digits, Decimal.ROUND_HALF_UP) : null;
}

function resolveTrailingHintStr(pos: PositionSchema, digits: number): string | null {
  if (!pos.trailing_stop) return null;
  const actPx = parseDecimal(
    typeof pos.trailing_stop.activation_price === 'string'
      ? pos.trailing_stop.activation_price
      : null,
  );
  if (actPx) return actPx.toFixed(digits, Decimal.ROUND_HALF_UP);
  if (pos.trailing_activated && pos.sl) {
    const slDec = parseDecimal(pos.sl);
    return slDec ? slDec.toFixed(digits, Decimal.ROUND_HALF_UP) : null;
  }
  return null;
}

/**
 * Aggregate positions when netting mode is active (single entry line per symbol with weighted avg entry),
 * or preserve one entry line per position in hedging mode.
 */
export function aggregatePositionsForOverlay(
  positions: readonly PositionSchema[],
  accountMode: 'hedging' | 'netting' | undefined,
  digits: number,
  lotStep: string,
): PositionOverlayAggregation[] {
  const singleProjection = (pos: PositionSchema): PositionOverlayAggregation => ({
    id: pos.id,
    representativePositionId: pos.id,
    memberIds: [pos.id],
    symbol: pos.symbol,
    side: pos.side,
    volumeStr: formatLots(pos.volume, lotStep),
    openPriceStr: formatPrice(pos.open_price, digits),
    slStr: pos.sl ?? null,
    tpStr: pos.tp ?? null,
    floatingPnlStr: pos.floating_pnl ?? '0.00',
    floatingPipsStr: pos.floating_pips ?? null,
    rMultipleStr: pos.r_multiple ?? null,
    breakEvenPriceStr: resolveBreakEvenTargetStr(pos, digits),
    trailingPriceStr: resolveTrailingHintStr(pos, digits),
    trailingActivated: pos.trailing_activated ?? false,
    breakEvenApplied: pos.break_even_applied ?? false,
  });

  if (accountMode !== 'netting') {
    return positions.map(singleProjection);
  }

  const bySymbol = new Map<string, PositionSchema[]>();
  for (const pos of positions) {
    const arr = bySymbol.get(pos.symbol) ?? [];
    arr.push(pos);
    bySymbol.set(pos.symbol, arr);
  }

  const result: PositionOverlayAggregation[] = [];
  for (const [symbol, group] of bySymbol) {
    const first = group[0];
    if (!first) continue;
    if (group.length === 1) {
      result.push(singleProjection(first));
      continue;
    }

    let totalVol = new Decimal(0);
    let weightedSum = new Decimal(0);
    let totalPnl = new Decimal(0);
    for (const pos of group) {
      const vol = parseDecimal(pos.volume) ?? new Decimal(0);
      const px = parseDecimal(pos.open_price) ?? new Decimal(0);
      const pnl = parseDecimal(pos.floating_pnl) ?? new Decimal(0);
      totalVol = totalVol.plus(vol);
      weightedSum = weightedSum.plus(px.times(vol));
      totalPnl = totalPnl.plus(pnl);
    }
    const avgEntry = totalVol.gt(0)
      ? weightedSum.div(totalVol).toFixed(digits, Decimal.ROUND_HALF_UP)
      : formatPrice(first.open_price, digits);

    result.push({
      id: first.id,
      representativePositionId: first.id,
      memberIds: group.map((g) => g.id),
      symbol,
      side: first.side,
      volumeStr: totalVol.toFixed(Math.max(2, parseDecimal(lotStep)?.decimalPlaces() ?? 2)),
      openPriceStr: avgEntry,
      slStr: first.sl ?? null,
      tpStr: first.tp ?? null,
      floatingPnlStr: totalPnl.toFixed(2, Decimal.ROUND_HALF_UP),
      floatingPipsStr: first.floating_pips ?? null,
      rMultipleStr: first.r_multiple ?? null,
      breakEvenPriceStr: resolveBreakEvenTargetStr(first, digits),
      trailingPriceStr: resolveTrailingHintStr(first, digits),
      trailingActivated: group.some((g) => Boolean(g.trailing_activated)),
      breakEvenApplied: group.some((g) => Boolean(g.break_even_applied)),
    });
  }
  return result;
}

/**
 * Format running P&L label for entry tag respecting user setting (`money` | `pips` | `both`).
 */
export function formatPositionPnlLabel(params: {
  floatingPnl: string;
  floatingPips: string | null;
  currency: string;
  mode: ChartTradeLabelMode;
}): string {
  const moneyPart = formatMoney(params.floatingPnl, params.currency, { signed: true });
  const pipsPart = params.floatingPips ? `${formatSignedPips(params.floatingPips)}p` : null;
  if (params.mode === 'money' || !pipsPart) return moneyPart;
  if (params.mode === 'pips') return pipsPart;
  return `${moneyPart} (${pipsPart})`;
}

/**
 * Map an exact UTC ISO event timestamp onto the containing bar's `timeSec` across 1m..1M bars.
 * Returns `null` if bars are empty, the event is before the first bar, or after replay cursor / bar range.
 */
export function mapUtcIsoToBarTimeSec(
  bars: readonly TimelineBarRef[],
  isoUtc: string | null | undefined,
  barSpanSec: number,
  cursorSec?: number | null,
): number | null {
  if (!isoUtc || bars.length === 0) return null;
  const ms = Date.parse(isoUtc);
  if (!Number.isFinite(ms)) return null;
  const eventSec = Math.floor(ms / 1000);
  if (cursorSec !== undefined && cursorSec !== null && eventSec > cursorSec) {
    return null;
  }

  const firstBar = bars[0];
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  if (!firstBar || !lastBar) return null;

  const firstTimeSec = getTimelineBarTimeSec(firstBar);
  const lastTimeSec = getTimelineBarTimeSec(lastBar);
  if (eventSec < firstTimeSec) return null;
  if (eventSec >= lastTimeSec) {
    if (eventSec <= lastTimeSec + Math.max(60, barSpanSec)) {
      return lastTimeSec;
    }
    return null;
  }

  let lo = 0;
  let hi = lastIdx;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    const midBar = bars[mid];
    if (midBar && getTimelineBarTimeSec(midBar) <= eventSec) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const resolved = bars[lo];
  return resolved ? getTimelineBarTimeSec(resolved) : null;
}

/**
 * Build closed-trade entry/exit markers & dashed connectors + optional pending-order markers,
 * clamped strictly to <= cursorUtc (zero look-ahead) and mapped to displayed timeframe bars.
 */
export function buildTradeMarkersForSeries(params: {
  bars: readonly TimelineBarRef[];
  timeframe: string;
  closedPositions: readonly PositionSchema[];
  openPositions: readonly PositionSchema[];
  orders: readonly OrderSchema[];
  cursorUtc: string | null;
  showTradeMarkers: boolean;
  showPendingMarkers: boolean;
  digits: number;
  lotStep: string;
  currency: string;
}): {
  markers: MappedTradeMarker[];
  connectors: MappedTradeConnector[];
} {
  if (!params.showTradeMarkers && !params.showPendingMarkers) {
    return { markers: [], connectors: [] };
  }
  if (params.bars.length === 0) {
    return { markers: [], connectors: [] };
  }

  const cursorMs = params.cursorUtc ? Date.parse(params.cursorUtc) : NaN;
  const cursorSec = Number.isFinite(cursorMs) ? Math.floor(cursorMs / 1000) : null;
  const barSpanSec = timeframeToApproxSeconds(params.timeframe);

  const markers: MappedTradeMarker[] = [];
  const connectors: MappedTradeConnector[] = [];

  if (params.showTradeMarkers) {
    for (const pos of params.closedPositions) {
      const openTimeSec = mapUtcIsoToBarTimeSec(params.bars, pos.open_time, barSpanSec, cursorSec);
      const closeTimeSec = pos.close_time
        ? mapUtcIsoToBarTimeSec(params.bars, pos.close_time, barSpanSec, cursorSec)
        : null;

      const openPx = Number(pos.open_price);
      const lotsStr = formatLots(pos.initial_volume || pos.volume, params.lotStep);
      const openPxStr = formatPrice(pos.open_price, params.digits);
      const netDec = parseDecimal(pos.net_realized_pnl);
      const positive = netDec ? netDec.gte(0) : true;

      if (openTimeSec !== null && Number.isFinite(openPx)) {
        markers.push({
          id: `mk-open-${pos.id}`,
          positionId: pos.id,
          kind: 'entry',
          side: pos.side,
          timeSec: openTimeSec,
          exactTimeUtc: pos.open_time,
          price: openPx,
          priceStr: openPxStr,
          lotsStr,
          label: `${pos.side === 'buy' ? 'BUY' : 'SELL'} ${lotsStr}`,
          subLabel: `@ ${openPxStr}`,
          positive,
        });
      }

      if (closeTimeSec !== null && pos.close_price && pos.close_time) {
        const closePx = Number(pos.close_price);
        const closePxStr = formatPrice(pos.close_price, params.digits);
        const netStr = formatMoney(pos.net_realized_pnl, params.currency, { signed: true });
        const pipsStr = pos.floating_pips ? `${formatSignedPips(pos.floating_pips)} pips` : null;
        const rStr = pos.r_multiple ? formatRMultiple(pos.r_multiple) : null;

        if (Number.isFinite(closePx)) {
          markers.push({
            id: `mk-close-${pos.id}`,
            positionId: pos.id,
            kind: 'exit',
            side: pos.side,
            timeSec: closeTimeSec,
            exactTimeUtc: pos.close_time,
            price: closePx,
            priceStr: closePxStr,
            lotsStr,
            label: netStr,
            subLabel: `${pos.close_reason?.toUpperCase() ?? 'CLOSE'} @ ${closePxStr}`,
            closeReason: pos.close_reason,
            netPnlStr: netStr,
            pipsStr,
            rMultipleStr: rStr,
            positive,
          });
        }

        if (openTimeSec !== null && Number.isFinite(openPx) && Number.isFinite(closePx)) {
          connectors.push({
            id: `conn-${pos.id}`,
            entryTimeSec: openTimeSec,
            entryPrice: openPx,
            exitTimeSec: closeTimeSec,
            exitPrice: closePx,
            positive,
            side: pos.side,
          });
        }
      }
    }

    for (const pos of params.openPositions) {
      const openTimeSec = mapUtcIsoToBarTimeSec(params.bars, pos.open_time, barSpanSec, cursorSec);
      const openPx = Number(pos.open_price);
      if (openTimeSec !== null && Number.isFinite(openPx)) {
        const lotsStr = formatLots(pos.volume, params.lotStep);
        const openPxStr = formatPrice(pos.open_price, params.digits);
        markers.push({
          id: `mk-open-live-${pos.id}`,
          positionId: pos.id,
          kind: 'entry',
          side: pos.side,
          timeSec: openTimeSec,
          exactTimeUtc: pos.open_time,
          price: openPx,
          priceStr: openPxStr,
          lotsStr,
          label: `${pos.side === 'buy' ? 'BUY' : 'SELL'} ${lotsStr}`,
          subLabel: `@ ${openPxStr}`,
          positive: true,
        });
      }
    }
  }

  if (params.showPendingMarkers) {
    for (const ord of params.orders) {
      if (ord.type === 'market') continue;
      const tSec = mapUtcIsoToBarTimeSec(params.bars, ord.created_time, barSpanSec, cursorSec);
      const pxRaw = ord.price ?? ord.stop_price ?? ord.limit_price;
      const px = Number(pxRaw);
      if (tSec !== null && pxRaw && Number.isFinite(px)) {
        markers.push({
          id: `mk-ord-${ord.id}`,
          positionId: ord.position_id ?? ord.id,
          kind: 'pending',
          side: ord.side,
          timeSec: tSec,
          exactTimeUtc: ord.created_time,
          price: px,
          priceStr: formatPrice(pxRaw, params.digits),
          lotsStr: formatLots(ord.volume, params.lotStep),
          label: `${ord.side.toUpperCase()} ${ord.type.replace('_', '-').toUpperCase()}`,
          subLabel: `${ord.status.toUpperCase()} @ ${formatPrice(pxRaw, params.digits)}`,
          positive: ord.side === 'buy',
        });
      }
    }
  }

  return { markers, connectors };
}
