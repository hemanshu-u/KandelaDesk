import {
  Brush,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  Lock,
  Magnet,
  Star,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  activateToolSpec,
  FAVORABLE_TOOL_SPECS,
  getToolSpecTooltip,
  isToolSpecActive,
  isToolSpecDisabled,
  TOOL_GROUP_LABELS,
  type ChartPlanningTool,
  type ChartToolSpec,
  type FavoriteToolId,
  type ToolGroupId,
  type ToolSelectionContext,
} from '../../drawings/favoriteTools';
import type { RailDrawingTool } from '../../drawings/types';

export type { ChartPlanningTool };

type FlyoutScope = ToolGroupId | 'all' | null;

interface LeftToolRailProps {
  activePlanningTool?: ChartPlanningTool;
  canUsePlanningTool?: boolean;
  planningDisabledReason?: string;
  onSelectPlanningTool?: (tool: ChartPlanningTool) => void;
  activeDrawingTool?: RailDrawingTool;
  stickyDrawingTool?: boolean;
  drawingsReadOnly?: boolean;
  drawingCount?: number;
  allLocked?: boolean;
  allHidden?: boolean;
  magnetEnabled?: boolean;
  onSelectDrawingTool?: (tool: RailDrawingTool, sticky?: boolean) => void;
  onToggleMagnet?: () => void;
  onToggleLockAll?: () => void;
  onToggleHideAll?: () => void;
  onRequestDeleteAll?: () => void;
  favoriteTools?: readonly FavoriteToolId[];
  favoritesBarVisible?: boolean;
  externalStarPickerSignal?: number;
  onToggleFavoriteTool?: (toolId: FavoriteToolId) => void;
  onToggleFavoritesBarVisible?: () => void;
}

const POSITION_GROUP = FAVORABLE_TOOL_SPECS.filter(
  (s) => s.id === 'long' || s.id === 'short',
);
const LINE_GROUP = FAVORABLE_TOOL_SPECS.filter((s) => s.group === 'lines');
const SHAPE_FIB_GROUP = FAVORABLE_TOOL_SPECS.filter((s) => s.group === 'shapes');
const MEASURE_SPEC = FAVORABLE_TOOL_SPECS.find((s) => s.id === 'measure');

const FLYOUT_GROUP_ORDER: readonly ToolGroupId[] = ['position', 'lines', 'shapes'];

