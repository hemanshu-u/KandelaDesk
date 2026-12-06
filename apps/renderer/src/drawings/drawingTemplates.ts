import type { DrawingToolType } from '@kandeladesk/shared-types';
import { DRAWING_TEMPLATES_NEW_KEY, migrateLegacyLocalStorageKeys } from '../utils/storageKeys';
import { DRAWING_TOOL_META, type DrawingProps } from './types';

export const DRAWING_TEMPLATES_STORAGE_KEY = DRAWING_TEMPLATES_NEW_KEY;

export interface DrawingStyleTemplate {
  id: string;
  name: string;
  toolType: DrawingToolType;
  props: Partial<DrawingProps>;
  updatedAt: string;
}

const DEFAULT_STARTER_TEMPLATES: readonly DrawingStyleTemplate[] = [
  {
    id: 'tpl-rect-buy-starter',
    name: 'BUY',
    toolType: 'rectangle',
    props: {
      color: '#22c55e',
      fillColor: '#22c55e',
      fillOpacity: 0.2,
      opacity: 1,
      width: 2,
      dash: 'solid',
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'tpl-rect-sell-starter',
    name: 'SELL',
    toolType: 'rectangle',
    props: {
      color: '#ef4444',
      fillColor: '#ef4444',
      fillOpacity: 0.2,
      opacity: 1,
      width: 2,
      dash: 'solid',
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

let inMemoryFallbackTemplates: DrawingStyleTemplate[] | null = null;

function canUseLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function normalizeStylePatch(
  toolType: DrawingToolType,
  raw: Record<string, unknown> | Partial<DrawingProps> | null | undefined,
): Partial<DrawingProps> {
  if (!raw || typeof raw !== 'object') return {};
  const meta = DRAWING_TOOL_META[toolType];
  const patch: Partial<DrawingProps> = {};
  if (typeof raw.color === 'string' && raw.color.trim()) patch.color = raw.color;
  if (typeof raw.width === 'number' && Number.isFinite(raw.width)) patch.width = raw.width;
  if (raw.dash === 'solid' || raw.dash === 'dashed' || raw.dash === 'dotted') {
    patch.dash = raw.dash;
  }
  if (typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)) patch.opacity = raw.opacity;
  if (meta.hasFill) {
    if (typeof raw.fillColor === 'string' && raw.fillColor.trim()) patch.fillColor = raw.fillColor;
    if (typeof raw.fillOpacity === 'number' && Number.isFinite(raw.fillOpacity)) {
      patch.fillOpacity = raw.fillOpacity;
    }
  }
  if (meta.hasExtend) {
    if (typeof raw.extendLeft === 'boolean') patch.extendLeft = raw.extendLeft;
    if (typeof raw.extendRight === 'boolean') patch.extendRight = raw.extendRight;
  }
  if (typeof raw.showPriceLabels === 'boolean') patch.showPriceLabels = raw.showPriceLabels;
  if (meta.hasFibLevels) {
    if (typeof raw.showPercentLabels === 'boolean') patch.showPercentLabels = raw.showPercentLabels;
    if (Array.isArray(raw.fibLevels)) {
      patch.fibLevels = raw.fibLevels
        .filter(
          (lvl): lvl is { ratio: string; color: string; enabled: boolean } =>
            Boolean(lvl) &&
            typeof lvl === 'object' &&
            typeof (lvl as { ratio?: unknown }).ratio === 'string' &&
            typeof (lvl as { color?: unknown }).color === 'string' &&
            typeof (lvl as { enabled?: unknown }).enabled === 'boolean',
        )
        .map((lvl) => ({ ...lvl }));
    }
  }
  if (meta.hasText && typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize)) {
    patch.fontSize = raw.fontSize;
  }
  return patch;
}

/** Extract only transferable style props for a tool template (never geometric anchors or note text). */
export function extractTemplateStyleProps(
  toolType: DrawingToolType,
  props: DrawingProps,
): Partial<DrawingProps> {
  return normalizeStylePatch(toolType, props);
}

function readAllStoredTemplates(): DrawingStyleTemplate[] {
  if (!canUseLocalStorage()) {
    if (inMemoryFallbackTemplates === null) {
      inMemoryFallbackTemplates = DEFAULT_STARTER_TEMPLATES.map((t) => ({
        ...t,
        props: { ...t.props },
      }));
    }
    return inMemoryFallbackTemplates;
  }

  try {
    migrateLegacyLocalStorageKeys();
    const raw = window.localStorage.getItem(DRAWING_TEMPLATES_STORAGE_KEY);
    if (raw === null) {
      const seeded = DEFAULT_STARTER_TEMPLATES.map((t) => ({
        ...t,
        props: { ...t.props },
      }));
      window.localStorage.setItem(DRAWING_TEMPLATES_STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: DrawingStyleTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const toolType = rec.toolType as DrawingToolType;
      if (!id || !name || !(toolType in DRAWING_TOOL_META)) continue;
      valid.push({
        id,
        name,
        toolType,
        props: normalizeStylePatch(toolType, rec.props as Record<string, unknown> | undefined),
        updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString(),
      });
    }
    return valid;
  } catch {
    return [];
  }
}

function writeAllStoredTemplates(list: DrawingStyleTemplate[]): void {
  inMemoryFallbackTemplates = list;
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.setItem(DRAWING_TEMPLATES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadDrawingTemplates(toolType?: DrawingToolType): DrawingStyleTemplate[] {
  const all = readAllStoredTemplates();
  return toolType ? all.filter((item) => item.toolType === toolType) : all;
}

export function saveDrawingTemplate(
  toolType: DrawingToolType,
  rawName: string,
  sourceProps: DrawingProps,
): DrawingStyleTemplate[] {
  const cleanName = rawName.trim();
  if (!cleanName) return loadDrawingTemplates(toolType);

  const all = [...readAllStoredTemplates()];
  const normalizedKey = cleanName.toLowerCase();
  const nextStyle = extractTemplateStyleProps(toolType, sourceProps);
  const nowIso = new Date().toISOString();

  const existingIdx = all.findIndex(
    (item) => item.toolType === toolType && item.name.trim().toLowerCase() === normalizedKey,
  );
  if (existingIdx >= 0) {
    const existing = all[existingIdx];
    if (existing) {
      all[existingIdx] = {
        ...existing,
        name: cleanName,
        props: nextStyle,
        updatedAt: nowIso,
      };
    }
  } else {
    all.push({
      id: `tpl-${toolType}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      toolType,
      props: nextStyle,
      updatedAt: nowIso,
    });
  }

  writeAllStoredTemplates(all);
  return all.filter((item) => item.toolType === toolType);
}

export function deleteDrawingTemplate(
  templateId: string,
  toolType?: DrawingToolType,
): DrawingStyleTemplate[] {
  const nextAll = readAllStoredTemplates().filter((item) => item.id !== templateId);
  writeAllStoredTemplates(nextAll);
  return toolType ? nextAll.filter((item) => item.toolType === toolType) : nextAll;
}
