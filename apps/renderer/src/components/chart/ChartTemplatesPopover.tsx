import { Check, LayoutTemplate, Pencil, RotateCcw, Star, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  ChartTemplateColorsSchema,
  ChartTemplateLegendOptionsSchema,
  ChartTemplateSchema,
} from '@trading-astra/shared-types';
import { DEFAULT_CHART_COLORS, type ChartScaleMode } from '../../chart/types';

interface ChartTemplatesPopoverProps {
  templates: ChartTemplateSchema[];
  activeTemplateId: string | null;
  busy: boolean;
  readOnly: boolean;
  chartColors: ChartTemplateColorsSchema;
  chartLegend: ChartTemplateLegendOptionsSchema;
  scaleMode: ChartScaleMode;
  autoScale: boolean;
  invertScale: boolean;
  indicatorCount: number;
  onSaveTemplate: (name: string, isDefault: boolean) => Promise<void>;
  onApplyTemplate: (templateId: string) => Promise<void>;
  onRenameTemplate: (templateId: string, name: string) => Promise<void>;
  onSetDefaultTemplate: (templateId: string) => Promise<void>;
  onDeleteTemplate: (templateId: string) => Promise<void>;
  onUpdateColors: (next: ChartTemplateColorsSchema) => void;
  onUpdateLegend: (next: ChartTemplateLegendOptionsSchema) => void;
  onClose: () => void;
}