export const LeftToolRail = memo(function LeftToolRail({
  activePlanningTool = null,
  canUsePlanningTool = false,
  planningDisabledReason = 'Open an active trading session to use Position Planning Tool.',
  onSelectPlanningTool,
  activeDrawingTool = 'cursor',
  stickyDrawingTool = false,
  drawingsReadOnly = false,
  drawingCount = 0,
  allLocked = false,
  allHidden = false,
  magnetEnabled = false,
  onSelectDrawingTool,
  onToggleMagnet,
  onToggleLockAll,
  onToggleHideAll,
  onRequestDeleteAll,
  favoriteTools = [],
  favoritesBarVisible = true,
  externalStarPickerSignal = 0,
  onToggleFavoriteTool,
  onToggleFavoritesBarVisible,
}: LeftToolRailProps) {
  const [openFlyout, setOpenFlyout] = useState<FlyoutScope>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const prevSignalRef = useRef(externalStarPickerSignal);

  useEffect(() => {
    if (externalStarPickerSignal !== prevSignalRef.current) {
      prevSignalRef.current = externalStarPickerSignal;
      setOpenFlyout((prev) => (prev === 'all' ? null : 'all'));
    }
  }, [externalStarPickerSignal]);

  useEffect(() => {
    if (!openFlyout) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) {
        setOpenFlyout(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenFlyout(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openFlyout]);

  const favoriteSet = useMemo(() => new Set(favoriteTools), [favoriteTools]);

  const ctx: ToolSelectionContext = {
    activePlanningTool,
    activeDrawingTool,
    stickyDrawingTool,
    canUsePlanningTool,
    planningDisabledReason,
    drawingsReadOnly,
    onSelectPlanningTool,
    onSelectDrawingTool,
  };

  const cursorActive = activePlanningTool === null && activeDrawingTool === 'cursor';

  const renderRailToolButton = (spec: ChartToolSpec) => {
    const Icon = spec.icon;
    const isActive = isToolSpecActive(spec, ctx);
    const disabled = isToolSpecDisabled(spec, ctx);
    const isSticky = isActive && spec.persisted && stickyDrawingTool;
    const isStarred = favoriteSet.has(spec.id);
    const planCls =
      spec.id === 'long' ? 'tool-rail-long' : spec.id === 'short' ? 'tool-rail-short' : '';
    const baseTip = getToolSpecTooltip(spec, ctx);
    return (
      <button
        key={spec.id}
        type="button"
        className={`tool-rail-btn ${planCls} ${isActive ? 'active' : ''} ${
          isSticky ? 'is-sticky' : ''
        } ${isStarred ? 'is-starred' : ''}`}
        data-testid={spec.testId}
        aria-pressed={isActive}
        aria-label={spec.label}
        disabled={disabled}
        title={`${baseTip} · Right-click to ${isStarred ? 'unstar' : 'star'} favorite`}
        onClick={() => activateToolSpec(spec, ctx, false)}
        onDoubleClick={() => {
          if (spec.persisted) activateToolSpec(spec, ctx, true);
        }}
        onContextMenu={(e) => {
          if (!onToggleFavoriteTool) return;
          e.preventDefault();
          onToggleFavoriteTool(spec.id);
        }}
      >
        <Icon size={15} strokeWidth={spec.kind === 'planning' ? 2 : 1.75} aria-hidden="true" />
        {isStarred && <span className="tool-rail-star-dot" aria-hidden="true" />}
      </button>
    );
  };

  const renderGroupFlyoutTrigger = (groupId: ToolGroupId, ariaLabel: string) => (
    <button
      type="button"
      className={`tool-rail-flyout-trigger ${openFlyout === groupId ? 'active' : ''}`}
      data-testid={`tool-group-flyout-${groupId}`}
      aria-label={ariaLabel}
      aria-expanded={openFlyout === groupId}
      title={`${TOOL_GROUP_LABELS[groupId]} — star tools for quick toolbar`}
      onClick={() => setOpenFlyout((prev) => (prev === groupId ? null : groupId))}
    >
      <ChevronRight size={10} strokeWidth={2.2} aria-hidden="true" />
    </button>
  );

  const flyoutGroups: readonly ToolGroupId[] =
    openFlyout === 'all' ? FLYOUT_GROUP_ORDER : openFlyout ? [openFlyout] : [];

  return (
    <div ref={shellRef} className="left-tool-rail-shell">
      <aside
        className="left-tool-rail"
        data-slot="left-tool-rail"
        aria-label="Chart drawing and position tools"
      >
        <div className="tool-rail-group">
          <button
            type="button"
            className={`tool-rail-btn ${cursorActive ? 'active' : ''}`}
            data-testid="tool-cursor"
            aria-pressed={cursorActive}
            aria-label="Crosshair cursor"
            title="Crosshair cursor (Esc to clear tool or selection)"
            onClick={() => {
              onSelectPlanningTool?.(null);
              onSelectDrawingTool?.('cursor', false);
            }}
          >
            <Crosshair size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="tool-rail-sep" aria-hidden="true" />

        <div className="tool-rail-group" role="group" aria-label="Position planning tools">
          {POSITION_GROUP.map(renderRailToolButton)}
          {onToggleFavoriteTool &&
            renderGroupFlyoutTrigger('position', 'Position & measure tools and favorites')}
        </div>

        <div className="tool-rail-sep" aria-hidden="true" />

        <div className="tool-rail-group" role="group" aria-label="Line drawing tools">
          {LINE_GROUP.map(renderRailToolButton)}
          {onToggleFavoriteTool &&
            renderGroupFlyoutTrigger('lines', 'Line tools and favorites')}
        </div>

        <div className="tool-rail-sep" aria-hidden="true" />

        <div className="tool-rail-group" role="group" aria-label="Shapes, Fibonacci, and text tools">
          {SHAPE_FIB_GROUP.map(renderRailToolButton)}
          {onToggleFavoriteTool &&
            renderGroupFlyoutTrigger('shapes', 'Shapes, Fibonacci, and text tools and favorites')}
        </div>

        <div className="tool-rail-sep" aria-hidden="true" />

        <div className="tool-rail-group" role="group" aria-label="Measure and disabled tools">
          {MEASURE_SPEC && renderRailToolButton(MEASURE_SPEC)}

          <button
            type="button"
            className="tool-rail-btn"
            data-testid="tool-brush-disabled"
            disabled
            aria-label="Brush tool (Future phase)"
            title="Freehand Brush stays disabled"
          >
            <Brush size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="tool-rail-sep" aria-hidden="true" />

        <div className="tool-rail-group" role="group" aria-label="Drawing toggles">
          <button
            type="button"
            className={`tool-rail-btn ${magnetEnabled ? 'active' : ''}`}
            data-testid="tool-magnet"
            aria-pressed={magnetEnabled}
            aria-label="Magnet snap to OHLC"
            title={`Magnet snap (${magnetEnabled ? 'ON' : 'OFF'} · Alt+G · Hold Ctrl/Cmd to invert)`}
            onClick={() => onToggleMagnet?.()}
          >
            <Magnet size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`tool-rail-btn ${allLocked && drawingCount > 0 ? 'active' : ''}`}
            data-testid="tool-lock-all"
            aria-pressed={allLocked && drawingCount > 0}
            aria-label={allLocked ? 'Unlock all drawings' : 'Lock all drawings'}
            disabled={drawingsReadOnly || drawingCount === 0}
            title={allLocked ? 'Unlock all drawings' : 'Lock all drawings'}
            onClick={() => onToggleLockAll?.()}
          >
            {allLocked && drawingCount > 0 ? (
              <Lock size={15} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Unlock size={15} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className={`tool-rail-btn ${allHidden && drawingCount > 0 ? 'active' : ''}`}
            data-testid="tool-hide-all"
            aria-pressed={allHidden && drawingCount > 0}
            aria-label={allHidden ? 'Show all drawings' : 'Hide all drawings'}
            disabled={drawingsReadOnly || drawingCount === 0}
            title={allHidden ? 'Show all drawings' : 'Hide all drawings'}
            onClick={() => onToggleHideAll?.()}
          >
            {allHidden && drawingCount > 0 ? (
              <EyeOff size={15} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye size={15} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className="tool-rail-btn tool-rail-danger"
            data-testid="tool-delete-all"
            aria-label="Delete all drawings"
            disabled={drawingsReadOnly || drawingCount === 0}
            title="Delete all drawings (requires confirmation)"
            onClick={() => onRequestDeleteAll?.()}
          >
            <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        {onToggleFavoriteTool && (
          <>
            <div className="tool-rail-sep" aria-hidden="true" />
            <div className="tool-rail-group" role="group" aria-label="Favorite tools controls">
              <button
                type="button"
                className={`tool-rail-btn tool-rail-fav-btn ${
                  favoritesBarVisible && favoriteTools.length > 0 ? 'active' : ''
                }`}
                data-testid="tool-favorites-toggle"
                aria-pressed={favoritesBarVisible && favoriteTools.length > 0}
                aria-label={
                  favoriteTools.length === 0
                    ? 'Select favorite drawing tools'
                    : favoritesBarVisible
                      ? 'Hide Favorite Drawing Tools Toolbar'
                      : 'Show Favorite Drawing Tools Toolbar'
                }
                title={
                  favoriteTools.length === 0
                    ? 'Star tools to keep them on your chart all the time'
                    : favoritesBarVisible
                      ? `Favorites bar ON (${favoriteTools.length}) · Click to hide`
                      : `Favorites bar OFF (${favoriteTools.length}) · Click to show`
                }
                onClick={() => {
                  if (favoriteTools.length === 0) {
                    setOpenFlyout((prev) => (prev === 'all' ? null : 'all'));
                  } else {
                    onToggleFavoritesBarVisible?.();
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setOpenFlyout((prev) => (prev === 'all' ? null : 'all'));
                }}
              >
                <Star
                  size={15}
                  strokeWidth={1.75}
                  className={favoriteTools.length > 0 ? 'fav-star-filled' : ''}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                className={`tool-rail-flyout-trigger ${openFlyout === 'all' ? 'active' : ''}`}
                data-testid="tool-favorites-menu"
                aria-label="Open favorite tools picker"
                aria-expanded={openFlyout === 'all'}
                title="Star / customize favorite drawing tools"
                onClick={() => setOpenFlyout((prev) => (prev === 'all' ? null : 'all'))}
              >
                <ChevronRight size={10} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </aside>

      {openFlyout && onToggleFavoriteTool && (
        <div
          className="tool-picker-flyout"
          data-testid="tool-favorites-flyout"
          role="dialog"
          aria-label="Favorite drawing tools"
        >
          <div className="tool-flyout-header">
            <span className="tool-flyout-title">
              {openFlyout === 'all' ? 'Drawing Tools' : TOOL_GROUP_LABELS[openFlyout]}
            </span>
            <div className="tool-flyout-header-actions">
              {openFlyout !== 'all' && (
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => setOpenFlyout('all')}
                >
                  All Tools
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="Close drawing tools menu"
                onClick={() => setOpenFlyout(null)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          {favoriteTools.length > 0 && onToggleFavoritesBarVisible && (
            <label className="tool-flyout-bar-toggle">
              <input
                type="checkbox"
                checked={favoritesBarVisible}
                onChange={() => onToggleFavoritesBarVisible()}
              />
              <span>Show Favorites Bar ({favoriteTools.length})</span>
            </label>
          )}

          <div className="tool-flyout-scroll">
            {flyoutGroups.map((groupId) => {
              const items = FAVORABLE_TOOL_SPECS.filter((s) => s.group === groupId);
              return (
                <div key={groupId} className="tool-flyout-section">
                  {openFlyout === 'all' && (
                    <div className="tool-flyout-section-title">{TOOL_GROUP_LABELS[groupId]}</div>
                  )}
                  {items.map((spec) => {
                    const Icon = spec.icon;
                    const active = isToolSpecActive(spec, ctx);
                    const disabled = isToolSpecDisabled(spec, ctx);
                    const isStarred = favoriteSet.has(spec.id);
                    return (
                      <div key={spec.id} className={`tool-flyout-row ${active ? 'active' : ''}`}>
                        <button
                          type="button"
                          className="tool-flyout-select"
                          disabled={disabled}
                          onClick={() => {
                            activateToolSpec(spec, ctx, false);
                            setOpenFlyout(null);
                          }}
                          onDoubleClick={() => {
                            if (spec.persisted) {
                              activateToolSpec(spec, ctx, true);
                              setOpenFlyout(null);
                            }
                          }}
                        >
                          <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                          <span className="tool-flyout-name">{spec.label}</span>
                          <span className="tool-flyout-shortcut">{spec.shortcut}</span>
                        </button>
                        <button
                          type="button"
                          className={`tool-flyout-star-btn ${isStarred ? 'is-starred' : ''}`}
                          data-testid={`star-tool-${spec.id}`}
                          aria-label={isStarred ? `Unstar ${spec.label}` : `Star ${spec.label}`}
                          aria-pressed={isStarred}
                          title={
                            isStarred
                              ? `Remove ${spec.label} from favorites bar`
                              : `Star ${spec.label} to keep on chart`
                          }
                          onClick={() => onToggleFavoriteTool(spec.id)}
                        >
                          <Star
                            size={13}
                            strokeWidth={1.75}
                            fill={isStarred ? 'currentColor' : 'none'}
                            aria-hidden="true"
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
