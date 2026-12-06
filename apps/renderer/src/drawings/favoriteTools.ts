import {
  AlignJustify,
  ArrowDownRight,
  ArrowUpRight,
  GitBranch,
  Layers,
  Minus,
  MoveRight,
  MoveUpRight,
  Ruler,
  SeparatorVertical,
  Slash,
  Square,
  Type,
  type LucideIcon,
} from 'lucide-react';
import {
  FAVORITE_BAR_POS_NEW_KEY,
  FAVORITE_BAR_VISIBLE_NEW_KEY,
  FAVORITE_TOOLS_NEW_KEY,
  migrateLegacyLocalStorageKeys,
} from '../utils/storageKeys';
import type { PersistedDrawingTool, RailDrawingTool } from './types';

export type ChartPlanningTool = 'long' | 'short' | null;

export type FavoriteToolId =
  | 'long'
  | 'short'
  | 'measure'
  | PersistedDrawingTool;

export type ToolGroupId = 'position' | 'lines' | 'shapes';

export interface ChartToolSpec {
  id: FavoriteToolId;
  kind: 'planning' | 'drawing';
  group: ToolGroupId;
  label: string;
  shortcut: string;
  icon: LucideIcon;
  persisted: boolean;
  readOnlyAllowed: boolean;
  testId: string;
}

export const TOOL_GROUP_LABELS: Record<ToolGroupId, string> = {
  position: 'Position & Measure',
  lines: 'Trend Lines',
  shapes: 'Shapes, Fibonacci & Text',
};

export const FAVORABLE_TOOL_SPECS: readonly ChartToolSpec[] = [
  {
    id: 'long',
    kind: 'planning',
    group: 'position',
    label: 'Long Position Tool',
    shortcut: 'Quick Plan',
    icon: ArrowUpRight,
    persisted: false,
    readOnlyAllowed: false,
    testId: 'tool-long-position',
  },
  {
    id: 'short',
    kind: 'planning',
    group: 'position',
    label: 'Short Position Tool',
    shortcut: 'Quick Plan',
    icon: ArrowDownRight,
    persisted: false,
    readOnlyAllowed: false,
    testId: 'tool-short-position',
  },
  {
    id: 'trendline',
    kind: 'drawing',
    group: 'lines',
    label: 'Trendline',
    shortcut: 'Alt+T',
    icon: Slash,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-trendline',
  },
  {
    id: 'ray',
    kind: 'drawing',
    group: 'lines',
    label: 'Ray',
    shortcut: 'Alt+Y',
    icon: MoveUpRight,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-ray',
  },
  {
    id: 'horizontal_line',
    kind: 'drawing',
    group: 'lines',
    label: 'Horizontal Line',
    shortcut: 'Alt+H',
    icon: Minus,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-horizontal_line',
  },
  {
    id: 'vertical_line',
    kind: 'drawing',
    group: 'lines',
    label: 'Vertical Line',
    shortcut: 'Alt+V',
    icon: SeparatorVertical,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-vertical_line',
  },
  {
    id: 'rectangle',
    kind: 'drawing',
    group: 'shapes',
    label: 'Rectangle',
    shortcut: 'Alt+B',
    icon: Square,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-rectangle',
  },
  {
    id: 'parallel_channel',
    kind: 'drawing',
    group: 'shapes',
    label: 'Parallel Channel',
    shortcut: 'Alt+C',
    icon: Layers,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-parallel_channel',
  },
  {
    id: 'fib_retracement',
    kind: 'drawing',
    group: 'shapes',
    label: 'Fib Retracement',
    shortcut: 'Alt+F',
    icon: AlignJustify,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-fib_retracement',
  },
  {
    id: 'fib_extension',
    kind: 'drawing',
    group: 'shapes',
    label: 'Fib Extension',
    shortcut: 'Alt+E',
    icon: GitBranch,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-fib_extension',
  },
  {
    id: 'arrow',
    kind: 'drawing',
    group: 'shapes',
    label: 'Arrow',
    shortcut: 'Alt+A',
    icon: MoveRight,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-arrow',
  },
  {
    id: 'text',
    kind: 'drawing',
    group: 'shapes',
    label: 'Text Annotation',
    shortcut: 'Alt+N',
    icon: Type,
    persisted: true,
    readOnlyAllowed: false,
    testId: 'tool-text',
  },
  {
    id: 'measure',
    kind: 'drawing',
    group: 'position',
    label: 'Measure range',
    shortcut: 'Alt+M',
    icon: Ruler,
    persisted: false,
    readOnlyAllowed: true,
    testId: 'tool-measure',
  },
];

export const TOOL_SPEC_BY_ID: ReadonlyMap<FavoriteToolId, ChartToolSpec> = new Map(
  FAVORABLE_TOOL_SPECS.map((spec) => [spec.id, spec]),
);

