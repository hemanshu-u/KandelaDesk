import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  ShieldAlert,
} from 'lucide-react';
import { forwardRef, memo, useCallback, useImperativeHandle, useRef, useState } from 'react';
import type {
  OrderSide,
  OrderType,
  TradingSettingsSchema,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import type { TicketDraftOverlayState } from '../../chart/overlays/overlayTypes';
import type {
  SessionTicketPrefs,
  TradingNotice,
  TradingStoreState,
} from '../../trading/tradingStore';
import { AccountStrip } from './AccountStrip';
import { OpenPositionsMiniList } from './OpenPositionsMiniList';
import { OrderTicket, type OrderTicketHandle } from './OrderTicket';
import { QuoteBar } from './QuoteBar';
import { TradingShortcutsPopover } from './TradingShortcutsPopover';

export interface TradePanelHandle {
  triggerBuy: () => void;
  triggerSell: () => void;
  focusLot: () => void;
  setSyncedLot: (nextLot: string) => void;
  applyChartDraftPrice: (
    field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop',
    priceStr: string,
  ) => void;
  prefillFromChart: (params: {
    side: OrderSide;
    orderType: OrderType;
    entryPriceStr?: string;
  }) => void;
}

interface TradePanelProps {
  open: boolean;
  width: number;
  apiClient: KandelaApiClient | null;
  trading: TradingStoreState;
  tradingSettings: TradingSettingsSchema;
  displayTimezone: string;
  onToggleOpen: () => void;
  onResizeWidth: (nextWidth: number) => void;
  onGoToDashboard?: () => void;
  onViewAllPositions: () => void;
  onUpdateTicketPrefs: (partial: Partial<SessionTicketPrefs>) => void;
  onUpdateTradingSettings: (oneClick: boolean) => Promise<void>;
  onMutationState: (
    state: TradingStateResponse,
    toast?: Omit<TradingNotice, 'id'>,
  ) => void;
  onActionError: (err: unknown, title?: string) => void;
  onSelectPosition: (positionId: string) => void;
  onOpenSettings?: () => void;
  onDraftOverlayChange?: (draft: TicketDraftOverlayState) => void;
  onLotSyncedChange?: (nextLot: string) => void;
}

export const TradePanel = memo(forwardRef<TradePanelHandle, TradePanelProps>(function TradePanel(
  {
    open,
    width,
    apiClient,
    trading,
    tradingSettings,
    displayTimezone,
    onToggleOpen,
    onResizeWidth,
    onGoToDashboard,
    onViewAllPositions,
    onUpdateTicketPrefs,
    onUpdateTradingSettings,
    onMutationState,
    onActionError,
    onSelectPosition,
    onOpenSettings,
    onDraftOverlayChange,
    onLotSyncedChange,
  },
  ref,
) {
  const ticketRef = useRef<OrderTicketHandle | null>(null);
  const [closingPosId, setClosingPosId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useImperativeHandle(
    ref,
    () => ({
      triggerBuy: () => ticketRef.current?.triggerSide('buy'),
      triggerSell: () => ticketRef.current?.triggerSide('sell'),
      focusLot: () => ticketRef.current?.focusLot(),
      setSyncedLot: (nextLot) => ticketRef.current?.setSyncedLot(nextLot),
      applyChartDraftPrice: (field, priceStr) =>
        ticketRef.current?.applyChartDraftPrice(field, priceStr),
      prefillFromChart: (params) => ticketRef.current?.prefillFromChart(params),
    }),
    [],
  );

  const handleStartResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = width;
      const onMove = (moveEv: PointerEvent) => {
        const delta = startX - moveEv.clientX;
        const clamped = Math.max(280, Math.min(420, Math.round(startWidth + delta)));
        onResizeWidth(clamped);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [onResizeWidth, width],
  );

  const handleQuickClose = useCallback(
    async (positionId: string) => {
      if (!apiClient || !trading.replayId || closingPosId) return;
      setClosingPosId(positionId);
      try {
        const res = await apiClient.closeTradingPosition(positionId, {
          replay_id: trading.replayId,
        });
        onMutationState(res.state, {
          dedupeKey: `pos-close-${positionId}`,
          severity: 'info',
          title: 'Position Closed',
          detail: `${positionId} closed${res.realized_pnl ? ` · Net ${res.realized_pnl}` : ''}`,
        });
      } catch (err) {
        onActionError(err, 'Quick Close Failed');
      } finally {
        setClosingPosId(null);
      }
    },
    [apiClient, trading.replayId, closingPosId, onMutationState, onActionError],
  );

  const handleQuickCloseVoid = useCallback(
    (id: string) => {
      void handleQuickClose(id);
    },
    [handleQuickClose],
  );

  if (!open) {
    return (
      <aside
        className="trade-panel trade-panel-collapsed"
        data-slot="trade-panel"
        aria-label="Trading panel collapsed"
      >
        <button
          type="button"
          className="trade-collapse-rail-btn"
          onClick={onToggleOpen}
          title="Open Trade Panel"
          aria-label="Open Trade Panel"
        >
          <PanelRightOpen size={16} aria-hidden="true" />
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
      </aside>
    );
  }

  const isExplorer = trading.mode === 'no_session';
  const controlsDisabled = trading.mode !== 'active';
  const currency = trading.account?.currency ?? 'USD';
  const digits = trading.quote?.digits ?? 2;
  const lotStep = trading.quote?.lot_step ?? '0.01';

  return (
    <aside
      className="trade-panel"
      data-slot="trade-panel"
      aria-label="Order ticket and account panel"
      style={{ width: `${width}px` }}
    >
      <div
        className="trade-panel-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize trade panel"
        onPointerDown={handleStartResize}
      />

      <div className="trade-panel-header">
        <div className="trade-panel-title-group">
          <span className="trade-panel-title">Trade</span>
          {trading.symbol && <span className="badge">{trading.symbol}</span>}
          {trading.resyncing && <span className="badge badge-warn">Syncing</span>}
        </div>
        <div className="trade-panel-header-actions">
          <button
            type="button"
            className={`icon-btn ${shortcutsOpen ? 'is-active' : ''}`}
            onClick={() => setShortcutsOpen((prev) => !prev)}
            title="Trading keyboard shortcuts"
            aria-label="Trading keyboard shortcuts"
            aria-expanded={shortcutsOpen}
          >
            <HelpCircle size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleOpen}
            title="Collapse Trade Panel"
            aria-label="Collapse Trade Panel"
          >
            <PanelRightClose size={15} aria-hidden="true" />
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      <TradingShortcutsPopover
        open={shortcutsOpen}
        tradingSettings={tradingSettings}
        onClose={() => setShortcutsOpen(false)}
        onOpenSettings={onOpenSettings}
      />

      {isExplorer ? (
        <div className="trade-panel-empty">
          <Lock size={22} className="trade-empty-icon" aria-hidden="true" />
          <h3>Explorer Chart Mode</h3>
          <p>
            Open or create a session to trade with simulated execution, risk rules, and replayable
            account history.
          </p>
          {onGoToDashboard && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onGoToDashboard}
            >
              Open or Create Session
            </button>
          )}
        </div>
      ) : (
        <div className="trade-panel-scroll">
          {trading.mode === 'read_only' && (
            <div className="trade-state-banner state-info" role="status">
              <Lock size={13} aria-hidden="true" />
              <span>Read-only ended session. Inspect positions &amp; history; execution disabled.</span>
            </div>
          )}
          {trading.mode === 'stale' && (
            <div className="trade-state-banner state-warn" role="alert">
              <AlertTriangle size={13} aria-hidden="true" />
              <span>{trading.staleReason ?? 'Trading runtime stale after market data edit.'}</span>
            </div>
          )}
          {trading.mode === 'faulted' && (
            <div className="trade-state-banner state-error" role="alert">
              <ShieldAlert size={13} aria-hidden="true" />
              <span>
                Runtime faulted:{' '}
                {trading.faultError
                  ? `${trading.faultError.code ?? 'ERR'}: ${trading.faultError.message ?? ''}`
                  : 'Rewind or reset session.'}
              </span>
            </div>
          )}
          {trading.mode === 'locked' && (
            <div className="trade-state-banner state-error" role="alert">
              <Lock size={13} aria-hidden="true" />
              <span>
                Trading locked:{' '}
                {trading.account?.risk_lock_reason ||
                  trading.account?.challenge_reason ||
                  'Rule or challenge threshold reached.'}
              </span>
            </div>
          )}
          {trading.mode === 'finished' && (
            <div className="trade-state-banner state-info" role="status">
              <Lock size={13} aria-hidden="true" />
              <span>Session finished. Review final summary in Account or History tabs.</span>
            </div>
          )}
          {trading.progress && (
            <div className="trade-progress-bar">
              <span>
                Forward seek sync: {trading.progress.percent}% ({trading.progress.processedBars}/
                {trading.progress.totalEstimate} bars)
              </span>
            </div>
          )}

          <AccountStrip account={trading.account} rules={trading.rules} />

          <QuoteBar
            symbol={trading.symbol}
            quote={trading.quote}
            cursorUtc={trading.cursorUtc}
            displayTimezone={displayTimezone}
          />

          <OrderTicket
            ref={ticketRef}
            apiClient={apiClient}
            replayId={trading.replayId}
            symbol={trading.symbol}
            currency={currency}
            disabled={controlsDisabled}
            quote={trading.quote}
            cursorUtc={trading.cursorUtc}
            displayTimezone={displayTimezone}
            pendingOrders={trading.pendingOrders}
            tradingSettings={tradingSettings}
            initialTicketPrefs={trading.ticketPrefs}
            onUpdateTicketPrefs={onUpdateTicketPrefs}
            onUpdateTradingSettings={onUpdateTradingSettings}
            onMutationState={onMutationState}
            onActionError={onActionError}
            onDraftOverlayChange={onDraftOverlayChange}
            onLotSyncedChange={onLotSyncedChange}
          />

          <OpenPositionsMiniList
            positions={trading.openPositions}
            currency={currency}
            digits={digits}
            lotStep={lotStep}
            disabled={controlsDisabled}
            closingPositionId={closingPosId}
            onSelectPosition={onSelectPosition}
            onQuickClose={handleQuickCloseVoid}
            onViewAll={onViewAllPositions}
          />
        </div>
      )}
    </aside>
  );
}));