export function ChartTemplatesPopover({
  templates,
  activeTemplateId,
  busy,
  readOnly,
  chartColors,
  chartLegend,
  scaleMode,
  autoScale,
  invertScale,
  indicatorCount,
  onSaveTemplate,
  onApplyTemplate,
  onRenameTemplate,
  onSetDefaultTemplate,
  onDeleteTemplate,
  onUpdateColors,
  onUpdateLegend,
  onClose,
}: ChartTemplatesPopoverProps) {
  const [newName, setNewName] = useState('');
  const [newIsDefault, setNewIsDefault] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [showAppearanceCustomize, setShowAppearanceCustomize] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSaveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newName.trim();
    if (!cleaned) {
      setLocalError('Template name is required.');
      return;
    }
    setLocalError(null);
    try {
      await onSaveTemplate(cleaned, newIsDefault);
      setNewName('');
      setNewIsDefault(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to save template.');
    }
  };

  const handleRenameSubmit = async (templateId: string) => {
    const cleaned = renameDraft.trim();
    if (!cleaned) {
      setLocalError('Template name cannot be empty.');
      return;
    }
    setLocalError(null);
    try {
      await onRenameTemplate(templateId, cleaned);
      setRenamingId(null);
      setRenameDraft('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to rename template.');
    }
  };

  return (
    <div
      className="tb-popover tb-templates-popover"
      role="dialog"
      aria-label="Chart templates"
      data-testid="chart-templates-popover"
    >
      <div className="popover-header">
        <span className="popover-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <LayoutTemplate size={13} strokeWidth={1.75} aria-hidden="true" />
          Chart Templates
        </span>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close chart templates"
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="popover-info-note">
        Saves appearance only: {indicatorCount} indicator{indicatorCount === 1 ? '' : 's'},{' '}
        {scaleMode.toUpperCase()} scale{autoScale ? ' (Auto)' : ''}
        {invertScale ? ' · Inverted' : ''}, colors &amp; legends. Never includes drawings or trades.
      </div>

      {readOnly && (
        <div className="popover-info-note" role="status">
          Session is ended (read-only): you can save its layout as a template, but applying templates is disabled.
        </div>
      )}

      {localError && (
        <div className="popover-error-note" role="alert">
          {localError}
        </div>
      )}

      <form className="tpl-save-form" onSubmit={(e) => void handleSaveSubmit(e)}>
        <div className="tpl-save-row">
          <input
            type="text"
            className="text-input text-input-compact"
            placeholder="New template name (e.g. Clean EMA)"
            aria-label="Chart template name"
            value={newName}
            onChange={(e) => {
              setNewName(e.target.value);
              setLocalError(null);
            }}
            disabled={busy}
          />
          <button
            type="submit"
            className="btn btn-primary btn-compact"
            disabled={busy || !newName.trim()}
          >
            Save
          </button>
        </div>
        <label className="overlay-check-row" style={{ marginTop: 4 }}>
          <input
            type="checkbox"
            checked={newIsDefault}
            onChange={(e) => setNewIsDefault(e.target.checked)}
            disabled={busy}
          />
          <span>Set as default for new charts &amp; sessions</span>
        </label>
      </form>

      <div className="tpl-list" role="list" aria-label="Saved chart templates">
        {templates.length === 0 ? (
          <div className="muted-note" style={{ padding: '6px 2px', fontSize: 12 }}>
            No saved chart templates yet. Save the current chart setup above.
          </div>
        ) : (
          templates.map((tpl) => {
            const isActive = tpl.id === activeTemplateId;
            const isRenaming = renamingId === tpl.id;
            return (
              <div
                key={tpl.id}
                role="listitem"
                className={`tpl-row ${isActive ? 'is-active' : ''}`}
                data-testid={`chart-template-row-${tpl.id}`}
              >
                {isRenaming ? (
                  <div className="tpl-rename-row">
                    <input
                      type="text"
                      className="text-input text-input-compact"
                      aria-label={`Rename ${tpl.name}`}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleRenameSubmit(tpl.id);
                        } else if (e.key === 'Escape') {
                          setRenamingId(null);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Confirm rename ${tpl.name}`}
                      disabled={busy}
                      onClick={() => void handleRenameSubmit(tpl.id)}
                    >
                      <Check size={13} strokeWidth={2} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Cancel rename"
                      onClick={() => setRenamingId(null)}
                    >
                      <X size={13} strokeWidth={2} aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="tpl-apply-btn"
                      disabled={busy || readOnly}
                      title={
                        readOnly
                          ? 'Cannot apply templates to an ended read-only session'
                          : `Apply template "${tpl.name}" (${(tpl.config.indicators ?? []).length} indicators, ${tpl.config.scale_mode} scale)`
                      }
                      onClick={() => {
                        setLocalError(null);
                        void onApplyTemplate(tpl.id).catch((err: unknown) =>
                          setLocalError(
                            err instanceof Error ? err.message : 'Failed to apply template.',
                          ),
                        );
                      }}
                    >
                      <span className="tpl-name">{tpl.name}</span>
                      <span className="tpl-meta">
                        {(tpl.config.indicators ?? []).length} ind · {tpl.config.scale_mode}
                      </span>
                    </button>
                    <div className="tpl-actions">
                      <button
                        type="button"
                        className={`icon-btn ${tpl.is_default ? 'tpl-default-active' : ''}`}
                        aria-label={
                          tpl.is_default ? `${tpl.name} is default` : `Set ${tpl.name} as default`
                        }
                        aria-pressed={tpl.is_default}
                        title={tpl.is_default ? 'Default chart template' : 'Set as default'}
                        disabled={busy}
                        onClick={() => void onSetDefaultTemplate(tpl.id)}
                      >
                        <Star
                          size={13}
                          strokeWidth={1.75}
                          fill={tpl.is_default ? 'currentColor' : 'none'}
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Rename template ${tpl.name}`}
                        title="Rename template"
                        disabled={busy}
                        onClick={() => {
                          setRenamingId(tpl.id);
                          setRenameDraft(tpl.name);
                          setLocalError(null);
                        }}
                      >
                        <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn tpl-delete-btn"
                        aria-label={`Delete template ${tpl.name}`}
                        title="Delete template"
                        disabled={busy}
                        onClick={() => void onDeleteTemplate(tpl.id)}
                      >
                        <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="settings-menu-section" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6 }}>
        <button
          type="button"
          className="btn btn-compact"
          style={{ width: '100%', justifyContent: 'space-between' }}
          aria-expanded={showAppearanceCustomize}
          onClick={() => setShowAppearanceCustomize((p) => !p)}
        >
          <span>Customize Colors &amp; Legends</span>
          <span>{showAppearanceCustomize ? '−' : '+'}</span>
        </button>

        {showAppearanceCustomize && (
          <div className="tpl-customize-box">
            <div className="tpl-color-grid">
              <label className="tpl-color-item">
                <span>Bull candle</span>
                <input
                  type="color"
                  aria-label="Bull candle color"
                  value={chartColors.up_color ?? '#22c55e'}
                  onChange={(e) =>
                    onUpdateColors({
                      ...chartColors,
                      up_color: e.target.value,
                      wick_up_color: e.target.value,
                      border_up_color: e.target.value,
                    })
                  }
                />
              </label>
              <label className="tpl-color-item">
                <span>Bear candle</span>
                <input
                  type="color"
                  aria-label="Bear candle color"
                  value={chartColors.down_color ?? '#ef4444'}
                  onChange={(e) =>
                    onUpdateColors({
                      ...chartColors,
                      down_color: e.target.value,
                      wick_down_color: e.target.value,
                      border_down_color: e.target.value,
                    })
                  }
                />
              </label>
              <label className="tpl-color-item">
                <span>Background</span>
                <input
                  type="color"
                  aria-label="Chart background color"
                  value={chartColors.background_color ?? '#0e131b'}
                  onChange={(e) =>
                    onUpdateColors({
                      ...chartColors,
                      background_color: e.target.value,
                    })
                  }
                />
              </label>
              <label className="tpl-color-item">
                <span>Grid</span>
                <input
                  type="color"
                  aria-label="Chart grid color"
                  value={chartColors.grid_color ?? '#2d3b50'}
                  onChange={(e) =>
                    onUpdateColors({
                      ...chartColors,
                      grid_color: e.target.value,
                    })
                  }
                />
              </label>
            </div>
            <div className="overlay-settings-stack" style={{ marginTop: 6 }}>
              <label className="overlay-check-row">
                <input
                  type="checkbox"
                  checked={chartLegend.show_ohlc_legend ?? true}
                  onChange={(e) =>
                    onUpdateLegend({
                      ...chartLegend,
                      show_ohlc_legend: e.target.checked,
                    })
                  }
                />
                <span>Show OHLC legend</span>
              </label>
              <label className="overlay-check-row">
                <input
                  type="checkbox"
                  checked={chartLegend.show_indicator_legend ?? true}
                  onChange={(e) =>
                    onUpdateLegend({
                      ...chartLegend,
                      show_indicator_legend: e.target.checked,
                    })
                  }
                />
                <span>Show indicator legends</span>
              </label>
            </div>
            <button
              type="button"
              className="btn btn-compact"
              style={{ marginTop: 6 }}
              onClick={() => onUpdateColors({ ...DEFAULT_CHART_COLORS })}
            >
              <RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>Reset Theme Colors</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
