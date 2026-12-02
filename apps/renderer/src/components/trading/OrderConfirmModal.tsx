import { AlertTriangle, Check, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { OrderSide, OrderType, TradingPreviewResponse } from '@trading-astra/shared-types';
import { formatLots, formatMoney, formatPrice } from '../../trading/decimalMath';

export interface PendingOrderConfirmation {
  side: OrderSide;
  orderType: OrderType;
  symbol: string;
  volume: string;
  entryPrice: string | null;
  sl: string | null;
  tp: string | null;
  preview: TradingPreviewResponse | null;
}

interface OrderConfirmModalProps {
  order: PendingOrderConfirmation;
  digits: number;
  lotStep: string;
  currency: string;
  submitting: boolean;
  onConfirm: (enableOneClick: boolean) => void;
  onCancel: () => void;
}

export function OrderConfirmModal({
  order,
  digits,
  lotStep,
  currency,
  submitting,
  onConfirm,
  onCancel,
}: OrderConfirmModalProps) {
  const [dontAskAgain, setDontAskAgain] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!submitting) onCancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!submitting) onConfirm(dontAskAgain);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [dontAskAgain, onCancel, onConfirm, submitting]);

  const isBuy = order.side === 'buy';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Order"
    >
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className="modal-title-row">
            <AlertTriangle size={16} aria-hidden="true" />
            <h2>
              Confirm {isBuy ? 'BUY' : 'SELL'} {order.orderType.replace('_', '-')}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            disabled={submitting}
            onClick={onCancel}
            aria-label="Cancel order confirmation"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body form-stack">
          <div className="confirm-summary-grid">
            <div className="confirm-row">
              <span>Symbol</span>
              <strong>{order.symbol}</strong>
            </div>
            <div className="confirm-row">
              <span>Side / Type</span>
              <strong className={isBuy ? 'buy-text' : 'sell-text'}>
                {isBuy ? 'BUY' : 'SELL'} · {order.orderType.toUpperCase()}
              </strong>
            </div>
            <div className="confirm-row">
              <span>Volume (Lots)</span>
              <strong className="tabular">{formatLots(order.volume, lotStep)}</strong>
            </div>
            <div className="confirm-row">
              <span>Entry Price</span>
              <strong className="tabular">
                {order.entryPrice ? formatPrice(order.entryPrice, digits) : 'Market'}
              </strong>
            </div>
            <div className="confirm-row">
              <span>Stop Loss</span>
              <strong className="tabular">{order.sl ? formatPrice(order.sl, digits) : '—'}</strong>
            </div>
            <div className="confirm-row">
              <span>Take Profit</span>
              <strong className="tabular">{order.tp ? formatPrice(order.tp, digits) : '—'}</strong>
            </div>
            <div className="confirm-row">
              <span>Estimated Margin</span>
              <strong className="tabular">
                {order.preview
                  ? formatMoney(order.preview.required_margin, currency)
                  : '—'}
              </strong>
            </div>
            <div className="confirm-row">
              <span>Risk at SL</span>
              <strong className="tabular sell-text">
                {order.preview?.pnl_at_sl
                  ? formatMoney(order.preview.pnl_at_sl, currency, { signed: true })
                  : '—'}
              </strong>
            </div>
          </div>

          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
            />
            <span>Don&apos;t ask again (enables One-Click Trading; editable in Settings)</span>
          </label>
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={onCancel}
          >
            Cancel (Esc)
          </button>
          <button
            type="button"
            className={`btn ${isBuy ? 'btn-buy' : 'btn-sell'}`}
            disabled={submitting}
            onClick={() => onConfirm(dontAskAgain)}
          >
            <Check size={14} aria-hidden="true" />
            <span>{submitting ? 'Placing...' : `Confirm ${isBuy ? 'BUY' : 'SELL'} (Enter)`}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
