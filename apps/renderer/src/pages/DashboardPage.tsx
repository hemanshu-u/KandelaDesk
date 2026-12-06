import {
  Archive,
  ChevronDown,
  GitCompare,
  Layers,
  Play,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  SessionOpenResponse,
  SessionRecord,
  SessionSortField,
  SessionStatus,
  SessionSummary,
  SessionValidationWarningSchema,
  StrategyListAnalyticsResponse,
  WsEnvelope,
} from '@kandeladesk/shared-types';
import { KandelaApiClient } from '../api/client';
import { NewSessionWizard } from '../components/sessions/NewSessionWizard';
import { SessionCard } from '../components/sessions/SessionCard';
import {
  DeleteSessionModal,
  DuplicateSessionModal,
  SessionResultsModal,
} from '../components/sessions/SessionDialogs';

interface DashboardPageProps {
  apiClient: KandelaApiClient | null;
  displayTimezone: string;
  activeSessionId: string | null;
  showEmptyStateHints?: boolean;
  onSessionOpened: (
    openResponse: SessionOpenResponse,
    warnings: SessionValidationWarningSchema[],
  ) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onResumeActiveChart: () => void;
  onGoToData: () => void;
  onLaunchTour?: () => void;
  onOpenSessionResults?: (sessionId: string) => void;
  onOpenCompare?: (sessionIds?: string[], strategyName?: string | null) => void;
  onSubscribeWs?: (listener: (envelope: WsEnvelope) => void) => () => void;
  onNotify: (variant: 'info' | 'warning' | 'error', title: string, detail?: string) => void;
}

const PAGE_LIMIT = 24;

