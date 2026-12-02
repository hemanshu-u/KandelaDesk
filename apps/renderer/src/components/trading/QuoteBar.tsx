import { Clock } from 'lucide-react';
import { memo } from 'react';
import type { TradingQuoteResponse } from '@trading-astra/shared-types';
import { formatReplayClockDisplay } from '../../replay/replayDateUtils';
import { formatPrice, formatSpread } from '../../trading/decimalMath';

interface QuoteBarProps {
  symbol: string;
  quote: TradingQuoteResponse | null;
  cursorUtc: string | null;
  displayTimezone: string;
}

export const QuoteBar = memo(function QuoteBar({
  symbol,
  quote,
  cursorUtc,
  displayTimezone,
}: QuoteBarProps) {
  const digits = quote?.digits ?? 2;
  const spreadText = formatSpread(quote?.spread_price, digits);
  const activeSymbol = quote?.symbol || symbol || '—';

  return (
    <section className="trade-quote-bar" aria-label="Live market quote">
      <div className="trade-quote-top">
        <span className="trade-quote-symbol">{activeSymbol}</span>
        <span className="trade-quote-time" title={cursorUtc ?? undefined}>
          <Clock size={11} aria-hidden="true" />
          <span>{formatReplayClockDisplay(cursorUtc, displayTimezone)}</span>
        </span>
      </div>
      <div className="trade-quote-prices">
        <div className="trade-quote-col">
          <span className="trade-quote-tag">Bid</span>
          <span className="trade-quote-num tabular sell-text">
            {formatPrice(quote?.bid, digits)}
          </span>
        </div>
        {spreadText && (
          <div className="trade-quote-spread" title="Current bid/ask spread">
            <span className="trade-quote-tag">Spread</span>
            <span className="tabular">{spreadText}</span>
          </div>
        )}
        <div className="trade-quote-col trade-quote-col-right">
          <span className="trade-quote-tag">Ask</span>
          <span className="trade-quote-num tabular buy-text">
            {formatPrice(quote?.ask, digits)}
          </span>
        </div>
      </div>
    </section>
  );
});
