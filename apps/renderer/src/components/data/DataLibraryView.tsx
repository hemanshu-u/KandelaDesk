import { useState } from 'react';
import type {
  KandelaDesktopBridge,
  ResolutionCoverageSegment,
  SourceSeamSummary,
  SymbolLibraryDetailResponse,
  SymbolLibrarySummary,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import { saveTextReport } from '../../utils/exportDownload';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';
import { formatDualTimestamp } from '../../utils/timezone';
import { ImportGuideCard } from './ImportGuideCard';

interface DataLibraryViewProps {
  apiClient: KandelaApiClient;
  bridge: KandelaDesktopBridge | undefined;
  displayTimezone: string;
  symbols: SymbolLibrarySummary[];
  selectedSymbol: string | null;
  detail: SymbolLibraryDetailResponse | null;
  loading: boolean;
  onSelectSymbol: (symbol: string) => void;
  onRefresh: () => Promise<void>;
  onOpenImportWizard: () => void;
  onOpenValidationTab: (symbol: string) => void;
}

function qualityBadgeClass(score: number): string {
  if (score >= 85) return 'badge badge-ok';
  if (score >= 60) return 'badge badge-warn';
  return 'badge badge-error';
}

function CoverageTimeline({
  segments,
  seams,
  displayTimezone,
}: {
  segments: ResolutionCoverageSegment[];
  seams: SourceSeamSummary[];
  displayTimezone: string;
}) {
  if (segments.length === 0) {
    return <p className="muted-note">No stored segments.</p>;
  }

  const starts = segments.map((s) => new Date(s.start_utc).getTime());
  const ends = segments.map((s) => new Date(s.end_utc).getTime());
  const minMs = Math.min(...starts);
  const maxMs = Math.max(...ends);
  const spanMs = Math.max(1, maxMs - minMs);

  return (
    <div className="stack-md">
      <div className="coverage-bar" aria-label="Resolution coverage timeline">
        {segments.map((seg) => {
          const sMs = new Date(seg.start_utc).getTime();
          const eMs = new Date(seg.end_utc).getTime();
          const leftPct = Math.max(0, ((sMs - minMs) / spanMs) * 100);
          const widthPct = Math.max(2, Math.min(100 - leftPct, ((eMs - sMs) / spanMs) * 100));
          const rangeDisp = formatDualTimestamp(seg.start_utc, displayTimezone);
          const endDisp = formatDualTimestamp(seg.end_utc, displayTimezone);
          const tooltip = `${seg.native_resolution} | ${seg.source_name} | ${rangeDisp.display} -> ${endDisp.display} (UTC: ${rangeDisp.utc} -> ${endDisp.utc}) | ${seg.row_count.toLocaleString()} bars | ${seg.is_active ? 'Active' : 'Shadowed'}`;

          return (
            <div
              key={seg.segment_id}
              className={`coverage-seg res-${seg.native_resolution} ${seg.is_active ? '' : 'inactive'}`}
              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              title={tooltip}
            >
              {widthPct >= 6 ? `${seg.native_resolution}` : ''}
            </div>
          );
        })}
      </div>

      <div className="actions-row" style={{ fontSize: 11.5 }}>
        <span className="muted-note">Legend:</span>
        {['1m', '5m', '15m', '30m', '1H', '4H', '1D'].map((res) => (
          <span key={res} className="actions-row" style={{ gap: 4 }}>
            <span
              className={`res-${res}`}
              style={{ width: 10, height: 10, display: 'inline-block', borderRadius: 2 }}
            />
            <span>{res}</span>
          </span>
        ))}
        {seams.length > 0 && (
          <span className="muted-note">| Seams tracked: {seams.length}</span>
        )}
      </div>
    </div>
  );
}

export function DataLibraryView({
  apiClient,
  bridge,
  displayTimezone,
  symbols,
  selectedSymbol,
  detail,
  loading,
  onSelectSymbol,
  onRefresh,
  onOpenImportWizard,
  onOpenValidationTab,
}: DataLibraryViewProps) {
  const [priorityDrafts, setPriorityDrafts] = useState<Record<string, string>>({});
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSavePriority = async (sourceId: string, fallbackPriority: number) => {
    const raw = priorityDrafts[sourceId] ?? String(fallbackPriority);
    const parsed = Number.parseInt(raw, 10);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 10_000) {
      setActionError('Priority must be an integer between 0 and 10000.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionStatus(null);
    try {
      await apiClient.updateSourcePriority(sourceId, parsed);
      setActionStatus(`Updated source priority to ${parsed} and reconciled overlaps.`);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update source priority.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevalidate = async (symbol: string) => {
    setBusy(true);
    setActionError(null);
    setActionStatus(null);
    try {
      const res = await apiClient.revalidateSymbol(symbol);
      setActionStatus(
        `Re-validated ${res.revalidated_segments.length} segment(s) for ${symbol}.`,
      );
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to re-validate symbol.');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (symbol: string, format: 'json' | 'csv') => {
    setBusy(true);
    setActionError(null);
    setActionStatus(null);
    try {
      const content = await apiClient.exportValidationReport(symbol, format);
      const saved = await saveTextReport(
        bridge,
        `${symbol}_validation_report.${format}`,
        content,
        format,
      );
      if (saved.ok) {
        setActionStatus(`Exported validation report to ${saved.path ?? format.toUpperCase()}.`);
      } else if (saved.error) {
        setActionError(saved.error);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to export report.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSymbol = async (symbol: string) => {
    if (deleteConfirmText.trim().toUpperCase() !== symbol) {
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionStatus(null);
    try {
      const res = await apiClient.deleteSymbolData(symbol);
      setDeleteConfirmText('');
      setActionStatus(
        `Deleted market data for ${res.symbol} (${res.deleted_parquet_files} Parquet file(s)).`,
      );
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete symbol data.');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadSampleData = async () => {
    setBusy(true);
    setActionError(null);
    setActionStatus(null);
    try {
      const res = await apiClient.loadSampleData();
      setActionStatus(
        `Loaded ${res.summary.symbol} (${res.status.row_count.toLocaleString()} bars — ${SYNTHETIC_SAMPLE_NOTICE}).`,
      );
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to load synthetic sample data.');
    } finally {
      setBusy(false);
    }
  };

  if (!loading && symbols.length === 0) {
    return (
      <div className="stack-md">
        <section className="card stack-md">
          <h2 className="card-title">Data Library Empty</h2>
          <p className="page-subtitle" style={{ margin: 0 }}>
            No historical datasets have been imported yet. Import your own 1m CSV or Parquet files,
            or load a built-in deterministic synthetic sample dataset to try replay &amp; charting right away.
          </p>
          {actionError && (
            <div className="banner banner-error" style={{ borderRadius: 6 }}>
              <span>{actionError}</span>
            </div>
          )}
          <div className="actions-row" style={{ flexWrap: 'wrap', gap: 10 }}>
            <button type="button" className="btn btn-primary" onClick={onOpenImportWizard}>
              Open Import Wizard
            </button>
            <button
              type="button"
              className="btn"
              data-testid="load-sample-data-btn"
              disabled={busy}
              onClick={() => void handleLoadSampleData()}
            >
              {busy ? 'Loading sample data...' : 'Load sample data'}
            </button>
            <span className="muted-note" style={{ fontSize: 12 }}>
              <code>SAMPLE_XAUUSD</code> · 3 months of 1m bars ({SYNTHETIC_SAMPLE_NOTICE}; removable in Settings &gt; Data)
            </span>
          </div>
        </section>

        <ImportGuideCard />
      </div>
    );
  }

  return (
    <div className="stack-md">
      {actionStatus && (
        <div className="banner banner-warn" style={{ borderRadius: 6 }}>
          <span>{actionStatus}</span>
        </div>
      )}
      {actionError && (
        <div className="banner banner-error" style={{ borderRadius: 6 }}>
          <span>{actionError}</span>
        </div>
      )}

      <section className="card">
        <div className="card-title">
          <span>Imported Symbols ({symbols.length})</span>
          <div className="actions-row">
            <button type="button" className="btn btn-sm" onClick={() => void onRefresh()}>
              Refresh
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenImportWizard}
            >
              + Import Data
            </button>
          </div>
        </div>

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Native Resolutions</th>
                <th>Coverage Range</th>
                <th>Total Bars</th>
                <th>Spread / Vol</th>
                <th>Quality</th>
              </tr>
            </thead>
            <tbody>
              {symbols.map((sym) => {
                const startFmt = formatDualTimestamp(sym.start_utc, displayTimezone);
                const endFmt = formatDualTimestamp(sym.end_utc, displayTimezone);
                const isSelected = sym.symbol === selectedSymbol;
                return (
                  <tr
                    key={sym.symbol}
                    style={{
                      backgroundColor: isSelected ? 'var(--accent-muted)' : undefined,
                      cursor: 'pointer',
                    }}
                    onClick={() => onSelectSymbol(sym.symbol)}
                  >
                    <td>
                      <strong>{sym.symbol}</strong>
                      {isSyntheticSymbolLabel(sym.symbol, {
                        isSynthetic: sym.is_synthetic,
                        displayName: sym.instrument?.display_name,
                      }) && (
                        <div style={{ marginTop: 2 }}>
                          <span className="badge badge-warn" data-testid={`synthetic-badge-${sym.symbol}`}>
                            {sym.synthetic_notice ?? SYNTHETIC_SAMPLE_NOTICE}
                          </span>
                        </div>
                      )}
                      <div className="muted-note">
                        {sym.instrument?.asset_class ?? 'unregistered'}
                      </div>
                    </td>
                    <td className="mono">{sym.resolutions.join(', ')}</td>
                    <td>
                      <div className="mono">
                        {startFmt.display} → {endFmt.display}
                      </div>
                      <div className="muted-note mono">
                        UTC: {startFmt.utc} → {endFmt.utc}
                      </div>
                    </td>
                    <td className="mono">{sym.total_rows.toLocaleString()}</td>
                    <td>
                      <div>{sym.has_spread ? 'Spread: Yes' : 'Spread: None'}</div>
                      <div className="muted-note">
                        {sym.has_volume ? 'Volume: Yes' : 'Volume: None'}
                      </div>
                    </td>
                    <td>
                      <span className={qualityBadgeClass(sym.overall_quality_score)}>
                        {sym.overall_quality_score.toFixed(1)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {detail && (
        <section className="card stack-md" aria-label={`Symbol details for ${detail.summary.symbol}`}>
          <div className="card-title">
            <span>
              {detail.summary.symbol} — Coverage &amp; Source Detail ({detail.segments.length}{' '}
              segment{detail.segments.length === 1 ? '' : 's'})
              {isSyntheticSymbolLabel(detail.summary.symbol, {
                isSynthetic: detail.summary.is_synthetic,
                displayName: detail.summary.instrument?.display_name,
              }) && (
                <span className="badge badge-warn" style={{ marginLeft: 8 }}>
                  {detail.summary.synthetic_notice ?? SYNTHETIC_SAMPLE_NOTICE}
                </span>
              )}
            </span>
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
                onClick={() => onOpenValidationTab(detail.summary.symbol)}
              >
                Issues &amp; Quarantine ({detail.issues.length} / {detail.quarantined_total})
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
          </div>

          <CoverageTimeline
            segments={detail.segments}
            seams={detail.seams}
            displayTimezone={displayTimezone}
          />

          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Resolution</th>
                  <th>Source</th>
                  <th>Range (Display / UTC)</th>
                  <th>Rows</th>
                  <th>Spread From</th>
                  <th>Quality</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {detail.segments.map((seg) => {
                  const sFmt = formatDualTimestamp(seg.start_utc, displayTimezone);
                  const eFmt = formatDualTimestamp(seg.end_utc, displayTimezone);
                  const spFmt = seg.spread_from_utc
                    ? formatDualTimestamp(seg.spread_from_utc, displayTimezone)
                    : null;
                  return (
                    <tr key={seg.segment_id}>
                      <td className="mono">{seg.native_resolution}</td>
                      <td>
                        <div>{seg.source_name}</div>
                        {seg.notes && <div className="muted-note">{seg.notes}</div>}
                      </td>
                      <td>
                        <div className="mono">
                          {sFmt.display} → {eFmt.display}
                        </div>
                        <div className="muted-note mono">
                          UTC: {sFmt.utc} → {eFmt.utc}
                        </div>
                      </td>
                      <td className="mono">{seg.row_count.toLocaleString()}</td>
                      <td className="mono">
                        {spFmt ? (
                          <>
                            <div>{spFmt.display}</div>
                            <div className="muted-note">UTC: {spFmt.utc}</div>
                          </>
                        ) : seg.has_spread ? (
                          'Start'
                        ) : (
                          'None'
                        )}
                      </td>
                      <td>
                        <span className={qualityBadgeClass(seg.quality_score)}>
                          {seg.quality_score.toFixed(1)}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${seg.is_active ? 'badge-ok' : 'badge-warn'}`}>
                          {seg.is_active ? 'Active' : 'Shadowed'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="card-title" style={{ marginTop: 6 }}>
            <span>Sources &amp; Overlap Priority</span>
          </div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Source Name</th>
                  <th>Source TZ</th>
                  <th>Imported At</th>
                  <th>Rows</th>
                  <th>Priority</th>
                </tr>
              </thead>
              <tbody>
                {detail.sources.map((src) => {
                  const impFmt = formatDualTimestamp(src.imported_at, displayTimezone);
                  const draft = priorityDrafts[src.id] ?? String(src.priority);
                  return (
                    <tr key={src.id}>
                      <td>
                        <div>{src.name}</div>
                        <div className="muted-note mono">{src.file_path}</div>
                      </td>
                      <td className="mono">{src.original_timezone}</td>
                      <td>
                        <div className="mono">{impFmt.display}</div>
                        <div className="muted-note mono">UTC: {impFmt.utc}</div>
                      </td>
                      <td className="mono">{src.row_count.toLocaleString()}</td>
                      <td>
                        <div className="actions-row">
                          <input
                            type="number"
                            className="input"
                            style={{ maxWidth: 90, flex: '0 0 auto' }}
                            aria-label={`Priority for ${src.name}`}
                            value={draft}
                            onChange={(e) =>
                              setPriorityDrafts((prev) => ({
                                ...prev,
                                [src.id]: e.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void handleSavePriority(src.id, src.priority)}
                          >
                            Save
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {detail.seams.length > 0 && (
            <>
              <div className="card-title" style={{ marginTop: 6 }}>
                <span>Detected Source Seams ({detail.seams.length})</span>
              </div>
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Seam Time</th>
                      <th>Transition</th>
                      <th>Overlap Bars</th>
                      <th>Max Diff</th>
                      <th>Mean Abs Diff</th>
                      <th>Gap (s)</th>
                      <th>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.seams.map((seam) => {
                      const seamFmt = formatDualTimestamp(seam.seam_time_utc, displayTimezone);
                      return (
                        <tr key={seam.id}>
                          <td>
                            <div className="mono">{seamFmt.display}</div>
                            <div className="muted-note mono">UTC: {seamFmt.utc}</div>
                          </td>
                          <td className="mono">
                            {seam.left_resolution} → {seam.right_resolution}
                          </td>
                          <td className="mono">{seam.overlap_bars}</td>
                          <td className="mono">
                            {seam.max_price_diff !== null && seam.max_price_diff !== undefined
                              ? seam.max_price_diff.toFixed(5)
                              : '—'}
                          </td>
                          <td className="mono">
                            {seam.mean_abs_price_diff !== null &&
                            seam.mean_abs_price_diff !== undefined
                              ? seam.mean_abs_price_diff.toFixed(5)
                              : '—'}
                          </td>
                          <td className="mono">{seam.gap_seconds ?? '—'}</td>
                          <td>{seam.notes ?? '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div
            className="card"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'rgba(239, 68, 68, 0.35)',
            }}
          >
            <div className="card-title">
              <span>Danger Zone — Delete {detail.summary.symbol} Market Data</span>
            </div>
            <p className="muted-note" style={{ marginTop: 0 }}>
              Removes imported Parquet partitions, catalog segments, issues, seams, and quarantined
              rows for <strong>{detail.summary.symbol}</strong>. Original source files are untouched.
              Type <code>{detail.summary.symbol}</code> to enable deletion.
            </p>
            <div className="actions-row">
              <input
                type="text"
                className="input"
                style={{ maxWidth: 220 }}
                aria-label={`Confirm delete ${detail.summary.symbol}`}
                placeholder={`Type ${detail.summary.symbol} to confirm`}
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-danger"
                disabled={
                  busy || deleteConfirmText.trim().toUpperCase() !== detail.summary.symbol
                }
                onClick={() => void handleDeleteSymbol(detail.summary.symbol)}
              >
                Delete Symbol Data
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
