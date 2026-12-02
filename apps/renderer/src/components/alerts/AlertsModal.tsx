import {
  Bell,
  Check,
  Edit3,
  Lock,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  AlertConditionType,
  AlertCreateRequest,
  AlertEventSchema,
  AlertPriceField,
  AlertRuleSchema,
  AlertSoundCue,
  AlertSourceKind,
  AlertTargetKind,
  AlertTriggerMode,
  AlertUpdateRequest,
  ChartIndicatorSchema,
  IndicatorDefinitionSchema,
  TradingSettingsSchema,
} from '@trading-astra/shared-types';
import type { AlertCreateDraft } from '../../alerts/types';
import { utcIsoToDisplayDateTimeInput, parseDisplayDateTimeToUtcIso } from '../../replay/replayDateUtils';
import { parseDecimal } from '../../trading/decimalMath';
import { playAlertSound } from '../../trading/soundEffects';
import { formatUtcInTimeZone } from '../../utils/timezone';

const COLOR_SWATCHES = ['#f59e0b', '#38bdf8', '#22c55e', '#ef4444', '#ec4899', '#a855f7'];

const CONDITION_OPTIONS: ReadonlyArray<{ value: AlertConditionType; label: string }> = [
  { value: 'cross_above', label: 'Crossing Up' },
  { value: 'cross_below', label: 'Crossing Down' },
  { value: 'crossing', label: 'Crossing (Any)' },
  { value: 'greater_than', label: 'Greater Than' },
  { value: 'less_than', label: 'Less Than' },
];

