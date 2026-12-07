import { Eye, EyeOff, Settings, X } from 'lucide-react';
import type {
  ChartIndicatorSchema,
  ComputedIndicatorSeries,
  IndicatorPaneLayout,
} from '../../indicators/types';

interface IndicatorLegendOverlayProps {
  instances: ChartIndicatorSchema[];
  seriesById: Record<string, ComputedIndicatorSeries>;
  paneLayouts: IndicatorPaneLayout[];
  hoverTimeSec: number | null;
  getReadoutValuesAtTime: (
    instanceId: string,
    timeSec: number | null,
  ) => Record<string, number | null>;
  readOnly: boolean;
  visible?: boolean;
  hasOverlayTopPadding?: boolean;
  hasQuickTradeOverlay?: boolean;
  onToggleVisible: (indicatorId: string) => void;
  onOpenSettings: (indicatorId: string) => void;
  onRemoveIndicator: (indicatorId: string) => void;
}

function formatReadoutNumber(indicatorType: string, val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'n/a';
  if (indicatorType === 'volume') {
    const abs = Math.abs(val);
    if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `${(val / 1_000).toFixed(2)}K`;
    return Number.isInteger(val) ? String(val) : val.toFixed(2);
  }
  if (indicatorType === 'rsi') {
    return val.toFixed(2);
  }
  if (Math.abs(val) >= 100) return val.toFixed(2);
  if (Math.abs(val) >= 1) return val.toFixed(4);
  return val.toFixed(5);
}

function LegendRow({
  instance,
  series,
  readout,
  readOnly,
  onToggleVisible,
  onOpenSettings,
  onRemoveIndicator,
}: {
  instance: ChartIndicatorSchema;
  series: ComputedIndicatorSeries | undefined;
  readout: Record<string, number | null>;
  readOnly: boolean;
  onToggleVisible: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onRemoveIndicator: (id: string) => void;
}) {
  const outputs = series?.definition.outputs_schema ?? [];
  const styles = instance.styles ?? {};
  const params = instance.params ?? {};
  const primaryColor = String(
    styles.color ?? styles.up_color ?? outputs[0]?.default_color ?? '#a855f7',
  );

  return (
    <div
      className={`indicator-legend-row ${!instance.visible ? 'is-hidden' : ''}`}
      data-indicator-id={instance.id}
    >
      <span className="indicator-legend-dot" style={{ backgroundColor: primaryColor }} />
      <span className="indicator-legend-name">{series?.displayLabel ?? instance.name}</span>

      {instance.visible && (
        <span className="indicator-legend-values">
          {outputs.length > 0 ? (
            outputs.map((out) => {
              if (out.key.endsWith('_ma') && !params.show_ma) return null;
              const val = readout[out.key];
              const col = String(
                out.key.endsWith('_ma')
                  ? styles.ma_color ?? out.default_color
                  : out.key === 'volume'
                    ? styles.up_color ?? out.default_color
                    : styles.color ?? out.default_color,
              );
              return (
                <span key={out.key} className="indicator-legend-metric" style={{ color: col }}>
                  {outputs.length > 1 && out.key.endsWith('_ma') ? 'MA ' : ''}
                  {formatReadoutNumber(instance.indicator_type, val)}
                </span>
              );
            })
          ) : (
            <span className="indicator-legend-metric">
              {formatReadoutNumber(
                instance.indicator_type,
                Object.values(readout)[0] ?? null,
              )}
            </span>
          )}
        </span>
      )}

      <span className="indicator-legend-actions">
        <button
          type="button"
          className="indicator-legend-btn"
          disabled={readOnly}
          onClick={() => onToggleVisible(instance.id)}
          title={
            readOnly
              ? 'Read-only session'
              : instance.visible
                ? 'Hide indicator'
                : 'Show indicator'
          }
          aria-label={instance.visible ? `Hide ${instance.name}` : `Show ${instance.name}`}
        >
          {instance.visible ? <Eye size={11} /> : <EyeOff size={11} />}
        </button>
        <button
          type="button"
          className="indicator-legend-btn"
          disabled={readOnly}
          onClick={() => onOpenSettings(instance.id)}
          title={readOnly ? 'Read-only session' : 'Indicator settings'}
          aria-label={`Settings for ${instance.name}`}
        >
          <Settings size={11} />
        </button>
        <button
          type="button"
          className="indicator-legend-btn indicator-legend-btn-danger"
          disabled={readOnly}
          onClick={() => onRemoveIndicator(instance.id)}
          title={readOnly ? 'Read-only session' : 'Remove indicator'}
          aria-label={`Remove ${instance.name}`}
        >
          <X size={11} />
        </button>
      </span>
    </div>
  );
}

export function IndicatorLegendOverlay({
  instances,
  seriesById,
  paneLayouts,
  hoverTimeSec,
  getReadoutValuesAtTime,
  readOnly,
  hasOverlayTopPadding = true,
  hasQuickTradeOverlay = false,
  onToggleVisible,
  onOpenSettings,
  onRemoveIndicator,
  visible = true,
}: IndicatorLegendOverlayProps) {
  if (instances.length === 0) return null;

  const paneLayoutById = new Map<string, IndicatorPaneLayout>();
  for (const layout of paneLayouts) {
    paneLayoutById.set(layout.instanceId, layout);
  }
  const showLegend = visible !== false;
  if (!showLegend) {
    return null;
  }

  // Overlays + any hidden sub-pane instances sit in the main-pane stacked legend column so they
  // can always be re-enabled with 1 click even when their dedicated pane is closed.
  const overlayInstances = instances.filter((inst) => {
    const ser = seriesById[inst.id];
    const placement =
      ser?.definition.placement ??
      (inst.indicator_type === 'ema' ? 'overlay' : 'pane');
    if (placement === 'overlay') return true;
    return !inst.visible;
  });

  const visiblePaneInstances = instances.filter((inst) => {
    const ser = seriesById[inst.id];
    const placement =
      ser?.definition.placement ??
      (inst.indicator_type === 'ema' ? 'overlay' : 'pane');
    return placement === 'pane' && inst.visible && paneLayoutById.has(inst.id);
  });

  return (
    <div className="indicator-legends-layer" aria-label="Chart indicator legends">
      {overlayInstances.length > 0 && (
        <div
          className="indicator-overlay-legend-stack"
          style={{
            top: hasQuickTradeOverlay ? 84 : hasOverlayTopPadding ? 42 : 10,
          }}
        >
          {overlayInstances.map((inst) => (
            <LegendRow
              key={inst.id}
              instance={inst}
              series={seriesById[inst.id]}
              readout={getReadoutValuesAtTime(inst.id, hoverTimeSec)}
              readOnly={readOnly}
              onToggleVisible={onToggleVisible}
              onOpenSettings={onOpenSettings}
              onRemoveIndicator={onRemoveIndicator}
            />
          ))}
        </div>
      )}

      {visiblePaneInstances.map((inst) => {
        const layout = paneLayoutById.get(inst.id);
        if (!layout) return null;
        return (
          <div
            key={inst.id}
            className="indicator-pane-legend-anchor"
            style={{ top: Math.max(4, Math.round(layout.topPx + 6)) }}
          >
            <LegendRow
              instance={inst}
              series={seriesById[inst.id]}
              readout={getReadoutValuesAtTime(inst.id, hoverTimeSec)}
              readOnly={readOnly}
              onToggleVisible={onToggleVisible}
              onOpenSettings={onOpenSettings}
              onRemoveIndicator={onRemoveIndicator}
            />
          </div>
        );
      })}
    </div>
  );
}
