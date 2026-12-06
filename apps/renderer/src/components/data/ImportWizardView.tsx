import { useEffect, useMemo, useState } from 'react';
import type {
  KandelaDesktopBridge,
  BarTimestampConvention,
  FileInspectionResult,
  ImportFileConfig,
  ImportJobSummary,
  Instrument,
  ScanFolderFileItem,
  TimestampFormat,
  TimezoneVerificationReport,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import { formatDualTimestamp, getShortZoneCode } from '../../utils/timezone';
import { ImportGuideCard } from './ImportGuideCard';

export interface LiveImportWsEvent {
  jobId: string;
  eventType: string;
  progress: number;
  stage: string;
  fileName?: string;
  symbol?: string;
  rowsProcessed?: number;
  error?: string;
  report?: Record<string, unknown>;
}

interface ImportWizardViewProps {
  apiClient: KandelaApiClient;
  bridge: KandelaDesktopBridge | undefined;
  displayTimezone: string;
  registeredInstruments: Instrument[];
  liveWsEvent: LiveImportWsEvent | null;
  onImportCompleted: (impactedSymbols: string[]) => void;
  onGoToLibrary: (symbol?: string) => void;
}

interface EditableFileDraft {
  inspection: FileInspectionResult;
  include: boolean;
  symbol: string;
  sourceName: string;
  sourceTimezone: string;
  delimiter: string;
  decimalSeparator: string;
  hasHeader: boolean;
  timestampFormat: TimestampFormat;
  barConvention: BarTimestampConvention;
  priority: number;
  overwriteExisting: boolean;
}

const SOURCE_TZ_SUGGESTIONS = [
  'UTC',
  'America/New_York',
  'EST5EDT_EU',
  'EST',
  'Europe/London',
  'Asia/Kolkata',
];

function createDraftFromInspection(ins: FileInspectionResult): EditableFileDraft {
  const has1m = ins.detected_resolutions.includes('1m');
  return {
    inspection: ins,
    include: true,
    symbol: ins.resolved_registry_symbol ?? ins.suggested_symbol ?? 'XAUUSD',
    sourceName: ins.file_name,
    sourceTimezone: ins.suggested_timezone || 'UTC',
    delimiter: ins.delimiter,
    decimalSeparator: ins.decimal_separator,
    hasHeader: ins.has_header,
    timestampFormat: ins.timestamp_format,
    barConvention: ins.bar_timestamp_convention,
    priority: has1m ? 200 : 100,
    overwriteExisting: false,
  };
}

export function ImportWizardView({
  apiClient,
  bridge,
  displayTimezone,
  registeredInstruments,
  liveWsEvent,
  onImportCompleted,
  onGoToLibrary,
}: ImportWizardViewProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [folderInput, setFolderInput] = useState('');
  const [manualPathsInput, setManualPathsInput] = useState('');
  const [discoveredFiles, setDiscoveredFiles] = useState<ScanFolderFileItem[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<EditableFileDraft[]>([]);

  const [bulkTimezone, setBulkTimezone] = useState('UTC');
  const [referenceFile, setReferenceFile] = useState('');
  const [tzReports, setTzReports] = useState<Record<string, TimezoneVerificationReport>>({});

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [polledJob, setPolledJob] = useState<ImportJobSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedFileList = useMemo(
    () =>
      discoveredFiles
        .filter((f) => selectedPaths[f.file_path])
        .map((f) => f.file_path),
    [discoveredFiles, selectedPaths],
  );

  // Poll job status while job is running or pending, notifying parent once terminal.
  useEffect(() => {
    if (!activeJobId) return;
    let active = true;

    const pollOnce = () => {
      void apiClient
        .getImportJob(activeJobId)
        .then((job) => {
          if (!active) return;
          setPolledJob(job);
          if (job.status === 'completed') {
            const impactedRaw = job.report?.impacted_symbols;
            const impacted = Array.isArray(impactedRaw)
              ? impactedRaw.map((s) => String(s))
              : [];
            onImportCompleted(impacted);
          }
        })
        .catch(() => {
          // Ignore transient poll errors; next tick or WS event will update state
        });
    };

    pollOnce();
    const isTerminal =
      polledJob &&
      polledJob.id === activeJobId &&
      ['completed', 'failed', 'cancelled'].includes(polledJob.status);
    if (isTerminal) {
      return () => {
        active = false;
      };
    }

    const timer = window.setInterval(pollOnce, 500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeJobId, apiClient, onImportCompleted, polledJob]);

  const effectiveJobView = useMemo(() => {
    if (!activeJobId) return null;
    const wsMatches = liveWsEvent && liveWsEvent.jobId === activeJobId ? liveWsEvent : null;
    const status = wsMatches
      ? wsMatches.eventType === 'completed'
        ? 'completed'
        : wsMatches.eventType === 'failed'
          ? 'failed'
          : wsMatches.eventType === 'cancelled'
            ? 'cancelled'
            : 'running'
      : (polledJob?.status ?? 'pending');
    const progress =
      wsMatches && typeof wsMatches.progress === 'number'
        ? wsMatches.progress
        : (polledJob?.progress ?? 0);
    const stage = wsMatches?.stage ?? polledJob?.stage ?? 'queued';
    return {
      jobId: activeJobId,
      status,
      progress,
      stage,
      wsMatches,
      polledJob,
    };
  }, [activeJobId, liveWsEvent, polledJob]);

  const handleScanFolder = async (pathOverride?: string) => {
    const target = (pathOverride ?? folderInput).trim();
    if (!target) {
      setErrorMsg('Enter or browse a folder path first.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.scanFolder(target);
      setFolderInput(res.folder_path);
      setDiscoveredFiles(res.files);
      const nextSel: Record<string, boolean> = {};
      for (const item of res.files) {
        nextSel[item.file_path] = true;
      }
      setSelectedPaths(nextSel);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Folder scan failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBrowseFolder = async () => {
    if (!bridge?.selectFolder) return;
    const picked = await bridge.selectFolder();
    if (picked) {
      setFolderInput(picked);
      await handleScanFolder(picked);
    }
  };

  const handleBrowseFiles = async () => {
    if (!bridge?.selectFiles) return;
    const picked = await bridge.selectFiles();
    if (picked.length > 0) {
      setManualPathsInput(picked.join('\n'));
      await handleInspect(picked);
    }
  };

  const handleInspect = async (pathsOverride?: string[]) => {
    const manualList = manualPathsInput
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const targets = pathsOverride ?? (manualList.length > 0 ? manualList : selectedFileList);
    if (targets.length === 0) {
      setErrorMsg('Select or enter at least one data file to inspect.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.inspectFiles(targets);
      const nextDrafts = res.inspections.map(createDraftFromInspection);
      setDrafts(nextDrafts);
      const defaultRef = nextDrafts.find(
        (d) => d.inspection.suggested_timezone === 'UTC',
      )?.inspection.file_path;
      if (defaultRef) {
        setReferenceFile(defaultRef);
      }
      setStep(2);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'File inspection failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyTz = async (targetPath: string) => {
    if (!referenceFile.trim()) {
      setErrorMsg('Select a known-UTC reference file first to verify source timezone.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const report = await apiClient.verifyTimezone(targetPath, referenceFile.trim());
      setTzReports((prev) => ({ ...prev, [targetPath]: report }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Timezone verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartImport = async () => {
    const included = drafts.filter((d) => d.include);
    if (included.length === 0) {
      setErrorMsg('Include at least one inspected file before starting import.');
      return;
    }

    const files: ImportFileConfig[] = included.map((d) => ({
      file_path: d.inspection.file_path,
      symbol: d.symbol.trim().toUpperCase(),
      source_name: d.sourceName.trim() || d.inspection.file_name,
      source_timezone: d.sourceTimezone.trim() || 'UTC',
      delimiter: d.delimiter,
      decimal_separator: d.decimalSeparator,
      has_header: d.hasHeader,
      timestamp_format: d.timestampFormat,
      column_mapping: d.inspection.column_mapping,
      bar_timestamp_convention: d.barConvention,
      priority: d.priority,
      overwrite_existing: d.overwriteExisting,
      companion_gap_file: d.inspection.companion_gap_file,
    }));

    setBusy(true);
    setErrorMsg(null);
    setPolledJob(null);
    try {
      const started = await apiClient.startImport({ files });
      setActiveJobId(started.job_id);
      setStep(3);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start import job.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelJob = async () => {
    if (!activeJobId) return;
    setBusy(true);
    try {
      await apiClient.cancelImportJob(activeJobId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to cancel import.');
    } finally {
      setBusy(false);
    }
  };

  const shortDispTz = getShortZoneCode(displayTimezone);

  return (
    <div className="stack-md">
      <ImportGuideCard compact />
      <div className="step-pills" role="navigation" aria-label="Import wizard steps">
        <span className={`step-pill ${step === 1 ? 'active' : 'done'}`}>
          1. Select Sources
        </span>
        <span className={`step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}>
          2. Configure, Timezone &amp; Preview ({drafts.length})
        </span>
        <span className={`step-pill ${step === 3 ? 'active' : ''}`}>
          3. Import Progress &amp; Summary
        </span>
      </div>

      {errorMsg && (
        <div className="banner banner-error" style={{ borderRadius: 6 }}>
          <span>{errorMsg}</span>
        </div>
      )}

      {step === 1 && (
        <section className="card stack-md">
          <h2 className="card-title">Step 1 — Select Historical Data Files (Read-Only Copy)</h2>
          <p className="muted-note" style={{ marginTop: 0 }}>
            Source folders are never modified, moved, or renamed. All files are copied and
            normalized into KandelaDesk&apos;s storage.
          </p>

          <div className="actions-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !bridge?.selectFiles}
              onClick={() => void handleBrowseFiles()}
            >
              Browse Files...
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !bridge?.selectFolder}
              onClick={() => void handleBrowseFolder()}
            >
              Browse Folder...
            </button>
          </div>

          <div className="actions-row">
            <input
              type="text"
              className="input"
              aria-label="Folder path to scan"
              placeholder="Folder path (e.g. C:\path\to\data)"
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void handleScanFolder()}
            >
              Scan Folder
            </button>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="manual-file-paths">
              Or paste explicit file path(s) (one per line)
            </label>
            <textarea
              id="manual-file-paths"
              className="textarea mono"
              rows={3}
              placeholder="C:\path\to\data.csv"
              value={manualPathsInput}
              onChange={(e) => setManualPathsInput(e.target.value)}
            />
          </div>

          {discoveredFiles.length > 0 && (
            <>
              <div className="actions-row" style={{ justifyContent: 'space-between' }}>
                <strong>
                  Discovered {discoveredFiles.length} file(s) ({selectedFileList.length} selected)
                </strong>
                <div className="actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const all: Record<string, boolean> = {};
                      for (const f of discoveredFiles) all[f.file_path] = true;
                      setSelectedPaths(all);
                    }}
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setSelectedPaths({})}
                  >
                    Clear Selection
                  </button>
                </div>
              </div>

              <div className="data-table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Include</th>
                      <th>File Name</th>
                      <th>Size</th>
                      <th>Path</th>
                    </tr>
                  </thead>
                  <tbody>
                    {discoveredFiles.map((file) => (
                      <tr key={file.file_path}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${file.file_name}`}
                            checked={Boolean(selectedPaths[file.file_path])}
                            onChange={(e) =>
                              setSelectedPaths((prev) => ({
                                ...prev,
                                [file.file_path]: e.target.checked,
                              }))
                            }
                          />
                        </td>
                        <td className="mono">{file.file_name}</td>
                        <td className="mono">
                          {(file.file_size_bytes / 1024).toFixed(1)} KB
                        </td>
                        <td className="muted-note mono">{file.file_path}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="actions-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || (selectedFileList.length === 0 && !manualPathsInput.trim())}
              onClick={() => void handleInspect()}
            >
              Inspect &amp; Preview Selected
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <div className="stack-md">
          <section className="card stack-md">
            <div className="card-title">
              <span>Step 2 — Review Format, Timezone &amp; Dual-Timezone Preview</span>
              <div className="actions-row">
                <button type="button" className="btn btn-sm" onClick={() => setStep(1)}>
                  ← Back to Files
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => void handleStartImport()}
                >
                  Start Import ({drafts.filter((d) => d.include).length} file(s))
                </button>
              </div>
            </div>

            <div className="actions-row">
              <label className="field-label" htmlFor="bulk-tz-select">
                Apply Timezone to All:
              </label>
              <select
                id="bulk-tz-select"
                className="select"
                value={bulkTimezone}
                onChange={(e) => setBulkTimezone(e.target.value)}
              >
                {SOURCE_TZ_SUGGESTIONS.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setDrafts((prev) => prev.map((d) => ({ ...d, sourceTimezone: bulkTimezone })))
                }
              >
                Apply to All
              </button>

              <label className="field-label" htmlFor="tz-ref-file">
                UTC Reference File (for TZ Verifier):
              </label>
              <input
                id="tz-ref-file"
                type="text"
                className="input"
                placeholder="Path to known-UTC reference CSV (e.g. exness_XAUUSD_H1.csv)"
                value={referenceFile}
                onChange={(e) => setReferenceFile(e.target.value)}
              />
            </div>
          </section>

          {drafts.map((draft, idx) => {
            const ins = draft.inspection;
            const tzReport = tzReports[ins.file_path];
            const updateDraft = (patch: Partial<EditableFileDraft>) => {
              setDrafts((prev) =>
                prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
              );
            };

            return (
              <section key={ins.file_path} className="card stack-md">
                <div className="card-title">
                  <label className="actions-row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={draft.include}
                      onChange={(e) => updateDraft({ include: e.target.checked })}
                    />
                    <span className="mono">{ins.file_name}</span>
                    <span className="badge badge-ok">
                      {ins.detected_resolutions.join(' + ')}
                    </span>
                    <span className="muted-note">
                      ~{ins.estimated_rows.toLocaleString()} rows
                    </span>
                    {ins.already_imported && (
                      <span className="badge badge-warn">Already Imported</span>
                    )}
                    {ins.companion_gap_file && (
                      <span className="badge badge-ok">Gap .txt Attached</span>
                    )}
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy || !referenceFile.trim()}
                    onClick={() => void handleVerifyTz(ins.file_path)}
                  >
                    Verify Source Timezone vs UTC Ref
                  </button>
                </div>

                <div className="form-grid">
                  <label className="field-group">
                    <span className="field-label">Canonical Symbol</span>
                    <select
                      className="select"
                      value={draft.symbol}
                      onChange={(e) => updateDraft({ symbol: e.target.value })}
                    >
                      {registeredInstruments.map((inst) => (
                        <option key={inst.symbol} value={inst.symbol}>
                          {inst.symbol} ({inst.asset_class})
                        </option>
                      ))}
                      {!registeredInstruments.some((i) => i.symbol === draft.symbol) && (
                        <option value={draft.symbol}>{draft.symbol}</option>
                      )}
                    </select>
                  </label>

                  <label className="field-group">
                    <span className="field-label">Source Timezone</span>
                    <input
                      type="text"
                      className="input"
                      aria-label={`Source timezone for ${ins.file_name}`}
                      value={draft.sourceTimezone}
                      onChange={(e) => updateDraft({ sourceTimezone: e.target.value })}
                    />
                  </label>

                  <label className="field-group">
                    <span className="field-label">Overlap Priority</span>
                    <input
                      type="number"
                      className="input"
                      value={draft.priority}
                      onChange={(e) =>
                        updateDraft({
                          priority: Number.parseInt(e.target.value || '100', 10),
                        })
                      }
                    />
                  </label>

                  <label className="field-group">
                    <span className="field-label">Bar Timestamp Convention</span>
                    <select
                      className="select"
                      value={draft.barConvention}
                      onChange={(e) =>
                        updateDraft({
                          barConvention: e.target.value as BarTimestampConvention,
                        })
                      }
                    >
                      <option value="open">Bar OPEN Time</option>
                      <option value="close">Bar CLOSE Time (shift back 1 bar)</option>
                    </select>
                  </label>

                  <label className="field-group">
                    <span className="field-label">Source Name</span>
                    <input
                      type="text"
                      className="input"
                      value={draft.sourceName}
                      onChange={(e) => updateDraft({ sourceName: e.target.value })}
                    />
                  </label>

                  <label
                    className="actions-row"
                    style={{ alignItems: 'center', marginTop: 18 }}
                  >
                    <input
                      type="checkbox"
                      checked={draft.overwriteExisting}
                      onChange={(e) => updateDraft({ overwriteExisting: e.target.checked })}
                    />
                    <span className="field-label">Overwrite identical file hash</span>
                  </label>
                </div>

                {(ins.segment_previews ?? []).length > 1 && (
                  <div className="banner banner-warn" style={{ borderRadius: 6 }}>
                    <span>
                      Mixed resolutions detected ({ins.detected_resolutions.join(' → ')}): the
                      importer will automatically split rows into separate native resolution
                      partitions.
                    </span>
                  </div>
                )}

                {tzReport && (
                  <div
                    className="card"
                    style={{ backgroundColor: 'var(--bg-canvas)', padding: 12 }}
                  >
                    <div className="actions-row" style={{ justifyContent: 'space-between' }}>
                      <div>
                        <strong>
                          Timezone Verifier Result: {tzReport.recommended_timezone}
                        </strong>{' '}
                        <span className="muted-note">
                          (confidence {(tzReport.confidence * 100).toFixed(1)}%,{' '}
                          {tzReport.months_analyzed} month(s))
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() =>
                          updateDraft({
                            sourceTimezone: tzReport.recommended_timezone,
                            barConvention: tzReport.recommended_bar_convention,
                          })
                        }
                      >
                        Apply Recommended ({tzReport.recommended_timezone})
                      </button>
                    </div>
                    {(tzReport.notes ?? []).length > 0 && (
                      <div className="muted-note" style={{ marginTop: 4 }}>
                        {(tzReport.notes ?? []).join(' ')}
                      </div>
                    )}
                  </div>
                )}

                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Raw Time</th>
                        <th>Display ({shortDispTz})</th>
                        <th>UTC</th>
                        <th>Open / High / Low / Close</th>
                        <th>Vol / Spread</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ...(ins.preview_head ?? []).slice(0, 3),
                        ...(ins.preview_tail ?? []).slice(-2),
                      ].map(
                        (row) => {
                          const fmt = formatDualTimestamp(row.parsed_utc, displayTimezone);
                          return (
                            <tr key={`${row.row_number}-${row.raw_time}`}>
                              <td className="mono">{row.row_number}</td>
                              <td className="mono">{row.raw_time}</td>
                              <td className="mono">{fmt.display}</td>
                              <td className="mono">{fmt.utc}</td>
                              <td className="mono">
                                {row.open} / {row.high} / {row.low} / {row.close}
                              </td>
                              <td className="mono">
                                {row.volume ?? '—'} / {row.spread ?? '—'}
                              </td>
                            </tr>
                          );
                        },
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {step === 3 && effectiveJobView && (
        <section className="card stack-md" aria-label="Import job progress">
          <div className="card-title">
            <span>
              Step 3 — Import Job <span className="mono">{effectiveJobView.jobId}</span>
            </span>
            <span
              className={`badge ${
                effectiveJobView.status === 'completed'
                  ? 'badge-ok'
                  : effectiveJobView.status === 'failed' ||
                      effectiveJobView.status === 'cancelled'
                    ? 'badge-error'
                    : 'badge-warn'
              }`}
            >
              {effectiveJobView.status.toUpperCase()}
            </span>
          </div>

          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${Math.round(effectiveJobView.progress * 100)}%` }}
            />
          </div>

          <div className="actions-row" style={{ justifyContent: 'space-between' }}>
            <span className="mono">
              Stage: {effectiveJobView.stage} (
              {Math.round(effectiveJobView.progress * 100)}%)
              {effectiveJobView.wsMatches?.fileName
                ? ` — ${effectiveJobView.wsMatches.fileName} (${effectiveJobView.wsMatches.rowsProcessed ?? 0} rows)`
                : ''}
            </span>

            {['pending', 'running'].includes(effectiveJobView.status) ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busy}
                onClick={() => void handleCancelJob()}
              >
                Cancel Import
              </button>
            ) : (
              <div className="actions-row">
                <button type="button" className="btn btn-sm" onClick={() => setStep(1)}>
                  New Import
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onGoToLibrary()}
                >
                  View in Data Library
                </button>
              </div>
            )}
          </div>

          {effectiveJobView.polledJob?.error && (
            <div className="banner banner-error" style={{ borderRadius: 6 }}>
              <span>{effectiveJobView.polledJob.error}</span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
