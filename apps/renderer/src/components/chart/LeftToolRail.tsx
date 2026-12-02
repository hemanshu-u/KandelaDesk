import {
  ArrowDownRight,
  ArrowUpRight,
  Crosshair,
  EyeOff,
  Lock,
  Magnet,
  PenTool,
  Ruler,
  Shapes,
  ZoomIn,
  type LucideIcon,
} from 'lucide-react';

export type ChartPlanningTool = 'long' | 'short' | null;

interface ToolPlaceholder {
  id: string;
  label: string;
  icon: LucideIcon;
}

const DRAWING_GROUP: readonly ToolPlaceholder[] = [
  { id: 'trendline', label: 'Drawing tools (Trendline)', icon: PenTool },
  { id: 'shapes', label: 'Drawing tools (Shapes)', icon: Shapes },
];

const MEASURE_ZOOM_GROUP: readonly ToolPlaceholder[] = [
  { id: 'measure', label: 'Measure range', icon: Ruler },
  { id: 'zoom', label: 'Chart zoom tool', icon: ZoomIn },
];

const MODIFIER_GROUP: readonly ToolPlaceholder[] = [
  { id: 'magnet', label: 'Magnet snap', icon: Magnet },
  { id: 'lock', label: 'Lock drawings', icon: Lock },
  { id: 'hide', label: 'Hide drawings', icon: EyeOff },
];

const DRAWING_TOOLTIP = 'Drawing tools arrive in Phase 7';

interface LeftToolRailProps {
  activePlanningTool?: ChartPlanningTool;
  canUsePlanningTool?: boolean;
  planningDisabledReason?: string;
  onSelectPlanningTool?: (tool: ChartPlanningTool) => void;
}

export function LeftToolRail({
  activePlanningTool = null,
  canUsePlanningTool = false,
  planningDisabledReason = 'Open an active trading session to use Position Planning Tool.',
  onSelectPlanningTool,
}: LeftToolRailProps) {
  return (
    <aside
      className="left-tool-rail"
      data-slot="left-tool-rail"
      aria-label="Chart drawing and position tools"
    >
      <div className="tool-rail-group">
        <button
          type="button"
          className={`tool-rail-btn ${activePlanningTool === null ? 'active' : ''}`}
          aria-pressed={activePlanningTool === null}
          aria-label="Crosshair cursor"
          title="Crosshair cursor (Esc to clear tool)"
          onClick={() => onSelectPlanningTool?.(null)}
        >
          <Crosshair size={16} strokeWidth={1.75} aria-hidden="true" />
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
          onClick={() =>
            onSelectPlanningTool?.(activePlanningTool === 'long' ? null : 'long')
          }
        >
          <ArrowUpRight size={16} strokeWidth={2} aria-hidden="true" />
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
          onClick={() =>
            onSelectPlanningTool?.(activePlanningTool === 'short' ? null : 'short')
          }
        >
          <ArrowDownRight size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      <div className="tool-rail-sep" aria-hidden="true" />

      <div className="tool-rail-group">
        {DRAWING_GROUP.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              type="button"
              className="tool-rail-btn"
              disabled
              aria-label={tool.label}
              title={DRAWING_TOOLTIP}
            >
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <div className="tool-rail-sep" aria-hidden="true" />

      <div className="tool-rail-group">
        {MEASURE_ZOOM_GROUP.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              type="button"
              className="tool-rail-btn"
              disabled
              aria-label={tool.label}
              title={DRAWING_TOOLTIP}
            >
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <div className="tool-rail-sep" aria-hidden="true" />

      <div className="tool-rail-group">
        {MODIFIER_GROUP.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              type="button"
              className="tool-rail-btn"
              disabled
              aria-label={tool.label}
              title={DRAWING_TOOLTIP}
            >
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </aside>
  );
}
