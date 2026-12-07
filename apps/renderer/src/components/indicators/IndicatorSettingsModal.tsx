import { useEffect, useState, type FormEvent } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import type {
  ChartIndicatorSchema,
  IndicatorDefinitionSchema,
  IndicatorParamSpec,
  IndicatorUpdateRequest,
} from '../../indicators/types';

interface IndicatorSettingsModalProps {
  instance: ChartIndicatorSchema | null;
  definition: IndicatorDefinitionSchema | null;
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (indicatorId: string, patch: IndicatorUpdateRequest) => Promise<void>;
  onResetToDefaults: (indicatorId: string) => Promise<ChartIndicatorSchema | null>;
}

const COLOR_PRESETS = [
  '#a855f7',
  '#f59e0b',
  '#ec4899',
  '#22c55e',
  '#ef4444',
  '#38bdf8',
  '#f1eff7',
];

function IndicatorSettingsForm({
  instance,
  definition,
  readOnly,
  busy,
  error,
  onClose,
  onSave,
  onResetToDefaults,
}: {
  instance: ChartIndicatorSchema;
  definition: IndicatorDefinitionSchema;
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (indicatorId: string, patch: IndicatorUpdateRequest) => Promise<void>;
  onResetToDefaults: (indicatorId: string) => Promise<ChartIndicatorSchema | null>;
}) {
  const [tab, setTab] = useState<'inputs' | 'style'>('inputs');
  const [paramsDraft, setParamsDraft] = useState<Record<string, unknown>>(() => ({
    ...instance.params,
  }));
  const [stylesDraft, setStylesDraft] = useState<Record<string, unknown>>(() => ({
    ...instance.styles,
  }));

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

  const schema = definition.params_schema ?? [];
  const inputSpecs = schema.filter((s) => s.group !== 'style');
  const styleSpecs = schema.filter((s) => s.group === 'style');
  const activeSpecs = tab === 'inputs' ? inputSpecs : styleSpecs;

  const setFieldValue = (spec: IndicatorParamSpec, value: unknown) => {
    if (spec.group === 'style') {
      setStylesDraft((prev) => ({ ...prev, [spec.name]: value }));
    } else {
      setParamsDraft((prev) => ({ ...prev, [spec.name]: value }));
    }
  };

  const getFieldValue = (spec: IndicatorParamSpec): unknown => {
    const bag = spec.group === 'style' ? stylesDraft : paramsDraft;
    return bag[spec.name] !== undefined ? bag[spec.name] : spec.default;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    await onSave(instance.id, {
      params: paramsDraft,
      styles: stylesDraft,
    });
    onClose();
  };

  const handleReset = async () => {
    if (readOnly) return;
    const updated = await onResetToDefaults(instance.id);
    if (updated) {
      setParamsDraft({ ...updated.params });
      setStylesDraft({ ...updated.styles });
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Indicator Settings: ${instance.name}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-card-sm indicator-settings-modal">
        <div className="modal-header">
          <div className="modal-title-row">
            <SlidersHorizontal size={15} aria-hidden="true" />
            <h2>{instance.name} Settings</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="modal-body form-stack">
          {error && <div className="banner banner-error">{error}</div>}

          <div className="indicator-settings-tabs" role="tablist" aria-label="Settings sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'inputs'}
              className={`indicator-cat-tab ${tab === 'inputs' ? 'active' : ''}`}
              onClick={() => setTab('inputs')}
            >
              Inputs
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'style'}
              className={`indicator-cat-tab ${tab === 'style' ? 'active' : ''}`}
              onClick={() => setTab('style')}
            >
              Style
            </button>
          </div>

          <div className="indicator-params-grid">
            {activeSpecs.map((spec) => {
              const rawVal = getFieldValue(spec);

              if (spec.kind === 'bool') {
                return (
                  <label key={spec.name} className="checkbox-row indicator-param-checkbox">
                    <input
                      type="checkbox"
                      checked={Boolean(rawVal)}
                      disabled={readOnly || busy}
                      onChange={(e) => setFieldValue(spec, e.target.checked)}
                    />
                    <span>{spec.label}</span>
                  </label>
                );
              }

              if (spec.kind === 'source') {
                const options =
                  spec.options && spec.options.length > 0
                    ? spec.options
                    : ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'];
                return (
                  <label key={spec.name} className="field-label">
                    <span>{spec.label}</span>
                    <select
                      className="select-input"
                      value={String(rawVal ?? spec.default ?? 'close')}
                      disabled={readOnly || busy}
                      onChange={(e) => setFieldValue(spec, e.target.value)}
                    >
                      {options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              }

              if (spec.kind === 'color') {
                const hexVal = String(rawVal ?? spec.default ?? '#a855f7');
                return (
                  <div key={spec.name} className="field-label">
                    <span>{spec.label}</span>
                    <div className="indicator-color-row">
                      <input
                        type="color"
                        className="indicator-color-picker"
                        value={hexVal}
                        disabled={readOnly || busy}
                        onChange={(e) => setFieldValue(spec, e.target.value)}
                        aria-label={spec.label}
                      />
                      <div className="indicator-color-swatches">
                        {COLOR_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            className={`indicator-color-swatch ${
                              hexVal.toLowerCase() === preset ? 'active' : ''
                            }`}
                            style={{ backgroundColor: preset }}
                            disabled={readOnly || busy}
                            onClick={() => setFieldValue(spec, preset)}
                            aria-label={`Select color ${preset}`}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                );
              }

              const numVal =
                typeof rawVal === 'number' && Number.isFinite(rawVal)
                  ? rawVal
                  : Number(spec.default ?? 0);
              return (
                <label key={spec.name} className="field-label">
                  <span>{spec.label}</span>
                  <input
                    type="number"
                    className="text-input"
                    value={Number.isFinite(numVal) ? numVal : 0}
                    min={spec.min_val ?? undefined}
                    max={spec.max_val ?? undefined}
                    step={spec.step ?? (spec.kind === 'int' ? 1 : 0.05)}
                    disabled={readOnly || busy}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      if (Number.isFinite(next)) {
                        setFieldValue(spec, spec.kind === 'int' ? Math.round(next) : next);
                      }
                    }}
                  />
                </label>
              );
            })}
          </div>

          <div className="modal-footer indicator-settings-footer">
            <button
              type="button"
              className="btn btn-compact"
              disabled={readOnly || busy}
              onClick={() => void handleReset()}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset Defaults</span>
            </button>
            <div className="indicator-footer-right">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={readOnly || busy}>
                {busy ? 'Saving...' : 'Apply'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export function IndicatorSettingsModal({
  instance,
  definition,
  readOnly,
  busy,
  error,
  onClose,
  onSave,
  onResetToDefaults,
}: IndicatorSettingsModalProps) {
  if (!instance || !definition) return null;
  return (
    <IndicatorSettingsForm
      key={`${instance.id}:${instance.updated_at_utc}`}
      instance={instance}
      definition={definition}
      readOnly={readOnly}
      busy={busy}
      error={error}
      onClose={onClose}
      onSave={onSave}
      onResetToDefaults={onResetToDefaults}
    />
  );
}
