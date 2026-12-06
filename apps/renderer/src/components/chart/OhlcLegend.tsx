import { Layers, X } from 'lucide-react';
import { useState } from 'react';
import type {
  ChartCoverageResponse,
  DailyCandleAnchor,
  SymbolRangeInfo,
  Timeframe,
} from '@kandeladesk/shared-types';
import {
  buildMergedCoverageSegments,
  isMixedResolutionCoverage,
} from '../../chart/coverageHonesty';
import type { ChartBar } from '../../chart/types';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';
import { formatUtcInTimeZone } from '../../utils/timezone';

interface OhlcLegendProps {
  symbol: string;
  timeframe: Timeframe;
  digits: number;
  bar: ChartBar | null;
  loading?: boolean;
  visible?: boolean;
  isSynthetic?: boolean;
  displayTimezone: string;
  anchor: DailyCandleAnchor;
  coverage: ChartCoverageResponse | null;
  symbolRange: SymbolRangeInfo | null;
  onJumpToResolution?: (tf: Timeframe, centerSec: number) => void;
}

function formatPrice(val: number, digits: number): string {
  return val.toFixed(Math.max(0, Math.min(8, digits)));
}

export function OhlcLegend({
  symbol,
  timeframe,
  digits,
  bar,
  loading = false,
  visible = true,
  isSynthetic = false,
  displayTimezone,
  anchor,
  coverage,
  symbolRange,
  onJumpToResolution,
}: OhlcLegendProps) {
  const [coverageOpen, setCoverageOpen] = useState(false);

  const mixedCoverage = isMixedResolutionCoverage(coverage);
  const mergedSegments = buildMergedCoverageSegments(coverage, displayTimezone);
  const badgeRes = bar?.nativeResolution ?? mergedSegments[0]?.resolution ?? timeframe;
  const synthetic = isSyntheticSymbolLabel(symbol, { isSynthetic });

  if (!visible) return null;

  const renderCoveragePopover = () => {
    if (!coverageOpen) return null;
    return (
      <div
        className="coverage-popover"
        role="dialog"
        aria-label="Stored native resolution coverage"
      >
        <div className="popover-header">
          <span className="popover-title">{symbol} Stored Native Coverage</span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setCoverageOpen(false)}
            aria-label="Close coverage details"
          >
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {symbolRange?.first_bar_utc && symbolRange?.last_bar_utc && (
          <div className="coverage-popover-range mono">
            Range:{' '}
            {formatUtcInTimeZone(symbolRange.first_bar_utc, displayTimezone, {
              includeSeconds: false,
            })}{' '}
            →{' '}
            {formatUtcInTimeZone(symbolRange.last_bar_utc, displayTimezone, {
              includeSeconds: false,
            })}
          </div>
        )}
        <div className="coverage-popover-list">
          {mergedSegments.length === 0 ? (
            <div className="muted-note">All candles built cleanly from Native {badgeRes}.</div>
          ) : (
            mergedSegments.map((seg) => (
              <button
                key={`${seg.label}-${seg.startSec}`}
                type="button"
                className="coverage-popover-item"
                onClick={() => {
                  onJumpToResolution?.(
                    seg.resolution,
                    Math.floor((seg.startSec + seg.endSec) / 2),
                  );
                  setCoverageOpen(false);
                }}
              >
                <span className="coverage-popover-label">{seg.label}</span>
                <span className="coverage-popover-dates mono">
                  {seg.startDisplay} → {seg.endDisplay}
                </span>
              </button>
            ))
          )}
        </div>
        <div className="muted-note" style={{ fontSize: 11 }}>
          Higher timeframes derive strictly from native bars; sub-6h gaps are merged. Full
          timeline lives in Data Manager.
        </div>
      </div>
    );
  };

  if (!bar) {
    if (!symbol || loading) return null;
    return (
      <div className="ohlc-legend-overlay" aria-label="OHLC legend">
        <div className="ohlc-legend-top">
          <div className="ohlc-legend-title">
            <span className="legend-symbol">{symbol || '—'}</span>
            {synthetic && (
              <span className="legend-status-pill legend-status-warn" data-testid="chart-synthetic-notice">
                {SYNTHETIC_SAMPLE_NOTICE}
              </span>
            )}
            <span className="legend-tf-chip">{timeframe}</span>
            <button
              type="button"
              className="legend-native-btn"
              data-testid="legend-coverage-badge"
              onClick={() => setCoverageOpen((o) => !o)}
              aria-expanded={coverageOpen}
              title="View merged stored native coverage"
            >
              <Layers size={11} strokeWidth={1.75} aria-hidden="true" />
              <span>Native {badgeRes}</span>
            </button>
            <span className="muted-note">No bar selected</span>
          </div>
        </div>
        {renderCoveragePopover()}
      </div>
    );
  }

  const diff = bar.close - bar.open;
  const pct = bar.open !== 0 ? (diff / bar.open) * 100 : 0;
  const isUp = diff >= 0;
  const showPartialPill = mixedCoverage && bar.partial;

  return (
    <div className="ohlc-legend-overlay" aria-label="OHLC legend">
      <div className="ohlc-legend-top">
        <div className="ohlc-legend-title">
          <span className="legend-symbol">{symbol}</span>
          {synthetic && (
            <span className="legend-status-pill legend-status-warn" data-testid="chart-synthetic-notice">
              {SYNTHETIC_SAMPLE_NOTICE}
            </span>
          )}
          <span className="legend-tf-chip">{timeframe}</span>
          <button
            type="button"
            className="legend-native-btn"
            data-testid="legend-coverage-badge"
            onClick={() => setCoverageOpen((o) => !o)}
            aria-expanded={coverageOpen}
            title={`Built from ${bar.nativeResolution} native bars — click for merged coverage`}
          >
            <Layers size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>Native {bar.nativeResolution}</span>
          </button>

          {showPartialPill && (
            <span
              className="legend-status-pill legend-status-warn"
              title="Incomplete bucket: edge of data range, gap, or fewer sub-bars than full interval"
            >
              <span className="partial-dot" aria-hidden="true" />
              partial
            </span>
          )}

          {bar.anchorMismatch && (
            <span
              className="legend-status-pill legend-status-warn"
              title={`Coarse source timestamps do not align cleanly with anchor ${anchor.tz} ${anchor.time}`}
            >
              anchor mismatch
            </span>
          )}
        </div>

        <div className="ohlc-legend-metrics mono">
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
              <span className="legend-k">Vol</span>{' '}
              {bar.volume.toLocaleString('en-US', { maximumFractionDigits: 2 })}
            </span>
          )}
          <span className="legend-time">
            {formatUtcInTimeZone(bar.time * 1000, displayTimezone, { includeSeconds: false })}
          </span>
        </div>
      </div>

      {renderCoveragePopover()}
    </div>
  );
}
