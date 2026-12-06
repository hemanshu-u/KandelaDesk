import { memo, useCallback, useMemo, useSyncExternalStore } from 'react';
import type { DrawingToolType, Timeframe } from '@trading-astra/shared-types';
import { timeframeToSeconds, normalizeDrawingProps } from '../../drawings/drawingMath';
import { extractTemplateStyleProps } from '../../drawings/drawingTemplates';
import type { DrawingStore } from '../../drawings/drawingStore';
import type { DrawingProps, RailDrawingTool } from '../../drawings/types';
import type { FavoriteToolId } from '../../drawings/favoriteTools';
import type { ChartPlanningTool } from './LeftToolRail';
import { LeftToolRail } from './LeftToolRail';
import { FavoriteToolsToolbar } from './FavoriteToolsToolbar';
import { DrawingFloatingToolbar } from './DrawingFloatingToolbar';
import { BottomDock, type BottomDockProps } from './BottomDock';
import { BulkConfirmModal } from '../trading/dock/dockTypes';

interface LiveLeftToolRailProps {
  drawingStore: DrawingStore;
  activePlanningTool: ChartPlanningTool | null;
  canUsePlanningTool: boolean;
  planningDisabledReason: string;
  onSelectPlanningTool: (tool: ChartPlanningTool | null) => void;
  onRequestDeleteAll: () => void;
  favoriteTools: readonly FavoriteToolId[];
  favoritesBarVisible: boolean;
  externalStarPickerSignal: number;
  onToggleFavoriteTool: (id: FavoriteToolId) => void;
  onToggleFavoritesBarVisible: () => void;
}

export const LiveLeftToolRail = memo(function LiveLeftToolRail({
  drawingStore,
  activePlanningTool,
  canUsePlanningTool,
  planningDisabledReason,
  onSelectPlanningTool,
  onRequestDeleteAll,
  favoriteTools,
  favoritesBarVisible,
  externalStarPickerSignal,
  onToggleFavoriteTool,
  onToggleFavoritesBarVisible,
}: LiveLeftToolRailProps) {
  const drawing = useSyncExternalStore(
    drawingStore.subscribe,
    drawingStore.getSnapshot,
    drawingStore.getSnapshot,
  );

  const allLocked = drawing.drawings.length > 0 && drawing.drawings.every((d) => d.locked);
  const allHidden = drawing.drawings.length > 0 && drawing.drawings.every((d) => d.hidden);

  const handleSelectDrawingTool = useCallback(
    (tool: RailDrawingTool, sticky?: boolean) => drawingStore.setActiveTool(tool, Boolean(sticky)),
    [drawingStore],
  );
  const handleToggleMagnet = useCallback(() => drawingStore.toggleMagnet(), [drawingStore]);
  const handleToggleLockAll = useCallback(() => drawingStore.toggleLockAll(), [drawingStore]);
  const handleToggleHideAll = useCallback(() => drawingStore.toggleHideAll(), [drawingStore]);

  return (
    <LeftToolRail
      activePlanningTool={activePlanningTool}
      canUsePlanningTool={canUsePlanningTool}
      planningDisabledReason={planningDisabledReason}
      onSelectPlanningTool={onSelectPlanningTool}
      activeDrawingTool={drawing.activeTool}
      stickyDrawingTool={drawing.stickyTool}
      drawingsReadOnly={drawing.scope.readOnly}
      drawingCount={drawing.drawings.length}
      allLocked={allLocked}
      allHidden={allHidden}
      magnetEnabled={drawing.magnetEnabled}
      onSelectDrawingTool={handleSelectDrawingTool}
      onToggleMagnet={handleToggleMagnet}
      onToggleLockAll={handleToggleLockAll}
      onToggleHideAll={handleToggleHideAll}
      onRequestDeleteAll={onRequestDeleteAll}
      favoriteTools={favoriteTools}
      favoritesBarVisible={favoritesBarVisible}
      externalStarPickerSignal={externalStarPickerSignal}
      onToggleFavoriteTool={onToggleFavoriteTool}
      onToggleFavoritesBarVisible={onToggleFavoritesBarVisible}
    />
  );
});

interface LiveFavoriteToolsToolbarProps {
  drawingStore: DrawingStore;
  favoriteIds: readonly FavoriteToolId[];
  visible: boolean;
  initialPos?: { x: number; y: number };
  onSavePos?: (pos: { x: number; y: number }) => void;
  onOpenCustomizer?: () => void;
  activePlanningTool: ChartPlanningTool | null;
  canUsePlanningTool: boolean;
  planningDisabledReason: string;
  onSelectPlanningTool: (tool: ChartPlanningTool | null) => void;
}

