import type {
  AlertEventSchema,
  Candle,
  DailyCandleAnchor,
  IndicatorTickPoint,
  ReplayEvent,
  ReplayLastPosition,
  ReplayState,
  ReplayStateResponse,
  RevealedBar,
  SessionOpenResponse,
  SpeedMode,
  StepUnit,
  Timeframe,
  WsEnvelope,
  WsReplayEventPayload,
  WsReplayStatePayload,
  WsReplayTickPayload,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../api/client';
import type { WsConnectionState } from '../api/wsClient';
import type { ChartStore } from '../chart/chartStore';
import { ReplayCandleFeed } from '../chart/replayFeed';
import { candleToChartBar, type ChartBar } from '../chart/types';

export const REPLAY_SPEED_PRESETS: readonly number[] = [1, 2, 5, 10, 30, 60, 120, 300];

export interface ReplayUiNotice {
  id: number;
  severity: 'info' | 'warn' | 'error';
  title: string;
  detail: string;
}

export interface ReplayStoreState {
  active: boolean;
  busy: boolean;
  replayState: ReplayState | null;
  tailCandle: Candle | null;
  availableTimeframes: Timeframe[];
  lastPosition: ReplayLastPosition | null;
  pickStartMode: boolean;
  autoFollow: boolean;
  shortcutsOpen: boolean;
  pausedByDataChange: boolean;
  sessionReadOnly: boolean;
  sessionRangeBounds: { startUtc: string; endUtc: string } | null;
  notice: ReplayUiNotice | null;
}

function revealedBarToChartBar(rb: RevealedBar): ChartBar {
  const b = rb.bar;
  const epochSec = Math.floor(Date.parse(b.time_utc) / 1000);
  return {
    time: Number.isFinite(epochSec) ? epochSec : 0,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume ?? null,
    spread: b.spread ?? null,
    spreadMax: b.spread ?? null,
    partial: false,
    anchorMismatch: false,
    forming: false,
    nativeResolution: rb.native_resolution,
  };
}

export class ReplayStore {
  private state: ReplayStoreState = {
    active: false,
    busy: false,
    replayState: null,
    tailCandle: null,
    availableTimeframes: [],
    lastPosition: null,
    pickStartMode: false,
    autoFollow: false,
    shortcutsOpen: false,
    pausedByDataChange: false,
    sessionReadOnly: false,
    sessionRangeBounds: null,
    notice: null,
  };

  private readonly listeners = new Set<() => void>();
  private controlsSnapshot: ReplayStoreState = this.state;
  private readonly indicatorTickListeners = new Set<(updates: IndicatorTickPoint[]) => void>();
  private readonly indicatorResyncListeners = new Set<() => void>();
  private readonly alertEventListeners = new Set<(events: AlertEventSchema[]) => void>();
  private readonly alertRefreshListeners = new Set<() => void>();
  private apiClient: KandelaApiClient | null = null;
  private readonly chartStore: ChartStore;
  private activeFeed: ReplayCandleFeed | null = null;
  private noticeSeq = 0;
  private lastNoticeTimes = new Map<string, number>();
  private prevWsState: WsConnectionState = 'disconnected';
  private resyncInFlight = false;
  private onSessionNotFound: ((staleReplayId: string) => Promise<string | null>) | null = null;
  private recoverInFlight: Promise<string | null> | null = null;
  private pendingTfSwitch: Timeframe | null = null;
  private tfSwitchSeq = 0;
  private stepUnitQueue: Promise<void> = Promise.resolve();

  constructor(chartStore: ChartStore) {
    this.chartStore = chartStore;
  }

  getState = (): ReplayStoreState => this.state;

  getControlsSnapshot = (): ReplayStoreState => this.controlsSnapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeIndicatorUpdates = (
    listener: (updates: IndicatorTickPoint[]) => void,
  ): (() => void) => {
    this.indicatorTickListeners.add(listener);
    return () => {
      this.indicatorTickListeners.delete(listener);
    };
  };

  subscribeIndicatorResync = (listener: () => void): (() => void) => {
    this.indicatorResyncListeners.add(listener);
    return () => {
      this.indicatorResyncListeners.delete(listener);
    };
  };

  private notifyIndicatorUpdates(updates: IndicatorTickPoint[] | undefined): void {
    if (!updates || updates.length === 0) return;
    for (const listener of this.indicatorTickListeners) {
      listener(updates);
    }
  }

  private notifyIndicatorResync(): void {
    for (const listener of this.indicatorResyncListeners) {
      listener();
    }
  }

  subscribeAlertEvents = (listener: (events: AlertEventSchema[]) => void): (() => void) => {
    this.alertEventListeners.add(listener);
    return () => {
      this.alertEventListeners.delete(listener);
    };
  };

  subscribeAlertRefresh = (listener: () => void): (() => void) => {
    this.alertRefreshListeners.add(listener);
    return () => {
      this.alertRefreshListeners.delete(listener);
    };
  };

  private notifyAlertEvents(events: AlertEventSchema[] | undefined): void {
    if (!events || events.length === 0) return;
    for (const listener of this.alertEventListeners) {
      listener(events);
    }
  }

  private notifyAlertRefresh(): void {
    for (const listener of this.alertRefreshListeners) {
      listener();
    }
  }

  setApiClient(client: KandelaApiClient | null): void {
    this.apiClient = client;
  }

  setOnSessionNotFound(
    handler: ((staleReplayId: string) => Promise<string | null>) | null,
  ): void {
    this.onSessionNotFound = handler;
  }

  private isReplayNotFoundError(err: unknown): boolean {
    if (err instanceof KandelaApiError) {
      return err.status === 404 || /replay session .* not found/i.test(err.message);
    }
    if (err instanceof Error) {
      return /replay session .* not found/i.test(err.message);
    }
    return false;
  }

  private async tryRecoverReplaySession(staleReplayId: string): Promise<string | null> {
    if (this.recoverInFlight) {
      return this.recoverInFlight;
    }
    const work = (async (): Promise<string | null> => {
      if (this.onSessionNotFound) {
        try {
          const recovered = await this.onSessionNotFound(staleReplayId);
          if (recovered) {
            return recovered;
          }
        } catch {
          return null;
        }
      }
      const apiClient = this.apiClient;
      const cur = this.state.replayState;
      if (!apiClient || !cur) return null;
      try {
        const snap = await apiClient.getReplayState();
        if (snap.active && snap.state && snap.state.replay_id !== staleReplayId) {
          this.setState({
            active: true,
            replayState: snap.state,
            tailCandle: snap.tail_candle ?? null,
            availableTimeframes: snap.available_timeframes ?? [],
          });
          await this.reloadChartForCurrentReplay(snap.state);
          return snap.state.replay_id;
        }
      } catch {
        // Fall through to Explorer session recovery if applicable
      }
      if (this.state.sessionReadOnly || this.state.sessionRangeBounds) {
        return null;
      }
      try {
        const restarted = await apiClient.startReplay({
          symbol: cur.symbol,
          start_utc: cur.cursor_utc,
          resume: false,
          viewed_timeframe: cur.viewed_timeframe,
        });
        const rs = restarted.state;
        const anchor = this.chartStore.getState().anchor;
        this.activeFeed = this.buildFeed(rs, anchor);
        this.setState({
          active: true,
          busy: false,
          pausedByDataChange: false,
          replayState: rs,
          tailCandle: restarted.tail_candle ?? null,
          availableTimeframes: restarted.available_timeframes ?? [],
        });
        await this.reloadChartForCurrentReplay(rs);
        return rs.replay_id;
      } catch {
        return null;
      }
    })();
    this.recoverInFlight = work;
    try {
      return await work;
    } finally {
      if (this.recoverInFlight === work) {
        this.recoverInFlight = null;
      }
    }
  }

  private async runWithReplayRecovery<T>(
    action: (replayId: string) => Promise<T>,
  ): Promise<T> {
    const initialId = this.state.replayState?.replay_id;
    if (!initialId) {
      throw new Error('No active replay session.');
    }
    try {
      return await action(initialId);
    } catch (err) {
      if (!this.isReplayNotFoundError(err)) {
        throw err;
      }
      const recoveredId = await this.tryRecoverReplaySession(initialId);
      const retryId = recoveredId ?? this.state.replayState?.replay_id;
      if (!retryId || retryId === initialId) {
        throw err;
      }
      return await action(retryId);
    }
  }

  private setState(patch: Partial<ReplayStoreState>): void {
    const next = { ...this.state, ...patch };
    this.state = next;
    const prevCtrl = this.controlsSnapshot;
    const prevRs = prevCtrl.replayState;
    const nextRs = next.replayState;
    const sameSteadyPlayControls =
      prevCtrl.active === next.active &&
      prevCtrl.busy === next.busy &&
      prevCtrl.pickStartMode === next.pickStartMode &&
      prevCtrl.autoFollow === next.autoFollow &&
      prevCtrl.pausedByDataChange === next.pausedByDataChange &&
      prevCtrl.shortcutsOpen === next.shortcutsOpen &&
      prevCtrl.sessionReadOnly === next.sessionReadOnly &&
      prevCtrl.sessionRangeBounds === next.sessionRangeBounds &&
      prevCtrl.notice === next.notice &&
      prevCtrl.lastPosition === next.lastPosition &&
      prevCtrl.availableTimeframes === next.availableTimeframes &&
      prevRs &&
      nextRs &&
      prevRs.replay_id === nextRs.replay_id &&
      prevRs.status === 'playing' &&
      nextRs.status === 'playing' &&
      prevRs.speed === nextRs.speed &&
      prevRs.speed_mode === nextRs.speed_mode &&
      prevRs.step_unit === nextRs.step_unit &&
      prevRs.viewed_timeframe === nextRs.viewed_timeframe &&
      prevRs.native_resolution_at_cursor === nextRs.native_resolution_at_cursor;
    if (!sameSteadyPlayControls) {
      this.controlsSnapshot = next;
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  pushNotice(
    severity: 'info' | 'warn' | 'error',
    title: string,
    detail: string,
    options?: { dedupeKey?: string; cooldownMs?: number },
  ): void {
    const key = options?.dedupeKey ?? `${severity}::${title}::${detail}`;
    const now = Date.now();
    if (options?.cooldownMs && options.cooldownMs > 0) {
      const prevAt = this.lastNoticeTimes.get(key) ?? 0;
      if (now - prevAt < options.cooldownMs) {
        return;
      }
    }
    this.lastNoticeTimes.set(key, now);
    if (this.lastNoticeTimes.size > 128) {
      const oldestKey = this.lastNoticeTimes.keys().next().value;
      if (oldestKey !== undefined) {
        this.lastNoticeTimes.delete(oldestKey);
      }
    }

    if (
      this.state.notice &&
      this.state.notice.severity === severity &&
      this.state.notice.title === title &&
      this.state.notice.detail === detail
    ) {
      return;
    }

    this.noticeSeq += 1;
    this.setState({
      notice: {
        id: this.noticeSeq,
        severity,
        title,
        detail,
      },
    });
  }

  dismissNotice(): void {
    this.setState({ notice: null });
  }

  setPickStartMode(enabled: boolean): void {
    this.setState({
      pickStartMode: enabled,
    });
  }

  setAutoFollow(enabled: boolean): void {
    this.setState({ autoFollow: enabled });
  }

  setShortcutsOpen(open: boolean): void {
    this.setState({ shortcutsOpen: open });
  }

  setSessionReadOnly(readOnly: boolean): void {
    this.setState({ sessionReadOnly: readOnly });
  }

  async hydrateFromSessionOpen(
    openRes: SessionOpenResponse,
    explicitClient?: KandelaApiClient | null,
  ): Promise<void> {
    const client = explicitClient ?? this.apiClient;
    if (explicitClient) {
      this.apiClient = explicitClient;
    }
    if (!client) return;
    const rs = openRes.replay_state.state;
    const anchor = this.chartStore.getState().anchor;
    this.chartStore.applySessionChartState(openRes.chart_state);
    const feed = this.buildFeed(rs, anchor);
    this.activeFeed = feed;
    this.setState({
      active: true,
      busy: false,
      pausedByDataChange: false,
      pickStartMode: false,
      replayState: rs,
      tailCandle: openRes.replay_state.tail_candle ?? null,
      availableTimeframes: openRes.replay_state.available_timeframes ?? [],
      sessionReadOnly: openRes.read_only,
      sessionRangeBounds: {
        startUtc: openRes.session.date_range_start_utc,
        endUtc: openRes.session.date_range_end_utc,
      },
    });
    await this.chartStore.loadSymbolAndTimeframe({
      apiClient: client,
      symbol: rs.symbol,
      timeframe: rs.viewed_timeframe,
      anchor,
      replayId: rs.replay_id,
      replayStateKey: `cur:${rs.cursor_utc}|rt:${rs.replay_time_utc}|dv:${rs.data_version}`,
      externalFeed: feed ?? undefined,
    });
  }

  resetToExplorer(): void {
    this.activeFeed = null;
    this.setState({
      active: false,
      busy: false,
      replayState: null,
      tailCandle: null,
      availableTimeframes: [],
      pickStartMode: false,
      autoFollow: false,
      shortcutsOpen: false,
      pausedByDataChange: false,
      sessionReadOnly: false,
      sessionRangeBounds: null,
      notice: null,
    });
  }

  private buildFeed(state: ReplayState, anchor: DailyCandleAnchor): ReplayCandleFeed | null {
    if (!this.apiClient) return null;
    return new ReplayCandleFeed({
      apiClient: this.apiClient,
      replayId: state.replay_id,
      symbol: state.symbol,
      timeframe: state.viewed_timeframe,
      anchor,
      dataVersion: state.data_version,
      initialSeq: state.seq,
      cacheStateKey: `cur:${state.cursor_utc}|rt:${state.replay_time_utc}|dv:${state.data_version}`,
      sharedCache: this.chartStore.getSharedCache(),
      onSeqGap: () => {
        void this.resyncActiveSession('Missed live stream frame; resynchronized from server.');
      },
    });
  }

  async syncForSymbol(symbol: string): Promise<void> {
    if (!this.apiClient || !symbol) return;
    try {
      const snap = await this.apiClient.getReplayState({ symbol });
      if (snap.active && snap.state) {
        const anchor = this.chartStore.getState().anchor;
        const feed = this.buildFeed(snap.state, anchor);
        this.activeFeed = feed;
        this.setState({
          active: true,
          replayState: snap.state,
          tailCandle: snap.tail_candle ?? null,
          availableTimeframes: snap.available_timeframes ?? [],
          lastPosition: snap.last_position ?? null,
          pickStartMode: false,
        });
        await this.chartStore.loadSymbolAndTimeframe({
          apiClient: this.apiClient,
          symbol: snap.state.symbol,
          timeframe: snap.state.viewed_timeframe,
          replayId: snap.state.replay_id,
          externalFeed: feed ?? undefined,
        });
      } else {
        this.activeFeed = null;
        this.setState({
          active: false,
          replayState: null,
          tailCandle: null,
          availableTimeframes: [],
          lastPosition: snap.last_position ?? null,
          pickStartMode: false,
        });
      }
    } catch {
      // Non-fatal while initializing
    }
  }

  async refreshLastPosition(symbol: string): Promise<void> {
    if (!this.apiClient || !symbol) return;
    try {
      const res = await this.apiClient.getReplayLastPosition(symbol);
      this.setState({ lastPosition: res.position ?? null });
    } catch {
      // Ignore if symbol has no saved position yet
    }
  }

  async startReplay(params: {
    symbol: string;
    startUtc?: string;
    resume?: boolean;
    viewedTimeframe?: Timeframe;
  }): Promise<void> {
    if (!this.apiClient) return;
    this.setState({ busy: true, pickStartMode: false });
    try {
      const res = await this.apiClient.startReplay({
        symbol: params.symbol,
        start_utc: params.startUtc ?? null,
        resume: params.resume ?? false,
        viewed_timeframe: params.viewedTimeframe ?? null,
      });
      const replayState = res.state;
      const anchor = this.chartStore.getState().anchor;
      const feed = this.buildFeed(replayState, anchor);
      this.activeFeed = feed;
      this.setState({
        active: true,
        busy: false,
        pausedByDataChange: false,
        replayState,
        tailCandle: res.tail_candle ?? null,
        availableTimeframes: res.available_timeframes ?? [],
        notice: replayState.snap_notice
          ? {
              id: ++this.noticeSeq,
              severity: 'info',
              title: 'Cursor aligned',
              detail: replayState.snap_notice.reason,
            }
          : null,
      });

      await this.chartStore.loadSymbolAndTimeframe({
        apiClient: this.apiClient,
        symbol: replayState.symbol,
        timeframe: replayState.viewed_timeframe,
        anchor,
        replayId: replayState.replay_id,
        externalFeed: feed ?? undefined,
      });
    } catch (err) {
      this.setState({ busy: false });
      this.pushNotice('error', 'Could not start replay', this.formatError(err));
    }
  }

  async play(): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    if (this.state.sessionReadOnly) {
      this.pushNotice('warn', 'Session is read-only', 'Ended sessions only support visual Jump scrubbing.', {
        dedupeKey: 'session_read_only',
      });
      return;
    }
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.playReplay(replayId),
      );
      this.applyStateEnvelope(res.state, res.tail_candle ?? null, res.available_timeframes ?? []);
    } catch (err) {
      this.pushNotice('error', 'Play failed', this.formatError(err));
    }
  }

  async pause(): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    if (this.state.sessionReadOnly) return;
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.pauseReplay(replayId),
      );
      this.applyStateEnvelope(res.state, res.tail_candle ?? null, res.available_timeframes ?? []);
    } catch (err) {
      this.pushNotice('error', 'Pause failed', this.formatError(err));
    }
  }

  async togglePlayPause(): Promise<void> {
    if (this.state.sessionReadOnly) {
      this.pushNotice('warn', 'Session is read-only', 'Ended sessions cannot resume playback.', {
        dedupeKey: 'session_read_only',
      });
      return;
    }
    const status = this.state.replayState?.status;
    if (status === 'playing') {
      await this.pause();
    } else {
      await this.play();
    }
  }

  async stepForward(steps = 1): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    if (this.state.sessionReadOnly) {
      this.pushNotice('warn', 'Session is read-only', 'Stepping is disabled on ended sessions.', {
        dedupeKey: 'session_read_only',
      });
      return;
    }
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.stepReplay({
          replay_id: replayId,
          direction: 'forward',
          steps,
          next_day: false,
        }),
      );
      await this.applyStepOutcome(
        res.state,
        res.revealed_bars ?? [],
        res.events ?? [],
        res.tail_candle ?? null,
        res.available_timeframes ?? [],
        res.indicator_updates ?? [],
        res.alert_events ?? [],
      );
    } catch (err) {
      this.pushNotice('error', 'Step forward failed', this.formatError(err));
    }
  }

  async stepBack(steps = 1): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    if (this.state.sessionReadOnly) {
      this.pushNotice('warn', 'Session is read-only', 'Use Jump to visually scrub ended sessions.', {
        dedupeKey: 'session_read_only',
      });
      return;
    }
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.stepReplay({
          replay_id: replayId,
          direction: 'backward',
          steps,
          next_day: false,
        }),
      );
      await this.applyRewindOutcome(res.state, res.events ?? [], res.tail_candle ?? null, res.available_timeframes ?? []);
    } catch (err) {
      this.pushNotice('error', 'Step back blocked', this.formatError(err));
    }
  }

  async nextDayOpen(): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    if (this.state.sessionReadOnly) {
      this.pushNotice('warn', 'Session is read-only', 'Stepping is disabled on ended sessions.', {
        dedupeKey: 'session_read_only',
      });
      return;
    }
    this.tfSwitchSeq += 1;
    this.pendingTfSwitch = null;
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.stepReplay({
          replay_id: replayId,
          direction: 'forward',
          steps: 1,
          next_day: true,
        }),
      );
      this.activeFeed?.trackSeq(res.state.seq);
      this.setState({
        replayState: res.state,
        tailCandle: res.tail_candle ?? null,
        availableTimeframes: res.available_timeframes ?? [],
      });
      this.surfaceEvents(res.events ?? [], res.state);
      this.notifyAlertEvents(res.alert_events);
      await this.reloadChartForCurrentReplay(res.state);
    } catch (err) {
      this.pushNotice('error', 'Jump to next day failed', this.formatError(err));
    }
  }

  async seek(targetUtc: string): Promise<void> {
    if (!this.apiClient || !this.state.replayState) return;
    if (this.state.sessionRangeBounds) {
      const targetMs = Date.parse(targetUtc);
      const startMs = Date.parse(this.state.sessionRangeBounds.startUtc);
      const endMs = Date.parse(this.state.sessionRangeBounds.endUtc);
      if (
        Number.isFinite(targetMs) &&
        Number.isFinite(startMs) &&
        Number.isFinite(endMs) &&
        (targetMs < startMs || targetMs > endMs)
      ) {
        this.pushNotice(
          'warn',
          'Outside session date range',
          'Requested timestamp falls outside the active session bounds.',
          { dedupeKey: 'session_range_bounded' },
        );
        return;
      }
    }
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    this.tfSwitchSeq += 1;
    this.pendingTfSwitch = null;
    this.setState({ busy: true });
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.seekReplay({
          replay_id: replayId,
          target_utc: targetUtc,
        }),
      );
      this.activeFeed?.trackSeq(res.state.seq);
      this.setState({
        busy: false,
        pausedByDataChange: false,
        replayState: res.state,
        tailCandle: res.tail_candle ?? null,
        availableTimeframes: res.available_timeframes ?? [],
        notice: res.state.snap_notice
          ? {
              id: ++this.noticeSeq,
              severity: 'info',
              title: 'Cursor aligned',
              detail: res.state.snap_notice.reason,
            }
          : null,
      });
      this.surfaceEvents(res.events ?? [], res.state);
      this.notifyAlertRefresh();
      await this.reloadChartForCurrentReplay(res.state);
    } catch (err) {
      this.setState({ busy: false });
      this.pushNotice('error', 'Seek failed', this.formatError(err));
    }
  }

  async setSpeed(speed: number, speedMode?: SpeedMode): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState || this.state.sessionReadOnly) return;
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.setReplaySpeed({
          replay_id: replayId,
          speed,
          speed_mode: speedMode ?? null,
        }),
      );
      this.applyStateEnvelope(res.state, res.tail_candle ?? null, res.available_timeframes ?? []);
    } catch (err) {
      this.pushNotice('error', 'Speed change failed', this.formatError(err));
    }
  }

  async adjustSpeedStep(delta: 1 | -1): Promise<void> {
    const cur = this.state.replayState;
    if (!cur || this.state.sessionReadOnly) return;
    if (cur.speed_mode === 'timeframe_per_sec') {
      if (delta > 0) {
        await this.setSpeed(1, 'bars_per_sec');
      }
      return;
    }
    const idx = REPLAY_SPEED_PRESETS.indexOf(cur.speed);
    const nextIdx =
      idx === -1
        ? 0
        : Math.max(0, Math.min(REPLAY_SPEED_PRESETS.length - 1, idx + delta));
    const targetSpeed = REPLAY_SPEED_PRESETS[nextIdx];
    if (targetSpeed !== undefined && targetSpeed !== cur.speed) {
      await this.setSpeed(targetSpeed, 'bars_per_sec');
    }
  }

  async setStepUnit(stepUnit: StepUnit): Promise<void> {
    const apiClient = this.apiClient;
    if (!apiClient || !this.state.replayState) return;
    try {
      const res = await this.runWithReplayRecovery((replayId) =>
        apiClient.setReplayStepUnit({
          replay_id: replayId,
          step_unit: stepUnit,
        }),
      );
      this.applyStateEnvelope(res.state, res.tail_candle ?? null, res.available_timeframes ?? []);
    } catch (err) {
      this.pushNotice('error', 'Failed to switch step unit', this.formatError(err));
    }
  }

  async setViewedTimeframe(timeframe: Timeframe): Promise<void> {
    const apiClient = this.apiClient;
    const initialState = this.state.replayState;
    if (!apiClient || !initialState) return;
    const tfSeq = ++this.tfSwitchSeq;
    this.pendingTfSwitch = timeframe;
    const canOptimisticReload = initialState.status !== 'playing';
    try {
      const stepUnitReq = new Promise<ReplayStateResponse | null>((resolve, reject) => {
        this.stepUnitQueue = this.stepUnitQueue.then(async () => {
          if (tfSeq !== this.tfSwitchSeq) {
            resolve(null);
            return;
          }
          try {
            const res = await this.runWithReplayRecovery((replayId) =>
              apiClient.setReplayStepUnit({
                replay_id: replayId,
                viewed_timeframe: timeframe,
              }),
            );
            resolve(res);
          } catch (err) {
            reject(err);
          }
        });
      });
      if (canOptimisticReload) {
        const optimisticState: ReplayState = { ...initialState, viewed_timeframe: timeframe };
        this.setState({ replayState: optimisticState });
        const [res] = await Promise.all([
          stepUnitReq,
          this.reloadChartForCurrentReplay(optimisticState, tfSeq),
        ]);
        if (!res || tfSeq !== this.tfSwitchSeq) return;
        this.activeFeed?.trackSeq(res.state.seq);
        this.setState({
          replayState: res.state,
          tailCandle: res.tail_candle ?? null,
          availableTimeframes: res.available_timeframes ?? [],
        });
        if (
          res.state.viewed_timeframe !== timeframe ||
          res.state.cursor_utc !== initialState.cursor_utc ||
          res.state.data_version !== initialState.data_version
        ) {
          await this.reloadChartForCurrentReplay(res.state, tfSeq);
        }
      } else {
        const res = await stepUnitReq;
        if (!res || tfSeq !== this.tfSwitchSeq) return;
        this.activeFeed?.trackSeq(res.state.seq);
        this.setState({
          replayState: res.state,
          tailCandle: res.tail_candle ?? null,
          availableTimeframes: res.available_timeframes ?? [],
        });
        await this.reloadChartForCurrentReplay(res.state, tfSeq);
      }
    } catch (err) {
      if (tfSeq === this.tfSwitchSeq) {
        this.setState({ replayState: initialState });
        this.pushNotice('error', 'Timeframe switch failed', this.formatError(err));
      }
    } finally {
      if (this.pendingTfSwitch === timeframe && tfSeq === this.tfSwitchSeq) {
        this.pendingTfSwitch = null;
      }
    }
  }

  async exitReplay(): Promise<void> {
    const cur = this.state.replayState;
    const symbol = cur?.symbol ?? this.chartStore.getState().activeSymbol;
    const tf = cur?.viewed_timeframe ?? this.chartStore.getState().activeTimeframe;
    if (this.apiClient && cur) {
      try {
        await this.apiClient.stopReplay(cur.replay_id);
      } catch {
        // Proceed with cleanup even if already stopped
      }
    }
    this.activeFeed = null;
    this.setState({
      active: false,
      replayState: null,
      tailCandle: null,
      availableTimeframes: [],
      pickStartMode: false,
      autoFollow: false,
      shortcutsOpen: false,
      pausedByDataChange: false,
      notice: null,
    });
    if (this.apiClient && symbol) {
      await this.refreshLastPosition(symbol);
      await this.chartStore.loadSymbolAndTimeframe({
        apiClient: this.apiClient,
        symbol,
        timeframe: tf,
        loadSavedPrefs: false,
      });
    }
  }

  handleWsStateChange(nextState: WsConnectionState): void {
    const wasDisconnected =
      this.prevWsState === 'reconnecting' || this.prevWsState === 'disconnected';
    this.prevWsState = nextState;
    if (nextState === 'connected' && wasDisconnected && this.state.active) {
      void this.resyncActiveSession('Connection restored; resynchronized replay timeline.');
    }
  }

  handleWsMessage(envelope: WsEnvelope): void {
    if (!this.state.active || !this.state.replayState) return;
    const activeId = this.state.replayState.replay_id;

    if (envelope.channel === 'replay.state') {
      const p = envelope.payload as unknown as WsReplayStatePayload;
      if (p.state.replay_id !== activeId) return;
      if (p.seq <= this.state.replayState.seq) return;
      this.activeFeed?.trackSeq(p.seq);
      const prevRs = this.state.replayState;
      const stalePendingTf =
        this.pendingTfSwitch !== null && p.state.viewed_timeframe !== this.pendingTfSwitch;
      const effectiveState = stalePendingTf
        ? { ...p.state, viewed_timeframe: prevRs.viewed_timeframe }
        : p.state;
      const tfChanged = !stalePendingTf && effectiveState.viewed_timeframe !== prevRs.viewed_timeframe;
      const cursorChanged =
        effectiveState.cursor_utc !== prevRs.cursor_utc ||
        effectiveState.data_version !== prevRs.data_version;
      this.applyStateEnvelope(
        effectiveState,
        p.tail_candle ?? null,
        p.available_timeframes ?? [],
        tfChanged || cursorChanged,
      );
      if (tfChanged || cursorChanged) {
        void this.reloadChartForCurrentReplay(effectiveState);
      }
    } else if (envelope.channel === 'replay.tick') {
      const p = envelope.payload as unknown as WsReplayTickPayload;
      if (p.state.replay_id !== activeId) return;
      if (p.seq <= this.state.replayState.seq) return;
      this.activeFeed?.trackSeq(p.seq);
      const stalePendingTf =
        this.pendingTfSwitch !== null && p.state.viewed_timeframe !== this.pendingTfSwitch;
      const effectiveState = stalePendingTf
        ? { ...p.state, viewed_timeframe: this.state.replayState.viewed_timeframe }
        : p.state;
      const tfChanged =
        !stalePendingTf &&
        effectiveState.viewed_timeframe !== this.state.replayState.viewed_timeframe;
      this.setState({
        replayState: effectiveState,
        tailCandle: p.tail_candle ?? null,
        availableTimeframes: p.available_timeframes ?? this.state.availableTimeframes,
      });
      if (tfChanged) {
        void this.reloadChartForCurrentReplay(effectiveState);
        return;
      }
      this.pushBarsToFeed(effectiveState, p.revealed_bars ?? [], p.tail_candle ?? null);
      this.notifyIndicatorUpdates(p.indicator_updates);
      this.notifyAlertEvents(p.alert_events);
    } else if (envelope.channel === 'replay.event') {
      const p = envelope.payload as unknown as WsReplayEventPayload;
      if (p.replay_id !== activeId) return;
      this.surfaceEvents([p.event], this.state.replayState);
      if (p.event.event_type === 'data_changed') {
        void this.resyncActiveSession();
      }
    }
  }

  async syncAfterReconnect(): Promise<void> {
    await this.resyncActiveSession();
  }

  private async resyncActiveSession(reason?: string): Promise<void> {
    const apiClient = this.apiClient;
    const replayState = this.state.replayState;
    if (this.resyncInFlight || !apiClient || !replayState) return;
    this.resyncInFlight = true;
    try {
      const snap = await apiClient.getReplayState({
        replayId: replayState.replay_id,
      });
      if (snap.active && snap.state) {
        this.setState({
          replayState: snap.state,
          tailCandle: snap.tail_candle ?? null,
          availableTimeframes: snap.available_timeframes ?? [],
        });
        await this.reloadChartForCurrentReplay(snap.state);
        if (reason) {
          this.pushNotice('info', 'Replay synchronized', reason);
        }
      } else {
        await this.tryRecoverReplaySession(replayState.replay_id);
      }
    } catch (err) {
      if (this.isReplayNotFoundError(err)) {
        await this.tryRecoverReplaySession(replayState.replay_id);
      }
    } finally {
      this.resyncInFlight = false;
    }
  }

  private applyStateEnvelope(
    nextState: ReplayState,
    tailCandle: Candle | null,
    availableTimeframes: Timeframe[],
    skipTailEmit = false,
  ): void {
    this.activeFeed?.trackSeq(nextState.seq);
    this.setState({
      replayState: nextState,
      tailCandle,
      pausedByDataChange:
        nextState.status === 'playing' ? false : this.state.pausedByDataChange,
      availableTimeframes:
        availableTimeframes.length > 0 ? availableTimeframes : this.state.availableTimeframes,
    });
    if (!skipTailEmit && tailCandle && this.activeFeed) {
      this.activeFeed.emitTailCandle(tailCandle);
    }
  }

  private async applyStepOutcome(
    nextState: ReplayState,
    revealedBars: RevealedBar[],
    events: ReplayEvent[],
    tailCandle: Candle | null,
    availableTimeframes: Timeframe[],
    indicatorUpdates?: IndicatorTickPoint[],
    alertEvents?: AlertEventSchema[],
  ): Promise<void> {
    const prevTf = this.state.replayState?.viewed_timeframe;
    this.activeFeed?.trackSeq(nextState.seq);
    this.setState({
      replayState: nextState,
      tailCandle,
      pausedByDataChange: false,
      availableTimeframes,
    });
    this.surfaceEvents(events, nextState);
    if (prevTf && prevTf !== nextState.viewed_timeframe) {
      this.notifyAlertEvents(alertEvents);
      await this.reloadChartForCurrentReplay(nextState);
      return;
    }
    this.pushBarsToFeed(nextState, revealedBars, tailCandle);
    this.notifyIndicatorUpdates(indicatorUpdates);
    this.notifyAlertEvents(alertEvents);
  }

  private async applyRewindOutcome(
    nextState: ReplayState,
    events: ReplayEvent[],
    tailCandle: Candle | null,
    availableTimeframes: Timeframe[],
  ): Promise<void> {
    this.activeFeed?.trackSeq(nextState.seq);
    this.setState({
      replayState: nextState,
      tailCandle,
      availableTimeframes,
    });
    this.surfaceEvents(events, nextState);
    this.notifyAlertRefresh();

    // Trim cached ChartStore bars beyond the rewound cursor and re-apply tail candle cleanly.
    const curSec = Math.floor(Date.parse(nextState.cursor_utc) / 1000);
    const currentBars = this.chartStore.getState().bars;
    const kept = currentBars.filter((b) => b.time <= curSec);
    if (tailCandle) {
      const tailBar = candleToChartBar(tailCandle);
      const lastIdx = kept.findIndex((b) => b.time === tailBar.time);
      if (lastIdx >= 0) {
        kept[lastIdx] = tailBar;
      } else {
        kept.push(tailBar);
        kept.sort((a, b) => a.time - b.time);
      }
      if (kept.length === 0) {
        await this.reloadChartForCurrentReplay(nextState);
        return;
      }
    }
    if (kept.length > 0) {
      this.chartStore.replaceReplayBars(kept);
      this.notifyIndicatorResync();
    } else {
      await this.reloadChartForCurrentReplay(nextState);
    }
  }

  private pushBarsToFeed(
    state: ReplayState,
    revealedBars: RevealedBar[],
    tailCandle: Candle | null,
  ): void {
    const feed = this.activeFeed;
    if (!feed) return;
    if (
      state.viewed_timeframe === state.native_resolution_at_cursor &&
      revealedBars.length > 1
    ) {
      for (const rb of revealedBars) {
        const cb = revealedBarToChartBar(rb);
        this.chartStore.applyLiveBar(cb);
      }
      return;
    }
    if (tailCandle) {
      feed.emitTailCandle(tailCandle);
    }
  }

  private async reloadChartForCurrentReplay(
    state: ReplayState,
    expectedTfSeq?: number,
  ): Promise<void> {
    if (!this.apiClient) return;
    if (expectedTfSeq !== undefined && expectedTfSeq !== this.tfSwitchSeq) return;
    const anchor = this.chartStore.getState().anchor;
    const feed = this.buildFeed(state, anchor);
    this.activeFeed = feed;
    await this.chartStore.loadSymbolAndTimeframe({
      apiClient: this.apiClient,
      symbol: state.symbol,
      timeframe: state.viewed_timeframe,
      anchor,
      replayId: state.replay_id,
      replayStateKey: `cur:${state.cursor_utc}|rt:${state.replay_time_utc}|dv:${state.data_version}`,
      externalFeed: feed ?? undefined,
    });
    if (expectedTfSeq !== undefined && expectedTfSeq !== this.tfSwitchSeq) return;
    this.notifyIndicatorResync();
  }

  private surfaceEvents(events: ReplayEvent[], state: ReplayState): void {
    if (events.length === 0) return;
    const last = events[events.length - 1];
    if (!last) return;
    if (last.event_type === 'resolution_changed') {
      this.pushNotice('warn', 'Resolution changed', last.message, {
        dedupeKey: 'resolution_changed',
      });
    } else if (last.event_type === 'ended') {
      // Ended state is rendered persistently inline on the replay bar.
    } else if (last.event_type === 'data_changed') {
      // Data-changed pause is rendered persistently inline on the replay bar.
      this.setState({ pausedByDataChange: true });
    } else if (last.event_type === 'gap_skipped') {
      const gap = state.last_gap;
      if (gap && (gap.kind !== 'data_gap' || gap.duration_seconds >= 900)) {
        const label =
          gap.kind === 'weekend'
            ? 'Weekend gap skipped'
            : gap.kind === 'holiday'
              ? 'Holiday gap skipped'
              : 'Data gap skipped';
        this.pushNotice('info', label, gap.reason, {
          dedupeKey: `gap:${gap.kind}`,
          cooldownMs: 4500,
        });
      }
    }
  }

  private formatError(err: unknown): string {
    if (err instanceof KandelaApiError) {
      return err.message;
    }
    if (err instanceof Error) {
      return err.message;
    }
    return 'Unexpected replay error.';
  }
}