export function DashboardPage({
  apiClient,
  displayTimezone,
  activeSessionId,
  showEmptyStateHints = true,
  onSessionOpened,
  onSessionDeleted,
  onResumeActiveChart,
  onGoToData,
  onLaunchTour,
  onOpenSessionResults,
  onOpenCompare,
  onSubscribeWs,
  onNotify,
}: DashboardPageProps) {
  const [dashboardTab, setDashboardTab] = useState<'sessions' | 'strategies'>('sessions');
  const [strategyAggregates, setStrategyAggregates] =
    useState<StrategyListAnalyticsResponse | null>(null);
  const [items, setItems] = useState<SessionRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [strategies, setStrategies] = useState<string[]>([]);
  const [stats, setStats] = useState({
    total_sessions: 0,
    active_sessions: 0,
    paused_sessions: 0,
    draft_sessions: 0,
    ended_sessions: 0,
    total_net_pnl: '0.00',
    best_strategy: null as string | null,
    best_strategy_net_pnl: null as string | null,
  });

  // Filters
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<SessionStatus | 'all'>('all');
  const [strategyFilter, setStrategyFilter] = useState<string>('all');
  const [symbolFilter, setSymbolFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SessionSortField>('last_opened');
  const [groupByStrategy, setGroupByStrategy] = useState(false);

  // Archived section
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedItems, setArchivedItems] = useState<SessionRecord[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);

  // Loading & Modals
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [duplicateTarget, setDuplicateTarget] = useState<SessionRecord | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SessionRecord | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [resultsTarget, setResultsTarget] = useState<{
    session: SessionRecord;
    summary: SessionSummary;
  } | null>(null);

  const buildListParams = useCallback(
    () => ({
      status: statusFilter === 'all' ? undefined : statusFilter,
      strategy: strategyFilter === 'all' ? undefined : strategyFilter,
      symbol: symbolFilter === 'all' ? undefined : symbolFilter,
      search: searchText.trim() || undefined,
      includeArchived: false,
      sortBy,
      sortDesc: true,
      limit: PAGE_LIMIT,
      offset,
    }),
    [offset, searchText, sortBy, statusFilter, strategyFilter, symbolFilter],
  );

  const applyListResponses = useCallback(
    (mainRes: Awaited<ReturnType<KandelaApiClient['listSessions']>>, archRes: Awaited<ReturnType<KandelaApiClient['listSessions']>>) => {
      setItems(mainRes.items ?? []);
      setTotal(mainRes.total);
      setStrategies(mainRes.stats?.strategies ?? []);
      setStats({
        total_sessions: mainRes.stats?.total_sessions ?? 0,
        active_sessions: mainRes.stats?.active_sessions ?? 0,
        paused_sessions: mainRes.stats?.paused_sessions ?? 0,
        draft_sessions: mainRes.stats?.draft_sessions ?? 0,
        ended_sessions: mainRes.stats?.ended_sessions ?? 0,
        total_net_pnl: mainRes.stats?.total_net_pnl ?? '0.00',
        best_strategy: mainRes.stats?.best_strategy ?? null,
        best_strategy_net_pnl: mainRes.stats?.best_strategy_net_pnl ?? null,
      });
      setArchivedItems(archRes.items ?? []);
      setArchivedCount(archRes.total);
      setLoadError(null);
    },
    [],
  );

  const loadSessions = useCallback(async () => {
    if (!apiClient) return;
    try {
      const [mainRes, archRes] = await Promise.all([
        apiClient.listSessions(buildListParams()),
        apiClient.listSessions({
          status: 'archived',
          includeArchived: true,
          sortBy: 'last_opened',
          sortDesc: true,
          limit: 50,
          offset: 0,
        }),
      ]);
      applyListResponses(mainRes, archRes);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load sessions.');
    } finally {
      setLoading(false);
    }
  }, [apiClient, applyListResponses, buildListParams]);

  useEffect(() => {
    if (!apiClient) return;
    let cancelled = false;
    void Promise.all([
      apiClient.listSessions(buildListParams()),
      apiClient.listSessions({
        status: 'archived',
        includeArchived: true,
        sortBy: 'last_opened',
        sortDesc: true,
        limit: 50,
        offset: 0,
      }),
    ])
      .then(([mainRes, archRes]) => {
        if (!cancelled) applyListResponses(mainRes, archRes);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load sessions.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient, applyListResponses, buildListParams]);

  // Live refresh on session WS updates
  useEffect(() => {
    if (!onSubscribeWs) return undefined;
    return onSubscribeWs((env) => {
      if (env.channel === 'session.state' || env.channel === 'session.finished') {
        void loadSessions();
      }
    });
  }, [loadSessions, onSubscribeWs]);

  const uniqueSymbols = useMemo(() => {
    const syms = new Set<string>();
    for (const s of items) syms.add(s.symbol);
    return Array.from(syms).sort();
  }, [items]);

  const activeBannerSession = useMemo(() => {
    if (!activeSessionId) return null;
    return items.find((s) => s.id === activeSessionId) ?? null;
  }, [activeSessionId, items]);

  const groupedSections = useMemo(() => {
    if (!groupByStrategy) {
      return [{ strategy: null as string | null, records: items }];
    }
    const groups = new Map<string, SessionRecord[]>();
    for (const item of items) {
      const bucket = groups.get(item.strategy_name) ?? [];
      bucket.push(item);
      groups.set(item.strategy_name, bucket);
    }
    return Array.from(groups.entries()).map(([strategy, records]) => ({ strategy, records }));
  }, [groupByStrategy, items]);

  const handleOpenSession = async (session: SessionRecord) => {
    if (!apiClient) return;
    setBusySessionId(session.id);
    try {
      const res = await apiClient.openSession(session.id);
      onSessionOpened(res, res.warnings ?? []);
    } catch (err) {
      onNotify(
        'error',
        'Could not open session',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setBusySessionId(null);
    }
  };

  const handleViewResults = async (session: SessionRecord) => {
    if (onOpenSessionResults) {
      onOpenSessionResults(session.id);
      return;
    }
    if (!apiClient) return;
    setBusySessionId(session.id);
    try {
      const detail = await apiClient.getSessionDetail(session.id);
      if (detail.session.summary) {
        setResultsTarget({
          session: detail.session,
          summary: detail.session.summary,
        });
      }
    } catch (err) {
      onNotify(
        'error',
        'Failed to load session results',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setBusySessionId(null);
    }
  };

  useEffect(() => {
    if (dashboardTab !== 'strategies' || !apiClient) return;
    void apiClient.getStrategyAggregates().then(setStrategyAggregates).catch(() => undefined);
  }, [apiClient, dashboardTab]);

  const handleRename = async (sessionId: string, newName: string) => {
    if (!apiClient) return;
    await apiClient.updateSession(sessionId, { name: newName });
    await loadSessions();
  };

  const handleArchive = async (session: SessionRecord) => {
    if (!apiClient) return;
    setBusySessionId(session.id);
    try {
      await apiClient.archiveSession(session.id);
      await loadSessions();
      onNotify('info', 'Session archived', `"${session.name}" moved to Archived.`);
    } catch (err) {
      onNotify('error', 'Archive failed', err instanceof Error ? err.message : String(err));
    } finally {
      setBusySessionId(null);
    }
  };

  const handleUnarchive = async (session: SessionRecord) => {
    if (!apiClient) return;
    setBusySessionId(session.id);
    try {
      await apiClient.unarchiveSession(session.id);
      await loadSessions();
      onNotify('info', 'Session restored', `"${session.name}" restored from archive.`);
    } catch (err) {
      onNotify('error', 'Unarchive failed', err instanceof Error ? err.message : String(err));
    } finally {
      setBusySessionId(null);
    }
  };

  const handleResetFilters = () => {
    setSearchText('');
    setStatusFilter('all');
    setStrategyFilter('all');
    setSymbolFilter('all');
    setOffset(0);
  };

  const hasFiltersActive =
    searchText.trim().length > 0 ||
    statusFilter !== 'all' ||
    strategyFilter !== 'all' ||
    symbolFilter !== 'all';

  const netPnlNum = Number(stats.total_net_pnl);

  return (
    <div className="page-container dashboard-page">
      <div className="page-header dashboard-header">
        <div>
          <h1>Dashboard — Backtest Sessions</h1>
          <p className="muted-copy">
            Organize strategies, resume saved replay workspaces, and review historical outcomes.
          </p>
        </div>
        <div className="dashboard-header-actions">
          <div className="unit-toggle-group" role="tablist" aria-label="Dashboard View">
            <button
              type="button"
              role="tab"
              aria-selected={dashboardTab === 'sessions'}
              className={`btn btn-sm ${dashboardTab === 'sessions' ? 'btn-primary' : ''}`}
              onClick={() => setDashboardTab('sessions')}
            >
              Sessions
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={dashboardTab === 'strategies'}
              className={`btn btn-sm ${dashboardTab === 'strategies' ? 'btn-primary' : ''}`}
              onClick={() => setDashboardTab('strategies')}
            >
              Strategies
            </button>
          </div>
          {onOpenCompare && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={items.length < 2}
              onClick={() => onOpenCompare()}
            >
              <GitCompare size={14} aria-hidden="true" />
              <span>Compare</span>
            </button>
          )}
          {activeSessionId && (
            <button type="button" className="btn" onClick={onResumeActiveChart}>
              <Play size={14} aria-hidden="true" />
              <span>
                Resume Session
                {activeBannerSession ? `: ${activeBannerSession.name}` : ''}
              </span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!apiClient}
            onClick={() => setWizardOpen(true)}
          >
            <Plus size={15} aria-hidden="true" />
            <span>New Session</span>
          </button>
        </div>
      </div>

      <section className="dashboard-kpi-grid" aria-label="Session Statistics">
        <div className="kpi-card">
          <div className="metric-label">Total Sessions</div>
          <div className="kpi-value">{stats.total_sessions}</div>
          <div className="kpi-sub">
            {stats.active_sessions} open · {stats.paused_sessions} paused · {stats.ended_sessions}{' '}
            ended
          </div>
        </div>
        <div className="kpi-card">
          <div className="metric-label">Combined Net P&amp;L</div>
          <div className={`kpi-value ${netPnlNum > 0 ? 'pnl-pos' : netPnlNum < 0 ? 'pnl-neg' : ''}`}>
            {netPnlNum > 0 ? '+' : ''}
            {stats.total_net_pnl}
          </div>
          <div className="kpi-sub">Across non-archived sessions</div>
        </div>
        <div className="kpi-card">
          <div className="metric-label">Best Strategy</div>
          <div className="kpi-value">{stats.best_strategy ?? '—'}</div>
          <div className="kpi-sub">
            {stats.best_strategy_net_pnl ? `Net P&L: ${stats.best_strategy_net_pnl}` : 'No trades yet'}
          </div>
        </div>
        <div className="kpi-card">
          <div className="metric-label">Open Workspace</div>
          <div className="kpi-value">
            {activeSessionId ? (activeBannerSession?.symbol ?? 'Active') : 'None'}
          </div>
          <div className="kpi-sub">
            {activeSessionId ? 'Single active session attached' : 'Select or create a session'}
          </div>
        </div>
      </section>

      {dashboardTab === 'strategies' ? (
        <section className="card form-stack" data-testid="dashboard-strategies-view">
          <div className="journal-note-header">
            <div>
              <h2 className="card-title">Strategies Rollup</h2>
              <p className="muted-copy">
                Portfolio summary across all strategies. Global Net P&amp;L:{' '}
                <strong>{strategyAggregates?.all_sessions_summary.net_pnl ?? '0.00'}</strong> ·
                Win Rate:{' '}
                <strong>{strategyAggregates?.all_sessions_summary.win_rate_percent ?? '0.00'}%</strong>{' '}
                · PF:{' '}
                <strong>{strategyAggregates?.all_sessions_summary.profit_factor_display ?? 'n/a'}</strong>
              </p>
            </div>
          </div>
          {!strategyAggregates ? (
            <div className="muted-copy">Loading strategy rollups...</div>
          ) : (strategyAggregates.strategies ?? []).length === 0 ? (
            <div className="empty-state-box">No strategies recorded yet.</div>
          ) : (
            <table className="analytics-mini-table tabular">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th>Sessions</th>
                  <th>Ended</th>
                  <th>Trades</th>
                  <th>Win Rate</th>
                  <th>Profit Factor</th>
                  <th>Net P&amp;L</th>
                  <th>Avg DD %</th>
                  <th>Max DD %</th>
                  <th>Symbols</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(strategyAggregates.strategies ?? []).map((st) => (
                  <tr key={st.strategy_name}>
                    <td><strong>{st.strategy_name}</strong></td>
                    <td>{st.sessions_count}</td>
                    <td>{st.ended_sessions_count}</td>
                    <td>{st.total_trades}</td>
                    <td>{st.win_rate_percent}%</td>
                    <td>{st.profit_factor_display}</td>
                    <td className={Number(st.net_pnl) >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                      {st.net_pnl}
                    </td>
                    <td className="pnl-neg">-{st.avg_drawdown_percent}%</td>
                    <td className="pnl-neg">-{st.max_drawdown_percent}%</td>
                    <td>{(st.symbols ?? []).join(', ')}</td>
                    <td>
                      <div className="actions-row">
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={st.sessions_count < 2 || !onOpenCompare}
                          onClick={() => onOpenCompare?.(st.session_ids, st.strategy_name)}
                        >
                          <GitCompare size={12} aria-hidden="true" />
                          <span>Compare ({st.sessions_count})</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => {
                            setStrategyFilter(st.strategy_name);
                            setDashboardTab('sessions');
                          }}
                        >
                          Filter Sessions
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : (
      <>
      <section className="dashboard-toolbar" aria-label="Session Filters">
        <div className="search-input-wrap">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="text-input text-input-sm search-input-inner"
            placeholder="Search name, strategy, symbol..."
            aria-label="Search sessions"
            value={searchText}
            onChange={(e) => {
              setOffset(0);
              setSearchText(e.target.value);
            }}
          />
        </div>

        <select
          className="select-input select-input-sm"
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => {
            setOffset(0);
            setStatusFilter(e.target.value as SessionStatus | 'all');
          }}
        >
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
          <option value="ended">Ended (Read-Only)</option>
        </select>

        <select
          className="select-input select-input-sm"
          aria-label="Filter by strategy"
          value={strategyFilter}
          onChange={(e) => {
            setOffset(0);
            setStrategyFilter(e.target.value);
          }}
        >
          <option value="all">All strategies</option>
          {strategies.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <select
          className="select-input select-input-sm"
          aria-label="Filter by symbol"
          value={symbolFilter}
          onChange={(e) => {
            setOffset(0);
            setSymbolFilter(e.target.value);
          }}
        >
          <option value="all">All symbols</option>
          {uniqueSymbols.map((sym) => (
            <option key={sym} value={sym}>
              {sym}
            </option>
          ))}
        </select>

        <select
          className="select-input select-input-sm"
          aria-label="Sort sessions"
          value={sortBy}
          onChange={(e) => {
            setOffset(0);
            setSortBy(e.target.value as SessionSortField);
          }}
        >
          <option value="last_opened">Sort: Last opened</option>
          <option value="created">Sort: Created date</option>
          <option value="net_pnl">Sort: Net P&amp;L</option>
        </select>

        <button
          type="button"
          className={`btn btn-sm ${groupByStrategy ? 'btn-active-outline' : ''}`}
          aria-pressed={groupByStrategy}
          onClick={() => setGroupByStrategy((prev) => !prev)}
        >
          <Layers size={14} aria-hidden="true" />
          <span>Group by strategy</span>
        </button>
      </section>

      {loadError && <div className="banner banner-error">{loadError}</div>}

      {loading && items.length === 0 ? (
        <div className="dashboard-loading">Loading sessions...</div>
      ) : items.length === 0 ? (
        hasFiltersActive ? (
          <div className="empty-state-box">
            <h3>No sessions match these filters</h3>
            <p className="muted-copy">Adjust your search or status filter to view saved sessions.</p>
            <button type="button" className="btn" onClick={handleResetFilters}>
              Reset filters
            </button>
          </div>
        ) : (
          <div className="empty-state-box empty-state-hero" data-testid="dashboard-empty-hero">
            <Sparkles size={32} aria-hidden="true" />
            <h2>Start Your First Backtest Session</h2>
            <p className="muted-copy">
              Pick an imported instrument, set your date range and account balance, and replay bar by
              bar with deterministic rewindable trading state.
            </p>
            {showEmptyStateHints && (
              <ol className="empty-quickstart-steps">
                <li>
                  <strong>1. Import Historical Data:</strong> Open Data Manager to validate and index
                  CSV/Parquet bars.
                </li>
                <li>
                  <strong>2. Create a Session:</strong> Choose symbol, date range, starting capital &amp;
                  costs.
                </li>
                <li>
                  <strong>3. Replay &amp; Analyze:</strong> Trade bar-by-bar, draw setups, and inspect
                  metrics.
                </li>
              </ol>
            )}
            <div className="empty-hero-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setWizardOpen(true)}
              >
                <Plus size={15} aria-hidden="true" />
                <span>Create New Session</span>
              </button>
              <button type="button" className="btn" onClick={onGoToData}>
                Manage Imported Data
              </button>
              {onLaunchTour && (
                <button type="button" className="btn" onClick={onLaunchTour}>
                  Launch Guided Tour
                </button>
              )}
            </div>
          </div>
        )
      ) : (
        <div className="session-sections-stack">
          {groupedSections.map((group) => (
            <section key={group.strategy ?? '__flat__'} className="session-group-section">
              {group.strategy && (
                <div className="strategy-group-header">
                  <h2>{group.strategy}</h2>
                  <span className="badge badge-neutral">
                    {group.records.length} session{group.records.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}
              <div className="session-card-grid">
                {group.records.map((session) => (
                  <SessionCard
                    key={session.id}
                    session={session}
                    isOpenSession={session.id === activeSessionId}
                    displayTimezone={displayTimezone}
                    busyAction={busySessionId === session.id ? 'open' : null}
                    onOpen={(s) => void handleOpenSession(s)}
                    onViewResults={(s) => void handleViewResults(s)}
                    onRename={handleRename}
                    onDuplicate={(s) => {
                      setDuplicateError(null);
                      setDuplicateTarget(s);
                    }}
                    onArchive={(s) => void handleArchive(s)}
                    onUnarchive={(s) => void handleUnarchive(s)}
                    onDelete={(s) => {
                      setDeleteError(null);
                      setDeleteTarget(s);
                    }}
                  />
                ))}
              </div>
            </section>
          ))}

          {total > PAGE_LIMIT && (
            <div className="pagination-row">
              <button
                type="button"
                className="btn btn-sm"
                disabled={offset === 0}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
              >
                Previous
              </button>
              <span className="muted-copy">
                Showing {offset + 1}–{Math.min(total, offset + items.length)} of {total}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={offset + items.length >= total}
                onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}

      {archivedCount > 0 && (
        <section className="archived-section">
          <button
            type="button"
            className="archived-toggle-btn"
            aria-expanded={archivedOpen}
            onClick={() => setArchivedOpen((prev) => !prev)}
          >
            <div className="archived-toggle-left">
              <Archive size={14} aria-hidden="true" />
              <span>Archived Sessions ({archivedCount})</span>
            </div>
            <ChevronDown
              size={15}
              className={archivedOpen ? 'rotate-180' : ''}
              aria-hidden="true"
            />
          </button>

          {archivedOpen && (
            <div className="session-card-grid archived-grid">
              {archivedItems.map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  isOpenSession={false}
                  displayTimezone={displayTimezone}
                  busyAction={busySessionId === session.id ? 'open' : null}
                  onOpen={(s) => void handleOpenSession(s)}
                  onViewResults={(s) => void handleViewResults(s)}
                  onRename={handleRename}
                  onDuplicate={(s) => {
                    setDuplicateError(null);
                    setDuplicateTarget(s);
                  }}
                  onArchive={(s) => void handleArchive(s)}
                  onUnarchive={(s) => void handleUnarchive(s)}
                  onDelete={(s) => {
                    setDeleteError(null);
                    setDeleteTarget(s);
                  }}
                />
              ))}
            </div>
          )}
        </section>
      )}
      </>
      )}

      {wizardOpen && apiClient && (
        <NewSessionWizard
          apiClient={apiClient}
          displayTimezone={displayTimezone}
          existingStrategies={strategies}
          onClose={() => setWizardOpen(false)}
          onGoToData={() => {
            setWizardOpen(false);
            onGoToData();
          }}
          onNotify={onNotify}
          onSessionOpened={(openRes, warnings) => {
            setWizardOpen(false);
            onSessionOpened(openRes, warnings);
          }}
        />
      )}

      {duplicateTarget && apiClient && (
        <DuplicateSessionModal
          session={duplicateTarget}
          displayTimezone={displayTimezone}
          busy={busySessionId === duplicateTarget.id}
          error={duplicateError}
          onClose={() => setDuplicateTarget(null)}
          onConfirm={async (payload) => {
            setBusySessionId(duplicateTarget.id);
            setDuplicateError(null);
            try {
              const res = await apiClient.duplicateSession(duplicateTarget.id, payload);
              setDuplicateTarget(null);
              await loadSessions();
              onNotify('info', 'Session duplicated', `Created "${res.session.name}".`);
            } catch (err) {
              setDuplicateError(err instanceof Error ? err.message : 'Failed to duplicate.');
            } finally {
              setBusySessionId(null);
            }
          }}
        />
      )}

      {deleteTarget && apiClient && (
        <DeleteSessionModal
          session={deleteTarget}
          busy={busySessionId === deleteTarget.id}
          error={deleteError}
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            setBusySessionId(deleteTarget.id);
            setDeleteError(null);
            try {
              const removedId = deleteTarget.id;
              const removedName = deleteTarget.name;
              await apiClient.deleteSession(removedId);
              onSessionDeleted?.(removedId);
              setDeleteTarget(null);
              await loadSessions();
              onNotify('info', 'Session deleted', `"${removedName}" was permanently deleted.`);
            } catch (err) {
              setDeleteError(err instanceof Error ? err.message : 'Failed to delete session.');
            } finally {
              setBusySessionId(null);
            }
          }}
        />
      )}

      {resultsTarget && (
        <SessionResultsModal
          session={resultsTarget.session}
          summary={resultsTarget.summary}
          onClose={() => setResultsTarget(null)}
          onViewReadOnly={() => {
            const target = resultsTarget.session;
            setResultsTarget(null);
            void handleOpenSession(target);
          }}
          onDuplicate={() => {
            const target = resultsTarget.session;
            setResultsTarget(null);
            setDuplicateError(null);
            setDuplicateTarget(target);
          }}
          onBackToDashboard={() => setResultsTarget(null)}
        />
      )}
    </div>
  );
}
