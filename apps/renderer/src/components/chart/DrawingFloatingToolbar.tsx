import {
  ArrowDownToLine,
  ArrowUpToLine,
  BookmarkCheck,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Lock,
  MoreHorizontal,
  PaintBucket,
  PenLine,
  SlidersHorizontal,
  Trash2,
  Type,
  Unlock,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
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

type OpenToolbarPopover = 'color' | 'fill' | 'fib' | 'more' | null;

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
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const barRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(
    null,
  );

  // Close open sub-popover cleanly when clicking outside toolbar or pressing Escape
  useEffect(() => {
    if (!openPopover) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openPopover]);

  // Smooth window-level toolbar dragging from grip handle
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const ds = dragStartRef.current;
      if (!ds) return;
      const dx = e.clientX - ds.ptrX;
      const dy = e.clientY - ds.ptrY;
      setDragOffset({
        x: Math.max(-420, Math.min(260, ds.origX + dx)),
        y: Math.max(-8, Math.min(360, ds.origY + dy)),
      });
    };
    const onUp = () => {
      dragStartRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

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
      onSetVisibleTimeframes(ALL_TIMEFRAMES.filter((item) => item !== tf));
      return;
    }
    const next = current.includes(tf) ? current.filter((item) => item !== tf) : [...current, tf];
    onSetVisibleTimeframes(next.length === ALL_TIMEFRAMES.length ? [] : next);
  };

  return (
    <div
      ref={barRef}
      className="drawing-floating-toolbar"
      data-testid="drawing-floating-toolbar"
      role="toolbar"
      aria-label="Selected drawing styling toolbar"
      style={
        dragOffset.x !== 0 || dragOffset.y !== 0
          ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` }
          : undefined
      }
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Drag Grip */}
      <button
        type="button"
        className="drawing-tb-grip"
        aria-label="Drag drawing toolbar"
        title={`${titleLabel} · Drag to move (double-click to reset)`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          dragStartRef.current = {
            ptrX: e.clientX,
            ptrY: e.clientY,
            origX: dragOffset.x,
            origY: dragOffset.y,
          };
        }}
        onDoubleClick={() => setDragOffset({ x: 0, y: 0 })}
      >
        <GripVertical size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>

      {/* Stroke Color & Opacity Popover */}
      <div className="popover-anchor">
        <button
          type="button"
          className={`icon-btn drawing-tb-swatch-btn ${openPopover === 'color' ? 'active' : ''}`}
          data-testid="drawing-tb-color-btn"
          aria-label="Stroke color and opacity"
          title="Line color & opacity"
          disabled={allLocked}
          onClick={() => setOpenPopover((p) => (p === 'color' ? null : 'color'))}
        >
          <PenLine size={13} strokeWidth={1.75} aria-hidden="true" />
          <span className="drawing-tb-color-bar" style={{ backgroundColor: props.color }} />
        </button>
        {openPopover === 'color' && (
          <div className="tb-popover drawing-sub-popover" role="dialog" aria-label="Stroke styling">
            <div className="popover-header">
              <span className="popover-title">Stroke Color</span>
              <label className="drawing-tb-color-wrap" title="Custom color">
                <input
                  type="color"
                  aria-label="Drawing stroke color"
                  className="drawing-color-input"
                  value={props.color}
                  onChange={(e) => onUpdateProps({ color: e.target.value })}
                />
                <span className="drawing-color-swatch" style={{ backgroundColor: props.color }} />
              </label>
            </div>
            <div className="drawing-swatch-grid" role="group" aria-label="Quick colors">
              {DRAWING_COLOR_PALETTE.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`drawing-swatch-tile ${props.color.toLowerCase() === hex ? 'active' : ''}`}
                  style={{ backgroundColor: hex }}
                  aria-label={`Set color ${hex}`}
                  onClick={() => onUpdateProps({ color: hex })}
                />
              ))}
            </div>
            <label className="drawing-pop-row">
              <span>Opacity ({Math.round(props.opacity * 100)}%)</span>
              <input
                type="range"
                min={20}
                max={100}
                step={5}
                aria-label="Stroke opacity"
                value={Math.round(props.opacity * 100)}
                onChange={(e) => onUpdateProps({ opacity: Number(e.target.value) / 100 })}
              />
            </label>
          </div>
        )}
      </div>

      {/* Fill Color & Opacity Popover */}
      {hasFill && (
        <div className="popover-anchor">
          <button
            type="button"
            className={`icon-btn drawing-tb-swatch-btn ${openPopover === 'fill' ? 'active' : ''}`}
            data-testid="drawing-tb-fill-btn"
            aria-label="Fill color and opacity"
            title="Background fill"
            disabled={allLocked}
            onClick={() => setOpenPopover((p) => (p === 'fill' ? null : 'fill'))}
          >
            <PaintBucket size={13} strokeWidth={1.75} aria-hidden="true" />
            <span className="drawing-tb-color-bar" style={{ backgroundColor: props.fillColor }} />
          </button>
          {openPopover === 'fill' && (
            <div className="tb-popover drawing-sub-popover" role="dialog" aria-label="Fill settings">
              <div className="popover-header">
                <span className="popover-title">Background Fill</span>
                <label className="drawing-tb-color-wrap" title="Custom fill color">
                  <input
                    type="color"
                    aria-label="Fill color"
                    className="drawing-color-input"
                    value={props.fillColor}
                    onChange={(e) => onUpdateProps({ fillColor: e.target.value })}
                  />
                  <span className="drawing-color-swatch" style={{ backgroundColor: props.fillColor }} />
                </label>
              </div>
              <div className="drawing-swatch-grid" role="group" aria-label="Fill colors">
                {DRAWING_COLOR_PALETTE.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`drawing-swatch-tile ${props.fillColor.toLowerCase() === hex ? 'active' : ''}`}
                    style={{ backgroundColor: hex }}
                    aria-label={`Set fill ${hex}`}
                    onClick={() => onUpdateProps({ fillColor: hex })}
                  />
                ))}
              </div>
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

      {/* Compact Width & Dash Style */}
      <select
        aria-label="Stroke width"
        className="drawing-tb-select drawing-tb-select-clean"
        title="Line thickness"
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

      <select
        aria-label="Line style"
        className="drawing-tb-select drawing-tb-select-clean"
        title="Line style"
        value={props.dash}
        disabled={allLocked}
        onChange={(e) => onUpdateProps({ dash: e.target.value as DrawingDashStyle })}
      >
        <option value="solid">Solid</option>
        <option value="dashed">Dash</option>
        <option value="dotted">Dot</option>
      </select>

      {/* Text Quick Edit + Size */}
      {isText && (
        <>
          <div className="drawing-tb-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-compact"
            data-testid="drawing-edit-text-btn"
            disabled={allLocked}
            title="Edit annotation text"
            onClick={() => onOpenTextModal(primary)}
          >
            <Type size={13} aria-hidden="true" />
            <span>Edit</span>
          </button>
          <select
            aria-label="Text font size"
            className="drawing-tb-select drawing-tb-select-clean"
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

      {/* Extend Left / Right */}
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
            title="Configure Fibonacci levels & labels"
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

      <div className="drawing-tb-sep" aria-hidden="true" />

      {/* Quick Actions: Lock, Clone, Delete */}
      <button
        type="button"
        className={`icon-btn ${allLocked ? 'active' : ''}`}
        data-testid="drawing-tb-lock"
        aria-label={allLocked ? 'Unlock selected' : 'Lock selected'}
        title={allLocked ? 'Unlock' : 'Lock'}
        onClick={onToggleLock}
      >
        {allLocked ? (
          <Lock size={13} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Unlock size={13} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        className="icon-btn"
        data-testid="drawing-tb-clone"
        aria-label="Clone selected"
        title="Clone (Ctrl+C / Ctrl+V)"
        onClick={onClone}
      >
        <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="icon-btn icon-btn-danger"
        data-testid="drawing-tb-delete"
        aria-label="Delete selected drawing"
        title="Delete (Del)"
        onClick={onDelete}
      >
        <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>

      {/* Overflow Menu (Save default, Hide, Order, Timeframes) */}
      <div className="popover-anchor">
        <button
          type="button"
          className={`icon-btn ${openPopover === 'more' ? 'active' : ''}`}
          data-testid="drawing-tb-more-btn"
          aria-label="More drawing options"
          title="More options"
          onClick={() => setOpenPopover((p) => (p === 'more' ? null : 'more'))}
        >
          <MoreHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {openPopover === 'more' && (
          <div className="tb-popover drawing-more-popover" role="menu" aria-label="More drawing options">
            <div className="drawing-more-header">{titleLabel}</div>
            {isSingle && (
              <button
                type="button"
                className="drawing-more-item"
                data-testid="drawing-save-default-btn"
                aria-label="Save as default style"
                disabled={savingDefault}
                onClick={() => {
                  setSavingDefault(true);
                  void onSaveAsDefault(primary.tool_type, props).finally(() => {
                    setSavingDefault(false);
                    setOpenPopover(null);
                  });
                }}
              >
                <BookmarkCheck size={13} aria-hidden="true" />
                <span>Save as default</span>
              </button>
            )}
            <button
              type="button"
              className="drawing-more-item"
              data-testid="drawing-tb-hide"
              aria-label={allHidden ? 'Show selected' : 'Hide selected'}
              onClick={() => {
                onToggleHide();
                setOpenPopover(null);
              }}
            >
              {allHidden ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}
              <span>{allHidden ? 'Show on chart' : 'Hide from chart'}</span>
            </button>
            <button
              type="button"
              className="drawing-more-item"
              data-testid="drawing-tb-front"
              aria-label="Bring to front"
              onClick={() => {
                onBringToFront();
                setOpenPopover(null);
              }}
            >
              <ArrowUpToLine size={13} aria-hidden="true" />
              <span>Bring to front</span>
            </button>
            <button
              type="button"
              className="drawing-more-item"
              data-testid="drawing-tb-back"
              aria-label="Send to back"
              onClick={() => {
                onSendToBack();
                setOpenPopover(null);
              }}
            >
              <ArrowDownToLine size={13} aria-hidden="true" />
              <span>Send to back</span>
            </button>
            <div className="drawing-more-sep" />
            <div className="drawing-more-tf-hdr">
              <span>Visible Timeframes</span>
              <button
                type="button"
                className="btn btn-compact"
                disabled={allLocked}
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
                      disabled={allLocked}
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
    </div>
  );
}
