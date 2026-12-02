import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Lock,
  Pencil,
  Redo2,
  Trash2,
  Undo2,
  Unlock,
} from 'lucide-react';
import { memo, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  TradingSettingsSchema,
  UpdateTradingSettingsRequest,
} from '@trading-astra/shared-types';
import { DRAWING_TOOL_META, type DrawingStoreState } from '../../../drawings/types';
import { formatPrice } from '../../../trading/decimalMath';
import { formatUtcInTimeZone } from '../../../utils/timezone';

interface ObjectsTabProps {
  drawing: DrawingStoreState;
  digits: number;
  displayTimezone: string;
  tradingSettings?: TradingSettingsSchema;
  onUpdateTradingSettings?: (patch: UpdateTradingSettingsRequest) => Promise<void>;
  onSelectObject: (id: string, additive: boolean) => void;
  onRenameObject: (id: string, name: string) => void;
  onToggleHideObject: (id: string) => void;
  onToggleLockObject: (id: string) => void;
  onDeleteObject: (id: string) => void;
  onReorderObjects: (orderedIds: string[]) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleHideAll: () => void;
  onToggleLockAll: () => void;
  onRequestDeleteAll: () => void;
}

const OBJECTS_VIRTUAL_THRESHOLD = 60;
const OBJECTS_ROW_HEIGHT_PX = 31;

