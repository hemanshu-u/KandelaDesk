import {
  AlignJustify,
  ArrowDownRight,
  ArrowUpRight,
  Brush,
  Crosshair,
  Eye,
  EyeOff,
  GitBranch,
  Layers,
  Lock,
  Magnet,
  Minus,
  MoveRight,
  MoveUpRight,
  Ruler,
  SeparatorVertical,
  Slash,
  Square,
  Trash2,
  Type,
  Unlock,
  type LucideIcon,
} from 'lucide-react';
import type { PersistedDrawingTool, RailDrawingTool } from '../../drawings/types';

export type ChartPlanningTool = 'long' | 'short' | null;

interface DrawingButtonSpec {
  id: RailDrawingTool;
  label: string;
  shortcut: string;
  icon: LucideIcon;
}

const LINE_TOOLS: readonly DrawingButtonSpec[] = [
  { id: 'trendline', label: 'Trendline', shortcut: 'Alt+T', icon: Slash },
  { id: 'ray', label: 'Ray', shortcut: 'Alt+Y', icon: MoveUpRight },
  { id: 'horizontal_line', label: 'Horizontal Line', shortcut: 'Alt+H', icon: Minus },
  { id: 'vertical_line', label: 'Vertical Line', shortcut: 'Alt+V', icon: SeparatorVertical },
];

const SHAPE_FIB_TOOLS: readonly DrawingButtonSpec[] = [
  { id: 'rectangle', label: 'Rectangle', shortcut: 'Alt+B', icon: Square },
  { id: 'parallel_channel', label: 'Parallel Channel', shortcut: 'Alt+C', icon: Layers },
  { id: 'fib_retracement', label: 'Fib Retracement', shortcut: 'Alt+F', icon: AlignJustify },
  { id: 'fib_extension', label: 'Fib Extension', shortcut: 'Alt+E', icon: GitBranch },
  { id: 'arrow', label: 'Arrow', shortcut: 'Alt+A', icon: MoveRight },
  { id: 'text', label: 'Text Annotation', shortcut: 'Alt+N', icon: Type },
];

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
}

export function LeftToolRail({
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
}: LeftToolRailProps) {
  const cursorActive = activePlanningTool === null && activeDrawingTool === 'cursor';

  const handleSelectTool = (tool: RailDrawingTool, sticky = false) => {
    if (drawingsReadOnly && tool !== 'cursor' && tool !== 'measure') return;
    if (tool !== 'cursor') {
      onSelectPlanningTool?.(null);
    }
    const nextSticky = sticky && tool !== 'cursor' && tool !== 'measure';
    onSelectDrawingTool?.(
      !nextSticky && activeDrawingTool === tool && tool !== 'cursor' ? 'cursor' : tool,
      nextSticky,
    );
  };

  const renderPersistedButton = (tool: DrawingButtonSpec) => {
    const Icon = tool.icon;
    const isActive = activePlanningTool === null && activeDrawingTool === tool.id;
    const stickySuffix =
      isActive && stickyDrawingTool ? ' · Locked active (Esc to exit)' : ' · Double-click to keep active';
    return (
      <button
        key={tool.id}
        type="button"
        className={`tool-rail-btn ${isActive ? 'active' : ''} ${
          isActive && stickyDrawingTool ? 'is-sticky' : ''
        }`}
        data-testid={`tool-${tool.id}`}
        aria-pressed={isActive}
        aria-label={tool.label}
        disabled={drawingsReadOnly}
        title={
          drawingsReadOnly
            ? `${tool.label} (disabled in read-only ended session)`
            : `${tool.label} (${tool.shortcut})${stickySuffix}`
        }
        onClick={() => handleSelectTool(tool.id as PersistedDrawingTool, false)}
        onDoubleClick={() => handleSelectTool(tool.id as PersistedDrawingTool, true)}
      >
        <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
      </button>
    );
  };

  return (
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
        <button
          type="button"
          className={`tool-rail-btn tool-rail-long ${activePlanningTool === 'long' ? 'active' : ''}`}
          data-testid="tool-long-position"
          aria-pressed={activePlanningTool === 'long'}
          aria-label="Long Position Tool"
          disabled={!canUsePlanningTool}
          title={
            canUsePlanningTool
              ? 'Long Position Planning Tool — click chart to plan Buy risk/reward'
              : planningDisabledReason
          }
          onClick={() => {
            onSelectDrawingTool?.('cursor', false);
            onSelectPlanningTool?.(activePlanningTool === 'long' ? null : 'long');
          }}
        >
          <ArrowUpRight size={15} strokeWidth={2} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`tool-rail-btn tool-rail-short ${activePlanningTool === 'short' ? 'active' : ''}`}
          data-testid="tool-short-position"
          aria-pressed={activePlanningTool === 'short'}
          aria-label="Short Position Tool"
          disabled={!canUsePlanningTool}
          title={
            canUsePlanningTool
              ? 'Short Position Planning Tool — click chart to plan Sell risk/reward'
              : planningDisabledReason
          }
          onClick={() => {
            onSelectDrawingTool?.('cursor', false);
            onSelectPlanningTool?.(activePlanningTool === 'short' ? null : 'short');
          }}
        >
          <ArrowDownRight size={15} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      <div className="tool-rail-sep" aria-hidden="true" />

      <div className="tool-rail-group" role="group" aria-label="Line drawing tools">
        {LINE_TOOLS.map(renderPersistedButton)}
      </div>

      <div className="tool-rail-sep" aria-hidden="true" />

      <div className="tool-rail-group" role="group" aria-label="Shapes, Fibonacci, and text tools">
        {SHAPE_FIB_TOOLS.map(renderPersistedButton)}
      </div>

      <div className="tool-rail-sep" aria-hidden="true" />

      <div className="tool-rail-group" role="group" aria-label="Measure and disabled tools">
        <button
          type="button"
          className={`tool-rail-btn ${activeDrawingTool === 'measure' ? 'active' : ''}`}
          data-testid="tool-measure"
          aria-pressed={activeDrawingTool === 'measure'}
          aria-label="Measure range"
          title="Measure range (Alt+M) — temporary price, pips, %, bars, duration"
          onClick={() => handleSelectTool('measure', false)}
        >
          <Ruler size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>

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
    </aside>
  );
}
