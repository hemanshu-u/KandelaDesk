import type {
  ChartDrawingSchema,
  DrawingAnchorSchema,
  DrawingBatchItem,
  DrawingToolType,
  Timeframe,
} from '@kandeladesk/shared-types';
import { parseDecimal, snapPriceToTick } from '../trading/decimalMath';
import { KandelaApiError, type KandelaApiClient } from '../api/client';
import { epochSecToIsoUtc, isoUtcToEpochSec, normalizeDrawingProps } from './drawingMath';
import {
  DRAWING_TOOL_META,
  type ActiveDrawingDraft,
  type DrawingProps,
  type DrawingScope,
  type DrawingStoreState,
  type MeasureMetrics,
  type PersistedDrawingTool,
  type RailDrawingTool,
} from './types';

const MAX_UNDO_DEPTH = 100;
const AUTOSAVE_DEBOUNCE_MS = 150;

function cloneAnchors(anchors: readonly DrawingAnchorSchema[]): DrawingAnchorSchema[] {
  return anchors.map((a) => ({ time_utc: a.time_utc, price: a.price }));
}

function clonePropsFast(props: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!props) return {};
  const next: Record<string, unknown> = { ...props };
  if (Array.isArray(next.fibLevels)) {
    next.fibLevels = next.fibLevels.map((lvl) =>
      lvl && typeof lvl === 'object' ? { ...(lvl as Record<string, unknown>) } : lvl,
    );
  }
  return next;
}

function cloneDrawing(d: ChartDrawingSchema): ChartDrawingSchema {
  return {
    ...d,
    anchors: cloneAnchors(d.anchors),
    props: clonePropsFast(d.props),
    visible_timeframes: d.visible_timeframes ? [...d.visible_timeframes] : [],
  };
}

function cloneDrawingsList(list: readonly ChartDrawingSchema[]): ChartDrawingSchema[] {
  return [...list];
}

function drawingsEqualContent(a: ChartDrawingSchema, b: ChartDrawingSchema): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.z_order !== b.z_order ||
    a.locked !== b.locked ||
    a.hidden !== b.hidden ||
    a.anchors.length !== b.anchors.length
  ) {
    return false;
  }
  for (let i = 0; i < a.anchors.length; i += 1) {
    const aa = a.anchors[i];
    const bb = b.anchors[i];
    if (!aa || !bb || aa.time_utc !== bb.time_utc || aa.price !== bb.price) {
      return false;
    }
  }
  const tfsA = a.visible_timeframes ?? [];
  const tfsB = b.visible_timeframes ?? [];
  if (tfsA.length !== tfsB.length) return false;
  for (let i = 0; i < tfsA.length; i += 1) {
    if (tfsA[i] !== tfsB[i]) return false;
  }
  if (a.props === b.props) return true;
  return JSON.stringify(a.props ?? {}) === JSON.stringify(b.props ?? {});
}

