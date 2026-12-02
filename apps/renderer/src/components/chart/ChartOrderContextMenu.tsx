import { BellOff, TrendingDown, TrendingUp } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { OrderSide, OrderType } from '@trading-astra/shared-types';
import type { RightClickOrderAction } from '../../trading/chartOverlayMath';

interface ChartOrderContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  symbol: string;
  priceLabel: string;
  actions: readonly RightClickOrderAction[];
  onSelectAction: (side: OrderSide, orderType: OrderType) => void;
  onClose: () => void;
}

export function ChartOrderContextMenu({
  open,
  x,
  y,
  symbol,
  priceLabel,
  actions,
  onSelectAction,
  onClose,
}: ChartOrderContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={menuRef}
      className="chart-context-menu"
      data-testid="chart-order-context-menu"
      role="menu"
      aria-label={`Create order on ${symbol} at ${priceLabel}`}
      style={{ left: `${x}px`, top: `${y}px` }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="chart-context-head">
        <span>{symbol}</span>
        <span className="tabular">{priceLabel}</span>
      </div>
      <div className="chart-context-items">
        {actions.map((action) => {
          const isAlert = action.id === 'set_alert';
          const isBuy = action.side === 'buy';
          return (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              data-testid={`ctx-order-${action.id}`}
              className={`chart-context-item ${isBuy ? 'is-buy' : action.side === 'sell' ? 'is-sell' : ''}`}
              disabled={!action.enabled}
              title={action.disabledReason ?? action.label}
              onClick={() => {
                if (action.enabled && action.side && action.orderType) {
                  onSelectAction(action.side, action.orderType);
                }
              }}
            >
              <span className="chart-context-item-left">
                {isAlert ? (
                  <BellOff size={13} aria-hidden="true" />
                ) : isBuy ? (
                  <TrendingUp size={13} aria-hidden="true" />
                ) : (
                  <TrendingDown size={13} aria-hidden="true" />
                )}
                <span>{action.label}</span>
              </span>
              {!action.enabled && action.disabledReason && (
                <span className="chart-context-hint">
                  {isAlert ? 'Phase 9' : 'Invalid'}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
