import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KandelaDesktopBridge } from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { BackupsSettingsPanel } from '../components/settings/BackupsSettingsPanel';
import { HealthDiagnosticsPanel } from '../components/settings/HealthDiagnosticsPanel';

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).kandelaDesktop;
});

describe('Settings > Backups panel', () => {
  it('lists backups, creates manual backup, and verifies before confirming restore', async () => {
    const initialBackup = {
      backup_id: 'kandeladesk-backup-20260112T100000Z-daily-aaa111',
      file_name: 'kandeladesk-backup-20260112T100000Z-daily-aaa111.zip',
      file_path: 'C:/tmp/backups/daily.zip',
      size_bytes: 18432,
      created_at_utc: '2026-01-12T10:00:00Z',
      reason: 'daily' as const,
      app_version: '0.1.0',
      schema_version: 12,
      file_count: 3,
      verified: true,
      error: null,
    };

    const listBackups = vi.fn().mockResolvedValue({
      backups: [initialBackup],
      retention_count: 7,
      auto_daily_enabled: true,
    });
    const createBackup = vi.fn().mockResolvedValue({
      ...initialBackup,
      backup_id: 'kandeladesk-backup-20260112T110000Z-manual-bbb222',
      file_name: 'kandeladesk-backup-20260112T110000Z-manual-bbb222.zip',
      reason: 'manual' as const,
    });
    const verifyBackup = vi.fn().mockResolvedValue({
      backup_id: initialBackup.backup_id,
      valid: true,
      manifest: {
        format_version: 1,
        app_version: '0.1.0',
        schema_version: 12,
        created_at_utc: '2026-01-12T10:00:00Z',
        reason: 'daily' as const,
        includes: ['sqlite_db'],
        excludes: ['market_parquet'],
        files: {
          'db/trading_astra.db': { size_bytes: 12000, sha256: 'abc' },
        },
      },
      error: null,
    });
    const restoreBackup = vi.fn().mockResolvedValue({
      restored_backup_id: initialBackup.backup_id,
      safety_backup: {
        ...initialBackup,
        backup_id: 'kandeladesk-backup-20260112T120000Z-safety-ccc333',
        file_name: 'kandeladesk-backup-20260112T120000Z-safety-ccc333.zip',
        reason: 'safety' as const,
      },
      restart_required: true,
    });
    const restartApp = vi.fn().mockResolvedValue({ ok: true });

    const apiClient = {
      listBackups,
      createBackup,
      verifyBackup,
      restoreBackup,
    } as unknown as KandelaApiClient;

    const bridge = {
      restartApp,
    } as unknown as KandelaDesktopBridge;

    render(
      <BackupsSettingsPanel
        apiClient={apiClient}
        bridge={bridge}
        autoDaily={true}
        retentionCount={7}
        onUpdateWorkspacePrefs={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`backup-row-${initialBackup.backup_id}`)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('backup-now-btn'));
    await waitFor(() => expect(createBackup).toHaveBeenCalledWith('manual'));

    fireEvent.click(screen.getByTestId(`backup-restore-${initialBackup.backup_id}`));
    await waitFor(() => expect(verifyBackup).toHaveBeenCalledWith(initialBackup.backup_id));
    expect(screen.getByTestId('backup-restore-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('backup-confirm-restore-btn'));
    await waitFor(() => expect(restoreBackup).toHaveBeenCalledWith(initialBackup.backup_id));
    await waitFor(() => expect(restartApp).toHaveBeenCalledTimes(1));
  });
});

describe('Settings > Advanced > Health & Crash Boundary', () => {
  it('displays integrity check results and executes safe repair actions', async () => {
    const initialReport = {
      status: 'warning' as const,
      running: false,
      last_checked_at_utc: '2026-01-12T10:00:00Z',
      duration_ms: 14,
      checks: [
        {
          id: 'sqlite_integrity',
          label: 'SQLite Database Integrity',
          status: 'ok' as const,
          checked_count: 2,
          issue_count: 0,
          summary: 'SQLite PRAGMA integrity_check and foreign keys passed.',
        },
        {
          id: 'session_state_checksums',
          label: 'Session State Checksums',
          status: 'warning' as const,
          checked_count: 1,
          issue_count: 1,
          summary: '1 issue(s) across 1 session state(s).',
        },
        {
          id: 'parquet_readability',
          label: 'Market Parquet Readability',
          status: 'ok' as const,
          checked_count: 3,
          issue_count: 0,
          summary: 'Checked 3 Parquet data file(s).',
        },
        {
          id: 'referenced_files',
          label: 'Referenced Workspace Files',
          status: 'ok' as const,
          checked_count: 0,
          issue_count: 0,
          summary: 'Verified 0 attachment file(s).',
        },
      ],
      issues: [
        {
          check_id: 'session_state_checksums',
          severity: 'warning' as const,
          code: 'session_blob_checksum_mismatch',
          message: 'Session sess_1 checksum mismatch.',
          target: 'state_v2.json.gz',
          repair_hint: 'Run Re-index / Recover to promote verified backup blob.',
        },
      ],
      recommended_actions: ['reindex_and_recover'],
    };

    const getIntegrityReport = vi.fn().mockResolvedValue(initialReport);
    const runIntegrityRepair = vi.fn().mockResolvedValue({
      action: 'reindex_and_recover',
      ok: true,
      summary: 'Recovered 1 session state blob(s) from verified backups.',
      details: { recovered_blobs: 1 },
      report: { ...initialReport, status: 'ok', issues: [] },
    });
    const openLogsFolder = vi.fn().mockResolvedValue({ ok: true, path: 'C:/tmp/logs' });
    const onNavigateToBackups = vi.fn();

    const apiClient = {
      getIntegrityReport,
      runIntegrityRepair,
    } as unknown as KandelaApiClient;

    const bridge = {
      openLogsFolder,
    } as unknown as KandelaDesktopBridge;

    render(
      <HealthDiagnosticsPanel
        apiClient={apiClient}
        bridge={bridge}
        onNavigateToBackups={onNavigateToBackups}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('health-check-sqlite_integrity')).toBeInTheDocument();
      expect(screen.getByTestId('health-issues-list')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('health-repair-reindex-btn'));
    await waitFor(() => expect(runIntegrityRepair).toHaveBeenCalledWith('reindex_and_recover'));
    expect(screen.getByTestId('health-feedback')).toHaveTextContent('Recovered 1 session state');

    fireEvent.click(screen.getByTestId('health-open-logs-btn'));
    expect(openLogsFolder).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('health-goto-backups-btn'));
    expect(onNavigateToBackups).toHaveBeenCalledTimes(1);
  });

  it('forwards React ErrorBoundary crashes to reportRendererCrash', () => {
    const reportRendererCrash = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { kandelaDesktop: Partial<KandelaDesktopBridge> }).kandelaDesktop = {
      reportRendererCrash,
    };

    const Boom = () => {
      throw new Error('Test render boom');
    };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong in the UI');
    expect(reportRendererCrash).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'renderer-boundary',
        message: 'Test render boom',
      }),
    );
    errSpy.mockRestore();
  });
});
