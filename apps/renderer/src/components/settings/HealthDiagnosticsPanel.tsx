import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  FolderOpen,
  RefreshCw,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  IntegrityRepairAction,
  IntegrityReport,
  IntegrityStatus,
  KandelaDesktopBridge,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';

interface HealthDiagnosticsPanelProps {
  apiClient?: KandelaApiClient | null;
  bridge?: KandelaDesktopBridge;
  onNavigateToBackups?: () => void;
}

function statusBadgeClass(status: IntegrityStatus): string {
  if (status === 'error') return 'badge badge-error';
  if (status === 'warning') return 'badge badge-warn';
  return 'badge badge-ok';
}

function statusLabel(status: IntegrityStatus): string {
  if (status === 'error') return 'Issues Detected';
  if (status === 'warning') return 'Warnings';
  return 'Healthy';
}

export function HealthDiagnosticsPanel({
  apiClient = null,
  bridge,
  onNavigateToBackups,
}: HealthDiagnosticsPanelProps) {
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!apiClient || typeof apiClient.getIntegrityReport !== 'function') return undefined;
    let cancelled = false;
    void apiClient
      .getIntegrityReport()
      .then((res) => {
        if (!cancelled) {
          setReport(res && Array.isArray(res.checks) ? res : null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReport(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient]);

  const handleRerunChecks = async () => {
    if (!apiClient) return;
    setBusyAction('scan');
    setFeedback(null);
    try {
      const next = await apiClient.runIntegrityChecks();
      const checks = next.checks ?? [];
      const issues = next.issues ?? [];
      setReport(next);
      setFeedback({
        kind: next.status === 'error' ? 'err' : 'ok',
        text:
          next.status === 'ok'
            ? `All ${checks.length} integrity checks passed in ${next.duration_ms} ms.`
            : `Completed checks (${next.duration_ms} ms): ${issues.length} issue(s) flagged.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to run integrity checks.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSafeRepair = async (action: IntegrityRepairAction) => {
    if (!apiClient) return;
    setBusyAction(action);
    setFeedback(null);
    try {
      const res = await apiClient.runIntegrityRepair(action);
      setReport(res.report);
      setFeedback({
        kind: res.ok ? 'ok' : 'err',
        text: res.summary,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Repair operation failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="field-group" data-testid="advanced-health-panel">
      <div
        className="actions-row"
        style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
      >
        <div className="actions-row" style={{ alignItems: 'center', gap: 8 }}>
          <Activity size={16} aria-hidden="true" />
          <h3 className="settings-subtitle" style={{ margin: 0 }}>
            Health &amp; Data Integrity
          </h3>
          {report && (
            <span className={statusBadgeClass(report.status)} data-testid="health-overall-badge">
              {statusLabel(report.status)}
            </span>
          )}
        </div>

        <div className="actions-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="health-rerun-btn"
            disabled={!apiClient || busyAction !== null}
            onClick={() => void handleRerunChecks()}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{busyAction === 'scan' ? 'Checking...' : 'Run Integrity Checks'}</span>
          </button>

          {bridge?.openLogsFolder && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="health-open-logs-btn"
              onClick={() => void bridge.openLogsFolder()}
            >
              <FolderOpen size={13} aria-hidden="true" />
              <span>Open Logs &amp; Crash Reports</span>
            </button>
          )}
        </div>
      </div>

      <p className="muted-copy" style={{ margin: '6px 0 8px' }}>
        Startup checks verify SQLite integrity, session state checksums, Parquet readability, and
        referenced attachments in the background. Safe repairs never delete your sessions or trades.
      </p>

      {report ? (
        <div className="stack-sm">
          {report.last_checked_at_utc && (
            <div className="muted-note" style={{ fontSize: 12 }}>
              Last checked:{' '}
              {new Date(report.last_checked_at_utc)
                .toISOString()
                .replace('T', ' ')
                .slice(0, 19)}{' '}
              UTC ({report.duration_ms} ms)
            </div>
          )}

          <div style={{ display: 'grid', gap: 8 }}>
            {(report.checks ?? []).map((chk) => (
              <div
                key={chk.id}
                data-testid={`health-check-${chk.id}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  padding: '8px 10px',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 6,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{chk.label}</div>
                  <div className="muted-note" style={{ fontSize: 12 }}>
                    {chk.summary}
                  </div>
                </div>
                <span className={statusBadgeClass(chk.status)}>
                  {chk.status === 'ok' && <CheckCircle2 size={12} aria-hidden="true" />}
                  {chk.status === 'warning' && <AlertTriangle size={12} aria-hidden="true" />}
                  {chk.status === 'error' && <XCircle size={12} aria-hidden="true" />}
                  <span style={{ marginLeft: 4 }}>
                    {chk.status === 'ok' ? 'OK' : chk.status === 'warning' ? 'Warning' : 'Error'}
                  </span>
                </span>
              </div>
            ))}
          </div>

          {(report.issues ?? []).length > 0 && (
            <div className="banner banner-warn" style={{ marginTop: 6 }} data-testid="health-issues-list">
              <div className="banner-body">
                <strong>Detected Findings ({(report.issues ?? []).length})</strong>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {(report.issues ?? []).map((issue, idx) => (
                    <li key={`${issue.code}-${idx}`} style={{ marginBottom: 4 }}>
                      <span>{issue.message}</span>
                      {issue.repair_hint && (
                        <span className="muted-note"> — {issue.repair_hint}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      ) : (
        <p className="muted-copy" data-testid="health-unavailable-msg">
          Connect to the local backend to view startup integrity diagnostics.
        </p>
      )}

      <div className="actions-row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 8 }}>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="health-repair-cache-btn"
          disabled={!apiClient || busyAction !== null}
          onClick={() => void handleSafeRepair('rebuild_candle_cache')}
        >
          <Wrench size={13} aria-hidden="true" />
          <span>
            {busyAction === 'rebuild_candle_cache' ? 'Rebuilding...' : 'Rebuild Candle Caches'}
          </span>
        </button>

        <button
          type="button"
          className="btn btn-sm"
          data-testid="health-repair-reindex-btn"
          disabled={!apiClient || busyAction !== null}
          onClick={() => void handleSafeRepair('reindex_and_recover')}
        >
          <Wrench size={13} aria-hidden="true" />
          <span>
            {busyAction === 'reindex_and_recover'
              ? 'Re-indexing...'
              : 'Re-index & Recover Session Blobs'}
          </span>
        </button>

        {onNavigateToBackups && (
          <button
            type="button"
            className="btn btn-sm"
            data-testid="health-goto-backups-btn"
            onClick={onNavigateToBackups}
          >
            <Archive size={13} aria-hidden="true" />
            <span>Restore from Backup...</span>
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`banner ${feedback.kind === 'ok' ? 'banner-info' : 'banner-error'}`}
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          style={{ marginTop: 8 }}
          data-testid="health-feedback"
        >
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  );
}
