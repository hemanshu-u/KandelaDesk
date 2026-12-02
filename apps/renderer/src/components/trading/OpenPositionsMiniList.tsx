import { ArrowDownRight, ArrowUpRight, Minus, X } from 'lucide-react';
import { memo } from 'react';
import type { PositionSchema } from '@trading-astra/shared-types';
import {
  compareDecimalStrings,
  formatLots,
  formatMoney,
  formatPrice,
} from '../../trading/decimalMath';

interface OpenPositionMiniRowProps {
  position: PositionSchema;
  currency: string;
  digits: number;
  lotStep: string;
  disabled: boolean;
  busy: boolean;
  onSelect: (positionId: string) => void;
  onQuickClose: (positionId: string) => void;
}

const OpenPositionMiniRow = memo(function OpenPositionMiniRow({
  position,
  currency,
  digits,
  lotStep,
  disabled,
  busy,
  onSelect,
  onQuickClose,
}: OpenPositionMiniRowProps) {
  const isBuy = position.side === 'buy';
  const pnlCmp = compareDecimalStrings(position.floating_pnl, '0');
  const pnlTone = pnlCmp > 0 ? 'pos' : pnlCmp < 0 ? 'neg' : 'flat';

  return (
    <div
      className="mini-pos-row"
      role="button"
      tabIndex={0}
      onClick={() => onSelect(position.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(position.id);
        }
      }}
    >
      <div className="mini-pos-left">
        <span className={`side-pill side-${position.side}`}>
          {isBuy ? (
            <ArrowUpRight size={11} aria-hidden="true" />
          ) : (
            <ArrowDownRight size={11} aria-hidden="true" />
          )}
          <span>{isBuy ? 'BUY' : 'SELL'}</span>
        </span>
        <span className="tabular mini-pos-lots">{formatLots(position.volume, lotStep)}</span>
        <span className="tabular mini-pos-entry">@{formatPrice(position.open_price, digits)}</span>
      </div>
      <div className="mini-pos-right">
        <span className={`tabular mini-pos-pnl pnl-${pnlTone}`}>
          {pnlCmp === 0 && <Minus size={10} aria-hidden="true" />}
          {formatMoney(position.floating_pnl, currency, { signed: true })}
        </span>
        <button
          type="button"
          className="icon-btn mini-close-btn"
          disabled={disabled || busy}
          onClick={(e) => {
            e.stopPropagation();
            onQuickClose(position.id);
          }}
          title={`Quick close ${position.id}`}
          aria-label={`Close position ${position.id}`}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});

interface OpenPositionsMiniListProps {
  positions: readonly PositionSchema[];
  currency: string;
  digits: number;
  lotStep: string;
  disabled: boolean;
  closingPositionId: string | null;
  onSelectPosition: (positionId: string) => void;
  onQuickClose: (positionId: string) => void;
  onViewAll: () => void;
}

export const OpenPositionsMiniList = memo(function OpenPositionsMiniList({
  positions,
  currency,
  digits,
  lotStep,
  disabled,
  closingPositionId,
  onSelectPosition,
  onQuickClose,
  onViewAll,
}: OpenPositionsMiniListProps) {
  const topFive = positions.slice(0, 5);

  return (
    <section className="trade-mini-positions" aria-label="Open positions quick list">
      <div className="trade-section-header">
        <span className="trade-section-title">Open Positions ({positions.length})</span>
        <button
          type="button"
          className="btn-link"
          onClick={onViewAll}
        >
          View all
        </button>
      </div>

      {topFive.length === 0 ? (
        <div className="trade-muted-note">No open positions.</div>
      ) : (
        <div className="mini-pos-list">
          {topFive.map((pos) => (
            <OpenPositionMiniRow
              key={pos.id}
              position={pos}
              currency={currency}
              digits={digits}
              lotStep={lotStep}
              disabled={disabled}
              busy={closingPositionId === pos.id}
              onSelect={onSelectPosition}
              onQuickClose={onQuickClose}
            />
          ))}
        </div>
      )}
    </section>
  );
});
