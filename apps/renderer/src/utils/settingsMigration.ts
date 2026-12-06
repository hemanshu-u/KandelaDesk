import type {
  AppSettingsResponse,
  SettingsSectionId,
  UpdateWorkspacePreferencesRequest,
  WorkspacePreferencesSchema,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import {
  DRAWING_TEMPLATES_STORAGE_KEY,
  type DrawingStyleTemplate,
} from '../drawings/drawingTemplates';
import {
  FAVORITE_BAR_POS_KEY,
  FAVORITE_BAR_VISIBLE_KEY,
  FAVORITE_TOOLS_STORAGE_KEY,
  type FavoriteToolId,
} from '../drawings/favoriteTools';
import {
  DEFAULT_LAYOUT_PREFS,
  LAYOUT_PREFS_STORAGE_KEY,
  loadLayoutPrefs,
  saveLayoutPrefs,
  type UiLayoutPrefs,
} from './layoutPrefs';
import {
  AUTO_CAPTURE_NEW_KEY,
  migrateLegacyLocalStorageKeys,
  WIZARD_DEFAULTS_NEW_KEY,
} from './storageKeys';
import { loadWizardLastUsedPrefs, saveWizardLastUsedPrefs } from './wizardPrefs';

export const AUTO_CAPTURE_STORAGE_KEY = AUTO_CAPTURE_NEW_KEY;
export const WIZARD_STORAGE_KEY = WIZARD_DEFAULTS_NEW_KEY;

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferencesSchema = {
  tour_completed: false,
  show_empty_state_hints: true,
  watchlist_open: true,
  default_scale_mode: 'normal',
  default_auto_scale: true,
  pinned_timeframes: ['1m', '5m', '15m', '30m', '1H', '4H', '1D'],
  rail_expanded: false,
  trade_panel_width: 320,
  bottom_dock_tab: 'positions',
  bottom_dock_height: 250,
  column_widths: {},
  history_visible_columns: null,
  replay_default_speed: 1,
  replay_default_speed_mode: 'bars_per_sec',
  replay_default_step_unit: 'native',
  replay_auto_follow: true,
  wizard_defaults: {},
  drawing_default_magnet: false,
  favorite_tools: [],
  favorites_bar_visible: true,
  favorites_bar_pos: { x: 0, y: 0 },
  drawing_style_templates: [],
  indicators_show_legend: true,
  indicators_default_placement: 'auto',
  alert_default_trigger_mode: 'once_per_bar_close',
  alert_auto_dismiss_ms: 7000,
  auto_capture_on_close: false,
  data_default_import_timezone: 'UTC',
  data_prefer_quarantine: true,
  candle_cache_mb_limit: 512,
  backup_auto_daily: true,
  backup_retention_count: 7,
  local_storage_migrated: false,
  developer_debug_overlays: false,
};

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  title: string;
  description: string;
  keywords: readonly string[];
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: 'general',
    title: 'General',
    description: 'Appearance theme, global display timezone, daily candle anchor, onboarding',
    keywords: ['theme', 'dark', 'light', 'timezone', 'utc', 'anchor', 'daily', 'candle', 'tour', 'onboarding', 'hints'],
  },
  {
    id: 'chart',
    title: 'Chart',
    description: 'Watchlist drawer, scale mode, auto-scale, trade overlays & labels',
    keywords: ['chart', 'watchlist', 'scale', 'log', 'percent', 'auto', 'markers', 'trade lines', 'pnl', 'pips', 'legend'],
  },
  {
    id: 'replay',
    title: 'Replay',
    description: 'Default playback speed, step unit, and candle auto-follow behavior',
    keywords: ['replay', 'speed', 'bars per sec', 'step', 'native', 'follow', 'playback'],
  },
  {
    id: 'trading',
    title: 'Trading',
    description: 'One-click execution, confirmation modal, default lot, panels & sound cues',
    keywords: ['trading', 'one-click', 'confirm', 'lot', 'trade panel', 'bottom dock', 'sound', 'audio', 'volume', 'order'],
  },
  {
    id: 'drawings',
    title: 'Drawings',
    description: 'Snap magnet default, floating favorites toolbar, saved tool templates',
    keywords: ['drawing', 'magnet', 'favorites', 'template', 'toolbar', 'rectangle', 'trendline'],
  },
  {
    id: 'indicators',
    title: 'Indicators',
    description: 'Indicator legend visibility and default pane placement mode',
    keywords: ['indicator', 'legend', 'overlay', 'pane', 'ema', 'rsi', 'volume'],
  },
  {
    id: 'alerts',
    title: 'Alerts',
    description: 'Alert sound & OS desktop notifications, trigger cadence, toast lifetime',
    keywords: ['alert', 'notification', 'desktop', 'trigger', 'dismiss', 'sound'],
  },
  {
    id: 'journal_analytics',
    title: 'Journal / Analytics',
    description: 'UTC session breakdown windows, mistakes checklist, RF rate, auto-capture',
    keywords: ['journal', 'analytics', 'session', 'windows', 'mistakes', 'risk-free', 'screenshot', 'capture'],
  },
  {
    id: 'data',
    title: 'Data',
    description: 'Default CSV/Parquet import timezone, quarantine policy, and synthetic sample dataset',
    keywords: ['data', 'import', 'timezone', 'quarantine', 'csv', 'parquet', 'watchlist', 'sample', 'synthetic'],
  },
  {
    id: 'backups',
    title: 'Backups',
    description: 'Daily automatic backups, retention limit, verified restore, and archive export/import',
    keywords: ['backup', 'restore', 'safety', 'export', 'import', 'archive', 'zip', 'retention', 'daily'],
  },
  {
    id: 'shortcuts',
    title: 'Shortcuts',
    description: 'Editable trading hotkeys with cross-area conflict detection across all tools',
    keywords: ['shortcut', 'hotkey', 'keyboard', 'conflict', 'replay', 'drawing', 'indicator', 'alert', 'key'],
  },
  {
    id: 'advanced',
    title: 'Advanced',
    description: 'Health integrity checks, safe repairs, candle cache budget, SQLite migration, and attributions',
    keywords: [
      'advanced',
      'health',
      'integrity',
      'repair',
      'crash',
      'logs',
      'cache',
      'memory',
      'sqlite',
      'migration',
      'localstorage',
      'license',
      'attribution',
      'decimal',
      'trading astra',
      'old data',
      'delete',
    ],
  },
];

