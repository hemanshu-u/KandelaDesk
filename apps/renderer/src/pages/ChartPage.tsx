import {
  type ComponentProps,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type {
  AnalyticsSettingsSchema,
  KandelaDesktopBridge,
  ChartDrawingSchema,
  ChartTemplateColorsSchema,
  ChartTemplateLegendOptionsSchema,
  ChartTemplateSchema,
  DailyCandleAnchor,
  DrawingToolType,
  JournalTagSuggestionsResponse,
  OrderSide,
  OrderType,
  PositionSchema,
  SessionOpenResponse,
  SessionRecord,
  SessionSummary,
  Timeframe,
  TimeframeCoverageSummary,
  TradeJournalEntry,
  TradingSettingsSchema,
  TradingStateResponse,
  UpdateDailyCandleAnchorRequest,
  UpdateTradingSettingsRequest,
  WatchlistItemSchema,
  WsEnvelope,
  WsSessionEndOfRangePayload,
  WsSessionFinishedPayload,
  WsSessionStatePayload,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import type { WsConnectionState } from '../api/wsClient';
import { ChartStore } from '../chart/chartStore';
import {
  getTimeframeStatusInWindow,
  isoDateToDdMmYyyy,
  parseJumpDateInput,
} from '../chart/coverageHonesty';
import { ALL_TIMEFRAMES, type ChartBar, type ChartScaleMode } from '../chart/types';
import type { TicketDraftOverlayState } from '../chart/overlays/overlayTypes';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { ChartOrderContextMenu } from '../components/chart/ChartOrderContextMenu';
import { ChartPane, type ChartPaneHandle } from '../components/chart/ChartPane';
import { ChartToolbar } from '../components/chart/ChartToolbar';
import { WatchlistPanel } from '../components/chart/WatchlistPanel';
import {
  LiveBottomDock,
  LiveDeleteAllDrawingsConfirm,
  LiveDrawingFloatingToolbar,
  LiveFavoriteToolsToolbar,
  LiveLeftToolRail,
} from '../components/chart/LiveDrawingViews';
import { OhlcLegend } from '../components/chart/OhlcLegend';
import { useChartDrawingController } from '../components/chart/useChartDrawingController';
import { useChartTradingController } from '../components/chart/useChartTradingController';
import { timeframeToSeconds } from '../drawings/drawingMath';
import { DrawingStore } from '../drawings/drawingStore';
import {
  loadFavoritesBarPos,
  loadFavoritesBarVisible,
  loadFavoriteTools,
  saveFavoritesBarPos,
  saveFavoritesBarVisible,
  saveFavoriteTools,
  toggleFavoriteToolInList,
  type FavoriteToolId,
} from '../drawings/favoriteTools';
import type { RailDrawingTool } from '../drawings/types';
import { IndicatorLegendOverlay } from '../components/indicators/IndicatorLegendOverlay';
import { IndicatorSettingsModal } from '../components/indicators/IndicatorSettingsModal';
import { IndicatorsModal } from '../components/indicators/IndicatorsModal';
import { TradeJournalDrawer } from '../components/analytics/TradeJournalDrawer';
import { AlertStore } from '../alerts/alertStore';
import { AlertsModal } from '../components/alerts/AlertsModal';
import { IndicatorStore } from '../indicators/indicatorStore';
import type {
  ComputedIndicatorSeries,
  IndicatorPaneLayout,
} from '../indicators/types';
import { ToastContainer } from '../components/common/ToastContainer';
import type { ToastItem } from '../components/common/toastUtils';
import { ReplayControlsBar } from '../components/replay/ReplayControlsBar';
import {
  ChallengeResultModal,
  DuplicateSessionModal,
  EndOfRangeDialog,
  EndSessionConfirmModal,
  SessionResultsModal,
} from '../components/sessions/SessionDialogs';
import { SessionHeader } from '../components/sessions/SessionHeader';
import { OrderConfirmModal } from '../components/trading/OrderConfirmModal';
import { QuickTradeOverlay } from '../components/trading/QuickTradeOverlay';
import { TradePanel, type TradePanelHandle } from '../components/trading/TradePanel';
import { BulkConfirmModal } from '../components/trading/dock/dockTypes';
import type { BulkConfirmRequest } from '../components/trading/dock/dockUtils';
import { formatReplayClockDisplay, parseDisplayDateTimeToUtcIso } from '../replay/replayDateUtils';
import { ReplayStore } from '../replay/replayStore';
import { parseDecimal, snapPriceToTick } from '../trading/decimalMath';
import {
  isEditableEventTarget,
  matchesHotkeyCombo,
  resolveTradingHotkeys,
} from '../trading/hotkeys';
import {
  DEFAULT_TRADING_SETTINGS,
  TradingStore,
  type SessionTicketPrefs,
  type TradingHistoryQuery,
  type TradingNotice,
} from '../trading/tradingStore';
import {
  DEFAULT_PINNED_TIMEFRAMES,
  type BottomDockTab,
} from '../utils/layoutPrefs';
import { isSyntheticSymbolLabel } from '../utils/syntheticSample';

export interface ChartToastNotice {
  id: string;
  severity: 'info' | 'warn' | 'error';
  title: string;
  detail: string;
}

interface ChartPageProps {
  apiClient: KandelaApiClient | null;
  bridge?: KandelaDesktopBridge;
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  uiTheme: 'dark' | 'light';
  wsState?: WsConnectionState;
  pinnedTimeframes?: readonly Timeframe[];
  bottomDockOpen?: boolean;
  bottomDockTab?: BottomDockTab;
  bottomDockHeight?: number;
  tradePanelOpen?: boolean;
  tradePanelWidth?: number;
  watchlistOpen?: boolean;
  onToggleWatchlist?: () => void;
  columnWidths?: Record<string, Record<string, number>>;
  historyVisibleColumns?: readonly string[] | null;
  tradingSettings?: TradingSettingsSchema;
  initialSessionOpenData?: SessionOpenResponse | null;
  pendingSessionToasts?: readonly ChartToastNotice[];
  onDismissPendingToast?: (id: string) => void;
  onSessionUpdated?: (session: SessionRecord) => void;
  onSessionReopened?: (openRes: SessionOpenResponse) => void;
  onReturnToDashboard?: () => void;
  onOpenSessionResults?: (sessionId: string) => void;
  onOpenSettings?: () => void;
  onTogglePinTimeframe?: (tf: Timeframe) => void;
  onSelectDockTab?: (tab: BottomDockTab) => void;
  onToggleBottomDock?: () => void;
  onCloseDock?: () => void;
  onResizeBottomDock?: (heightPx: number) => void;
  onToggleTradePanel?: () => void;
  onSetTradePanelOpen?: (open: boolean) => void;
  onResizeTradePanel?: (widthPx: number) => void;
  onResizeColumn?: (tableKey: string, columnKey: string, widthPx: number) => void;
  onChangeVisibleColumns?: (cols: string[] | null) => void;
  onUpdateOneClickTrading?: (oneClick: boolean) => Promise<void>;
  onUpdateTradingSettings?: (patch: UpdateTradingSettingsRequest) => Promise<void>;
  onSubscribeWs?: (listener: (envelope: WsEnvelope) => void) => () => void;
  onChangeAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
  onChangeDisplayTimezone?: (tz: string) => void;
  onToggleUtc?: () => void;
  onToggleTheme: () => void;
  showEmptyStateHints?: boolean;
  onOpenData?: () => void;
  onLaunchTour?: () => void;
}

function buildSessionHydrationKey(openData: SessionOpenResponse): string {
  return `${openData.session.id}:${openData.replay_state.state.replay_id}:${openData.replay_state.state.seq}:${openData.read_only ? '1' : '0'}:${openData.saved_at_utc ?? ''}`;
}

interface LiveHoverStoreProps {
  chartStore: ChartStore;
}

function LiveOhlcLegend({
  chartStore,
  fallbackBar,
  ...rest
}: LiveHoverStoreProps &
  Omit<ComponentProps<typeof OhlcLegend>, 'bar'> & { fallbackBar: ChartBar | null }) {
  const hoveredBar = useSyncExternalStore(
    chartStore.subscribeHover,
    chartStore.getHoveredBar,
    chartStore.getHoveredBar,
  );
  return <OhlcLegend {...rest} bar={hoveredBar ?? fallbackBar} />;
}

function LiveIndicatorLegendOverlay({
  chartStore,
  indicatorStore,
  ...rest
}: LiveHoverStoreProps & { indicatorStore: IndicatorStore } & Omit<
  ComponentProps<typeof IndicatorLegendOverlay>,
  'hoverTimeSec'
>) {
  const hoveredBar = useSyncExternalStore(
    chartStore.subscribeHover,
    chartStore.getHoveredBar,
    chartStore.getHoveredBar,
  );
  const [, setTickRev] = useState(0);
  useEffect(() => indicatorStore.subscribeTickUpdates(() => setTickRev((n) => (n + 1) & 0x3fffffff)), [
    indicatorStore,
  ]);
  return <IndicatorLegendOverlay {...rest} hoverTimeSec={hoveredBar?.time ?? null} />;
}

function LiveChartOrderContextMenu({
  drawingStore,
  drawingsReadOnly,
  ...rest
}: { drawingStore: DrawingStore; drawingsReadOnly: boolean } & Omit<
  ComponentProps<typeof ChartOrderContextMenu>,
  'drawingCount' | 'drawingsReadOnly'
>) {
  const drawingSnap = useSyncExternalStore(
    drawingStore.subscribe,
    drawingStore.getSnapshot,
    drawingStore.getSnapshot,
  );
  return (
    <ChartOrderContextMenu
      {...rest}
      drawingCount={drawingSnap.drawings.length}
      drawingsReadOnly={drawingsReadOnly}
    />
  );
}

export function ChartPage({
  apiClient,
  bridge,
  displayTimezone,
  dailyCandleAnchor,
  uiTheme,
  wsState = 'disconnected',
  pinnedTimeframes = DEFAULT_PINNED_TIMEFRAMES,
  bottomDockOpen = false,
  bottomDockTab = 'positions',
  bottomDockHeight = 250,
  tradePanelOpen = true,
  tradePanelWidth = 320,
  watchlistOpen: watchlistOpenProp,
  onToggleWatchlist: onToggleWatchlistProp,
  columnWidths = {},
  historyVisibleColumns = null,
  tradingSettings = DEFAULT_TRADING_SETTINGS,
  initialSessionOpenData = null,
  pendingSessionToasts = [],
  onDismissPendingToast,
  onSessionUpdated,
  onSessionReopened,
  onReturnToDashboard,
  onOpenSessionResults,
  onOpenSettings,
  onTogglePinTimeframe,
  onSelectDockTab,
  onToggleBottomDock,
  onCloseDock,
  onResizeBottomDock,
  onToggleTradePanel,
  onSetTradePanelOpen,
  onResizeTradePanel,
  onResizeColumn,
  onChangeVisibleColumns,
  onUpdateOneClickTrading,
  onUpdateTradingSettings,
  onSubscribeWs,
  onChangeAnchor,
  onChangeDisplayTimezone,
  onToggleUtc,
  onToggleTheme,
  showEmptyStateHints = true,
  onOpenData,
  onLaunchTour,
}: ChartPageProps) {
  const [store] = useState(() => new ChartStore(dailyCandleAnchor));
  const [replayStore] = useState(() => new ReplayStore(store));
  const [tradingStore] = useState(() => new TradingStore());
  const [drawingStore] = useState(() => new DrawingStore());
  const [indicatorStore] = useState(() => new IndicatorStore());
  const [alertStore] = useState(() => new AlertStore());
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const replay = useSyncExternalStore(
    replayStore.subscribe,
    replayStore.getState,
    replayStore.getState,
  );
  const replayControlsSnapshot = useSyncExternalStore(
    replayStore.subscribe,
    replayStore.getControlsSnapshot,
    replayStore.getControlsSnapshot,
  );
  const trading = useSyncExternalStore(
    tradingStore.subscribe,
    tradingStore.getState,
    tradingStore.getState,
  );
  const indicators = useSyncExternalStore(
    indicatorStore.subscribe,
    indicatorStore.getState,
    indicatorStore.getState,
  );
  const alertState = useSyncExternalStore(
    alertStore.subscribe,
    alertStore.getState,
    alertStore.getState,
  );
  const [alertHoveredCursor, setAlertHoveredCursor] = useState<string | null>(null);
  const [chartTemplates, setChartTemplates] = useState<ChartTemplateSchema[]>([]);
  const [chartTemplateBusy, setChartTemplateBusy] = useState(false);
  const [localWatchlistOpen, setLocalWatchlistOpen] = useState<boolean>(
    () => !initialSessionOpenData,
  );
  const [watchlistItems, setWatchlistItems] = useState<WatchlistItemSchema[]>([]);
  const [watchlistFavorites, setWatchlistFavorites] = useState<string[]>([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);
  const [watchlistError, setWatchlistError] = useState<string | null>(null);
  const alertDragCleanupRef = useRef<(() => void) | null>(null);
  const [indicatorPaneLayouts, setIndicatorPaneLayouts] = useState<IndicatorPaneLayout[]>([]);
  const paneRef = useRef<ChartPaneHandle | null>(null);
  const chartStageRef = useRef<HTMLDivElement | null>(null);
  const tradePanelRef = useRef<TradePanelHandle | null>(null);
  const [draftOrder, setDraftOrder] = useState<TicketDraftOverlayState | null>(null);
  const [textModalTarget, setTextModalTarget] = useState<ChartDrawingSchema | null>(null);
  const [textModalValue, setTextModalValue] = useState('');
  const [deleteAllDrawingsConfirmOpen, setDeleteAllDrawingsConfirmOpen] = useState(false);

  // Phase 5 active session workspace state (declared early so alert readOnly sync sees live state)
  const [activeSession, setActiveSession] = useState<SessionRecord | null>(
    () => initialSessionOpenData?.session ?? null,
  );
  const [sessionReadOnly, setSessionReadOnly] = useState<boolean>(() =>
    Boolean(initialSessionOpenData?.read_only),
  );
  const pageLiveRef = useRef<{
    activeSession: SessionRecord | null;
    sessionReadOnly: boolean;
    watchlistOpen: boolean;
    watchlistFavorites: string[];
    jumpDateInput: string;
    jumpTimeInput: string;
    displayTimezone: string;
    dailyCandleAnchor: DailyCandleAnchor;
    tradingSettings: TradingSettingsSchema;
    tradePanelOpen: boolean;
    digits: number;
    drawingTickSize: string;
    onToggleTradePanel?: () => void;
    onChangeAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
    onUpdateTradingSettings?: (patch: UpdateTradingSettingsRequest) => Promise<void>;
    onReturnToDashboard?: () => void;
    onOpenSessionResults?: (sessionId: string) => void;
    onSessionUpdated?: (session: SessionRecord) => void;
  } | null>(null);

  const resolveSmartPriceAlertCondition = useCallback(
    (priceStr: string): 'cross_above' | 'cross_below' => {
      const bars = store.getState().bars;
      const lastBar = bars[bars.length - 1];
      const latestCloseStr = lastBar ? String(lastBar.close) : null;
      const targetDec = parseDecimal(priceStr);
      const closeDec = parseDecimal(latestCloseStr);
      return targetDec && closeDec && targetDec.lt(closeDec) ? 'cross_below' : 'cross_above';
    },
    [store],
  );

  const handleUpdateOneClickChartCb = useCallback(
    async (oneClick: boolean) => {
      await onUpdateOneClickTrading?.(oneClick);
    },
    [onUpdateOneClickTrading],
  );
  const handleDisableAutoScaleChartCb = useCallback(() => {
    if (store.getState().autoScale) store.toggleAutoScale();
  }, [store]);
  const handleSyncLotToTicketChartCb = useCallback((nextLot: string) => {
    tradePanelRef.current?.setSyncedLot(nextLot);
  }, []);
  const handleApplyDraftPriceChartCb = useCallback(
    (field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop', priceStr: string) => {
      tradePanelRef.current?.applyChartDraftPrice(field, priceStr);
    },
    [],
  );
  const handlePrefillTicketChartCb = useCallback(
    (params: { side: OrderSide; orderType: OrderType; entryPriceStr?: string }) => {
      tradePanelRef.current?.prefillFromChart(params);
    },
    [],
  );
  const handleRequestCreateAlertAtPriceChartCb = useCallback(
    (priceStr: string) => {
      alertStore.openModal('create', {
        sourceKind: 'price',
        condition: resolveSmartPriceAlertCondition(priceStr),
        threshold: priceStr,
      });
    },
    [alertStore, resolveSmartPriceAlertCondition],
  );

  const chartTradingRef = useRef<ReturnType<typeof useChartTradingController> | null>(null);
  const handleOpenTradeJournalRef = useRef<(positionId: string) => Promise<void>>(async () => {});
  const handleOpenTradeJournalFromChartCb = useCallback((positionId: string) => {
    void handleOpenTradeJournalRef.current(positionId);
  }, []);
  const handleClearPlanningToolFromDrawingCb = useCallback(() => {
    chartTradingRef.current?.setActivePlanningTool(null);
  }, []);

  const chartTrading = useChartTradingController({
    apiClient,
    paneRef,
    bars: state.bars,
    timeframe: state.activeTimeframe,
    theme: uiTheme,
    pickReplayStartMode: replay.pickStartMode,
    tradingStore,
    trading,
    tradingSettings,
    draftOrder,
    onUpdateOneClickTrading: handleUpdateOneClickChartCb,
    onDisableAutoScale: handleDisableAutoScaleChartCb,
    onSyncLotToTicket: handleSyncLotToTicketChartCb,
    onApplyDraftPriceToTicket: handleApplyDraftPriceChartCb,
    onPrefillTicketFromChart: handlePrefillTicketChartCb,
    alertsReadOnly: Boolean(sessionReadOnly),
    onRequestCreateAlertAtPrice: handleRequestCreateAlertAtPriceChartCb,
    onOpenTradeJournal: handleOpenTradeJournalFromChartCb,
  });

  useEffect(() => {
    chartTradingRef.current = chartTrading;
  });

  const [jumpDateInput, setJumpDateInput] = useState('01-06-2021');
  const [jumpTimeInput, setJumpTimeInput] = useState('12:00');
  const [calendarIsoValue, setCalendarIsoValue] = useState('2021-06-01');
  const [dateError, setDateError] = useState<string | null>(null);
  const [savingAnchor, setSavingAnchor] = useState(false);
  const [replayPanelOpen, setReplayPanelOpen] = useState(() => Boolean(initialSessionOpenData));

  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('saved');
  const [savedAtUtc, setSavedAtUtc] = useState<string | null>(
    () => initialSessionOpenData?.saved_at_utc ?? null,
  );
  const [sessionBusy, setSessionBusy] = useState(false);
  const [endOfRangeOpenCount, setEndOfRangeOpenCount] = useState<number | null>(null);
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const [sessionResults, setSessionResults] = useState<{
    session: SessionRecord;
    summary: SessionSummary;
  } | null>(null);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [bulkHotkeyModal, setBulkHotkeyModal] = useState<BulkConfirmRequest | null>(null);
  const [bulkHotkeyBusy, setBulkHotkeyBusy] = useState(false);

  const [favoriteTools, setFavoriteTools] = useState<FavoriteToolId[]>(() => loadFavoriteTools());
  const [favoritesBarVisible, setFavoritesBarVisible] = useState<boolean>(() =>
    loadFavoritesBarVisible(),
  );
  const [favoritesBarInitialPos] = useState<{ x: number; y: number }>(() => loadFavoritesBarPos());
  const [starPickerSignal, setStarPickerSignal] = useState(0);

  const handleToggleFavoriteTool = useCallback((toolId: FavoriteToolId) => {
    setFavoriteTools((prev) => {
      const next = toggleFavoriteToolInList(prev, toolId);
      saveFavoriteTools(next);
      if (next.length > prev.length) {
        setFavoritesBarVisible(true);
        saveFavoritesBarVisible(true);
      }
      return next;
    });
  }, []);

  const handleToggleFavoritesBarVisible = useCallback(() => {
    setFavoritesBarVisible((prev) => {
      const next = !prev;
      saveFavoritesBarVisible(next);
      return next;
    });
  }, []);

  const handleOpenStarPicker = useCallback(() => {
    setStarPickerSignal((s) => s + 1);
  }, []);

  // Phase 10 Trade Journal drawer + unobstructed chart capture state
  const [journalModal, setJournalModal] = useState<{
    positionId: string;
    trade: PositionSchema | null;
    entry: TradeJournalEntry | null;
  } | null>(null);
  const [journalHideForCapture, setJournalHideForCapture] = useState(false);
  const [journalSuggestions, setJournalSuggestions] = useState<JournalTagSuggestionsResponse>({
    tags: [],
    setups: [],
    emotions: [],
  });
  const [journalAnalyticsCfg, setJournalAnalyticsCfg] = useState<AnalyticsSettingsSchema>({
    session_windows: [],
    mistakes_checklist: [],
    risk_free_rate_annual: '0',
  });
  const autoShotEventIdsRef = useRef<Set<string>>(new Set());

  const captureChartStageRect = useCallback(async () => {
    if (!bridge || typeof bridge.captureChartPage !== 'function') {
      return { ok: false, error: 'Desktop chart capture is unavailable.' };
    }
    setJournalHideForCapture(true);
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });
    try {
      const elRect = chartStageRef.current?.getBoundingClientRect();
      const box =
        elRect && elRect.width >= 40 && elRect.height >= 40
          ? {
              x: elRect.left,
              y: elRect.top,
              width: elRect.width,
              height: elRect.height,
            }
          : undefined;
      return await bridge.captureChartPage(box);
    } finally {
      setJournalHideForCapture(false);
    }
  }, [bridge]);

  const handleOpenTradeJournal = useCallback(
    async (positionId: string, passedPos?: PositionSchema | null) => {
      const activeSess = pageLiveRef.current?.activeSession ?? null;
      if (!apiClient || !activeSess) return;
      const tState = tradingStore.getState();
      const tradeObj =
        passedPos ??
        tState.openPositions.find((p) => p.id === positionId) ??
        tState.closedPositions.find((p) => p.id === positionId) ??
        tState.chartMarkerClosed.find((p) => p.id === positionId) ??
        null;
      setJournalModal({ positionId, trade: tradeObj, entry: null });
      try {
        const [jRes, sugg, cfg] = await Promise.all([
          apiClient.listSessionJournal(activeSess.id),
          apiClient.getJournalTagSuggestions(),
          apiClient.getAnalyticsSettings(),
        ]);
        const found = (jRes.entries ?? []).find((e) => e.position_id === positionId) ?? null;
        setJournalSuggestions(sugg);
        setJournalAnalyticsCfg(cfg);
        setJournalModal((prev) =>
          prev && prev.positionId === positionId ? { ...prev, entry: found } : prev,
        );
      } catch {
        // leave modal editable cleanly even if prefetch had transient error
      }
    },
    [apiClient, tradingStore],
  );

  useEffect(() => {
    handleOpenTradeJournalRef.current = handleOpenTradeJournal;
  }, [handleOpenTradeJournal]);

  // Optional auto-capture screenshot at trade close (strictly current on-screen canvas)
  useEffect(() => {
    if (!apiClient || !activeSession || sessionReadOnly) return;
    const autoEnabled =
      typeof window !== 'undefined' &&
      window.localStorage?.getItem('kandela:autoCaptureOnClose') === '1';
    if (!autoEnabled || typeof bridge?.captureChartPage !== 'function') return;

    const closeTypes = new Set(['position_closed', 'sl_hit', 'tp_hit', 'stop_out']);
    for (const ev of trading.events) {
      if (!closeTypes.has(ev.type)) continue;
      const evKey = `${ev.seq}:${ev.type}:${ev.bar_close_utc}`;
      if (autoShotEventIdsRef.current.has(evKey)) continue;
      autoShotEventIdsRef.current.add(evKey);
      const pid = typeof ev.payload?.position_id === 'string' ? ev.payload.position_id : '';
      if (!pid) continue;
      window.requestAnimationFrame(() => {
        void (async () => {
          const elRect = chartStageRef.current?.getBoundingClientRect();
          const cap = await bridge.captureChartPage?.(
            elRect && elRect.width >= 40 && elRect.height >= 40
              ? { x: elRect.left, y: elRect.top, width: elRect.width, height: elRect.height }
              : undefined,
          );
          if (cap?.ok && cap.imageBase64) {
            await apiClient
              .uploadTradeScreenshot(activeSession.id, pid, {
                image_base64: cap.imageBase64,
                mime: cap.mime ?? 'image/png',
                width: cap.width,
                height: cap.height,
                caption: `Auto-capture on ${ev.type.replace('_', ' ')}`,
              })
              .catch(() => undefined);
          }
        })();
      });
    }
  }, [activeSession, apiClient, bridge, sessionReadOnly, trading.events]);

  const sessionAccount =
    trading.account ?? initialSessionOpenData?.trading_state?.account ?? null;
  const openPositionsCount = trading.attached
    ? trading.openPositions.length
    : (initialSessionOpenData?.trading_state?.open_positions?.length ?? 0);
  const pendingOrdersCount = trading.attached
    ? trading.pendingOrders.length
    : (initialSessionOpenData?.trading_state?.pending_orders?.length ?? 0);

  const activeInstrument = useMemo(
    () => state.symbols.find((s) => s.symbol === state.activeSymbol),
    [state.symbols, state.activeSymbol],
  );
  const digits = activeInstrument?.digits ?? 2;
  const drawingTickSize = String(activeInstrument?.tick_size ?? trading.quote?.tick_size ?? '0.01');
  const drawingPipSize = String(activeInstrument?.pip_size ?? trading.quote?.pip_size ?? '0.1');

  const openTextEditorForDrawing = useCallback((target: ChartDrawingSchema) => {
    const rawText = typeof target.props?.text === 'string' ? target.props.text : 'Note';
    setTextModalTarget(target);
    setTextModalValue(rawText);
  }, []);

  const chartDrawing = useChartDrawingController({
    drawingStore,
    paneRef,
    timeframe: state.activeTimeframe,
    bars: state.bars,
    theme: uiTheme,
    displayTimezone,
    digits,
    pipSize: drawingPipSize,
    tickSize: drawingTickSize,
    onClearPlanningTool: handleClearPlanningToolFromDrawingCb,
    onEditTextDrawing: openTextEditorForDrawing,
  });

  useEffect(() => {
    replayStore.setApiClient(apiClient);
    tradingStore.setApiClient(apiClient);
    drawingStore.setApiClient(apiClient);
    indicatorStore.setApiClient(apiClient);
    alertStore.setApiClient(apiClient);
  }, [replayStore, tradingStore, drawingStore, indicatorStore, alertStore, apiClient]);

  useEffect(() => {
    if (!apiClient || typeof apiClient.listChartTemplates !== 'function') return;
    let active = true;
    void apiClient
      .listChartTemplates()
      .then((res) => {
        if (active && Array.isArray(res?.templates)) {
          setChartTemplates(res.templates);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [apiClient]);

  const loadWatchlist = useCallback(async () => {
    if (!apiClient || typeof apiClient.getWatchlist !== 'function') return;
    setWatchlistLoading(true);
    setWatchlistError(null);
    try {
      const res = await apiClient.getWatchlist();
      setWatchlistItems(res.items ?? []);
      setWatchlistFavorites(res.favorites ?? []);
    } catch (err) {
      setWatchlistError(err instanceof Error ? err.message : 'Failed to load watchlist.');
    } finally {
      setWatchlistLoading(false);
    }
  }, [apiClient]);

  const watchlistOpen = watchlistOpenProp ?? localWatchlistOpen;
  const shouldLoadWatchlist = !activeSession || watchlistOpen;
  useEffect(() => {
    if (!shouldLoadWatchlist || !apiClient || typeof apiClient.getWatchlist !== 'function') {
      return;
    }
    let active = true;
    void apiClient
      .getWatchlist()
      .then((res) => {
        if (!active) return;
        setWatchlistItems(res.items ?? []);
        setWatchlistFavorites(res.favorites ?? []);
        setWatchlistError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setWatchlistError(err instanceof Error ? err.message : 'Failed to load watchlist.');
      });
    return () => {
      active = false;
    };
  }, [apiClient, shouldLoadWatchlist]);

  const effectiveWatchlistItems = useMemo<WatchlistItemSchema[]>(() => {
    if (watchlistItems.length > 0) return watchlistItems;
    const favSet = new Set(watchlistFavorites.map((s) => s.toUpperCase()));
    return state.symbols.map((inst) => ({
      symbol: inst.symbol,
      display_name: inst.display_name || inst.symbol,
      native_resolution: null,
      resolutions: [],
      start_utc: null,
      end_utc: null,
      total_rows: 0,
      overall_quality_score: 100,
      last_stored_price: null,
      last_stored_price_utc: null,
      price_source: 'stored_history',
      is_favorite: favSet.has(inst.symbol.toUpperCase()),
      is_synthetic: isSyntheticSymbolLabel(inst.symbol, { displayName: inst.display_name }),
      digits: inst.digits ?? 2,
      asset_class: inst.asset_class ?? 'other',
    }));
  }, [watchlistItems, watchlistFavorites, state.symbols]);

  const handleToggleWatchlist = useCallback(() => {
    if (onToggleWatchlistProp) {
      onToggleWatchlistProp();
    } else {
      setLocalWatchlistOpen((v) => !v);
    }
  }, [onToggleWatchlistProp]);

  const handleToggleWatchlistFavorite = useCallback(
    async (symbol: string) => {
      const sym = symbol.trim().toUpperCase();
      if (!sym) return;
      const favs = pageLiveRef.current?.watchlistFavorites ?? [];
      const exists = favs.some((s) => s.toUpperCase() === sym);
      const nextFavs = exists
        ? favs.filter((s) => s.toUpperCase() !== sym)
        : [...favs, sym];
      setWatchlistFavorites(nextFavs);
      setWatchlistItems((prev) =>
        prev.map((it) =>
          it.symbol.toUpperCase() === sym ? { ...it, is_favorite: !exists } : it,
        ),
      );
      if (!apiClient || typeof apiClient.updateWatchlistFavorites !== 'function') return;
      try {
        const updated = await apiClient.updateWatchlistFavorites(nextFavs);
        setWatchlistItems(updated.items ?? []);
        setWatchlistFavorites(updated.favorites ?? nextFavs);
      } catch (err) {
        setWatchlistError(err instanceof Error ? err.message : 'Failed to update favorites.');
      }
    },
    [apiClient],
  );

  const handleCopyContextPrice = useCallback(
    (priceStr: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(priceStr).catch(() => undefined);
      }
      replayStore.pushNotice('info', 'Price Copied', `Copied ${priceStr} to clipboard.`);
    },
    [replayStore],
  );

  const handleOpenOrderTicketAtPrice = useCallback((priceStr: string) => {
    const live = pageLiveRef.current;
    if (live?.activeSession && !live.tradePanelOpen) {
      live.onToggleTradePanel?.();
    }
    tradePanelRef.current?.prefillFromChart({
      side: 'buy',
      orderType: 'limit',
      entryPriceStr: priceStr,
    });
  }, []);

  useEffect(() => {
    alertStore.setDesktopBridge(bridge);
  }, [alertStore, bridge]);

  useEffect(() => {
    alertStore.setTradingSettings(tradingSettings);
  }, [alertStore, tradingSettings]);

  const replayStateKey =
    replay.active && replay.replayState
      ? `cur:${replay.replayState.cursor_utc}|rt:${replay.replayState.replay_time_utc}|dv:${replay.replayState.data_version}`
      : null;

  const indicatorSyncCtxRef = useRef({
    timeframe: state.activeTimeframe,
    replayId: replay.active ? (replay.replayState?.replay_id ?? null) : null,
    replayStateKey,
    barsCount: state.bars.length,
    lastBarTimeSec: state.bars[state.bars.length - 1]?.time ?? null,
  });

  useEffect(() => {
    indicatorSyncCtxRef.current = {
      timeframe: state.activeTimeframe,
      replayId: replay.active ? (replay.replayState?.replay_id ?? null) : null,
      replayStateKey,
      barsCount: state.bars.length,
      lastBarTimeSec: state.bars[state.bars.length - 1]?.time ?? null,
    };
  }, [state.activeTimeframe, state.bars, replay.active, replay.replayState?.replay_id, replayStateKey]);

  useEffect(() => {
    const unsubReplayTicks = replayStore.subscribeIndicatorUpdates((updates) => {
      indicatorStore.applyTickUpdates(updates);
    });
    const unsubStoreTicks = indicatorStore.subscribeTickUpdates((updates) => {
      paneRef.current?.applyIndicatorTickUpdates(updates);
    });
    const unsubIndTrim = indicatorStore.subscribeTrim(() => {
      paneRef.current?.reapplyIndicatorSeries(indicatorStore.getState().seriesById);
    });
    const unsubResync = replayStore.subscribeIndicatorResync(() => {
      const chartSnap = store.getState();
      if (chartSnap.loadingInitial) return;
      const rs = replayStore.getState().replayState;
      const rKey = rs
        ? `cur:${rs.cursor_utc}|rt:${rs.replay_time_utc}|dv:${rs.data_version}`
        : undefined;
      void indicatorStore.syncCompute({
        timeframe: chartSnap.activeTimeframe,
        replayId: rs?.replay_id ?? null,
        replayStateKey: rKey,
        barsCount: chartSnap.bars.length,
        lastBarTimeSec: chartSnap.bars[chartSnap.bars.length - 1]?.time ?? null,
      });
    });
    const unsubAlertEvents = replayStore.subscribeAlertEvents((events) => {
      alertStore.ingestTriggeredEventsBatch(events);
    });
    const unsubAlertRefresh = replayStore.subscribeAlertRefresh(() => {
      void alertStore.refresh();
    });
    return () => {
      unsubReplayTicks();
      unsubStoreTicks();
      unsubIndTrim();
      unsubResync();
      unsubAlertEvents();
      unsubAlertRefresh();
    };
  }, [replayStore, indicatorStore, alertStore, store]);

  useEffect(() => {
    tradingStore.setDisplayTimezone(displayTimezone);
  }, [tradingStore, displayTimezone]);

  useEffect(() => {
    tradingStore.setTradingSettings(tradingSettings);
  }, [tradingStore, tradingSettings]);

  useEffect(() => {
    if (!onSubscribeWs) return undefined;
    return onSubscribeWs((envelope) => {
      replayStore.handleWsMessage(envelope);
      tradingStore.handleWsMessage(envelope);
      alertStore.handleWsMessage(envelope);

      if (!activeSession) return;
      if (envelope.channel === 'session.state') {
        const p = envelope.payload as unknown as WsSessionStatePayload;
        if (p.session.id === activeSession.id) {
          setActiveSession(p.session);
          setSessionReadOnly(p.read_only);
          replayStore.setSessionReadOnly(p.read_only);
          tradingStore.setReadOnly(p.read_only);
          alertStore.setReadOnly(p.read_only);
          setSaveStatus('saved');
          setSavedAtUtc(p.saved_at_utc ?? null);
          onSessionUpdated?.(p.session);
        }
      } else if (envelope.channel === 'session.end_of_range') {
        const p = envelope.payload as unknown as WsSessionEndOfRangePayload;
        if (p.session_id === activeSession.id) {
          setEndOfRangeOpenCount(p.open_trades_count);
        }
      } else if (envelope.channel === 'session.finished') {
        const p = envelope.payload as unknown as WsSessionFinishedPayload;
        if (p.session.id === activeSession.id) {
          setActiveSession(p.session);
          setSessionReadOnly(true);
          replayStore.setSessionReadOnly(true);
          tradingStore.setReadOnly(true);
          alertStore.setReadOnly(true);
          setEndOfRangeOpenCount(null);
          if (onOpenSessionResults) {
            onOpenSessionResults(p.session.id);
          } else {
            setSessionResults({ session: p.session, summary: p.summary });
          }
          onSessionUpdated?.(p.session);
        }
      }
    });
  }, [activeSession, alertStore, onOpenSessionResults, onSessionUpdated, onSubscribeWs, replayStore, tradingStore]);

  useEffect(() => {
    replayStore.handleWsStateChange(wsState);
    tradingStore.handleWsStateChange(wsState);
  }, [replayStore, tradingStore, wsState]);

  const prevReplayActiveRef = useRef(replay.active);
  useEffect(() => {
    if (replay.active && !prevReplayActiveRef.current) {
      setReplayPanelOpen(true);
    }
    prevReplayActiveRef.current = replay.active;
  }, [replay.active]);

  useEffect(() => {
    if (!apiClient || !state.activeSymbol) return;
    if (!replay.active && !initialSessionOpenData) {
      void replayStore.syncForSymbol(state.activeSymbol);
    }
  }, [apiClient, state.activeSymbol, replayStore, replay.active, initialSessionOpenData]);

  const anyModalBlockingHotkeys = Boolean(
    endConfirmOpen ||
      sessionResults ||
      duplicateOpen ||
      bulkHotkeyModal ||
      textModalTarget ||
      deleteAllDrawingsConfirmOpen ||
      indicators.pickerOpen ||
      indicators.settingsTargetId !== null ||
      alertState.modalOpen ||
      trading.challengeResultModal ||
      (activeSession && !sessionReadOnly && (endOfRangeOpenCount !== null || replay.replayState?.status === 'ended')),
  );

  useEffect(() => {
    const handleGlobalKey = (e: KeyboardEvent) => {
      if (isEditableEventTarget(e.target)) {
        return;
      }
      if (e.key === 'Escape') {
        if (alertState.modalOpen) {
          e.preventDefault();
          alertStore.closeModal();
          return;
        }
        if (indicators.settingsTargetId !== null) {
          e.preventDefault();
          indicatorStore.closeSettings();
          return;
        }
        if (indicators.pickerOpen) {
          e.preventDefault();
          indicatorStore.closePicker();
          return;
        }
        if (textModalTarget) {
          e.preventDefault();
          setTextModalTarget(null);
          return;
        }
        if (deleteAllDrawingsConfirmOpen) {
          e.preventDefault();
          setDeleteAllDrawingsConfirmOpen(false);
          return;
        }
        chartDrawing.cancelActiveDrag();
        const drawingSnap = drawingStore.getSnapshot();
        if (
          drawingSnap.draft ||
          drawingSnap.measureResult ||
          drawingSnap.activeTool !== 'cursor' ||
          drawingSnap.selectedIds.length > 0
        ) {
          e.preventDefault();
          drawingStore.cancelDraftOrTool();
          return;
        }
      }
      if (replay.active || replay.pickStartMode) {
        if (e.key === 'Escape') {
          if (replay.pickStartMode) {
            e.preventDefault();
            replayStore.setPickStartMode(false);
            return;
          }
          if (replay.replayState?.status === 'playing') {
            e.preventDefault();
            void replayStore.pause();
            return;
          }
        }
        if (replay.active && !anyModalBlockingHotkeys) {
          if (e.code === 'Space' || e.key === ' ') {
            e.preventDefault();
            void replayStore.togglePlayPause();
            return;
          }
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            void replayStore.stepBack(1);
            return;
          }
          if (e.key === 'ArrowRight' && e.shiftKey) {
            e.preventDefault();
            void replayStore.nextDayOpen();
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            void replayStore.stepForward(1);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            void replayStore.adjustSpeedStep(1);
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            void replayStore.adjustSpeedStep(-1);
            return;
          }
        }
      }

      if (anyModalBlockingHotkeys) return;

      // Phase 7 Drawing hotkeys (ignored in modals & editable inputs, zero collision with replay/trading)
      const drawingHot = drawingStore.getSnapshot();
      if ((e.key === 'Delete' || e.key === 'Backspace') && !drawingHot.scope.readOnly && drawingHot.selectedIds.length > 0) {
        e.preventDefault();
        drawingStore.deleteSelected();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (!e.shiftKey && lower === 'z' && !drawingHot.scope.readOnly && drawingHot.canUndo) {
          e.preventDefault();
          drawingStore.undo();
          return;
        }
        if (
          ((!e.shiftKey && lower === 'y') || (e.shiftKey && lower === 'z')) &&
          !drawingHot.scope.readOnly &&
          drawingHot.canRedo
        ) {
          e.preventDefault();
          drawingStore.redo();
          return;
        }
        if (!e.shiftKey && lower === 'c' && drawingHot.selectedIds.length > 0) {
          const textSelected = window.getSelection?.()?.toString() ?? '';
          if (!textSelected) {
            e.preventDefault();
            drawingStore.copySelected();
            return;
          }
        }
        if (!e.shiftKey && lower === 'v' && !drawingHot.scope.readOnly && drawingHot.hasClipboard) {
          e.preventDefault();
          drawingStore.pasteClipboard(timeframeToSeconds(state.activeTimeframe), drawingTickSize, digits);
          return;
        }
      }
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        if (alertState.modalOpen) {
          alertStore.closeModal();
        } else {
          alertStore.openModal(alertState.rules.length > 0 ? 'rules' : 'create');
        }
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const altToolMap: Record<string, RailDrawingTool> = {
          t: 'trendline',
          y: 'ray',
          h: 'horizontal_line',
          v: 'vertical_line',
          b: 'rectangle',
          c: 'parallel_channel',
          f: 'fib_retracement',
          e: 'fib_extension',
          n: 'text',
          a: 'arrow',
          m: 'measure',
        };
        const lk = e.key.toLowerCase();
        if (lk === 'i') {
          e.preventDefault();
          indicatorStore.openPicker();
          return;
        }
        if (lk === 'g') {
          e.preventDefault();
          drawingStore.toggleMagnet();
          return;
        }
        const matchedTool = altToolMap[lk];
        if (matchedTool && (!drawingHot.scope.readOnly || matchedTool === 'measure')) {
          e.preventDefault();
          chartTradingRef.current?.setActivePlanningTool(null);
          drawingStore.setActiveTool(matchedTool, false);
          return;
        }
      }

      const hotkeys = resolveTradingHotkeys(tradingSettings.hotkeys);

      if (matchesHotkeyCombo(e, hotkeys.toggle_panel)) {
        e.preventDefault();
        onToggleTradePanel?.();
        return;
      }
      if (matchesHotkeyCombo(e, hotkeys.toggle_dock)) {
        e.preventDefault();
        if (onToggleBottomDock) {
          onToggleBottomDock();
        } else if (bottomDockOpen) {
          onCloseDock?.();
        } else {
          onSelectDockTab?.(bottomDockTab);
        }
        return;
      }
      if (matchesHotkeyCombo(e, hotkeys.focus_lot)) {
        e.preventDefault();
        if (!tradePanelOpen) {
          onSetTradePanelOpen?.(true);
        }
        window.requestAnimationFrame(() => tradePanelRef.current?.focusLot());
        return;
      }

      if (trading.mode !== 'active') {
        return;
      }

      if (matchesHotkeyCombo(e, hotkeys.buy)) {
        e.preventDefault();
        if (!tradePanelOpen) {
          onSetTradePanelOpen?.(true);
        }
        window.requestAnimationFrame(() => tradePanelRef.current?.triggerBuy());
        return;
      }
      if (matchesHotkeyCombo(e, hotkeys.sell)) {
        e.preventDefault();
        if (!tradePanelOpen) {
          onSetTradePanelOpen?.(true);
        }
        window.requestAnimationFrame(() => tradePanelRef.current?.triggerSell());
        return;
      }
      if (matchesHotkeyCombo(e, hotkeys.close_selected)) {
        e.preventDefault();
        const targetPos =
          trading.openPositions.find((p) => p.id === trading.selectedPositionId) ??
          trading.openPositions[0];
        if (!targetPos || !apiClient || !trading.replayId) return;
        const rid = trading.replayId;
        const execClose = async () => {
          setBulkHotkeyBusy(true);
          try {
            const res = await apiClient.closeTradingPosition(targetPos.id, { replay_id: rid });
            tradingStore.applyMutationState(res.state, {
              dedupeKey: `pos-close-${targetPos.id}`,
              severity: 'info',
              title: 'Position Closed',
              detail: `${targetPos.id} closed${res.realized_pnl ? ` · Net ${res.realized_pnl}` : ''}`,
            });
            setBulkHotkeyModal(null);
          } catch (err) {
            tradingStore.reportActionError(err, 'Close Position Failed');
          } finally {
            setBulkHotkeyBusy(false);
          }
        };
        if (tradingSettings.one_click_trading) {
          void execClose();
        } else {
          setBulkHotkeyModal({
            title: 'Confirm Close Selected Position',
            message: `Close ${targetPos.side.toUpperCase()} ${targetPos.volume} ${targetPos.symbol} (#${targetPos.id})?`,
            confirmLabel: 'Close Position',
            danger: true,
            onConfirm: execClose,
          });
        }
        return;
      }
      if (matchesHotkeyCombo(e, hotkeys.close_all)) {
        e.preventDefault();
        if (trading.openPositions.length === 0 || !apiClient || !trading.replayId) return;
        const rid = trading.replayId;
        setBulkHotkeyModal({
          title: 'Confirm Close All Positions',
          message: `Close all ${trading.openPositions.length} open position(s) immediately at current market bid/ask?`,
          confirmLabel: 'Close All Positions',
          danger: true,
          onConfirm: async () => {
            setBulkHotkeyBusy(true);
            try {
              const res = await apiClient.closeAllTradingPositions({
                replay_id: rid,
                filter: 'all',
              });
              tradingStore.applyMutationState(res.state, {
                dedupeKey: 'bulk-close-hotkey',
                severity: 'info',
                title: 'Positions Closed',
                detail: `${res.position_ids?.length ?? 0} position(s) closed.`,
              });
              setBulkHotkeyModal(null);
            } catch (err) {
              tradingStore.reportActionError(err, 'Close All Failed');
            } finally {
              setBulkHotkeyBusy(false);
            }
          },
        });
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [
    activeSession,
    anyModalBlockingHotkeys,
    apiClient,
    bottomDockOpen,
    bottomDockTab,
    chartDrawing,
    deleteAllDrawingsConfirmOpen,
    digits,
    drawingStore,
    drawingTickSize,
    endOfRangeOpenCount,
    indicatorStore,
    indicators.pickerOpen,
    indicators.settingsTargetId,
    alertState.modalOpen,
    alertState.rules.length,
    alertStore,
    onCloseDock,
    onSelectDockTab,
    onSetTradePanelOpen,
    onToggleBottomDock,
    onToggleTradePanel,
    replay.active,
    replay.pickStartMode,
    replay.replayState?.status,
    replayStore,
    sessionReadOnly,
    state.activeTimeframe,
    textModalTarget,
    tradePanelOpen,
    trading.mode,
    trading.openPositions,
    trading.replayId,
    trading.selectedPositionId,
    tradingSettings.hotkeys,
    tradingSettings.one_click_trading,
    tradingStore,
  ]);

  useEffect(() => {
    store.setDisplayTimezone(displayTimezone);
  }, [store, displayTimezone]);

  useEffect(() => {
    store.setAnchor(dailyCandleAnchor);
  }, [store, dailyCandleAnchor]);

  const lastHydratedKeyRef = useRef<string | null>(null);
  const lastHydratedClientRef = useRef<KandelaApiClient | null>(null);
  const sessionReopenInFlightRef = useRef<Promise<string | null> | null>(null);
  const activeSessionIdValue = activeSession?.id ?? initialSessionOpenData?.session.id ?? null;
  const activeSessionIdRef = useRef<string | null>(activeSessionIdValue);
  const onSessionReopenedRef = useRef(onSessionReopened);

  const hydrateSessionFromOpenResponse = async (
    openData: SessionOpenResponse,
    client: KandelaApiClient,
  ): Promise<void> => {
    const nextKey = buildSessionHydrationKey(openData);
    const isInitialSessionLoad = lastHydratedKeyRef.current === null;
    lastHydratedKeyRef.current = nextKey;
    lastHydratedClientRef.current = client;
    setActiveSession(openData.session);
    setSessionReadOnly(Boolean(openData.read_only));
    setSavedAtUtc(openData.saved_at_utc ?? null);
    if (isInitialSessionLoad) {
      void store.initializeSymbols(
        client,
        dailyCandleAnchor,
        openData.session.symbol,
        { skipInitialLoad: true },
      );
    }
    const replayPromise = replayStore.hydrateFromSessionOpen(openData, client);
    const rawChartState = openData.chart_state as
      | { ticket_prefs?: SessionTicketPrefs }
      | undefined;
    void tradingStore.attachSession({
      sessionId: openData.session.id,
      replayId: openData.replay_state.state.replay_id,
      symbol: openData.session.symbol,
      readOnly: Boolean(openData.read_only),
      initialState: openData.trading_state ?? null,
      initialTicketPrefs: rawChartState?.ticket_prefs ?? null,
    });
    await replayPromise;
  };

  const hydrateSessionRef = useRef(hydrateSessionFromOpenResponse);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionIdValue;
  }, [activeSessionIdValue]);

  useEffect(() => {
    onSessionReopenedRef.current = onSessionReopened;
  }, [onSessionReopened]);

  useEffect(() => {
    hydrateSessionRef.current = hydrateSessionFromOpenResponse;
  });

  useEffect(() => {
    if (!apiClient) {
      replayStore.setOnSessionNotFound(null);
      return;
    }
    replayStore.setOnSessionNotFound(async () => {
      const sid = activeSessionIdRef.current;
      if (!sid) {
        return null;
      }
      if (sessionReopenInFlightRef.current) {
        return sessionReopenInFlightRef.current;
      }
      const work = (async (): Promise<string | null> => {
        try {
          const openRes = await apiClient.openSession(sid);
          await hydrateSessionRef.current(openRes, apiClient);
          onSessionReopenedRef.current?.(openRes);
          return openRes.replay_state.state.replay_id;
        } catch {
          return null;
        }
      })();
      sessionReopenInFlightRef.current = work;
      try {
        return await work;
      } finally {
        if (sessionReopenInFlightRef.current === work) {
          sessionReopenInFlightRef.current = null;
        }
      }
    });
    return () => {
      replayStore.setOnSessionNotFound(null);
    };
  }, [apiClient, replayStore]);

  useEffect(() => {
    if (!apiClient) return;
    if (initialSessionOpenData) {
      const nextKey = buildSessionHydrationKey(initialSessionOpenData);
      if (lastHydratedKeyRef.current === nextKey) {
        return;
      }
      void hydrateSessionFromOpenResponse(initialSessionOpenData, apiClient);
      return;
    }
    if (lastHydratedKeyRef.current === 'explorer' && lastHydratedClientRef.current === apiClient) {
      return;
    }
    const isReconnectRetry =
      lastHydratedKeyRef.current === 'explorer' && lastHydratedClientRef.current !== apiClient;
    lastHydratedKeyRef.current = 'explorer';
    lastHydratedClientRef.current = apiClient;
    if (!isReconnectRetry) {
      tradingStore.detachSession();
    }
    const curChartState = store.getState();
    const curReplayState = replayStore.getState();
    if (isReconnectRetry && curReplayState.active) {
      void replayStore.syncAfterReconnect();
    } else if (isReconnectRetry && curChartState.activeSymbol) {
      void store.loadSymbolAndTimeframe({
        apiClient,
        symbol: curChartState.activeSymbol,
        timeframe: curChartState.activeTimeframe,
        anchor: dailyCandleAnchor,
      });
    } else {
      void store.initializeSymbols(apiClient, dailyCandleAnchor);
    }
    // Re-hydrate only when backend client or authoritative session open payload updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiClient, initialSessionOpenData]);

  useEffect(() => {
    const scopeSymbol = activeSession ? activeSession.symbol : state.activeSymbol;
    if (!scopeSymbol) return;
    void drawingStore.setScope({
      scopeType: activeSession ? 'session' : 'explorer',
      sessionId: activeSession?.id ?? null,
      symbol: scopeSymbol,
      readOnly: Boolean(sessionReadOnly),
    });
    const ctx = indicatorSyncCtxRef.current;
    void indicatorStore.setScope(
      {
        scopeType: activeSession ? 'session' : 'explorer',
        sessionId: activeSession?.id ?? null,
        symbol: scopeSymbol,
      },
      Boolean(sessionReadOnly),
      ctx,
    );
    void alertStore.setScope(
      {
        scopeType: activeSession ? 'session' : 'explorer',
        sessionId: activeSession?.id ?? null,
        symbol: scopeSymbol,
      },
      Boolean(sessionReadOnly),
    );
  }, [drawingStore, indicatorStore, alertStore, activeSession, state.activeSymbol, sessionReadOnly, apiClient]);

  useEffect(() => {
    paneRef.current?.setAlertSnapshot({
      rules: alertState.rules,
      selectedRuleId: alertState.selectedRuleId,
      digits,
      theme: uiTheme,
      readOnly: alertState.readOnly,
    });
  }, [alertState.rules, alertState.selectedRuleId, alertState.readOnly, digits, uiTheme]);

  useEffect(
    () => () => {
      alertDragCleanupRef.current?.();
      alertDragCleanupRef.current = null;
    },
    [],
  );

  const prevIndWindowRef = useRef<{
    symbol: string;
    timeframe: Timeframe;
    anchorKey: string;
    dataVersion: number;
    replayId: string | null;
    firstTime: number | null;
    lastTime: number | null;
    barsLen: number;
  } | null>(null);

  useEffect(() => {
    const firstTime = state.bars[0]?.time ?? null;
    const lastTime = state.bars[state.bars.length - 1]?.time ?? null;
    const anchorKey = state.anchor ? `${state.anchor.tz}@${state.anchor.time}` : '';
    const replayId = replay.active ? (replay.replayState?.replay_id ?? null) : null;
    const prev = prevIndWindowRef.current;
    const isSmallForwardTick =
      prev !== null &&
      prev.symbol === state.activeSymbol &&
      prev.timeframe === state.activeTimeframe &&
      prev.anchorKey === anchorKey &&
      prev.dataVersion === state.dataVersion &&
      prev.replayId === replayId &&
      prev.firstTime !== null &&
      firstTime !== null &&
      prev.lastTime !== null &&
      lastTime !== null &&
      (firstTime === prev.firstTime ||
        (firstTime > prev.firstTime && lastTime >= prev.lastTime && state.bars.length >= 3500)) &&
      prev.barsLen > 0 &&
      state.bars.length <= prev.barsLen + 16;

    prevIndWindowRef.current = {
      symbol: state.activeSymbol,
      timeframe: state.activeTimeframe,
      anchorKey,
      dataVersion: state.dataVersion,
      replayId,
      firstTime,
      lastTime,
      barsLen: state.bars.length,
    };

    if (isSmallForwardTick || !indicators.hasAuthoritativeConfig || state.loadingInitial) {
      return;
    }

    void indicatorStore.syncCompute({
      timeframe: state.activeTimeframe,
      replayId,
      replayStateKey,
      barsCount: state.bars.length,
      lastBarTimeSec: lastTime,
    });
  }, [
    indicatorStore,
    indicators.hasAuthoritativeConfig,
    state.activeSymbol,
    state.activeTimeframe,
    state.loadingInitial,
    state.anchor,
    state.dataVersion,
    state.bars,
    replay.active,
    replay.replayState?.replay_id,
    replayStateKey,
  ]);

  useEffect(() => {
    const onUnload = () => {
      void drawingStore.flush();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [drawingStore]);

  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      lastHydratedKeyRef.current = null;
      store.dispose();
      tradingStore.detachSession();
      void drawingStore.flush().finally(() => {
        // Only destroy if truly unmounted; React StrictMode remounts synchronously before microtasks run.
        if (!isMountedRef.current) {
          drawingStore.destroy();
        }
      });
    };
  }, [store, tradingStore, drawingStore]);

  const syncSessionChartPrefs = useCallback(
    (next: {
      timeframe?: Timeframe;
      scaleMode?: ChartScaleMode;
      autoScale?: boolean;
      invertScale?: boolean;
      colors?: ChartTemplateColorsSchema;
      legend?: ChartTemplateLegendOptionsSchema;
      chartTemplateId?: string | null;
      chartTemplateName?: string | null;
      clearChartTemplate?: boolean;
    }) => {
      const live = pageLiveRef.current;
      if (!apiClient || !live?.activeSession || live.sessionReadOnly) return;
      const snap = store.getState();
      void apiClient
        .updateSessionChartState(live.activeSession.id, {
          timeframe: next.timeframe ?? snap.activeTimeframe,
          scale_mode: next.scaleMode ?? snap.scaleMode,
          auto_scale: next.autoScale ?? snap.autoScale,
          invert_scale: next.invertScale ?? snap.invertScale,
          colors: next.colors,
          legend: next.legend,
          chart_template_id: next.chartTemplateId ?? undefined,
          chart_template_name: next.chartTemplateName ?? undefined,
          clear_chart_template: next.clearChartTemplate,
        })
        .catch(() => {
          // Non-fatal session chart state sync
        });
    },
    [apiClient, store],
  );

  const persistPrefs = useCallback(
    (next: {
      timeframe?: Timeframe;
      scaleMode?: ChartScaleMode;
      autoScale?: boolean;
      invertScale?: boolean;
      colors?: ChartTemplateColorsSchema;
      legend?: ChartTemplateLegendOptionsSchema;
      chartTemplateId?: string | null;
      chartTemplateName?: string | null;
    }) => {
      const snap = store.getState();
      if (!apiClient || !snap.activeSymbol) return;
      if (pageLiveRef.current?.activeSession) {
        syncSessionChartPrefs({
          timeframe: next.timeframe,
          scaleMode: next.scaleMode,
          autoScale: next.autoScale,
          invertScale: next.invertScale,
          colors: next.colors,
          legend: next.legend,
          chartTemplateId: next.chartTemplateId,
          chartTemplateName: next.chartTemplateName,
        });
        return;
      }
      const firstBar = snap.bars[0];
      const lastBar = snap.bars[snap.bars.length - 1];
      const nextAppearance = {
        chart_template_id:
          next.chartTemplateId !== undefined ? next.chartTemplateId : snap.activeTemplateId,
        chart_template_name:
          next.chartTemplateName !== undefined ? next.chartTemplateName : snap.activeTemplateName,
        colors: next.colors ?? snap.chartColors,
        legend: next.legend ?? snap.chartLegend,
      };
      void apiClient
        .setChartSymbolPrefs(snap.activeSymbol, {
          timeframe: next.timeframe ?? snap.activeTimeframe,
          scale_mode: next.scaleMode ?? snap.scaleMode,
          auto_scale: next.autoScale ?? snap.autoScale,
          invert_scale: next.invertScale ?? snap.invertScale,
          appearance: nextAppearance,
          visible_from_utc: firstBar ? new Date(firstBar.time * 1000).toISOString() : null,
          visible_to_utc: lastBar ? new Date(lastBar.time * 1000).toISOString() : null,
        })
        .catch(() => {
          // Non-fatal preference sync error
        });
    },
    [apiClient, store, syncSessionChartPrefs],
  );

  const handleSelectSymbol = useCallback(
    (symbol: string) => {
      const live = pageLiveRef.current;
      const snap = store.getState();
      if (!apiClient || !symbol || symbol === snap.activeSymbol || live?.activeSession) return;
      setDateError(null);
      if (replayStore.getState().active) {
        setReplayPanelOpen(false);
        void replayStore.exitReplay().then(() =>
          store.loadSymbolAndTimeframe({
            apiClient,
            symbol,
            loadSavedPrefs: true,
            anchor: live?.dailyCandleAnchor,
          }),
        );
        return;
      }
      void store.loadSymbolAndTimeframe({
        apiClient,
        symbol,
        loadSavedPrefs: true,
        anchor: live?.dailyCandleAnchor,
      });
    },
    [apiClient, replayStore, store],
  );

  const resolveActiveJumpCenterSec = useCallback((): number | null => {
    const snap = store.getState();
    if (snap.focusTargetSec !== null) {
      return snap.focusTargetSec;
    }
    if (snap.bars.length === 0 && snap.visibleRangeSec) {
      return Math.floor((snap.visibleRangeSec.from + snap.visibleRangeSec.to) / 2);
    }
    return null;
  }, [store]);

  const handleSelectTimeframe = useCallback(
    (tf: Timeframe, preserveCenterSec?: number | null) => {
      const snap = store.getState();
      const live = pageLiveRef.current;
      if (!apiClient || !snap.activeSymbol) return;
      if (replayStore.getState().active) {
        if (live?.activeSession) {
          syncSessionChartPrefs({ timeframe: tf });
        }
        void replayStore.setViewedTimeframe(tf);
        return;
      }
      persistPrefs({ timeframe: tf });
      const jumpSec =
        preserveCenterSec !== undefined ? preserveCenterSec : resolveActiveJumpCenterSec();
      void store.loadSymbolAndTimeframe({
        apiClient,
        symbol: snap.activeSymbol,
        timeframe: tf,
        anchor: live?.dailyCandleAnchor,
        jumpCenterSec: jumpSec,
      });
    },
    [apiClient, persistPrefs, replayStore, resolveActiveJumpCenterSec, store, syncSessionChartPrefs],
  );

  const handleAnchorChange = useCallback(
    async (payload: UpdateDailyCandleAnchorRequest) => {
      const live = pageLiveRef.current;
      if (!apiClient || !live) return;
      setSavingAnchor(true);
      try {
        await live.onChangeAnchor(payload);
        store.invalidateCache();
        const snap = store.getState();
        const rSnap = replayStore.getState();
        if (snap.activeSymbol) {
          if (rSnap.active && rSnap.replayState) {
            await replayStore.syncForSymbol(snap.activeSymbol);
          } else {
            await store.loadSymbolAndTimeframe({
              apiClient,
              symbol: snap.activeSymbol,
              timeframe: snap.activeTimeframe,
              jumpCenterSec: resolveActiveJumpCenterSec(),
            });
          }
        }
      } finally {
        setSavingAnchor(false);
      }
    },
    [apiClient, replayStore, resolveActiveJumpCenterSec, store],
  );

  const handleDateTextChange = useCallback((nextText: string) => {
    setJumpDateInput(nextText);
    setDateError(null);
    const parsed = parseJumpDateInput(nextText);
    if (parsed.ok) {
      setCalendarIsoValue(parsed.isoDate);
    }
  }, []);

  const handleCalendarPick = useCallback((isoValue: string) => {
    if (!isoValue) return;
    setCalendarIsoValue(isoValue);
    setJumpDateInput(isoDateToDdMmYyyy(isoValue));
    setDateError(null);
  }, []);

  const handleJumpToDate = useCallback(() => {
    const live = pageLiveRef.current;
    const snap = store.getState();
    if (!apiClient || !snap.activeSymbol || !live) return;
    const parsed = parseJumpDateInput(live.jumpDateInput);
    if (!parsed.ok) {
      setDateError(parsed.error);
      return;
    }
    const cleanTime = /^\d{2}:\d{2}$/.test(live.jumpTimeInput.trim())
      ? live.jumpTimeInput.trim()
      : '12:00';
    const dtParsed = parseDisplayDateTimeToUtcIso(
      `${parsed.ddMmYyyy} ${cleanTime}`,
      live.displayTimezone,
    );
    if (!dtParsed.ok) {
      setDateError(dtParsed.error);
      return;
    }
    const targetSec = Math.floor(Date.parse(dtParsed.isoUtc) / 1000);
    const rSnap = replayStore.getState();
    if (rSnap.active && rSnap.replayState) {
      if (live.activeSession) {
        const rangeStartSec = Math.floor(Date.parse(live.activeSession.date_range_start_utc) / 1000);
        if (Number.isFinite(rangeStartSec) && targetSec < rangeStartSec) {
          setDateError(
            'Requested date/time is earlier than the active session start date.',
          );
          return;
        }
      }
      const cursorSec = Math.floor(Date.parse(rSnap.replayState.cursor_utc) / 1000);
      if (targetSec > cursorSec) {
        setDateError(
          'Replay active: requested date/time is after the current cursor. Use Replay Jump to advance.',
        );
        return;
      }
      setDateError(null);
      setJumpDateInput(parsed.ddMmYyyy);
      setCalendarIsoValue(parsed.isoDate);
      void replayStore.seek(dtParsed.isoUtc);
      return;
    }
    setDateError(null);
    setJumpDateInput(parsed.ddMmYyyy);
    setCalendarIsoValue(parsed.isoDate);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: snap.activeSymbol,
      timeframe: snap.activeTimeframe,
      anchor: live.dailyCandleAnchor,
      jumpCenterSec: Number.isFinite(targetSec) ? targetSec : parsed.epochMidSec,
    });
  }, [apiClient, replayStore, store]);

  const handleJumpFirst = useCallback(() => {
    const live = pageLiveRef.current;
    const snap = store.getState();
    if (!apiClient || !snap.activeSymbol || !snap.symbolRange?.first_bar_utc || !live) return;
    setDateError(null);
    const rSnap = replayStore.getState();
    if (rSnap.active && rSnap.replayState) {
      void replayStore.seek(rSnap.replayState.range_start_utc);
      return;
    }
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: snap.activeSymbol,
      timeframe: snap.activeTimeframe,
      anchor: live.dailyCandleAnchor,
      jumpEdge: 'first',
    });
  }, [apiClient, replayStore, store]);

  const handleJumpLast = useCallback(() => {
    const live = pageLiveRef.current;
    const snap = store.getState();
    if (!apiClient || !snap.activeSymbol || replayStore.getState().active || !live) return;
    setDateError(null);
    void store.loadSymbolAndTimeframe({
      apiClient,
      symbol: snap.activeSymbol,
      timeframe: snap.activeTimeframe,
      anchor: live.dailyCandleAnchor,
      jumpEdge: 'latest',
    });
  }, [apiClient, replayStore, store]);

  const handleScaleModeChange = useCallback(
    (mode: ChartScaleMode) => {
      store.setScaleMode(mode);
      persistPrefs({ scaleMode: mode });
    },
    [persistPrefs, store],
  );

  const handleInvertToggle = useCallback(() => {
    const next = !store.getState().invertScale;
    store.toggleInvertScale();
    persistPrefs({ invertScale: next });
  }, [persistPrefs, store]);

  const handleAutoScaleToggle = useCallback(() => {
    const next = !store.getState().autoScale;
    store.toggleAutoScale();
    persistPrefs({ autoScale: next });
  }, [persistPrefs, store]);

  const handleUpdateChartColors = useCallback(
    (nextColors: ChartTemplateColorsSchema) => {
      store.setChartColors(nextColors);
      persistPrefs({ colors: nextColors });
    },
    [persistPrefs, store],
  );

  const handleUpdateChartLegend = useCallback(
    (nextLegend: ChartTemplateLegendOptionsSchema) => {
      store.setChartLegend(nextLegend);
      persistPrefs({ legend: nextLegend });
    },
    [persistPrefs, store],
  );

  const handleSaveChartTemplate = useCallback(
    async (name: string, isDefault: boolean) => {
      const live = pageLiveRef.current;
      if (!apiClient || !live) return;
      const snap = store.getState();
      const trdSet = live.tradingSettings;
      setChartTemplateBusy(true);
      try {
        const mergedLegend: ChartTemplateLegendOptionsSchema = {
          show_ohlc_legend: snap.chartLegend.show_ohlc_legend ?? true,
          show_indicator_legend: snap.chartLegend.show_indicator_legend ?? true,
          chart_show_trade_lines:
            trdSet.chart_show_trade_lines ?? snap.chartLegend.chart_show_trade_lines ?? true,
          chart_trade_label_mode:
            trdSet.chart_trade_label_mode ?? snap.chartLegend.chart_trade_label_mode ?? 'both',
          chart_show_trade_markers:
            trdSet.chart_show_trade_markers ??
            snap.chartLegend.chart_show_trade_markers ??
            true,
          chart_show_pending_markers:
            trdSet.chart_show_pending_markers ??
            snap.chartLegend.chart_show_pending_markers ??
            false,
          chart_show_total_pnl_chip:
            trdSet.chart_show_total_pnl_chip ??
            snap.chartLegend.chart_show_total_pnl_chip ??
            false,
        };
        const created = await apiClient.createChartTemplate({
          name,
          is_default: isDefault,
          config: {
            scale_mode: snap.scaleMode,
            auto_scale: snap.autoScale,
            invert_scale: snap.invertScale,
            indicators: indicatorStore.getState().instances.map((inst) => ({
              indicator_type: inst.indicator_type,
              name: inst.name,
              params: inst.params ?? {},
              styles: inst.styles ?? {},
              visible: inst.visible,
              z_order: inst.z_order,
            })),
            colors: snap.chartColors,
            legend: mergedLegend,
          },
        });
        const listRes = await apiClient.listChartTemplates().catch(() => null);
        if (listRes?.templates) {
          setChartTemplates(listRes.templates);
        } else {
          setChartTemplates((prev) => [created, ...prev]);
        }
        const curSnap = store.getState();
        store.applyTemplateAppearance({
          templateId: created.id,
          templateName: created.name,
          scaleMode: created.config.scale_mode ?? curSnap.scaleMode,
          autoScale: created.config.auto_scale ?? curSnap.autoScale,
          invertScale: created.config.invert_scale ?? curSnap.invertScale,
          colors: created.config.colors ?? curSnap.chartColors,
          legend: created.config.legend ?? mergedLegend,
        });
        if (!pageLiveRef.current?.sessionReadOnly) {
          persistPrefs({
            chartTemplateId: created.id,
            chartTemplateName: created.name,
          });
        }
        replayStore.pushNotice('info', 'Chart Template Saved', `"${created.name}" saved.`);
      } finally {
        setChartTemplateBusy(false);
      }
    },
    [apiClient, indicatorStore, persistPrefs, replayStore, store],
  );

  const handleApplyChartTemplate = useCallback(
    async (templateId: string) => {
      const live = pageLiveRef.current;
      const snap = store.getState();
      if (!apiClient || !snap.activeSymbol || !live || live.sessionReadOnly) return;
      setChartTemplateBusy(true);
      try {
        const resp = await apiClient.applyChartTemplate(templateId, {
          scope_type: live.activeSession ? 'session' : 'explorer',
          session_id: live.activeSession?.id ?? null,
          symbol: snap.activeSymbol,
        });
        store.applyTemplateAppearance({
          templateId: resp.template.id,
          templateName: resp.template.name,
          scaleMode: resp.scale_mode,
          autoScale: resp.auto_scale,
          invertScale: resp.invert_scale,
          colors: resp.colors,
          legend: resp.legend,
        });
        const appliedIndicators = resp.indicators ?? [];
        await indicatorStore.replaceInstances(appliedIndicators, indicatorSyncCtxRef.current);
        const onUpd = pageLiveRef.current?.onUpdateTradingSettings;
        if (onUpd && resp.legend) {
          await onUpd({
            chart_show_trade_lines: resp.legend.chart_show_trade_lines,
            chart_trade_label_mode: resp.legend.chart_trade_label_mode,
            chart_show_trade_markers: resp.legend.chart_show_trade_markers,
            chart_show_pending_markers: resp.legend.chart_show_pending_markers,
            chart_show_total_pnl_chip: resp.legend.chart_show_total_pnl_chip,
          }).catch(() => undefined);
        }
        replayStore.pushNotice(
          'info',
          'Chart Template Applied',
          `Applied "${resp.template.name}" (${appliedIndicators.length} indicator${appliedIndicators.length === 1 ? '' : 's'}).`,
        );
      } finally {
        setChartTemplateBusy(false);
      }
    },
    [apiClient, indicatorStore, replayStore, store],
  );

  const handleRenameChartTemplate = useCallback(
    async (templateId: string, name: string) => {
      if (!apiClient) return;
      setChartTemplateBusy(true);
      try {
        const updated = await apiClient.updateChartTemplate(templateId, { name });
        const listRes = await apiClient.listChartTemplates().catch(() => null);
        if (listRes?.templates) {
          setChartTemplates(listRes.templates);
        } else {
          setChartTemplates((prev) => prev.map((t) => (t.id === templateId ? updated : t)));
        }
        const snap = store.getState();
        if (snap.activeTemplateId === templateId) {
          store.applyTemplateAppearance({
            templateId: updated.id,
            templateName: updated.name,
            scaleMode: snap.scaleMode,
            autoScale: snap.autoScale,
            invertScale: snap.invertScale,
            colors: snap.chartColors,
            legend: snap.chartLegend,
          });
        }
      } finally {
        setChartTemplateBusy(false);
      }
    },
    [apiClient, store],
  );

  const handleSetDefaultChartTemplate = useCallback(
    async (templateId: string) => {
      if (!apiClient) return;
      setChartTemplateBusy(true);
      try {
        const updated = await apiClient.setDefaultChartTemplate(templateId);
        const listRes = await apiClient.listChartTemplates().catch(() => null);
        if (listRes?.templates) {
          setChartTemplates(listRes.templates);
        } else {
          setChartTemplates((prev) =>
            prev.map((t) => ({ ...t, is_default: t.id === updated.id })),
          );
        }
        replayStore.pushNotice('info', 'Default Chart Template', `"${updated.name}" set as default.`);
      } finally {
        setChartTemplateBusy(false);
      }
    },
    [apiClient, replayStore],
  );

  const handleDeleteChartTemplate = useCallback(
    async (templateId: string) => {
      if (!apiClient) return;
      setChartTemplateBusy(true);
      try {
        const res = await apiClient.deleteChartTemplate(templateId);
        if (res.deleted) {
          setChartTemplates((prev) => prev.filter((t) => t.id !== templateId));
          const snap = store.getState();
          if (snap.activeTemplateId === templateId) {
            store.applyTemplateAppearance({
              templateId: null,
              templateName: null,
              scaleMode: snap.scaleMode,
              autoScale: snap.autoScale,
              invertScale: snap.invertScale,
              colors: snap.chartColors,
              legend: snap.chartLegend,
            });
          }
        }
      } finally {
        setChartTemplateBusy(false);
      }
    },
    [apiClient, store],
  );

  const sessionProgressPercent = useMemo(() => {
    if (!activeSession) return 0;
    const startMs = Date.parse(activeSession.date_range_start_utc);
    const endMs = Date.parse(activeSession.date_range_end_utc);
    const curIso = replay.replayState?.cursor_utc ?? activeSession.summary?.cursor_utc;
    const curMs = curIso ? Date.parse(curIso) : startMs;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return activeSession.summary?.progress_percent ?? 0;
    }
    return Math.max(0, Math.min(100, ((curMs - startMs) / (endMs - startMs)) * 100));
  }, [activeSession, replay.replayState?.cursor_utc]);

  const handleSaveSessionNow = useCallback(async () => {
    const live = pageLiveRef.current;
    if (!apiClient || !live?.activeSession || live.sessionReadOnly) return;
    setSaveStatus('saving');
    try {
      const res = await apiClient.saveSession(live.activeSession.id);
      setActiveSession(res.session);
      setSaveStatus('saved');
      setSavedAtUtc(res.saved_at_utc);
      pageLiveRef.current?.onSessionUpdated?.(res.session);
    } catch (err) {
      setSaveStatus('idle');
      replayStore.pushNotice(
        'error',
        'Save failed',
        err instanceof Error ? err.message : 'Could not save session.',
      );
    }
  }, [apiClient, replayStore]);

  const handleRenameSession = useCallback(
    async (newName: string) => {
      const live = pageLiveRef.current;
      if (!apiClient || !live?.activeSession) return;
      const updated = await apiClient.updateSession(live.activeSession.id, { name: newName });
      setActiveSession(updated);
      pageLiveRef.current?.onSessionUpdated?.(updated);
    },
    [apiClient],
  );

  const handleBackToDashboard = useCallback(async () => {
    const live = pageLiveRef.current;
    if (apiClient && live?.activeSession) {
      setSessionBusy(true);
      try {
        await apiClient.closeActiveSession();
      } catch {
        // Proceed cleanly even if already paused/closed
      } finally {
        setSessionBusy(false);
      }
    }
    replayStore.resetToExplorer();
    tradingStore.detachSession();
    pageLiveRef.current?.onReturnToDashboard?.();
  }, [apiClient, replayStore, tradingStore]);

  const handleFinalizeSession = useCallback(
    async (opts: {
      closeOpenPositions: boolean;
      cancelPendingOrders: boolean;
      endReason: 'manual' | 'end_of_data';
    }) => {
      const live = pageLiveRef.current;
      if (!apiClient || !live?.activeSession) return;
      setSessionBusy(true);
      try {
        const ended = await apiClient.endSession(live.activeSession.id, {
          close_open_positions: opts.closeOpenPositions,
          cancel_pending_orders: opts.cancelPendingOrders,
          end_reason: opts.endReason,
        });
        setActiveSession(ended.session);
        setSessionReadOnly(true);
        replayStore.setSessionReadOnly(true);
        tradingStore.setReadOnly(true);
        tradingStore.dismissChallengeResultModal();
        setEndOfRangeOpenCount(null);
        setEndConfirmOpen(false);
        const curLive = pageLiveRef.current;
        if (curLive?.onOpenSessionResults) {
          curLive.onOpenSessionResults(ended.session.id);
        } else {
          setSessionResults({ session: ended.session, summary: ended.summary });
        }
        curLive?.onSessionUpdated?.(ended.session);
      } catch (err) {
        replayStore.pushNotice(
          'error',
          'Could not end session',
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        setSessionBusy(false);
      }
    },
    [apiClient, replayStore, tradingStore],
  );

  const handleCrosshairBar = useCallback(
    (bar: ChartBar | null) => {
      store.setHoveredBar(bar);
    },
    [store],
  );

  const handleNeedOlder = useCallback(() => {
    void store.loadOlderHistory();
  }, [store]);

  const handleLiveBar = useCallback(
    (bar: ChartBar) => {
      store.applyLiveBar(bar);
    },
    [store],
  );

  const handleVisibleRangeChange = useCallback(
    (fromSec: number, toSec: number) => {
      store.updateVisibleRangeHonesty(fromSec, toSec);
      tradingStore.ensureChartMarkersForWindow(
        fromSec,
        toSec,
        Boolean(pageLiveRef.current?.tradingSettings.chart_show_pending_markers),
      );
    },
    [store, tradingStore],
  );

  useEffect(() => {
    if (!trading.attached || !state.visibleRangeSec) return;
    tradingStore.ensureChartMarkersForWindow(
      state.visibleRangeSec.from,
      state.visibleRangeSec.to,
      Boolean(tradingSettings.chart_show_pending_markers),
    );
  }, [
    tradingStore,
    trading.attached,
    trading.replayId,
    trading.totalClosedCount,
    state.visibleRangeSec,
    tradingSettings.chart_show_pending_markers,
  ]);

  const coverageByTf = useMemo(() => {
    const map = new Map<Timeframe, TimeframeCoverageSummary>();
    for (const item of state.coverage?.timeframes ?? []) {
      map.set(item.timeframe, item);
    }
    return map;
  }, [state.coverage]);

  const tfWindowStatusKey = useMemo(() => {
    const cov = state.coverage;
    if (!cov) return 'no-cov';
    return ALL_TIMEFRAMES.map((tf) =>
      getTimeframeStatusInWindow(
        cov,
        tf,
        state.visibleRangeSec?.from ?? null,
        state.visibleRangeSec?.to ?? null,
      ),
    ).join('|');
  }, [state.coverage, state.visibleRangeSec]);

  const getTimeframeWindowStatus = useCallback(
    (tf: Timeframe) => {
      const cov = coverageByTf.get(tf);
      if (!state.coverage) {
        return cov?.status ?? 'available';
      }
      const visRange = store.getState().visibleRangeSec;
      return getTimeframeStatusInWindow(
        state.coverage,
        tf,
        visRange?.from ?? null,
        visRange?.to ?? null,
      );
    },
    // tfWindowStatusKey only changes if a timeframe visibility status flips between available/partial/unavailable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [coverageByTf, state.coverage, store, tfWindowStatusKey],
  );

  const showEndOfRangeDialog = Boolean(
    activeSession &&
      !sessionReadOnly &&
      !sessionResults &&
      (endOfRangeOpenCount !== null || replay.replayState?.status === 'ended'),
  );

  const displayBar = state.bars[state.bars.length - 1] ?? null;

  const handleSelectPlanningTool = useCallback(
    (tool: 'long' | 'short' | null) => chartTradingRef.current?.setActivePlanningTool(tool),
    [],
  );
  const handleRequestDeleteAll = useCallback(() => setDeleteAllDrawingsConfirmOpen(true), []);
  const handleSavedToolDefaultToast = useCallback(
    (toolType: DrawingToolType) => {
      replayStore.pushNotice(
        'info',
        'Default Style Saved',
        `Saved current styling as default for ${toolType.replace('_', ' ')}.`,
      );
    },
    [replayStore],
  );

  const canUsePlanningTool = trading.attached && trading.mode === 'active';
  const planningDisabledReason = !trading.attached
    ? 'Open a trading session to use Position Planning Tool.'
    : 'Position Planning Tool disabled in current session state.';

  const orderedIndicatorSeries = useMemo(
    () =>
      indicators.instances
        .map((inst) => indicators.seriesById[inst.id])
        .filter((item): item is ComputedIndicatorSeries => Boolean(item)),
    [indicators.instances, indicators.seriesById],
  );

  const settingsTargetInstance = useMemo(
    () =>
      indicators.settingsTargetId
        ? (indicators.instances.find((item) => item.id === indicators.settingsTargetId) ?? null)
        : null,
    [indicators.instances, indicators.settingsTargetId],
  );
  const settingsTargetDefinition = useMemo(
    () =>
      settingsTargetInstance
        ? (indicators.catalog.find(
            (d) => d.indicator_type === settingsTargetInstance.indicator_type,
          ) ?? null)
        : null,
    [settingsTargetInstance, indicators.catalog],
  );

  const resolveAlertHitAtEvent = useCallback((e: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) => {
    const pane = paneRef.current;
    const rect = pane?.getPlotRect();
    if (!pane || !rect) return null;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (pane.hitTestOverlay(x, y)) return null;
    const hit = pane.hitTestAlert(x, y);
    return hit ? { pane, rect, hit } : null;
  }, []);

  const tryStartAlertDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): boolean => {
      if (
        e.button !== 0 ||
        drawingStore.getSnapshot().activeTool !== 'cursor' ||
        chartTradingRef.current?.activePlanningTool
      ) {
        return false;
      }
      const resolved = resolveAlertHitAtEvent(e);
      if (!resolved) return false;
      const { pane, rect, hit } = resolved;
      const alertSnap = alertStore.getState();
      if (hit.action === 'delete') {
        if (!alertSnap.readOnly) {
          e.preventDefault();
          pane.setHoveredAlertDelete(null);
          setAlertHoveredCursor(null);
          void alertStore.deleteRule(hit.ruleId);
        }
        return true;
      }
      alertStore.selectRule(hit.ruleId);
      if (!hit.draggable || alertSnap.readOnly) {
        return true;
      }

      e.preventDefault();
      alertDragCleanupRef.current?.();
      pane.setInteractionLocked(true);
      setAlertHoveredCursor('ns-resize');

      const existingRule = alertSnap.rules.find((r) => r.id === hit.ruleId);
      let latestThreshold: string | null = null;

      const onMove = (mv: PointerEvent) => {
        const live = pageLiveRef.current;
        const localY = mv.clientY - rect.top;
        const rawPrice = pane.yToPrice(localY);
        if (rawPrice === null || !Number.isFinite(rawPrice)) return;
        const snapped = snapPriceToTick(
          rawPrice,
          live?.drawingTickSize ?? '0.01',
          live?.digits ?? 2,
        );
        if (!snapped) return;
        latestThreshold = snapped;
        pane.setTransientAlertDrag(hit.ruleId, Number(snapped));
      };

      const finish = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        alertDragCleanupRef.current = null;
        pane.setTransientAlertDrag(null, null);
        pane.setInteractionLocked(false);
        setAlertHoveredCursor(null);
        if (latestThreshold && existingRule && latestThreshold !== existingRule.threshold) {
          void alertStore.updateRule(hit.ruleId, { threshold: latestThreshold });
        }
      };

      alertDragCleanupRef.current = finish;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      return true;
    },
    [alertStore, drawingStore, resolveAlertHitAtEvent],
  );

  const canShowQuickAlert = useCallback(
    () => drawingStore.getSnapshot().activeTool === 'cursor',
    [drawingStore],
  );

  const handleQuickCreateAlert = useCallback(
    async (priceStr: string) => {
      const live = pageLiveRef.current;
      const alertSnap = alertStore.getState();
      if (live?.sessionReadOnly || !alertSnap.scope) return;
      const storeSnap = store.getState();
      const curBars = storeSnap.bars;
      const lastBar = curBars[curBars.length - 1];
      const latestCloseStr = lastBar ? String(lastBar.close) : undefined;
      const condition = resolveSmartPriceAlertCondition(priceStr);
      const sym = alertSnap.scope.symbol || storeSnap.activeSymbol;
      const condWord = condition === 'cross_below' ? 'Crossing Down' : 'Crossing Up';
      const created = await alertStore.createRule({
        name: `${sym} ${condWord} ${priceStr}`,
        timeframe: storeSnap.activeTimeframe,
        source_kind: 'price',
        source_field: 'close',
        source_output_key: '',
        condition,
        target_kind: 'value',
        threshold: priceStr,
        target_output_key: '',
        trigger_mode: 'once_only',
        enabled: true,
        message: `${sym} ${condWord.toLowerCase()} ${priceStr}`,
        sound_enabled: true,
        sound_cue: 'alert_ping',
        desktop_notification: true,
        popup_toast: true,
        color: '#f59e0b',
        seed_price: latestCloseStr,
      });
      if (created) {
        alertStore.pushQuickSetNotice(created);
      }
    },
    [alertStore, resolveSmartPriceAlertCondition, store],
  );

  const handleGetReplayCursorUtc = useCallback(
    () => replayStore.getState().replayState?.cursor_utc,
    [replayStore],
  );
  const handleToolbarSelectTimeframe = useCallback(
    (tf: Timeframe) => handleSelectTimeframe(tf),
    [handleSelectTimeframe],
  );
  const handleToolbarTogglePin = useCallback(
    (tf: Timeframe) => onTogglePinTimeframe?.(tf),
    [onTogglePinTimeframe],
  );
  const handleToolbarToggleReplay = useCallback(() => {
    setReplayPanelOpen((prev) => {
      const next = !prev;
      if (!next && replayStore.getState().pickStartMode) {
        replayStore.setPickStartMode(false);
      }
      return next;
    });
  }, [replayStore, setReplayPanelOpen]);
  const handleToolbarChangeTimeText = useCallback(
    (val: string) => {
      setJumpTimeInput(val);
      setDateError(null);
    },
    [setDateError, setJumpTimeInput],
  );
  const handleResetChartView = useCallback(() => paneRef.current?.resetView(), []);
  const handleToolbarDisplayTz = useCallback(
    (tz: string) => onChangeDisplayTimezone?.(tz),
    [onChangeDisplayTimezone],
  );
  const handleToolbarToggleUtc = useCallback(() => onToggleUtc?.(), [onToggleUtc]);
  const handleToolbarOpenIndicators = useCallback(
    () => indicatorStore.openPicker(),
    [indicatorStore],
  );
  const handleToolbarOpenAlerts = useCallback(() => {
    const hasRules = alertStore.getState().rules.length > 0;
    alertStore.openModal(hasRules ? 'rules' : 'create');
  }, [alertStore]);
  const handleWatchlistToggleFavCb = useCallback(
    (sym: string) => void handleToggleWatchlistFavorite(sym),
    [handleToggleWatchlistFavorite],
  );
  const handleWatchlistRetryCb = useCallback(() => void loadWatchlist(), [loadWatchlist]);
  const handleWatchlistCloseCb = useCallback(() => {
    if (pageLiveRef.current?.watchlistOpen) handleToggleWatchlist();
  }, [handleToggleWatchlist]);
  const handleJumpToResCb = useCallback(
    (tf: Timeframe, centerSec?: number) => handleSelectTimeframe(tf, centerSec ?? null),
    [handleSelectTimeframe],
  );
  const handleToggleIndVisCb = useCallback(
    (id: string) => void indicatorStore.toggleVisibility(id),
    [indicatorStore],
  );
  const handleOpenIndSettingsCb = useCallback(
    (id: string) => indicatorStore.openSettings(id),
    [indicatorStore],
  );
  const handleRemoveIndCb = useCallback(
    (id: string) => void indicatorStore.removeIndicator(id),
    [indicatorStore],
  );
  const handleRemoveAllIndCb = useCallback(
    () => void indicatorStore.removeAllIndicators(),
    [indicatorStore],
  );
  const handleDockSelectTab = useCallback((tab: BottomDockTab) => onSelectDockTab?.(tab), [onSelectDockTab]);
  const handleDockClose = useCallback(() => onCloseDock?.(), [onCloseDock]);
  const handleDockResize = useCallback((h: number) => onResizeBottomDock?.(h), [onResizeBottomDock]);
  const handleDockResizeCol = useCallback(
    (tbl: string, col: string, w: number) => onResizeColumn?.(tbl, col, w),
    [onResizeColumn],
  );
  const handleDockVisCols = useCallback(
    (cols: string[] | null) => onChangeVisibleColumns?.(cols),
    [onChangeVisibleColumns],
  );
  const handleTradeSelectPos = useCallback((id: string) => tradingStore.selectPosition(id), [tradingStore]);
  const handleTradeHistoryQuery = useCallback(
    (partial: Partial<TradingHistoryQuery>) => void tradingStore.setHistoryQuery(partial),
    [tradingStore],
  );
  const handleTradeMutationState = useCallback(
    (nextState: TradingStateResponse, toast?: Omit<TradingNotice, 'id'>) =>
      tradingStore.applyMutationState(nextState, toast),
    [tradingStore],
  );
  const handleTradeActionError = useCallback(
    (err: unknown, title?: string) => tradingStore.reportActionError(err, title),
    [tradingStore],
  );
  const handleTradeUpdatePrefs = useCallback(
    (partial: SessionTicketPrefs) => tradingStore.updateTicketPrefs(partial),
    [tradingStore],
  );
  const handleTradePanelToggle = useCallback(() => onToggleTradePanel?.(), [onToggleTradePanel]);
  const handleTradePanelResize = useCallback(
    (nextWidth: number) => onResizeTradePanel?.(nextWidth),
    [onResizeTradePanel],
  );
  const handleTradeViewAllPos = useCallback(() => onSelectDockTab?.('positions'), [onSelectDockTab]);
  const handleTradeUpdateSettings = useCallback(
    async (oneClick: boolean) => {
      await onUpdateOneClickTrading?.(oneClick);
    },
    [onUpdateOneClickTrading],
  );
  const handleAlertCreateModal = useCallback(() => alertStore.openModal('create'), [alertStore]);
  const handleAlertEditRule = useCallback((id: string) => alertStore.openEditRule(id), [alertStore]);
  const handleAlertSelectRule = useCallback((id: string) => alertStore.selectRule(id), [alertStore]);
  const handleAlertToggleRule = useCallback(
    (id: string) => void alertStore.toggleRuleEnabled(id),
    [alertStore],
  );
  const handleAlertDeleteRule = useCallback(
    (id: string) => void alertStore.deleteRule(id),
    [alertStore],
  );
  const handleAlertAckAll = useCallback(
    (clearAll?: boolean) => void alertStore.acknowledgeAll(clearAll),
    [alertStore],
  );
  const handleOpenTradeJournalCb = useCallback(
    (pid: string, pos?: PositionSchema | null) => void handleOpenTradeJournal(pid, pos),
    [handleOpenTradeJournal],
  );
  const handleReplayEnterPick = useCallback(() => replayStore.setPickStartMode(true), [replayStore]);
  const handleReplayCancelPick = useCallback(() => replayStore.setPickStartMode(false), [replayStore]);
  const handleReplayResumeLast = useCallback(
    () =>
      void replayStore.startReplay({
        symbol: store.getState().activeSymbol,
        resume: true,
      }),
    [replayStore, store],
  );
  const handleReplayStartAtUtc = useCallback(
    (utcIso: string) => {
      if (pageLiveRef.current?.activeSession) {
        void replayStore.seek(utcIso);
        return;
      }
      const snap = store.getState();
      void replayStore.startReplay({
        symbol: snap.activeSymbol,
        startUtc: utcIso,
        viewedTimeframe: snap.activeTimeframe,
      });
    },
    [replayStore, store],
  );
  const handleReplayPlayPause = useCallback(() => void replayStore.togglePlayPause(), [replayStore]);
  const handleReplayStepBack = useCallback(() => void replayStore.stepBack(1), [replayStore]);
  const handleReplayStepFwd = useCallback(() => void replayStore.stepForward(1), [replayStore]);
  const handleReplayNextDay = useCallback(() => void replayStore.nextDayOpen(), [replayStore]);
  const handleReplaySeekUtc = useCallback((utcIso: string) => void replayStore.seek(utcIso), [replayStore]);
  const handleReplaySpeed = useCallback(
    (speed: number, mode: 'bars_per_sec' | 'timeframe_per_sec') =>
      void replayStore.setSpeed(speed, mode),
    [replayStore],
  );
  const handleReplayStepUnit = useCallback(
    (unit: 'native' | 'timeframe') => void replayStore.setStepUnit(unit),
    [replayStore],
  );
  const handleReplayAutoFollow = useCallback(
    () => replayStore.setAutoFollow(!replayStore.getState().autoFollow),
    [replayStore],
  );
  const handleReplayToggleShortcuts = useCallback(
    () => replayStore.setShortcutsOpen(!replayStore.getState().shortcutsOpen),
    [replayStore],
  );
  const handleReplayExit = useCallback(() => {
    setReplayPanelOpen(false);
    void replayStore.exitReplay();
  }, [replayStore, setReplayPanelOpen]);

  const handleSwitchHonestySuggestedTfCb = useCallback(() => {
    const snap = store.getState();
    const targetTf = snap.bannerNotice?.suggestedTimeframe;
    if (!targetTf) return;
    const curRange = snap.visibleRangeSec;
    const targetCenter =
      resolveActiveJumpCenterSec() ??
      (curRange ? Math.floor((curRange.from + curRange.to) / 2) : null);
    handleSelectTimeframe(targetTf, targetCenter);
  }, [handleSelectTimeframe, resolveActiveJumpCenterSec, store]);

  const toastItems = useMemo<ToastItem[]>(() => {
    const items: ToastItem[] = [];
    if (state.bannerNotice) {
      const bannerNotice = state.bannerNotice;
      const targetTf = bannerNotice.suggestedTimeframe;
      items.push({
        id: `honesty-${bannerNotice.title}`,
        dedupeKey: `honesty::${bannerNotice.title}::${bannerNotice.detail}`,
        severity: bannerNotice.severity,
        title: bannerNotice.title,
        detail: bannerNotice.detail,
        actionLabel: targetTf ? `Switch to ${targetTf}` : undefined,
        onDismiss: () => store.dismissBannerNotice(),
        autoDismissMs: 5500,
      });
    }
    if (replay.notice) {
      const rNotice = replay.notice;
      items.push({
        id: `replay-${rNotice.id}`,
        dedupeKey: `replay::${rNotice.title}::${rNotice.detail}`,
        severity: rNotice.severity,
        title: rNotice.title,
        detail: rNotice.detail,
        onDismiss: () => replayStore.dismissNotice(),
        autoDismissMs: 4500,
      });
    }
    for (const tNotice of trading.notices) {
      items.push({
        id: tNotice.id,
        dedupeKey: tNotice.dedupeKey,
        severity: tNotice.severity,
        title: tNotice.title,
        detail: tNotice.detail,
        onDismiss: () => tradingStore.dismissNotice(tNotice.dedupeKey),
        autoDismissMs: tNotice.autoDismissMs ?? 4500,
      });
    }
    for (const sToast of pendingSessionToasts) {
      items.push({
        id: sToast.id,
        dedupeKey: `sess::${sToast.severity}::${sToast.title}::${sToast.detail}`,
        severity: sToast.severity,
        title: sToast.title,
        detail: sToast.detail,
        onDismiss: () => onDismissPendingToast?.(sToast.id),
        autoDismissMs: 5000,
      });
    }
    for (const aNotice of alertState.notices) {
      items.push({
        id: aNotice.id,
        dedupeKey: aNotice.dedupeKey,
        severity: 'info',
        title: aNotice.title,
        detail: aNotice.detail,
        actionLabel: 'Alerts',
        onAction: () => alertStore.openModal('log'),
        onDismiss: () => alertStore.dismissNotice(aNotice.id),
        autoDismissMs: aNotice.autoDismissMs ?? 7000,
      });
    }
    return items;
  }, [
    state.bannerNotice,
    replay.notice,
    trading.notices,
    pendingSessionToasts,
    alertState.notices,
    store,
    replayStore,
    tradingStore,
    alertStore,
    onDismissPendingToast,
  ]);

  const effectiveToasts =
    state.bannerNotice?.suggestedTimeframe &&
    toastItems.length > 0 &&
    toastItems[0]?.id.startsWith('honesty-')
      ? [
          { ...toastItems[0], onAction: handleSwitchHonestySuggestedTfCb },
          ...toastItems.slice(1),
        ]
      : toastItems;

  const chartPointerHandlersRef = useRef({
    pickStartMode: replay.pickStartMode,
    chartDrawing,
    tryStartAlertDrag,
    drawingStore,
    alertHoveredCursor,
    alertRulesLength: alertState.rules.length,
    resolveAlertHitAtEvent,
    chartTrading,
    alertStore,
    handleQuickCreateAlert,
    activeSymbol: state.activeSymbol,
    activeTimeframe: state.activeTimeframe,
    activeSession,
  });
  useLayoutEffect(() => {
    pageLiveRef.current = {
      activeSession,
      sessionReadOnly,
      watchlistOpen,
      watchlistFavorites,
      jumpDateInput,
      jumpTimeInput,
      displayTimezone,
      dailyCandleAnchor,
      tradingSettings,
      tradePanelOpen,
      digits,
      drawingTickSize,
      onToggleTradePanel,
      onChangeAnchor,
      onUpdateTradingSettings,
      onReturnToDashboard,
      onOpenSessionResults,
      onSessionUpdated,
    };
    chartPointerHandlersRef.current = {
      pickStartMode: replay.pickStartMode,
      chartDrawing,
      tryStartAlertDrag,
      drawingStore,
      alertHoveredCursor,
      alertRulesLength: alertState.rules.length,
      resolveAlertHitAtEvent,
      chartTrading,
      alertStore,
      handleQuickCreateAlert,
      activeSymbol: state.activeSymbol,
      activeTimeframe: state.activeTimeframe,
      activeSession,
    };
  });

  const handleEndSessionClickCb = useCallback(() => setEndConfirmOpen(true), []);
  const handleViewResultsClickCb = useCallback(() => {
    const live = pageLiveRef.current;
    if (!live?.activeSession) return;
    if (live.onOpenSessionResults) {
      live.onOpenSessionResults(live.activeSession.id);
    } else if (live.activeSession.summary) {
      setSessionResults({
        session: live.activeSession,
        summary: live.activeSession.summary,
      });
    }
  }, []);
  const hasResultsAction = Boolean(onOpenSessionResults || activeSession?.summary);

  const handleQuickCreateAlertCb = useCallback((priceStr: string) => {
    void chartPointerHandlersRef.current.handleQuickCreateAlert(priceStr);
  }, []);

  const handleChartPointerDownCb = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const h = chartPointerHandlersRef.current;
    if (!h.pickStartMode) {
      const rect = paneRef.current?.getPlotRect();
      const mainH = paneRef.current?.getMainPaneHeight();
      if (rect && mainH !== null && mainH !== undefined && e.clientY - rect.top > mainH) {
        return;
      }
    }
    if (h.chartDrawing.handlePointerDownChart(e)) return;
    if (h.tryStartAlertDrag(e)) return;
    h.chartTrading.handlePointerDownChart(e);
  }, []);

  const handleChartPointerMoveCb = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const h = chartPointerHandlersRef.current;
    h.chartDrawing.handlePointerMoveChart(e);
    if (e.buttons !== 0 || h.chartDrawing.isDragging()) {
      if (h.alertHoveredCursor !== null && !alertDragCleanupRef.current) {
        paneRef.current?.setHoveredAlertDelete(null);
        setAlertHoveredCursor(null);
      }
      return;
    }
    const drawingSnap = h.drawingStore.getSnapshot();
    if (drawingSnap.activeTool === 'cursor' && !drawingSnap.draft) {
      if (!alertDragCleanupRef.current && h.alertRulesLength > 0) {
        const hitInfo = h.resolveAlertHitAtEvent(e);
        paneRef.current?.setHoveredAlertDelete(
          hitInfo?.hit.action === 'delete' ? hitInfo.hit.ruleId : null,
        );
        setAlertHoveredCursor(
          hitInfo
            ? hitInfo.hit.action === 'delete' || !hitInfo.hit.draggable
              ? 'pointer'
              : 'ns-resize'
            : null,
        );
      }
      h.chartTrading.handlePointerMoveChart(e);
    } else if (h.alertHoveredCursor !== null && !alertDragCleanupRef.current) {
      paneRef.current?.setHoveredAlertDelete(null);
      setAlertHoveredCursor(null);
    }
  }, []);

  const handleChartPointerLeaveCb = useCallback(() => {
    const h = chartPointerHandlersRef.current;
    h.chartDrawing.handlePointerLeaveChart();
    h.chartTrading.handlePointerLeaveChart();
    if (!alertDragCleanupRef.current) {
      paneRef.current?.setHoveredAlertDelete(null);
      setAlertHoveredCursor(null);
    }
  }, []);

  const handleChartDoubleClickCb = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const h = chartPointerHandlersRef.current;
    if (h.drawingStore.getSnapshot().activeTool === 'cursor' && !h.pickStartMode) {
      const hitInfo = h.resolveAlertHitAtEvent(e);
      if (hitInfo) {
        if (hitInfo.hit.action === 'delete') return;
        h.alertStore.openEditRule(hitInfo.hit.ruleId);
        return;
      }
    }
    h.chartDrawing.handleDoubleClickChart(e);
  }, []);

  const handlePickReplayStartCb = useCallback(
    (epochSec: number) => {
      const h = chartPointerHandlersRef.current;
      if (!h.activeSymbol) return;
      let targetIso = new Date(epochSec * 1000).toISOString().replace('.000Z', 'Z');
      if (h.activeSession) {
        replayStore.setPickStartMode(false);
        const startMs = Date.parse(h.activeSession.date_range_start_utc);
        const endMs = Date.parse(h.activeSession.date_range_end_utc);
        const targetMs = epochSec * 1000;
        if (Number.isFinite(startMs) && targetMs < startMs) {
          targetIso = h.activeSession.date_range_start_utc;
        } else if (Number.isFinite(endMs) && targetMs > endMs) {
          targetIso = h.activeSession.date_range_end_utc;
        }
        void replayStore.seek(targetIso);
        return;
      }
      void replayStore.startReplay({
        symbol: h.activeSymbol,
        startUtc: targetIso,
        viewedTimeframe: h.activeTimeframe,
      });
    },
    [replayStore],
  );

  const handleGetIndReadoutValuesAtTimeCb = useCallback(
    (id: string, t: number | null) => indicatorStore.getReadoutValuesAtTime(id, t),
    [indicatorStore],
  );

  const activeWatchlistItem = useMemo(
    () => watchlistItems.find((item) => item.symbol === state.activeSymbol) ?? null,
    [watchlistItems, state.activeSymbol],
  );
  const activeIsSynthetic = isSyntheticSymbolLabel(state.activeSymbol, {
    isSynthetic: activeWatchlistItem?.is_synthetic,
    displayName: activeWatchlistItem?.display_name ?? activeInstrument?.display_name,
  });

  return (
    <div className="chart-page">
      {activeSession && (
        <SessionHeader
          session={activeSession}
          account={sessionAccount}
          readOnly={sessionReadOnly}
          progressPercent={sessionProgressPercent}
          saveStatus={saveStatus}
          savedAtUtc={savedAtUtc}
          displayTimezone={displayTimezone}
          busyAction={sessionBusy}
          onSaveNow={handleSaveSessionNow}
          onRename={handleRenameSession}
          onEndSessionClick={handleEndSessionClickCb}
          onViewResultsClick={hasResultsAction ? handleViewResultsClickCb : undefined}
          onBackToDashboard={handleBackToDashboard}
        />
      )}

      <ChartToolbar
        symbols={state.symbols}
        activeSymbol={state.activeSymbol}
        activeTimeframe={state.activeTimeframe}
        pinnedTimeframes={pinnedTimeframes}
        coverageByTf={coverageByTf}
        visibleRangeSec={state.visibleRangeSec}
        getTimeframeWindowStatus={getTimeframeWindowStatus}
        dailyCandleAnchor={dailyCandleAnchor}
        savingAnchor={savingAnchor}
        displayTimezone={displayTimezone}
        uiTheme={uiTheme}
        scaleMode={state.scaleMode}
        autoScale={state.autoScale}
        invertScale={state.invertScale}
        hasFirstBar={Boolean(state.symbolRange?.first_bar_utc)}
        symbolLocked={Boolean(activeSession)}
        watchlistOpen={watchlistOpen}
        onToggleWatchlist={handleToggleWatchlist}
        replayActive={replay.active}
        replayPanelOpen={replayPanelOpen}
        replayAvailableTimeframes={replay.availableTimeframes}
        replayNativeRes={replay.replayState?.native_resolution_at_cursor}
        getReplayCursorUtc={handleGetReplayCursorUtc}
        jumpDateInput={jumpDateInput}
        jumpTimeInput={jumpTimeInput}
        calendarIsoValue={calendarIsoValue}
        dateError={dateError}
        onSelectSymbol={handleSelectSymbol}
        onSelectTimeframe={handleToolbarSelectTimeframe}
        onTogglePinTimeframe={handleToolbarTogglePin}
        onToggleReplay={handleToolbarToggleReplay}
        onChangeJumpDateText={handleDateTextChange}
        onChangeJumpTimeText={handleToolbarChangeTimeText}
        onCalendarPick={handleCalendarPick}
        onSubmitJumpToDate={handleJumpToDate}
        onJumpFirst={handleJumpFirst}
        onJumpLast={handleJumpLast}
        onResetView={handleResetChartView}
        onChangeAnchor={handleAnchorChange}
        onToggleAutoScale={handleAutoScaleToggle}
        onChangeScaleMode={handleScaleModeChange}
        onToggleInvert={handleInvertToggle}
        onToggleTheme={onToggleTheme}
        onChangeDisplayTimezone={handleToolbarDisplayTz}
        onToggleUtc={handleToolbarToggleUtc}
        indicatorCount={indicators.instances.length}
        indicatorsOpen={indicators.pickerOpen}
        onOpenIndicators={handleToolbarOpenIndicators}
        alertCount={alertState.rules.length}
        alertUnreadCount={alertState.unacknowledgedCount}
        alertsOpen={alertState.modalOpen}
        onOpenAlerts={handleToolbarOpenAlerts}
        tradingSettings={tradingSettings}
        tradingActive={trading.attached && trading.mode !== 'no_session'}
        onUpdateTradingSettings={onUpdateTradingSettings}
        chartTemplates={chartTemplates}
        activeTemplateId={state.activeTemplateId}
        activeTemplateName={state.activeTemplateName}
        chartTemplateBusy={chartTemplateBusy}
        chartTemplateReadOnly={sessionReadOnly}
        chartColors={state.chartColors}
        chartLegend={state.chartLegend}
        onSaveChartTemplate={handleSaveChartTemplate}
        onApplyChartTemplate={handleApplyChartTemplate}
        onRenameChartTemplate={handleRenameChartTemplate}
        onSetDefaultChartTemplate={handleSetDefaultChartTemplate}
        onDeleteChartTemplate={handleDeleteChartTemplate}
        onUpdateChartColors={handleUpdateChartColors}
        onUpdateChartLegend={handleUpdateChartLegend}
      />

      {state.error && (
        <div className="banner banner-error" role="alert">
          <div className="banner-body">{state.error}</div>
          <button
            type="button"
            className="btn btn-compact btn-nowrap"
            onClick={() => {
              if (apiClient && state.activeSymbol) {
                void store.loadSymbolAndTimeframe({
                  apiClient,
                  symbol: state.activeSymbol,
                  timeframe: state.activeTimeframe,
                  anchor: dailyCandleAnchor,
                  replayId: replay.replayState?.replay_id ?? undefined,
                });
              }
            }}
          >
            Retry
          </button>
        </div>
      )}

      <div className="chart-workspace-body">
        <LiveLeftToolRail
          drawingStore={drawingStore}
          activePlanningTool={chartTrading.activePlanningTool}
          canUsePlanningTool={canUsePlanningTool}
          planningDisabledReason={planningDisabledReason}
          onSelectPlanningTool={handleSelectPlanningTool}
          onRequestDeleteAll={handleRequestDeleteAll}
          favoriteTools={favoriteTools}
          favoritesBarVisible={favoritesBarVisible}
          externalStarPickerSignal={starPickerSignal}
          onToggleFavoriteTool={handleToggleFavoriteTool}
          onToggleFavoritesBarVisible={handleToggleFavoritesBarVisible}
        />

        <WatchlistPanel
          open={watchlistOpen}
          items={effectiveWatchlistItems}
          favorites={watchlistFavorites}
          activeSymbol={state.activeSymbol}
          symbolLocked={Boolean(activeSession)}
          loading={watchlistLoading}
          error={watchlistError}
          displayTimezone={displayTimezone}
          onSelectSymbol={handleSelectSymbol}
          onToggleFavorite={handleWatchlistToggleFavCb}
          onRetry={handleWatchlistRetryCb}
          onClose={handleWatchlistCloseCb}
        />

        <div className="chart-main-column">
          <div
            className="chart-stage"
            ref={chartStageRef}
            data-chart-loading={state.loadingInitial ? 'true' : 'false'}
          >
            <LiveOhlcLegend
              chartStore={store}
              symbol={state.activeSymbol}
              timeframe={state.activeTimeframe}
              digits={digits}
              fallbackBar={displayBar}
              loading={state.loadingInitial}
              visible={state.chartLegend.show_ohlc_legend ?? true}
              isSynthetic={activeIsSynthetic}
              displayTimezone={displayTimezone}
              anchor={state.anchor}
              coverage={state.coverage}
              symbolRange={state.symbolRange}
              onJumpToResolution={handleJumpToResCb}
            />

            <div className="chart-buysell-slot" data-slot="buy-sell-overlay">
              <QuickTradeOverlay
                trading={trading}
                tradingSettings={tradingSettings}
                lotValue={chartTrading.syncedLot}
                submitting={chartTrading.orderSubmitting}
                onChangeLot={chartTrading.onChangeSyncedLot}
                onTriggerQuickSide={chartTrading.onTriggerQuickSide}
              />
            </div>

            <LiveDrawingFloatingToolbar
              drawingStore={drawingStore}
              timeframe={state.activeTimeframe}
              tickSize={drawingTickSize}
              digits={digits}
              onSavedToolDefaultToast={handleSavedToolDefaultToast}
              onOpenTextModal={openTextEditorForDrawing}
            />

            <LiveFavoriteToolsToolbar
              drawingStore={drawingStore}
              favoriteIds={favoriteTools}
              visible={favoritesBarVisible}
              initialPos={favoritesBarInitialPos}
              onSavePos={saveFavoritesBarPos}
              onOpenCustomizer={handleOpenStarPicker}
              activePlanningTool={chartTrading.activePlanningTool}
              canUsePlanningTool={canUsePlanningTool}
              planningDisabledReason={planningDisabledReason}
              onSelectPlanningTool={handleSelectPlanningTool}
            />

            <ErrorBoundary>
              <ChartPane
                ref={paneRef}
                feed={state.feed}
                bars={state.bars}
                hasMoreLeft={state.hasMoreLeft}
                loadingInitial={state.loadingInitial}
                loadingMore={state.loadingMore}
                viewportCommand={state.viewportCommand}
                digits={digits}
                timeframeSeconds={timeframeToSeconds(state.activeTimeframe)}
                displayTimezone={displayTimezone}
                theme={uiTheme}
                customColors={state.chartColors}
                scaleMode={state.scaleMode}
                autoScale={state.autoScale}
                invertScale={state.invertScale}
                onCrosshairBar={handleCrosshairBar}
                onNeedOlderHistory={handleNeedOlder}
                onLiveBar={handleLiveBar}
                onVisibleTimeRangeChange={handleVisibleRangeChange}
                replayActive={replay.active}
                pickReplayStartMode={replay.pickStartMode}
                autoFollow={replay.autoFollow}
                cursorOverride={alertHoveredCursor ?? chartTrading.hoveredCursor}
                indicatorHasAuthoritativeConfig={indicators.hasAuthoritativeConfig}
                allowLegacyVolumeFallback={indicators.legacyFallbackMode}
                indicatorSeries={orderedIndicatorSeries}
                onIndicatorPaneLayoutsChange={setIndicatorPaneLayouts}
                quickAlertEnabled={Boolean(
                  !sessionReadOnly &&
                    !replay.pickStartMode &&
                    !chartTrading.activePlanningTool &&
                    !alertHoveredCursor &&
                    !chartTrading.hoveredCursor,
                )}
                canShowQuickAlert={canShowQuickAlert}
                quickAlertTickSize={drawingTickSize}
                onQuickCreateAlert={handleQuickCreateAlertCb}
                onPointerDownChart={handleChartPointerDownCb}
                onPointerMoveChart={handleChartPointerMoveCb}
                onPointerLeaveChart={handleChartPointerLeaveCb}
                onDoubleClickChart={handleChartDoubleClickCb}
                onContextMenuChart={chartTrading.handleContextMenuChart}
                overlayChildren={
                  <>
                    <LiveIndicatorLegendOverlay
                      chartStore={store}
                      indicatorStore={indicatorStore}
                      instances={indicators.instances}
                      seriesById={indicators.seriesById}
                      paneLayouts={indicatorPaneLayouts}
                      getReadoutValuesAtTime={handleGetIndReadoutValuesAtTimeCb}
                      readOnly={indicators.readOnly}
                      visible={state.chartLegend.show_indicator_legend ?? true}
                      hasQuickTradeOverlay={trading.attached && trading.mode !== 'no_session'}
                      onToggleVisible={handleToggleIndVisCb}
                      onOpenSettings={handleOpenIndSettingsCb}
                      onRemoveIndicator={handleRemoveIndCb}
                    />
                    {chartTrading.contextMenu.open && (
                      <LiveChartOrderContextMenu
                        drawingStore={drawingStore}
                        drawingsReadOnly={sessionReadOnly}
                        open={chartTrading.contextMenu.open}
                        x={chartTrading.contextMenu.x}
                        y={chartTrading.contextMenu.y}
                        symbol={trading.symbol || state.activeSymbol}
                        priceLabel={chartTrading.contextMenu.priceStr}
                        actions={chartTrading.contextMenu.actions}
                        onSelectAction={chartTrading.onSelectContextMenuAction}
                        onSelectAlert={chartTrading.onSelectContextMenuAlert}
                        onResetView={handleResetChartView}
                        onCopyPrice={handleCopyContextPrice}
                        onOpenOrderTicketAtPrice={handleOpenOrderTicketAtPrice}
                        canPlaceOrderTicket={trading.attached && trading.mode === 'active'}
                        chartTemplates={chartTemplates}
                        activeTemplateId={state.activeTemplateId}
                        templatesReadOnly={sessionReadOnly}
                        onApplyChartTemplate={handleApplyChartTemplate}
                        onRemoveAllDrawings={handleRequestDeleteAll}
                        indicatorCount={indicators.instances.length}
                        indicatorsReadOnly={indicators.readOnly}
                        onRemoveAllIndicators={handleRemoveAllIndCb}
                        onOpenSettings={onOpenSettings}
                        onClose={chartTrading.onCloseContextMenu}
                      />
                    )}

                    {chartTrading.dragBadge && (
                      <div
                        className={`chart-drag-badge ${
                          !chartTrading.dragBadge.valid && !chartTrading.dragBadge.outOfBounds
                            ? 'is-invalid'
                            : ''
                        } ${chartTrading.dragBadge.outOfBounds ? 'is-cancel' : ''}`}
                        data-testid="chart-drag-badge"
                        style={{
                          left: `${Math.max(12, chartTrading.dragBadge.x + 14)}px`,
                          top: `${Math.max(12, chartTrading.dragBadge.y - 34)}px`,
                        }}
                      >
                        <strong className="tabular">{chartTrading.dragBadge.text}</strong>
                        {chartTrading.dragBadge.outOfBounds ? (
                          <span>Outside chart — drop cancels</span>
                        ) : !chartTrading.dragBadge.valid ? (
                          <span>
                            {chartTrading.dragBadge.rejectionReason ?? 'Invalid level'}
                          </span>
                        ) : (
                          <span>
                            {[
                              chartTrading.dragBadge.pipsText,
                              chartTrading.dragBadge.pnlText,
                              chartTrading.dragBadge.rrText,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'Snap to tick'}
                          </span>
                        )}
                      </div>
                    )}

                    {chartTrading.hoveredMarker && !chartTrading.dragBadge && (
                      <div
                        className="chart-marker-tooltip"
                        data-testid="chart-marker-tooltip"
                        style={{
                          left: `${Math.max(8, chartTrading.hoveredMarker.x + 12)}px`,
                          top: `${Math.max(8, chartTrading.hoveredMarker.y - 44)}px`,
                        }}
                      >
                        <div className="chart-marker-tip-title">
                          <span>{chartTrading.hoveredMarker.marker.label}</span>
                          <span className="tabular">
                            {chartTrading.hoveredMarker.marker.subLabel}
                          </span>
                        </div>
                        <div className="chart-marker-tip-meta">
                          <span>
                            {formatReplayClockDisplay(
                              chartTrading.hoveredMarker.marker.exactTimeUtc,
                              displayTimezone,
                            )}
                          </span>
                          {chartTrading.hoveredMarker.marker.pipsStr && (
                            <span className="tabular">
                              {chartTrading.hoveredMarker.marker.pipsStr}
                            </span>
                          )}
                          {chartTrading.hoveredMarker.marker.rMultipleStr && (
                            <span className="tabular">
                              {chartTrading.hoveredMarker.marker.rMultipleStr}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {chartTrading.positionTool && chartTrading.toolScreenRect && (
                      <div
                        className={`position-tool-bar ${
                          !chartTrading.positionTool.valid ? 'is-invalid' : ''
                        }`}
                        data-testid="position-tool-bar"
                        style={{
                          left: `${Math.max(10, chartTrading.toolScreenRect.x1)}px`,
                          top: `${Math.max(
                            44,
                            Math.min(
                              chartTrading.toolScreenRect.plotHeight - 46,
                              Math.min(
                                chartTrading.toolScreenRect.entryY,
                                chartTrading.toolScreenRect.slY,
                                chartTrading.toolScreenRect.tpY,
                              ) - 46,
                            ),
                          )}px`,
                        }}
                      >
                        <span className="position-tool-pill">
                          {chartTrading.positionTool.side === 'buy' ? 'LONG' : 'SHORT'}{' '}
                          <strong className="tabular">
                            {chartTrading.positionTool.suggestedVolume}
                          </strong>{' '}
                          lots
                        </span>
                        <label className="position-tool-risk">
                          <span>Risk %</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            className="position-tool-risk-input tabular"
                            value={chartTrading.toolRiskPct}
                            onChange={(e) => chartTrading.onChangeToolRiskPct(e.target.value)}
                            aria-label="Position planning risk percent"
                          />
                        </label>
                        <span className="position-tool-stat tabular">
                          RR {chartTrading.positionTool.rrRatio ?? '—'}
                        </span>
                        {!chartTrading.positionTool.valid && (
                          <span className="position-tool-error">
                            {chartTrading.positionTool.rejectionReason ?? 'Invalid setup'}
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn btn-compact btn-primary"
                          data-testid="position-tool-place-btn"
                          disabled={
                            !chartTrading.positionTool.valid ||
                            chartTrading.toolBusy ||
                            chartTrading.orderSubmitting
                          }
                          onClick={chartTrading.onPlacePositionToolOrder}
                        >
                          Place Order
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact"
                          data-testid="position-tool-clear-btn"
                          onClick={chartTrading.onClearPositionTool}
                          aria-label="Cancel position planning tool"
                        >
                          ×
                        </button>
                      </div>
                    )}
                  </>
                }
                onPickReplayStart={handlePickReplayStartCb}
              />
            </ErrorBoundary>

            {showEmptyStateHints &&
              !activeSession &&
              !state.loadingInitial &&
              state.symbols.length === 0 && (
                <div className="chart-empty-hint-overlay" data-testid="chart-no-data-hint">
                  <div className="chart-empty-hint-card">
                    <h3>Welcome to KandelaDesk</h3>
                    <p className="muted-copy">
                      No historical instruments are imported yet. Import your own CSV or Parquet bars
                      to explore candles, draw setups, and run backtest sessions.
                    </p>
                    <div className="actions-row" style={{ justifyContent: 'center' }}>
                      {onOpenData && (
                        <button type="button" className="btn btn-primary btn-sm" onClick={onOpenData}>
                          Open Data Library
                        </button>
                      )}
                      {onLaunchTour && (
                        <button type="button" className="btn btn-sm" onClick={onLaunchTour}>
                          Launch Guided Tour
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

            <ToastContainer toasts={effectiveToasts} />
          </div>

          {replayPanelOpen && (
            <ErrorBoundary>
              <ReplayControlsBar
                symbol={state.activeSymbol}
                viewedTimeframe={state.activeTimeframe}
                displayTimezone={displayTimezone}
                replay={replayControlsSnapshot}
                replayStore={replayStore}
                sessionActive={Boolean(activeSession)}
                sessionReadOnly={sessionReadOnly}
                onEnterPickMode={handleReplayEnterPick}
                onCancelPickMode={handleReplayCancelPick}
                onResumeLast={handleReplayResumeLast}
                onStartAtUtc={handleReplayStartAtUtc}
                onPlayPause={handleReplayPlayPause}
                onStepBack={handleReplayStepBack}
                onStepForward={handleReplayStepFwd}
                onNextDay={handleReplayNextDay}
                onSeekUtc={handleReplaySeekUtc}
                onChangeSpeed={handleReplaySpeed}
                onChangeStepUnit={handleReplayStepUnit}
                onToggleAutoFollow={handleReplayAutoFollow}
                onToggleShortcuts={handleReplayToggleShortcuts}
                onExitReplay={handleReplayExit}
              />
            </ErrorBoundary>
          )}

          <LiveBottomDock
            drawingStore={drawingStore}
            open={bottomDockOpen}
            height={bottomDockHeight}
            activeTab={bottomDockTab}
            apiClient={apiClient}
            bridge={bridge}
            trading={trading}
            displayTimezone={displayTimezone}
            columnWidths={columnWidths}
            historyVisibleColumns={historyVisibleColumns}
            onSelectTab={handleDockSelectTab}
            onClose={handleDockClose}
            onResizeHeight={handleDockResize}
            onResizeColumn={handleDockResizeCol}
            onChangeVisibleColumns={handleDockVisCols}
            onSelectPosition={handleTradeSelectPos}
            onChangeHistoryQuery={handleTradeHistoryQuery}
            onMutationState={handleTradeMutationState}
            onActionError={handleTradeActionError}
            drawingDigits={digits}
            tradingSettings={tradingSettings}
            onUpdateTradingSettings={onUpdateTradingSettings}
            onRequestDeleteAllDrawings={handleRequestDeleteAll}
            alerts={alertState}
            onCreateAlert={handleAlertCreateModal}
            onEditAlertRule={handleAlertEditRule}
            onSelectAlertRule={handleAlertSelectRule}
            onToggleAlertRule={handleAlertToggleRule}
            onDeleteAlertRule={handleAlertDeleteRule}
            onAckAllAlertEvents={handleAlertAckAll}
            sessionId={activeSession?.id ?? null}
            onOpenTradeJournal={handleOpenTradeJournalCb}
          />
        </div>

        <ErrorBoundary>
          <TradePanel
            ref={tradePanelRef}
            open={tradePanelOpen}
            width={tradePanelWidth}
            apiClient={apiClient}
            trading={trading}
            tradingSettings={tradingSettings}
            displayTimezone={displayTimezone}
            onToggleOpen={handleTradePanelToggle}
            onResizeWidth={handleTradePanelResize}
            onGoToDashboard={onReturnToDashboard}
            onViewAllPositions={handleTradeViewAllPos}
            onUpdateTicketPrefs={handleTradeUpdatePrefs}
            onUpdateTradingSettings={handleTradeUpdateSettings}
            onMutationState={handleTradeMutationState}
            onActionError={handleTradeActionError}
            onSelectPosition={handleTradeSelectPos}
            onOpenSettings={onOpenSettings}
            onDraftOverlayChange={setDraftOrder}
            onLotSyncedChange={chartTrading.onChangeSyncedLot}
          />
        </ErrorBoundary>
      </div>

      {showEndOfRangeDialog && activeSession && (
        <EndOfRangeDialog
          sessionName={activeSession.name}
          openTradesCount={endOfRangeOpenCount ?? openPositionsCount}
          account={sessionAccount}
          historyTotals={trading.historyTotals}
          busy={sessionBusy}
          onStepBack={() => {
            setEndOfRangeOpenCount(null);
            void replayStore.stepBack(1);
          }}
          onFinishSession={async (closeOpenPositions) => {
            await handleFinalizeSession({
              closeOpenPositions,
              cancelPendingOrders: true,
              endReason: 'end_of_data',
            });
          }}
        />
      )}

      {endConfirmOpen && activeSession && (
        <EndSessionConfirmModal
          sessionName={activeSession.name}
          openPositionsCount={openPositionsCount}
          pendingOrdersCount={pendingOrdersCount}
          account={sessionAccount}
          historyTotals={trading.historyTotals}
          busy={sessionBusy}
          onClose={() => setEndConfirmOpen(false)}
          onConfirm={async ({ closeOpenPositions, cancelPendingOrders }) => {
            await handleFinalizeSession({
              closeOpenPositions,
              cancelPendingOrders,
              endReason: 'manual',
            });
          }}
        />
      )}

      {activeSession &&
        trading.challengeResultModal &&
        !endConfirmOpen &&
        !sessionResults && (
          <ChallengeResultModal
            sessionName={activeSession.name}
            status={trading.challengeResultModal.status}
            reason={trading.challengeResultModal.reason}
            account={sessionAccount}
            historyTotals={trading.historyTotals}
            onDismiss={() => tradingStore.dismissChallengeResultModal()}
            onEndSession={() => {
              tradingStore.dismissChallengeResultModal();
              setEndConfirmOpen(true);
            }}
          />
        )}

      {bulkHotkeyModal && (
        <BulkConfirmModal
          request={bulkHotkeyModal}
          busy={bulkHotkeyBusy}
          onCancel={() => setBulkHotkeyModal(null)}
        />
      )}

      {chartTrading.closePosConfirm && (
        <BulkConfirmModal
          request={{
            title: 'Confirm Close Position',
            message: `Close ${chartTrading.closePosConfirm.side.toUpperCase()} ${chartTrading.closePosConfirm.volume} ${chartTrading.closePosConfirm.symbol} (${chartTrading.closePosConfirm.id}) at market price?`,
            confirmLabel: 'Close Position',
            danger: true,
            onConfirm: async () => {
              await chartTrading.onConfirmClosePosition();
            },
          }}
          busy={chartTrading.closingBusy}
          onCancel={chartTrading.onCancelClosePosition}
        />
      )}

      {chartTrading.confirmOrderModal && (
        <OrderConfirmModal
          order={chartTrading.confirmOrderModal}
          digits={digits}
          lotStep={trading.quote?.lot_step ?? '0.01'}
          currency={trading.account?.currency ?? 'USD'}
          submitting={chartTrading.orderSubmitting}
          onConfirm={chartTrading.onConfirmOrder}
          onCancel={chartTrading.onCancelConfirmOrder}
        />
      )}

      {sessionResults && (
        <SessionResultsModal
          session={sessionResults.session}
          summary={sessionResults.summary}
          onClose={() => setSessionResults(null)}
          onViewReadOnly={() => setSessionResults(null)}
          onDuplicate={() => {
            setDuplicateError(null);
            setDuplicateOpen(true);
          }}
          onBackToDashboard={() => {
            setSessionResults(null);
            void handleBackToDashboard();
          }}
        />
      )}

      {journalModal && activeSession && apiClient && (
        <TradeJournalDrawer
          sessionId={activeSession.id}
          positionId={journalModal.positionId}
          trade={journalModal.trade}
          currency={sessionAccount?.currency ?? 'USD'}
          displayTimezone={displayTimezone}
          initialEntry={journalModal.entry}
          mistakesChecklist={journalAnalyticsCfg.mistakes_checklist ?? []}
          suggestions={journalSuggestions}
          apiClient={apiClient}
          bridge={bridge}
          onCaptureChartRect={captureChartStageRect}
          hiddenForCapture={journalHideForCapture}
          onSaved={(saved) =>
            setJournalModal((prev) => (prev ? { ...prev, entry: saved } : null))
          }
          onDeleted={() => setJournalModal(null)}
          onClose={() => setJournalModal(null)}
        />
      )}

      {deleteAllDrawingsConfirmOpen && (
        <LiveDeleteAllDrawingsConfirm
          drawingStore={drawingStore}
          scopeLabel={
            activeSession ? `session "${activeSession.name}"` : `${state.activeSymbol} Explorer`
          }
          onCancel={() => setDeleteAllDrawingsConfirmOpen(false)}
        />
      )}

      {textModalTarget && (
        <div
          className="drawing-text-popover-backdrop"
          role="dialog"
          aria-modal="false"
          aria-label="Edit Drawing Text"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              setTextModalTarget(null);
            }
          }}
        >
          <form
            className="drawing-text-popover-card"
            onSubmit={(e) => {
              e.preventDefault();
              drawingStore.selectOnly(textModalTarget.id);
              drawingStore.updateSelectedProps({ text: textModalValue || 'Note' });
              setTextModalTarget(null);
            }}
          >
            <textarea
              className="text-input drawing-text-editor"
              aria-label="Annotation text content"
              placeholder="Write note... (Enter to save, Shift+Enter for new line)"
              rows={3}
              value={textModalValue}
              autoFocus
              onChange={(e) => setTextModalValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setTextModalTarget(null);
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  drawingStore.selectOnly(textModalTarget.id);
                  drawingStore.updateSelectedProps({ text: textModalValue || 'Note' });
                  setTextModalTarget(null);
                }
              }}
            />
            <div className="drawing-text-popover-actions">
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setTextModalTarget(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-compact btn-primary"
                data-testid="drawing-text-save-btn"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {duplicateOpen && activeSession && apiClient && (
        <DuplicateSessionModal
          session={activeSession}
          displayTimezone={displayTimezone}
          busy={sessionBusy}
          error={duplicateError}
          onClose={() => setDuplicateOpen(false)}
          onConfirm={async (payload) => {
            setSessionBusy(true);
            setDuplicateError(null);
            try {
              const dup = await apiClient.duplicateSession(activeSession.id, payload);
              setDuplicateOpen(false);
              replayStore.pushNotice(
                'info',
                'Session duplicated',
                `Created "${dup.session.name}" on Dashboard.`,
              );
            } catch (err) {
              setDuplicateError(err instanceof Error ? err.message : 'Failed to duplicate.');
            } finally {
              setSessionBusy(false);
            }
          }}
        />
      )}

      <IndicatorsModal
        open={indicators.pickerOpen}
        symbol={indicators.scope?.symbol ?? state.activeSymbol}
        catalog={indicators.catalog}
        instances={indicators.instances}
        readOnly={indicators.readOnly}
        busy={indicators.busy}
        error={indicators.error}
        onClose={() => indicatorStore.closePicker()}
        onAddIndicator={async (type) => {
          await indicatorStore.addIndicator(type);
        }}
        onToggleVisible={async (id) => {
          await indicatorStore.toggleVisibility(id);
        }}
        onOpenSettings={(id) => {
          indicatorStore.openSettings(id);
        }}
        onRemoveIndicator={async (id) => {
          await indicatorStore.removeIndicator(id);
        }}
      />

      <IndicatorSettingsModal
        instance={settingsTargetInstance}
        definition={settingsTargetDefinition}
        readOnly={indicators.readOnly}
        busy={indicators.busy}
        error={indicators.error}
        onClose={() => indicatorStore.closeSettings()}
        onSave={async (id, patch) => {
          await indicatorStore.updateIndicator(id, patch);
        }}
        onResetToDefaults={async (id) => indicatorStore.resetIndicatorToDefaults(id)}
      />

      <AlertsModal
        open={alertState.modalOpen}
        initialTab={alertState.modalTab}
        symbol={alertState.scope?.symbol ?? state.activeSymbol}
        timeframe={state.activeTimeframe}
        digits={digits}
        displayTimezone={displayTimezone}
        lastClosePrice={(() => {
          const lastBar = state.bars[state.bars.length - 1];
          return lastBar ? String(lastBar.close) : null;
        })()}
        rules={alertState.rules}
        events={alertState.events}
        unacknowledgedCount={alertState.unacknowledgedCount}
        indicators={indicators.instances}
        catalog={indicators.catalog}
        editingRuleId={alertState.editingRuleId}
        createDraft={alertState.createDraft}
        tradingSettings={tradingSettings}
        readOnly={alertState.readOnly}
        busy={alertState.busy}
        error={alertState.error}
        onClose={() => alertStore.closeModal()}
        onSelectEditRule={(id) => alertStore.openEditRule(id)}
        onCreateRule={(payload) => alertStore.createRule(payload)}
        onUpdateRule={(id, patch) => alertStore.updateRule(id, patch)}
        onToggleRule={(id) => alertStore.toggleRuleEnabled(id)}
        onDeleteRule={(id) => alertStore.deleteRule(id)}
        onAckAll={(clearAll) => alertStore.acknowledgeAll(clearAll)}
      />
    </div>
  );
}
