import { Plus, RotateCcw, Trash2, Volume2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  AnalyticsSettingsSchema,
  DailyCandleAnchor,
  SessionWindowConfig,
  TradingSettingsSchema,
  UpdateDailyCandleAnchorRequest,
  UpdateTradingSettingsRequest,
} from '@trading-astra/shared-types';
import type { AstraApiClient } from '../api/client';
import { AnchorControl } from '../components/AnchorControl';
import { parseDecimal } from '../trading/decimalMath';
import {
  DEFAULT_TRADING_HOTKEYS,
  TRADING_HOTKEY_DESCRIPTIONS,
  findHotkeyConflict,
  keyboardEventToCombo,
  resolveTradingHotkeys,
  type TradingHotkeyAction,
} from '../trading/hotkeys';
import { playTradingSound } from '../trading/soundEffects';
import {
  COMMON_IANA_TIMEZONES,
  getTimeZoneDisplayLabel,
  listAvailableTimeZones,
} from '../utils/timezone';

interface SettingsPageProps {
  apiClient?: AstraApiClient | null;
  uiTheme: 'dark' | 'light';
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  tradingSettings: TradingSettingsSchema;
  onChangeUiTheme: (theme: 'dark' | 'light') => void;
  onChangeDisplayTimezone: (tz: string) => void;
  onToggleUtc: () => void;
  onChangeDailyAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
  onUpdateTradingSettings: (payload: UpdateTradingSettingsRequest) => Promise<void>;
}

