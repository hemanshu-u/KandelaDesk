import type { Timeframe } from '@trading-astra/shared-types';
import { ALL_TIMEFRAMES } from '../chart/types';

export type BottomDockTab = 'positions' | 'orders' | 'history' | 'account';

export interface UiLayoutPrefs {
  railExpanded: boolean;
  bottomDockOpen: boolean;
  bottomDockTab: BottomDockTab;
  pinnedTimeframes: Timeframe[];
}

export const LAYOUT_PREFS_STORAGE_KEY = 'astra.ui.layout.v1';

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
];

export const DEFAULT_LAYOUT_PREFS: UiLayoutPrefs = {
  railExpanded: false,
  bottomDockOpen: false,
  bottomDockTab: 'positions',
  pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES],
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

export function loadLayoutPrefs(): UiLayoutPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_LAYOUT_PREFS, pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES] };
    }
    const rawText = window.localStorage.getItem(LAYOUT_PREFS_STORAGE_KEY);
    if (!rawText) {
      return { ...DEFAULT_LAYOUT_PREFS, pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES] };
    }
    const parsed = JSON.parse(rawText) as Partial<UiLayoutPrefs> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_LAYOUT_PREFS, pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES] };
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
      pinnedTimeframes: sanitizePinnedTimeframes(parsed.pinnedTimeframes),
    };
  } catch {
    return { ...DEFAULT_LAYOUT_PREFS, pinnedTimeframes: [...DEFAULT_PINNED_TIMEFRAMES] };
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
