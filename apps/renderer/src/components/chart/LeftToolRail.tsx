import {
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

export function LeftToolRail() {
  return (
    <aside
      className="left-tool-rail"
      data-slot="left-tool-rail"
      aria-label="Chart drawing tools"
    >
      <div className="tool-rail-group">
        <button
          type="button"
          className="tool-rail-btn active"
          aria-pressed="true"
          aria-label="Crosshair cursor"
          title="Crosshair cursor"
        >
          <Crosshair size={16} strokeWidth={1.75} aria-hidden="true" />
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
