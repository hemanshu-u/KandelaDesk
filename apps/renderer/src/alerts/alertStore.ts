import type {
  KandelaDesktopBridge,
  TradingSettingsSchema,
  WsAlertStatePayload,
  WsAlertTriggeredPayload,
  WsEnvelope,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../api/client';
import { playAlertSound, triggerDesktopAlertNotification } from '../trading/soundEffects';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';
import type {
  AlertCreateDraft,
  AlertCreateRequest,
  AlertEventSchema,
  AlertRuleSchema,
  AlertScopeRef,
  AlertStoreState,
  AlertUpdateRequest,
} from './types';

function emptyState(): AlertStoreState {
  return {
    scope: null,
    readOnly: false,
    rules: [],
    events: [],
    unacknowledgedCount: 0,
    selectedRuleId: null,
    modalOpen: false,
    modalTab: 'rules',
    editingRuleId: null,
    createDraft: null,
    loading: false,
    busy: false,
    error: null,
    notices: [],
  };
}

export class AlertStore {
  private state: AlertStoreState = emptyState();
  private readonly listeners = new Set<() => void>();
  private apiClient: KandelaApiClient | null = null;
  private bridge: KandelaDesktopBridge | undefined;
  private tradingSettings: TradingSettingsSchema = DEFAULT_TRADING_SETTINGS;
  private scopeGeneration = 0;
  private readonly seenEventIds = new Set<string>();
  private loadedScopeKey: string | null = null;

  getState = (): AlertStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setApiClient(client: KandelaApiClient | null): void {
    this.apiClient = client;
  }

  setDesktopBridge(bridge: KandelaDesktopBridge | undefined): void {
    this.bridge = bridge;
  }

  setTradingSettings(settings: TradingSettingsSchema): void {
    this.tradingSettings = settings;
  }

  setReadOnly(readOnly: boolean): void {
    if (this.state.readOnly === readOnly) return;
    this.setState({ readOnly });
  }

  selectRule(ruleId: string | null): void {
    this.setState({ selectedRuleId: ruleId });
  }

  openModal(tab: 'create' | 'rules' | 'log' = 'rules', draft?: Partial<AlertCreateDraft>): void {
    const mergedDraft: AlertCreateDraft | null = draft
      ? {
          sourceKind: draft.sourceKind ?? 'price',
          sourceField: draft.sourceField ?? 'close',
          sourceIndicatorId: draft.sourceIndicatorId ?? null,
          sourceOutputKey: draft.sourceOutputKey ?? '',
          condition: draft.condition ?? 'cross_above',
          targetKind: draft.targetKind ?? 'value',
          threshold: draft.threshold ?? '0',
          targetIndicatorId: draft.targetIndicatorId ?? null,
          targetOutputKey: draft.targetOutputKey ?? '',
          triggerMode: draft.triggerMode ?? 'once_only',
          message: draft.message ?? '',
          soundEnabled: draft.soundEnabled ?? true,
          soundCue: draft.soundCue ?? 'alert_ping',
          desktopNotification: draft.desktopNotification ?? true,
          popupToast: draft.popupToast ?? true,
          color: draft.color ?? '#f59e0b',
          seedPrice: draft.seedPrice ?? null,
        }
      : null;

    this.setState({
      modalOpen: true,
      modalTab: tab,
      editingRuleId: null,
      createDraft: mergedDraft,
      error: null,
    });
  }

  openEditRule(ruleId: string | null): void {
    if (!ruleId) {
      this.setState({
        editingRuleId: null,
        modalTab: 'rules',
        error: null,
      });
      return;
    }
    this.setState({
      modalOpen: true,
      modalTab: 'create',
      editingRuleId: ruleId,
      createDraft: null,
      selectedRuleId: ruleId,
      error: null,
    });
  }

  closeModal(): void {
    this.setState({
      modalOpen: false,
      editingRuleId: null,
      createDraft: null,
    });
  }

  dismissNotice(noticeId: string): void {
    const next = this.state.notices.filter((n) => n.id !== noticeId);
    if (next.length !== this.state.notices.length) {
      this.setState({ notices: next });
    }
  }

  pushQuickSetNotice(rule: AlertRuleSchema): void {
    const arrow = rule.condition === 'cross_below' ? '↘' : '↗';
    const next = [
      ...this.state.notices.filter((n) => n.dedupeKey !== 'alert-quick-set').slice(-1),
      {
        id: `alrt-set-${rule.id}`,
        dedupeKey: 'alert-quick-set',
        title: `Alert Set @ ${rule.threshold}`,
        detail: `${rule.symbol} ${arrow} ${rule.threshold} (${rule.trigger_mode === 'once_only' ? 'Once' : rule.trigger_mode})`,
        autoDismissMs: 2600,
      },
    ];
    this.setState({ notices: next });
  }

  async setScope(scope: AlertScopeRef | null, readOnly: boolean): Promise<void> {
    const prev = this.state.scope;
    const sameScope =
      prev !== null &&
      scope !== null &&
      prev.scopeType === scope.scopeType &&
      prev.sessionId === scope.sessionId &&
      prev.symbol === scope.symbol;

    if (!scope || !scope.symbol) {
      ++this.scopeGeneration;
      this.seenEventIds.clear();
      this.loadedScopeKey = null;
      this.setState({
        scope: null,
        readOnly,
        rules: [],
        events: [],
        unacknowledgedCount: 0,
        selectedRuleId: null,
        loading: false,
        error: null,
      });
      return;
    }

    const nextScopeKey = `${scope.scopeType}|${scope.sessionId ?? ''}|${scope.symbol}`;
    if (sameScope && (this.state.loading || this.loadedScopeKey === nextScopeKey)) {
      this.setReadOnly(readOnly);
      return;
    }

    const gen = ++this.scopeGeneration;
    this.loadedScopeKey = nextScopeKey;
    this.seenEventIds.clear();
    this.setState({
      scope,
      readOnly,
      loading: true,
      error: null,
      rules: [],
      events: [],
      unacknowledgedCount: 0,
      selectedRuleId: null,
    });

    if (!this.apiClient) {
      this.setState({ loading: false });
      return;
    }

    try {
      const res = await this.apiClient.listAlerts({
        scopeType: scope.scopeType,
        symbol: scope.symbol,
        sessionId: scope.sessionId,
      });
      if (gen !== this.scopeGeneration) return;
      if (!res || !Array.isArray(res.rules)) {
        this.setState({ loading: false });
        return;
      }
      for (const evt of res.events ?? []) {
        this.seenEventIds.add(evt.id);
      }
      this.setState({
        rules: res.rules,
        events: res.events ?? [],
        unacknowledgedCount: res.unacknowledged_count ?? 0,
        loading: false,
        error: null,
      });
    } catch (err) {
      if (gen !== this.scopeGeneration) return;
      this.setState({
        loading: false,
        error: this.formatError(err),
      });
    }
  }

  async refresh(): Promise<void> {
    const scope = this.state.scope;
    if (!scope || !this.apiClient) return;
    const gen = this.scopeGeneration;
    try {
      const res = await this.apiClient.listAlerts({
        scopeType: scope.scopeType,
        symbol: scope.symbol,
        sessionId: scope.sessionId,
      });
      if (gen !== this.scopeGeneration || !res || !Array.isArray(res.rules)) return;
      this.seenEventIds.clear();
      for (const evt of res.events ?? []) {
        this.seenEventIds.add(evt.id);
      }
      this.setState({
        rules: res.rules,
        events: res.events ?? [],
        unacknowledgedCount: res.unacknowledged_count ?? 0,
      });
    } catch {
      // Keep prior state cleanly on transient refresh errors
    }
  }

  async createRule(
    payload: Omit<AlertCreateRequest, 'scope_type' | 'session_id' | 'symbol' | 'timeframe'> & {
      timeframe?: string;
    },
  ): Promise<AlertRuleSchema | null> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; alerts cannot be created.' });
      return null;
    }
    const scope = this.state.scope;
    if (!scope || !this.apiClient) return null;

    this.setState({ busy: true, error: null });
    try {
      const created = await this.apiClient.createAlert({
        ...payload,
        timeframe: payload.timeframe ?? 'current',
        scope_type: scope.scopeType,
        session_id: scope.sessionId,
        symbol: scope.symbol,
      });
      this.setState({
        busy: false,
        rules: [...this.state.rules, created],
        selectedRuleId: created.id,
        error: null,
      });
      return created;
    } catch (err) {
      this.setState({ busy: false, error: this.formatError(err) });
      return null;
    }
  }

  async updateRule(ruleId: string, patch: Partial<AlertUpdateRequest>): Promise<AlertRuleSchema | null> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; alerts cannot be modified.' });
      return null;
    }
    if (!this.apiClient) return null;
    this.setState({ busy: true, error: null });
    try {
      const updated = await this.apiClient.updateAlert(ruleId, {
        clear_expiration: false,
        ...patch,
      });
      this.setState({
        busy: false,
        rules: this.state.rules.map((r) => (r.id === ruleId ? updated : r)),
        error: null,
      });
      return updated;
    } catch (err) {
      this.setState({ busy: false, error: this.formatError(err) });
      return null;
    }
  }

  async toggleRuleEnabled(ruleId: string): Promise<void> {
    const existing = this.state.rules.find((r) => r.id === ruleId);
    if (!existing) return;
    await this.updateRule(ruleId, { enabled: !existing.enabled });
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; alerts cannot be deleted.' });
      return false;
    }
    if (!this.apiClient) return false;
    this.setState({ busy: true, error: null });
    try {
      const res = await this.apiClient.deleteAlert(ruleId);
      if (res.deleted) {
        this.setState({
          busy: false,
          rules: this.state.rules.filter((r) => r.id !== ruleId),
          selectedRuleId: this.state.selectedRuleId === ruleId ? null : this.state.selectedRuleId,
          editingRuleId: this.state.editingRuleId === ruleId ? null : this.state.editingRuleId,
        });
        return true;
      }
      this.setState({ busy: false });
      return false;
    } catch (err) {
      this.setState({ busy: false, error: this.formatError(err) });
      return false;
    }
  }

  async acknowledgeAll(clearAll = false): Promise<void> {
    const scope = this.state.scope;
    if (!scope || !this.apiClient || this.state.readOnly) return;
    try {
      const res = await this.apiClient.acknowledgeAlertEvents({
        scope_type: scope.scopeType,
        session_id: scope.sessionId,
        symbol: scope.symbol,
        clear_all: clearAll,
      });
      this.setState({
        events: clearAll
          ? []
          : this.state.events.map((e) => ({ ...e, acknowledged: true })),
        unacknowledgedCount: res.unacknowledged_count,
        notices: clearAll ? [] : this.state.notices,
      });
    } catch (err) {
      this.setState({ error: this.formatError(err) });
    }
  }

  /** Consume WebSocket events cleanly (`alert.triggered`, `alert.state`, `replay.event`). */
  handleWsMessage(envelope: WsEnvelope): void {
    const scope = this.state.scope;
    if (!scope) return;

    if (envelope.channel === 'alert.triggered') {
      const payload = envelope.payload as unknown as WsAlertTriggeredPayload;
      if (!this.matchesScope(payload.scope_type, payload.session_id, payload.symbol)) {
        return;
      }
      this.ingestTriggeredEvent(payload.event, payload.updated_rule);
      return;
    }

    if (envelope.channel === 'alert.state') {
      const payload = envelope.payload as unknown as WsAlertStatePayload;
      if (!this.matchesScope(payload.scope_type, payload.session_id, payload.symbol)) {
        return;
      }
      this.seenEventIds.clear();
      for (const evt of payload.events ?? []) {
        this.seenEventIds.add(evt.id);
      }
      this.setState({
        rules: payload.rules ?? [],
        events: payload.events ?? [],
        unacknowledgedCount: payload.unacknowledged_count ?? 0,
      });
      return;
    }
  }

  ingestTriggeredEvent(event: AlertEventSchema, updatedRule?: AlertRuleSchema): void {
    this.ingestTriggeredEventsBatch([event], updatedRule ? [updatedRule] : undefined);
  }

  ingestTriggeredEventsBatch(
    incomingEvents: readonly AlertEventSchema[],
    updatedRules?: readonly AlertRuleSchema[],
  ): void {
    if (incomingEvents.length === 0 && (!updatedRules || updatedRules.length === 0)) return;

    const updatedRuleMap = new Map<string, AlertRuleSchema>();
    for (const ur of updatedRules ?? []) {
      updatedRuleMap.set(ur.id, ur);
    }

    const freshEvents: AlertEventSchema[] = [];
    for (const evt of incomingEvents) {
      if (this.seenEventIds.has(evt.id)) continue;
      this.seenEventIds.add(evt.id);
      if (this.seenEventIds.size > 2000) {
        const oldest = this.seenEventIds.values().next().value;
        if (oldest !== undefined) this.seenEventIds.delete(oldest);
      }
      freshEvents.push(evt);
    }

    let nextRules = this.state.rules;
    if (updatedRuleMap.size > 0) {
      nextRules = this.state.rules.map((r) => updatedRuleMap.get(r.id) ?? r);
    }

    if (freshEvents.length === 0) {
      if (nextRules !== this.state.rules) {
        this.setState({ rules: nextRules });
      }
      return;
    }

    const ruleById = new Map(nextRules.map((r) => [r.id, r]));
    const newNotices = [...this.state.notices];
    let addedUnacked = 0;
    let lastSoundCue: AlertRuleSchema['sound_cue'] | null = null;
    let lastDesktopEvt: { title: string; body: string } | null = null;

    for (const event of freshEvents) {
      if (!event.acknowledged) addedUnacked += 1;
      const rule = (event.rule_id ? ruleById.get(event.rule_id) : undefined) ?? undefined;
      const popupAllowed = rule ? rule.popup_toast : true;
      if (popupAllowed) {
        newNotices.push({
          id: `alrt-toast-${event.id}`,
          dedupeKey: `alert-${event.id}`,
          title: `Alert: ${event.rule_name}`,
          detail: `${event.symbol} @ ${event.trigger_price} — ${event.message}`,
          event,
        });
      }
      if (rule ? rule.sound_enabled : true) {
        lastSoundCue = rule?.sound_cue ?? 'alert_ping';
      }
      if (rule ? rule.desktop_notification : true) {
        lastDesktopEvt = {
          title: `Alert: ${event.rule_name}`,
          body: `${event.symbol} @ ${event.trigger_price} — ${event.message}`,
        };
      }
    }

    this.setState({
      rules: nextRules,
      events: [...freshEvents.slice().reverse(), ...this.state.events].slice(0, 250),
      unacknowledgedCount: this.state.unacknowledgedCount + addedUnacked,
      notices: newNotices.slice(-2),
    });

    if (lastSoundCue) {
      playAlertSound(lastSoundCue, this.tradingSettings, true);
    }
    if (lastDesktopEvt) {
      triggerDesktopAlertNotification(
        lastDesktopEvt.title,
        lastDesktopEvt.body,
        this.bridge,
        this.tradingSettings,
        true,
      );
    }
  }

  private matchesScope(
    scopeType: string | undefined,
    sessionId: string | null | undefined,
    symbol: string | undefined,
  ): boolean {
    const scope = this.state.scope;
    if (!scope || !symbol) return false;
    return (
      scope.scopeType === scopeType &&
      (scope.sessionId ?? null) === (sessionId ?? null) &&
      scope.symbol.toUpperCase() === symbol.toUpperCase()
    );
  }

  private setState(partial: Partial<AlertStoreState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private formatError(err: unknown): string {
    if (err instanceof KandelaApiError) return err.message;
    if (err instanceof Error) return err.message;
    return 'Alert operation failed.';
  }
}
