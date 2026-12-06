import type {
  ChartDrawingSchema,
  DrawingAnchorSchema,
  DrawingScopeType,
  DrawingToolType,
  Timeframe,
} from '@trading-astra/shared-types';
import type { ChartBar } from '../chart/types';

export type PersistedDrawingTool = DrawingToolType;
export type RailDrawingTool = 'cursor' | 'measure' | PersistedDrawingTool;
export type DrawingDashStyle = 'solid' | 'dashed' | 'dotted';

export interface FibLevelConfig {
  ratio: string;
  color: string;
  enabled: boolean;
}

export interface DrawingProps {
  color: string;
  width: number;
  dash: DrawingDashStyle;
  opacity: number;
  fillColor: string;
  fillOpacity: number;
  fontSize: number;
  text: string;
  extendLeft: boolean;
  extendRight: boolean;
  showPriceLabels: boolean;
  showPercentLabels: boolean;
  fibLevels: FibLevelConfig[];
}

export interface DrawingToolMetadata {
  toolType: PersistedDrawingTool;
  label: string;
  shortLabel: string;
  requiredAnchors: number;
  defaultNamePrefix: string;
  hasFill: boolean;
  hasText: boolean;
  hasFibLevels: boolean;
  hasExtend: boolean;
}

export const DEFAULT_FIB_RETRACEMENT_LEVELS: readonly FibLevelConfig[] = [
  { ratio: '0', color: '#94a3b8', enabled: true },
  { ratio: '0.236', color: '#f87171', enabled: true },
  { ratio: '0.382', color: '#fb923c', enabled: true },
  { ratio: '0.5', color: '#facc15', enabled: true },
  { ratio: '0.618', color: '#4ade80', enabled: true },
  { ratio: '0.786', color: '#38bdf8', enabled: true },
  { ratio: '1', color: '#94a3b8', enabled: true },
  { ratio: '1.272', color: '#a78bfa', enabled: false },
  { ratio: '1.618', color: '#f472b6', enabled: false },
];

export const DEFAULT_FIB_EXTENSION_LEVELS: readonly FibLevelConfig[] = [
  { ratio: '0', color: '#94a3b8', enabled: true },
  { ratio: '0.382', color: '#fb923c', enabled: true },
  { ratio: '0.5', color: '#facc15', enabled: true },
  { ratio: '0.618', color: '#4ade80', enabled: true },
  { ratio: '1', color: '#38bdf8', enabled: true },
  { ratio: '1.272', color: '#a78bfa', enabled: true },
  { ratio: '1.618', color: '#f472b6', enabled: true },
  { ratio: '2.618', color: '#fb7185', enabled: false },
];

export const DRAWING_TOOL_META: Record<PersistedDrawingTool, DrawingToolMetadata> = {
  trendline: {
    toolType: 'trendline',
    label: 'Trendline',
    shortLabel: 'Trend',
    requiredAnchors: 2,
    defaultNamePrefix: 'Trendline',
    hasFill: false,
    hasText: false,
    hasFibLevels: false,
    hasExtend: true,
  },
  ray: {
    toolType: 'ray',
    label: 'Ray',
    shortLabel: 'Ray',
    requiredAnchors: 2,
    defaultNamePrefix: 'Ray',
    hasFill: false,
    hasText: false,
    hasFibLevels: false,
    hasExtend: false,
  },
  horizontal_line: {
    toolType: 'horizontal_line',
    label: 'Horizontal Line',
    shortLabel: 'H-Line',
    requiredAnchors: 1,
    defaultNamePrefix: 'Horizontal Line',
    hasFill: false,
    hasText: false,
    hasFibLevels: false,
    hasExtend: false,
  },
  vertical_line: {
    toolType: 'vertical_line',
    label: 'Vertical Line',
    shortLabel: 'V-Line',
    requiredAnchors: 1,
    defaultNamePrefix: 'Vertical Line',
    hasFill: false,
    hasText: false,
    hasFibLevels: false,
    hasExtend: false,
  },
  rectangle: {
    toolType: 'rectangle',
    label: 'Rectangle',
    shortLabel: 'Rect',
    requiredAnchors: 2,
    defaultNamePrefix: 'Rectangle',
    hasFill: true,
    hasText: false,
    hasFibLevels: false,
    hasExtend: false,
  },
  parallel_channel: {
    toolType: 'parallel_channel',
    label: 'Parallel Channel',
    shortLabel: 'Channel',
    requiredAnchors: 3,
    defaultNamePrefix: 'Channel',
    hasFill: true,
    hasText: false,
    hasFibLevels: false,
    hasExtend: true,
  },
  fib_retracement: {
    toolType: 'fib_retracement',
    label: 'Fib Retracement',
    shortLabel: 'Fib Ret',
    requiredAnchors: 2,
    defaultNamePrefix: 'Fib Retracement',
    hasFill: false,
    hasText: false,
    hasFibLevels: true,
    hasExtend: true,
  },
  fib_extension: {
    toolType: 'fib_extension',
    label: 'Fib Extension',
    shortLabel: 'Fib Ext',
    requiredAnchors: 3,
    defaultNamePrefix: 'Fib Extension',
    hasFill: false,
    hasText: false,
    hasFibLevels: true,
    hasExtend: true,
  },
  text: {
    toolType: 'text',
    label: 'Text Annotation',
    shortLabel: 'Text',
    requiredAnchors: 1,
    defaultNamePrefix: 'Text',
    hasFill: true,
    hasText: true,
    hasFibLevels: false,
    hasExtend: false,
  },
  arrow: {
    toolType: 'arrow',
    label: 'Arrow',
    shortLabel: 'Arrow',
    requiredAnchors: 2,
    defaultNamePrefix: 'Arrow',
    hasFill: false,
    hasText: false,
    hasFibLevels: false,
    hasExtend: false,
  },
};

