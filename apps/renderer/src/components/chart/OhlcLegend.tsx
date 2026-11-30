import type { DailyCandleAnchor, Timeframe } from '@trading-astra/shared-types';
import type { ChartBar } from '../../chart/types';
import { formatUtcInTimeZone } from '../../utils/timezone';

interface OhlcLegendProps {
  symbol: string;
  timeframe: Timeframe;
  digits: number;
  bar: ChartBar | null;
  displayTimezone: string;
  anchor: DailyCandleAnchor;
}

function formatPrice(val: number, digits: number): string {
  return val.toFixed(Math.max(0, Math.min(8, digits)));
}

export function OhlcLegend({
  symbol,
  timeframe,
  digits,
  bar,
  displayTimezone,
  anchor,
}: OhlcLegendProps) {
  if (!bar) {
    return (
      <div className="ohlc-legend" aria-label="OHLC legend">
        <span className="legend-symbol">{symbol || '—'}</span>
        <span className="badge">{timeframe}</span>
        <span className="muted-note">No bar selected</span>
      </div>
    );
  }

  const diff = bar.close - bar.open;
  const pct = bar.open !== 0 ? (diff / bar.open) * 100 : 0;
  const isUp = diff >= 0;
  const resBadge =
    bar.nativeResolution === timeframe
      ? `native ${bar.nativeResolution}`
      : `built from ${bar.nativeResolution}`;

  return (
    <div className="ohlc-legend" aria-label="OHLC legend">
      <div className="legend-group">
        <span className="legend-symbol">{symbol}</span>
        <span className="badge">{timeframe}</span>
        <span
          className={`badge ${bar.nativeResolution === timeframe ? 'badge-ok' : ''}`}
          title={`Constructed from stored ${bar.nativeResolution} native data`}
        >
          {resBadge}
        </span>
        {bar.partial && (
          <span
            className="badge badge-warn"
            title="Incomplete bucket: edge of data range, gap, or fewer sub-bars than full interval"
          >
            partial
          </span>
        )}
        {bar.anchorMismatch && (
          <span
            className="badge badge-warn"
            title={`Coarse source timestamps do not align cleanly with anchor ${anchor.tz} ${anchor.time}`}
          >
            anchor mismatch
          </span>
        )}
      </div>

      <div className="legend-metrics mono">
        <span>
          <span className="legend-k">O</span>{' '}
          <span className={isUp ? 'val-up' : 'val-down'}>{formatPrice(bar.open, digits)}</span>
        </span>
        <span>
          <span className="legend-k">H</span>{' '}
          <span className={isUp ? 'val-up' : 'val-down'}>{formatPrice(bar.high, digits)}</span>
        </span>
        <span>
          <span className="legend-k">L</span>{' '}
          <span className={isUp ? 'val-up' : 'val-down'}>{formatPrice(bar.low, digits)}</span>
        </span>
        <span>
          <span className="legend-k">C</span>{' '}
          <span className={isUp ? 'val-up' : 'val-down'}>{formatPrice(bar.close, digits)}</span>
        </span>
        <span className={isUp ? 'val-up' : 'val-down'}>
          {isUp ? '+' : ''}
          {formatPrice(diff, digits)} ({isUp ? '+' : ''}
          {pct.toFixed(2)}%)
        </span>
        {bar.volume !== null && (
          <span>
            <span className="legend-k">Vol</span> {bar.volume.toLocaleString('en-US', { maximumFractionDigits: 2 })}
          </span>
        )}
        {bar.spread !== null && (
          <span>
            <span className="legend-k">Spread</span> {bar.spread}
          </span>
        )}
      </div>

      <div className="legend-time mono">
        {formatUtcInTimeZone(bar.time * 1000, displayTimezone, { includeSeconds: false })}
      </div>
    </div>
  );
}