function ObjectsTabInner({
  drawing,
  digits,
  displayTimezone,
  tradingSettings,
  onUpdateTradingSettings,
  onSelectObject,
  onRenameObject,
  onToggleHideObject,
  onToggleLockObject,
  onDeleteObject,
  onReorderObjects,
  onUndo,
  onRedo,
  onToggleHideAll,
  onToggleLockAll,
  onRequestDeleteAll,
}: ObjectsTabProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const scrollHostRef = useRef<HTMLDivElement | null>(null);

  const readOnly = drawing.scope.readOnly;
  const selectedSet = useMemo(() => new Set(drawing.selectedIds), [drawing.selectedIds]);
  // Display highest z_order at top (frontmost layer first, matching TradingView Object Tree)
  const displayRows = useMemo(
    () => [...drawing.drawings].sort((a, b) => b.z_order - a.z_order),
    [drawing.drawings],
  );

  const isVirtualized = displayRows.length > OBJECTS_VIRTUAL_THRESHOLD;
  const startIdx = isVirtualized ? Math.max(0, Math.floor(scrollTop / OBJECTS_ROW_HEIGHT_PX) - 6) : 0;
  const endIdx = isVirtualized
    ? Math.min(displayRows.length, startIdx + 28)
    : displayRows.length;
  const visibleRows = isVirtualized ? displayRows.slice(startIdx, endIdx) : displayRows;
  const topSpacerHeight = startIdx * OBJECTS_ROW_HEIGHT_PX;
  const bottomSpacerHeight = Math.max(0, displayRows.length - endIdx) * OBJECTS_ROW_HEIGHT_PX;

  const moveDisplayRow = (displayIdx: number, delta: -1 | 1) => {
    const targetIdx = displayIdx + delta;
    if (targetIdx < 0 || targetIdx >= displayRows.length) return;
    const copy = [...displayRows];
    const [moved] = copy.splice(displayIdx, 1);
    if (!moved) return;
    copy.splice(targetIdx, 0, moved);
    // Store expects ascending z_order bottom -> top
    const ascIds = [...copy].reverse().map((d) => d.id);
    onReorderObjects(ascIds);
  };

  const commitRename = (e?: FormEvent) => {
    e?.preventDefault();
    if (editingId && draftName.trim()) {
      onRenameObject(editingId, draftName.trim());
    }
    setEditingId(null);
  };

  return (
    <div className="dock-tab-panel objects-tab-panel" data-testid="objects-tab-panel">
      <div className="dock-tab-toolbar objects-tab-toolbar">
        <div className="objects-toolbar-left">
          <span className="dock-count-badge">
            {drawing.drawings.length} object{drawing.drawings.length === 1 ? '' : 's'}
          </span>
          <span className="muted-note">
            Scope:{' '}
            {drawing.scope.scopeType === 'session'
              ? `Session (${drawing.scope.symbol})`
              : `Explorer (${drawing.scope.symbol || '—'})`}
            {readOnly ? ' · Read-only' : ''}
          </span>
        </div>

        <div className="objects-toolbar-right">
          {tradingSettings && onUpdateTradingSettings && (
            <label
              className="overlay-check-row objects-trade-markers-toggle"
              title="Show or hide closed TP/SL hit markers and dashed P&L lines on chart"
            >
              <input
                type="checkbox"
                data-testid="objects-show-trade-markers-checkbox"
                checked={tradingSettings.chart_show_trade_markers ?? true}
                onChange={(e) =>
                  void onUpdateTradingSettings({ chart_show_trade_markers: e.target.checked })
                }
              />
              <span>Trade-hit markers</span>
            </label>
          )}
          <button
            type="button"
            className="btn btn-compact"
            data-testid="objects-undo-btn"
            disabled={readOnly || !drawing.canUndo}
            onClick={onUndo}
            title="Undo (Ctrl+Z)"
          >
            <Undo2 size={13} aria-hidden="true" />
            <span>Undo</span>
          </button>
          <button
            type="button"
            className="btn btn-compact"
            data-testid="objects-redo-btn"
            disabled={readOnly || !drawing.canRedo}
            onClick={onRedo}
            title="Redo (Ctrl+Y)"
          >
            <Redo2 size={13} aria-hidden="true" />
            <span>Redo</span>
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly || drawing.drawings.length === 0}
            onClick={onToggleHideAll}
          >
            Hide All
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly || drawing.drawings.length === 0}
            onClick={onToggleLockAll}
          >
            Lock All
          </button>
          <button
            type="button"
            className="btn btn-compact btn-danger"
            data-testid="objects-delete-all-btn"
            disabled={readOnly || drawing.drawings.length === 0}
            onClick={onRequestDeleteAll}
          >
            Delete All
          </button>
        </div>
      </div>

      {displayRows.length === 0 ? (
        <div className="bottom-dock-empty">
          <span>No chart drawings yet. Select a tool from the left rail to annotate the chart.</span>
        </div>
      ) : (
        <div
          ref={scrollHostRef}
          className="dock-table-scroll"
          onScroll={
            isVirtualized
              ? (e) => setScrollTop(e.currentTarget.scrollTop)
              : undefined
          }
        >
          <table className="dock-table objects-table">
            <colgroup>
              <col style={{ width: '24%' }} />
              <col style={{ width: '11%' }} />
              <col style={{ width: '35%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '22%' }} />
            </colgroup>
            <thead>
              <tr>
                <th>Name</th>
                <th>Tool</th>
                <th>Anchor</th>
                <th>TF</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {isVirtualized && topSpacerHeight > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={5} style={{ height: `${topSpacerHeight}px`, padding: 0, border: 'none' }} />
                </tr>
              )}
              {visibleRows.map((d, relIdx) => {
                const idx = startIdx + relIdx;
                const meta = DRAWING_TOOL_META[d.tool_type];
                const selected = selectedSet.has(d.id);
                const firstAnchor = d.anchors[0];
                const lastAnchor = d.anchors[d.anchors.length - 1];
                const anchorSummary = firstAnchor
                  ? `${formatPrice(firstAnchor.price, digits)}${
                      lastAnchor && lastAnchor !== firstAnchor
                        ? ` → ${formatPrice(lastAnchor.price, digits)}`
                        : ''
                    } (${formatUtcInTimeZone(firstAnchor.time_utc, displayTimezone)})`
                  : '—';
                const visibleTfs = d.visible_timeframes ?? [];
                const tfLabel = visibleTfs.length === 0 ? 'All' : visibleTfs.join(', ');

                return (
                  <tr
                    key={d.id}
                    data-testid={`object-row-${d.id}`}
                    className={`${selected ? 'is-selected' : ''} ${d.hidden ? 'is-muted' : ''}`}
                    onClick={(e) => onSelectObject(d.id, e.shiftKey)}
                  >
                    <td>
                      {editingId === d.id ? (
                        <form onSubmit={commitRename} onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            className="text-input objects-rename-input"
                            aria-label="Rename drawing"
                            value={draftName}
                            autoFocus
                            onChange={(e) => setDraftName(e.target.value)}
                            onBlur={() => commitRename()}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                setEditingId(null);
                              }
                            }}
                          />
                        </form>
                      ) : (
                        <span className="objects-name-cell">{d.name || meta.label}</span>
                      )}
                    </td>
                    <td>
                      <span className="tag-badge">{meta.shortLabel}</span>
                    </td>
                    <td className="tabular">{anchorSummary}</td>
                    <td>{tfLabel}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="objects-row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Rename ${d.name || meta.label}`}
                          disabled={readOnly || d.locked}
                          onClick={() => {
                            setEditingId(d.id);
                            setDraftName(d.name || meta.label);
                          }}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Move ${d.name || meta.label} up`}
                          disabled={readOnly || idx === 0}
                          onClick={() => moveDisplayRow(idx, -1)}
                        >
                          <ArrowUp size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Move ${d.name || meta.label} down`}
                          disabled={readOnly || idx === displayRows.length - 1}
                          onClick={() => moveDisplayRow(idx, 1)}
                        >
                          <ArrowDown size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className={`icon-btn ${d.hidden ? 'active' : ''}`}
                          aria-label={d.hidden ? 'Show drawing' : 'Hide drawing'}
                          disabled={readOnly}
                          onClick={() => onToggleHideObject(d.id)}
                        >
                          {d.hidden ? (
                            <EyeOff size={12} aria-hidden="true" />
                          ) : (
                            <Eye size={12} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          className={`icon-btn ${d.locked ? 'active' : ''}`}
                          aria-label={d.locked ? 'Unlock drawing' : 'Lock drawing'}
                          disabled={readOnly}
                          onClick={() => onToggleLockObject(d.id)}
                        >
                          {d.locked ? (
                            <Lock size={12} aria-hidden="true" />
                          ) : (
                            <Unlock size={12} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger"
                          aria-label={`Delete ${d.name || meta.label}`}
                          disabled={readOnly}
                          onClick={() => onDeleteObject(d.id)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {isVirtualized && bottomSpacerHeight > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={5} style={{ height: `${bottomSpacerHeight}px`, padding: 0, border: 'none' }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export const ObjectsTab = memo(
  ObjectsTabInner,
  (prev, next) =>
    prev.drawing === next.drawing &&
    prev.digits === next.digits &&
    prev.displayTimezone === next.displayTimezone &&
    prev.tradingSettings === next.tradingSettings &&
    prev.onUpdateTradingSettings === next.onUpdateTradingSettings,
);