export const FAVORITE_TOOLS_STORAGE_KEY = FAVORITE_TOOLS_NEW_KEY;
export const FAVORITE_BAR_VISIBLE_KEY = FAVORITE_BAR_VISIBLE_NEW_KEY;
export const FAVORITE_BAR_POS_KEY = FAVORITE_BAR_POS_NEW_KEY;

export interface ToolSelectionContext {
  activePlanningTool: ChartPlanningTool;
  activeDrawingTool: RailDrawingTool;
  stickyDrawingTool: boolean;
  canUsePlanningTool: boolean;
  planningDisabledReason: string;
  drawingsReadOnly: boolean;
  onSelectPlanningTool?: (tool: ChartPlanningTool) => void;
  onSelectDrawingTool?: (tool: RailDrawingTool, sticky?: boolean) => void;
}

export function isToolSpecActive(spec: ChartToolSpec, ctx: ToolSelectionContext): boolean {
  if (spec.kind === 'planning') {
    return ctx.activePlanningTool === spec.id;
  }
  return ctx.activePlanningTool === null && ctx.activeDrawingTool === spec.id;
}

export function isToolSpecDisabled(spec: ChartToolSpec, ctx: ToolSelectionContext): boolean {
  if (spec.kind === 'planning') {
    return !ctx.canUsePlanningTool;
  }
  return ctx.drawingsReadOnly && !spec.readOnlyAllowed;
}

export function getToolSpecTooltip(spec: ChartToolSpec, ctx: ToolSelectionContext): string {
  if (spec.kind === 'planning') {
    if (!ctx.canUsePlanningTool) return ctx.planningDisabledReason;
    return spec.id === 'long'
      ? 'Long Position Planning Tool — click chart to plan Buy risk/reward'
      : 'Short Position Planning Tool — click chart to plan Sell risk/reward';
  }
  if (ctx.drawingsReadOnly && !spec.readOnlyAllowed) {
    return `${spec.label} (disabled in read-only ended session)`;
  }
  if (!spec.persisted) {
    return `${spec.label} (${spec.shortcut}) — temporary price, pips, %, bars, duration`;
  }
  const active = isToolSpecActive(spec, ctx);
  const stickySuffix =
    active && ctx.stickyDrawingTool
      ? ' · Locked active (Esc to exit)'
      : ' · Double-click to keep active';
  return `${spec.label} (${spec.shortcut})${stickySuffix}`;
}

export function activateToolSpec(
  spec: ChartToolSpec,
  ctx: ToolSelectionContext,
  sticky = false,
): void {
  if (isToolSpecDisabled(spec, ctx)) return;
  if (spec.kind === 'planning') {
    const planId = spec.id === 'long' ? 'long' : 'short';
    ctx.onSelectDrawingTool?.('cursor', false);
    ctx.onSelectPlanningTool?.(ctx.activePlanningTool === planId ? null : planId);
    return;
  }
  ctx.onSelectPlanningTool?.(null);
  const toolId = spec.id as RailDrawingTool;
  const nextSticky = sticky && spec.persisted;
  ctx.onSelectDrawingTool?.(
    !nextSticky && ctx.activeDrawingTool === toolId ? 'cursor' : toolId,
    nextSticky,
  );
}

export function loadFavoriteTools(): FavoriteToolId[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    migrateLegacyLocalStorageKeys();
    const raw = window.localStorage.getItem(FAVORITE_TOOLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: FavoriteToolId[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && TOOL_SPEC_BY_ID.has(item as FavoriteToolId)) {
        const id = item as FavoriteToolId;
        if (!out.includes(id)) out.push(id);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveFavoriteTools(tools: readonly FavoriteToolId[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FAVORITE_TOOLS_STORAGE_KEY, JSON.stringify(tools));
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

export function loadFavoritesBarVisible(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  try {
    migrateLegacyLocalStorageKeys();
    const raw = window.localStorage.getItem(FAVORITE_BAR_VISIBLE_KEY);
    return raw !== '0';
  } catch {
    return true;
  }
}

export function saveFavoritesBarVisible(visible: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FAVORITE_BAR_VISIBLE_KEY, visible ? '1' : '0');
  } catch {
    // Ignore storage restrictions
  }
}

export function loadFavoritesBarPos(): { x: number; y: number } {
  if (typeof window === 'undefined' || !window.localStorage) return { x: 0, y: 0 };
  try {
    migrateLegacyLocalStorageKeys();
    const raw = window.localStorage.getItem(FAVORITE_BAR_POS_KEY);
    if (!raw) return { x: 0, y: 0 };
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      'x' in parsed &&
      'y' in parsed &&
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
    return { x: 0, y: 0 };
  } catch {
    return { x: 0, y: 0 };
  }
}

export function saveFavoritesBarPos(pos: { x: number; y: number }): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FAVORITE_BAR_POS_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage restrictions
  }
}

export function toggleFavoriteToolInList(
  current: readonly FavoriteToolId[],
  id: FavoriteToolId,
): FavoriteToolId[] {
  if (current.includes(id)) {
    return current.filter((item) => item !== id);
  }
  return [...current, id];
}
