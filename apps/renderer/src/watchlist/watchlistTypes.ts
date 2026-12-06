import type {
  LiveQuoteFeedExtension,
  WatchlistItemSchema,
} from '@trading-astra/shared-types';
import { formatUtcInTimeZone } from '../utils/timezone';

/** Default Phase 11 quote source (live prices remain out of scope until Phase 13). */
export const HISTORICAL_STORED_QUOTE_FEED: LiveQuoteFeedExtension = {
  mode: 'stored_history',
};

export function sortWatchlistItems(
  items: readonly WatchlistItemSchema[],
  favorites: readonly string[],
  search: string,
): WatchlistItemSchema[] {
  const favSet = new Set(favorites.map((s) => s.trim().toUpperCase()));
  const q = search.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (it) =>
          it.symbol.toLowerCase().includes(q) ||
          it.display_name.toLowerCase().includes(q) ||
          (it.asset_class ?? '').toLowerCase().includes(q),
      )
    : [...items];

  return filtered.sort((a, b) => {
    const aFav = a.is_favorite || favSet.has(a.symbol.toUpperCase()) ? 0 : 1;
    const bFav = b.is_favorite || favSet.has(b.symbol.toUpperCase()) ? 0 : 1;
    if (aFav !== bFav) return aFav - bFav;
    return a.symbol.localeCompare(b.symbol);
  });
}

export function formatWatchlistPrice(price: number | null | undefined, digits: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) return '—';
  const clampedDigits = Math.max(0, Math.min(8, Math.round(digits)));
  return price.toFixed(clampedDigits);
}

export function formatWatchlistRange(
  startUtc: string | null | undefined,
  endUtc: string | null | undefined,
  displayTimezone: string,
): string {
  if (!startUtc || !endUtc) return 'No bars';
  const startLabel = formatUtcInTimeZone(startUtc, displayTimezone, { includeSeconds: false }).slice(
    0,
    10,
  );
  const endLabel = formatUtcInTimeZone(endUtc, displayTimezone, { includeSeconds: false }).slice(
    0,
    10,
  );
  return `${startLabel} – ${endLabel}`;
}
