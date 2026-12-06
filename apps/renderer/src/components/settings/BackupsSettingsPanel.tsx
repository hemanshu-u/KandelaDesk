import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  BackupRecord,
  BackupVerifyResponse,
  KandelaDesktopBridge,
  UpdateWorkspacePreferencesRequest,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';

interface BackupsSettingsPanelProps {
  apiClient?: KandelaApiClient | null;
  bridge?: KandelaDesktopBridge;
  autoDaily: boolean;
  retentionCount: number;
  onUpdateWorkspacePrefs: (patch: UpdateWorkspacePreferencesRequest) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? val : val.toFixed(2)} ${units[idx]}`;
}

function formatReasonLabel(reason: string): string {
  switch (reason) {
    case 'pre_migration':
      return 'Pre-migration';
    case 'daily':
      return 'Daily auto';
    case 'safety':
      return 'Pre-restore safety';
    case 'imported':
      return 'Imported';
    default:
      return 'Manual';
  }
}

export function BackupsSettingsPanel({
  apiClient = null,
  bridge,
  autoDaily,
  retentionCount,
  onUpdateWorkspacePrefs,
}: BackupsSettingsPanelProps) {
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [retentionDraft, setRetentionDraft] = useState<number | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    record: BackupRecord;
    verification: BackupVerifyResponse;
  } | null>(null);

  useEffect(() => {
    if (!apiClient || typeof apiClient.listBackups !== 'function') return undefined;
    let cancelled = false;
    void apiClient
      .listBackups()
      .then((res) => {
        if (!cancelled) {
          setBackups(Array.isArray(res?.backups) ? res.backups : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBackups([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient]);

  const reloadBackups = async () => {
    if (!apiClient || typeof apiClient.listBackups !== 'function') return;
    setLoading(true);
    try {
      const res = await apiClient.listBackups();
      setBackups(Array.isArray(res?.backups) ? res.backups : []);
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to list backups.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleBackUpNow = async () => {
    if (!apiClient) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const created = await apiClient.createBackup('manual');
      await reloadBackups();
      setFeedback({
        kind: 'ok',
        text: `Created verified backup ${created.file_name} (${formatBytes(created.size_bytes)}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to create backup.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleImportBackup = async () => {
    if (!apiClient) return;
    if (!bridge?.selectBackupFile) {
      setFeedback({
        kind: 'err',
        text: 'File picker is available in the desktop app.',
      });
      return;
    }
    const chosen = await bridge.selectBackupFile();
    if (!chosen) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const imported = await apiClient.importBackup(chosen);
      await reloadBackups();
      setFeedback({
        kind: 'ok',
        text: `Imported verified backup ${imported.file_name} (${formatBytes(imported.size_bytes)}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to verify or import backup archive.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleVerifyRow = async (record: BackupRecord) => {
    if (!apiClient) return;
    setBusyId(record.backup_id);
    setFeedback(null);
    try {
      const verify = await apiClient.verifyBackup(record.backup_id);
      setFeedback({
        kind: verify.valid ? 'ok' : 'err',
        text: verify.valid
          ? `Backup ${record.file_name} passed ZIP, SHA-256, and SQLite integrity checks.`
          : `Backup ${record.file_name} failed verification: ${verify.error ?? 'Unknown error'}`,
      });
      await reloadBackups();
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleExportRow = async (record: BackupRecord) => {
    if (!apiClient) return;
    if (!bridge?.selectSaveBackupPath) {
      setFeedback({ kind: 'err', text: 'Save dialog is available in the desktop app.' });
      return;
    }
    const target = await bridge.selectSaveBackupPath(record.file_name);
    if (!target.ok || !target.path) return;
    setBusyId(record.backup_id);
    setFeedback(null);
    try {
      const exported = await apiClient.exportBackup(record.backup_id, target.path);
      setFeedback({
        kind: 'ok',
        text: `Exported verified archive to ${exported.exported_path} (${formatBytes(exported.size_bytes)}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to export backup.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleStartRestore = async (record: BackupRecord) => {
    if (!apiClient) return;
    setBusyId(record.backup_id);
    setFeedback(null);
    try {
      const verification = await apiClient.verifyBackup(record.backup_id);
      if (!verification.valid) {
        setFeedback({
          kind: 'err',
          text: `Cannot restore ${record.file_name}: integrity check failed (${verification.error ?? 'corrupt archive'}). Live data was not modified.`,
        });
        return;
      }
      setPendingRestore({ record, verification });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to verify backup before restore.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!apiClient || !pendingRestore) return;
    const targetId = pendingRestore.record.backup_id;
    setBusyId(targetId);
    setFeedback(null);
    try {
      const res = await apiClient.restoreBackup(targetId);
      setPendingRestore(null);
      setFeedback({
        kind: 'ok',
        text: `Restored backup cleanly. Safety snapshot saved as ${res.safety_backup.file_name}. Restarting workspace...`,
      });
      if (bridge?.restartApp) {
        await bridge.restartApp();
      } else {
        await reloadBackups();
      }
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Backup restore failed; original live data kept intact.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRow = async (record: BackupRecord) => {
    if (!apiClient) return;
    setBusyId(record.backup_id);
    setFeedback(null);
    try {
      await apiClient.deleteBackup(record.backup_id);
      await reloadBackups();
      setFeedback({ kind: 'ok', text: `Deleted backup ${record.file_name}.` });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete backup.',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="form-stack">
      <div className="info-callout">
        <Archive size={16} aria-hidden="true" />
        <p className="muted-copy" style={{ margin: 0 }}>
          Backups capture sessions, journal notes &amp; screenshots, drawings, templates, alerts,
          settings, and SQLite databases. Imported market Parquet files and caches are excluded to
          keep archives compact. Pre-migration snapshots also run automatically before schema
          upgrades.
        </p>
      </div>

      <div className="settings-checkbox-row">
        <label className="inline-check">
          <input
            type="checkbox"
            checked={Boolean(autoDaily)}
            onChange={(e) => void onUpdateWorkspacePrefs({ backup_auto_daily: e.target.checked })}
          />
          <span>Create automatic daily backup on first launch each day</span>
        </label>
      </div>

      <div className="settings-inline-row" style={{ alignItems: 'center', gap: 16 }}>
        <div className="field-block" style={{ maxWidth: 220 }}>
          <label htmlFor="settings-backup-retention">Keep Last Backups (1–90)</label>
          <input
            id="settings-backup-retention"
            type="number"
            min={1}
            max={90}
            value={retentionDraft ?? retentionCount ?? 7}
            onChange={(e) => {
              const raw = Number(e.target.value);
              if (Number.isFinite(raw)) {
                const clamped = Math.max(1, Math.min(90, Math.round(raw)));
                setRetentionDraft(clamped);
                void onUpdateWorkspacePrefs({ backup_retention_count: clamped }).finally(() => {
                  setRetentionDraft(null);
                });
              }
            }}
          />
        </div>

        <div className="actions-row" style={{ marginTop: 18, flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="backup-now-btn"
            disabled={!apiClient || actionBusy}
            onClick={() => void handleBackUpNow()}
          >
            <ShieldCheck size={14} aria-hidden="true" />
            <span>{actionBusy ? 'Working...' : 'Back up now'}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            data-testid="backup-import-btn"
            disabled={!apiClient || actionBusy}
            onClick={() => void handleImportBackup()}
          >
            <Upload size={14} aria-hidden="true" />
            <span>Import Backup...</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            data-testid="backup-refresh-btn"
            disabled={!apiClient || loading}
            onClick={() => void reloadBackups()}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`banner ${feedback.kind === 'ok' ? 'banner-info' : 'banner-error'}`}
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          data-testid="backup-feedback"
        >
          <span>{feedback.text}</span>
        </div>
      )}

      {backups.length === 0 ? (
        <div className="empty-state" style={{ padding: 16 }} data-testid="backups-empty-state">
          <p className="muted-copy" style={{ margin: 0 }}>
            No backups recorded yet. Click &ldquo;Back up now&rdquo; to create your first verified
            snapshot.
          </p>
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table" data-testid="backups-table">
            <thead>
              <tr>
                <th>Created (UTC)</th>
                <th>Type</th>
                <th>Size</th>
                <th>Files</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {backups.map((rec) => {
                const rowBusy = busyId === rec.backup_id;
                return (
                  <tr key={rec.backup_id} data-testid={`backup-row-${rec.backup_id}`}>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        {new Date(rec.created_at_utc).toISOString().replace('T', ' ').slice(0, 19)} UTC
                      </div>
                      <div className="muted-note" style={{ fontSize: 11 }}>
                        v{rec.app_version} · schema v{rec.schema_version}
                      </div>
                    </td>
                    <td>
                      <span className="badge badge-neutral">{formatReasonLabel(rec.reason)}</span>
                    </td>
                    <td>{formatBytes(rec.size_bytes)}</td>
                    <td>{rec.file_count}</td>
                    <td>
                      {rec.verified ? (
                        <span className="badge badge-ok">
                          <CheckCircle2 size={12} aria-hidden="true" /> Verified
                        </span>
                      ) : (
                        <span className="badge badge-warn" title={rec.error ?? 'Verification issue'}>
                          <AlertTriangle size={12} aria-hidden="true" /> Invalid
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="actions-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-compact"
                          disabled={rowBusy}
                          onClick={() => void handleVerifyRow(rec)}
                          data-testid={`backup-verify-${rec.backup_id}`}
                        >
                          Verify
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact"
                          disabled={rowBusy || !rec.verified}
                          onClick={() => void handleExportRow(rec)}
                          data-testid={`backup-export-${rec.backup_id}`}
                        >
                          <Download size={12} aria-hidden="true" /> Export
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact btn-primary"
                          disabled={rowBusy || !rec.verified}
                          onClick={() => void handleStartRestore(rec)}
                          data-testid={`backup-restore-${rec.backup_id}`}
                        >
                          <RotateCcw size={12} aria-hidden="true" /> Restore
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact btn-danger"
                          disabled={rowBusy}
                          aria-label={`Delete backup ${rec.file_name}`}
                          onClick={() => void handleDeleteRow(rec)}
                          data-testid={`backup-delete-${rec.backup_id}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {pendingRestore && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="backup-restore-modal">
          <div className="modal-card modal-card-sm" style={{ padding: 18, gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Confirm Verified Backup Restore</h3>
            <p className="muted-copy" style={{ margin: 0 }}>
              Restoring <strong>{pendingRestore.record.file_name}</strong> (
              {formatBytes(pendingRestore.record.size_bytes)},{' '}
              {Object.keys(pendingRestore.verification.manifest?.files ?? {}).length} files) passed
              full SHA-256 and SQLite integrity verification.
            </p>
            <p className="muted-copy">
              Before replacing your workspace, KandelaDesk will automatically save a{' '}
              <strong>safety backup of your current state</strong> and then restart the workspace to
              load the restored data cleanly.
            </p>
            <div className="actions-row" style={{ justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyId === pendingRestore.record.backup_id}
                onClick={() => setPendingRestore(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="backup-confirm-restore-btn"
                disabled={busyId === pendingRestore.record.backup_id}
                onClick={() => void handleConfirmRestore()}
              >
                {busyId === pendingRestore.record.backup_id
                  ? 'Restoring...'
                  : 'Create Safety Backup & Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