export function SettingsPage({
  apiClient = null,
  uiTheme,
  displayTimezone,
  dailyCandleAnchor,
  tradingSettings,
  onChangeUiTheme,
  onChangeDisplayTimezone,
  onToggleUtc,
  onChangeDailyAnchor,
  onUpdateTradingSettings,
}: SettingsPageProps) {
  const allZones = listAvailableTimeZones();
  const zoneOptions = allZones.includes(displayTimezone)
    ? allZones
    : [displayTimezone, ...COMMON_IANA_TIMEZONES];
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
  const [autoCaptureOnClose, setAutoCaptureOnClose] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    window.localStorage?.getItem('astra:autoCaptureOnClose') === '1',
  );

  useEffect(() => {
    if (!apiClient) return;
    void apiClient.getAnalyticsSettings().then(setAnalyticsCfg).catch(() => undefined);
  }, [apiClient]);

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

  return (
    <div className="stack-md">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Configure application theme, global display timezone, daily candle boundaries, and
            simulated trading preferences.
          </p>
        </div>
        <span className="badge badge-ok">Persisted in SQLite</span>
      </div>

      <section className="card">
        <h2 className="card-title">Trading &amp; Execution</h2>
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
              <span>Show confirmation dialog before submitting orders (OFF in one-click mode)</span>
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
            <h3 className="settings-subtitle">Audio Alerts (OFF by default)</h3>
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

        <div className="settings-hotkeys-wrap">
          <div className="settings-hotkeys-header">
            <div>
              <h3 className="settings-subtitle">Trading Keyboard Shortcuts</h3>
              <p className="muted-note">
                Validated against reserved Replay shortcuts (Space, ArrowLeft/Right, Shift+ArrowRight,
                ArrowUp/Down, Esc).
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

      <section className="card">
        <h2 className="card-title">Appearance Theme</h2>
        <div className="actions-row">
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
      </section>

      <section className="card">
        <h2 className="card-title">Display Timezone</h2>
        <p className="muted-note" style={{ marginBottom: 10 }}>
          All timestamps remain UTC internally; this zone controls every table, crosshair, and chart
          axis label.
        </p>
        <div className="actions-row" style={{ flexWrap: 'wrap' }}>
          <button type="button" className={`btn ${isUtc ? 'btn-primary' : ''}`} onClick={onToggleUtc}>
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
      </section>

      <section className="card">
        <h2 className="card-title">Daily Candle Anchor</h2>
        <p className="muted-note" style={{ marginBottom: 10 }}>
          Controls daily, weekly, monthly, and anchor-aligned intraday boundaries using DST-aware IANA
          timezones. Default NY 17:00 matches standard forex/gold settlement.
        </p>
        <AnchorControl value={dailyCandleAnchor} onChange={onChangeDailyAnchor} />
      </section>

      <section className="card form-stack">
        <h2 className="card-title">Analytics &amp; Trade Journal</h2>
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
                    session_windows: (prev.session_windows ?? []).filter((_, i) => i !== idx),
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
                    { name: `Session ${currWins.length + 1}`, start_utc: '21:00', end_utc: '23:59' },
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
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const c = mistakeDraft.trim();
                  const currList = analyticsCfg.mistakes_checklist ?? [];
                  if (c && !currList.includes(c)) {
                    setAnalyticsCfg((prev) => ({
                      ...prev,
                      mistakes_checklist: [...(prev.mistakes_checklist ?? []), c],
                    }));
                    setMistakeDraft('');
                  }
                }
              }}
              placeholder="Add custom mistake item + Enter"
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const c = mistakeDraft.trim();
                const currList = analyticsCfg.mistakes_checklist ?? [];
                if (c && !currList.includes(c)) {
                  setAnalyticsCfg((prev) => ({
                    ...prev,
                    mistakes_checklist: [...(prev.mistakes_checklist ?? []), c],
                  }));
                  setMistakeDraft('');
                }
              }}
            >
              Add
            </button>
          </div>
          <div className="journal-tags-chips">
            {(analyticsCfg.mistakes_checklist ?? []).map((m) => (
              <span key={m} className="session-tag journal-tag-chip">
                {m}
                <button
                  type="button"
                  className="chip-x"
                  aria-label={`Remove mistake ${m}`}
                  onClick={() =>
                    setAnalyticsCfg((prev) => ({
                      ...prev,
                      mistakes_checklist: (prev.mistakes_checklist ?? []).filter((x) => x !== m),
                    }))
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>

        <div className="form-grid-2">
          <label className="field-label">
            <span>Annual Risk-Free Rate (decimal, e.g. 0.04 for 4%)</span>
            <input
              type="text"
              className="text-input tabular"
              value={analyticsCfg.risk_free_rate_annual ?? '0'}
              onChange={(e) =>
                setAnalyticsCfg((prev) => ({ ...prev, risk_free_rate_annual: e.target.value }))
              }
            />
          </label>
          <label className="checkbox-row" style={{ alignSelf: 'end', paddingBottom: 6 }}>
            <input
              type="checkbox"
              checked={autoCaptureOnClose}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoCaptureOnClose(next);
                try {
                  window.localStorage?.setItem('astra:autoCaptureOnClose', next ? '1' : '0');
                } catch {
                  // ignore storage errors
                }
              }}
            />
            <span>Auto-capture chart screenshot on trade close</span>
          </label>
        </div>

        {analyticsErr && <div className="banner banner-error">{analyticsErr}</div>}
        {analyticsMsg && <div className="banner banner-ok">{analyticsMsg}</div>}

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

      <section className="card">
        <h2 className="card-title">Open-Source Library Attribution</h2>
        <ul className="muted-note" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
          <li>
            <strong>TradingView Lightweight Charts™ (v5.3.0)</strong> — Apache-2.0 License.
            Interactive HTML5 canvas financial, equity, and drawdown curves.
          </li>
          <li>
            <strong>Analytics Breakdown &amp; Histogram Canvas2D Renderers</strong> — Internal MIT
            project components rendered with native HTML5 Canvas 2D (zero external dependencies).
          </li>
          <li>
            <strong>decimal.js (v10.6.0)</strong> — MIT License. Arbitrary-precision decimal arithmetic
            for prices, lots, risk calculations, and monetary totals.
          </li>
          <li>
            <strong>DuckDB &amp; Apache Arrow / PyArrow</strong> — MIT &amp; Apache-2.0 Licenses.
            Embedded vectorized analytical SQL and Parquet storage.
          </li>
          <li>
            <strong>FastAPI, Pydantic, Electron, React, Vite</strong> — MIT Licenses.
          </li>
          <li>
            <strong>Lucide React (lucide-react)</strong> — ISC License. Original vector workspace icons.
          </li>
        </ul>
      </section>
    </div>
  );
}