export const LiveFavoriteToolsToolbar = memo(function LiveFavoriteToolsToolbar({
  drawingStore,
  favoriteIds,
  visible,
  initialPos,
  onSavePos,
  onOpenCustomizer,
  activePlanningTool,
  canUsePlanningTool,
  planningDisabledReason,
  onSelectPlanningTool,
}: LiveFavoriteToolsToolbarProps) {
  const drawing = useSyncExternalStore(
    drawingStore.subscribe,
    drawingStore.getSnapshot,
    drawingStore.getSnapshot,
  );

  const handleSelectDrawingTool = useCallback(
    (tool: RailDrawingTool, sticky?: boolean) => drawingStore.setActiveTool(tool, Boolean(sticky)),
    [drawingStore],
  );

  return (
    <FavoriteToolsToolbar
      favoriteIds={favoriteIds}
      visible={visible}
      initialPos={initialPos}
      onSavePos={onSavePos}
      onOpenCustomizer={onOpenCustomizer}
      activePlanningTool={activePlanningTool}
      activeDrawingTool={drawing.activeTool}
      stickyDrawingTool={drawing.stickyTool}
      canUsePlanningTool={canUsePlanningTool}
      planningDisabledReason={planningDisabledReason}
      drawingsReadOnly={drawing.scope.readOnly}
      onSelectPlanningTool={onSelectPlanningTool}
      onSelectDrawingTool={handleSelectDrawingTool}
    />
  );
});

interface LiveDrawingFloatingToolbarProps {
  drawingStore: DrawingStore;
  timeframe: Timeframe;
  tickSize: string;
  digits: number;
  onSavedToolDefaultToast: (toolType: DrawingToolType) => void;
  onOpenTextModal: (drawing: ReturnType<DrawingStore['getSnapshot']>['drawings'][number]) => void;
}

export const LiveDrawingFloatingToolbar = memo(function LiveDrawingFloatingToolbar({
  drawingStore,
  timeframe,
  tickSize,
  digits,
  onSavedToolDefaultToast,
  onOpenTextModal,
}: LiveDrawingFloatingToolbarProps) {
  const drawing = useSyncExternalStore(
    drawingStore.subscribe,
    drawingStore.getSnapshot,
    drawingStore.getSnapshot,
  );

  const selectedDrawings = useMemo(() => {
    if (drawing.selectedIds.length === 0) return [];
    const selectedSet = new Set(drawing.selectedIds);
    return drawing.drawings.filter((d) => selectedSet.has(d.id));
  }, [drawing.drawings, drawing.selectedIds]);

  const handleUpdateProps = useCallback(
    (patch: Partial<DrawingProps>) => drawingStore.updateSelectedProps(patch),
    [drawingStore],
  );
  const handleBeginPropsPreview = useCallback(
    () => drawingStore.beginInteractiveEdit(),
    [drawingStore],
  );
  const handlePreviewProps = useCallback(
    (patch: Partial<DrawingProps>) => drawingStore.updateSelectedPropsTransient(patch),
    [drawingStore],
  );
  const handleCommitPropsPreview = useCallback(
    () => drawingStore.commitInteractiveEdit(),
    [drawingStore],
  );
  const handleSetVisibleTimeframes = useCallback(
    (tfs: Timeframe[]) => drawingStore.setVisibleTimeframesForSelection(tfs),
    [drawingStore],
  );
  const handleSaveAsDefault = useCallback(
    async (toolType: DrawingToolType, props: DrawingProps) => {
      await drawingStore.saveToolDefault(toolType, props);
      onSavedToolDefaultToast(toolType);
    },
    [drawingStore, onSavedToolDefaultToast],
  );
  const handleApplyDefaultTemplate = useCallback(
    (toolType: DrawingToolType) => {
      const savedDef = drawingStore.getSnapshot().toolDefaults[toolType];
      const normalized = normalizeDrawingProps(toolType, savedDef);
      drawingStore.updateSelectedProps(extractTemplateStyleProps(toolType, normalized));
    },
    [drawingStore],
  );
  const handleToggleLock = useCallback(() => drawingStore.toggleLockSelected(), [drawingStore]);
  const handleToggleHide = useCallback(() => drawingStore.toggleHideSelected(), [drawingStore]);
  const handleClone = useCallback(
    () => drawingStore.cloneSelected(timeframeToSeconds(timeframe), tickSize, digits),
    [drawingStore, timeframe, tickSize, digits],
  );
  const handleBringToFront = useCallback(
    () => drawingStore.bringSelectedToFront(),
    [drawingStore],
  );
  const handleSendToBack = useCallback(() => drawingStore.sendSelectedToBack(), [drawingStore]);
  const handleDelete = useCallback(() => drawingStore.deleteSelected(), [drawingStore]);

  return (
    <DrawingFloatingToolbar
      selectedDrawings={selectedDrawings}
      readOnly={drawing.scope.readOnly}
      onUpdateProps={handleUpdateProps}
      onBeginPropsPreview={handleBeginPropsPreview}
      onPreviewProps={handlePreviewProps}
      onCommitPropsPreview={handleCommitPropsPreview}
      onSetVisibleTimeframes={handleSetVisibleTimeframes}
      onSaveAsDefault={handleSaveAsDefault}
      onApplyDefaultTemplate={handleApplyDefaultTemplate}
      onToggleLock={handleToggleLock}
      onToggleHide={handleToggleHide}
      onClone={handleClone}
      onBringToFront={handleBringToFront}
      onSendToBack={handleSendToBack}
      onDelete={handleDelete}
      onOpenTextModal={onOpenTextModal}
    />
  );
});