export const DRAWING_COLOR_PALETTE: readonly string[] = [
  '#2962ff',
  '#38bdf8',
  '#22c55e',
  '#ef4444',
  '#f59e0b',
  '#a855f7',
  '#ec4899',
  '#f8fafc',
  '#94a3b8',
];

export const DEFAULT_BASE_DRAWING_PROPS: DrawingProps = {
  color: '#2962ff',
  width: 2,
  dash: 'solid',
  opacity: 1,
  fillColor: '#2962ff',
  fillOpacity: 0.16,
  fontSize: 13,
  text: 'Note',
  extendLeft: false,
  extendRight: false,
  showPriceLabels: true,
  showPercentLabels: true,
  fibLevels: [...DEFAULT_FIB_RETRACEMENT_LEVELS],
};

export interface DrawingHandlePoint {
  index: number;
  x: number;
  y: number;
  cursor: string;
}

export interface ChartTimeMetrics {
  bars: readonly ChartBar[];
  barSpacing: number;
  lastBarTimeSec: number | null;
  lastBarX: number | null;
  timeframeSeconds: number;
  plotWidth: number;
  plotHeight: number;
  timeToCoordinate: (timeSec: number) => number | null;
  coordinateToTime: (x: number) => number | null;
  logicalToCoordinate: (logicalIndex: number) => number | null;
  coordinateToLogical: (x: number) => number | null;
  priceToCoordinate: (price: number) => number | null;
  coordinateToPrice: (y: number) => number | null;
}

export interface ActiveDrawingDraft {
  toolType: PersistedDrawingTool | 'measure';
  anchors: DrawingAnchorSchema[];
  previewAnchor: DrawingAnchorSchema | null;
}

export interface MeasureMetrics {
  priceDeltaStr: string;
  percentDeltaStr: string;
  pipsDeltaStr: string;
  barCount: number;
  durationLabel: string;
  isPositive: boolean;
}

export interface DrawingOverlaySnapshot {
  drawings: readonly ChartDrawingSchema[];
  toolDefaults?: Record<string, Partial<DrawingProps>>;
  selectedIds: ReadonlySet<string>;
  hoveredDrawingId: string | null;
  hoveredHandleIndex: number | null;
  activeDraft: ActiveDrawingDraft | null;
  activeMeasureResult: { anchors: [DrawingAnchorSchema, DrawingAnchorSchema]; metrics: MeasureMetrics } | null;
  magnetPreviewPoint: { timeSec: number; price: number } | null;
  currentTimeframe: Timeframe;
  bars: readonly ChartBar[];
  timeframeSeconds: number;
  digits: number;
  pipSize: string;
  tickSize: string;
  theme: 'dark' | 'light';
  displayTimezone?: string;
  readOnly: boolean;
}

export type DrawingHitResult =
  | {
      kind: 'handle';
      drawingId: string;
      anchorIndex: number;
      cursor: string;
    }
  | {
      kind: 'body';
      drawingId: string;
      locked: boolean;
      cursor: string;
    };

export interface DrawingScope {
  scopeType: DrawingScopeType;
  sessionId: string | null;
  symbol: string;
  readOnly: boolean;
}

export interface DrawingStoreState {
  scope: DrawingScope;
  drawings: ChartDrawingSchema[];
  toolDefaults: Record<string, Partial<DrawingProps>>;
  selectedIds: string[];
  activeTool: RailDrawingTool;
  stickyTool: boolean;
  magnetEnabled: boolean;
  draft: ActiveDrawingDraft | null;
  measureResult: {
    anchors: [DrawingAnchorSchema, DrawingAnchorSchema];
    metrics: MeasureMetrics;
  } | null;
  canUndo: boolean;
  canRedo: boolean;
  hasClipboard: boolean;
  loading: boolean;
  saving: boolean;
  lastError: string | null;
}
