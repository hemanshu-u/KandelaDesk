import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type {
  OrderSide,
  OrderType,
  PlaceOrderRequest,
  PositionSchema,
  TradingPreviewResponse,
  TradingSettingsSchema,
} from '@trading-astra/shared-types';
import { AstraApiError, type AstraApiClient } from '../../api/client';
import type { ChartBar } from '../../chart/types';
import type {
  ActiveLineDragState,
  OverlayHitResult,
  PositionToolPlacement,
  PositionToolScreenRect,
  TicketDraftOverlayState,
  TradingOverlaySnapshot,
} from '../../chart/overlays/overlayTypes';
import {
  evaluateChartOrderContextActions,
  type MappedTradeMarker,
  type RightClickOrderAction,
} from '../../trading/chartOverlayMath';
import {
  formatMoney,
  formatPrice,
  formatRMultiple,
  formatSignedPips,
  resolveInitialDefaultLot,
  snapPriceToTick,
  validateLotInput,
} from '../../trading/decimalMath';
import type { TradingStore, TradingStoreState } from '../../trading/tradingStore';
import type { PendingOrderConfirmation } from '../trading/OrderConfirmModal';
import type { ChartPaneHandle } from './ChartPane';
import type { ChartPlanningTool } from './LeftToolRail';

export interface ContextMenuState {
  open: boolean;
  x: number;
  y: number;
  priceStr: string;
  actions: RightClickOrderAction[];
}

export interface HoveredMarkerState {
  marker: MappedTradeMarker;
  x: number;
  y: number;
}

export interface ActiveDragBadgeState {
  text: string;
  pipsText: string | null;
  pnlText: string | null;
  rrText: string | null;
  valid: boolean;
  rejectionReason: string | null;
  outOfBounds: boolean;
  x: number;
  y: number;
}

interface InternalDragContext {
  ownerId: string;
  ownerKind: 'position' | 'order' | 'draft' | 'tool';
  field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop';
  originalPriceStr: string;
  currentPriceStr: string;
  currentPriceNum: number;
  valid: boolean;
  rejectionReason: string | null;
  badgeText: string;
  pipsText: string | null;
  pnlText: string | null;
  rrText: string | null;
  pointerX: number;
  pointerY: number;
  outOfBounds: boolean;
  previewSettledForPrice: string | null;
}

interface LevelMetricEntry {
  pnlAtSl: string | null;
  pnlAtTp: string | null;
  rrRatio: string | null;
}

interface UseChartTradingControllerParams {
  apiClient: AstraApiClient | null;
  paneRef: RefObject<ChartPaneHandle | null>;
  bars: readonly ChartBar[];
  timeframe: string;
  theme: 'dark' | 'light';
  pickReplayStartMode: boolean;
  tradingStore: TradingStore;
  trading: TradingStoreState;
  tradingSettings: TradingSettingsSchema;
  draftOrder: TicketDraftOverlayState | null;
  onUpdateOneClickTrading: (oneClick: boolean) => Promise<void>;
  onDisableAutoScale: () => void;
  onSyncLotToTicket?: (lot: string) => void;
  onApplyDraftPriceToTicket?: (
    field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop',
    priceStr: string,
  ) => void;
  onPrefillTicketFromChart?: (params: {
    side: OrderSide;
    orderType: OrderType;
    entryPriceStr?: string;
  }) => void;
  alertsReadOnly?: boolean;
  onRequestCreateAlertAtPrice?: (priceStr: string) => void;
  onOpenTradeJournal?: (positionId: string) => void;
}