type LiveBottomDockProps = Omit<
  BottomDockProps,
  | 'drawing'
  | 'onSelectDrawing'
  | 'onRenameDrawing'
  | 'onToggleHideDrawing'
  | 'onToggleLockDrawing'
  | 'onDeleteDrawing'
  | 'onReorderDrawings'
  | 'onUndoDrawing'
  | 'onRedoDrawing'
  | 'onToggleHideAllDrawings'
  | 'onToggleLockAllDrawings'
> & {
  drawingStore: DrawingStore;
};

export const LiveBottomDock = memo(function LiveBottomDock({
  drawingStore,
  ...rest
}: LiveBottomDockProps) {
  const drawing = useSyncExternalStore(
    drawingStore.subscribe,
    drawingStore.getSnapshot,
    drawingStore.getSnapshot,
  );

  const handleSelectDrawing = useCallback(
    (id: string, additive: boolean) =>
      additive ? drawingStore.toggleSelect(id) : drawingStore.selectOnly(id),
    [drawingStore],
  );
  const handleRenameDrawing = useCallback(
    (id: string, name: string) => drawingStore.renameDrawing(id, name),
    [drawingStore],
  );
  const handleToggleHideDrawing = useCallback(
    (id: string) => drawingStore.toggleHideDrawing(id),
    [drawingStore],
  );
  const handleToggleLockDrawing = useCallback(
    (id: string) => drawingStore.toggleLockDrawing(id),
    [drawingStore],
  );
  const handleDeleteDrawing = useCallback(
    (id: string) => drawingStore.deleteDrawing(id),
    [drawingStore],
  );
  const handleReorderDrawings = useCallback(
    (orderedIds: string[]) => drawingStore.reorderDrawings(orderedIds),
    [drawingStore],
  );
  const handleUndoDrawing = useCallback(() => drawingStore.undo(), [drawingStore]);
  const handleRedoDrawing = useCallback(() => drawingStore.redo(), [drawingStore]);
  const handleToggleHideAll = useCallback(() => drawingStore.toggleHideAll(), [drawingStore]);
  const handleToggleLockAll = useCallback(() => drawingStore.toggleLockAll(), [drawingStore]);

  return (
    <BottomDock
      {...rest}
      drawing={drawing}
      onSelectDrawing={handleSelectDrawing}
      onRenameDrawing={handleRenameDrawing}
      onToggleHideDrawing={handleToggleHideDrawing}
      onToggleLockDrawing={handleToggleLockDrawing}
      onDeleteDrawing={handleDeleteDrawing}
      onReorderDrawings={handleReorderDrawings}
      onUndoDrawing={handleUndoDrawing}
      onRedoDrawing={handleRedoDrawing}
      onToggleHideAllDrawings={handleToggleHideAll}
      onToggleLockAllDrawings={handleToggleLockAll}
    />
  );
});

interface LiveDeleteAllDrawingsConfirmProps {
  drawingStore: DrawingStore;
  scopeLabel: string;
  onCancel: () => void;
}

export function LiveDeleteAllDrawingsConfirm({
  drawingStore,
  scopeLabel,
  onCancel,
}: LiveDeleteAllDrawingsConfirmProps) {
  const drawing = useSyncExternalStore(
    drawingStore.subscribe,
    drawingStore.getSnapshot,
    drawingStore.getSnapshot,
  );

  return (
    <BulkConfirmModal
      request={{
        title: 'Delete All Drawings',
        message: `Delete all ${drawing.drawings.length} chart drawing(s) in ${scopeLabel}? You can still undo with Ctrl+Z.`,
        confirmLabel: 'Delete All',
        danger: true,
        onConfirm: async () => {
          drawingStore.deleteAll();
          onCancel();
        },
      }}
      busy={false}
      onCancel={onCancel}
    />
  );
}
