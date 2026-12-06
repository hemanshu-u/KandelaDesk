import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KandelaDesktopBridge } from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { BackupsSettingsPanel } from '../components/settings/BackupsSettingsPanel';

afterEach(() => {
  cleanup();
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
