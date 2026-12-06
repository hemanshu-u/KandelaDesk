import { GripVertical, Star } from 'lucide-react';
import { memo } from 'react';
import {
  activateToolSpec,
  getToolSpecTooltip,
  isToolSpecActive,
  isToolSpecDisabled,
  TOOL_SPEC_BY_ID,
  type ChartToolSpec,
  type FavoriteToolId,
  type ToolSelectionContext,
} from '../../drawings/favoriteTools';
import { useFloatingBarDrag } from './useFloatingBarDrag';

interface FavoriteToolsToolbarProps extends ToolSelectionContext {
  favoriteIds: readonly FavoriteToolId[];
  visible: boolean;
  initialPos?: { x: number; y: number };
  onSavePos?: (pos: { x: number; y: number }) => void;
  onOpenCustomizer?: () => void;
}

const FAV_BAR_BOUNDS = { minX: -12, maxX: 900, minY: -520, maxY: 10 };

export const FavoriteToolsToolbar = memo(function FavoriteToolsToolbar({
  favoriteIds,
  visible,
  initialPos,
  onSavePos,
  onOpenCustomizer,
  activePlanningTool,
  activeDrawingTool,
  stickyDrawingTool,
  canUsePlanningTool,
  planningDisabledReason,
  drawingsReadOnly,
  onSelectPlanningTool,
  onSelectDrawingTool,
}: FavoriteToolsToolbarProps) {
  const { barRef, transformStyle, startDrag, resetOffset } = useFloatingBarDrag({
    bounds: FAV_BAR_BOUNDS,
    initialOffset: initialPos,
    onCommitOffset: onSavePos,
  });

  if (!visible || favoriteIds.length === 0) return null;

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

  const specs: ChartToolSpec[] = [];
  for (const id of favoriteIds) {
    const spec = TOOL_SPEC_BY_ID.get(id);
    if (spec) specs.push(spec);
  }
  if (specs.length === 0) return null;

  return (
    <div
      ref={barRef}
      className="favorite-tools-toolbar"
      data-testid="favorite-tools-toolbar"
      role="toolbar"
      aria-label="Favorite drawing tools"
      style={transformStyle}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="drawing-tb-grip"
        aria-label="Drag favorite tools bar"
        title="Drag favorites bar (double-click to reset)"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          startDrag(e.clientX, e.clientY);
        }}
        onDoubleClick={resetOffset}
      >
        <GripVertical size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>

      {specs.map((spec) => {
        const Icon = spec.icon;
        const active = isToolSpecActive(spec, ctx);
        const disabled = isToolSpecDisabled(spec, ctx);
        const isSticky = active && spec.persisted && stickyDrawingTool;
        const planCls =
          spec.id === 'long' ? 'tool-rail-long' : spec.id === 'short' ? 'tool-rail-short' : '';
        return (
          <button
            key={spec.id}
            type="button"
            className={`fav-tool-btn ${planCls} ${active ? 'active' : ''} ${
              isSticky ? 'is-sticky' : ''
            }`}
            data-testid={`fav-tool-${spec.id}`}
            aria-pressed={active}
            aria-label={`Favorite ${spec.label}`}
            disabled={disabled}
            title={getToolSpecTooltip(spec, ctx)}
            onClick={() => activateToolSpec(spec, ctx, false)}
            onDoubleClick={() => {
              if (spec.persisted) activateToolSpec(spec, ctx, true);
            }}
          >
            <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        );
      })}

      {onOpenCustomizer && (
        <>
          <div className="drawing-tb-sep" aria-hidden="true" />
          <button
            type="button"
            className="fav-tool-btn fav-tool-customize-btn"
            data-testid="fav-bar-manage-btn"
            aria-label="Manage favorite tools"
            title="Star / manage favorite tools"
            onClick={onOpenCustomizer}
          >
            <Star size={13} strokeWidth={1.75} className="fav-star-filled" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
});
