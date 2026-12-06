import type { Timeframe } from '@kandeladesk/shared-types';
import { ALL_TIMEFRAMES } from '../chart/types';

export type BottomDockTab =
  | 'positions'
  | 'orders'
  | 'history'
  | 'account'
  | 'objects'
  | 'alerts';

export interface UiLayoutPrefs {
  railExpanded: boolean;
  bottomDockOpen: boolean;
  bottomDockTab: BottomDockTab;
  bottomDockHeight: number;
  tradePanelOpen: boolean;
  tradePanelWidth: number;
  watchlistOpen: boolean;
  pinnedTimeframes: Timeframe[];
  columnWidths: Record<string, Record<string, number>>;
  historyVisibleColumns: string[] | null;
}

import { LAYOUT_PREFS_NEW_KEY, migrateLegacyLocalStorageKeys } from './storageKeys';

export const LAYOUT_PREFS_STORAGE_KEY = LAYOUT_PREFS_NEW_KEY;

export const DEFAULT_PINNED_TIMEFRAMES: readonly Timeframe[] = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1H',
  '4H',
  '1D',
];

const VALID_DOCK_TABS: readonly BottomDockTab[] = [
  'positions',
  'orders',
  'history',
  'account',
  'objects',
  'alerts',
];

export const DEFAULT_LAYOUT_PREFS: UiLayoutPrefs = {
  railExpanded: false,
  bottomDockOpen: false,
  bottomDockTab: 'positions',
  bottomDockHeight: 250,
  tradePanelOpen: true,
  tradePanelWidth: 320,
  watchlistOpen: true,
  pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES],
  columnWidths: {},
  historyVisibleColumns: null,
};

function sanitizePinnedTimeframes(raw: unknown): Timeframe[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_PINNED_TIMEFRAMES];
  }
  const seen = new Set<Timeframe>();
  for (const item of raw) {
    if (typeof item === 'string' && (ALL_TIMEFRAMES as readonly string[]).includes(item)) {
      seen.add(item as Timeframe);
    }
  }
  if (seen.size === 0) {
    return [...DEFAULT_PINNED_TIMEFRAMES];
  }
  return ALL_TIMEFRAMES.filter((tf) => seen.has(tf));
}

function cloneDefaultPrefs(): UiLayoutPrefs {
  return {
    ...DEFAULT_LAYOUT_PREFS,
    pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES],
    columnWidths: {},
  };
}

function clampNumber(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function sanitizeColumnWidths(raw: unknown): Record<string, Record<string, number>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, Record<string, number>> = {};
  for (const [tableKey, cols] of Object.entries(raw as Record<string, unknown>)) {
    if (!cols || typeof cols !== 'object' || Array.isArray(cols)) continue;
    const cleanCols: Record<string, number> = {};
    for (const [colKey, width] of Object.entries(cols as Record<string, unknown>)) {
      if (typeof width === 'number' && Number.isFinite(width) && width >= 48 && width <= 600) {
        cleanCols[colKey] = Math.round(width);
      }
    }
    out[tableKey] = cleanCols;
  }
  return out;
}

export function loadLayoutPrefs(): UiLayoutPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return cloneDefaultPrefs();
    }
    migrateLegacyLocalStorageKeys();
    const rawText = window.localStorage.getItem(LAYOUT_PREFS_STORAGE_KEY);
    if (!rawText) {
      return cloneDefaultPrefs();
    }
    const parsed = JSON.parse(rawText) as Partial<UiLayoutPrefs> | null;
    if (!parsed || typeof parsed !== 'object') {
      return cloneDefaultPrefs();
    }
    const tab =
      typeof parsed.bottomDockTab === 'string' &&
      (VALID_DOCK_TABS as readonly string[]).includes(parsed.bottomDockTab)
        ? (parsed.bottomDockTab as BottomDockTab)
        : DEFAULT_LAYOUT_PREFS.bottomDockTab;
    return {
      railExpanded:
        typeof parsed.railExpanded === 'boolean'
          ? parsed.railExpanded
          : DEFAULT_LAYOUT_PREFS.railExpanded,
      bottomDockOpen:
        typeof parsed.bottomDockOpen === 'boolean'
          ? parsed.bottomDockOpen
          : DEFAULT_LAYOUT_PREFS.bottomDockOpen,
      bottomDockTab: tab,
      bottomDockHeight: clampNumber(
        parsed.bottomDockHeight,
        DEFAULT_LAYOUT_PREFS.bottomDockHeight,
        160,
        520,
      ),
      tradePanelOpen:
        typeof parsed.tradePanelOpen === 'boolean'
          ? parsed.tradePanelOpen
          : DEFAULT_LAYOUT_PREFS.tradePanelOpen,
      tradePanelWidth: clampNumber(
        parsed.tradePanelWidth,
        DEFAULT_LAYOUT_PREFS.tradePanelWidth,
        280,
        420,
      ),
      watchlistOpen:
        typeof parsed.watchlistOpen === 'boolean'
          ? parsed.watchlistOpen
          : DEFAULT_LAYOUT_PREFS.watchlistOpen,
      pinnedTimeframes: sanitizePinnedTimeframes(parsed.pinnedTimeframes),
      columnWidths: sanitizeColumnWidths(parsed.columnWidths),
      historyVisibleColumns: Array.isArray(parsed.historyVisibleColumns)
        ? parsed.historyVisibleColumns.filter((c): c is string => typeof c === 'string')
        : null,
    };
  } catch {
    return cloneDefaultPrefs();
  }
}

export function saveLayoutPrefs(prefs: UiLayoutPrefs): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(LAYOUT_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or restricted-context errors cleanly
  }
}

export function togglePinnedTimeframe(
  current: readonly Timeframe[],
  tf: Timeframe,
): Timeframe[] {
  const exists = current.includes(tf);
  if (exists && current.length <= 1) {
    return [...current];
  }
  const nextSet = new Set(current);
  if (exists) {
    nextSet.delete(tf);
  } else {
    nextSet.add(tf);
  }
  return ALL_TIMEFRAMES.filter((item) => nextSet.has(item));
}