/** Extract any stray localStorage workspace settings into a one-time SQLite migration payload. */
export function collectLegacyLocalStoragePatch(): {
  patch: UpdateWorkspacePreferencesRequest;
  hasLegacyKeys: boolean;
} {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { patch: {}, hasLegacyKeys: false };
  }
  migrateLegacyLocalStorageKeys();
  const ls = window.localStorage;
  const patch: UpdateWorkspacePreferencesRequest = {};
  let hasLegacyKeys = false;

  if (ls.getItem(LAYOUT_PREFS_STORAGE_KEY)) {
    const layout = loadLayoutPrefs();
    hasLegacyKeys = true;
    patch.rail_expanded = layout.railExpanded;
    patch.trade_panel_width = layout.tradePanelWidth;
    patch.bottom_dock_tab = layout.bottomDockTab;
    patch.bottom_dock_height = layout.bottomDockHeight;
    patch.pinned_timeframes = [...layout.pinnedTimeframes];
    patch.column_widths = layout.columnWidths;
    patch.watchlist_open = layout.watchlistOpen;
    if (layout.historyVisibleColumns) {
      patch.history_visible_columns = layout.historyVisibleColumns;
    }
  }

  if (ls.getItem(WIZARD_STORAGE_KEY)) {
    const wiz = loadWizardLastUsedPrefs();
    hasLegacyKeys = true;
    patch.wizard_defaults = wiz as Record<string, unknown>;
  }

  const rawFavs = ls.getItem(FAVORITE_TOOLS_STORAGE_KEY);
  if (rawFavs) {
    try {
      const parsed: unknown = JSON.parse(rawFavs);
      if (Array.isArray(parsed)) {
        hasLegacyKeys = true;
        patch.favorite_tools = parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      // ignore invalid legacy JSON
    }
  }

  const rawBarVis = ls.getItem(FAVORITE_BAR_VISIBLE_KEY);
  if (rawBarVis !== null) {
    hasLegacyKeys = true;
    patch.favorites_bar_visible = rawBarVis !== '0';
  }

  const rawBarPos = ls.getItem(FAVORITE_BAR_POS_KEY);
  if (rawBarPos) {
    try {
      const parsed = JSON.parse(rawBarPos) as { x?: unknown; y?: unknown };
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        hasLegacyKeys = true;
        patch.favorites_bar_pos = { x: Math.round(parsed.x), y: Math.round(parsed.y) };
      }
    } catch {
      // ignore invalid legacy JSON
    }
  }

  const rawTemplates = ls.getItem(DRAWING_TEMPLATES_STORAGE_KEY);
  if (rawTemplates) {
    try {
      const parsed: unknown = JSON.parse(rawTemplates);
      if (Array.isArray(parsed)) {
        hasLegacyKeys = true;
        patch.drawing_style_templates = parsed.filter(
          (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
        );
      }
    } catch {
      // ignore invalid legacy JSON
    }
  }

  const rawAutoCapture = ls.getItem(AUTO_CAPTURE_STORAGE_KEY);
  if (rawAutoCapture !== null) {
    hasLegacyKeys = true;
    patch.auto_capture_on_close = rawAutoCapture === '1';
  }

  return { patch, hasLegacyKeys };
}

