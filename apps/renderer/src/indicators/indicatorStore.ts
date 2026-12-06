import type { IndicatorTickPoint } from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../api/client';
import type {
  ChartIndicatorSchema,
  ComputedIndicatorSeries,
  IndicatorDefinitionSchema,
  IndicatorScopeRef,
  IndicatorStoreState,
  IndicatorSyncTarget,
  IndicatorUpdateRequest,
} from './types';

function emptyState(): IndicatorStoreState {
  return {
    scope: null,
    catalog: [],
    catalogLoaded: false,
    instances: [],
    seriesById: {},
    hasAuthoritativeConfig: false,
    legacyFallbackMode: false,
    readOnly: false,
    loading: false,
    busy: false,
    error: null,
    pickerOpen: false,
    settingsTargetId: null,
    dataRevision: 0,
    tickGeneration: 0,
  };
}

function binarySearchTime(times: readonly number[], targetSec: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = times[mid];
    if (t === undefined) return -1;
    if (t === targetSec) return mid;
    if (t < targetSec) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

const MAX_LIVE_INDICATOR_POINTS = 5000;
const LIVE_INDICATOR_TRIM_TARGET = 4000;

export class IndicatorStore {
  private state: IndicatorStoreState = emptyState();
  private readonly listeners = new Set<() => void>();
  private readonly tickListeners = new Set<(updates: IndicatorTickPoint[]) => void>();
  private readonly trimListeners = new Set<() => void>();
  private apiClient: KandelaApiClient | null = null;
  private lastTarget: IndicatorSyncTarget | null = null;
  private scopeGeneration = 0;
  private computeGeneration = 0;
  private catalogPromise: Promise<void> | null = null;
  private readonly computeCache = new Map<string, Record<string, ComputedIndicatorSeries>>();
  private readonly inflightCompute = new Map<string, Promise<void>>();

  getState = (): IndicatorStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeTickUpdates = (listener: (updates: IndicatorTickPoint[]) => void): (() => void) => {
    this.tickListeners.add(listener);
    return () => {
      this.tickListeners.delete(listener);
    };
  };

  subscribeTrim = (listener: () => void): (() => void) => {
    this.trimListeners.add(listener);
    return () => {
      this.trimListeners.delete(listener);
    };
  };

  setApiClient(client: KandelaApiClient | null): void {
    this.apiClient = client;
  }

  setReadOnly(readOnly: boolean): void {
    if (this.state.readOnly === readOnly) return;
    this.setState({ readOnly });
  }

  openPicker(): void {
    void this.ensureCatalog();
    this.setState({ pickerOpen: true, error: null });
  }

  closePicker(): void {
    this.setState({ pickerOpen: false });
  }

  openSettings(instanceId: string): void {
    void this.ensureCatalog();
    this.setState({ settingsTargetId: instanceId, error: null });
  }

  closeSettings(): void {
    this.setState({ settingsTargetId: null });
  }

  async ensureCatalog(): Promise<void> {
    if (this.state.catalogLoaded || !this.apiClient) return;
    if (this.catalogPromise) {
      await this.catalogPromise;
      return;
    }
    const work = (async () => {
      try {
        const res = await this.apiClient?.getIndicatorCatalog();
        if (res && Array.isArray(res.indicators)) {
          this.setState({
            catalog: res.indicators,
            catalogLoaded: true,
          });
        }
      } catch {
        // Leave catalogLoaded false so retry succeeds once backend is ready
      }
    })();
    this.catalogPromise = work;
    try {
      await work;
    } finally {
      if (this.catalogPromise === work) {
        this.catalogPromise = null;
      }
    }
  }

  async setScope(
    scope: IndicatorScopeRef | null,
    readOnly: boolean,
    syncTarget?: IndicatorSyncTarget | null,
  ): Promise<void> {
    const prev = this.state.scope;
    const sameScope =
      prev !== null &&
      scope !== null &&
      prev.scopeType === scope.scopeType &&
      prev.sessionId === scope.sessionId &&
      prev.symbol === scope.symbol;

    if (syncTarget !== undefined) {
      this.lastTarget = syncTarget;
    }

    if (!scope || !scope.symbol) {
      ++this.scopeGeneration;
      ++this.computeGeneration;
      this.computeCache.clear();
      this.setState({
        scope: null,
        instances: [],
        seriesById: {},
        hasAuthoritativeConfig: false,
        legacyFallbackMode: false,
        readOnly,
        loading: false,
        error: null,
        settingsTargetId: null,
        dataRevision: this.state.dataRevision + 1,
      });
      return;
    }

    if (sameScope && (this.state.hasAuthoritativeConfig || this.state.loading)) {
      this.setReadOnly(readOnly);
      if (this.state.hasAuthoritativeConfig && this.lastTarget) {
        await this.syncCompute(this.lastTarget);
      }
      return;
    }

    const gen = ++this.scopeGeneration;
    this.computeCache.clear();
    this.setState({
      scope,
      readOnly,
      loading: true,
      error: null,
      instances: [],
      seriesById: {},
      hasAuthoritativeConfig: false,
      legacyFallbackMode: false,
      settingsTargetId: null,
      dataRevision: this.state.dataRevision + 1,
    });

    if (!this.apiClient) {
      this.setState({ loading: false });
      return;
    }

    try {
      const [, res] = await Promise.all([
        this.ensureCatalog(),
        this.apiClient.listIndicators({
          scopeType: scope.scopeType,
          symbol: scope.symbol,
          sessionId: scope.sessionId,
          seedDefaults: !readOnly,
        }),
      ]);
      if (gen !== this.scopeGeneration) return;
      if (!res || !Array.isArray(res.instances)) {
        // Unmocked legacy Phase 2 fetch stubs return `{}`; enable fallback strictly for those stubs.
        this.setState({
          loading: false,
          hasAuthoritativeConfig: false,
          legacyFallbackMode: true,
        });
        return;
      }
      this.setState({
        instances: res.instances,
        hasAuthoritativeConfig: true,
        legacyFallbackMode: false,
        loading: false,
        error: null,
        dataRevision: this.state.dataRevision + 1,
      });
      if (this.lastTarget) {
        await this.syncCompute(this.lastTarget);
      }
    } catch (err) {
      if (gen !== this.scopeGeneration) return;
      this.setState({
        loading: false,
        legacyFallbackMode: false,
        error: this.formatError(err),
      });
    }
  }

  async syncCompute(target?: IndicatorSyncTarget | null): Promise<void> {
    if (target) {
      this.lastTarget = target;
    }
    const effective = target ?? this.lastTarget;
    const scope = this.state.scope;
    const client = this.apiClient;
    if (!effective || !scope || !client || !this.state.hasAuthoritativeConfig) {
      return;
    }

    const visibleInstances = this.state.instances.filter((inst) => inst.visible);
    if (visibleInstances.length === 0) {
      if (Object.keys(this.state.seriesById).length > 0) {
        this.setState({
          seriesById: {},
          dataRevision: this.state.dataRevision + 1,
        });
      }
      return;
    }

    const instSig = visibleInstances
      .map((i) => `${i.id}:${i.updated_at_utc}:${JSON.stringify(i.params)}:${JSON.stringify(i.styles)}`)
      .join(',');
    const computeCacheKey =
      effective.asOf == null
        ? [
            scope.scopeType,
            scope.sessionId ?? '',
            scope.symbol,
            effective.timeframe,
            effective.replayId ?? '',
            effective.replayStateKey ?? `n:${effective.barsCount}@${effective.lastBarTimeSec ?? ''}`,
            instSig,
          ].join('|')
        : null;

    if (computeCacheKey) {
      const cached = this.computeCache.get(computeCacheKey);
      if (cached) {
        this.computeCache.delete(computeCacheKey);
        this.computeCache.set(computeCacheKey, cached);
        this.setState({
          seriesById: cloneSeriesRecordMap(cached),
          dataRevision: this.state.dataRevision + 1,
        });
        return;
      }
      const inflight = this.inflightCompute.get(computeCacheKey);
      if (inflight) {
        await inflight;
        return;
      }
    }

    const gen = ++this.computeGeneration;
    const requestedLimit = Math.max(2000, Math.min(10_000, effective.barsCount + 20));
    const toUtc =
      !effective.replayId && effective.lastBarTimeSec
        ? new Date(effective.lastBarTimeSec * 1000).toISOString()
        : null;

    const runFetch = (async () => {
      try {
        const res = await client.computeIndicators({
          scope_type: scope.scopeType,
          session_id: scope.sessionId,
          symbol: scope.symbol,
          timeframe: effective.timeframe,
          limit: requestedLimit,
          replay_id: effective.replayId ?? null,
          to_utc: toUtc,
          as_of: effective.asOf ?? null,
        });
        if (gen !== this.computeGeneration) return;
        if (!res || !Array.isArray(res.items) || !Array.isArray(res.time)) {
          return;
        }

        const nextMap: Record<string, ComputedIndicatorSeries> = {};
        for (const item of res.items) {
          nextMap[item.instance.id] = {
            instanceId: item.instance.id,
            instance: item.instance,
            definition: item.definition,
            times: [...res.time],
            values: cloneSeriesMap(item.series.values ?? {}),
            colors: cloneColorMap(item.series.colors ?? {}),
            displayLabel: item.series.display_label ?? item.instance.name,
            latestValues: { ...(item.series.latest_values ?? {}) },
          };
        }

        if (computeCacheKey) {
          if (this.computeCache.size >= 6) {
            const oldest = this.computeCache.keys().next().value;
            if (oldest !== undefined) this.computeCache.delete(oldest);
          }
          this.computeCache.set(computeCacheKey, cloneSeriesRecordMap(nextMap));
        }

        this.setState({
          seriesById: nextMap,
          dataRevision: this.state.dataRevision + 1,
        });
      } catch (err) {
        if (gen !== this.computeGeneration) return;
        this.setState({ error: this.formatError(err) });
      }
    })();

    if (computeCacheKey) {
      this.inflightCompute.set(computeCacheKey, runFetch);
      try {
        await runFetch;
      } finally {
        this.inflightCompute.delete(computeCacheKey);
      }
    } else {
      await runFetch;
    }
  }

  async addIndicator(
    indicatorType: string,
    overrides?: { params?: Record<string, unknown>; styles?: Record<string, unknown> },
  ): Promise<ChartIndicatorSchema | null> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; indicators cannot be added.' });
      return null;
    }
    const scope = this.state.scope;
    if (!scope || !this.apiClient) return null;

    this.setState({ busy: true, error: null });
    try {
      this.computeCache.clear();
      const created = await this.apiClient.createIndicator({
        scope_type: scope.scopeType,
        session_id: scope.sessionId,
        symbol: scope.symbol,
        indicator_type: indicatorType,
        params: overrides?.params ?? {},
        styles: overrides?.styles ?? {},
        visible: true,
      });
      this.setState({
        busy: false,
        instances: [...this.state.instances, created],
        hasAuthoritativeConfig: true,
        dataRevision: this.state.dataRevision + 1,
      });
      await this.syncCompute();
      return created;
    } catch (err) {
      this.setState({ busy: false, error: this.formatError(err) });
      return null;
    }
  }

  async updateIndicator(
    indicatorId: string,
    patch: IndicatorUpdateRequest,
  ): Promise<ChartIndicatorSchema | null> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; indicators cannot be modified.' });
      return null;
    }
    if (!this.apiClient) return null;
    this.setState({ busy: true, error: null });
    try {
      const updated = await this.apiClient.updateIndicator(indicatorId, patch);
      const nextInstances = this.state.instances.map((inst) =>
        inst.id === indicatorId ? updated : inst,
      );
      const nextSeries = Object.fromEntries(
        Object.entries(this.state.seriesById).filter(([k]) => k !== indicatorId),
      );
      this.setState({
        busy: false,
        instances: nextInstances,
        seriesById: nextSeries,
        dataRevision: this.state.dataRevision + 1,
      });
      if (updated.visible) {
        await this.syncCompute();
      }
      return updated;
    } catch (err) {
      this.setState({ busy: false, error: this.formatError(err) });
      return null;
    }
  }

  async replaceInstances(
    instances: ChartIndicatorSchema[],
    target?: IndicatorSyncTarget | null,
  ): Promise<void> {
    this.setState({
      instances,
      seriesById: {},
      hasAuthoritativeConfig: true,
      legacyFallbackMode: false,
      settingsTargetId: null,
      error: null,
      dataRevision: this.state.dataRevision + 1,
    });
    if (target) {
      this.lastTarget = target;
    }
    await this.syncCompute(target ?? undefined);
  }

  async toggleVisibility(indicatorId: string): Promise<void> {
    const inst = this.state.instances.find((item) => item.id === indicatorId);
    if (!inst) return;
    await this.updateIndicator(indicatorId, { visible: !inst.visible });
  }

  async resetIndicatorToDefaults(indicatorId: string): Promise<ChartIndicatorSchema | null> {
    const inst = this.state.instances.find((item) => item.id === indicatorId);
    if (!inst) return null;
    const def = this.getDefinitionForType(inst.indicator_type);
    if (!def) return null;
    const params: Record<string, unknown> = {};
    const styles: Record<string, unknown> = {};
    for (const spec of def.params_schema ?? []) {
      if (spec.group === 'style') {
        styles[spec.name] = spec.default;
      } else {
        params[spec.name] = spec.default;
      }
    }
    return this.updateIndicator(indicatorId, { params, styles, name: '' });
  }

  async removeIndicator(indicatorId: string): Promise<boolean> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; indicators cannot be removed.' });
      return false;
    }
    if (!this.apiClient) return false;
    this.setState({ busy: true, error: null });
    try {
      const res = await this.apiClient.deleteIndicator(indicatorId);
      if (res.deleted) {
        const nextSeries = Object.fromEntries(
          Object.entries(this.state.seriesById).filter(([k]) => k !== indicatorId),
        );
        this.setState({
          busy: false,
          instances: this.state.instances.filter((item) => item.id !== indicatorId),
          seriesById: nextSeries,
          settingsTargetId:
            this.state.settingsTargetId === indicatorId ? null : this.state.settingsTargetId,
          dataRevision: this.state.dataRevision + 1,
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

  async removeAllIndicators(): Promise<number> {
    if (this.state.readOnly) {
      this.setState({ error: 'Session is read-only; indicators cannot be removed.' });
      return 0;
    }
    const client = this.apiClient;
    const targets = [...this.state.instances];
    if (!client || targets.length === 0) return 0;
    this.setState({ busy: true, error: null });
    let removedCount = 0;
    const removedIds = new Set<string>();
    try {
      for (const inst of targets) {
        const res = await client.deleteIndicator(inst.id);
        if (res.deleted) {
          removedCount += 1;
          removedIds.add(inst.id);
        }
      }
      const nextSeries = Object.fromEntries(
        Object.entries(this.state.seriesById).filter(([k]) => !removedIds.has(k)),
      );
      this.setState({
        busy: false,
        instances: this.state.instances.filter((item) => !removedIds.has(item.id)),
        seriesById: nextSeries,
        settingsTargetId:
          this.state.settingsTargetId && removedIds.has(this.state.settingsTargetId)
            ? null
            : this.state.settingsTargetId,
        dataRevision: this.state.dataRevision + 1,
      });
      return removedCount;
    } catch (err) {
      const nextSeries = Object.fromEntries(
        Object.entries(this.state.seriesById).filter(([k]) => !removedIds.has(k)),
      );
      this.setState({
        busy: false,
        instances: this.state.instances.filter((item) => !removedIds.has(item.id)),
        seriesById: nextSeries,
        error: this.formatError(err),
        dataRevision: this.state.dataRevision + 1,
      });
      return removedCount;
    }
  }

  /**
   * Apply O(1) incremental bar/forming-tail updates emitted by Python backend replay engine.
   */
  applyTickUpdates(updates: IndicatorTickPoint[]): void {
    if (updates.length === 0 || !this.state.hasAuthoritativeConfig) return;
    let changed = false;
    let didTrim = false;

    for (const u of updates) {
      const series = this.state.seriesById[u.indicator_id];
      if (!series) continue;

      const times = series.times;
      const lastIdx = times.length - 1;
      const lastTime = lastIdx >= 0 ? times[lastIdx] : undefined;

      if (lastTime !== undefined && u.time === lastTime) {
        for (const [k, val] of Object.entries(u.values ?? {})) {
          const arr = series.values[k] ?? (series.values[k] = new Array(times.length).fill(null));
          arr[lastIdx] = val ?? null;
        }
        for (const [k, col] of Object.entries(u.colors ?? {})) {
          const arr = series.colors[k] ?? (series.colors[k] = new Array(times.length).fill(null));
          arr[lastIdx] = col ?? null;
        }
      } else if (lastTime === undefined || u.time > lastTime) {
        const prevLen = times.length;
        times.push(u.time);
        for (const [k, arr] of Object.entries(series.values)) {
          const nextVal = u.values?.[k] ?? null;
          arr.push(nextVal);
        }
        for (const [k, val] of Object.entries(u.values ?? {})) {
          if (!series.values[k]) {
            const arr = new Array<number | null>(prevLen).fill(null);
            arr.push(val ?? null);
            series.values[k] = arr;
          }
        }
        for (const [k, arr] of Object.entries(series.colors)) {
          const nextCol = u.colors?.[k] ?? null;
          arr.push(nextCol);
        }
        for (const [k, col] of Object.entries(u.colors ?? {})) {
          if (!series.colors[k]) {
            const arr = new Array<string | null>(prevLen).fill(null);
            arr.push(col ?? null);
            series.colors[k] = arr;
          }
        }
      } else {
        continue;
      }

      if (times.length > MAX_LIVE_INDICATOR_POINTS) {
        const trimCount = times.length - LIVE_INDICATOR_TRIM_TARGET;
        times.splice(0, trimCount);
        for (const arr of Object.values(series.values)) {
          arr.splice(0, trimCount);
        }
        for (const arr of Object.values(series.colors)) {
          arr.splice(0, trimCount);
        }
        didTrim = true;
      }

      series.latestValues = { ...series.latestValues, ...(u.values ?? {}) };
      changed = true;
    }

    if (!changed) return;

    this.state = {
      ...this.state,
      tickGeneration: this.state.tickGeneration + 1,
    };
    if (didTrim) {
      for (const trimListener of this.trimListeners) {
        trimListener();
      }
    }
    // Notify chart series & legends directly so 60Hz ticks skip top-level ChartPage re-renders
    for (const listener of this.tickListeners) {
      listener(updates);
    }
  }

  getDefinitionForType(indicatorType: string): IndicatorDefinitionSchema | undefined {
    const key = indicatorType.trim().toLowerCase();
    return this.state.catalog.find((d) => d.indicator_type.toLowerCase() === key);
  }

  getReadoutValuesAtTime(
    instanceId: string,
    timeSec: number | null,
  ): Record<string, number | null> {
    const series = this.state.seriesById[instanceId];
    if (!series) return {};
    if (timeSec === null) {
      return series.latestValues;
    }
    const idx = binarySearchTime(series.times, timeSec);
    if (idx < 0) return {};
    const out: Record<string, number | null> = {};
    for (const [key, arr] of Object.entries(series.values)) {
      out[key] = arr[idx] ?? null;
    }
    return out;
  }

  private setState(partial: Partial<IndicatorStoreState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private formatError(err: unknown): string {
    if (err instanceof KandelaApiError) return err.message;
    if (err instanceof Error) return err.message;
    return 'Indicator operation failed.';
  }
}

function cloneSeriesMap(
  input: Record<string, Array<number | null>>,
): Record<string, Array<number | null>> {
  const out: Record<string, Array<number | null>> = {};
  for (const [k, arr] of Object.entries(input)) {
    out[k] = [...arr];
  }
  return out;
}

function cloneColorMap(
  input: Record<string, Array<string | null>>,
): Record<string, Array<string | null>> {
  const out: Record<string, Array<string | null>> = {};
  for (const [k, arr] of Object.entries(input)) {
    out[k] = [...arr];
  }
  return out;
}

function cloneSeriesRecordMap(
  input: Record<string, ComputedIndicatorSeries>,
): Record<string, ComputedIndicatorSeries> {
  const out: Record<string, ComputedIndicatorSeries> = {};
  for (const [k, s] of Object.entries(input)) {
    out[k] = {
      ...s,
      times: [...s.times],
      values: cloneSeriesMap(s.values),
      colors: cloneColorMap(s.colors),
      latestValues: { ...s.latestValues },
    };
  }
  return out;
}
