import { ListFilter, Lock, Search, Star, X } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import type {
  LiveQuoteFeedExtension,
  WatchlistItemSchema,
} from '@kandeladesk/shared-types';
import {
  formatWatchlistPrice,
  formatWatchlistRange,
  HISTORICAL_STORED_QUOTE_FEED,
  sortWatchlistItems,
} from '../../watchlist/watchlistTypes';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';

interface WatchlistPanelProps {
  open: boolean;
  items: readonly WatchlistItemSchema[];
  favorites: readonly string[];
  activeSymbol: string;
  symbolLocked: boolean;
  loading?: boolean;
  error?: string | null;
  displayTimezone: string;
  quoteFeedExtension?: LiveQuoteFeedExtension;
  onSelectSymbol: (symbol: string) => void;
  onToggleFavorite: (symbol: string) => void;
  onRetry?: () => void;
  onClose: () => void;
}

export const WatchlistPanel = memo(function WatchlistPanel({
  open,
  items,
  favorites,
  activeSymbol,
  symbolLocked,
  loading = false,
  error = null,
  displayTimezone,
  quoteFeedExtension = HISTORICAL_STORED_QUOTE_FEED,
  onSelectSymbol,
  onToggleFavorite,
  onRetry,
  onClose,
}: WatchlistPanelProps) {
  const [search, setSearch] = useState('');

  const favSet = useMemo(
    () => new Set(favorites.map((s) => s.trim().toUpperCase())),
    [favorites],
  );

  const visibleItems = useMemo(
    () => sortWatchlistItems(items, favorites, search),
    [items, favorites, search],
  );

  if (!open) return null;

  return (
    <aside
      className="watchlist-panel"
      data-testid="explorer-watchlist-panel"
      aria-label="Explorer Watchlist"
    >
      <div className="watchlist-header">
        <div className="watchlist-title-wrap">
          <ListFilter size={13} strokeWidth={1.75} aria-hidden="true" />
          <span className="watchlist-title">Watchlist</span>
          <span className="watchlist-count tabular">{items.length}</span>
        </div>
        <div className="watchlist-header-actions">
          {symbolLocked && (
            <span
              className="watchlist-lock-badge"
              title="Symbol is fixed while viewing a replay or backtest session"
            >
              <Lock size={11} strokeWidth={1.75} aria-hidden="true" />
              <span>Locked</span>
            </span>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Close Watchlist"
            title="Close Watchlist"
            onClick={onClose}
          >
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="watchlist-search-row">
        <Search size={12} strokeWidth={1.75} className="watchlist-search-icon" aria-hidden="true" />
        <input
          type="text"
          className="chart-input watchlist-search-input"
          aria-label="Search watchlist symbols"
          placeholder="Search symbols..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search && (
          <button
            type="button"
            className="icon-btn watchlist-clear-btn"
            aria-label="Clear watchlist search"
            onClick={() => setSearch('')}
          >
            <X size={11} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>

      {symbolLocked && (
        <div className="watchlist-readonly-note" role="note">
          Read-only inside session (symbol fixed). Exit to Explorer to switch instruments.
        </div>
      )}

      {error && (
        <div className="watchlist-error-note" role="alert">
          <span>{error}</span>
          {onRetry && (
            <button type="button" className="btn btn-compact" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}

      <div className="watchlist-list" role="list" aria-label="Imported symbols watchlist">
        {loading && items.length === 0 ? (
          <div className="watchlist-empty">Loading imported symbols...</div>
        ) : visibleItems.length === 0 ? (
          <div className="watchlist-empty">
            {items.length === 0
              ? 'No imported market data yet. Import data in Data Manager to populate the watchlist.'
              : `No symbols match "${search.trim()}".`}
          </div>
        ) : (
          visibleItems.map((item) => {
            const isFav = item.is_favorite || favSet.has(item.symbol.toUpperCase());
            const isActive = item.symbol === activeSymbol;
            const scoreRounded = Math.round(item.overall_quality_score ?? 0);
            const scoreTier =
              scoreRounded >= 95 ? 'good' : scoreRounded >= 80 ? 'warn' : 'bad';
            const rangeText = formatWatchlistRange(
              item.start_utc,
              item.end_utc,
              displayTimezone,
            );
            const resLabel = item.native_resolution ?? item.resolutions?.[0] ?? '1m';
            return (
              <div
                key={item.symbol}
                role="listitem"
                data-testid={`watchlist-row-${item.symbol}`}
                className={`watchlist-row ${isActive ? 'is-active' : ''} ${
                  isFav ? 'is-favorite' : ''
                }`}
              >
                <button
                  type="button"
                  className={`watchlist-star-btn ${isFav ? 'is-pinned' : ''}`}
                  aria-label={isFav ? `Unpin ${item.symbol}` : `Pin ${item.symbol} to top`}
                  aria-pressed={isFav}
                  title={isFav ? 'Pinned favorite (unpin)' : 'Pin favorite to top'}
                  onClick={() => onToggleFavorite(item.symbol)}
                >
                  <Star
                    size={13}
                    strokeWidth={1.75}
                    fill={isFav ? 'currentColor' : 'none'}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  className="watchlist-select-btn"
                  disabled={symbolLocked}
                  aria-current={isActive ? 'true' : undefined}
                  title={
                    symbolLocked
                      ? `Symbol locked in session (${item.symbol} read-only)`
                      : `Load ${item.symbol} into Explorer chart`
                  }
                  onClick={() => {
                    if (!symbolLocked) onSelectSymbol(item.symbol);
                  }}
                >
                  <div className="watchlist-row-top">
                    <span className="watchlist-sym-name">{item.symbol}</span>
                    <span className="watchlist-price tabular">
                      {formatWatchlistPrice(item.last_stored_price, item.digits ?? 2)}
                    </span>
                  </div>
                  <div className="watchlist-row-mid">
                    <span className="watchlist-display-name" title={item.display_name}>
                      {isSyntheticSymbolLabel(item.symbol, {
                        isSynthetic: item.is_synthetic,
                        displayName: item.display_name,
                      })
                        ? `${item.display_name} (${item.synthetic_notice ?? SYNTHETIC_SAMPLE_NOTICE})`
                        : item.display_name}
                    </span>
                    <div className="watchlist-badges">
                      <span className="watchlist-res-pill mono">{resLabel}</span>
                      <span className={`watchlist-q-pill is-${scoreTier} tabular`}>
                        {scoreRounded}%
                      </span>
                    </div>
                  </div>
                  <div className="watchlist-row-range mono">{rangeText}</div>
                </button>
              </div>
            );
          })
        )}
      </div>

      <div
        className="watchlist-footer"
        title="Live price streaming is deferred to Phase 13; showing last stored historical close"
      >
        <span>
          {quoteFeedExtension.mode === 'stored_history'
            ? 'Last stored close (offline history)'
            : 'Live quote stream'}
        </span>
      </div>
    </aside>
  );
});
