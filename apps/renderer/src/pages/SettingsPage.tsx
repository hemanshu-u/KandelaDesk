import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AnalyticsSettingsSchema,
  DailyCandleAnchor,
  KandelaDesktopBridge,
  OldDataMigrationStatus,
  SessionWindowConfig,
  SettingsSectionId,
  TradingSettingsSchema,
  UpdateDailyCandleAnchorRequest,
  UpdateTradingSettingsRequest,
  UpdateWorkspacePreferencesRequest,
  WorkspacePreferencesSchema,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { AnchorControl } from '../components/AnchorControl';
import { BackupsSettingsPanel } from '../components/settings/BackupsSettingsPanel';
import { HealthDiagnosticsPanel } from '../components/settings/HealthDiagnosticsPanel';
import { loadDrawingTemplates } from '../drawings/drawingTemplates';
import { loadFavoriteTools } from '../drawings/favoriteTools';
import { parseDecimal } from '../trading/decimalMath';
import {
  DEFAULT_TRADING_HOTKEYS,
  TRADING_HOTKEY_DESCRIPTIONS,
  detectAllShortcutConflicts,
  findHotkeyConflict,
  getAllShortcutItems,
  keyboardEventToCombo,
  resolveTradingHotkeys,
  type TradingHotkeyAction,
} from '../trading/hotkeys';
import { playTradingSound } from '../trading/soundEffects';
import {
  AUTO_CAPTURE_STORAGE_KEY,
  DEFAULT_WORKSPACE_PREFERENCES,
  SETTINGS_SECTIONS,
  type SettingsSectionMeta,
} from '../utils/settingsMigration';
import {
  COMMON_IANA_TIMEZONES,
  getTimeZoneDisplayLabel,
  listAvailableTimeZones,
} from '../utils/timezone';
import type { SampleDatasetStatusResponse } from '@kandeladesk/shared-types';
import { SYNTHETIC_SAMPLE_NOTICE } from '../utils/syntheticSample';

interface SettingsPageProps {
  apiClient?: KandelaApiClient | null;
  bridge?: KandelaDesktopBridge;
  uiTheme: 'dark' | 'light';
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  tradingSettings: TradingSettingsSchema;
  workspacePrefs?: WorkspacePreferencesSchema;
  onChangeUiTheme: (theme: 'dark' | 'light') => void;
  onChangeDisplayTimezone: (tz: string) => void;
  onToggleUtc: () => void;
  onChangeDailyAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
  onUpdateTradingSettings: (payload: UpdateTradingSettingsRequest) => Promise<void>;
  onUpdateWorkspacePrefs?: (payload: UpdateWorkspacePreferencesRequest) => Promise<void>;
  onResetSettingsSection?: (section: SettingsSectionId) => Promise<void>;
  onRelaunchTour?: () => void;
  initialCategory?: SettingsSectionId | 'all';
}