const PRICE_FIELD_OPTIONS: ReadonlyArray<{ value: AlertPriceField; label: string }> = [
  { value: 'close', label: 'Close' },
  { value: 'open', label: 'Open' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
  { value: 'hl2', label: 'HL2' },
  { value: 'hlc3', label: 'HLC3' },
  { value: 'ohlc4', label: 'OHLC4' },
];

interface AlertsModalProps {
  open: boolean;
  initialTab: 'create' | 'rules' | 'log';
  symbol: string;
  timeframe?: string;
  digits: number;
  displayTimezone: string;
  lastClosePrice: string | null;
  rules: readonly AlertRuleSchema[];
  events: readonly AlertEventSchema[];
  unacknowledgedCount: number;
  indicators: readonly ChartIndicatorSchema[];
  catalog: readonly IndicatorDefinitionSchema[];
  editingRuleId: string | null;
  createDraft: AlertCreateDraft | null;
  tradingSettings: TradingSettingsSchema;
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSelectEditRule: (ruleId: string | null) => void;
  onCreateRule: (
    payload: Omit<AlertCreateRequest, 'scope_type' | 'session_id' | 'symbol' | 'timeframe'> & {
      timeframe?: string;
    },
  ) => Promise<AlertRuleSchema | null>;
  onUpdateRule: (ruleId: string, patch: Partial<AlertUpdateRequest>) => Promise<AlertRuleSchema | null>;
  onToggleRule: (ruleId: string) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<boolean>;
  onAckAll: (clearAll?: boolean) => Promise<void>;
}

export function AlertsModal(props: AlertsModalProps) {
  if (!props.open) return null;
  const draftKey = props.createDraft
    ? `${props.createDraft.sourceKind}:${props.createDraft.condition}:${props.createDraft.threshold}`
    : 'none';
  const resetKey = `${props.initialTab}:${props.editingRuleId ?? 'new'}:${draftKey}`;
  return <AlertsModalContent key={resetKey} {...props} />;
}

function AlertsModalContent({
  initialTab,
  symbol,
  timeframe = 'current',
  digits,
  displayTimezone,
  lastClosePrice,
  rules,
  events,
  unacknowledgedCount,
  indicators,
  catalog,
  editingRuleId,
  createDraft,
  tradingSettings,
  readOnly,
  busy,
  error,
  onClose,
  onSelectEditRule,
  onCreateRule,
  onUpdateRule,
  onToggleRule,
  onDeleteRule,
  onAckAll,
}: AlertsModalProps) {
  const [tab, setTab] = useState<'create' | 'rules' | 'log'>(initialTab);
  const editingRule = useMemo(
    () => (editingRuleId ? rules.find((r) => r.id === editingRuleId) ?? null : null),
    [editingRuleId, rules],
  );

  const outputOptionsFor = useMemo(() => {
    const map = new Map<string, Array<{ key: string; label: string }>>();
    for (const inst of indicators) {
      const def = catalog.find((c) => c.indicator_type === inst.indicator_type);
      const outs = (def?.outputs_schema ?? []).map((o) => ({ key: o.key, label: o.label }));
      map.set(inst.id, outs);
    }
    return map;
  }, [indicators, catalog]);

  const firstInd = indicators[0];
  const firstOuts = firstInd ? outputOptionsFor.get(firstInd.id) ?? [] : [];
  const fallbackPrice = lastClosePrice ?? Number(0).toFixed(digits);

  const [sourceKind, setSourceKind] = useState<AlertSourceKind>(
    () => editingRule?.source_kind ?? createDraft?.sourceKind ?? 'price',
  );
  const [sourceField, setSourceField] = useState<AlertPriceField>(
    () => editingRule?.source_field ?? createDraft?.sourceField ?? 'close',
  );
  const [sourceIndId, setSourceIndId] = useState<string>(
    () => editingRule?.source_indicator_id ?? createDraft?.sourceIndicatorId ?? firstInd?.id ?? '',
  );
  const [sourceOutKey, setSourceOutKey] = useState<string>(
    () => editingRule?.source_output_key || createDraft?.sourceOutputKey || firstOuts[0]?.key || '',
  );
  const [condition, setCondition] = useState<AlertConditionType>(
    () => editingRule?.condition ?? createDraft?.condition ?? 'cross_above',
  );
  const [targetKind, setTargetKind] = useState<AlertTargetKind>(
    () => editingRule?.target_kind ?? createDraft?.targetKind ?? 'value',
  );
  const [threshold, setThreshold] = useState<string>(
    () => editingRule?.threshold ?? createDraft?.threshold ?? fallbackPrice,
  );
  const [targetIndId, setTargetIndId] = useState<string>(
    () => editingRule?.target_indicator_id ?? createDraft?.targetIndicatorId ?? firstInd?.id ?? '',
  );
  const [targetOutKey, setTargetOutKey] = useState<string>(
    () => editingRule?.target_output_key || createDraft?.targetOutputKey || firstOuts[0]?.key || '',
  );
  const [triggerMode, setTriggerMode] = useState<AlertTriggerMode>(
    () => editingRule?.trigger_mode ?? createDraft?.triggerMode ?? 'once_only',
  );
  const [hasExpiry, setHasExpiry] = useState<boolean>(() => Boolean(editingRule?.expires_at_utc));
  const [expiryInput, setExpiryInput] = useState<string>(() =>
    editingRule?.expires_at_utc
      ? utcIsoToDisplayDateTimeInput(editingRule.expires_at_utc, displayTimezone)
      : '',
  );
  const [ruleName, setRuleName] = useState<string>(() => editingRule?.name ?? '');
  const [message, setMessage] = useState<string>(
    () => editingRule?.message ?? createDraft?.message ?? '',
  );
  const [soundEnabled, setSoundEnabled] = useState<boolean>(
    () => editingRule?.sound_enabled ?? createDraft?.soundEnabled ?? true,
  );
  const [soundCue, setSoundCue] = useState<AlertSoundCue>(
    () => editingRule?.sound_cue ?? createDraft?.soundCue ?? 'alert_ping',
  );
  const [desktopNotif, setDesktopNotif] = useState<boolean>(
    () => editingRule?.desktop_notification ?? createDraft?.desktopNotification ?? true,
  );
  const [popupToast, setPopupToast] = useState<boolean>(
    () => editingRule?.popup_toast ?? createDraft?.popupToast ?? true,
  );
  const [color, setColor] = useState<string>(
    () => editingRule?.color || createDraft?.color || '#f59e0b',
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const resetForNewAlert = () => {
    setSourceKind('price');
    setSourceField('close');
    setSourceIndId(firstInd?.id ?? '');
    setSourceOutKey(firstOuts[0]?.key ?? '');
    setCondition('cross_above');
    setTargetKind('value');
    setThreshold(fallbackPrice);
    setTargetIndId(firstInd?.id ?? '');
    setTargetOutKey(firstOuts[0]?.key ?? '');
    setTriggerMode('once_only');
    setHasExpiry(false);
    setExpiryInput('');
    setRuleName('');
    setMessage('');
    setSoundEnabled(true);
    setSoundCue('alert_ping');
    setDesktopNotif(true);
    setPopupToast(true);
    setColor('#f59e0b');
    setLocalError(null);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const srcOutputs = outputOptionsFor.get(sourceIndId) ?? [];
  const tgtOutputs = outputOptionsFor.get(targetIndId) ?? [];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setLocalError(null);

    if (sourceKind === 'indicator' && !sourceIndId) {
      setLocalError('Add an indicator to the chart first or choose Price as source.');
      return;
    }
    if (targetKind === 'value' && parseDecimal(threshold) === null) {
      setLocalError('Enter a valid numeric threshold.');
      return;
    }
    if (targetKind === 'indicator' && !targetIndId) {
      setLocalError('Select a valid target indicator.');
      return;
    }

    let expiresUtc: string | null = null;
    if (hasExpiry) {
      const parsed = parseDisplayDateTimeToUtcIso(expiryInput, displayTimezone);
      if (!parsed.ok) {
        setLocalError(parsed.error);
        return;
      }
      expiresUtc = parsed.isoUtc;
    }

    if (editingRule) {
      const updated = await onUpdateRule(editingRule.id, {
        name: ruleName.trim() || undefined,
        source_kind: sourceKind,
        source_field: sourceField,
        source_indicator_id: sourceKind === 'indicator' ? sourceIndId : undefined,
        source_output_key: sourceKind === 'indicator' ? (sourceOutKey || srcOutputs[0]?.key || '') : '',
        condition,
        target_kind: targetKind,
        threshold: targetKind === 'value' ? threshold.trim() : '0',
        target_indicator_id: targetKind === 'indicator' ? targetIndId : undefined,
        target_output_key: targetKind === 'indicator' ? (targetOutKey || tgtOutputs[0]?.key || '') : '',
        trigger_mode: triggerMode,
        message: message.trim(),
        sound_enabled: soundEnabled,
        sound_cue: soundCue,
        desktop_notification: desktopNotif,
        popup_toast: popupToast,
        color,
        expires_at_utc: expiresUtc,
        clear_expiration: !hasExpiry,
        seed_price: lastClosePrice ?? undefined,
      });
      if (updated) {
        onSelectEditRule(null);
        setTab('rules');
      }
      return;
    }

    const created = await onCreateRule({
      name: ruleName.trim() || undefined,
      timeframe,
      source_kind: sourceKind,
      source_field: sourceField,
      source_indicator_id: sourceKind === 'indicator' ? sourceIndId : undefined,
      source_output_key: sourceKind === 'indicator' ? (sourceOutKey || srcOutputs[0]?.key || '') : '',
      condition,
      target_kind: targetKind,
      threshold: targetKind === 'value' ? threshold.trim() : '0',
      target_indicator_id: targetKind === 'indicator' ? targetIndId : undefined,
      target_output_key: targetKind === 'indicator' ? (targetOutKey || tgtOutputs[0]?.key || '') : '',
      trigger_mode: triggerMode,
      enabled: true,
      message: message.trim(),
      sound_enabled: soundEnabled,
      sound_cue: soundCue,
      desktop_notification: desktopNotif,
      popup_toast: popupToast,
      color,
      expires_at_utc: expiresUtc,
      seed_price: createDraft?.seedPrice ?? lastClosePrice ?? undefined,
    });
    if (created) {
      setTab('rules');
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Alerts"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-card-md alert-manager-modal">
        <div className="modal-header">
          <div className="modal-title-row">
            <Bell size={16} strokeWidth={1.8} aria-hidden="true" />
            <h2>Alerts — {symbol}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body alert-modal-body">
          {readOnly && (
            <div className="banner banner-warn">
              <Lock size={14} aria-hidden="true" />
              <span>Session is ended and read-only. Alerts cannot be created or edited.</span>
            </div>
          )}

          {(localError || error) && (
            <div className="banner banner-error" role="alert">
              {localError || error}
            </div>
          )}

          <div className="indicator-cat-tabs" role="tablist" aria-label="Alert modal tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'create'}
              className={`indicator-cat-tab ${tab === 'create' ? 'active' : ''}`}
              onClick={() => setTab('create')}
            >
              {editingRule ? 'Edit Alert' : 'Create Alert'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'rules'}
              className={`indicator-cat-tab ${tab === 'rules' ? 'active' : ''}`}
              onClick={() => {
                onSelectEditRule(null);
                setTab('rules');
              }}
            >
              Rules ({rules.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'log'}
              className={`indicator-cat-tab ${tab === 'log' ? 'active' : ''}`}
              onClick={() => setTab('log')}
            >
              Trigger Log ({events.length}
              {unacknowledgedCount > 0 ? ` · ${unacknowledgedCount} new` : ''})
            </button>
          </div>

          {tab === 'create' ? (
            <form className="form-stack alert-form-stack" onSubmit={(e) => void handleSubmit(e)}>
              <div className="alert-form-grid">
                <label className="field-label">
                  <span>Source</span>
                  <select
                    className="chart-select"
                    aria-label="Alert source type"
                    value={sourceKind}
                    disabled={readOnly}
                    onChange={(e) => {
                      const next = e.target.value as AlertSourceKind;
                      setSourceKind(next);
                      if (next === 'indicator' && !sourceIndId && indicators[0]) {
                        setSourceIndId(indicators[0].id);
                        const outs = outputOptionsFor.get(indicators[0].id) ?? [];
                        setSourceOutKey(outs[0]?.key ?? '');
                      }
                    }}
                  >
                    <option value="price">Price ({symbol})</option>
                    <option value="indicator" disabled={indicators.length === 0}>
                      Indicator {indicators.length === 0 ? '(None active)' : ''}
                    </option>
                  </select>
                </label>

                {sourceKind === 'price' ? (
                  <label className="field-label">
                    <span>Price Source</span>
                    <select
                      className="chart-select"
                      aria-label="Price source field"
                      value={sourceField}
                      disabled={readOnly}
                      onChange={(e) => setSourceField(e.target.value as AlertPriceField)}
                    >
                      {PRICE_FIELD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="field-label">
                    <span>Indicator</span>
                    <select
                      className="chart-select"
                      aria-label="Source indicator"
                      value={sourceIndId}
                      disabled={readOnly}
                      onChange={(e) => {
                        setSourceIndId(e.target.value);
                        const outs = outputOptionsFor.get(e.target.value) ?? [];
                        setSourceOutKey(outs[0]?.key ?? '');
                      }}
                    >
                      {indicators.map((inst) => (
                        <option key={inst.id} value={inst.id}>
                          {inst.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {sourceKind === 'indicator' && srcOutputs.length > 1 && (
                  <label className="field-label">
                    <span>Output Plot</span>
                    <select
                      className="chart-select"
                      aria-label="Source indicator output"
                      value={sourceOutKey}
                      disabled={readOnly}
                      onChange={(e) => setSourceOutKey(e.target.value)}
                    >
                      {srcOutputs.map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="field-label">
                  <span>Condition</span>
                  <select
                    className="chart-select"
                    aria-label="Alert condition"
                    value={condition}
                    disabled={readOnly}
                    onChange={(e) => setCondition(e.target.value as AlertConditionType)}
                  >
                    {CONDITION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field-label">
                  <span>Target</span>
                  <select
                    className="chart-select"
                    aria-label="Alert target type"
                    value={targetKind}
                    disabled={readOnly}
                    onChange={(e) => {
                      const next = e.target.value as AlertTargetKind;
                      setTargetKind(next);
                      if (next === 'indicator' && !targetIndId && indicators[0]) {
                        setTargetIndId(indicators[0].id);
                        const outs = outputOptionsFor.get(indicators[0].id) ?? [];
                        setTargetOutKey(outs[0]?.key ?? '');
                      }
                    }}
                  >
                    <option value="value">Value / Price</option>
                    <option value="indicator" disabled={indicators.length === 0}>
                      Indicator {indicators.length === 0 ? '(None active)' : ''}
                    </option>
                  </select>
                </label>

                {targetKind === 'value' ? (
                  <label className="field-label">
                    <span>Threshold Value</span>
                    <input
                      type="text"
                      className="text-input tabular"
                      aria-label="Alert threshold value"
                      value={threshold}
                      disabled={readOnly}
                      onChange={(e) => setThreshold(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="field-label">
                    <span>Target Indicator</span>
                    <select
                      className="chart-select"
                      aria-label="Target indicator"
                      value={targetIndId}
                      disabled={readOnly}
                      onChange={(e) => {
                        setTargetIndId(e.target.value);
                        const outs = outputOptionsFor.get(e.target.value) ?? [];
                        setTargetOutKey(outs[0]?.key ?? '');
                      }}
                    >
                      {indicators.map((inst) => (
                        <option key={inst.id} value={inst.id}>
                          {inst.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="field-label">
                  <span>Trigger Frequency</span>
                  <select
                    className="chart-select"
                    aria-label="Trigger frequency"
                    value={triggerMode}
                    disabled={readOnly}
                    onChange={(e) => setTriggerMode(e.target.value as AlertTriggerMode)}
                  >
                    <option value="once_only">Only Once</option>
                    <option value="once_per_bar">Once Per Bar</option>
                    <option value="once_per_bar_close">Once Per Bar Close</option>
                  </select>
                </label>

                <label className="field-label">
                  <span>Alert Name (Optional)</span>
                  <input
                    type="text"
                    className="text-input"
                    aria-label="Alert name"
                    placeholder="Auto-generated from condition"
                    value={ruleName}
                    disabled={readOnly}
                    onChange={(e) => setRuleName(e.target.value)}
                  />
                </label>
              </div>

              <label className="field-label">
                <span>Notification Message</span>
                <input
                  type="text"
                  className="text-input"
                  aria-label="Alert notification message"
                  placeholder="Optional message shown in popup & log"
                  value={message}
                  disabled={readOnly}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </label>

              <div className="alert-delivery-panel">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={popupToast}
                    disabled={readOnly}
                    onChange={(e) => setPopupToast(e.target.checked)}
                  />
                  <span>Show Popup Toast</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={desktopNotif}
                    disabled={readOnly}
                    onChange={(e) => setDesktopNotif(e.target.checked)}
                  />
                  <span>Desktop Notification</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={soundEnabled}
                    disabled={readOnly}
                    onChange={(e) => setSoundEnabled(e.target.checked)}
                  />
                  <span>Play Sound</span>
                </label>
                {soundEnabled && (
                  <div className="alert-cue-row">
                    <select
                      className="chart-select"
                      aria-label="Alert sound cue"
                      value={soundCue}
                      disabled={readOnly}
                      onChange={(e) => setSoundCue(e.target.value as AlertSoundCue)}
                    >
                      <option value="alert_ping">Ping</option>
                      <option value="alert_chime">Chime</option>
                      <option value="alert_urgent">Urgent</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={() => playAlertSound(soundCue, { ...tradingSettings, alert_sound_enabled: true }, true)}
                    >
                      <Volume2 size={13} aria-hidden="true" />
                      <span>Test</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="alert-extra-row">
                <div className="indicator-swatch-row">
                  {COLOR_SWATCHES.map((sw) => (
                    <button
                      key={sw}
                      type="button"
                      className={`indicator-swatch ${color === sw ? 'active' : ''}`}
                      style={{ backgroundColor: sw }}
                      aria-label={`Select alert color ${sw}`}
                      disabled={readOnly}
                      onClick={() => setColor(sw)}
                    />
                  ))}
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={hasExpiry}
                    disabled={readOnly}
                    onChange={(e) => setHasExpiry(e.target.checked)}
                  />
                  <span>Expiration ({displayTimezone})</span>
                </label>
                {hasExpiry && (
                  <input
                    type="text"
                    className="text-input tabular"
                    placeholder="DD-MM-YYYY HH:MM"
                    aria-label="Expiration date time"
                    value={expiryInput}
                    disabled={readOnly}
                    onChange={(e) => setExpiryInput(e.target.value)}
                  />
                )}
              </div>

              <div className="modal-footer">
                {editingRule && (
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() => {
                      onSelectEditRule(null);
                      setTab('rules');
                    }}
                  >
                    Cancel Edit
                  </button>
                )}
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={readOnly || busy}
                >
                  {editingRule ? 'Save Alert' : 'Create Alert'}
                </button>
              </div>
            </form>
          ) : tab === 'rules' ? (
            <div className="alert-list-view">
              <div className="alert-list-actions-top">
                <button
                  type="button"
                  className="btn btn-compact btn-primary"
                  disabled={readOnly}
                  onClick={() => {
                    onSelectEditRule(null);
                    resetForNewAlert();
                    setTab('create');
                  }}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>New Alert</span>
                </button>
              </div>
              {rules.length === 0 ? (
                <div className="indicator-empty-copy">
                  No alerts set on {symbol}. Right-click the chart or click New Alert to create one.
                </div>
              ) : (
                <div className="alert-rows-scroll">
                  {rules.map((r) => (
                    <div key={r.id} className={`alert-rule-row ${!r.enabled ? 'is-paused' : ''}`}>
                      <span
                        className="indicator-legend-dot"
                        style={{ backgroundColor: r.color || '#f59e0b' }}
                      />
                      <div className="alert-rule-meta">
                        <div className="alert-rule-name">{r.name}</div>
                        <div className="alert-rule-sub">
                          <span className="badge">{r.enabled ? 'Active' : r.triggered_count > 0 && r.trigger_mode === 'once_only' ? 'Triggered' : 'Paused'}</span>
                          <span>{r.trigger_mode.replace(/_/g, ' ')}</span>
                          <span>Fired {r.triggered_count}x</span>
                        </div>
                      </div>
                      <div className="alert-row-btns">
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={readOnly || busy}
                          onClick={() => void onToggleRule(r.id)}
                          aria-label={r.enabled ? `Pause ${r.name}` : `Enable ${r.name}`}
                          title={
                            r.enabled
                              ? 'Pause alert'
                              : r.triggered_count > 0 && r.trigger_mode === 'once_only'
                                ? 'Re-arm alert'
                                : 'Resume alert'
                          }
                        >
                          {r.enabled ? (
                            <Pause size={13} aria-hidden="true" />
                          ) : r.triggered_count > 0 && r.trigger_mode === 'once_only' ? (
                            <RotateCcw size={13} aria-hidden="true" />
                          ) : (
                            <Play size={13} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={readOnly}
                          onClick={() => {
                            onSelectEditRule(r.id);
                            setTab('create');
                          }}
                          aria-label={`Edit ${r.name}`}
                          title="Edit alert"
                        >
                          <Edit3 size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={readOnly || busy}
                          onClick={() => void onDeleteRule(r.id)}
                          aria-label={`Delete ${r.name}`}
                          title="Delete alert"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="alert-list-view">
              <div className="alert-list-actions-top">
                <button
                  type="button"
                  className="btn btn-compact"
                  disabled={readOnly || unacknowledgedCount === 0}
                  onClick={() => void onAckAll(false)}
                >
                  <Check size={13} aria-hidden="true" />
                  <span>Mark Read</span>
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  disabled={readOnly || events.length === 0}
                  onClick={() => void onAckAll(true)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Clear Log</span>
                </button>
              </div>
              {events.length === 0 ? (
                <div className="indicator-empty-copy">
                  No alerts have triggered yet for this symbol.
                </div>
              ) : (
                <div className="alert-rows-scroll">
                  {events.map((ev) => (
                    <div
                      key={ev.id}
                      className={`alert-rule-row ${!ev.acknowledged ? 'is-unread' : ''}`}
                    >
                      <div className="alert-rule-meta">
                        <div className="alert-rule-name">
                          {ev.rule_name} <span className="tabular">@ {ev.trigger_price}</span>
                        </div>
                        <div className="alert-rule-sub">
                          <span className="tabular">
                            Bar:{' '}
                            {formatUtcInTimeZone(ev.bar_time_utc, displayTimezone, {
                              includeSeconds: true,
                            })}
                          </span>
                          <span>{ev.message}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
