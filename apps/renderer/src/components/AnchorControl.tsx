import { useState } from 'react';
import type { DailyCandleAnchor, UpdateDailyCandleAnchorRequest } from '@trading-astra/shared-types';
import { ANCHOR_PRESETS, formatAnchorLabel } from '../chart/anchors';
import {
  COMMON_IANA_TIMEZONES,
  isValidIanaTimeZone,
  listAvailableTimeZones,
} from '../utils/timezone';

interface AnchorControlProps {
  value: DailyCandleAnchor;
  saving?: boolean;
  compact?: boolean;
  onChange: (payload: UpdateDailyCandleAnchorRequest) => Promise<void> | void;
}

export function AnchorControl({
  value,
  saving = false,
  compact = false,
  onChange,
}: AnchorControlProps) {
  const [customOpen, setCustomOpen] = useState(false);
  const [customTz, setCustomTz] = useState(value.tz);
  const [customTime, setCustomTime] = useState(value.time);
  const [error, setError] = useState<string | null>(null);

  const matchedPreset = ANCHOR_PRESETS.find(
    (p) => p.anchor.tz === value.tz && p.anchor.time === value.time,
  );
  const allZones = listAvailableTimeZones();

  const handleSelectMode = (selected: string) => {
    setError(null);
    if (selected === '__custom__') {
      setCustomTz(value.tz);
      setCustomTime(value.time);
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    void onChange({ preset: selected });
  };

  const handleApplyCustom = () => {
    if (!isValidIanaTimeZone(customTz)) {
      setError(`Invalid IANA timezone: ${customTz}`);
      return;
    }
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(customTime.trim())) {
      setError('Time must be 24h HH:MM (e.g. 17:00).');
      return;
    }
    setError(null);
    setCustomOpen(false);
    void onChange({ tz: customTz.trim(), time: customTime.trim() });
  };

  if (compact) {
    return (
      <div className="anchor-compact-wrap">
        <select
          aria-label="Daily candle anchor"
          className="chart-select"
          value={matchedPreset ? matchedPreset.name : '__custom__'}
          disabled={saving}
          onChange={(e) => handleSelectMode(e.target.value)}
          title={`Daily/Weekly/Monthly candle boundary (${value.tz} ${value.time})`}
        >
          {ANCHOR_PRESETS.map((p) => (
            <option key={p.name} value={p.name}>
              Anchor: {p.name}
            </option>
          ))}
          <option value="__custom__">
            {matchedPreset ? 'Custom anchor...' : `Custom: ${value.tz} ${value.time}`}
          </option>
        </select>

        {customOpen && (
          <div className="anchor-popover card" role="dialog" aria-label="Custom daily candle anchor">
            <div className="field-group">
              <label className="field-label" htmlFor="compact-anchor-tz">
                IANA Timezone
              </label>
              <select
                id="compact-anchor-tz"
                className="chart-select"
                value={customTz}
                onChange={(e) => setCustomTz(e.target.value)}
              >
                {(allZones.includes(customTz) ? allZones : [customTz, ...COMMON_IANA_TIMEZONES]).map(
                  (z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ),
                )}
              </select>
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="compact-anchor-time">
                Boundary Time (HH:MM)
              </label>
              <input
                id="compact-anchor-time"
                type="time"
                className="chart-input"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
              />
            </div>
            {error && <div className="muted-note val-down">{error}</div>}
            <div className="actions-row">
              <button type="button" className="btn btn-primary" onClick={handleApplyCustom}>
                Apply Anchor
              </button>
              <button type="button" className="btn" onClick={() => setCustomOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="stack-md">
      <div className="actions-row" style={{ flexWrap: 'wrap' }}>
        {ANCHOR_PRESETS.map((p) => {
          const isActive = matchedPreset?.name === p.name;
          return (
            <button
              key={p.name}
              type="button"
              className={`btn ${isActive ? 'btn-primary' : ''}`}
              disabled={saving}
              onClick={() => {
                setCustomOpen(false);
                setError(null);
                void onChange({ preset: p.name });
              }}
            >
              {p.name}
            </button>
          );
        })}
        <button
          type="button"
          className={`btn ${customOpen || !matchedPreset ? 'btn-primary' : ''}`}
          disabled={saving}
          onClick={() => {
            setCustomTz(value.tz);
            setCustomTime(value.time);
            setCustomOpen((v) => !v);
          }}
        >
          Custom...
        </button>
      </div>

      {(customOpen || !matchedPreset) && (
        <div className="form-grid" style={{ maxWidth: 520 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="settings-anchor-tz">
              Anchor IANA Timezone
            </label>
            <select
              id="settings-anchor-tz"
              className="chart-select"
              value={customTz}
              onChange={(e) => setCustomTz(e.target.value)}
            >
              {(allZones.includes(customTz) ? allZones : [customTz, ...COMMON_IANA_TIMEZONES]).map(
                (z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ),
              )}
            </select>
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="settings-anchor-time">
              Daily Rollover Time (24h HH:MM)
            </label>
            <div className="actions-row">
              <input
                id="settings-anchor-time"
                type="time"
                className="chart-input"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving}
                onClick={handleApplyCustom}
              >
                Save Custom Anchor
              </button>
            </div>
          </div>
        </div>
      )}

      {error && <div className="muted-note val-down">{error}</div>}
      <div className="muted-note">
        Active anchor: <strong className="mono">{formatAnchorLabel(value)}</strong> ({value.tz}{' '}
        {value.time}). Changing this setting invalidates cached D/W/M and anchor-aligned candles.
      </div>
    </div>
  );
}
