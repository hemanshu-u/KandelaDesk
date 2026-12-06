import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSettingsResponse,
  SettingsSectionId,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { DRAWING_TEMPLATES_STORAGE_KEY } from '../drawings/drawingTemplates';
import {
  FAVORITE_BAR_VISIBLE_KEY,
  FAVORITE_TOOLS_STORAGE_KEY,
} from '../drawings/favoriteTools';
import { SettingsPage } from '../pages/SettingsPage';
import { detectAllShortcutConflicts } from '../trading/hotkeys';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';
import { LAYOUT_PREFS_STORAGE_KEY } from '../utils/layoutPrefs';
import {
  AUTO_CAPTURE_STORAGE_KEY,
  DEFAULT_WORKSPACE_PREFERENCES,
  WIZARD_STORAGE_KEY,
  migrateAndSyncWorkspacePrefs,
} from '../utils/settingsMigration';

afterEach(() => {
  cleanup();
  window.localStorage?.clear();
});

describe('Phase 11 Searchable Settings, Section Reset, Migration & Cross-Area Shortcuts', () => {
  it('filters all 12 settings sections by keyword search and resets individual sections', async () => {
    const resetCalls: SettingsSectionId[] = [];
    const onResetSettingsSection = vi.fn(async (sec: SettingsSectionId) => {
      resetCalls.push(sec);
    });
    const onUpdateWorkspacePrefs = vi.fn().mockResolvedValue(undefined);

    render(
      <SettingsPage
        uiTheme="dark"
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        workspacePrefs={DEFAULT_WORKSPACE_PREFERENCES}
        onChangeUiTheme={vi.fn()}
        onChangeDisplayTimezone={vi.fn()}
        onToggleUtc={vi.fn()}
        onChangeDailyAnchor={vi.fn().mockResolvedValue(undefined)}
        onUpdateTradingSettings={vi.fn().mockResolvedValue(undefined)}
        onUpdateWorkspacePrefs={onUpdateWorkspacePrefs}
        onResetSettingsSection={onResetSettingsSection}
      />,
    );

    // All 12 sections visible initially
    const expectedIds: SettingsSectionId[] = [
      'general',
      'chart',
      'replay',
      'trading',
      'drawings',
      'indicators',
      'alerts',
      'journal_analytics',
      'data',
      'backups',
      'shortcuts',
      'advanced',
    ];
    for (const id of expectedIds) {
      expect(screen.getByTestId(`settings-section-${id}`)).toBeInTheDocument();
    }

    // Search narrows sections cleanly
    const searchInput = screen.getByTestId('settings-search-input');
    fireEvent.change(searchInput, { target: { value: 'quarantine' } });
    expect(screen.queryByTestId('settings-section-general')).toBeNull();
    expect(screen.getByTestId('settings-section-data')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Clear settings search'));
    expect(screen.getByTestId('settings-section-general')).toBeInTheDocument();

    // Update a replay setting -> calls onUpdateWorkspacePrefs
    fireEvent.change(screen.getByLabelText('Default Replay Speed'), { target: { value: '12' } });
    await waitFor(() =>
      expect(onUpdateWorkspacePrefs).toHaveBeenCalledWith({ replay_default_speed: 12 }),
    );

    // Click "Reset section to defaults" on Replay section
    fireEvent.click(screen.getByTestId('reset-section-replay'));
    await waitFor(() => expect(resetCalls).toEqual(['replay']));
    expect(screen.getByText(/Reset "Replay" section to defaults/i)).toBeInTheDocument();
  });

  it('migrates stray localStorage keys into SQLite workspace settings once and retires old keys', async () => {
    window.localStorage.setItem(
      LAYOUT_PREFS_STORAGE_KEY,
      JSON.stringify({
        railExpanded: true,
        bottomDockOpen: false,
        bottomDockTab: 'history',
        bottomDockHeight: 280,
        tradePanelOpen: true,
        tradePanelWidth: 360,
        watchlistOpen: false,
        pinnedTimeframes: ['5m', '1H'],
        columnWidths: {},
        historyVisibleColumns: null,
      }),
    );
    window.localStorage.setItem(
      WIZARD_STORAGE_KEY,
      JSON.stringify({ starting_balance: '25000.00', currency: 'USD', leverage: 50 }),
    );
    window.localStorage.setItem(FAVORITE_TOOLS_STORAGE_KEY, JSON.stringify(['rectangle', 'ray']));
    window.localStorage.setItem(FAVORITE_BAR_VISIBLE_KEY, '0');
    window.localStorage.setItem(AUTO_CAPTURE_STORAGE_KEY, '1');
    window.localStorage.setItem(
      DRAWING_TEMPLATES_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'tpl_1',
          name: 'OB Zone',
          toolType: 'rectangle',
          props: { color: '#ef4444' },
          updatedAt: '2026-06-01T00:00:00Z',
        },
      ]),
    );

    const baseSettings: AppSettingsResponse = {
      display_timezone: 'Asia/Kolkata',
      daily_candle_anchor: { tz: 'America/New_York', time: '17:00' },
      daily_candle_anchor_label: 'NY 17:00',
      ui_theme: 'dark',
      trading: DEFAULT_TRADING_SETTINGS,
      analytics: { session_windows: [], mistakes_checklist: [], risk_free_rate_annual: '0' },
      workspace: { ...DEFAULT_WORKSPACE_PREFERENCES, local_storage_migrated: false },
      values: {},
    };

    const capturedPatches: Record<string, unknown>[] = [];
    const client = {
      updateWorkspacePreferences: vi.fn(async (patch: Record<string, unknown>) => {
        capturedPatches.push(patch);
        return {
          ...baseSettings,
          workspace: {
            ...DEFAULT_WORKSPACE_PREFERENCES,
            ...(patch as Partial<AppSettingsResponse['workspace']>),
            local_storage_migrated: true,
          },
        };
      }),
    } as unknown as KandelaApiClient;

    const result = await migrateAndSyncWorkspacePrefs(client, baseSettings);
    expect(result.workspace?.local_storage_migrated).toBe(true);
    expect(capturedPatches).toHaveLength(1);
    expect(capturedPatches[0]).toMatchObject({
      rail_expanded: true,
      bottom_dock_tab: 'history',
      trade_panel_width: 360,
      watchlist_open: false,
      pinned_timeframes: ['5m', '1H'],
      favorite_tools: ['rectangle', 'ray'],
      favorites_bar_visible: false,
      auto_capture_on_close: true,
      local_storage_migrated: true,
    });
    expect(capturedPatches[0]?.wizard_defaults).toMatchObject({ starting_balance: '25000.00' });
    // Old wizard/auto-capture keys retired cleanly once persisted to SQLite
    expect(window.localStorage.getItem(WIZARD_STORAGE_KEY)).toBeNull();
  });

  it('detects hotkey conflicts across all areas (Replay, Trading, Drawings, Indicators, Alerts)', () => {
    expect(detectAllShortcutConflicts(DEFAULT_TRADING_SETTINGS.hotkeys)).toEqual([]);

    const withDrawingCollision = detectAllShortcutConflicts({
      ...DEFAULT_TRADING_SETTINGS.hotkeys,
      buy: 'Alt+T', // collides with Drawings: Trendline Tool
    });
    expect(withDrawingCollision).toHaveLength(1);
    expect(withDrawingCollision[0]?.message).toContain('[Drawings]');
    expect(withDrawingCollision[0]?.message).toContain('[Trading]');

    const withAlertCollision = detectAllShortcutConflicts({
      ...DEFAULT_TRADING_SETTINGS.hotkeys,
      sell: 'Alt+Shift+A', // collides with Alerts
    });
    expect(withAlertCollision).toHaveLength(1);
    expect(withAlertCollision[0]?.message).toContain('[Alerts]');

    const withIndicatorCollision = detectAllShortcutConflicts({
      ...DEFAULT_TRADING_SETTINGS.hotkeys,
      focus_lot: 'Alt+I', // collides with Indicators
    });
    expect(withIndicatorCollision).toHaveLength(1);
    expect(withIndicatorCollision[0]?.message).toContain('[Indicators]');
  });

  it('migrates legacy astra.* and astra:* localStorage keys one-time into kandela.* keys', async () => {
    const { migrateLegacyLocalStorageKeys, STORAGE_MIGRATION_DONE_KEY } = await import(
      '../utils/storageKeys'
    );
    window.localStorage.setItem('astra.ui.layout.v1', JSON.stringify({ railExpanded: true }));
    window.localStorage.setItem('astra:autoCaptureOnClose', '1');
    window.localStorage.setItem('astra.customPref', 'hello');
    // Existing kandela.* key should win cleanly over old astra.* key
    window.localStorage.setItem('kandela.wizard.defaults.v1', JSON.stringify({ leverage: 50 }));
    window.localStorage.setItem('astra.wizard.defaults.v1', JSON.stringify({ leverage: 10 }));

    const first = migrateLegacyLocalStorageKeys();
    expect(first.migratedCount).toBeGreaterThanOrEqual(3);
    expect(window.localStorage.getItem('kandela.ui.layout.v1')).toBe(
      JSON.stringify({ railExpanded: true }),
    );
    expect(window.localStorage.getItem('kandela:autoCaptureOnClose')).toBe('1');
    expect(window.localStorage.getItem('kandela.customPref')).toBe('hello');
    expect(window.localStorage.getItem('kandela.wizard.defaults.v1')).toBe(
      JSON.stringify({ leverage: 50 }),
    );
    expect(window.localStorage.getItem('astra.ui.layout.v1')).toBeNull();
    expect(window.localStorage.getItem('astra:autoCaptureOnClose')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_MIGRATION_DONE_KEY)).toBe('1');

    // Second launch is a clean no-op
    const second = migrateLegacyLocalStorageKeys();
    expect(second.migratedCount).toBe(0);
  });

  it('displays Old data from Trading Astra section in Advanced and requires typed DELETE after migration', async () => {
    const deleteFn = vi.fn(async (text: string) => ({
      ok: text === 'DELETE',
      deletedPaths: ['C:\\Temp\\TradingAstra'],
      freedBytes: 2_097_152,
    }));
    const statusFn = vi
      .fn()
      .mockResolvedValueOnce({
        oldDataPresent: true,
        oldDataPaths: ['C:\\Temp\\TradingAstra'],
        totalSizeBytes: 2_097_152,
        migrationSucceeded: true,
        migratedAtUtc: '2026-12-06T00:00:00Z',
        migratedFileCount: 48,
        canDeleteOldData: true,
        oldDataDir: 'C:\\Temp\\TradingAstra',
        oldUserDataDirs: [],
      })
      .mockResolvedValueOnce({
        oldDataPresent: false,
        oldDataPaths: [],
        totalSizeBytes: 0,
        migrationSucceeded: true,
        migratedAtUtc: '2026-12-06T00:00:00Z',
        migratedFileCount: 48,
        canDeleteOldData: false,
        oldDataDir: null,
        oldUserDataDirs: [],
      });

    const mockBridge = {
      getSidecarStatus: vi.fn(),
      onSidecarStatus: vi.fn(() => () => {}),
      retryBackend: vi.fn(),
      openLogsFolder: vi.fn(),
      getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
      selectFiles: vi.fn(),
      selectFolder: vi.fn(),
      saveExportFile: vi.fn(),
      getOldDataMigrationStatus: statusFn,
      deleteOldTradingAstraData: deleteFn,
    };

    render(
      <SettingsPage
        bridge={mockBridge}
        uiTheme="dark"
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        workspacePrefs={DEFAULT_WORKSPACE_PREFERENCES}
        onChangeUiTheme={vi.fn()}
        onChangeDisplayTimezone={vi.fn()}
        onToggleUtc={vi.fn()}
        onChangeDailyAnchor={vi.fn().mockResolvedValue(undefined)}
        onUpdateTradingSettings={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(await screen.findByText('Old data from Trading Astra')).toBeInTheDocument();
    expect(await screen.findByTestId('old-data-size')).toHaveTextContent('2.00 MB');
    expect(screen.getByTestId('old-data-migration-badge')).toHaveTextContent('Verified Migration');

    fireEvent.click(screen.getByTestId('delete-old-data-btn'));
    const confirmBtn = screen.getByTestId('confirm-delete-old-data-btn');
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(screen.getByTestId('delete-old-data-input'), {
      target: { value: 'wrong' },
    });
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(screen.getByTestId('delete-old-data-input'), {
      target: { value: 'DELETE' },
    });
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(deleteFn).toHaveBeenCalledWith('DELETE'));
    expect(await screen.findByTestId('old-data-none-msg')).toBeInTheDocument();
  });
});
