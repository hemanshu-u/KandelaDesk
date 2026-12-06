import type {
  AccountStateSchema,
  OrderSchema,
  OrderType,
  PositionSchema,
  RuntimeStatus,
  TimeInForce,
  TradingEventItem,
  TradingHistoryResponse,
  TradingHistoryTotalsSchema,
  TradingQuoteResponse,
  TradingRulesStateSchema,
  TradingSettingsSchema,
  TradingStateResponse,
  WsEnvelope,
  WsTradingEventPayload,
  WsTradingProgressPayload,
  WsTradingRewoundPayload,
  WsTradingStatePayload,
  WsTradingUpdatePayload,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../api/client';
import type { WsConnectionState } from '../api/wsClient';
import { formatReplayClockDisplay } from '../replay/replayDateUtils';
import { compareDecimalStrings, formatMoney, sumDecimalStrings } from './decimalMath';
import { playTradingSound } from './soundEffects';

export type TradingPanelMode =
  | 'no_session'
  | 'active'
  | 'read_only'
  | 'stale'
  | 'faulted'
  | 'locked'
  | 'finished';

export type SlTpInputUnit =
  | 'price'
  | 'pips'
  | 'ticks'
  | 'points'
  | 'money'
  | 'percent_balance';

export type TpInputUnit = SlTpInputUnit | 'rr';

export interface SessionTicketPrefs {
  last_lot?: string;
  risk_mode?: boolean;
  risk_basis?: 'balance' | 'equity';
  risk_unit?: 'percent' | 'money';
  risk_value?: string;
  sl_enabled?: boolean;
  sl_unit?: SlTpInputUnit;
  tp_enabled?: boolean;
  tp_unit?: TpInputUnit;
  order_type?: OrderType;
  time_in_force?: TimeInForce;
}

export interface TradingHistoryQuery {
  symbol?: string;
  outcome?: 'win' | 'loss' | 'breakeven';
  side?: 'buy' | 'sell';
  closeReason?: string;
  sortBy?: string;
  sortDesc?: boolean;
  limit: number;
  offset: number;
}

export interface TradingNotice {
  id: string;
  dedupeKey: string;
  severity: 'info' | 'warn' | 'error';
  title: string;
  detail: string;
  autoDismissMs?: number;
}

export interface ChallengeResultModalState {
  status: 'passed' | 'failed';
  reason: string | null;
}

export interface TradingProgressState {
  processedBars: number;
  totalEstimate: number;
  percent: number;
  cursorUtc: string;
}

export interface TradingStoreState {
  attached: boolean;
  mode: TradingPanelMode;
  sessionId: string | null;
  replayId: string | null;
  runtimeId: string | null;
  symbol: string;
  readOnly: boolean;
  runtimeStatus: RuntimeStatus | null;
  staleReason: string | null;
  faultError: Record<string, string> | null;
  lastRuntimeSeq: number;
  lastReplaySeq: number;
  cursorUtc: string | null;
  replayTimeUtc: string | null;
  account: AccountStateSchema | null;
  rules: TradingRulesStateSchema | null;
  quote: TradingQuoteResponse | null;
  openPositions: PositionSchema[];
  pendingOrders: OrderSchema[];
  closedPositions: PositionSchema[];
  orderHistory: OrderSchema[];
  chartMarkerClosed: PositionSchema[];
  chartMarkerOrders: OrderSchema[];
  chartMarkerRevision: number;
  historyTotals: TradingHistoryTotalsSchema | null;
  totalClosedCount: number;
  totalOrderHistoryCount: number;
  historyQuery: TradingHistoryQuery;
  historyLoading: boolean;
  events: TradingEventItem[];
  progress: TradingProgressState | null;
  loading: boolean;
  resyncing: boolean;
  lastError: { code: string; message: string } | null;
  ticketPrefs: SessionTicketPrefs;
  selectedPositionId: string | null;
  challengeResultModal: ChallengeResultModalState | null;
  notices: TradingNotice[];
  lastStepToPaintMs: number | null;
}

export const DEFAULT_TRADING_SETTINGS: TradingSettingsSchema = {
  one_click_trading: false,
  confirm_order_ticket: true,
  default_lot: '0.01',
  default_trade_panel_open: true,
  default_bottom_dock_open: false,
  sound_on_fill: false,
  sound_on_sl_tp: false,
  sound_on_stop_out: false,
  sound_volume: 0.6,
  alert_sound_enabled: true,
  alert_desktop_enabled: true,
  hotkeys: {
    buy: 'Shift+B',
    sell: 'Shift+S',
    focus_lot: 'Shift+L',
    toggle_panel: 'Shift+T',
    toggle_dock: 'Shift+D',
    close_selected: 'Shift+X',
    close_all: 'Ctrl+Shift+X',
  },
  chart_show_trade_lines: true,
  chart_trade_label_mode: 'both',
  chart_show_trade_markers: true,
  chart_show_pending_markers: false,
  chart_show_total_pnl_chip: false,
};

const RENDER_THROTTLE_MS = 66; // ~15 fps cap during rapid 60 bars/s playback
const HISTORY_REFRESH_COOLDOWN_MS = 320;
const CHART_MARKER_FETCH_DEBOUNCE_MS = 120;
const BURST_WINDOW_MS = 450;

function createInitialHistoryQuery(): TradingHistoryQuery {
  return {
    limit: 200,
    offset: 0,
    sortBy: 'close_time',
    sortDesc: true,
  };
}

function createInitialState(): TradingStoreState {
  return {
    attached: false,
    mode: 'no_session',
    sessionId: null,
    replayId: null,
    runtimeId: null,
    symbol: '',
    readOnly: false,
    runtimeStatus: null,
    staleReason: null,
    faultError: null,
    lastRuntimeSeq: 0,
    lastReplaySeq: 0,
    cursorUtc: null,
    replayTimeUtc: null,
    account: null,
    rules: null,
    quote: null,
    openPositions: [],
    pendingOrders: [],
    closedPositions: [],
    orderHistory: [],
    chartMarkerClosed: [],
    chartMarkerOrders: [],
    chartMarkerRevision: 0,
    historyTotals: null,
    totalClosedCount: 0,
    totalOrderHistoryCount: 0,
    historyQuery: createInitialHistoryQuery(),
    historyLoading: false,
    events: [],
    progress: null,
    loading: false,
    resyncing: false,
    lastError: null,
    ticketPrefs: {},
    selectedPositionId: null,
    challengeResultModal: null,
    notices: [],
    lastStepToPaintMs: null,
  };
}

export function resolveTradingPanelMode(params: {
  attached: boolean;
  readOnly: boolean;
  runtimeStatus: RuntimeStatus | null;
  account: AccountStateSchema | null;
}): TradingPanelMode {
  if (!params.attached) return 'no_session';
  if (params.readOnly) return 'read_only';
  if (params.runtimeStatus === 'stale') return 'stale';
  if (params.runtimeStatus === 'faulted') return 'faulted';
  if (params.runtimeStatus === 'finished') return 'finished';
  if (
    params.account?.risk_locked ||
    params.account?.challenge_status === 'passed' ||
    params.account?.challenge_status === 'failed'
  ) {
    return 'locked';
  }
  return 'active';
}

function isSamePosition(a: PositionSchema, b: PositionSchema): boolean {
  return (
    a.id === b.id &&
    a.volume === b.volume &&
    a.sl === b.sl &&
    a.tp === b.tp &&
    a.current_price === b.current_price &&
    a.floating_pnl === b.floating_pnl &&
    a.floating_pips === b.floating_pips &&
    a.swap === b.swap &&
    a.commission === b.commission &&
    a.r_multiple === b.r_multiple &&
    a.trailing_activated === b.trailing_activated &&
    a.break_even_applied === b.break_even_applied
  );
}

function isSameOrder(a: OrderSchema, b: OrderSchema): boolean {
  return (
    a.id === b.id &&
    a.status === b.status &&
    a.volume === b.volume &&
    a.price === b.price &&
    a.stop_price === b.stop_price &&
    a.limit_price === b.limit_price &&
    a.sl === b.sl &&
    a.tp === b.tp &&
    a.oco_group_id === b.oco_group_id &&
    a.expire_time === b.expire_time
  );
}

export class TradingStore {
  private live: TradingStoreState = createInitialState();
  private snapshot: TradingStoreState = this.live;
  private readonly listeners = new Set<() => void>();

  private apiClient: KandelaApiClient | null = null;
  private displayTimezone = 'Asia/Kolkata';
  private settings: TradingSettingsSchema = { ...DEFAULT_TRADING_SETTINGS };
  private prevWsState: WsConnectionState = 'disconnected';

  private prevPositionById = new Map<string, PositionSchema>();
  private prevOrderById = new Map<string, OrderSchema>();
  private seenEventSeqs = new Set<number>();
  private wasMarginCallActive = false;
  private lastChallengeStatus: string | null = null;

  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEmitMs = 0;
  private pendingPerfStartMs: number | null = null;
  private resyncInFlight = false;
  private historyRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHistoryFetchMs = 0;
  private attachGeneration = 0;
  private chartMarkerTimer: ReturnType<typeof setTimeout> | null = null;
  private chartMarkerCacheRange: {
    fromSec: number;
    toSec: number;
    includeOrders: boolean;
  } | null = null;
  private chartMarkerLastQuery: {
    fromSec: number;
    toSec: number;
    includeOrders: boolean;
  } | null = null;

  private noticeSeq = 0;
  private burstCloses: Array<{ ts: number; net: string; reason: string; ccy: string }> = [];
  private burstFills: Array<{ ts: number }> = [];

  getState = (): TradingStoreState => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setApiClient(client: KandelaApiClient | null): void {
    this.apiClient = client;
  }

  setDisplayTimezone(tz: string): void {
    this.displayTimezone = tz || 'Asia/Kolkata';
  }

  setTradingSettings(next: TradingSettingsSchema): void {
    this.settings = {
      ...DEFAULT_TRADING_SETTINGS,
      ...next,
      hotkeys: { ...DEFAULT_TRADING_SETTINGS.hotkeys, ...(next.hotkeys ?? {}) },
    };
  }

  private emitNow(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastEmitMs = now;
    if (this.pendingPerfStartMs !== null) {
      this.live.lastStepToPaintMs = Math.max(0, now - this.pendingPerfStartMs);
      this.pendingPerfStartMs = null;
    }
    this.snapshot = { ...this.live };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private scheduleThrottledEmit(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = now - this.lastEmitMs;
    if (elapsed >= RENDER_THROTTLE_MS && this.throttleTimer === null) {
      this.emitNow();
      return;
    }
    if (this.throttleTimer !== null) {
      return;
    }
    const waitMs = Math.max(1, RENDER_THROTTLE_MS - elapsed);
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      this.emitNow();
    }, waitMs);
  }

  private clearTimers(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    if (this.historyRefreshTimer !== null) {
      clearTimeout(this.historyRefreshTimer);
      this.historyRefreshTimer = null;
    }
    if (this.chartMarkerTimer !== null) {
      clearTimeout(this.chartMarkerTimer);
      this.chartMarkerTimer = null;
    }
  }

  private resetChartMarkerCache(): void {
    this.chartMarkerCacheRange = null;
    this.live.chartMarkerClosed = [];
    this.live.chartMarkerOrders = [];
    this.live.chartMarkerRevision += 1;
  }

  private reconcilePositions(nextList: PositionSchema[] | undefined): PositionSchema[] {
    if (!nextList) return [];
    const nextMap = new Map<string, PositionSchema>();
    const out: PositionSchema[] = [];
    for (const item of nextList) {
      const prev = this.prevPositionById.get(item.id);
      const chosen = prev && isSamePosition(prev, item) ? prev : item;
      nextMap.set(item.id, chosen);
      out.push(chosen);
    }
    this.prevPositionById = nextMap;
    return out;
  }

  private reconcileOrders(nextList: OrderSchema[] | undefined): OrderSchema[] {
    if (!nextList) return [];
    const nextMap = new Map<string, OrderSchema>();
    const out: OrderSchema[] = [];
    for (const item of nextList) {
      const prev = this.prevOrderById.get(item.id);
      const chosen = prev && isSameOrder(prev, item) ? prev : item;
      nextMap.set(item.id, chosen);
      out.push(chosen);
    }
    this.prevOrderById = nextMap;
    return out;
  }

  private pushNotice(notice: Omit<TradingNotice, 'id'>): void {
    this.noticeSeq += 1;
    const item: TradingNotice = { ...notice, id: `trd-notice-${this.noticeSeq}` };
    const existingIdx = this.live.notices.findIndex((n) => n.dedupeKey === item.dedupeKey);
    const nextNotices =
      existingIdx >= 0
        ? [
            ...this.live.notices.slice(0, existingIdx),
            ...this.live.notices.slice(existingIdx + 1),
            item,
          ]
        : [...this.live.notices, item];
    this.live.notices = nextNotices.slice(-12);
  }

  dismissNotice(dedupeKey: string): void {
    this.live.notices = this.live.notices.filter((n) => n.dedupeKey !== dedupeKey);
    this.emitNow();
  }

  dismissChallengeResultModal(): void {
    this.live.challengeResultModal = null;
    this.emitNow();
  }

  selectPosition(positionId: string | null): void {
    if (this.live.selectedPositionId === positionId) return;
    this.live.selectedPositionId = positionId;
    this.emitNow();
  }

  reportActionError(err: unknown, fallbackTitle = 'Trading Error'): void {
    if (err instanceof KandelaApiError) {
      this.live.lastError = { code: err.code, message: err.message };
      this.pushNotice({
        dedupeKey: `trd-err-${err.code}`,
        severity: 'error',
        title: `${fallbackTitle} (${err.code})`,
        detail: err.message,
      });
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      this.live.lastError = { code: 'TRADING_ERROR', message: msg };
      this.pushNotice({
        dedupeKey: `trd-err-generic`,
        severity: 'error',
        title: fallbackTitle,
        detail: msg,
      });
    }
    this.emitNow();
  }

  async attachSession(params: {
    sessionId: string;
    replayId: string;
    symbol: string;
    readOnly: boolean;
    initialState?: TradingStateResponse | null;
    initialTicketPrefs?: SessionTicketPrefs | null;
  }): Promise<void> {
    const gen = ++this.attachGeneration;
    this.clearTimers();
    this.chartMarkerCacheRange = null;
    this.chartMarkerLastQuery = null;
    this.prevPositionById.clear();
    this.prevOrderById.clear();
    this.seenEventSeqs.clear();
    this.burstCloses = [];
    this.burstFills = [];

    const init = params.initialState ?? null;
    this.wasMarginCallActive = Boolean(init?.account.margin_call_active);
    this.lastChallengeStatus = init?.account.challenge_status ?? null;

    const initPositions = this.reconcilePositions(init?.open_positions);
    const initOrders = this.reconcileOrders(init?.pending_orders);

    this.live = {
      ...createInitialState(),
      attached: true,
      sessionId: params.sessionId,
      replayId: params.replayId,
      runtimeId: init?.runtime_id ?? null,
      symbol: (init?.symbol || params.symbol).toUpperCase(),
      readOnly: params.readOnly,
      runtimeStatus: init?.status ?? null,
      staleReason: init?.stale_reason ?? null,
      faultError: init?.fault_error ?? null,
      lastRuntimeSeq: init?.runtime_seq ?? 0,
      lastReplaySeq: init?.replay_seq ?? 0,
      cursorUtc: init?.cursor_utc ?? null,
      replayTimeUtc: init?.replay_time_utc ?? null,
      account: init?.account ?? null,
      rules: init?.rules ?? null,
      openPositions: initPositions,
      pendingOrders: initOrders,
      selectedPositionId: initPositions[0]?.id ?? null,
      ticketPrefs: params.initialTicketPrefs ? { ...params.initialTicketPrefs } : {},
      loading: true,
      mode: resolveTradingPanelMode({
        attached: true,
        readOnly: params.readOnly,
        runtimeStatus: init?.status ?? null,
        account: init?.account ?? null,
      }),
    };
    this.emitNow();

    if (!this.apiClient) {
      this.live.loading = false;
      this.emitNow();
      return;
    }

    try {
      const [stateRes, quoteRes, eventsRes, histRes] = await Promise.all([
        init ? Promise.resolve(init) : this.apiClient.getTradingState(params.replayId),
        this.apiClient.getTradingQuote({ replayId: params.replayId, symbol: params.symbol }),
        this.apiClient.getTradingEvents({ replayId: params.replayId }).catch(() => ({
          runtime_id: '',
          replay_id: params.replayId,
          events: [] as TradingEventItem[],
        })),
        this.fetchHistoryRaw(params.replayId, this.live.historyQuery).catch(() => null),
      ]);
      if (gen !== this.attachGeneration || this.live.replayId !== params.replayId) return;

      this.applyFullState(stateRes, { silentEvents: true });
      this.live.quote = quoteRes;
      const evList = eventsRes.events ?? [];
      this.live.events = evList;
      for (const ev of evList) {
        this.seenEventSeqs.add(ev.seq);
      }
      if (histRes) {
        this.applyHistoryPayload(histRes);
      }
      this.live.loading = false;
      this.emitNow();
    } catch (err) {
      if (gen !== this.attachGeneration) return;
      this.live.loading = false;
      this.reportActionError(err, 'Failed to load trading state');
    }
  }

  detachSession(): void {
    this.attachGeneration += 1;
    this.clearTimers();
    this.chartMarkerCacheRange = null;
    this.chartMarkerLastQuery = null;
    this.prevPositionById.clear();
    this.prevOrderById.clear();
    this.seenEventSeqs.clear();
    this.burstCloses = [];
    this.burstFills = [];
    this.wasMarginCallActive = false;
    this.lastChallengeStatus = null;
    this.live = createInitialState();
    this.emitNow();
  }

  /**
   * Optimistically update SL/TP on an open position after chart drag release, returning
   * the previous snapshot for instant rollback if the backend rejects `PATCH /positions/{id}`.
   */
  applyOptimisticPositionSlTp(
    positionId: string,
    sl: string | null,
    tp: string | null,
  ): PositionSchema | null {
    const idx = this.live.openPositions.findIndex((p) => p.id === positionId);
    if (idx < 0) return null;
    const prev = this.live.openPositions[idx] ?? null;
    if (!prev) return null;
    const nextPos: PositionSchema = { ...prev, sl, tp };
    const nextArr = [...this.live.openPositions];
    nextArr[idx] = nextPos;
    this.prevPositionById.set(positionId, nextPos);
    this.live.openPositions = nextArr;
    this.emitNow();
    return prev;
  }

  rollbackOptimisticPosition(prev: PositionSchema | null): void {
    if (!prev || !this.live.attached) return;
    const idx = this.live.openPositions.findIndex((p) => p.id === prev.id);
    if (idx < 0) return;
    const nextArr = [...this.live.openPositions];
    nextArr[idx] = prev;
    this.prevPositionById.set(prev.id, prev);
    this.live.openPositions = nextArr;
    this.emitNow();
  }

  /**
   * Optimistically update pending order trigger/limit/SL/TP after chart drag release,
   * returning prior snapshot for instant rollback if `PATCH /orders/{id}` fails.
   */
  applyOptimisticOrderPatch(
    orderId: string,
    patch: {
      price?: string | null;
      stop_price?: string | null;
      limit_price?: string | null;
      sl?: string | null;
      tp?: string | null;
    },
  ): OrderSchema | null {
    const idx = this.live.pendingOrders.findIndex((o) => o.id === orderId);
    if (idx < 0) return null;
    const prev = this.live.pendingOrders[idx] ?? null;
    if (!prev) return null;
    const nextOrd: OrderSchema = { ...prev, ...patch };
    const nextArr = [...this.live.pendingOrders];
    nextArr[idx] = nextOrd;
    this.prevOrderById.set(orderId, nextOrd);
    this.live.pendingOrders = nextArr;
    this.emitNow();
    return prev;
  }

  rollbackOptimisticOrder(prev: OrderSchema | null): void {
    if (!prev || !this.live.attached) return;
    const idx = this.live.pendingOrders.findIndex((o) => o.id === prev.id);
    if (idx < 0) return;
    const nextArr = [...this.live.pendingOrders];
    nextArr[idx] = prev;
    this.prevOrderById.set(prev.id, prev);
    this.live.pendingOrders = nextArr;
    this.emitNow();
  }

  setReadOnly(readOnly: boolean): void {
    if (!this.live.attached || this.live.readOnly === readOnly) return;
    this.live.readOnly = readOnly;
    this.live.mode = resolveTradingPanelMode({
      attached: true,
      readOnly,
      runtimeStatus: this.live.runtimeStatus,
      account: this.live.account,
    });
    this.emitNow();
  }

  updateTicketPrefs(partial: Partial<SessionTicketPrefs>): void {
    if (!this.live.attached || !this.live.sessionId) return;
    this.live.ticketPrefs = { ...this.live.ticketPrefs, ...partial };
    this.emitNow();
    if (this.apiClient && !this.live.readOnly) {
      void this.apiClient
        .updateSessionChartState(this.live.sessionId, {
          ticket_prefs: this.live.ticketPrefs as Record<string, unknown>,
        })
        .catch(() => {});
    }
  }

  /** Apply authoritative state returned directly by a REST mutation (order/close/modify). */
  applyMutationState(
    state: TradingStateResponse,
    toast?: Omit<TradingNotice, 'id'>,
  ): void {
    if (!this.live.attached || state.replay_id !== this.live.replayId) return;
    this.applyFullState(state, { silentEvents: false });
    if (toast) {
      this.pushNotice(toast);
    }
    this.emitNow();
    void this.refreshQuoteAndRecent(true);
  }

  private applyFullState(
    st: TradingStateResponse,
    options?: { silentEvents?: boolean },
  ): void {
    this.live.runtimeId = st.runtime_id;
    this.live.symbol = st.symbol;
    this.live.runtimeStatus = st.status;
    this.live.staleReason = st.stale_reason ?? null;
    this.live.faultError = st.fault_error ?? null;
    this.live.lastRuntimeSeq = st.runtime_seq;
    this.live.lastReplaySeq = Math.max(this.live.lastReplaySeq, st.replay_seq);
    this.live.cursorUtc = st.cursor_utc;
    this.live.replayTimeUtc = st.replay_time_utc;
    this.live.account = st.account;
    if (st.rules !== undefined) {
      this.live.rules = st.rules;
    }
    this.live.openPositions = this.reconcilePositions(st.open_positions);
    this.live.pendingOrders = this.reconcileOrders(st.pending_orders);

    if (
      this.live.selectedPositionId &&
      !this.live.openPositions.some((p) => p.id === this.live.selectedPositionId)
    ) {
      this.live.selectedPositionId = this.live.openPositions[0]?.id ?? null;
    } else if (!this.live.selectedPositionId && this.live.openPositions.length > 0) {
      this.live.selectedPositionId = this.live.openPositions[0]?.id ?? null;
    }

    this.live.mode = resolveTradingPanelMode({
      attached: this.live.attached,
      readOnly: this.live.readOnly,
      runtimeStatus: this.live.runtimeStatus,
      account: st.account,
    });

    if (!options?.silentEvents) {
      this.handleAccountThresholdTransitions(st.account);
    } else {
      this.wasMarginCallActive = Boolean(st.account.margin_call_active);
      this.lastChallengeStatus = st.account.challenge_status;
    }
  }

  private handleAccountThresholdTransitions(acct: AccountStateSchema): void {
    const isMc = Boolean(acct.margin_call_active);
    if (!this.wasMarginCallActive && isMc) {
      this.pushNotice({
        dedupeKey: 'trd-margin-call',
        severity: 'warn',
        title: 'Margin Call Warning',
        detail: `Account ${acct.currency} entered margin call (Free margin ${formatMoney(acct.free_margin, acct.currency)}).`,
      });
    }
    this.wasMarginCallActive = isMc;

    if (acct.challenge_status !== this.lastChallengeStatus) {
      if (acct.challenge_status === 'passed' || acct.challenge_status === 'failed') {
        this.live.challengeResultModal = {
          status: acct.challenge_status,
          reason: acct.challenge_reason ?? null,
        };
      }
      this.lastChallengeStatus = acct.challenge_status;
    }
  }

  handleWsStateChange(nextState: WsConnectionState): void {
    const wasDown =
      this.prevWsState === 'reconnecting' || this.prevWsState === 'disconnected';
    this.prevWsState = nextState;
    if (nextState === 'connected' && wasDown && this.live.attached && this.live.replayId) {
      void this.resyncFromBackend('WebSocket reconnected; trading state resynchronized.');
    }
  }

  handleWsMessage(envelope: WsEnvelope): void {
    if (!this.live.attached || !this.live.replayId) return;

    if (envelope.channel === 'trading.update') {
      const p = envelope.payload as unknown as WsTradingUpdatePayload;
      if (p.replay_id !== this.live.replayId) return;
      if (p.runtime_seq < this.live.lastRuntimeSeq) return;

      if (this.pendingPerfStartMs === null) {
        this.pendingPerfStartMs =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
      }

      if (
        this.live.lastRuntimeSeq > 0 &&
        p.runtime_seq > this.live.lastRuntimeSeq + 1
      ) {
        void this.resyncFromBackend('Resynchronized trading stream after missed update.');
        return;
      }

      this.live.lastRuntimeSeq = p.runtime_seq;
      this.live.lastReplaySeq = Math.max(this.live.lastReplaySeq, p.seq);
      this.live.cursorUtc = p.cursor_utc;
      this.live.replayTimeUtc = p.bar_close_utc;
      this.live.runtimeStatus = p.status as RuntimeStatus;
      this.live.account = p.account;
      this.live.openPositions = this.reconcilePositions(p.open_positions);
      this.live.pendingOrders = this.reconcileOrders(p.pending_orders);
      if (this.live.quote && p.quote_bid !== undefined && p.quote_ask !== undefined) {
        this.live.quote = {
          ...this.live.quote,
          time_utc: p.cursor_utc,
          bid: p.quote_bid,
          ask: p.quote_ask,
          spread_price: p.quote_spread_price ?? this.live.quote.spread_price,
          spread_pips: p.quote_spread_pips ?? this.live.quote.spread_pips,
        };
      }
      this.live.progress = null;
      this.live.mode = resolveTradingPanelMode({
        attached: true,
        readOnly: this.live.readOnly,
        runtimeStatus: this.live.runtimeStatus,
        account: p.account,
      });

      this.handleAccountThresholdTransitions(p.account);
      if (p.events && p.events.length > 0) {
        this.processIncomingEvents(p.events);
      }
      this.scheduleThrottledEmit();
      return;
    }

    if (envelope.channel === 'trading.state') {
      const p = envelope.payload as unknown as WsTradingStatePayload;
      if (!p.state || p.state.replay_id !== this.live.replayId) return;
      if (p.state.runtime_seq < this.live.lastRuntimeSeq) return;
      this.applyFullState(p.state, { silentEvents: false });
      this.emitNow();
      void this.refreshQuoteAndRecent(false);
      return;
    }

    if (envelope.channel === 'trading.event') {
      const p = envelope.payload as unknown as WsTradingEventPayload;
      if (p.replay_id !== this.live.replayId || !p.event) return;
      this.processIncomingEvents([p.event]);
      this.scheduleThrottledEmit();
      return;
    }

    if (envelope.channel === 'trading.progress') {
      const p = envelope.payload as unknown as WsTradingProgressPayload;
      if (p.replay_id !== this.live.replayId) return;
      this.live.progress =
        p.percent >= 100
          ? null
          : {
              processedBars: p.processed_bars,
              totalEstimate: p.total_estimate,
              percent: p.percent,
              cursorUtc: p.cursor_utc,
            };
      this.scheduleThrottledEmit();
      return;
    }

    if (envelope.channel === 'trading.rewound') {
      const p = envelope.payload as unknown as WsTradingRewoundPayload;
      if (p.replay_id !== this.live.replayId) return;
      void this.handleRewoundPayload(p);
    }
  }

  private async handleRewoundPayload(p: WsTradingRewoundPayload): Promise<void> {
    const rid = this.live.replayId;
    if (!rid) return;

    // Clear all timeline artifacts strictly before reloading exact post-rewind backend state
    this.prevPositionById.clear();
    this.prevOrderById.clear();
    this.seenEventSeqs.clear();
    this.burstCloses = [];
    this.burstFills = [];
    this.live.events = [];
    this.live.closedPositions = [];
    this.live.orderHistory = [];
    this.resetChartMarkerCache();
    this.live.historyTotals = null;
    this.live.totalClosedCount = 0;
    this.live.totalOrderHistoryCount = 0;
    this.live.progress = null;
    this.live.challengeResultModal = null;
    this.live.lastError = null;

    if (p.state) {
      this.applyFullState(p.state, { silentEvents: true });
    }

    const rewoundDisplayTime = formatReplayClockDisplay(p.to_cursor_utc, this.displayTimezone);
    this.pushNotice({
      dedupeKey: `trd-rewound-${p.seq}`,
      severity: 'info',
      title: 'Timeline Rewound',
      detail: `Rewound to ${rewoundDisplayTime}, later trades undone.`,
    });
    this.emitNow();

    await this.resyncFromBackend();
  }

  private async resyncFromBackend(noticeMessage?: string): Promise<void> {
    if (this.resyncInFlight || !this.apiClient || !this.live.attached || !this.live.replayId) {
      return;
    }
    const rid = this.live.replayId;
    this.resyncInFlight = true;
    this.live.resyncing = true;
    this.emitNow();
    try {
      const [stateRes, quoteRes, eventsRes, histRes] = await Promise.all([
        this.apiClient.getTradingState(rid),
        this.apiClient.getTradingQuote({ replayId: rid, symbol: this.live.symbol }),
        this.apiClient.getTradingEvents({ replayId: rid }).catch(() => null),
        this.fetchHistoryRaw(rid, this.live.historyQuery).catch(() => null),
      ]);
      if (!this.live.attached || this.live.replayId !== rid) return;
      this.applyFullState(stateRes, { silentEvents: true });
      this.live.quote = quoteRes;
      if (eventsRes) {
        const evList = eventsRes.events ?? [];
        this.seenEventSeqs.clear();
        for (const ev of evList) this.seenEventSeqs.add(ev.seq);
        this.live.events = evList;
      }
      if (histRes) {
        this.applyHistoryPayload(histRes);
      }
      if (noticeMessage) {
        this.pushNotice({
          dedupeKey: 'trd-resync',
          severity: 'info',
          title: 'Trading Resynced',
          detail: noticeMessage,
        });
      }
    } catch (err) {
      this.reportActionError(err, 'Resync failed');
    } finally {
      this.resyncInFlight = false;
      this.live.resyncing = false;
      this.emitNow();
    }
  }

  private async refreshQuoteAndRecent(forceHistory: boolean): Promise<void> {
    if (!this.apiClient || !this.live.attached || !this.live.replayId) return;
    const rid = this.live.replayId;
    try {
      const [qRes, evRes] = await Promise.all([
        this.apiClient.getTradingQuote({ replayId: rid, symbol: this.live.symbol }),
        this.apiClient.getTradingEvents({ replayId: rid }).catch(() => null),
      ]);
      if (!this.live.attached || this.live.replayId !== rid) return;
      this.live.quote = qRes;
      if (evRes) {
        const evList = evRes.events ?? [];
        this.live.events = evList;
        for (const ev of evList) this.seenEventSeqs.add(ev.seq);
      }
      if (forceHistory) {
        await this.refreshHistory();
      } else {
        this.emitNow();
      }
    } catch {
      // Non-fatal background sync
    }
  }

  private scheduleHistoryRefresh(): void {
    if (!this.apiClient || !this.live.attached || !this.live.replayId) return;
    const now = Date.now();
    if (now - this.lastHistoryFetchMs >= HISTORY_REFRESH_COOLDOWN_MS) {
      this.lastHistoryFetchMs = now;
      void this.refreshHistory();
      return;
    }
    if (this.historyRefreshTimer !== null) return;
    this.historyRefreshTimer = setTimeout(() => {
      this.historyRefreshTimer = null;
      this.lastHistoryFetchMs = Date.now();
      void this.refreshHistory();
    }, HISTORY_REFRESH_COOLDOWN_MS);
  }

  async setHistoryQuery(partial: Partial<TradingHistoryQuery>): Promise<void> {
    this.live.historyQuery = { ...this.live.historyQuery, ...partial };
    await this.refreshHistory();
  }

  async refreshHistory(): Promise<void> {
    if (!this.apiClient || !this.live.attached || !this.live.replayId) return;
    const rid = this.live.replayId;
    this.live.historyLoading = true;
    this.scheduleThrottledEmit();
    try {
      const res = await this.fetchHistoryRaw(rid, this.live.historyQuery);
      if (!this.live.attached || this.live.replayId !== rid) return;
      this.applyHistoryPayload(res);
    } catch (err) {
      this.reportActionError(err, 'Failed to load history');
    } finally {
      if (this.live.attached && this.live.replayId === rid) {
        this.live.historyLoading = false;
        this.emitNow();
      }
    }
  }

  private async fetchHistoryRaw(
    replayId: string,
    query: TradingHistoryQuery,
  ): Promise<TradingHistoryResponse> {
    if (!this.apiClient) {
      throw new Error('ApiClient unavailable');
    }
    return this.apiClient.getTradingHistory({
      replayId,
      symbol: query.symbol,
      outcome: query.outcome,
      side: query.side,
      closeReason: query.closeReason,
      sortBy: query.sortBy,
      sortDesc: query.sortDesc,
      limit: query.limit,
      offset: query.offset,
      includeOrders: true,
    });
  }

  private applyHistoryPayload(res: TradingHistoryResponse): void {
    this.live.closedPositions = res.closed_positions ?? [];
    this.live.orderHistory = res.orders ?? [];
    this.live.totalClosedCount = res.total_closed_positions ?? this.live.closedPositions.length;
    this.live.totalOrderHistoryCount = res.total_orders ?? this.live.orderHistory.length;
    this.live.historyTotals = res.totals ?? null;
    // Invalidate marker window cache & refresh active viewport markers if one was queried.
    this.chartMarkerCacheRange = null;
    if (this.chartMarkerLastQuery) {
      this.ensureChartMarkersForWindow(
        this.chartMarkerLastQuery.fromSec,
        this.chartMarkerLastQuery.toSec,
        this.chartMarkerLastQuery.includeOrders,
      );
    }
  }

  /**
   * Ensure closed-trade and optional pending-order chart markers covering `[fromSec, toSec]`
   * are fetched and cached via `window_overlap=true`, strictly clamped to cursor time.
   */
  ensureChartMarkersForWindow(
    fromSec: number,
    toSec: number,
    includeOrders = false,
  ): void {
    if (
      !this.apiClient ||
      !this.live.attached ||
      !this.live.replayId ||
      !Number.isFinite(fromSec) ||
      !Number.isFinite(toSec) ||
      toSec <= fromSec
    ) {
      return;
    }
    const cleanFrom = Math.floor(fromSec);
    const cleanTo = Math.ceil(toSec);
    this.chartMarkerLastQuery = {
      fromSec: cleanFrom,
      toSec: cleanTo,
      includeOrders,
    };

    const cached = this.chartMarkerCacheRange;
    if (
      cached &&
      (!includeOrders || cached.includeOrders) &&
      cleanFrom >= cached.fromSec &&
      cleanTo <= cached.toSec
    ) {
      return;
    }

    if (this.chartMarkerTimer !== null) {
      clearTimeout(this.chartMarkerTimer);
    }
    this.chartMarkerTimer = setTimeout(() => {
      this.chartMarkerTimer = null;
      void this.fetchChartMarkersWindow(cleanFrom, cleanTo, includeOrders);
    }, CHART_MARKER_FETCH_DEBOUNCE_MS);
  }

  private async fetchChartMarkersWindow(
    fromSec: number,
    toSec: number,
    includeOrders: boolean,
  ): Promise<void> {
    if (!this.apiClient || !this.live.attached || !this.live.replayId) return;
    const rid = this.live.replayId;
    const gen = this.attachGeneration;
    const span = Math.max(3600, toSec - fromSec);
    const pad = Math.floor(span * 0.25);
    const paddedFrom = Math.max(0, fromSec - pad);
    const paddedTo = toSec + pad;
    const startIso = new Date(paddedFrom * 1000).toISOString().replace('.000Z', 'Z');
    const endIso = new Date(paddedTo * 1000).toISOString().replace('.000Z', 'Z');

    try {
      const res = await this.apiClient.getTradingHistory({
        replayId: rid,
        symbol: this.live.symbol || undefined,
        startUtc: startIso,
        endUtc: endIso,
        windowOverlap: true,
        sortBy: 'open_time',
        sortDesc: false,
        limit: 500,
        offset: 0,
        includeOrders,
      });
      if (gen !== this.attachGeneration || !this.live.attached || this.live.replayId !== rid) {
        return;
      }
      const cursorMs = this.live.cursorUtc ? Date.parse(this.live.cursorUtc) : NaN;
      const filterBeforeCursor = (iso: string | null | undefined): boolean => {
        if (!iso || !Number.isFinite(cursorMs)) return true;
        const t = Date.parse(iso);
        return Number.isFinite(t) && t <= cursorMs;
      };

      const nextClosed = (res.closed_positions ?? []).filter(
        (pos) => filterBeforeCursor(pos.open_time) && (!pos.close_time || filterBeforeCursor(pos.close_time)),
      );
      const nextOrders = includeOrders
        ? (res.orders ?? []).filter((ord) => filterBeforeCursor(ord.created_time))
        : [];

      this.chartMarkerCacheRange = {
        fromSec: paddedFrom,
        toSec: paddedTo,
        includeOrders,
      };
      this.live.chartMarkerClosed = nextClosed;
      this.live.chartMarkerOrders = nextOrders;
      this.live.chartMarkerRevision += 1;
      this.emitNow();
    } catch {
      // Non-fatal marker cache miss; retry on next pan/zoom
    }
  }

  private processIncomingEvents(events: TradingEventItem[]): void {
    const now = Date.now();
    const acctCcy = this.live.account?.currency ?? 'USD';
    let needHistoryRefresh = false;

    for (const ev of events) {
      if (this.seenEventSeqs.has(ev.seq)) continue;
      this.seenEventSeqs.add(ev.seq);
      if (this.seenEventSeqs.size > 4000) {
        const oldest = this.seenEventSeqs.values().next().value;
        if (oldest !== undefined) this.seenEventSeqs.delete(oldest);
      }
      const nextEvents = [...this.live.events, ev];
      this.live.events = nextEvents.length > 2000 ? nextEvents.slice(-1500) : nextEvents;

      const payload = (ev.payload ?? {}) as Record<string, unknown>;
      const tClock = formatReplayClockDisplay(ev.bar_close_utc || ev.time_utc, this.displayTimezone);

      if (ev.type === 'order_filled') {
        needHistoryRefresh = true;
        this.burstFills = this.burstFills.filter((f) => now - f.ts <= BURST_WINDOW_MS);
        this.burstFills.push({ ts: now });
        if (this.burstFills.length >= 3) {
          this.pushNotice({
            dedupeKey: 'trd-burst-fill',
            severity: 'info',
            title: `${this.burstFills.length} orders filled`,
            detail: `Latest fill on ${String(payload.symbol ?? this.live.symbol)} at ${tClock}`,
          });
        } else {
          const side = String(payload.side ?? '').toUpperCase();
          const vol = String(payload.volume ?? '');
          const px = String(payload.filled_price ?? payload.fill_price ?? payload.price ?? '');
          const pid = payload.position_id ? ` · ${String(payload.position_id)}` : '';
          const fillDedupe = payload.order_id
            ? `trd-fill-${String(payload.order_id)}`
            : `trd-fill-${ev.seq}`;
          if (!this.live.notices.some((n) => n.dedupeKey === fillDedupe)) {
            this.pushNotice({
              dedupeKey: fillDedupe,
              severity: 'info',
              title: 'Order Filled',
              detail: `${side} ${vol} ${String(payload.symbol ?? this.live.symbol)}${px ? ` @ ${px}` : ''} at ${tClock}${pid}`,
            });
          }
        }
        playTradingSound('fill', this.settings);
      } else if (ev.type === 'order_placed') {
        needHistoryRefresh = true;
        const oType = String(payload.type ?? '');
        if (oType !== 'market') {
          this.pushNotice({
            dedupeKey: payload.order_id
              ? `trd-placed-ord-${String(payload.order_id)}`
              : `trd-placed-${ev.seq}`,
            severity: 'info',
            title: 'Pending Order Placed',
            detail: `${String(payload.side ?? '').toUpperCase()} ${oType.replace('_', '-')} ${String(payload.volume ?? '')} ${String(payload.symbol ?? this.live.symbol)} at ${tClock}`,
          });
        }
      } else if (ev.type === 'order_cancelled') {
        needHistoryRefresh = true;
        this.pushNotice({
          dedupeKey: `trd-cancel-${ev.seq}`,
          severity: 'info',
          title: 'Order Cancelled',
          detail: `Order ${String(payload.order_id ?? '')} cancelled (${String(payload.reason ?? 'manual')}).`,
        });
      } else if (ev.type === 'order_expired') {
        needHistoryRefresh = true;
        this.pushNotice({
          dedupeKey: `trd-expire-${ev.seq}`,
          severity: 'info',
          title: 'Order Expired',
          detail: `Pending order ${String(payload.order_id ?? '')} expired at ${tClock}.`,
        });
      } else if (ev.type === 'order_rejected') {
        const code = String(payload.error_code ?? 'INVALID_ORDER');
        const reason = String(payload.reason ?? 'Order rejected.');
        this.pushNotice({
          dedupeKey: `trd-reject-${code}`,
          severity: 'error',
          title: `Order Rejected (${code})`,
          detail: reason,
        });
      } else if (ev.type === 'position_closed') {
        needHistoryRefresh = true;
        const net = String(payload.net_realized_pnl ?? payload.realized_pnl ?? '0.00');
        const reason = String(payload.close_reason ?? 'manual');
        this.burstCloses = this.burstCloses.filter((c) => now - c.ts <= BURST_WINDOW_MS);
        this.burstCloses.push({ ts: now, net, reason, ccy: acctCcy });

        if (this.burstCloses.length >= 3) {
          const totalNet = sumDecimalStrings(
            this.burstCloses.map((item) => item.net),
            2,
          );
          this.pushNotice({
            dedupeKey: 'trd-burst-close',
            severity: 'info',
            title: `${this.burstCloses.length} trades closed`,
            detail: `Combined net P&L: ${formatMoney(totalNet, acctCcy, { signed: true })}`,
          });
        } else {
          const formattedPnl = formatMoney(net, acctCcy, { signed: true });
          const isSlTp = reason === 'sl' || reason === 'tp';
          const sev = compareDecimalStrings(net, '0') < 0 ? 'warn' : 'info';
          this.pushNotice({
            dedupeKey: `trd-close-${ev.seq}`,
            severity: isSlTp ? sev : 'info',
            title: isSlTp
              ? `Closed by ${reason.toUpperCase()}`
              : `Position Closed (${reason})`,
            detail: `${String(payload.position_id ?? '')} · P&L ${formattedPnl} at ${tClock}`,
          });
          if (isSlTp) {
            playTradingSound('sl_tp', this.settings);
          }
        }
      } else if (ev.type === 'margin_call_entered') {
        if (!this.wasMarginCallActive) {
          this.wasMarginCallActive = true;
          this.pushNotice({
            dedupeKey: 'trd-margin-call',
            severity: 'warn',
            title: 'Margin Call Warning',
            detail: `Margin level fell below threshold at ${tClock}.`,
          });
        }
      } else if (ev.type === 'margin_call_exited') {
        this.wasMarginCallActive = false;
      } else if (ev.type === 'stop_out') {
        needHistoryRefresh = true;
        this.pushNotice({
          dedupeKey: `trd-stop-out-${ev.seq}`,
          severity: 'error',
          title: 'STOP OUT TRIGGERED',
          detail: `Forced liquidation occurred at ${tClock}. Dismiss to clear this alert.`,
          autoDismissMs: 0,
        });
        playTradingSound('stop_out', this.settings);
      } else if (ev.type === 'risk_rule_breached' || ev.type === 'risk_lock') {
        this.pushNotice({
          dedupeKey: `trd-risk-${ev.seq}`,
          severity: 'warn',
          title: 'Risk Rule Triggered',
          detail: String(payload.reason ?? 'Account risk rule limit reached.'),
          autoDismissMs: 7000,
        });
      } else if (ev.type === 'challenge_passed' || ev.type === 'challenge_failed') {
        const passed = ev.type === 'challenge_passed';
        const reason = typeof payload.reason === 'string' ? payload.reason : null;
        this.live.challengeResultModal = {
          status: passed ? 'passed' : 'failed',
          reason,
        };
        this.pushNotice({
          dedupeKey: `trd-challenge-${ev.type}`,
          severity: passed ? 'info' : 'error',
          title: passed ? 'Challenge Passed!' : 'Challenge Failed',
          detail: reason ?? (passed ? 'All profit targets met.' : 'Challenge limit breached.'),
          autoDismissMs: 0,
        });
      }
    }

    if (needHistoryRefresh) {
      this.scheduleHistoryRefresh();
    }
  }
}