/**
 * Migrate stray browser localStorage keys once into SQLite `/api/v1/settings/workspace`,
 * mirror authoritative SQLite settings into runtime caches cleanly, and retire old keys.
 */
export async function migrateAndSyncWorkspacePrefs(
  apiClient: KandelaApiClient,
  settings: AppSettingsResponse,
): Promise<AppSettingsResponse> {
  const ws = settings.workspace;
  if (!ws || !ws.local_storage_migrated) {
    const { patch } = collectLegacyLocalStoragePatch();
    const migrated = await apiClient.updateWorkspacePreferences({
      ...patch,
      local_storage_migrated: true,
    });
    hydrateCachesFromWorkspace(migrated.workspace);
    clearLegacyMigrationStorageKeys();
    return migrated;
  }
  hydrateCachesFromWorkspace(ws);
  return settings;
}

export function clearLegacyMigrationStorageKeys(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(WIZARD_STORAGE_KEY);
    window.localStorage.removeItem(AUTO_CAPTURE_STORAGE_KEY);
    window.localStorage.removeItem(LAYOUT_PREFS_STORAGE_KEY);
    window.localStorage.removeItem(DRAWING_TEMPLATES_STORAGE_KEY);
    window.localStorage.removeItem(FAVORITE_TOOLS_STORAGE_KEY);
    window.localStorage.removeItem(FAVORITE_BAR_VISIBLE_KEY);
    window.localStorage.removeItem(FAVORITE_BAR_POS_KEY);
  } catch {
    // ignore storage errors
  }
}

export function layoutPrefsFromWorkspace(
  ws: WorkspacePreferencesSchema | undefined,
  fallback: UiLayoutPrefs,
): UiLayoutPrefs {
  if (!ws) return fallback;
  const pinned = Array.isArray(ws.pinned_timeframes) && ws.pinned_timeframes.length > 0
    ? (ws.pinned_timeframes as UiLayoutPrefs['pinnedTimeframes'])
    : DEFAULT_LAYOUT_PREFS.pinnedTimeframes;
  return {
    ...fallback,
    railExpanded: ws.rail_expanded ?? fallback.railExpanded,
    tradePanelWidth: ws.trade_panel_width ?? fallback.tradePanelWidth,
    bottomDockTab: (ws.bottom_dock_tab as UiLayoutPrefs['bottomDockTab']) ?? fallback.bottomDockTab,
    bottomDockHeight: ws.bottom_dock_height ?? fallback.bottomDockHeight,
    watchlistOpen: ws.watchlist_open ?? fallback.watchlistOpen,
    pinnedTimeframes: pinned,
    columnWidths: ws.column_widths ?? fallback.columnWidths,
    historyVisibleColumns: ws.history_visible_columns ?? null,
  };
}

export function hydrateCachesFromWorkspace(ws: WorkspacePreferencesSchema | undefined): void {
  if (!ws || typeof window === 'undefined') return;
  try {
    const currentLayout = loadLayoutPrefs();
    saveLayoutPrefs(layoutPrefsFromWorkspace(ws, currentLayout));
    if (ws.wizard_defaults && Object.keys(ws.wizard_defaults).length > 0) {
      saveWizardLastUsedPrefs(ws.wizard_defaults as unknown as Parameters<typeof saveWizardLastUsedPrefs>[0]);
    }
    if (Array.isArray(ws.favorite_tools) && window.localStorage) {
      window.localStorage.setItem(
        FAVORITE_TOOLS_STORAGE_KEY,
        JSON.stringify(ws.favorite_tools as FavoriteToolId[]),
      );
    }
    if (typeof ws.favorites_bar_visible === 'boolean' && window.localStorage) {
      window.localStorage.setItem(
        FAVORITE_BAR_VISIBLE_KEY,
        ws.favorites_bar_visible ? '1' : '0',
      );
    }
    if (ws.favorites_bar_pos && window.localStorage) {
      window.localStorage.setItem(FAVORITE_BAR_POS_KEY, JSON.stringify(ws.favorites_bar_pos));
    }
    if (Array.isArray(ws.drawing_style_templates) && ws.drawing_style_templates.length > 0 && window.localStorage) {
      window.localStorage.setItem(
        DRAWING_TEMPLATES_STORAGE_KEY,
        JSON.stringify(ws.drawing_style_templates as unknown as DrawingStyleTemplate[]),
      );
    }
    if (typeof ws.auto_capture_on_close === 'boolean' && window.localStorage) {
      window.localStorage.setItem(AUTO_CAPTURE_STORAGE_KEY, ws.auto_capture_on_close ? '1' : '0');
    }
  } catch {
    // ignore storage errors
  }
}