export function useChartTradingController({
  apiClient,
  paneRef,
  bars,
  timeframe,
  theme,
  pickReplayStartMode,
  tradingStore,
  trading,
  tradingSettings,
  draftOrder,
  onUpdateOneClickTrading,
  onDisableAutoScale,
  onSyncLotToTicket,
  onApplyDraftPriceToTicket,
  onPrefillTicketFromChart,
  alertsReadOnly = false,
  onRequestCreateAlertAtPrice,
  onOpenTradeJournal,
}: UseChartTradingControllerParams) {
  const digits = trading.quote?.digits ?? 2;
  const tickSize = trading.quote?.tick_size ?? '0.01';
  const lotStep = trading.quote?.lot_step ?? '0.01';
  const currency = trading.account?.currency ?? 'USD';
  const controlsDisabled = trading.mode !== 'active';

  const latestRewindKey =
    trading.notices.findLast((n) => n.dedupeKey.startsWith('trd-rewound-'))?.dedupeKey ?? '';
  const activeScopeKey = `${trading.attached ? trading.replayId ?? '' : 'none'}|${latestRewindKey}`;

  const [planningToolState, setPlanningToolState] = useState<{
    scope: string;
    tool: ChartPlanningTool;
  }>({ scope: '', tool: null });
  const activePlanningTool: ChartPlanningTool =
    planningToolState.scope === activeScopeKey ? planningToolState.tool : null;
  const setActivePlanningTool = useCallback(
    (next: ChartPlanningTool) => {
      setPlanningToolState({ scope: activeScopeKey, tool: next });
    },
    [activeScopeKey],
  );

  const [positionToolState, setPositionToolState] = useState<{
    scope: string;
    tool: PositionToolPlacement | null;
  }>({ scope: '', tool: null });
  const positionTool: PositionToolPlacement | null =
    positionToolState.scope === activeScopeKey ? positionToolState.tool : null;
  const setPositionTool = useCallback(
    (next: PositionToolPlacement | null) => {
      setPositionToolState({ scope: activeScopeKey, tool: next });
    },
    [activeScopeKey],
  );

  const [toolScreenRect, setToolScreenRect] = useState<PositionToolScreenRect | null>(null);
  const [toolRiskPct, setToolRiskPct] = useState<string>('1');
  const [toolBusy, setToolBusy] = useState(false);

  const [hoveredCursor, setHoveredCursor] = useState<string | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<HoveredMarkerState | null>(null);
  const [dragBadge, setDragBadge] = useState<ActiveDragBadgeState | null>(null);

  const [contextMenuState, setContextMenuState] = useState<{
    scope: string;
    menu: ContextMenuState;
  }>({
    scope: '',
    menu: {
      open: false,
      x: 0,
      y: 0,
      priceStr: '',
      actions: [],
    },
  });
  const contextMenu: ContextMenuState =
    contextMenuState.scope === activeScopeKey
      ? contextMenuState.menu
      : { open: false, x: 0, y: 0, priceStr: '', actions: [] };

  const [confirmOrderModal, setConfirmOrderModal] = useState<PendingOrderConfirmation | null>(null);
  const [pendingSubmitReq, setPendingSubmitReq] = useState<PlaceOrderRequest | null>(null);
  const [clearToolAfterConfirm, setClearToolAfterConfirm] = useState(false);
  const [orderSubmitting, setOrderSubmitting] = useState(false);

  const [closePosConfirm, setClosePosConfirm] = useState<PositionSchema | null>(null);
  const [closingBusy, setClosingBusy] = useState(false);

  // Synced lot value for QuickTradeOverlay & Chart actions without effects
  const [lotOverride, setLotOverride] = useState<{ replayId: string | null; value: string } | null>(
    null,
  );
  const syncedLot =
    (lotOverride && lotOverride.replayId === trading.replayId ? lotOverride.value : null) ??
    trading.ticketPrefs.last_lot ??
    resolveInitialDefaultLot(tradingSettings.default_lot, trading.quote);

  const handleChangeSyncedLot = useCallback(
    (nextLot: string) => {
      setLotOverride({ replayId: trading.replayId, value: nextLot });
      onSyncLotToTicket?.(nextLot);
      tradingStore.updateTicketPrefs({ last_lot: nextLot });
    },
    [onSyncLotToTicket, trading.replayId, tradingStore],
  );

  // Cached backend SL/TP level metrics (`pnl_at_sl`, `pnl_at_tp`, `risk_reward_ratio`) per resting position/order
  const metricsScopeRef = useRef<string>('');
  const levelMetricsRef = useRef<Record<string, LevelMetricEntry>>({});
  const inFlightMetricKeysRef = useRef<Set<string>>(new Set());
  const [metricsRevision, setMetricsRevision] = useState(0);

  useEffect(() => {
    if (metricsScopeRef.current !== activeScopeKey) {
      metricsScopeRef.current = activeScopeKey;
      levelMetricsRef.current = {};
      inFlightMetricKeysRef.current.clear();
    }
    if (!apiClient || !trading.attached || !trading.replayId) return;
    const rid = trading.replayId;
    const needed: Array<{
      key: string;
      req:
        | { replay_id: string; position_id: string }
        | { replay_id: string; order_id: string };
    }> = [];

    for (const pos of trading.openPositions) {
      if (!pos.sl && !pos.tp) continue;
      const volStr = pos.volume;
      const key = `pos:${pos.id}|${pos.sl ?? ''}|${pos.tp ?? ''}|${formatLotsCompat(volStr, lotStep)}`;
      if (!levelMetricsRef.current[key] && !inFlightMetricKeysRef.current.has(key)) {
        needed.push({ key, req: { replay_id: rid, position_id: pos.id } });
      }
    }
    for (const ord of trading.pendingOrders) {
      if (!ord.sl && !ord.tp) continue;
      const trig =
        ord.type === 'stop_limit'
          ? (ord.stop_triggered ? ord.limit_price : ord.stop_price) ?? ord.price ?? ''
          : ord.price ?? '';
      const key = `ord:${ord.id}|${trig}|${ord.sl ?? ''}|${ord.tp ?? ''}|${ord.volume}`;
      if (!levelMetricsRef.current[key] && !inFlightMetricKeysRef.current.has(key)) {
        needed.push({ key, req: { replay_id: rid, order_id: ord.id } });
      }
    }

    if (needed.length === 0) return;
    for (const item of needed) {
      inFlightMetricKeysRef.current.add(item.key);
      void apiClient
        .previewTradingOrder({
          ...item.req,
          side: 'buy',
          order_type: 'market',
          volume: lotStep,
          clear_sl: false,
          clear_tp: false,
          time_in_force: 'gtc',
        })
        .then((res) => {
          levelMetricsRef.current = {
            ...levelMetricsRef.current,
            [item.key]: {
              pnlAtSl: res.pnl_at_sl ?? null,
              pnlAtTp: res.pnl_at_tp ?? null,
              rrRatio: res.risk_reward_ratio ?? null,
            },
          };
          setMetricsRevision((r) => r + 1);
        })
        .catch(() => {})
        .finally(() => {
          inFlightMetricKeysRef.current.delete(item.key);
        });
    }
  }, [
    apiClient,
    activeScopeKey,
    trading.attached,
    trading.replayId,
    trading.openPositions,
    trading.pendingOrders,
    lotStep,
  ]);

  const barTimeRefs = useMemo(() => bars.map((b) => ({ timeSec: b.time })), [bars]);

  const activeDragRef = useRef<InternalDragContext | null>(null);
  const dragPreviewTimerRef = useRef<number | null>(null);
  const dragGenRef = useRef(0);
  const lastHoverHitIdRef = useRef<string | null>(null);
  const latestToolRef = useRef<PositionToolPlacement | null>(null);
  useEffect(() => {
    latestToolRef.current = positionTool;
  }, [positionTool]);

  const pushOverlaySnapshot = useCallback(
    (overrideDrag?: InternalDragContext | null, overrideHoverId?: string | null) => {
      const dragCtx = overrideDrag !== undefined ? overrideDrag : activeDragRef.current;
      const activeDragSnap: ActiveLineDragState | null = dragCtx
        ? {
            ownerId: dragCtx.ownerId,
            ownerKind: dragCtx.ownerKind,
            field: dragCtx.field,
            originalPriceStr: dragCtx.originalPriceStr,
            currentPriceStr: dragCtx.currentPriceStr,
            currentPriceNum: dragCtx.currentPriceNum,
            valid: dragCtx.valid,
            rejectionReason: dragCtx.rejectionReason,
            badgeText: dragCtx.badgeText,
            pipsText: dragCtx.pipsText,
            pnlText: dragCtx.pnlText,
            rrText: dragCtx.rrText,
            pointerX: dragCtx.pointerX,
            pointerY: dragCtx.pointerY,
          }
        : null;

      const snap: TradingOverlaySnapshot = {
        enabled: trading.attached && trading.mode !== 'no_session',
        readOnly: trading.readOnly,
        disabled: controlsDisabled,
        theme,
        symbol: trading.symbol,
        timeframe,
        digits,
        lotStep,
        currency,
        cursorUtc: trading.cursorUtc,
        quote: trading.quote,
        rules: trading.rules,
        openPositions: trading.openPositions,
        pendingOrders: trading.pendingOrders,
        closedPositions: trading.chartMarkerClosed,
        historyOrders: trading.chartMarkerOrders,
        selectedPositionId: trading.selectedPositionId,
        showTradeLines: tradingSettings.chart_show_trade_lines ?? true,
        labelMode: tradingSettings.chart_trade_label_mode ?? 'both',
        showTradeMarkers: tradingSettings.chart_show_trade_markers ?? true,
        showPendingMarkers: tradingSettings.chart_show_pending_markers ?? false,
        draftOrder,
        positionTool: latestToolRef.current,
        activeDrag: activeDragSnap,
        hoveredTargetId:
          overrideHoverId !== undefined ? overrideHoverId : lastHoverHitIdRef.current,
        hoveredBarTimes: barTimeRefs,
        levelMetricsByKey: levelMetricsRef.current,
        onPositionToolLayout: (rect) => {
          setToolScreenRect((prev) => {
            if (!rect && !prev) return prev;
            if (
              rect &&
              prev &&
              Math.abs(rect.x1 - prev.x1) < 1 &&
              Math.abs(rect.x2 - prev.x2) < 1 &&
              Math.abs(rect.entryY - prev.entryY) < 1 &&
              Math.abs(rect.slY - prev.slY) < 1 &&
              Math.abs(rect.tpY - prev.tpY) < 1
            ) {
              return prev;
            }
            return rect;
          });
        },
      };

      paneRef.current?.setOverlaySnapshot(snap);
    },
    [
      paneRef,
      trading.attached,
      trading.mode,
      trading.readOnly,
      trading.symbol,
      trading.cursorUtc,
      trading.quote,
      trading.rules,
      trading.openPositions,
      trading.pendingOrders,
      trading.chartMarkerClosed,
      trading.chartMarkerOrders,
      trading.selectedPositionId,
      controlsDisabled,
      theme,
      timeframe,
      digits,
      lotStep,
      currency,
      tradingSettings.chart_show_trade_lines,
      tradingSettings.chart_trade_label_mode,
      tradingSettings.chart_show_trade_markers,
      tradingSettings.chart_show_pending_markers,
      draftOrder,
      barTimeRefs,
    ],
  );

  // Sync overlay primitive whenever TradingStore (already throttled to ~15 fps) or display settings update
  useEffect(() => {
    pushOverlaySnapshot();
  }, [pushOverlaySnapshot, metricsRevision, positionTool]);

  // Execute a confirmed or one-click order directly cleanly
  const submitPlaceOrder = useCallback(
    async (req: PlaceOrderRequest, enableOneClickAfter?: boolean, clearTool = false) => {
      if (!apiClient || !trading.replayId || orderSubmitting) return;
      setOrderSubmitting(true);
      try {
        const res = await apiClient.placeTradingOrder(req);
        if (enableOneClickAfter) {
          await onUpdateOneClickTrading(true);
        }
        const pxStr = formatPrice(
          res.order.price ?? (req.side === 'buy' ? trading.quote?.ask : trading.quote?.bid),
          digits,
        );
        tradingStore.applyMutationState(res.state, {
          dedupeKey:
            res.order.status === 'filled'
              ? `trd-fill-${res.order.id}`
              : `trd-placed-ord-${res.order.id}`,
          severity: 'info',
          title:
            res.order.status === 'filled'
              ? `Order Filled (${req.side.toUpperCase()})`
              : `Pending Order Placed`,
          detail: `${req.side.toUpperCase()} ${req.volume} ${trading.symbol} @ ${pxStr}`,
        });
        if (clearTool) {
          setPositionTool(null);
          setActivePlanningTool(null);
        }
        setConfirmOrderModal(null);
        setPendingSubmitReq(null);
        setClearToolAfterConfirm(false);
      } catch (err) {
        tradingStore.reportActionError(err, 'Order Submission Rejected');
        setConfirmOrderModal(null);
        setPendingSubmitReq(null);
        setClearToolAfterConfirm(false);
      } finally {
        setOrderSubmitting(false);
      }
    },
    [
      apiClient,
      trading.replayId,
      trading.quote,
      trading.symbol,
      orderSubmitting,
      onUpdateOneClickTrading,
      digits,
      tradingStore,
      setPositionTool,
      setActivePlanningTool,
    ],
  );

  const triggerOrderFlow = useCallback(
    async (params: {
      side: OrderSide;
      orderType: OrderType;
      volume: string;
      entryPriceStr?: string | null;
      slStr?: string | null;
      tpStr?: string | null;
      clearToolOnSuccess?: boolean;
    }) => {
      if (!apiClient || !trading.replayId || controlsDisabled || orderSubmitting) return;
      const limits = trading.quote
        ? {
            lot_min: trading.quote.lot_min,
            lot_max: trading.quote.lot_max,
            lot_step: trading.quote.lot_step,
          }
        : { lot_min: '0.01', lot_max: '100', lot_step: '0.01' };
      const lotCheck = validateLotInput(params.volume, limits);
      if (!lotCheck.valid || !lotCheck.normalized) {
        tradingStore.reportActionError(
          new Error(lotCheck.error ?? 'Invalid lot size.'),
          'Invalid Order Lot',
        );
        return;
      }

      const req: PlaceOrderRequest = {
        replay_id: trading.replayId,
        symbol: trading.symbol,
        side: params.side,
        order_type: params.orderType,
        volume: lotCheck.normalized,
        price:
          params.orderType === 'limit' || params.orderType === 'stop'
            ? params.entryPriceStr ?? undefined
            : undefined,
        sl: params.slStr ?? undefined,
        tp: params.tpStr ?? undefined,
        time_in_force: 'gtc',
        tag: '',
        comment: '',
        oco_cancel_on_manual_cancel: false,
      };

      let preview: TradingPreviewResponse;
      try {
        preview = await apiClient.previewTradingOrder({
          replay_id: trading.replayId,
          symbol: trading.symbol,
          side: params.side,
          order_type: params.orderType,
          volume: lotCheck.normalized,
          price: req.price,
          sl: req.sl,
          tp: req.tp,
          clear_sl: false,
          clear_tp: false,
          time_in_force: 'gtc',
        });
      } catch (err) {
        tradingStore.reportActionError(err, 'Order Preview Failed');
        return;
      }

      if (!preview.valid) {
        tradingStore.reportActionError(
          new AstraApiError({
            code: preview.rejection_code ?? 'INVALID_ORDER',
            message: preview.rejection_reason ?? 'Order rejected by trading engine preview.',
            status: 400,
          }),
          'Order Rejected',
        );
        return;
      }

      if (tradingSettings.one_click_trading) {
        await submitPlaceOrder(req, false, Boolean(params.clearToolOnSuccess));
        return;
      }

      setPendingSubmitReq(req);
      setClearToolAfterConfirm(Boolean(params.clearToolOnSuccess));
      setConfirmOrderModal({
        side: params.side,
        orderType: params.orderType,
        symbol: trading.symbol,
        volume: lotCheck.normalized,
        entryPrice: preview.entry_price ?? params.entryPriceStr ?? null,
        sl: preview.sl ?? params.slStr ?? null,
        tp: preview.tp ?? params.tpStr ?? null,
        preview,
      });
    },
    [
      apiClient,
      trading.replayId,
      trading.quote,
      trading.symbol,
      controlsDisabled,
      orderSubmitting,
      tradingStore,
      tradingSettings.one_click_trading,
      submitPlaceOrder,
    ],
  );

  // Quick Buy / Sell button click from `[data-slot="buy-sell-overlay"]`
  const handleTriggerQuickSide = useCallback(
    (side: OrderSide) => {
      void triggerOrderFlow({
        side,
        orderType: 'market',
        volume: syncedLot,
        slStr: draftOrder?.slPriceStr ?? null,
        tpStr: draftOrder?.tpPriceStr ?? null,
      });
    },
    [triggerOrderFlow, syncedLot, draftOrder?.slPriceStr, draftOrder?.tpPriceStr],
  );

  // Close position initiated from Entry Tag `[×]`
  const executeClosePosition = useCallback(
    async (pos: PositionSchema) => {
      if (!apiClient || !trading.replayId || closingBusy) return;
      setClosingBusy(true);
      try {
        const res = await apiClient.closeTradingPosition(pos.id, { replay_id: trading.replayId });
        tradingStore.applyMutationState(res.state, {
          dedupeKey: `pos-close-${pos.id}`,
          severity: 'info',
          title: 'Position Closed',
          detail: `${pos.side.toUpperCase()} ${pos.volume} ${pos.symbol}${
            res.realized_pnl ? ` · Net ${formatMoney(res.realized_pnl, currency, { signed: true })}` : ''
          }`,
        });
        setClosePosConfirm(null);
      } catch (err) {
        tradingStore.reportActionError(err, 'Close Position Failed');
        setClosePosConfirm(null);
      } finally {
        setClosingBusy(false);
      }
    },
    [apiClient, trading.replayId, closingBusy, tradingStore, currency],
  );

  const requestClosePosition = useCallback(
    (positionId: string) => {
      const target = trading.openPositions.find((p) => p.id === positionId);
      if (!target || controlsDisabled) return;
      if (tradingSettings.one_click_trading) {
        void executeClosePosition(target);
      } else {
        setClosePosConfirm(target);
      }
    },
    [trading.openPositions, controlsDisabled, tradingSettings.one_click_trading, executeClosePosition],
  );

  const requestCancelPendingOrder = useCallback(
    async (orderId: string) => {
      if (!apiClient || !trading.replayId || controlsDisabled) return;
      try {
        const res = await apiClient.cancelTradingOrder(orderId, trading.replayId);
        tradingStore.applyMutationState(res.state, {
          dedupeKey: `ord-cancel-${orderId}`,
          severity: 'info',
          title: 'Pending Order Cancelled',
          detail: `Order ${orderId} cancelled.`,
        });
      } catch (err) {
        tradingStore.reportActionError(err, 'Cancel Order Failed');
      }
    },
    [apiClient, trading.replayId, controlsDisabled, tradingStore],
  );

  // Position Planning Tool: place initial box or refresh on Risk % change
  const requestPositionToolPreview = useCallback(
    async (params: {
      side: OrderSide;
      anchorTimeSec: number;
      entryPriceStr: string;
      slPriceStr?: string | null;
      tpPriceStr?: string | null;
      riskPercent?: string;
    }) => {
      if (!apiClient || !trading.replayId || controlsDisabled) return null;
      setToolBusy(true);
      try {
        const res = await apiClient.previewPositionTool({
          replay_id: trading.replayId,
          symbol: trading.symbol,
          side: params.side,
          entry_price: params.entryPriceStr,
          sl_price: params.slPriceStr ?? undefined,
          tp_price: params.tpPriceStr ?? undefined,
          risk_percent: params.riskPercent ?? toolRiskPct,
          risk_basis: 'balance',
          rr_ratio: '2',
        });
        const nextTool: PositionToolPlacement = {
          side: res.side,
          orderType: res.order_type,
          anchorTimeSec: params.anchorTimeSec,
          entryPriceStr: res.entry_price,
          slPriceStr: res.sl_price,
          tpPriceStr: res.tp_price,
          suggestedVolume: res.suggested_volume,
          actualRiskAmount: res.actual_risk_amount,
          actualRiskPercent: res.actual_risk_percent,
          pnlAtSl: res.pnl_at_sl ?? null,
          pnlAtTp: res.pnl_at_tp ?? null,
          rrRatio: res.risk_reward_ratio ?? null,
          slPips: res.sl_pips ?? null,
          tpPips: res.tp_pips ?? null,
          requiredMargin: res.required_margin,
          clamped: res.clamped,
          clampNote: res.clamp_note ?? null,
          valid: res.valid,
          rejectionReason: res.rejection_reason ?? null,
          accountCurrency: res.account_currency,
        };
        setPositionTool(nextTool);
        const pane = paneRef.current;
        const rect = pane?.getPlotRect();
        if (pane && rect) {
          const entryY = pane.priceToY(Number(nextTool.entryPriceStr));
          const slY = pane.priceToY(Number(nextTool.slPriceStr));
          const tpY = pane.priceToY(Number(nextTool.tpPriceStr));
          if (entryY !== null && slY !== null && tpY !== null) {
            const x1 = Math.max(24, rect.width * 0.35);
            setToolScreenRect({
              x1,
              x2: x1 + 200,
              entryY,
              slY,
              tpY,
              plotHeight: Math.max(240, rect.height),
            });
          }
        }
        return nextTool;
      } catch (err) {
        tradingStore.reportActionError(err, 'Position Tool Preview Failed');
        return null;
      } finally {
        setToolBusy(false);
      }
    },
    [
      apiClient,
      paneRef,
      trading.replayId,
      trading.symbol,
      controlsDisabled,
      toolRiskPct,
      tradingStore,
      setPositionTool,
    ],
  );

  const handlePlacePositionToolOrder = useCallback(() => {
    const pt = positionTool;
    if (!pt || !pt.valid) return;
    handleChangeSyncedLot(pt.suggestedVolume);
    onPrefillTicketFromChart?.({
      side: pt.side,
      orderType: pt.orderType,
      entryPriceStr: pt.orderType === 'market' ? undefined : pt.entryPriceStr,
    });
    void triggerOrderFlow({
      side: pt.side,
      orderType: pt.orderType,
      volume: pt.suggestedVolume,
      entryPriceStr: pt.orderType === 'market' ? undefined : pt.entryPriceStr,
      slStr: pt.slPriceStr,
      tpStr: pt.tpPriceStr,
      clearToolOnSuccess: true,
    });
  }, [positionTool, handleChangeSyncedLot, onPrefillTicketFromChart, triggerOrderFlow]);

  const handleClearPositionTool = useCallback(() => {
    setPositionTool(null);
    setActivePlanningTool(null);
  }, [setActivePlanningTool, setPositionTool]);

  // Preview evaluation during drag for Position / Pending Order / Tool
  const runDragPreview = useCallback(
    async (ctx: InternalDragContext): Promise<{ valid: boolean; reason: string | null }> => {
      if (!apiClient || !trading.replayId) {
        return { valid: true, reason: null };
      }

      if (ctx.ownerKind === 'position') {
        const res = await apiClient.previewTradingOrder({
          replay_id: trading.replayId,
          position_id: ctx.ownerId,
          side: 'buy',
          order_type: 'market',
          volume: lotStep,
          sl: ctx.field === 'sl' ? ctx.currentPriceStr : undefined,
          tp: ctx.field === 'tp' ? ctx.currentPriceStr : undefined,
          clear_sl: false,
          clear_tp: false,
          time_in_force: 'gtc',
        });
        const pnlStr = ctx.field === 'sl' ? res.pnl_at_sl : res.pnl_at_tp;
        const pipsStr = ctx.field === 'sl' ? res.sl_pips : res.tp_pips;
        const rrText = res.risk_reward_ratio
          ? ctx.field === 'sl'
            ? '-1.00R'
            : `+${res.risk_reward_ratio}R`
          : null;
        const pnlText = pnlStr ? formatMoney(pnlStr, currency, { signed: true }) : null;
        const pipsText = pipsStr
          ? `${formatSignedPips(
              ctx.field === 'sl' ? `-${pipsStr}` : pipsStr,
            )}p`
          : null;
        ctx.valid = res.valid;
        ctx.rejectionReason = res.rejection_reason ?? null;
        ctx.pnlText = pnlText;
        ctx.pipsText = pipsText;
        ctx.rrText = rrText;
        ctx.badgeText = res.valid
          ? [pnlText, pipsText, rrText].filter(Boolean).join(' · ')
          : res.rejection_reason ?? 'Invalid level';
        ctx.previewSettledForPrice = ctx.currentPriceStr;
        return { valid: res.valid, reason: res.rejection_reason ?? null };
      }

      if (ctx.ownerKind === 'order') {
        const ord = trading.pendingOrders.find((o) => o.id === ctx.ownerId);
        if (!ord) return { valid: false, reason: 'Order no longer pending.' };
        const res = await apiClient.previewTradingOrder({
          replay_id: trading.replayId,
          order_id: ctx.ownerId,
          side: ord.side,
          order_type: ord.type,
          volume: ord.volume,
          price: ctx.field === 'entry' ? ctx.currentPriceStr : undefined,
          stop_price: ctx.field === 'stop' ? ctx.currentPriceStr : undefined,
          limit_price: ctx.field === 'limit' ? ctx.currentPriceStr : undefined,
          sl: ctx.field === 'sl' ? ctx.currentPriceStr : undefined,
          tp: ctx.field === 'tp' ? ctx.currentPriceStr : undefined,
          clear_sl: false,
          clear_tp: false,
          time_in_force: ord.time_in_force ?? 'gtc',
        });
        const pnlStr =
          ctx.field === 'sl'
            ? res.pnl_at_sl
            : ctx.field === 'tp'
              ? res.pnl_at_tp
              : null;
        const pipsStr =
          ctx.field === 'sl'
            ? res.sl_pips
            : ctx.field === 'tp'
              ? res.tp_pips
              : null;
        ctx.valid = res.valid;
        ctx.rejectionReason = res.rejection_reason ?? null;
        ctx.pnlText = pnlStr ? formatMoney(pnlStr, currency, { signed: true }) : null;
        const pipsRaw =
          ctx.field === 'sl' && pipsStr && !pipsStr.startsWith('-') ? `-${pipsStr}` : pipsStr;
        ctx.pipsText = pipsRaw ? `${formatSignedPips(pipsRaw)}p` : null;
        ctx.rrText = res.risk_reward_ratio ? formatRMultiple(res.risk_reward_ratio) : null;
        ctx.badgeText = res.valid
          ? [ctx.pnlText, ctx.pipsText, ctx.rrText].filter(Boolean).join(' · ') || 'Valid'
          : res.rejection_reason ?? 'Invalid level';
        ctx.previewSettledForPrice = ctx.currentPriceStr;
        return { valid: res.valid, reason: res.rejection_reason ?? null };
      }

      if (ctx.ownerKind === 'tool' && latestToolRef.current) {
        const pt = latestToolRef.current;
        const nextEntry = ctx.field === 'entry' ? ctx.currentPriceStr : pt.entryPriceStr;
        const nextSl = ctx.field === 'sl' ? ctx.currentPriceStr : pt.slPriceStr;
        const nextTp = ctx.field === 'tp' ? ctx.currentPriceStr : pt.tpPriceStr;
        const updated = await requestPositionToolPreview({
          side: pt.side,
          anchorTimeSec: pt.anchorTimeSec,
          entryPriceStr: nextEntry,
          slPriceStr: nextSl,
          tpPriceStr: nextTp,
          riskPercent: toolRiskPct,
        });
        if (updated) {
          ctx.valid = updated.valid;
          ctx.rejectionReason = updated.rejectionReason;
          ctx.pnlText =
            ctx.field === 'sl'
              ? updated.pnlAtSl
                ? formatMoney(updated.pnlAtSl, updated.accountCurrency, { signed: true })
                : null
              : updated.pnlAtTp
                ? formatMoney(updated.pnlAtTp, updated.accountCurrency, { signed: true })
                : null;
          ctx.pipsText =
            ctx.field === 'sl'
              ? updated.slPips
                ? `-${updated.slPips}p`
                : null
              : updated.tpPips
                ? `+${updated.tpPips}p`
                : null;
          ctx.rrText = updated.rrRatio ? `${updated.rrRatio}R` : null;
          ctx.badgeText = updated.valid
            ? `${updated.suggestedVolume} lots${ctx.rrText ? ` · ${ctx.rrText}` : ''}`
            : updated.rejectionReason ?? 'Invalid';
          ctx.previewSettledForPrice = ctx.currentPriceStr;
          return { valid: updated.valid, reason: updated.rejectionReason };
        }
      }

      return { valid: true, reason: null };
    },
    [
      apiClient,
      trading.replayId,
      trading.pendingOrders,
      currency,
      lotStep,
      requestPositionToolPreview,
      toolRiskPct,
    ],
  );

  // Commit optimistic PATCH + rollback on rejection after valid drop
  const commitDragDrop = useCallback(
    async (ctx: InternalDragContext) => {
      if (ctx.ownerKind === 'draft') {
        onApplyDraftPriceToTicket?.(ctx.field, ctx.currentPriceStr);
        return;
      }
      if (ctx.ownerKind === 'tool') {
        if (ctx.previewSettledForPrice !== ctx.currentPriceStr) {
          await runDragPreview(ctx);
        }
        return;
      }
      if (!apiClient || !trading.replayId) return;

      if (ctx.previewSettledForPrice !== ctx.currentPriceStr) {
        const check = await runDragPreview(ctx);
        if (!check.valid) {
          tradingStore.reportActionError(
            new AstraApiError({
              code: 'INVALID_LEVEL',
              message: check.reason ?? 'Level lies on the wrong side of price.',
              status: 400,
            }),
            'Invalid Price Level',
          );
          return;
        }
      } else if (!ctx.valid) {
        tradingStore.reportActionError(
          new AstraApiError({
            code: 'INVALID_LEVEL',
            message: ctx.rejectionReason ?? 'Level lies on the wrong side of price.',
            status: 400,
          }),
          'Invalid Price Level',
        );
        return;
      }

      if (ctx.ownerKind === 'position') {
        const existing = trading.openPositions.find((p) => p.id === ctx.ownerId);
        if (!existing) return;
        const nextSl = ctx.field === 'sl' ? ctx.currentPriceStr : existing.sl ?? null;
        const nextTp = ctx.field === 'tp' ? ctx.currentPriceStr : existing.tp ?? null;
        const prevSnap = tradingStore.applyOptimisticPositionSlTp(ctx.ownerId, nextSl, nextTp);
        try {
          const res = await apiClient.modifyTradingPosition(ctx.ownerId, {
            replay_id: trading.replayId,
            sl: ctx.field === 'sl' ? ctx.currentPriceStr : undefined,
            tp: ctx.field === 'tp' ? ctx.currentPriceStr : undefined,
            clear_sl: false,
            clear_tp: false,
            clear_trailing_stop: false,
            clear_break_even: false,
          });
          tradingStore.applyMutationState(res.state, {
            dedupeKey: `pos-mod-${ctx.ownerId}`,
            severity: 'info',
            title: `Position ${ctx.field.toUpperCase()} Updated`,
            detail: `${existing.id} ${ctx.field.toUpperCase()} -> ${formatPrice(ctx.currentPriceStr, digits)}`,
          });
        } catch (err) {
          tradingStore.rollbackOptimisticPosition(prevSnap);
          tradingStore.reportActionError(err, 'Modify Position Failed');
        }
        return;
      }

      if (ctx.ownerKind === 'order') {
        const existing = trading.pendingOrders.find((o) => o.id === ctx.ownerId);
        if (!existing) return;
        const patch: {
          price?: string | null;
          stop_price?: string | null;
          limit_price?: string | null;
          sl?: string | null;
          tp?: string | null;
        } = {};
        if (ctx.field === 'entry') patch.price = ctx.currentPriceStr;
        if (ctx.field === 'stop') patch.stop_price = ctx.currentPriceStr;
        if (ctx.field === 'limit') patch.limit_price = ctx.currentPriceStr;
        if (ctx.field === 'sl') patch.sl = ctx.currentPriceStr;
        if (ctx.field === 'tp') patch.tp = ctx.currentPriceStr;

        const prevSnap = tradingStore.applyOptimisticOrderPatch(ctx.ownerId, patch);
        try {
          const res = await apiClient.modifyTradingOrder(ctx.ownerId, {
            replay_id: trading.replayId,
            price: ctx.field === 'entry' ? ctx.currentPriceStr : undefined,
            stop_price: ctx.field === 'stop' ? ctx.currentPriceStr : undefined,
            limit_price: ctx.field === 'limit' ? ctx.currentPriceStr : undefined,
            sl: ctx.field === 'sl' ? ctx.currentPriceStr : undefined,
            tp: ctx.field === 'tp' ? ctx.currentPriceStr : undefined,
            clear_sl: false,
            clear_tp: false,
          });
          tradingStore.applyMutationState(res.state, {
            dedupeKey: `ord-mod-${ctx.ownerId}`,
            severity: 'info',
            title: 'Pending Order Updated',
            detail: `${existing.id} updated -> ${formatPrice(ctx.currentPriceStr, digits)}`,
          });
        } catch (err) {
          tradingStore.rollbackOptimisticOrder(prevSnap);
          tradingStore.reportActionError(err, 'Modify Order Failed');
        }
      }
    },
    [
      apiClient,
      trading.replayId,
      trading.openPositions,
      trading.pendingOrders,
      tradingStore,
      digits,
      onApplyDraftPriceToTicket,
      runDragPreview,
    ],
  );

  // Begin drag session with window listeners (`Esc` & outside-bounds cancel, live <16ms sync)
  const beginDragSession = useCallback(
    (init: {
      ownerId: string;
      ownerKind: 'position' | 'order' | 'draft' | 'tool';
      field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop';
      priceStr: string;
      priceNum: number;
      clientX: number;
      clientY: number;
    }) => {
      const pane = paneRef.current;
      const plotRect = pane?.getPlotRect();
      if (!pane || !plotRect) return;

      pane.setInteractionLocked(true);
      const localX = init.clientX - plotRect.left;
      const localY = init.clientY - plotRect.top;

      const ctx: InternalDragContext = {
        ownerId: init.ownerId,
        ownerKind: init.ownerKind,
        field: init.field,
        originalPriceStr: init.priceStr,
        currentPriceStr: init.priceStr,
        currentPriceNum: init.priceNum,
        valid: true,
        rejectionReason: null,
        badgeText: '',
        pipsText: null,
        pnlText: null,
        rrText: null,
        pointerX: localX,
        pointerY: localY,
        outOfBounds: false,
        previewSettledForPrice: init.priceStr,
      };
      activeDragRef.current = ctx;
      pushOverlaySnapshot(ctx);
      setDragBadge({
        text: formatPrice(ctx.currentPriceStr, digits),
        pipsText: null,
        pnlText: null,
        rrText: null,
        valid: true,
        rejectionReason: null,
        outOfBounds: false,
        x: localX,
        y: localY,
      });

      const cleanup = () => {
        if (dragPreviewTimerRef.current !== null) {
          window.clearTimeout(dragPreviewTimerRef.current);
          dragPreviewTimerRef.current = null;
        }
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
        window.removeEventListener('keydown', onWindowKey);
        window.removeEventListener('blur', onWindowCancel);
        pane.setInteractionLocked(false);
        activeDragRef.current = null;
        setDragBadge(null);
        pushOverlaySnapshot(null);
      };

      const onWindowKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          dragGenRef.current += 1;
          cleanup();
        }
      };

      const onWindowCancel = () => {
        dragGenRef.current += 1;
        cleanup();
      };

      const onWindowMove = (ev: PointerEvent) => {
        const cur = activeDragRef.current;
        if (!cur) return;
        const rect = pane.getPlotRect();
        if (!rect) return;
        const lx = ev.clientX - rect.left;
        const ly = ev.clientY - rect.top;
        const inside =
          ev.clientX >= rect.left &&
          ev.clientX <= rect.right &&
          ev.clientY >= rect.top &&
          ev.clientY <= rect.bottom;
        cur.pointerX = lx;
        cur.pointerY = ly;
        cur.outOfBounds = !inside;

        if (!inside) {
          pushOverlaySnapshot(cur);
          setDragBadge({
            text: 'Release outside chart to cancel',
            pipsText: null,
            pnlText: null,
            rrText: null,
            valid: true,
            rejectionReason: null,
            outOfBounds: true,
            x: Math.max(12, Math.min(rect.width - 140, lx)),
            y: Math.max(12, Math.min(rect.height - 40, ly)),
          });
          return;
        }

        const rawPrice = pane.yToPrice(ly);
        if (rawPrice === null) return;
        const snapped = snapPriceToTick(rawPrice, tickSize, digits);
        if (!snapped) return;
        cur.currentPriceStr = snapped;
        cur.currentPriceNum = Number(snapped);
        cur.previewSettledForPrice = null;

        if (cur.ownerKind === 'draft') {
          onApplyDraftPriceToTicket?.(cur.field, snapped);
        }

        // Immediate canvas update (<16ms drag latency!)
        pushOverlaySnapshot(cur);
        setDragBadge({
          text: snapped,
          pipsText: cur.pipsText,
          pnlText: cur.pnlText,
          rrText: cur.rrText,
          valid: cur.valid,
          rejectionReason: cur.rejectionReason,
          outOfBounds: false,
          x: lx,
          y: ly,
        });

        const gen = ++dragGenRef.current;
        if (dragPreviewTimerRef.current !== null) {
          window.clearTimeout(dragPreviewTimerRef.current);
        }
        dragPreviewTimerRef.current = window.setTimeout(() => {
          dragPreviewTimerRef.current = null;
          const activeNow = activeDragRef.current;
          if (!activeNow || gen !== dragGenRef.current) return;
          void runDragPreview(activeNow).then(() => {
            if (!activeDragRef.current || gen !== dragGenRef.current) return;
            pushOverlaySnapshot(activeDragRef.current);
            setDragBadge({
              text: activeDragRef.current.currentPriceStr,
              pipsText: activeDragRef.current.pipsText,
              pnlText: activeDragRef.current.pnlText,
              rrText: activeDragRef.current.rrText,
              valid: activeDragRef.current.valid,
              rejectionReason: activeDragRef.current.rejectionReason,
              outOfBounds: activeDragRef.current.outOfBounds,
              x: activeDragRef.current.pointerX,
              y: activeDragRef.current.pointerY,
            });
          });
        }, 90);
      };

      const onWindowUp = (ev: PointerEvent) => {
        const cur = activeDragRef.current;
        if (!cur) {
          cleanup();
          return;
        }
        const rect = pane.getPlotRect();
        const inside =
          rect !== null &&
          ev.clientX >= rect.left &&
          ev.clientX <= rect.right &&
          ev.clientY >= rect.top &&
          ev.clientY <= rect.bottom;
        const snapshotToCommit: InternalDragContext = { ...cur };
        cleanup();
        if (!inside || snapshotToCommit.currentPriceStr === snapshotToCommit.originalPriceStr) {
          return;
        }
        void commitDragDrop(snapshotToCommit);
      };

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowCancel);
      window.addEventListener('keydown', onWindowKey);
      window.addEventListener('blur', onWindowCancel);
    },
    [
      paneRef,
      digits,
      tickSize,
      pushOverlaySnapshot,
      onApplyDraftPriceToTicket,
      runDragPreview,
      commitDragDrop,
    ],
  );

  // Open Right-Click / Long-Press Context Menu at chart price
  const openContextMenuAt = useCallback(
    (clientX: number, clientY: number) => {
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      if (!pane || !rect || pickReplayStartMode) return;
      const lx = clientX - rect.left;
      const ly = clientY - rect.top;
      const rawPrice = pane.yToPrice(ly);
      if (rawPrice === null) return;
      const snapped = snapPriceToTick(rawPrice, tickSize, digits);
      if (!snapped) return;

      const blockReason =
        trading.mode === 'no_session'
          ? 'Open a session to trade.'
          : trading.mode === 'read_only'
            ? 'Read-only ended session.'
            : trading.mode !== 'active'
              ? 'Trading disabled in current state.'
              : undefined;

      const actions = evaluateChartOrderContextActions({
        cursorPriceStr: snapped,
        quote: trading.quote,
        digits,
        disabled: controlsDisabled || !trading.attached,
        disabledReason: blockReason,
        alertDisabled: alertsReadOnly || trading.mode === 'read_only',
        alertDisabledReason: 'Read-only ended session.',
      });

      const clampedX = Math.max(8, Math.min(Math.max(8, rect.width - 240), lx));
      const clampedY = Math.max(8, Math.min(Math.max(8, rect.height - 260), ly));
      setContextMenuState({
        scope: activeScopeKey,
        menu: {
          open: true,
          x: clampedX,
          y: clampedY,
          priceStr: snapped,
          actions,
        },
      });
    },
    [
      paneRef,
      pickReplayStartMode,
      tickSize,
      digits,
      trading.mode,
      trading.quote,
      trading.attached,
      alertsReadOnly,
      controlsDisabled,
      activeScopeKey,
    ],
  );

  // Long-press timer tracking
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  }, []);

  const handlePointerDownChart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      cancelLongPress();
      if (pickReplayStartMode) return;
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      if (!pane || !rect) return;

      if (e.button === 2) {
        return;
      }
      if (e.button !== 0) return;

      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;

      // Position Planning Tool active click places new R/R planning box cleanly via backend before line hit checks
      if (activePlanningTool && !controlsDisabled && trading.attached) {
        const rawPx = pane.yToPrice(ly);
        const snapped = rawPx !== null ? snapPriceToTick(rawPx, tickSize, digits) : null;
        const barTime = pane.xToTimeSec(lx) ?? bars[bars.length - 1]?.time ?? null;
        if (snapped && barTime !== null) {
          e.preventDefault();
          e.stopPropagation();
          void requestPositionToolPreview({
            side: activePlanningTool === 'long' ? 'buy' : 'sell',
            anchorTimeSec: barTime,
            entryPriceStr: snapped,
            riskPercent: toolRiskPct,
          });
          setActivePlanningTool(null);
          return;
        }
      }

      const hit: OverlayHitResult | null = pane.hitTestOverlay(lx, ly);

      if (hit) {
        if (hit.type === 'scroll-to-price') {
          e.preventDefault();
          e.stopPropagation();
          onDisableAutoScale();
          pane.scrollToPrice(hit.priceNum);
          return;
        }
        if (hit.type === 'close-position') {
          e.preventDefault();
          e.stopPropagation();
          requestClosePosition(hit.positionId);
          return;
        }
        if (hit.type === 'cancel-order') {
          e.preventDefault();
          e.stopPropagation();
          void requestCancelPendingOrder(hit.orderId);
          return;
        }
        if (hit.type === 'select-position') {
          e.stopPropagation();
          tradingStore.selectPosition(hit.positionId);
          return;
        }
        if (hit.type === 'hover-marker') {
          if (hit.marker.positionId && onOpenTradeJournal) {
            e.stopPropagation();
            onOpenTradeJournal(hit.marker.positionId);
            return;
          }
        }
        if (hit.type === 'drag-line') {
          e.preventDefault();
          e.stopPropagation();
          beginDragSession({
            ownerId: hit.ownerId,
            ownerKind: hit.ownerKind,
            field: hit.field,
            priceStr: hit.priceStr,
            priceNum: hit.priceNum,
            clientX: e.clientX,
            clientY: e.clientY,
          });
          return;
        }
        if (hit.type === 'drag-tool-handle') {
          e.preventDefault();
          e.stopPropagation();
          beginDragSession({
            ownerId: 'tool',
            ownerKind: 'tool',
            field: hit.field,
            priceStr: hit.priceStr,
            priceNum: hit.priceNum,
            clientX: e.clientX,
            clientY: e.clientY,
          });
          return;
        }
      }

      // Start long-press detection (~520ms stationary pointer)
      longPressStartRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        openContextMenuAt(e.clientX, e.clientY);
      }, 520);
    },
    [
      cancelLongPress,
      pickReplayStartMode,
      paneRef,
      onDisableAutoScale,
      requestClosePosition,
      requestCancelPendingOrder,
      tradingStore,
      beginDragSession,
      activePlanningTool,
      controlsDisabled,
      trading.attached,
      tickSize,
      digits,
      bars,
      requestPositionToolPreview,
      toolRiskPct,
      openContextMenuAt,
      setActivePlanningTool,
      onOpenTradeJournal,
    ],
  );

  const handlePointerMoveChart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (longPressStartRef.current) {
        const dx = e.clientX - longPressStartRef.current.x;
        const dy = e.clientY - longPressStartRef.current.y;
        if (dx * dx + dy * dy > 36) {
          cancelLongPress();
        }
      }
      if (activeDragRef.current) return;
      const pane = paneRef.current;
      const rect = pane?.getPlotRect();
      if (!pane || !rect) return;
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      const hit = pane.hitTestOverlay(lx, ly);

      if (hit?.type === 'hover-marker') {
        setHoveredMarker({ marker: hit.marker, x: hit.x, y: hit.y });
      } else if (hoveredMarker !== null) {
        setHoveredMarker(null);
      }

      const nextId = activePlanningTool ? null : hit && 'id' in hit ? hit.id : null;
      const nextCursor = activePlanningTool ? 'crosshair' : hit ? hit.cursor : null;
      if (nextCursor !== hoveredCursor) {
        setHoveredCursor(nextCursor);
      }
      if (nextId !== lastHoverHitIdRef.current) {
        lastHoverHitIdRef.current = nextId;
        pushOverlaySnapshot(null, nextId);
      }
    },
    [
      cancelLongPress,
      paneRef,
      hoveredMarker,
      hoveredCursor,
      activePlanningTool,
      pushOverlaySnapshot,
    ],
  );

  const handlePointerLeaveChart = useCallback(() => {
    cancelLongPress();
    if (hoveredMarker !== null) setHoveredMarker(null);
    if (hoveredCursor !== null) setHoveredCursor(null);
    if (lastHoverHitIdRef.current !== null) {
      lastHoverHitIdRef.current = null;
      pushOverlaySnapshot(null, null);
    }
  }, [cancelLongPress, hoveredMarker, hoveredCursor, pushOverlaySnapshot]);

  const handleContextMenuChart = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      cancelLongPress();
      if (pickReplayStartMode) return;
      e.preventDefault();
      e.stopPropagation();
      openContextMenuAt(e.clientX, e.clientY);
    },
    [cancelLongPress, pickReplayStartMode, openContextMenuAt],
  );

  // Esc clears Position Tool / Context Menu when not actively dragging
  useEffect(() => {
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !activeDragRef.current) {
        if (contextMenu.open) {
          setContextMenuState((prev) => ({
            ...prev,
            menu: { ...prev.menu, open: false },
          }));
          return;
        }
        if (activePlanningTool !== null || positionTool !== null) {
          setActivePlanningTool(null);
          setPositionTool(null);
        }
      }
    };
    const onWindowUp = () => cancelLongPress();
    window.addEventListener('keydown', onWindowKey);
    window.addEventListener('pointerup', onWindowUp);
    return () => {
      window.removeEventListener('keydown', onWindowKey);
      window.removeEventListener('pointerup', onWindowUp);
    };
  }, [
    contextMenu.open,
    activePlanningTool,
    positionTool,
    cancelLongPress,
    setActivePlanningTool,
    setPositionTool,
  ]);

  const handleSelectContextMenuAction = useCallback(
    (side: OrderSide, orderType: OrderType) => {
      const priceStr = contextMenu.priceStr;
      setContextMenuState((prev) => ({
        ...prev,
        menu: { ...prev.menu, open: false },
      }));
      onPrefillTicketFromChart?.({
        side,
        orderType,
        entryPriceStr: orderType === 'market' ? undefined : priceStr,
      });
      void triggerOrderFlow({
        side,
        orderType,
        volume: syncedLot,
        entryPriceStr: orderType === 'market' ? undefined : priceStr,
      });
    },
    [contextMenu.priceStr, onPrefillTicketFromChart, triggerOrderFlow, syncedLot],
  );

  return {
    activePlanningTool,
    setActivePlanningTool,
    positionTool,
    toolScreenRect,
    toolRiskPct,
    toolBusy,
    onChangeToolRiskPct: (nextPct: string) => {
      setToolRiskPct(nextPct);
      const pt = latestToolRef.current;
      if (pt) {
        void requestPositionToolPreview({
          side: pt.side,
          anchorTimeSec: pt.anchorTimeSec,
          entryPriceStr: pt.entryPriceStr,
          slPriceStr: pt.slPriceStr,
          tpPriceStr: pt.tpPriceStr,
          riskPercent: nextPct,
        });
      }
    },
    onPlacePositionToolOrder: handlePlacePositionToolOrder,
    onClearPositionTool: handleClearPositionTool,
    syncedLot,
    onChangeSyncedLot: handleChangeSyncedLot,
    orderSubmitting,
    onTriggerQuickSide: handleTriggerQuickSide,
    hoveredCursor,
    hoveredMarker,
    dragBadge,
    contextMenu,
    onCloseContextMenu: () =>
      setContextMenuState((prev) => ({
        ...prev,
        menu: { ...prev.menu, open: false },
      })),
    onSelectContextMenuAction: handleSelectContextMenuAction,
    onSelectContextMenuAlert: (priceStr: string) => {
      setContextMenuState((prev) => ({
        ...prev,
        menu: { ...prev.menu, open: false },
      }));
      onRequestCreateAlertAtPrice?.(priceStr);
    },
    confirmOrderModal,
    onConfirmOrder: (enableOneClick: boolean) => {
      if (pendingSubmitReq) {
        void submitPlaceOrder(pendingSubmitReq, enableOneClick, clearToolAfterConfirm);
      }
    },
    onCancelConfirmOrder: () => {
      setConfirmOrderModal(null);
      setPendingSubmitReq(null);
      setClearToolAfterConfirm(false);
    },
    closePosConfirm,
    closingBusy,
    onConfirmClosePosition: async () => {
      if (closePosConfirm) await executeClosePosition(closePosConfirm);
    },
    onCancelClosePosition: () => setClosePosConfirm(null),
    handlePointerDownChart,
    handlePointerMoveChart,
    handlePointerLeaveChart,
    handleContextMenuChart,
  };
}

function formatLotsCompat(vol: string, lotStep: string): string {
  return vol || lotStep;
}
