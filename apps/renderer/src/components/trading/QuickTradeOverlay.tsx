import { ArrowDownRight, ArrowUpRight, Minus, Plus } from 'lucide-react';
import { useMemo } from 'react';
import type {
  OrderSide,
  TradingQuoteResponse,
  TradingSettingsSchema,
} from '@trading-astra/shared-types';
import {
  formatMoney,
  formatPrice,
  formatSpread,
  parseDecimal,
  stepLotInput,
  validateLotInput,
} from '../../trading/decimalMath';
import type { TradingStoreState } from '../../trading/tradingStore';

interface QuickTradeOverlayProps {
  trading: TradingStoreState;
  tradingSettings: TradingSettingsSchema;
  lotValue: string;
  submitting: boolean;
  onChangeLot: (nextLot: string) => void;
  onTriggerQuickSide: (side: OrderSide) => void;
}

export function QuickTradeOverlay({
  trading,
  tradingSettings,
  lotValue,
  submitting,
  onChangeLot,
  onTriggerQuickSide,
}: QuickTradeOverlayProps) {
  const quote: TradingQuoteResponse | null = trading.quote;
  const digits = quote?.digits ?? 2;
  const limits = useMemo(
    () =>
      quote
        ? { lot_min: quote.lot_min, lot_max: quote.lot_max, lot_step: quote.lot_step }
        : { lot_min: '0.01', lot_max: '100', lot_step: '0.01' },
    [quote],
  );
  const lotValidation = useMemo(() => validateLotInput(lotValue, limits), [lotValue, limits]);

  // Hidden completely when in Explorer (no active trading session)
  if (!trading.attached || trading.mode === 'no_session') {
    return null;
  }

  const disabledReason =
    trading.mode === 'read_only'
      ? 'Read-only ended session: quick trading disabled.'
      : trading.mode === 'locked'
        ? trading.account?.risk_lock_reason ||
          trading.account?.challenge_reason ||
          'Trading locked by risk or challenge rule.'
        : trading.mode === 'stale'
          ? trading.staleReason || 'Runtime stale: reset or acknowledge data change.'
          : trading.mode === 'faulted'
            ? 'Runtime faulted: rewind or reset session.'
            : trading.mode === 'finished'
              ? 'Session finished: trading closed.'
              : !quote?.bid || !quote?.ask
                ? 'Waiting for live quote…'
                : !lotValidation.valid
                  ? lotValidation.error
                  : null;

  const isDisabled = trading.mode !== 'active' || submitting || !quote?.bid || !quote?.ask;
  const spreadText = formatSpread(quote?.spread_price, digits);
  const currency = trading.account?.currency ?? 'USD';
  const totalFloating = trading.account?.floating_pnl ?? '0.00';
  const floatingDec = parseDecimal(totalFloating);
  const floatingClass =
    floatingDec && floatingDec.gt(0)
      ? 'is-positive'
      : floatingDec && floatingDec.lt(0)
        ? 'is-negative'
        : '';

  return (
    <div
      className="quick-trade-bar"
      data-testid="quick-trade-bar"
      title={disabledReason ?? undefined}
    >
      <button
        type="button"
        className="quick-side-btn is-sell"
        data-testid="quick-sell-btn"
        disabled={isDisabled || !lotValidation.valid}
        title={disabledReason ?? `Sell Market (${tradingSettings.one_click_trading ? 'One-click ON' : 'Confirmation required'})`}
        onClick={() => onTriggerQuickSide('sell')}
        aria-label="Chart Quick Sell Market"
      >
        <span className="quick-side-cap">
          <ArrowDownRight size={12} aria-hidden="true" />
          <span>SELL</span>
        </span>
        <span className="quick-side-px tabular">{formatPrice(quote?.bid, digits)}</span>
      </button>

      {spreadText && (
        <span className="quick-spread-badge tabular" title="Current spread">
          {spreadText}
        </span>
      )}

      <div className={`quick-lot-box ${!lotValidation.valid ? 'has-error' : ''}`}>
        <button
          type="button"
          className="quick-lot-step"
          disabled={trading.mode !== 'active' || submitting}
          onClick={() => onChangeLot(stepLotInput(lotValue, limits, -1))}
          aria-label="Decrease quick order lot"
          title="Decrease lot by step"
        >
          <Minus size={11} aria-hidden="true" />
        </button>
        <input
          type="text"
          inputMode="decimal"
          className="quick-lot-input tabular"
          data-testid="quick-lot-input"
          aria-label="Quick order lot"
          value={lotValue}
          disabled={trading.mode !== 'active' || submitting}
          onChange={(e) => onChangeLot(e.target.value)}
          title={!lotValidation.valid ? lotValidation.error : 'Synced order lot size'}
        />
        <button
          type="button"
          className="quick-lot-step"
          disabled={trading.mode !== 'active' || submitting}
          onClick={() => onChangeLot(stepLotInput(lotValue, limits, 1))}
          aria-label="Increase quick order lot"
          title="Increase lot by step"
        >
          <Plus size={11} aria-hidden="true" />
        </button>
      </div>

      <button
        type="button"
        className="quick-side-btn is-buy"
        data-testid="quick-buy-btn"
        disabled={isDisabled || !lotValidation.valid}
        title={disabledReason ?? `Buy Market (${tradingSettings.one_click_trading ? 'One-click ON' : 'Confirmation required'})`}
        onClick={() => onTriggerQuickSide('buy')}
        aria-label="Chart Quick Buy Market"
      >
        <span className="quick-side-cap">
          <ArrowUpRight size={12} aria-hidden="true" />
          <span>BUY</span>
        </span>
        <span className="quick-side-px tabular">{formatPrice(quote?.ask, digits)}</span>
      </button>

      {tradingSettings.chart_show_total_pnl_chip && trading.account && (
        <span
          className={`quick-total-pnl-chip tabular ${floatingClass}`}
          data-testid="total-floating-pnl-chip"
          title="Total floating P&L across open positions"
        >
          Float: {formatMoney(totalFloating, currency, { signed: true })}
        </span>
      )}
    </div>
  );
}
