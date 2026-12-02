import {
  ArrowDownToLine,
  ArrowUpToLine,
  BookmarkCheck,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Lock,
  PaintBucket,
  SlidersHorizontal,
  Trash2,
  Type,
  Unlock,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { ChartDrawingSchema, DrawingToolType, Timeframe } from '@trading-astra/shared-types';
import { ALL_TIMEFRAMES } from '../../chart/types';
import { normalizeDrawingProps } from '../../drawings/drawingMath';
import {
  DRAWING_COLOR_PALETTE,
  DRAWING_TOOL_META,
  type DrawingDashStyle,
  type DrawingProps,
  type FibLevelConfig,
} from '../../drawings/types';

type OpenToolbarPopover = 'fib' | 'fill' | 'tf' | null;

interface DrawingFloatingToolbarProps {
  selectedDrawings: readonly ChartDrawingSchema[];
  readOnly: boolean;
  onUpdateProps: (patch: Partial<DrawingProps>) => void;
  onSetVisibleTimeframes: (tfs: Timeframe[]) => void;
  onSaveAsDefault: (toolType: DrawingToolType, props: DrawingProps) => Promise<void>;
  onToggleLock: () => void;
  onToggleHide: () => void;
  onClone: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onDelete: () => void;
  onOpenTextModal: (drawing: ChartDrawingSchema) => void;
}

export function DrawingFloatingToolbar({
  selectedDrawings,
  readOnly,
  onUpdateProps,
  onSetVisibleTimeframes,
  onSaveAsDefault,
  onToggleLock,
  onToggleHide,
  onClone,
  onBringToFront,
  onSendToBack,
  onDelete,
  onOpenTextModal,
}: DrawingFloatingToolbarProps) {
  const [openPopover, setOpenPopover] = useState<OpenToolbarPopover>(null);
  const [newRatioInput, setNewRatioInput] = useState('');
  const [savingDefault, setSavingDefault] = useState(false);

  if (selectedDrawings.length === 0 || readOnly) return null;

  const primary = selectedDrawings[0];
  if (!primary) return null;

  const meta = DRAWING_TOOL_META[primary.tool_type];
  const props = normalizeDrawingProps(primary.tool_type, primary.props);
  const allLocked = selectedDrawings.every((d) => d.locked);
  const allHidden = selectedDrawings.every((d) => d.hidden);
  const isSingle = selectedDrawings.length === 1;
  const hasFill = selectedDrawings.some((d) => DRAWING_TOOL_META[d.tool_type].hasFill);
  const hasExtend = selectedDrawings.some((d) => DRAWING_TOOL_META[d.tool_type].hasExtend);
  const isFib = isSingle && meta.hasFibLevels;
  const isText = isSingle && meta.hasText;

  const titleLabel = isSingle
    ? primary.name || meta.label
    : `${selectedDrawings.length} objects`;

  const updateFibLevel = (idx: number, patch: Partial<FibLevelConfig>) => {
    const next = props.fibLevels.map((lvl, i) => (i === idx ? { ...lvl, ...patch } : lvl));
    onUpdateProps({ fibLevels: next });
  };

  const removeFibLevel = (idx: number) => {
    if (props.fibLevels.length <= 1) return;
    onUpdateProps({ fibLevels: props.fibLevels.filter((_, i) => i !== idx) });
  };

  const handleAddFibRatio = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newRatioInput.trim();
    if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return;
    if (props.fibLevels.some((l) => l.ratio === cleaned)) {
      setNewRatioInput('');
      return;
    }
    onUpdateProps({
      fibLevels: [...props.fibLevels, { ratio: cleaned, color: props.color, enabled: true }],
    });
    setNewRatioInput('');
  };

  const toggleTimeframe = (tf: Timeframe) => {
    const current = primary.visible_timeframes ?? [];
    if (current.length === 0) {
      // Currently visible on all -> switch to all EXCEPT clicked timeframe
      onSetVisibleTimeframes(ALL_TIMEFRAMES.filter((item) => item !== tf));
      return;
    }
    const next = current.includes(tf) ? current.filter((item) => item !== tf) : [...current, tf];
    onSetVisibleTimeframes(next.length === ALL_TIMEFRAMES.length ? [] : next);
  };

  return (
    <div
      className="drawing-floating-toolbar"
      data-testid="drawing-floating-toolbar"
      role="toolbar"
      aria-label="Selected drawing styling toolbar"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="drawing-tb-title" title={titleLabel}>
        {titleLabel}
      </span>

      <div className="drawing-tb-sep" aria-hidden="true" />

      {/* Primary Stroke Color */}
      <label className="drawing-tb-color-wrap" title="Stroke color">
        <input
          type="color"
          aria-label="Drawing stroke color"
          className="drawing-color-input"
          value={props.color}
          disabled={allLocked}
          onChange={(e) => onUpdateProps({ color: e.target.value })}
        />
        <span className="drawing-color-swatch" style={{ backgroundColor: props.color }} />
      </label>

      {/* Preset swatches */}
      <div className="drawing-tb-swatches" role="group" aria-label="Quick colors">
        {DRAWING_COLOR_PALETTE.slice(0, 6).map((hex) => (
          <button
            key={hex}
            type="button"
            className={`drawing-swatch-dot ${props.color.toLowerCase() === hex ? 'active' : ''}`}
            style={{ backgroundColor: hex }}
            disabled={allLocked}
            aria-label={`Set color ${hex}`}
            onClick={() => onUpdateProps({ color: hex })}
          />
        ))}
      </div>

      {/* Stroke Width */}
      <select
        aria-label="Stroke width"
        className="drawing-tb-select"
        value={String(props.width)}
        disabled={allLocked}
        onChange={(e) => onUpdateProps({ width: Number(e.target.value) })}
      >
        {[1, 2, 3, 4].map((w) => (
          <option key={w} value={w}>
            {w}px
          </option>
        ))}
      </select>

      {/* Dash Style */}
      <select
        aria-label="Line style"
        className="drawing-tb-select"
        value={props.dash}
        disabled={allLocked}
        onChange={(e) => onUpdateProps({ dash: e.target.value as DrawingDashStyle })}
      >
        <option value="solid">Solid</option>
        <option value="dashed">Dash</option>
        <option value="dotted">Dot</option>
      </select>

      {/* Stroke Opacity */}
      <label className="drawing-tb-opacity" title="Stroke opacity">
        <span>{Math.round(props.opacity * 100)}%</span>
        <input
          type="range"
          min={20}
          max={100}
          step={10}
          aria-label="Stroke opacity"
          value={Math.round(props.opacity * 100)}
          disabled={allLocked}
          onChange={(e) => onUpdateProps({ opacity: Number(e.target.value) / 100 })}
        />
      </label>

      {/* Fill color/opacity popover */}
      {hasFill && (
        <div className="popover-anchor">
          <button
            type="button"
            className={`icon-btn ${openPopover === 'fill' ? 'active' : ''}`}
            aria-label="Fill color and opacity"
            title="Fill color & opacity"
            disabled={allLocked}
            onClick={() => setOpenPopover((p) => (p === 'fill' ? null : 'fill'))}
          >
            <PaintBucket size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {openPopover === 'fill' && (
            <div className="tb-popover drawing-sub-popover" role="dialog" aria-label="Fill settings">
              <div className="popover-header">
                <span className="popover-title">Fill &amp; Background</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close fill popover"
                  onClick={() => setOpenPopover(null)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
              <label className="drawing-pop-row">
                <span>Fill color</span>
                <input
                  type="color"
                  aria-label="Fill color"
                  value={props.fillColor}
                  onChange={(e) => onUpdateProps({ fillColor: e.target.value })}
                />
              </label>
              <label className="drawing-pop-row">
                <span>Fill opacity ({Math.round(props.fillOpacity * 100)}%)</span>
                <input
                  type="range"
                  min={0}
                  max={80}
                  step={5}
                  aria-label="Fill opacity"
                  value={Math.round(props.fillOpacity * 100)}
                  onChange={(e) => onUpdateProps({ fillOpacity: Number(e.target.value) / 100 })}
                />
              </label>
            </div>
          )}
        </div>
      )}

      {/* Text edit + font size */}
      {isText && (
        <>
          <button
            type="button"
            className="btn btn-compact"
            data-testid="drawing-edit-text-btn"
            disabled={allLocked}
            onClick={() => onOpenTextModal(primary)}
          >
            <Type size={13} aria-hidden="true" />
            <span>Edit Text</span>
          </button>
          <select
            aria-label="Text font size"
            className="drawing-tb-select"
            value={String(props.fontSize)}
            disabled={allLocked}
            onChange={(e) => onUpdateProps({ fontSize: Number(e.target.value) })}
          >
            {[11, 13, 15, 18, 22].map((sz) => (
              <option key={sz} value={sz}>
                {sz}px
              </option>
            ))}
          </select>
        </>
      )}

      {/* Extend Left / Right toggles */}
      {hasExtend && !isFib && (
        <>
          <button
            type="button"
            className={`btn btn-compact ${props.extendLeft ? 'btn-active' : ''}`}
            disabled={allLocked}
            title="Extend left"
            onClick={() => onUpdateProps({ extendLeft: !props.extendLeft })}
          >
            Ext L
          </button>
          <button
            type="button"
            className={`btn btn-compact ${props.extendRight ? 'btn-active' : ''}`}
            disabled={allLocked}
            title="Extend right"
            onClick={() => onUpdateProps({ extendRight: !props.extendRight })}
          >
            Ext R
          </button>
        </>
      )}

      {/* Fib Levels & Options Popover */}
      {isFib && (
        <div className="popover-anchor">
          <button
            type="button"
            className={`btn btn-compact ${openPopover === 'fib' ? 'btn-active' : ''}`}
            data-testid="drawing-fib-levels-btn"
            disabled={allLocked}
            onClick={() => setOpenPopover((p) => (p === 'fib' ? null : 'fib'))}
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            <span>Levels</span>
          </button>
          {openPopover === 'fib' && (
            <div
              className="tb-popover drawing-fib-popover"
              data-testid="drawing-fib-popover"
              role="dialog"
              aria-label="Fibonacci levels configuration"
            >
              <div className="popover-header">
                <span className="popover-title">Fibonacci Settings</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close fib settings"
                  onClick={() => setOpenPopover(null)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="drawing-fib-flags">
                <label className="overlay-check-row">
                  <input
                    type="checkbox"
                    checked={props.extendLeft}
                    onChange={(e) => onUpdateProps({ extendLeft: e.target.checked })}
                  />
                  <span>Extend left</span>
                </label>
                <label className="overlay-check-row">
                  <input
                    type="checkbox"
                    checked={props.extendRight}
                    onChange={(e) => onUpdateProps({ extendRight: e.target.checked })}
                  />
                  <span>Extend right</span>
                </label>
                <label className="overlay-check-row">
                  <input
                    type="checkbox"
                    checked={props.showPriceLabels}
                    onChange={(e) => onUpdateProps({ showPriceLabels: e.target.checked })}
                  />
                  <span>Price labels</span>
                </label>
                <label className="overlay-check-row">
                  <input
                    type="checkbox"
                    checked={props.showPercentLabels}
                    onChange={(e) => onUpdateProps({ showPercentLabels: e.target.checked })}
                  />
                  <span>Percent labels</span>
                </label>
              </div>
              <div className="drawing-fib-levels-list">
                {props.fibLevels.map((lvl, idx) => (
                  <div key={`${lvl.ratio}-${idx}`} className="drawing-fib-level-row">
                    <input
                      type="checkbox"
                      aria-label={`Enable fib level ${lvl.ratio}`}
                      checked={lvl.enabled}
                      onChange={(e) => updateFibLevel(idx, { enabled: e.target.checked })}
                    />
                    <input
                      type="text"
                      className="text-input drawing-fib-ratio-input tabular"
                      aria-label={`Fib ratio ${idx + 1}`}
                      value={lvl.ratio}
                      onChange={(e) => updateFibLevel(idx, { ratio: e.target.value })}
                    />
                    <input
                      type="color"
                      aria-label={`Fib color ${lvl.ratio}`}
                      value={lvl.color}
                      onChange={(e) => updateFibLevel(idx, { color: e.target.value })}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove fib level ${lvl.ratio}`}
                      onClick={() => removeFibLevel(idx)}
                      disabled={props.fibLevels.length <= 1}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <form className="drawing-fib-add-form" onSubmit={handleAddFibRatio}>
                <input
                  type="text"
                  className="text-input"
                  placeholder="Add ratio e.g. 0.886"
                  value={newRatioInput}
                  onChange={(e) => setNewRatioInput(e.target.value)}
                />
                <button type="submit" className="btn btn-compact">
                  Add
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* Timeframe Visibility */}
      <div className="popover-anchor">
        <button
          type="button"
          className={`icon-btn ${
            openPopover === 'tf' || (primary.visible_timeframes ?? []).length > 0 ? 'active' : ''
          }`}
          aria-label="Timeframe visibility"
          title="Visible timeframes (default: all)"
          disabled={allLocked}
          onClick={() => setOpenPopover((p) => (p === 'tf' ? null : 'tf'))}
        >
          <Clock size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {openPopover === 'tf' && (
          <div className="tb-popover drawing-sub-popover" role="dialog" aria-label="Visible timeframes">
            <div className="popover-header">
              <span className="popover-title">Visible Timeframes</span>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => onSetVisibleTimeframes([])}
              >
                All
              </button>
            </div>
            <div className="drawing-tf-grid">
              {ALL_TIMEFRAMES.map((tf) => {
                const visibleTfs = primary.visible_timeframes ?? [];
                const checked = visibleTfs.length === 0 || visibleTfs.includes(tf);
                return (
                  <label key={tf} className="overlay-check-row">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTimeframe(tf)}
                    />
                    <span>{tf}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="drawing-tb-sep" aria-hidden="true" />

      {isSingle && (
        <button
          type="button"
          className="icon-btn"
          data-testid="drawing-save-default-btn"
          title={`Save current style as default for ${meta.label}`}
          aria-label="Save as default style"
          disabled={savingDefault}
          onClick={() => {
            setSavingDefault(true);
            void onSaveAsDefault(primary.tool_type, props).finally(() => setSavingDefault(false));
          }}
        >
          <BookmarkCheck size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}

      <button
        type="button"
        className={`icon-btn ${allLocked ? 'active' : ''}`}
        data-testid="drawing-tb-lock"
        aria-label={allLocked ? 'Unlock selected' : 'Lock selected'}
        title={allLocked ? 'Unlock selected' : 'Lock selected'}
        onClick={onToggleLock}
      >
        {allLocked ? (
          <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Unlock size={14} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        className={`icon-btn ${allHidden ? 'active' : ''}`}
        data-testid="drawing-tb-hide"
        aria-label={allHidden ? 'Show selected' : 'Hide selected'}
        title={allHidden ? 'Show selected' : 'Hide selected'}
        onClick={onToggleHide}
      >
        {allHidden ? (
          <EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Eye size={14} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        className="icon-btn"
        data-testid="drawing-tb-clone"
        aria-label="Clone selected"
        title="Clone selected (Ctrl+C / Ctrl+V)"
        onClick={onClone}
      >
        <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="icon-btn"
        data-testid="drawing-tb-front"
        aria-label="Bring to front"
        title="Bring to front"
        onClick={onBringToFront}
      >
        <ArrowUpToLine size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="icon-btn"
        data-testid="drawing-tb-back"
        aria-label="Send to back"
        title="Send to back"
        onClick={onSendToBack}
      >
        <ArrowDownToLine size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="icon-btn icon-btn-danger"
        data-testid="drawing-tb-delete"
        aria-label="Delete selected drawing"
        title="Delete selected (Del)"
        onClick={onDelete}
      >
        <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