function generateDrawingId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `drw-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function sortAndNormalizeZOrder(list: ChartDrawingSchema[]): ChartDrawingSchema[] {
  return list.map((d, idx) => (d.z_order === idx ? d : { ...d, z_order: idx }));
}

interface UndoSnapshot {
  drawings: ChartDrawingSchema[];
  selectedIds: string[];
}

export class DrawingStore {
  private state: DrawingStoreState;
  private readonly listeners = new Set<() => void>();
  private apiClient: KandelaApiClient | null;
  private undoStack: UndoSnapshot[] = [];
  private redoStack: UndoSnapshot[] = [];
  private clipboard: ChartDrawingSchema[] = [];
  private persistedMap = new Map<string, ChartDrawingSchema>();
  private transientBeforeSnapshot: UndoSnapshot | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private inflightFlush: Promise<void> | null = null;
  private loadSeq = 0;
  private saveGeneration = 0;
  private pendingScopeKey: string | null = null;

  constructor(apiClient: KandelaApiClient | null = null) {
    this.apiClient = apiClient;
    this.state = {
      scope: {
        scopeType: 'explorer',
        sessionId: null,
        symbol: '',
        readOnly: false,
      },
      drawings: [],
      toolDefaults: {},
      selectedIds: [],
      activeTool: 'cursor',
      stickyTool: false,
      magnetEnabled: false,
      draft: null,
      measureResult: null,
      canUndo: false,
      canRedo: false,
      hasClipboard: false,
      loading: false,
      saving: false,
      lastError: null,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DrawingStoreState => this.state;

  private emit(): void {
    this.state = {
      ...this.state,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      hasClipboard: this.clipboard.length > 0,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  setApiClient(client: KandelaApiClient | null): void {
    this.apiClient = client;
  }

  async setScope(scope: DrawingScope): Promise<void> {
    const normSymbol = scope.symbol.trim().toUpperCase();
    const normScope: DrawingScope = {
      scopeType: scope.scopeType,
      sessionId: scope.scopeType === 'session' ? scope.sessionId : null,
      symbol: normSymbol,
      readOnly: scope.readOnly,
    };

    const prev = this.state.scope;
    const scopeKey = `${normScope.scopeType}|${normScope.sessionId ?? ''}|${normScope.symbol}`;
    const sameTarget =
      prev.scopeType === normScope.scopeType &&
      prev.sessionId === normScope.sessionId &&
      prev.symbol === normScope.symbol;

    if (sameTarget || this.pendingScopeKey === scopeKey) {
      if (prev.readOnly !== normScope.readOnly) {
        this.state = {
          ...this.state,
          scope: normScope,
          draft: normScope.readOnly ? null : this.state.draft,
          activeTool: normScope.readOnly ? 'cursor' : this.state.activeTool,
        };
        this.emit();
      }
      return;
    }

    this.pendingScopeKey = scopeKey;
    // Flush any pending saves for the old scope cleanly before switching.
    await this.flush();
    if (this.pendingScopeKey !== scopeKey) return;

    this.undoStack = [];
    this.redoStack = [];
    this.transientBeforeSnapshot = null;
    this.persistedMap.clear();

    if (!normSymbol || (normScope.scopeType === 'session' && !normScope.sessionId)) {
      this.pendingScopeKey = null;
      this.state = {
        ...this.state,
        scope: normScope,
        drawings: [],
        selectedIds: [],
        draft: null,
        measureResult: null,
        loading: false,
        lastError: null,
      };
      this.emit();
      return;
    }

    const reqSeq = ++this.loadSeq;
    this.pendingScopeKey = null;
    this.state = {
      ...this.state,
      scope: normScope,
      drawings: [],
      selectedIds: [],
      draft: null,
      measureResult: null,
      loading: true,
      lastError: null,
    };
    this.emit();

    if (!this.apiClient || typeof this.apiClient.listDrawings !== 'function') {
      this.state = { ...this.state, loading: false };
      this.emit();
      return;
    }

    try {
      const resp = await this.apiClient.listDrawings({
        scopeType: normScope.scopeType,
        sessionId: normScope.sessionId,
        symbol: normSymbol,
      });
      if (reqSeq !== this.loadSeq) return;

      const sorted = sortAndNormalizeZOrder(resp.drawings);
      this.persistedMap = new Map(sorted.map((d) => [d.id, cloneDrawing(d)]));
      this.state = {
        ...this.state,
        drawings: sorted,
        toolDefaults: resp.tool_defaults as Record<string, Partial<DrawingProps>>,
        loading: false,
        lastError: null,
      };
      this.emit();
    } catch (err) {
      if (reqSeq !== this.loadSeq) return;
      this.state = {
        ...this.state,
        loading: false,
        lastError: err instanceof Error ? err.message : 'Failed to load chart drawings.',
      };
      this.emit();
    }
  }

  /** Replace drawings in store directly (useful for hydration/tests). */
  hydrateDrawings(drawings: readonly ChartDrawingSchema[], markPersisted = false): void {
    const sorted = sortAndNormalizeZOrder([...drawings]);
    if (markPersisted) {
      this.persistedMap = new Map(sorted.map((d) => [d.id, cloneDrawing(d)]));
    }
    this.state = {
      ...this.state,
      drawings: sorted,
    };
    this.emit();
  }

  setActiveTool(tool: RailDrawingTool, sticky = false): void {
    if (this.state.scope.readOnly && tool !== 'cursor' && tool !== 'measure') {
      return;
    }
    this.state = {
      ...this.state,
      activeTool: tool,
      stickyTool: tool === 'cursor' || tool === 'measure' ? false : sticky,
      selectedIds: tool === 'cursor' ? this.state.selectedIds : [],
      draft: null,
      measureResult: tool === 'measure' ? this.state.measureResult : null,
    };
    this.emit();
  }

  setMagnetEnabled(enabled: boolean): void {
    if (this.state.magnetEnabled === enabled) return;
    this.state = {
      ...this.state,
      magnetEnabled: enabled,
    };
    this.emit();
  }

  toggleMagnet(): void {
    this.setMagnetEnabled(!this.state.magnetEnabled);
  }

  setDraft(draft: ActiveDrawingDraft | null): void {
    this.state = {
      ...this.state,
      draft,
    };
    this.emit();
  }

  setMeasureResult(
    result: { anchors: [DrawingAnchorSchema, DrawingAnchorSchema]; metrics: MeasureMetrics } | null,
  ): void {
    this.state = {
      ...this.state,
      measureResult: result,
    };
    this.emit();
  }

  cancelDraftOrTool(): void {
    if (this.state.draft || this.state.measureResult) {
      this.state = {
        ...this.state,
        draft: null,
        measureResult: null,
      };
      this.emit();
      return;
    }
    if (this.state.activeTool !== 'cursor') {
      this.state = {
        ...this.state,
        activeTool: 'cursor',
        stickyTool: false,
      };
      this.emit();
      return;
    }
    if (this.state.selectedIds.length > 0) {
      this.state = {
        ...this.state,
        selectedIds: [],
      };
      this.emit();
    }
  }

  selectOnly(drawingId: string | null): void {
    const next =
      drawingId && this.state.drawings.some((d) => d.id === drawingId) ? [drawingId] : [];
    if (
      next.length === this.state.selectedIds.length &&
      next.every((id, idx) => this.state.selectedIds[idx] === id)
    ) {
      return;
    }
    this.state = {
      ...this.state,
      selectedIds: next,
    };
    this.emit();
  }

  toggleSelect(drawingId: string): void {
    if (!this.state.drawings.some((d) => d.id === drawingId)) return;
    const exists = this.state.selectedIds.includes(drawingId);
    const next = exists
      ? this.state.selectedIds.filter((id) => id !== drawingId)
      : [...this.state.selectedIds, drawingId];
    this.state = {
      ...this.state,
      selectedIds: next,
    };
    this.emit();
  }

  clearSelection(): void {
    if (this.state.selectedIds.length === 0) return;
    this.state = { ...this.state, selectedIds: [] };
    this.emit();
  }

  private pushUndoSnapshot(before: UndoSnapshot): void {
    this.undoStack.push({
      drawings: cloneDrawingsList(before.drawings),
      selectedIds: [...before.selectedIds],
    });
    if (this.undoStack.length > MAX_UNDO_DEPTH) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.saveGeneration += 1;
    this.scheduleSave();
  }

  createDrawing(params: {
    toolType: PersistedDrawingTool;
    anchors: DrawingAnchorSchema[];
    name?: string;
    props?: Partial<DrawingProps>;
    visibleTimeframes?: Timeframe[];
  }): ChartDrawingSchema | null {
    const { scope } = this.state;
    if (scope.readOnly || !scope.symbol) return null;
    if (scope.scopeType === 'session' && !scope.sessionId) return null;

    const meta = DRAWING_TOOL_META[params.toolType];
    if (params.anchors.length !== meta.requiredAnchors) {
      return null;
    }

    const nowIso = new Date().toISOString();
    const defaultProps = normalizeDrawingProps(
      params.toolType,
      params.props as Record<string, unknown> | undefined,
      this.state.toolDefaults[params.toolType],
    );

    const existingCountForTool =
      this.state.drawings.filter((d) => d.tool_type === params.toolType).length + 1;
    const nextDrawing: ChartDrawingSchema = {
      id: generateDrawingId(),
      schema_version: 1,
      scope_type: scope.scopeType,
      session_id: scope.scopeType === 'session' ? scope.sessionId : null,
      symbol: scope.symbol,
      tool_type: params.toolType,
      name: params.name?.trim() || `${meta.defaultNamePrefix} ${existingCountForTool}`,
      anchors: cloneAnchors(params.anchors),
      props: { ...defaultProps },
      visible_timeframes: params.visibleTimeframes ? [...params.visibleTimeframes] : [],
      z_order: this.state.drawings.length,
      locked: false,
      hidden: false,
      created_at_utc: nowIso,
      updated_at_utc: nowIso,
    };

    const before: UndoSnapshot = {
      drawings: cloneDrawingsList(this.state.drawings),
      selectedIds: [...this.state.selectedIds],
    };
    const updated = sortAndNormalizeZOrder([...this.state.drawings, nextDrawing]);
    this.pushUndoSnapshot(before);

    this.state = {
      ...this.state,
      drawings: updated,
      selectedIds: [nextDrawing.id],
      draft: null,
      activeTool: this.state.stickyTool ? this.state.activeTool : 'cursor',
    };
    this.emit();
    return nextDrawing;
  }

  beginInteractiveEdit(): void {
    if (this.state.scope.readOnly || this.transientBeforeSnapshot) return;
    this.transientBeforeSnapshot = {
      drawings: cloneDrawingsList(this.state.drawings),
      selectedIds: [...this.state.selectedIds],
    };
  }

  updateAnchorsTransient(drawingId: string, nextAnchors: DrawingAnchorSchema[]): void {
    if (this.state.scope.readOnly) return;
    const idx = this.state.drawings.findIndex((d) => d.id === drawingId);
    if (idx < 0) return;
    const target = this.state.drawings[idx];
    if (!target || target.locked) return;
    const expected = DRAWING_TOOL_META[target.tool_type].requiredAnchors;
    if (nextAnchors.length !== expected) return;

    const updated = [...this.state.drawings];
    updated[idx] = {
      ...target,
      anchors: cloneAnchors(nextAnchors),
      updated_at_utc: new Date().toISOString(),
    };
    this.state = {
      ...this.state,
      drawings: updated,
    };
    this.emit();
  }

  commitInteractiveEdit(): void {
    const before = this.transientBeforeSnapshot;
    this.transientBeforeSnapshot = null;
    if (!before) return;

    const changed =
      before.drawings.length !== this.state.drawings.length ||
      before.drawings.some((orig, idx) => {
        const curr = this.state.drawings[idx];
        return !curr || !drawingsEqualContent(orig, curr);
      });
    if (!changed) return;
    this.pushUndoSnapshot(before);
    this.emit();
  }

  cancelInteractiveEdit(): void {
    const before = this.transientBeforeSnapshot;
    this.transientBeforeSnapshot = null;
    if (!before) return;
    this.state = {
      ...this.state,
      drawings: before.drawings,
      selectedIds: before.selectedIds,
    };
    this.emit();
  }

  private mutateDrawings(mutator: (current: ChartDrawingSchema[]) => ChartDrawingSchema[]): void {
    if (this.state.scope.readOnly) return;
    const before: UndoSnapshot = {
      drawings: cloneDrawingsList(this.state.drawings),
      selectedIds: [...this.state.selectedIds],
    };
    const next = sortAndNormalizeZOrder(mutator(cloneDrawingsList(this.state.drawings)));
    const changed =
      before.drawings.length !== next.length ||
      before.drawings.some((orig, i) => !next[i] || !drawingsEqualContent(orig, next[i]));
    if (!changed) return;

    this.pushUndoSnapshot(before);
    const remainingIds = new Set(next.map((d) => d.id));
    this.state = {
      ...this.state,
      drawings: next,
      selectedIds: this.state.selectedIds.filter((id) => remainingIds.has(id)),
    };
    this.emit();
  }

  updateSelectedProps(patch: Partial<DrawingProps>): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) => {
        if (!selected.has(d.id) || d.locked) return d;
        const merged = normalizeDrawingProps(d.tool_type, {
          ...(d.props ?? {}),
          ...(patch as Record<string, unknown>),
        });
        return {
          ...d,
          props: { ...merged },
          updated_at_utc: nowIso,
        };
      }),
    );
  }

  /** Fast live slider/preview style update with zero undo spam or backend timer resets. */
  updateSelectedPropsTransient(patch: Partial<DrawingProps>): void {
    if (this.state.scope.readOnly || this.state.selectedIds.length === 0) return;
    const selected = new Set(this.state.selectedIds);
    const nowIso = new Date().toISOString();
    let changed = false;
    const updated = this.state.drawings.map((d) => {
      if (!selected.has(d.id) || d.locked) return d;
      changed = true;
      const merged = normalizeDrawingProps(d.tool_type, {
        ...(d.props ?? {}),
        ...(patch as Record<string, unknown>),
      });
      return {
        ...d,
        props: { ...merged },
        updated_at_utc: nowIso,
      };
    });
    if (!changed) return;
    this.state = {
      ...this.state,
      drawings: updated,
    };
    this.emit();
  }

  setVisibleTimeframesForSelection(timeframes: Timeframe[]): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) =>
        selected.has(d.id) && !d.locked
          ? { ...d, visible_timeframes: [...timeframes], updated_at_utc: nowIso }
          : d,
      ),
    );
  }

  renameDrawing(drawingId: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) =>
        d.id === drawingId && !d.locked ? { ...d, name: trimmed, updated_at_utc: nowIso } : d,
      ),
    );
  }

  toggleLockDrawing(drawingId: string): void {
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) =>
        d.id === drawingId ? { ...d, locked: !d.locked, updated_at_utc: nowIso } : d,
      ),
    );
  }

  toggleHideDrawing(drawingId: string): void {
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) =>
        d.id === drawingId ? { ...d, hidden: !d.hidden, updated_at_utc: nowIso } : d,
      ),
    );
  }

  toggleLockSelected(): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    const anyUnlocked = this.state.drawings.some((d) => selected.has(d.id) && !d.locked);
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) =>
        selected.has(d.id) ? { ...d, locked: anyUnlocked, updated_at_utc: nowIso } : d,
      ),
    );
  }

  toggleHideSelected(): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    const anyVisible = this.state.drawings.some((d) => selected.has(d.id) && !d.hidden);
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) =>
        selected.has(d.id) ? { ...d, hidden: anyVisible, updated_at_utc: nowIso } : d,
      ),
    );
  }

  toggleLockAll(): void {
    if (this.state.drawings.length === 0) return;
    const anyUnlocked = this.state.drawings.some((d) => !d.locked);
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) => ({ ...d, locked: anyUnlocked, updated_at_utc: nowIso })),
    );
  }

  toggleHideAll(): void {
    if (this.state.drawings.length === 0) return;
    const anyVisible = this.state.drawings.some((d) => !d.hidden);
    const nowIso = new Date().toISOString();
    this.mutateDrawings((list) =>
      list.map((d) => ({ ...d, hidden: anyVisible, updated_at_utc: nowIso })),
    );
  }

  deleteDrawing(drawingId: string): void {
    this.mutateDrawings((list) => list.filter((d) => d.id !== drawingId));
  }

  deleteSelected(): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    this.mutateDrawings((list) => list.filter((d) => !selected.has(d.id)));
  }

  deleteAll(): void {
    if (this.state.drawings.length === 0) return;
    this.mutateDrawings(() => []);
  }

  bringSelectedToFront(): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    this.mutateDrawings((list) => {
      const rest = list.filter((d) => !selected.has(d.id));
      const picked = list.filter((d) => selected.has(d.id));
      return [...rest, ...picked];
    });
  }

  sendSelectedToBack(): void {
    const selected = new Set(this.state.selectedIds);
    if (selected.size === 0) return;
    this.mutateDrawings((list) => {
      const picked = list.filter((d) => selected.has(d.id));
      const rest = list.filter((d) => !selected.has(d.id));
      return [...picked, ...rest];
    });
  }

  reorderDrawings(orderedIds: readonly string[]): void {
    const posMap = new Map(orderedIds.map((id, i) => [id, i]));
    this.mutateDrawings((list) =>
      [...list].sort((a, b) => {
        const ia = posMap.get(a.id);
        const ib = posMap.get(b.id);
        if (ia !== undefined && ib !== undefined) return ia - ib;
        if (ia !== undefined) return -1;
        if (ib !== undefined) return 1;
        return a.z_order - b.z_order;
      }),
    );
  }

  cloneSelected(timeframeSec = 60, tickSize = '0.01', digits = 2): ChartDrawingSchema[] {
    if (this.state.scope.readOnly) return [];
    const selected = new Set(this.state.selectedIds);
    const items = this.state.drawings.filter((d) => selected.has(d.id));
    if (items.length === 0) return [];
    return this.insertDuplicates(items, timeframeSec, tickSize, digits);
  }

  copySelected(): number {
    const selected = new Set(this.state.selectedIds);
    const picked = this.state.drawings.filter((d) => selected.has(d.id));
    if (picked.length === 0) return 0;
    this.clipboard = cloneDrawingsList(picked);
    this.emit();
    return picked.length;
  }

  pasteClipboard(timeframeSec = 60, tickSize = '0.01', digits = 2): ChartDrawingSchema[] {
    if (this.state.scope.readOnly || this.clipboard.length === 0) return [];
    return this.insertDuplicates(this.clipboard, timeframeSec, tickSize, digits);
  }

  private insertDuplicates(
    sources: readonly ChartDrawingSchema[],
    timeframeSec: number,
    tickSize: string,
    digits: number,
  ): ChartDrawingSchema[] {
    const { scope } = this.state;
    if (!scope.symbol || (scope.scopeType === 'session' && !scope.sessionId)) return [];

    const tick = parseDecimal(tickSize);
    const priceStep = tick && tick.gt(0) ? tick.times(4) : null;
    const nowIso = new Date().toISOString();

    const copies = sources.map((src) => {
      const shiftedAnchors = src.anchors.map((a) => {
        const nextT = epochSecToIsoUtc(isoUtcToEpochSec(a.time_utc) + timeframeSec);
        const pDec = parseDecimal(a.price);
        let nextP = a.price;
        if (pDec && priceStep) {
          const shifted = pDec.plus(priceStep);
          nextP = snapPriceToTick(shifted, tickSize, digits) ?? shifted.toFixed(digits);
        }
        return { time_utc: nextT, price: nextP };
      });
      return {
        ...cloneDrawing(src),
        id: generateDrawingId(),
        scope_type: scope.scopeType,
        session_id: scope.scopeType === 'session' ? scope.sessionId : null,
        symbol: scope.symbol,
        name: src.name ? `${src.name} (copy)` : 'Copy',
        anchors: shiftedAnchors,
        locked: false,
        created_at_utc: nowIso,
        updated_at_utc: nowIso,
      };
    });

    const before: UndoSnapshot = {
      drawings: cloneDrawingsList(this.state.drawings),
      selectedIds: [...this.state.selectedIds],
    };
    const updated = sortAndNormalizeZOrder([...this.state.drawings, ...copies]);
    this.pushUndoSnapshot(before);
    this.state = {
      ...this.state,
      drawings: updated,
      selectedIds: copies.map((c) => c.id),
    };
    this.emit();
    return copies;
  }

  undo(): boolean {
    if (this.state.scope.readOnly || this.undoStack.length === 0) return false;
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push({
      drawings: cloneDrawingsList(this.state.drawings),
      selectedIds: [...this.state.selectedIds],
    });
    const surviving = new Set(prev.drawings.map((d) => d.id));
    this.saveGeneration += 1;
    this.state = {
      ...this.state,
      drawings: prev.drawings,
      selectedIds: prev.selectedIds.filter((id) => surviving.has(id)),
    };
    this.scheduleSave();
    this.emit();
    return true;
  }

  redo(): boolean {
    if (this.state.scope.readOnly || this.redoStack.length === 0) return false;
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push({
      drawings: cloneDrawingsList(this.state.drawings),
      selectedIds: [...this.state.selectedIds],
    });
    const surviving = new Set(next.drawings.map((d) => d.id));
    this.saveGeneration += 1;
    this.state = {
      ...this.state,
      drawings: next.drawings,
      selectedIds: next.selectedIds.filter((id) => surviving.has(id)),
    };
    this.scheduleSave();
    this.emit();
    return true;
  }

  async saveToolDefault(toolType: DrawingToolType, props: Partial<DrawingProps>): Promise<void> {
    this.state = {
      ...this.state,
      toolDefaults: {
        ...this.state.toolDefaults,
        [toolType]: { ...props },
      },
    };
    this.emit();

    if (!this.apiClient || typeof this.apiClient.updateDrawingToolDefault !== 'function') return;
    await this.apiClient.updateDrawingToolDefault(toolType, props as Record<string, unknown>);
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (
      !this.apiClient ||
      typeof this.apiClient.batchMutateDrawings !== 'function' ||
      this.state.scope.readOnly
    ) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.inflightFlush) {
      await this.inflightFlush;
    }
    if (
      !this.apiClient ||
      typeof this.apiClient.batchMutateDrawings !== 'function' ||
      this.state.scope.readOnly
    ) {
      return;
    }

    const { scope, drawings } = this.state;
    if (!scope.symbol || (scope.scopeType === 'session' && !scope.sessionId)) return;

    const ops: DrawingBatchItem[] = [];
    const currentById = new Map(drawings.map((d) => [d.id, d]));

    // If an item was locked in DB before being edited/unlocked in batch, unlock it cleanly first if unlocking,
    // or send upsert/update directly. Our backend accepts `locked=false` together with field updates.
    for (const oldId of this.persistedMap.keys()) {
      if (!currentById.has(oldId)) {
        ops.push({ op: 'delete', drawing_id: oldId });
      }
    }
    for (const curr of drawings) {
      const prev = this.persistedMap.get(curr.id);
      if (!prev || !drawingsEqualContent(prev, curr)) {
        ops.push({
          op: 'upsert',
          create: {
            id: curr.id,
            scope_type: scope.scopeType,
            session_id: scope.scopeType === 'session' ? scope.sessionId : null,
            symbol: scope.symbol,
            tool_type: curr.tool_type,
            name: curr.name,
            anchors: cloneAnchors(curr.anchors),
            props: curr.props,
            visible_timeframes: curr.visible_timeframes,
            z_order: curr.z_order,
            locked: curr.locked,
            hidden: curr.hidden,
          },
        });
      }
    }

    const orderedIds = drawings.map((d) => d.id);
    const prevOrder = [...this.persistedMap.values()]
      .sort((a, b) => a.z_order - b.z_order)
      .map((d) => d.id);
    const orderChanged =
      orderedIds.length !== prevOrder.length ||
      orderedIds.some((id, idx) => prevOrder[idx] !== id);

    if (ops.length === 0 && !orderChanged) {
      return;
    }

    const runSave = async (): Promise<void> => {
      if (!this.apiClient) return;
      const genAtStart = this.saveGeneration;
      const hadError = this.state.lastError !== null;
      this.state = { ...this.state, saving: true, lastError: null };
      if (hadError) {
        this.emit();
      }
      try {
        const res = await this.apiClient.batchMutateDrawings({
          scope_type: scope.scopeType,
          session_id: scope.scopeType === 'session' ? scope.sessionId : null,
          symbol: scope.symbol,
          ops,
          ordered_ids: orderedIds,
        });
        const sortedServer = sortAndNormalizeZOrder(res.drawings);
        this.persistedMap = new Map(sortedServer.map((d) => [d.id, cloneDrawing(d)]));
        // Keep exact object references in local state if nothing visually diverged so
        // `DrawingOverlayPrimitive.preparedDrawings` cache isn't rebuilt after every background save.
        if (this.saveGeneration === genAtStart && !this.transientBeforeSnapshot) {
          const sameAsLocal =
            sortedServer.length === this.state.drawings.length &&
            sortedServer.every((srv, idx) => {
              const localItem = this.state.drawings[idx];
              return localItem !== undefined && drawingsEqualContent(srv, localItem);
            });
          if (sameAsLocal) {
            this.state = { ...this.state, saving: false };
            return;
          }
          const validIds = new Set(sortedServer.map((d) => d.id));
          this.state = {
            ...this.state,
            drawings: sortedServer,
            selectedIds: this.state.selectedIds.filter((id) => validIds.has(id)),
            saving: false,
          };
        } else {
          this.state = { ...this.state, saving: false };
          if (this.saveGeneration !== genAtStart) {
            this.scheduleSave();
          }
        }
        this.emit();
      } catch (err) {
        const msg =
          err instanceof KandelaApiError ? err.message : 'Failed to save chart drawings.';
        this.state = { ...this.state, saving: false, lastError: msg };
        this.emit();
      }
    };

    const promise = runSave();
    this.inflightFlush = promise;
    try {
      await promise;
    } finally {
      if (this.inflightFlush === promise) {
        this.inflightFlush = null;
      }
    }
  }

  destroy(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.listeners.clear();
  }
}
