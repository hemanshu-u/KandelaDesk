import { ChevronDown, ChevronUp, Info } from 'lucide-react';
import { memo, useCallback } from 'react';
import type {
  KandelaDesktopBridge,
  PositionSchema,
  TradingSettingsSchema,
  TradingStateResponse,
  UpdateTradingSettingsRequest,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import type { AlertStoreState } from '../../alerts/types';
import type { DrawingStoreState } from '../../drawings/types';
import type {
  TradingHistoryQuery,
  TradingNotice,
  TradingStoreState,
} from '../../trading/tradingStore';
import type { BottomDockTab } from '../../utils/layoutPrefs';
import { AccountTab } from '../trading/dock/AccountTab';
import { AlertsTab } from '../trading/dock/AlertsTab';
import { HistoryTab } from '../trading/dock/HistoryTab';
import { ObjectsTab } from '../trading/dock/ObjectsTab';
import { OrdersTab } from '../trading/dock/OrdersTab';
import { PositionsTab } from '../trading/dock/PositionsTab';

export interface BottomDockProps {
  open: boolean;
  height: number;
  activeTab: BottomDockTab;
  apiClient: KandelaApiClient | null;
  bridge?: KandelaDesktopBridge;
  trading: TradingStoreState;
  displayTimezone: string;
  columnWidths: Record<string, Record<string, number>>;
  historyVisibleColumns: readonly string[] | null;
  onSelectTab: (tab: BottomDockTab) => void;
  onClose: () => void;
  onResizeHeight: (heightPx: number) => void;
  onResizeColumn: (tableKey: string, columnKey: string, widthPx: number) => void;
  onChangeVisibleColumns: (cols: string[] | null) => void;
  onSelectPosition: (id: string) => void;
  onChangeHistoryQuery: (partial: Partial<TradingHistoryQuery>) => void;
  onMutationState: (state: TradingStateResponse, toast?: Omit<TradingNotice, 'id'>) => void;
  onActionError: (err: unknown, title?: string) => void;
  drawing?: DrawingStoreState;
  drawingDigits?: number;
  tradingSettings?: TradingSettingsSchema;
  onUpdateTradingSettings?: (patch: UpdateTradingSettingsRequest) => Promise<void>;
  onSelectDrawing?: (id: string, additive: boolean) => void;
  onRenameDrawing?: (id: string, name: string) => void;
  onToggleHideDrawing?: (id: string) => void;
  onToggleLockDrawing?: (id: string) => void;
  onDeleteDrawing?: (id: string) => void;
  onReorderDrawings?: (orderedIds: string[]) => void;
  onUndoDrawing?: () => void;
  onRedoDrawing?: () => void;
  onToggleHideAllDrawings?: () => void;
  onToggleLockAllDrawings?: () => void;
  onRequestDeleteAllDrawings?: () => void;
  alerts?: AlertStoreState;
  onCreateAlert?: () => void;
  onEditAlertRule?: (ruleId: string) => void;
  onSelectAlertRule?: (ruleId: string) => void;
  onToggleAlertRule?: (ruleId: string) => void;
  onDeleteAlertRule?: (ruleId: string) => void;
  onAckAllAlertEvents?: (clearAll?: boolean) => void;
  sessionId?: string | null;
  onOpenTradeJournal?: (positionId: string, pos?: PositionSchema | null) => void;
}

export const BottomDock = memo(function BottomDock({
  open,
  height,
  activeTab,
  apiClient,
  bridge,
  trading,
  displayTimezone,
  columnWidths,
  historyVisibleColumns,
  onSelectTab,
  onClose,
  onResizeHeight,
  onResizeColumn,
  onChangeVisibleColumns,
  onSelectPosition,
  onChangeHistoryQuery,
  onMutationState,
  onActionError,
  drawing,
  drawingDigits = 2,
  tradingSettings,
  onUpdateTradingSettings,
  onSelectDrawing,
  onRenameDrawing,
  onToggleHideDrawing,
  onToggleLockDrawing,
  onDeleteDrawing,
  onReorderDrawings,
  onUndoDrawing,
  onRedoDrawing,
  onToggleHideAllDrawings,
  onToggleLockAllDrawings,
  onRequestDeleteAllDrawings,
  alerts,
  onCreateAlert,
  onEditAlertRule,
  onSelectAlertRule,
  onToggleAlertRule,
  onDeleteAlertRule,
  onAckAllAlertEvents,
  sessionId = null,
  onOpenTradeJournal,
}: BottomDockProps) {
  const handleStartResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = height;
      const onMove = (mv: PointerEvent) => {
        const next = Math.max(160, Math.min(520, Math.round(startH + (startY - mv.clientY))));
        onResizeHeight(next);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [height, onResizeHeight],
  );

  const isExplorer = trading.mode === 'no_session';
  const controlsDisabled = trading.mode !== 'active';
  const currency = trading.account?.currency ?? 'USD';

  const tabs: Array<{ id: BottomDockTab; label: string }> = [
    { id: 'positions', label: `Positions (${trading.openPositions.length})` },
    { id: 'orders', label: `Orders (${trading.pendingOrders.length})` },
    { id: 'history', label: `History (${trading.totalClosedCount})` },
    { id: 'account', label: 'Account' },
    { id: 'objects', label: `Objects (${drawing?.drawings.length ?? 0})` },
    {
      id: 'alerts',
      label: alerts
        ? `Alerts (${alerts.rules.length}${alerts.unacknowledgedCount > 0 ? ` · ${alerts.unacknowledgedCount}` : ''})`
        : 'Alerts (0)',
    },
  ];

  if (!open) {
    return (
      <section
        className="bottom-dock bottom-dock-collapsed"
        data-slot="bottom-dock"
        aria-label="Bottom trading tables dock collapsed"
      >
        <div className="bottom-dock-header">
          <div className="bottom-dock-tabs">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className="bottom-dock-tab"
                onClick={() => onSelectTab(tab.id)}
                title={`Expand ${tab.label}`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={() => onSelectTab(activeTab)}
            title="Expand bottom dock"
            aria-label="Expand bottom dock"
          >
            <ChevronUp size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="bottom-dock"
      data-slot="bottom-dock"
      aria-label="Bottom trading tables dock"
      style={{ height: `${height}px` }}
    >
      <div
        className="bottom-dock-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize bottom dock"
        onPointerDown={handleStartResize}
      />

      <div className="bottom-dock-header">
        <div className="bottom-dock-tabs" role="tablist" aria-label="Bottom dock tabs">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`bottom-dock-tab ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          title="Collapse bottom dock"
          aria-label="Collapse bottom dock"
        >
          <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="bottom-dock-body">
        {activeTab === 'alerts' && alerts ? (
          <AlertsTab
            alerts={alerts}
            displayTimezone={displayTimezone}
            onCreateAlert={() => onCreateAlert?.()}
            onEditRule={(id) => onEditAlertRule?.(id)}
            onSelectRule={(id) => onSelectAlertRule?.(id)}
            onToggleRule={(id) => onToggleAlertRule?.(id)}
            onDeleteRule={(id) => onDeleteAlertRule?.(id)}
            onAckAll={(clearAll) => onAckAllAlertEvents?.(clearAll)}
          />
        ) : activeTab === 'objects' && drawing ? (
          <ObjectsTab
            drawing={drawing}
            digits={drawingDigits}
            displayTimezone={displayTimezone}
            tradingSettings={tradingSettings}
            onUpdateTradingSettings={onUpdateTradingSettings}
            onSelectObject={(id, additive) => onSelectDrawing?.(id, additive)}
            onRenameObject={(id, name) => onRenameDrawing?.(id, name)}
            onToggleHideObject={(id) => onToggleHideDrawing?.(id)}
            onToggleLockObject={(id) => onToggleLockDrawing?.(id)}
            onDeleteObject={(id) => onDeleteDrawing?.(id)}
            onReorderObjects={(orderedIds) => onReorderDrawings?.(orderedIds)}
            onUndo={() => onUndoDrawing?.()}
            onRedo={() => onRedoDrawing?.()}
            onToggleHideAll={() => onToggleHideAllDrawings?.()}
            onToggleLockAll={() => onToggleLockAllDrawings?.()}
            onRequestDeleteAll={() => onRequestDeleteAllDrawings?.()}
          />
        ) : isExplorer ? (
          <div className="bottom-dock-empty">
            <Info size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Open or create a trading session from the Dashboard to inspect positions, orders, and account history.</span>
          </div>
        ) : activeTab === 'positions' ? (
          <PositionsTab
            apiClient={apiClient}
            replayId={trading.replayId}
            positions={trading.openPositions}
            loading={trading.loading}
            error={trading.lastError}
            isNetting={trading.rules?.account_mode === 'netting'}
            selectedPositionId={trading.selectedPositionId}
            quote={trading.quote}
            currency={currency}
            disabled={controlsDisabled}
            storedWidths={columnWidths}
            onResizeColumn={onResizeColumn}
            onSelectPosition={onSelectPosition}
            onMutationState={onMutationState}
            onActionError={onActionError}
            onOpenJournal={
              onOpenTradeJournal ? (pos) => onOpenTradeJournal(pos.id, pos) : undefined
            }
          />
        ) : activeTab === 'orders' ? (
          <OrdersTab
            apiClient={apiClient}
            replayId={trading.replayId}
            orders={trading.pendingOrders}
            loading={trading.loading}
            error={trading.lastError}
            quote={trading.quote}
            disabled={controlsDisabled}
            displayTimezone={displayTimezone}
            storedWidths={columnWidths}
            onResizeColumn={onResizeColumn}
            onMutationState={onMutationState}
            onActionError={onActionError}
          />
        ) : activeTab === 'history' ? (
          <HistoryTab
            bridge={bridge}
            apiClient={apiClient}
            replayId={trading.replayId}
            sessionId={sessionId}
            symbol={trading.symbol}
            closedPositions={trading.closedPositions}
            totals={trading.historyTotals}
            totalCount={trading.totalClosedCount}
            historyQuery={trading.historyQuery}
            loading={trading.historyLoading}
            error={trading.lastError}
            quote={trading.quote}
            currency={currency}
            disabled={controlsDisabled}
            displayTimezone={displayTimezone}
            visibleColumns={historyVisibleColumns}
            storedWidths={columnWidths}
            onResizeColumn={onResizeColumn}
            onChangeVisibleColumns={onChangeVisibleColumns}
            onChangeHistoryQuery={onChangeHistoryQuery}
            onMutationState={onMutationState}
            onActionError={onActionError}
            onOpenJournal={
              onOpenTradeJournal ? (pos) => onOpenTradeJournal(pos.id, pos) : undefined
            }
          />
        ) : (
          <AccountTab
            account={trading.account}
            rules={trading.rules}
            events={trading.events}
            displayTimezone={displayTimezone}
          />
        )}
      </div>
    </section>
  );
});
