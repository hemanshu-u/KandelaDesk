import { ArrowLeft, GitCompare, Trophy } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  CompareSessionsResponse,
  SessionRecord,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import { AnalyticsCompareEquityChart } from './AnalyticsCanvasCharts';

export interface CompareSessionsViewProps {
  apiClient: KandelaApiClient;
  initialSessionIds?: string[];
  initialStrategyName?: string | null;
  uiTheme: 'dark' | 'light';
  onBack: () => void;
  onOpenResults?: (sessionId: string) => void;
}

export function CompareSessionsView({
  apiClient,
  initialSessionIds,
  initialStrategyName = null,
  uiTheme,
  onBack,
  onOpenResults,
}: CompareSessionsViewProps) {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>(initialSessionIds ?? []);
  const [selectedStrategy, setSelectedStrategy] = useState<string>(initialStrategyName ?? '');
  const [comparison, setComparison] = useState<CompareSessionsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void apiClient.listSessions({ limit: 500, offset: 0 }).then((res) => {
      const items = res.items ?? [];
      setSessions(items);
      if ((!initialSessionIds || initialSessionIds.length < 2) && initialStrategyName) {
        const stratIds = items
          .filter((s) => s.strategy_name.toLowerCase() === initialStrategyName.toLowerCase())
          .map((s) => s.id);
        if (stratIds.length >= 2) {
          setSelectedIds(stratIds);
        }
      }
    });
  }, [apiClient, initialSessionIds, initialStrategyName]);

  const runCompare = useCallback(
    async (ids: string[], stratName?: string) => {
      if (stratName) {
        setLoading(true);
        setError(null);
        try {
          const res = await apiClient.compareSessions({ strategy_name: stratName });
          setComparison(res);
          setSelectedIds((res.sessions ?? []).map((s) => s.session_id));
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to compare strategy.');
        } finally {
          setLoading(false);
        }
        return;
      }

      if (ids.length < 2) {
        setComparison(null);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.compareSessions({ session_ids: ids });
        setComparison(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to compare selected sessions.');
      } finally {
        setLoading(false);
      }
    },
    [apiClient],
  );

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      if (selectedStrategy) {
        void runCompare([], selectedStrategy);
      } else if (selectedIds.length >= 2) {
        void runCompare(selectedIds);
      } else {
        setComparison(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [runCompare, selectedIds, selectedStrategy]);

  const uniqueStrategies = Array.from(new Set(sessions.map((s) => s.strategy_name))).sort();

  const toggleId = (id: string) => {
    setSelectedStrategy('');
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <div className="page-container compare-page" data-testid="compare-sessions-page">
      <header className="results-header">
        <div className="results-header-left">
          <button type="button" className="btn btn-sm" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back</span>
          </button>
          <div>
            <h1>Compare Sessions &amp; Strategies</h1>
            <p className="muted-copy">
              Overlay normalized percentage equity curves and compare metrics with best/worst highlights.
            </p>
          </div>
        </div>
      </header>

      <section className="card form-stack">
        <div className="compare-controls-row">
          <label className="field-label" style={{ minWidth: 220 }}>
            <span>Compare all runs of strategy</span>
            <select
              className="select-input"
              aria-label="Compare by strategy"
              value={selectedStrategy}
              onChange={(e) => setSelectedStrategy(e.target.value)}
            >
              <option value="">Custom session pick...</option>
              {uniqueStrategies.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>
          <span className="muted-copy">
            Selected: <strong>{selectedIds.length}</strong> session(s) (minimum 2 required)
          </span>
        </div>

        <div className="compare-session-chips">
          {sessions.map((s) => {
            const checked = selectedIds.includes(s.id);
            return (
              <label
                key={s.id}
                className={`mistake-toggle-chip ${checked ? 'checked' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleId(s.id)}
                />
                <span>
                  {s.name} ({s.strategy_name} · {s.summary?.net_pnl ?? '0.00'})
                </span>
              </label>
            );
          })}
        </div>
      </section>

      {error && <div className="banner banner-error">{error}</div>}
      {loading && <div className="muted-copy">Comparing sessions...</div>}

      {!comparison && !loading && !error && (
        <div className="empty-state-box">
          <GitCompare size={24} aria-hidden="true" />
          <h3>Select 2 or more sessions to compare</h3>
          <p className="muted-copy">
            Check two sessions above or pick a strategy to overlay curves side by side.
          </p>
        </div>
      )}

      {comparison && (
        <>
          <section className="card">
            <h3 className="card-title">Normalized Return Equity Overlay (%)</h3>
            <AnalyticsCompareEquityChart curves={comparison.sessions ?? []} uiTheme={uiTheme} />
          </section>

          <section className="card compare-table-wrap">
            <h3 className="card-title">Side-by-Side Metric Comparison</h3>
            <table className="analytics-mini-table tabular">
              <thead>
                <tr>
                  <th>Metric</th>
                  {(comparison.sessions ?? []).map((sess) => (
                    <th key={sess.session_id}>
                      {onOpenResults ? (
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => onOpenResults(sess.session_id)}
                        >
                          {sess.session_name}
                        </button>
                      ) : (
                        sess.session_name
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(comparison.comparison_rows ?? []).map((row) => (
                  <tr key={row.metric_key}>
                    <td><strong>{row.label}</strong></td>
                    {(row.cells ?? []).map((cell) => (
                      <td
                        key={cell.session_id}
                        className={
                          cell.is_best
                            ? 'compare-cell-best'
                            : cell.is_worst
                              ? 'compare-cell-worst'
                              : ''
                        }
                      >
                        {cell.is_best && (
                          <Trophy size={11} aria-hidden="true" style={{ marginRight: 4 }} />
                        )}
                        {cell.value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