function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? val : val.toFixed(2)} ${units[idx]}`;
}

export function SettingsPage({
  apiClient = null,
  bridge: injectedBridge,
  uiTheme,
  displayTimezone,
  dailyCandleAnchor,
  tradingSettings,
  workspacePrefs: externalWorkspacePrefs,
  onChangeUiTheme,
  onChangeDisplayTimezone,
  onToggleUtc,
  onChangeDailyAnchor,
  onUpdateTradingSettings,
  onUpdateWorkspacePrefs,
  onResetSettingsSection,
  onRelaunchTour,
  initialCategory = 'all',
}: SettingsPageProps) {
  const [localWorkspace, setLocalWorkspace] = useState<WorkspacePreferencesSchema>(
    () => externalWorkspacePrefs ?? DEFAULT_WORKSPACE_PREFERENCES,
  );
  const workspace = externalWorkspacePrefs ?? localWorkspace;

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<SettingsSectionId | 'all'>(initialCategory);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [resettingSection, setResettingSection] = useState<SettingsSectionId | null>(null);

  const allZones = listAvailableTimeZones();
  const zoneOptions = allZones.includes(displayTimezone)
    ? allZones
    : [displayTimezone, ...COMMON_IANA_TIMEZONES];
  const importZone = workspace.data_default_import_timezone ?? 'UTC';
  const importZoneOptions = allZones.includes(importZone)
    ? allZones
    : [importZone, ...COMMON_IANA_TIMEZONES];
  const isUtc = displayTimezone === 'UTC' || displayTimezone === 'Etc/UTC';

  const [lotDraft, setLotDraft] = useState<string | null>(null);
  const [lotError, setLotError] = useState<string | null>(null);
  const [capturingAction, setCapturingAction] = useState<TradingHotkeyAction | null>(null);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [savingTrading, setSavingTrading] = useState(false);
  const [analyticsCfg, setAnalyticsCfg] = useState<AnalyticsSettingsSchema>({
    session_windows: [
      { name: 'Asia', start_utc: '00:00', end_utc: '07:00' },
      { name: 'London', start_utc: '07:00', end_utc: '13:00' },
      { name: 'New York', start_utc: '13:00', end_utc: '21:00' },
    ],
    mistakes_checklist: [],
    risk_free_rate_annual: '0',
  });
  const [mistakeDraft, setMistakeDraft] = useState('');
  const [savingAnalytics, setSavingAnalytics] = useState(false);
  const [analyticsMsg, setAnalyticsMsg] = useState<string | null>(null);
  const [analyticsErr, setAnalyticsErr] = useState<string | null>(null);
  const [autoCaptureFallback, setAutoCaptureFallback] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    window.localStorage?.getItem(AUTO_CAPTURE_STORAGE_KEY) === '1',
  );
  const autoCaptureOnClose =
    externalWorkspacePrefs !== undefined
      ? Boolean(externalWorkspacePrefs.auto_capture_on_close)
      : autoCaptureFallback;

  const desktopBridge =
    injectedBridge ?? (typeof window !== 'undefined' ? window.kandelaDesktop : undefined);
  const [oldDataStatus, setOldDataStatus] = useState<OldDataMigrationStatus | null>(null);
  const [oldDataLoading, setOldDataLoading] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteTypedText, setDeleteTypedText] = useState('');
  const [deletingOldData, setDeletingOldData] = useState(false);
  const [oldDataFeedback, setOldDataFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [sampleStatus, setSampleStatus] = useState<SampleDatasetStatusResponse | null>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleFeedback, setSampleFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const refreshSampleStatus = useCallback(async () => {
    if (!apiClient || typeof apiClient.getSampleDataStatus !== 'function') return;
    try {
      const next = await apiClient.getSampleDataStatus();
      setSampleStatus(next);
    } catch {
      setSampleStatus(null);
    }
  }, [apiClient]);

  useEffect(() => {
    if (!apiClient || typeof apiClient.getSampleDataStatus !== 'function') return undefined;
    let cancelled = false;
    void apiClient
      .getSampleDataStatus()
      .then((next) => {
        if (!cancelled) setSampleStatus(next);
      })
      .catch(() => {
        if (!cancelled) setSampleStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient]);

  const refreshOldDataStatus = useCallback(async () => {
    if (!desktopBridge?.getOldDataMigrationStatus) return;
    setOldDataLoading(true);
    try {
      const next = await desktopBridge.getOldDataMigrationStatus();
      setOldDataStatus(next);
    } catch {
      setOldDataStatus(null);
    } finally {
      setOldDataLoading(false);
    }
  }, [desktopBridge]);

  useEffect(() => {
    if (!desktopBridge?.getOldDataMigrationStatus) return undefined;
    let cancelled = false;
    void desktopBridge
      .getOldDataMigrationStatus()
      .then((next) => {
        if (!cancelled) setOldDataStatus(next);
      })
      .catch(() => {
        if (!cancelled) setOldDataStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [desktopBridge]);

  useEffect(() => {
    if (!apiClient || typeof apiClient.getAnalyticsSettings !== 'function') return;
    void apiClient.getAnalyticsSettings().then(setAnalyticsCfg).catch(() => undefined);
  }, [apiClient]);

  const commitWorkspacePatch = async (patch: UpdateWorkspacePreferencesRequest) => {
    setLocalWorkspace((prev) => ({ ...prev, ...(patch as Partial<WorkspacePreferencesSchema>) }));
    if (onUpdateWorkspacePrefs) {
      await onUpdateWorkspacePrefs(patch);
    } else if (apiClient && typeof apiClient.updateWorkspacePreferences === 'function') {
      const updated = await apiClient.updateWorkspacePreferences(patch);
      if (updated.workspace) {
        setLocalWorkspace(updated.workspace);
      }
    }
  };

  const handleSaveAnalyticsCfg = async () => {
    if (!apiClient) return;
    setSavingAnalytics(true);
    setAnalyticsErr(null);
    setAnalyticsMsg(null);
    try {
      const saved = await apiClient.updateAnalyticsSettings({
        session_windows: analyticsCfg.session_windows,
        mistakes_checklist: analyticsCfg.mistakes_checklist,
        risk_free_rate_annual: analyticsCfg.risk_free_rate_annual,
      });
      setAnalyticsCfg(saved);
      setAnalyticsMsg('Analytics & journal settings saved.');
    } catch (err) {
      setAnalyticsErr(err instanceof Error ? err.message : 'Failed to save analytics settings.');
    } finally {
      setSavingAnalytics(false);
    }
  };

  const updateWindowField = (
    idx: number,
    field: keyof SessionWindowConfig,
    val: string,
  ) => {
    setAnalyticsCfg((prev) => ({
      ...prev,
      session_windows: (prev.session_windows ?? []).map((w, i) =>
        i === idx ? { ...w, [field]: val } : w,
      ),
    }));
  };

  const displayedLot = lotDraft ?? tradingSettings.default_lot ?? '0.01';
  const resolvedHotkeys = resolveTradingHotkeys(tradingSettings.hotkeys);
  const allShortcuts = useMemo(() => getAllShortcutItems(resolvedHotkeys), [resolvedHotkeys]);
  const crossAreaConflicts = useMemo(
    () => detectAllShortcutConflicts(resolvedHotkeys),
    [resolvedHotkeys],
  );

  const commitTradingPatch = async (patch: UpdateTradingSettingsRequest) => {
    setSavingTrading(true);
    try {
      await onUpdateTradingSettings(patch);
    } finally {
      setSavingTrading(false);
    }
  };

  useEffect(() => {
    if (!capturingAction) return undefined;
    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturingAction(null);
        setHotkeyError(null);
        return;
      }
      const combo = keyboardEventToCombo(e);
      if (!combo) return;
      const conflict = findHotkeyConflict(capturingAction, combo, resolvedHotkeys);
      if (conflict) {
        setHotkeyError(conflict);
        return;
      }
      setHotkeyError(null);
      const nextHotkeys = { ...resolvedHotkeys, [capturingAction]: combo };
      setCapturingAction(null);
      void commitTradingPatch({ hotkeys: nextHotkeys });
    };
    window.addEventListener('keydown', onCaptureKey, { capture: true });
    return () => {
      window.removeEventListener('keydown', onCaptureKey, { capture: true });
    };
  });

  const handleSaveDefaultLot = () => {
    const parsed = parseDecimal(displayedLot);
    if (!parsed || parsed.lte(0)) {
      setLotError('Default lot must be a positive decimal (e.g. 0.01).');
      return;
    }
    setLotError(null);
    setLotDraft(null);
    void commitTradingPatch({ default_lot: parsed.toFixed() });
  };

  const handleResetSection = async (sectionMeta: SettingsSectionMeta) => {
    setResettingSection(sectionMeta.id);
    setResetNotice(null);
    try {
      if (onResetSettingsSection) {
        await onResetSettingsSection(sectionMeta.id);
      } else if (apiClient && typeof apiClient.resetSettingsSection === 'function') {
        const res = await apiClient.resetSettingsSection(sectionMeta.id);
        if (res.workspace) setLocalWorkspace(res.workspace);
      } else {
        // Offline / unit test optimistic reset for section callbacks
        if (sectionMeta.id === 'general') {
          onChangeUiTheme('dark');
          onChangeDisplayTimezone('Asia/Kolkata');
          await onChangeDailyAnchor({ tz: 'America/New_York', time: '17:00' });
        } else if (sectionMeta.id === 'trading') {
          await commitTradingPatch({
            one_click_trading: false,
            confirm_order_ticket: true,
            default_lot: '0.01',
            default_trade_panel_open: true,
            default_bottom_dock_open: false,
            sound_on_fill: false,
            sound_on_sl_tp: false,
            sound_on_stop_out: false,
            sound_volume: 0.6,
          });
        } else if (sectionMeta.id === 'alerts') {
          await commitTradingPatch({
            alert_sound_enabled: true,
            alert_desktop_enabled: true,
          });
          await commitWorkspacePatch({
            alert_default_trigger_mode: 'once_per_bar_close',
            alert_auto_dismiss_ms: 7000,
          });
        } else if (sectionMeta.id === 'shortcuts') {
          await commitTradingPatch({ hotkeys: { ...DEFAULT_TRADING_HOTKEYS } });
        } else if (sectionMeta.id === 'chart') {
          await commitTradingPatch({
            chart_show_trade_lines: true,
            chart_trade_label_mode: 'both',
            chart_show_trade_markers: true,
            chart_show_pending_markers: false,
            chart_show_total_pnl_chip: false,
          });
          await commitWorkspacePatch({
            watchlist_open: true,
            default_scale_mode: 'normal',
            default_auto_scale: true,
          });
        } else if (sectionMeta.id === 'replay') {
          await commitWorkspacePatch({
            replay_default_speed: 1,
            replay_default_speed_mode: 'bars_per_sec',
            replay_default_step_unit: 'native',
            replay_auto_follow: true,
          });
        } else if (sectionMeta.id === 'drawings') {
          await commitWorkspacePatch({
            drawing_default_magnet: false,
            favorites_bar_visible: true,
            favorite_tools: [],
          });
        } else if (sectionMeta.id === 'indicators') {
          await commitWorkspacePatch({
            indicators_show_legend: true,
            indicators_default_placement: 'auto',
          });
        } else if (sectionMeta.id === 'data') {
          await commitWorkspacePatch({
            data_default_import_timezone: 'UTC',
            data_prefer_quarantine: true,
          });
        } else if (sectionMeta.id === 'advanced') {
          await commitWorkspacePatch({
            candle_cache_mb_limit: 512,
            developer_debug_overlays: false,
          });
        }
      }
      if (sectionMeta.id === 'journal_analytics' && apiClient && typeof apiClient.getAnalyticsSettings === 'function') {
        const refreshed = await apiClient.getAnalyticsSettings().catch(() => null);
        if (refreshed) setAnalyticsCfg(refreshed);
        setAutoCaptureFallback(false);
      }
      setResetNotice(`Reset "${sectionMeta.title}" section to defaults.`);
    } finally {
      setResettingSection(null);
    }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleSections = useMemo(() => {
    return SETTINGS_SECTIONS.filter((sec) => {
      if (selectedCategory !== 'all' && sec.id !== selectedCategory) return false;
      if (!normalizedQuery) return true;
      return (
        sec.title.toLowerCase().includes(normalizedQuery) ||
        sec.description.toLowerCase().includes(normalizedQuery) ||
        sec.keywords.some((kw) => kw.toLowerCase().includes(normalizedQuery))
      );
    });
  }, [selectedCategory, normalizedQuery]);

  const isSectionVisible = (id: SettingsSectionId): boolean =>
    visibleSections.some((sec) => sec.id === id);

  const favToolsCount =
    workspace.favorite_tools && workspace.favorite_tools.length > 0
      ? workspace.favorite_tools.length
      : loadFavoriteTools().length;
  const templatesCount =
    workspace.drawing_style_templates && workspace.drawing_style_templates.length > 0
      ? workspace.drawing_style_templates.length
      : loadDrawingTemplates().length;

  const renderSectionHeader = (sectionMeta: SettingsSectionMeta) => (
    <div className="settings-section-head">
      <div>
        <h2 className="card-title">{sectionMeta.title}</h2>
        <p className="muted-note">{sectionMeta.description}</p>
      </div>
      <button
        type="button"
        className="btn btn-compact"
        data-testid={`reset-section-${sectionMeta.id}`}
        aria-label={`Reset ${sectionMeta.title} section to defaults`}
        disabled={resettingSection === sectionMeta.id}
        onClick={() => void handleResetSection(sectionMeta)}
      >
        <RotateCcw size={13} aria-hidden="true" />
        <span>Reset section to defaults</span>
      </button>
    </div>
  );

  const secMeta = (id: SettingsSectionId): SettingsSectionMeta => {
    const found = SETTINGS_SECTIONS.find((s) => s.id === id);
    if (!found) throw new Error(`Unknown settings section ${id}`);
    return found;
  };

  return (
    <div className="stack-md">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Organized, searchable preferences across General, Chart, Replay, Trading, Drawings,
            Indicators, Alerts, Journal/Analytics, Data, Shortcuts, and Advanced.
          </p>
        </div>
        <span className="badge badge-ok">Persisted in SQLite</span>
      </div>

      <div className="settings-search-toolbar">
        <div className="settings-search-box">
          <Search size={14} className="settings-search-icon" aria-hidden="true" />
          <input
            type="text"
            className="text-input settings-search-input"
            data-testid="settings-search-input"
            aria-label="Search settings"
            placeholder="Search settings (e.g. timezone, anchor, lot, replay, magnet, alert, hotkey, cache)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="icon-btn settings-search-clear"
              aria-label="Clear settings search"
              onClick={() => setSearchQuery('')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
        {resetNotice && (
          <span className="badge badge-ok" role="status">
            {resetNotice}
          </span>
        )}
      </div>

      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Settings sections">
          <button
            type="button"
            className={`settings-nav-btn ${selectedCategory === 'all' ? 'is-active' : ''}`}
            onClick={() => setSelectedCategory('all')}
          >
            All Sections ({SETTINGS_SECTIONS.length})
          </button>
          {SETTINGS_SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              data-testid={`settings-nav-${sec.id}`}
              className={`settings-nav-btn ${selectedCategory === sec.id ? 'is-active' : ''}`}
              onClick={() => setSelectedCategory(sec.id)}
            >
              {sec.title}
            </button>
          ))}
        </nav>

        <div className="settings-sections-stack">
          {visibleSections.length === 0 && (
            <div className="card" data-testid="settings-empty-search">
              <p className="muted-note">
                No settings matched "{searchQuery.trim()}".{' '}
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategory('all');
                  }}
                >
                  Clear Filter
                </button>
              </p>
            </div>
          )}

          {isSectionVisible('general') && (
            <section className="card form-stack" data-testid="settings-section-general">
              {renderSectionHeader(secMeta('general'))}
              <div>
                <h3 className="settings-subtitle">Appearance Theme</h3>
                <div className="actions-row" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className={`btn ${uiTheme === 'dark' ? 'btn-primary' : ''}`}
                    onClick={() => onChangeUiTheme('dark')}
                  >
                    Dark Theme
                  </button>
                  <button
                    type="button"
                    className={`btn ${uiTheme === 'light' ? 'btn-primary' : ''}`}
                    onClick={() => onChangeUiTheme('light')}
                  >
                    Light Theme
                  </button>
                </div>
              </div>

              <div>
                <h3 className="settings-subtitle">Display Timezone</h3>
                <p className="muted-note" style={{ marginBottom: 8 }}>
                  All timestamps remain UTC internally; this zone controls every table, crosshair,
                  and chart axis label.
                </p>
                <div className="actions-row" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn ${isUtc ? 'btn-primary' : ''}`}
                    onClick={onToggleUtc}
                  >
                    {isUtc ? 'Switch back to local TZ' : 'One-Click UTC Toggle'}
                  </button>
                  <select
                    aria-label="Global display timezone setting"
                    className="chart-select"
                    value={displayTimezone}
                    onChange={(e) => onChangeDisplayTimezone(e.target.value)}
                  >
                    {zoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {getTimeZoneDisplayLabel(tz)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <h3 className="settings-subtitle">Daily Candle Anchor</h3>
                <p className="muted-note" style={{ marginBottom: 8 }}>
                  Controls daily, weekly, monthly, and anchor-aligned intraday boundaries using
                  DST-aware IANA timezones. Default NY 17:00 matches standard forex/gold settlement.
                </p>
                <AnchorControl value={dailyCandleAnchor} onChange={onChangeDailyAnchor} />
              </div>

              <div className="settings-checkbox-col">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={workspace.show_empty_state_hints ?? true}
                    onChange={(e) =>
                      void commitWorkspacePatch({ show_empty_state_hints: e.target.checked })
                    }
                  />
                  <span>Show helpful empty-state onboarding hints when workspace has no data</span>
                </label>
                {onRelaunchTour && (
                  <div className="actions-row">
                    <button type="button" className="btn btn-sm" onClick={onRelaunchTour}>
                      Launch Guided Tour
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}

          {isSectionVisible('chart') && (
            <section className="card form-stack" data-testid="settings-section-chart">
              {renderSectionHeader(secMeta('chart'))}
              <div className="settings-trading-grid">
                <div className="settings-trading-block">
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={workspace.watchlist_open ?? true}
                      onChange={(e) =>
                        void commitWorkspacePatch({ watchlist_open: e.target.checked })
                      }
                    />
                    <span>Show Explorer Watchlist drawer by default</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={workspace.default_auto_scale ?? true}
                      onChange={(e) =>
                        void commitWorkspacePatch({ default_auto_scale: e.target.checked })
                      }
                    />
                    <span>Enable auto-scale Y axis by default</span>
                  </label>
                  <label className="field-label" style={{ marginTop: 6 }}>
                    <span>Default Price Scale Mode</span>
                    <select
                      aria-label="Default Price Scale Mode"
                      className="chart-select"
                      value={workspace.default_scale_mode ?? 'normal'}
                      onChange={(e) =>
                        void commitWorkspacePatch({
                          default_scale_mode: e.target.value as 'normal' | 'log' | 'percent',
                        })
                      }
                    >
                      <option value="normal">Regular</option>
                      <option value="log">Logarithmic</option>
                      <option value="percent">Percent</option>
                    </select>
                  </label>
                </div>

                <div className="settings-trading-block">
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.chart_show_trade_lines}
                      disabled={savingTrading}
                      onChange={(e) =>
                        void commitTradingPatch({ chart_show_trade_lines: e.target.checked })
                      }
                    />
                    <span>Show on-chart Entry, SL &amp; TP price lines</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.chart_show_trade_markers}
                      disabled={savingTrading}
                      onChange={(e) =>
                        void commitTradingPatch({ chart_show_trade_markers: e.target.checked })
                      }
                    />
                    <span>Show trade entry/exit markers on candles</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.chart_show_pending_markers}
                      disabled={savingTrading}
                      onChange={(e) =>
                        void commitTradingPatch({ chart_show_pending_markers: e.target.checked })
                      }
                    />
                    <span>Show pending order placement markers</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.chart_show_total_pnl_chip}
                      disabled={savingTrading}
                      onChange={(e) =>
                        void commitTradingPatch({ chart_show_total_pnl_chip: e.target.checked })
                      }
                    />
                    <span>Show floating total P&amp;L chip above chart</span>
                  </label>
                </div>
              </div>
            </section>
          )}

          {isSectionVisible('replay') && (
            <section className="card form-stack" data-testid="settings-section-replay">
              {renderSectionHeader(secMeta('replay'))}
              <div className="form-grid-2">
                <label className="field-label">
                  <span>Default Replay Speed</span>
                  <input
                    type="number"
                    aria-label="Default Replay Speed"
                    className="text-input tabular"
                    min={0.25}
                    max={200}
                    step={0.25}
                    value={workspace.replay_default_speed ?? 1}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 0.25 && val <= 200) {
                        void commitWorkspacePatch({ replay_default_speed: val });
                      }
                    }}
                  />
                </label>
                <label className="field-label">
                  <span>Speed Mode</span>
                  <select
                    aria-label="Replay Speed Mode"
                    className="chart-select"
                    value={workspace.replay_default_speed_mode ?? 'bars_per_sec'}
                    onChange={(e) =>
                      void commitWorkspacePatch({
                        replay_default_speed_mode: e.target.value as 'bars_per_sec' | 'sec_per_bar',
                      })
                    }
                  >
                    <option value="bars_per_sec">Bars per second</option>
                    <option value="sec_per_bar">Seconds per bar</option>
                  </select>
                </label>
                <label className="field-label">
                  <span>Default Step Unit</span>
                  <select
                    aria-label="Default Step Unit"
                    className="chart-select"
                    value={workspace.replay_default_step_unit ?? 'native'}
                    onChange={(e) =>
                      void commitWorkspacePatch({
                        replay_default_step_unit: e.target.value as 'native' | 'chart',
                      })
                    }
                  >
                    <option value="native">Native Resolution Bar</option>
                    <option value="chart">Viewed Chart Timeframe</option>
                  </select>
                </label>
                <label className="checkbox-row" style={{ alignSelf: 'end', paddingBottom: 6 }}>
                  <input
                    type="checkbox"
                    checked={workspace.replay_auto_follow ?? true}
                    onChange={(e) =>
                      void commitWorkspacePatch({ replay_auto_follow: e.target.checked })
                    }
                  />
                  <span>Auto-follow revealed candles while playing</span>
                </label>
              </div>
            </section>
          )}

          {isSectionVisible('trading') && (
            <section className="card" data-testid="settings-section-trading">
              {renderSectionHeader(secMeta('trading'))}
              <div className="settings-trading-grid">
                <div className="settings-trading-block">
                  <h3 className="settings-subtitle">Order Execution &amp; Ticket</h3>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.one_click_trading}
                      disabled={savingTrading}
                      onChange={(e) => {
                        const oneClick = e.target.checked;
                        void commitTradingPatch({
                          one_click_trading: oneClick,
                          confirm_order_ticket: !oneClick,
                        });
                      }}
                    />
                    <span>One-click trading (skip order confirmation modal)</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.confirm_order_ticket}
                      disabled={savingTrading || tradingSettings.one_click_trading}
                      onChange={(e) => {
                        void commitTradingPatch({ confirm_order_ticket: e.target.checked });
                      }}
                    />
                    <span>
                      Show confirmation dialog before submitting orders (OFF in one-click mode)
                    </span>
                  </label>
                  <p className="muted-note">
                    Bulk flatten actions (Close All, Close Winners/Losers, Cancel All Orders) always
                    require explicit confirmation.
                  </p>

                  <div className="settings-inline-row">
                    <label className="field-label" htmlFor="settings-default-lot">
                      <span>Default Lot Size (clamped to instrument lot_min if smaller)</span>
                    </label>
                    <div className="actions-row">
                      <input
                        id="settings-default-lot"
                        type="text"
                        inputMode="decimal"
                        className="text-input text-input-sm"
                        value={displayedLot}
                        onChange={(e) => setLotDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveDefaultLot();
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={savingTrading}
                        onClick={handleSaveDefaultLot}
                      >
                        Apply Lot
                      </button>
                    </div>
                    {lotError && <div className="inline-field-error">{lotError}</div>}
                  </div>

                  <div className="settings-checkbox-col">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={tradingSettings.default_trade_panel_open}
                        disabled={savingTrading}
                        onChange={(e) => {
                          void commitTradingPatch({ default_trade_panel_open: e.target.checked });
                        }}
                      />
                      <span>Open right-side Trade Panel by default</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={tradingSettings.default_bottom_dock_open}
                        disabled={savingTrading}
                        onChange={(e) => {
                          void commitTradingPatch({ default_bottom_dock_open: e.target.checked });
                        }}
                      />
                      <span>Open Bottom Dock (Positions / Orders / History / Account) by default</span>
                    </label>
                  </div>
                </div>

                <div className="settings-trading-block">
                  <h3 className="settings-subtitle">Execution Audio Notifications</h3>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.sound_on_fill}
                      disabled={savingTrading}
                      onChange={(e) => {
                        void commitTradingPatch({ sound_on_fill: e.target.checked });
                      }}
                    />
                    <span>Play chime on order fill</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.sound_on_sl_tp}
                      disabled={savingTrading}
                      onChange={(e) => {
                        void commitTradingPatch({ sound_on_sl_tp: e.target.checked });
                      }}
                    />
                    <span>Play tone on Stop Loss / Take Profit close</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={tradingSettings.sound_on_stop_out}
                      disabled={savingTrading}
                      onChange={(e) => {
                        void commitTradingPatch({ sound_on_stop_out: e.target.checked });
                      }}
                    />
                    <span>Play alert tone on Stop Out</span>
                  </label>
                  <div className="settings-volume-row">
                    <label htmlFor="settings-sound-volume">
                      Volume ({Math.round((tradingSettings.sound_volume ?? 0.6) * 100)}%)
                    </label>
                    <input
                      id="settings-sound-volume"
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={tradingSettings.sound_volume ?? 0.6}
                      onChange={(e) => {
                        void commitTradingPatch({ sound_volume: Number(e.target.value) });
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={() =>
                        playTradingSound('fill', { ...tradingSettings, sound_on_fill: true })
                      }
                    >
                      <Volume2 size={13} aria-hidden="true" />
                      <span>Test</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {isSectionVisible('drawings') && (
            <section className="card form-stack" data-testid="settings-section-drawings">
              {renderSectionHeader(secMeta('drawings'))}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={workspace.drawing_default_magnet ?? false}
                  onChange={(e) =>
                    void commitWorkspacePatch({ drawing_default_magnet: e.target.checked })
                  }
                />
                <span>Enable OHLC price magnet snap by default for new chart sessions</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={workspace.favorites_bar_visible ?? true}
                  onChange={(e) =>
                    void commitWorkspacePatch({ favorites_bar_visible: e.target.checked })
                  }
                />
                <span>Show floating Favorite Drawing Tools bar on chart</span>
              </label>
              <p className="muted-note">
                Saved Favorite Tools: <strong>{favToolsCount}</strong> · Saved Drawing Style
                Templates: <strong>{templatesCount}</strong> (migrated and backed in SQLite).
              </p>
            </section>
          )}

          {isSectionVisible('indicators') && (
            <section className="card form-stack" data-testid="settings-section-indicators">
              {renderSectionHeader(secMeta('indicators'))}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={workspace.indicators_show_legend ?? true}
                  onChange={(e) =>
                    void commitWorkspacePatch({ indicators_show_legend: e.target.checked })
                  }
                />
                <span>Show live indicator legend overlay values on chart</span>
              </label>
              <label className="field-label" style={{ maxWidth: 260 }}>
                <span>Default Indicator Placement Mode</span>
                <select
                  aria-label="Default Indicator Placement Mode"
                  className="chart-select"
                  value={workspace.indicators_default_placement ?? 'auto'}
                  onChange={(e) =>
                    void commitWorkspacePatch({
                      indicators_default_placement: e.target.value as 'auto' | 'overlay' | 'pane',
                    })
                  }
                >
                  <option value="auto">Automatic (Catalog default)</option>
                  <option value="overlay">Price Overlay</option>
                  <option value="pane">Lower Sub-pane</option>
                </select>
              </label>
            </section>
          )}

          {isSectionVisible('alerts') && (
            <section className="card form-stack" data-testid="settings-section-alerts">
              {renderSectionHeader(secMeta('alerts'))}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={tradingSettings.alert_sound_enabled}
                  disabled={savingTrading}
                  onChange={(e) => {
                    void commitTradingPatch({ alert_sound_enabled: e.target.checked });
                  }}
                />
                <span>Play sound cue on triggered Alerts</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={tradingSettings.alert_desktop_enabled}
                  disabled={savingTrading}
                  onChange={(e) => {
                    void commitTradingPatch({ alert_desktop_enabled: e.target.checked });
                  }}
                />
                <span>Show desktop OS notification on triggered Alerts</span>
              </label>
              <div className="form-grid-2">
                <label className="field-label">
                  <span>Default Trigger Cadence</span>
                  <select
                    aria-label="Default Alert Trigger Cadence"
                    className="chart-select"
                    value={workspace.alert_default_trigger_mode ?? 'once_per_bar_close'}
                    onChange={(e) =>
                      void commitWorkspacePatch({
                        alert_default_trigger_mode: e.target.value as
                          | 'once_per_bar_close'
                          | 'every_tick',
                      })
                    }
                  >
                    <option value="once_per_bar_close">Once per Bar Close</option>
                    <option value="every_tick">Every Trigger</option>
                  </select>
                </label>
                <label className="field-label">
                  <span>Alert Toast Dismiss Duration (ms)</span>
                  <input
                    type="number"
                    aria-label="Alert Toast Dismiss Duration"
                    className="text-input tabular"
                    min={1000}
                    max={30000}
                    step={500}
                    value={workspace.alert_auto_dismiss_ms ?? 7000}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 1000 && val <= 30000) {
                        void commitWorkspacePatch({ alert_auto_dismiss_ms: Math.round(val) });
                      }
                    }}
                  />
                </label>
              </div>
            </section>
          )}

          {isSectionVisible('journal_analytics') && (
            <section className="card form-stack" data-testid="settings-section-journal_analytics">
              {renderSectionHeader(secMeta('journal_analytics'))}
              <p className="muted-note">
                Configure UTC trading session breakdown windows, custom journal mistake tags, annual
                risk-free rate, and optional screenshot capture at trade close.
              </p>

              <div className="analytics-windows-table">
                {(analyticsCfg.session_windows ?? []).map((w, idx) => (
                  <div key={`${idx}-${w.name}`} className="analytics-window-row">
                    <input
                      type="text"
                      className="text-input"
                      aria-label={`Session ${idx + 1} name`}
                      value={w.name}
                      onChange={(e) => updateWindowField(idx, 'name', e.target.value)}
                    />
                    <input
                      type="text"
                      className="text-input tabular"
                      aria-label={`Session ${w.name} start UTC`}
                      value={w.start_utc}
                      onChange={(e) => updateWindowField(idx, 'start_utc', e.target.value)}
                      placeholder="HH:MM"
                    />
                    <input
                      type="text"
                      className="text-input tabular"
                      aria-label={`Session ${w.name} end UTC`}
                      value={w.end_utc}
                      onChange={(e) => updateWindowField(idx, 'end_utc', e.target.value)}
                      placeholder="HH:MM"
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove session window ${w.name}`}
                      disabled={(analyticsCfg.session_windows ?? []).length <= 1}
                      onClick={() =>
                        setAnalyticsCfg((prev) => ({
                          ...prev,
                          session_windows: (prev.session_windows ?? []).filter(
                            (_, i) => i !== idx,
                          ),
                        }))
                      }
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setAnalyticsCfg((prev) => {
                      const currWins = prev.session_windows ?? [];
                      return {
                        ...prev,
                        session_windows: [
                          ...currWins,
                          {
                            name: `Session ${currWins.length + 1}`,
                            start_utc: '21:00',
                            end_utc: '23:59',
                          },
                        ],
                      };
                    })
                  }
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>Add UTC Session Window</span>
                </button>
              </div>

              <div className="field-label">
                <span>Mistakes Checklist Options</span>
                <div className="tag-input-row">
                  <input
                    type="text"
                    className="text-input"
                    value={mistakeDraft}
                    onChange={(e) => setMistakeDraft(e.target.value)}
                    placeholder="Add custom mistake item + Enter"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && mistakeDraft.trim()) {
                        e.preventDefault();
                        const val = mistakeDraft.trim();
                        if (!(analyticsCfg.mistakes_checklist ?? []).includes(val)) {
                          setAnalyticsCfg((prev) => ({
                            ...prev,
                            mistakes_checklist: [...(prev.mistakes_checklist ?? []), val],
                          }));
                        }
                        setMistakeDraft('');
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const val = mistakeDraft.trim();
                      if (!val) return;
                      if (!(analyticsCfg.mistakes_checklist ?? []).includes(val)) {
                        setAnalyticsCfg((prev) => ({
                          ...prev,
                          mistakes_checklist: [...(prev.mistakes_checklist ?? []), val],
                        }));
                      }
                      setMistakeDraft('');
                    }}
                  >
                    Add
                  </button>
                </div>
                <div className="tag-chips-row">
                  {(analyticsCfg.mistakes_checklist ?? []).map((item) => (
                    <button
                      key={item}
                      type="button"
                      className="tag-chip is-selected"
                      title={`Remove ${item}`}
                      onClick={() =>
                        setAnalyticsCfg((prev) => ({
                          ...prev,
                          mistakes_checklist: (prev.mistakes_checklist ?? []).filter(
                            (m) => m !== item,
                          ),
                        }))
                      }
                    >
                      {item} ×
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-inline-row" style={{ gap: 16 }}>
                <label className="field-label">
                  <span>Annual Risk-Free Rate (decimal, e.g. 0.04 = 4%)</span>
                  <input
                    type="text"
                    className="text-input text-input-sm tabular"
                    value={analyticsCfg.risk_free_rate_annual}
                    onChange={(e) =>
                      setAnalyticsCfg((prev) => ({
                        ...prev,
                        risk_free_rate_annual: e.target.value,
                      }))
                    }
                  />
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={autoCaptureOnClose}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoCaptureFallback(next);
                      window.localStorage?.setItem(AUTO_CAPTURE_STORAGE_KEY, next ? '1' : '0');
                      void commitWorkspacePatch({ auto_capture_on_close: next });
                    }}
                  />
                  <span>Auto-capture chart screenshot when closing a trade (optional)</span>
                </label>
              </div>

              {analyticsErr && <div className="inline-field-error">{analyticsErr}</div>}
              {analyticsMsg && <div className="badge badge-ok">{analyticsMsg}</div>}

              <div className="actions-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!apiClient || savingAnalytics}
                  onClick={() => void handleSaveAnalyticsCfg()}
                >
                  {savingAnalytics ? 'Saving...' : 'Save Analytics Settings'}
                </button>
              </div>
            </section>
          )}

          {isSectionVisible('data') && (
            <section className="card form-stack" data-testid="settings-section-data">
              {renderSectionHeader(secMeta('data'))}
              <label className="field-label" style={{ maxWidth: 320 }}>
                <span>Default CSV / Parquet Import Timezone</span>
                <select
                  aria-label="Default Import Timezone"
                  className="chart-select"
                  value={importZone}
                  onChange={(e) =>
                    void commitWorkspacePatch({ data_default_import_timezone: e.target.value })
                  }
                >
                  {importZoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {getTimeZoneDisplayLabel(tz)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={workspace.data_prefer_quarantine ?? true}
                  onChange={(e) =>
                    void commitWorkspacePatch({ data_prefer_quarantine: e.target.checked })
                  }
                />
                <span>Quarantine malformed or duplicate timestamps cleanly instead of aborting import</span>
              </label>

              <div className="field-group" data-testid="settings-sample-data-card">
                <h3 className="settings-subtitle">
                  Synthetic Sample Dataset (<code>SAMPLE_XAUUSD</code>)
                </h3>
                <p className="muted-copy" style={{ margin: '2px 0 8px' }}>
                  Deterministic seeded 1m sample bars for trying charts &amp; replay without real
                  market files — <strong>{SYNTHETIC_SAMPLE_NOTICE}</strong>.
                </p>
                {sampleStatus?.loaded ? (
                  <div className="actions-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                    <span className="badge badge-ok" data-testid="settings-sample-status-badge">
                      Loaded ({sampleStatus.row_count.toLocaleString()} bars · {SYNTHETIC_SAMPLE_NOTICE})
                    </span>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      data-testid="settings-remove-sample-btn"
                      disabled={!apiClient || sampleBusy}
                      onClick={async () => {
                        if (!apiClient) return;
                        setSampleBusy(true);
                        setSampleFeedback(null);
                        try {
                          const res = await apiClient.removeSampleData();
                          await refreshSampleStatus();
                          setSampleFeedback({
                            kind: 'ok',
                            text: res.removed
                              ? 'Removed synthetic SAMPLE_XAUUSD dataset cleanly.'
                              : 'Synthetic sample dataset was already absent.',
                          });
                        } catch (err) {
                          setSampleFeedback({
                            kind: 'err',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Failed to remove sample dataset.',
                          });
                        } finally {
                          setSampleBusy(false);
                        }
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>{sampleBusy ? 'Removing...' : 'Remove Sample Data'}</span>
                    </button>
                  </div>
                ) : (
                  <div className="actions-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                    <span className="badge badge-neutral" data-testid="settings-sample-status-badge">
                      Not loaded
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="settings-load-sample-btn"
                      disabled={!apiClient || sampleBusy}
                      onClick={async () => {
                        if (!apiClient) return;
                        setSampleBusy(true);
                        setSampleFeedback(null);
                        try {
                          const res = await apiClient.loadSampleData();
                          await refreshSampleStatus();
                          setSampleFeedback({
                            kind: 'ok',
                            text: `Loaded ${res.summary.symbol} (${res.status.row_count.toLocaleString()} bars · ${SYNTHETIC_SAMPLE_NOTICE}).`,
                          });
                        } catch (err) {
                          setSampleFeedback({
                            kind: 'err',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Failed to load sample dataset.',
                          });
                        } finally {
                          setSampleBusy(false);
                        }
                      }}
                    >
                      {sampleBusy ? 'Loading...' : 'Load Sample Data'}
                    </button>
                  </div>
                )}
                {sampleFeedback && (
                  <div
                    className={`banner ${sampleFeedback.kind === 'ok' ? 'banner-info' : 'banner-error'}`}
                    style={{ marginTop: 8 }}
                    data-testid="settings-sample-feedback"
                  >
                    <span>{sampleFeedback.text}</span>
                  </div>
                )}
              </div>
            </section>
          )}

          {isSectionVisible('backups') && (
            <section className="card form-stack" data-testid="settings-section-backups">
              {renderSectionHeader(secMeta('backups'))}
              <BackupsSettingsPanel
                apiClient={apiClient}
                bridge={desktopBridge}
                autoDaily={workspace.backup_auto_daily ?? true}
                retentionCount={workspace.backup_retention_count ?? 7}
                onUpdateWorkspacePrefs={commitWorkspacePatch}
              />
            </section>
          )}

          {isSectionVisible('shortcuts') && (
            <section className="card form-stack" data-testid="settings-section-shortcuts">
              {renderSectionHeader(secMeta('shortcuts'))}

              {crossAreaConflicts.length > 0 ? (
                <div className="banner banner-error" role="alert">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <div className="banner-body">
                    Conflict detected: {crossAreaConflicts.map((c) => c.message).join(' | ')}
                  </div>
                </div>
              ) : (
                <div className="settings-shortcut-ok">
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>
                    No shortcut conflicts across {allShortcuts.length} bindings (Replay, Trading,
                    Drawings, Indicators, Alerts).
                  </span>
                </div>
              )}

              <div className="settings-hotkeys-wrap">
                <div className="settings-hotkeys-header">
                  <div>
                    <h3 className="settings-subtitle">Trading Keyboard Shortcuts</h3>
                    <p className="muted-note">
                      Validated against all Replay, Drawing, Indicator, and Alert bindings.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-compact"
                    disabled={savingTrading}
                    onClick={() => {
                      setCapturingAction(null);
                      setHotkeyError(null);
                      void commitTradingPatch({ hotkeys: { ...DEFAULT_TRADING_HOTKEYS } });
                    }}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>Reset Defaults</span>
                  </button>
                </div>

                {hotkeyError && (
                  <div className="banner banner-error" role="alert" style={{ marginBottom: 8 }}>
                    <div className="banner-body">{hotkeyError}</div>
                  </div>
                )}

                <div className="settings-hotkeys-list">
                  {TRADING_HOTKEY_DESCRIPTIONS.map((meta) => {
                    const isCapturing = capturingAction === meta.action;
                    return (
                      <div key={meta.action} className="settings-hotkey-row">
                        <div className="settings-hotkey-meta">
                          <strong>{meta.label}</strong>
                          <span>{meta.description}</span>
                        </div>
                        <div className="settings-hotkey-ctrl">
                          <kbd>{resolvedHotkeys[meta.action]}</kbd>
                          <button
                            type="button"
                            className={`btn btn-compact ${isCapturing ? 'btn-primary' : ''}`}
                            onClick={() => {
                              setHotkeyError(null);
                              setCapturingAction((prev) =>
                                prev === meta.action ? null : meta.action,
                              );
                            }}
                          >
                            {isCapturing ? 'Press keys (Esc cancels)...' : 'Edit'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {isSectionVisible('advanced') && (
            <section className="card form-stack" data-testid="settings-section-advanced">
              {renderSectionHeader(secMeta('advanced'))}
              <div className="form-grid-2">
                <label className="field-label">
                  <span>Candle Service Cache Budget (MB)</span>
                  <input
                    type="number"
                    aria-label="Candle Cache Budget MB"
                    className="text-input tabular"
                    min={64}
                    max={4096}
                    step={64}
                    value={workspace.candle_cache_mb_limit ?? 512}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 64 && val <= 4096) {
                        void commitWorkspacePatch({ candle_cache_mb_limit: Math.round(val) });
                      }
                    }}
                  />
                </label>
                <div className="field-label">
                  <span>Legacy Browser Storage Migration</span>
                  <span className="badge badge-ok" style={{ alignSelf: 'flex-start' }}>
                    {workspace.local_storage_migrated
                      ? 'Migrated to SQLite'
                      : 'Pending SQLite Sync'}
                  </span>
                </div>
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={workspace.developer_debug_overlays ?? false}
                  onChange={(e) =>
                    void commitWorkspacePatch({ developer_debug_overlays: e.target.checked })
                  }
                />
                <span>Enable developer performance &amp; diagnostics instrumentation</span>
              </label>

              <HealthDiagnosticsPanel
                apiClient={apiClient}
                bridge={desktopBridge}
                onNavigateToBackups={() => {
                  setSearchQuery('');
                  setSelectedCategory('backups');
                }}
              />

              <div className="field-group" data-testid="old-trading-astra-data-card">
                <h3 className="settings-subtitle">Old data from Trading Astra</h3>
                {oldDataLoading && !oldDataStatus ? (
                  <p className="muted-copy">Inspecting legacy Trading Astra data folders...</p>
                ) : oldDataStatus?.oldDataPresent ? (
                  <div className="stack-sm">
                    <div className="actions-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                      <span
                        className={`badge ${oldDataStatus.migrationSucceeded ? 'badge-ok' : 'badge-warn'}`}
                        data-testid="old-data-migration-badge"
                      >
                        {oldDataStatus.migrationSucceeded
                          ? `Verified Migration (${oldDataStatus.migratedFileCount} files)`
                          : 'Migration Not Verified'}
                      </span>
                      <span className="muted-copy mono" data-testid="old-data-size">
                        Size on disk: {formatStorageBytes(oldDataStatus.totalSizeBytes)}
                      </span>
                    </div>
                    <div className="muted-copy mono" style={{ fontSize: 11 }}>
                      {oldDataStatus.oldDataPaths.join(' | ')}
                    </div>
                    {!deleteConfirmOpen ? (
                      <div className="actions-row">
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid="delete-old-data-btn"
                          disabled={!oldDataStatus.canDeleteOldData || deletingOldData}
                          title={
                            oldDataStatus.canDeleteOldData
                              ? 'Delete legacy Trading Astra folders after verified migration'
                              : 'Available only after first-launch migration is verified complete'
                          }
                          onClick={() => {
                            setDeleteConfirmOpen(true);
                            setDeleteTypedText('');
                            setOldDataFeedback(null);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>Delete old data</span>
                        </button>
                      </div>
                    ) : (
                      <div
                        className="stack-sm"
                        style={{
                          padding: 10,
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                        }}
                        data-testid="delete-old-data-confirm-box"
                      >
                        <p className="muted-copy" style={{ margin: 0 }}>
                          This permanently deletes the untouched legacy Trading Astra data folder(s).
                          Type <strong className="mono">DELETE</strong> below to confirm:
                        </p>
                        <div className="actions-row">
                          <input
                            type="text"
                            className="input mono"
                            aria-label="Type DELETE to confirm removing old Trading Astra data"
                            data-testid="delete-old-data-input"
                            placeholder="DELETE"
                            value={deleteTypedText}
                            onChange={(e) => setDeleteTypedText(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            data-testid="confirm-delete-old-data-btn"
                            disabled={
                              deletingOldData ||
                              !oldDataStatus.canDeleteOldData ||
                              deleteTypedText.trim() !== 'DELETE' ||
                              !desktopBridge?.deleteOldTradingAstraData
                            }
                            onClick={async () => {
                              if (!desktopBridge?.deleteOldTradingAstraData) return;
                              setDeletingOldData(true);
                              setOldDataFeedback(null);
                              try {
                                const res =
                                  await desktopBridge.deleteOldTradingAstraData(deleteTypedText);
                                if (res.ok) {
                                  setDeleteConfirmOpen(false);
                                  setDeleteTypedText('');
                                  setOldDataFeedback({
                                    kind: 'ok',
                                    text: `Removed old Trading Astra data (${formatStorageBytes(res.freedBytes)} freed).`,
                                  });
                                  await refreshOldDataStatus();
                                } else {
                                  setOldDataFeedback({
                                    kind: 'err',
                                    text: res.error ?? 'Failed to remove old Trading Astra data.',
                                  });
                                }
                              } catch (err) {
                                setOldDataFeedback({
                                  kind: 'err',
                                  text:
                                    err instanceof Error
                                      ? err.message
                                      : 'Failed to remove old Trading Astra data.',
                                });
                              } finally {
                                setDeletingOldData(false);
                              }
                            }}
                          >
                            {deletingOldData ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={deletingOldData}
                            onClick={() => {
                              setDeleteConfirmOpen(false);
                              setDeleteTypedText('');
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="muted-copy" data-testid="old-data-none-msg">
                    No legacy Trading Astra data folders detected on disk.
                  </p>
                )}
                {oldDataFeedback && (
                  <div
                    className={`banner ${oldDataFeedback.kind === 'ok' ? 'banner-info' : 'banner-error'}`}
                    style={{ marginTop: 8 }}
                    data-testid="old-data-feedback"
                  >
                    <span>{oldDataFeedback.text}</span>
                  </div>
                )}
              </div>

              <div>
                <h3 className="settings-subtitle">Third-Party Libraries &amp; Attributions</h3>
                <ul className="attribution-list" style={{ marginTop: 6 }}>
                  <li>
                    <strong>TradingView Lightweight Charts™</strong> — Apache-2.0 License. Interactive
                    financial charting canvas by TradingView, Inc.
                  </li>
                  <li>
                    <strong>decimal.js</strong> — MIT License. Exact base-10 arithmetic for simulated
                    price, lot, P&amp;L, and risk calculations.
                  </li>
                  <li>
                    <strong>DuckDB / Apache Arrow / FastAPI / Electron</strong> — MIT / Apache-2.0 / BSD
                    Licenses. Local columnar analytics, API runtime, and desktop shell.
                  </li>
                </ul>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
