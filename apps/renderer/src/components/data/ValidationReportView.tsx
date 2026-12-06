import { useState } from 'react';
import type {
  KandelaDesktopBridge,
  SymbolLibraryDetailResponse,
  SymbolLibrarySummary,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import { saveTextReport } from '../../utils/exportDownload';
import { formatDualTimestamp } from '../../utils/timezone';

interface ValidationReportViewProps {
  apiClient: KandelaApiClient;
  bridge: KandelaDesktopBridge | undefined;
  displayTimezone: string;
  symbols: SymbolLibrarySummary[];
  selectedSymbol: string | null;
  detail: SymbolLibraryDetailResponse | null;
  onSelectSymbol: (symbol: string) => void;
  onRefresh: () => Promise<void>;
}

function severityBadgeClass(sev: string): string {
  if (sev === 'error') return 'badge badge-error';
  if (sev === 'warning') return 'badge badge-warn';
  return 'badge badge-ok';
}

export function ValidationReportView({
  apiClient,
  bridge,
  displayTimezone,
  symbols,
  selectedSymbol,
  detail,
  onSelectSymbol,
  onRefresh,
}: ValidationReportViewProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | 'error' | 'warning' | 'info'>('all');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleExport = async (symbol: string, format: 'json' | 'csv') => {
    setBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const text = await apiClient.exportValidationReport(symbol, format);
      const saved = await saveTextReport(
        bridge,
        `${symbol}_validation_report.${format}`,
        text,
        format,
      );
      if (saved.ok) {
        setStatusMsg(`Exported validation report to ${saved.path ?? format.toUpperCase()}.`);
      } else if (saved.error) {
        setErrorMsg(saved.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevalidate = async (symbol: string) => {
    setBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      await apiClient.revalidateSymbol(symbol);
      setStatusMsg(`Completed re-validation for ${symbol}.`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Re-validation failed.');
    } finally {
      setBusy(false);
    }
  };

  if (symbols.length === 0) {
    return (
      <section className="card">
        <h2 className="card-title">No Data Validated Yet</h2>
        <p className="page-subtitle">
          Import at least one dataset to inspect quality scores, issues, and quarantined rows.
        </p>
      </section>
    );
  }

  const filteredIssues = (detail?.issues ?? []).filter(
    (item) => severityFilter === 'all' || item.severity === severityFilter,
  );

  return (
    <div className="stack-md">
      {statusMsg && (
        <div className="banner banner-warn" style={{ borderRadius: 6 }}>
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="banner banner-error" style={{ borderRadius: 6 }}>
          <span>{errorMsg}</span>
        </div>
      )}

      <section className="card">
        <div className="actions-row" style={{ justifyContent: 'space-between' }}>
          <div className="actions-row">
            <label className="field-label" htmlFor="val-symbol-select">
              Symbol
            </label>
            <select
              id="val-symbol-select"
              className="select"
              value={selectedSymbol ?? ''}
              onChange={(e) => onSelectSymbol(e.target.value)}
            >
              {symbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol} ({s.overall_quality_score.toFixed(1)}/100)
                </option>
              ))}
            </select>

            <label className="field-label" htmlFor="val-severity-select">
              Severity
            </label>
            <select
              id="val-severity-select"
              className="select"
              value={severityFilter}
              onChange={(e) =>
                setSeverityFilter(e.target.value as 'all' | 'error' | 'warning' | 'info')
              }
            >
              <option value="all">All Severities ({detail?.issues.length ?? 0})</option>
              <option value="error">Errors</option>
              <option value="warning">Warnings</option>
              <option value="info">Info</option>
            </select>
          </div>

          {detail && (
            <div className="actions-row">
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleRevalidate(detail.summary.symbol)}
              >
                Re-validate
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleExport(detail.summary.symbol, 'json')}
              >
                Export JSON
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleExport(detail.summary.symbol, 'csv')}
              >
                Export CSV
              </button>
            </div>
          )}
        </div>
      </section>

      {detail && (
        <>
          <section className="card stack-md">
            <h2 className="card-title">
              <span>Segment Quality Score Breakdown</span>
              <span className="mono">
                Weighted Overall: {detail.summary.overall_quality_score.toFixed(1)} / 100
              </span>
            </h2>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Segment</th>
                    <th>Integrity (35)</th>
                    <th>Completeness (30)</th>
                    <th>Consistency (20)</th>
                    <th>Richness (15)</th>
                    <th>Total</th>
                    <th>Deductions</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.segments.map((seg) => {
                    const qb = seg.quality_breakdown;
                    return (
                      <tr key={seg.segment_id}>
                        <td className="mono">
                          {seg.native_resolution} — {seg.source_name}
                        </td>
                        <td className="mono">{qb ? qb.integrity_score.toFixed(1) : '—'}</td>
                        <td className="mono">{qb ? qb.completeness_score.toFixed(1) : '—'}</td>
                        <td className="mono">{qb ? qb.consistency_score.toFixed(1) : '—'}</td>
                        <td className="mono">{qb ? qb.richness_score.toFixed(1) : '—'}</td>
                        <td className="mono">
                          <strong>{seg.quality_score.toFixed(1)}</strong>
                        </td>
                        <td>
                          {qb && qb.deductions && qb.deductions.length > 0
                            ? qb.deductions.join('; ')
                            : 'None'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card stack-md">
            <h2 className="card-title">
              <span>Validation Findings ({filteredIssues.length})</span>
            </h2>
            {filteredIssues.length === 0 ? (
              <p className="muted-note">No issues match the selected filter.</p>
            ) : (
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Severity</th>
                      <th>Type</th>
                      <th>Start</th>
                      <th>End</th>
                      <th>Count</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredIssues.slice(0, 200).map((issue) => {
                      const sFmt = formatDualTimestamp(issue.start_utc, displayTimezone);
                      const eFmt = formatDualTimestamp(issue.end_utc, displayTimezone);
                      return (
                        <tr key={issue.id}>
                          <td>
                            <span className={severityBadgeClass(issue.severity)}>
                              {issue.severity}
                            </span>
                          </td>
                          <td className="mono">{issue.type}</td>
                          <td>
                            <div className="mono">{sFmt.display}</div>
                            {issue.start_utc && (
                              <div className="muted-note mono">UTC: {sFmt.utc}</div>
                            )}
                          </td>
                          <td>
                            <div className="mono">{eFmt.display}</div>
                            {issue.end_utc && (
                              <div className="muted-note mono">UTC: {eFmt.utc}</div>
                            )}
                          </td>
                          <td className="mono">{issue.count}</td>
                          <td className="mono" style={{ maxWidth: 320, wordBreak: 'break-word' }}>
                            {JSON.stringify(issue.details)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card stack-md">
            <h2 className="card-title">
              <span>
                Quarantined Rows (showing {detail.quarantined_rows.length} of{' '}
                {detail.quarantined_total})
              </span>
            </h2>
            {detail.quarantined_rows.length === 0 ? (
              <p className="muted-note">No rows were rejected into quarantine for this symbol.</p>
            ) : (
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Row #</th>
                      <th>Raw Time</th>
                      <th>UTC Time</th>
                      <th>Reason</th>
                      <th>Raw Row</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.quarantined_rows.map((qr) => {
                      const tFmt = formatDualTimestamp(qr.time_utc, displayTimezone);
                      return (
                        <tr key={qr.id}>
                          <td className="mono">{qr.row_number ?? '—'}</td>
                          <td className="mono">{qr.raw_time ?? '—'}</td>
                          <td>
                            <div className="mono">{tFmt.display}</div>
                            {qr.time_utc && <div className="muted-note mono">UTC: {tFmt.utc}</div>}
                          </td>
                          <td>{qr.reason}</td>
                          <td className="mono" style={{ maxWidth: 320, wordBreak: 'break-word' }}>
                            {JSON.stringify(qr.raw_row)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
