import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { KandelaDesktopBridge, SidecarStatusSnapshot } from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';

function createReadyBridge(): KandelaDesktopBridge {
  const ready: SidecarStatusSnapshot = {
    state: 'ready',
    attempt: 0,
    maxAttempts: 3,
    message: 'Backend connected',
    config: {
      baseUrl: 'http://127.0.0.1:49999',
      wsUrl: 'ws://127.0.0.1:49999/ws',
      token: 'tok-xyz',
      appVersion: '0.1.0',
    },
  };
  return {
    getSidecarStatus: vi.fn().mockResolvedValue(ready),
    onSidecarStatus: vi.fn(() => () => {}),
    retryBackend: vi.fn().mockResolvedValue(ready),
    openLogsFolder: vi.fn().mockResolvedValue({ ok: true, path: 'C:\\logs' }),
    getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
    selectFiles: vi.fn().mockResolvedValue(['C:\\data\\xau.csv']),
    selectFolder: vi.fn().mockResolvedValue('C:\\data'),
    saveExportFile: vi.fn().mockResolvedValue({ ok: true, path: 'C:\\report.json' }),
  };
}

class StubWs {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  constructor(readonly url: string) {
    queueMicrotask(() => this.onopen?.({}));
  }

  send = vi.fn();
  close = vi.fn();
}

describe('Phase 1 Data Manager UI and Display Timezone Toggle', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
    vi.restoreAllMocks();
  });

  it('toggles global display timezone between IST UTC+05:30 and UTC, and displays Data Library & typed delete guard', async () => {
    globalThis.WebSocket = StubWs as unknown as typeof WebSocket;

    const tzUpdates: string[] = [];
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: '00:00',
            values: { display_timezone: 'Asia/Kolkata', daily_candle_anchor: '00:00' },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/settings/display-timezone')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { display_timezone: string };
        tzUpdates.push(parsed.display_timezone);
        return new Response(
          JSON.stringify({
            display_timezone: parsed.display_timezone,
            daily_candle_anchor: '00:00',
            values: { display_timezone: parsed.display_timezone },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_version: '0.1.0',
            backend_version: '0.1.0',
            uptime_seconds: 1.0,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 3 },
            data_dir: 'C:\\data',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/system/info')) {
        return new Response(
          JSON.stringify({
            os: 'Windows',
            os_version: '11',
            architecture: 'AMD64',
            python_version: '3.13.18',
            data_dir: 'C:\\data',
            db_dir: 'C:\\db',
            market_dir: 'C:\\market',
            logs_dir: 'C:\\logs',
            pid: 1234,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/instruments')) {
        return new Response(
          JSON.stringify({
            instruments: [
              {
                instrument: {
                  symbol: 'XAUUSD',
                  display_name: 'Gold vs US Dollar',
                  asset_class: 'metal',
                  digits: 2,
                  pip_size: 0.1,
                  tick_size: 0.01,
                  tick_value: 1,
                  contract_size: 100,
                  lot_min: 0.01,
                  lot_max: 100,
                  lot_step: 0.01,
                  base_currency: 'XAU',
                  quote_currency: 'USD',
                  margin_currency: 'USD',
                  broker_aliases: ['GOLD'],
                },
                has_data: true,
              },
            ],
            presets: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/data/library')) {
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: 'XAUUSD',
                instrument: {
                  symbol: 'XAUUSD',
                  display_name: 'Gold vs US Dollar',
                  asset_class: 'metal',
                  digits: 2,
                  pip_size: 0.1,
                  tick_size: 0.01,
                  tick_value: 1,
                  contract_size: 100,
                  lot_min: 0.01,
                  lot_max: 100,
                  lot_step: 0.01,
                  base_currency: 'XAU',
                  quote_currency: 'USD',
                  margin_currency: 'USD',
                  broker_aliases: ['GOLD'],
                },
                resolutions: ['1m', '5m'],
                start_utc: '2020-01-01T00:00:00Z',
                end_utc: '2025-12-31T00:00:00Z',
                total_rows: 1500000,
                segment_count: 2,
                overall_quality_score: 96.4,
                has_spread: true,
                spread_from_utc: '2021-01-01T00:00:00Z',
                has_volume: false,
                issue_counts: { info: 1, warning: 0 },
                quarantined_count: 1,
                seam_count: 1,
                segments: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/data/library/XAUUSD')) {
        return new Response(
          JSON.stringify({
            summary: {
              symbol: 'XAUUSD',
              resolutions: ['1m', '5m'],
              start_utc: '2020-01-01T00:00:00Z',
              end_utc: '2025-12-31T00:00:00Z',
              total_rows: 1500000,
              segment_count: 2,
              overall_quality_score: 96.4,
              has_spread: true,
              spread_from_utc: '2021-01-01T00:00:00Z',
              has_volume: false,
              issue_counts: { info: 1 },
              quarantined_count: 1,
              seam_count: 1,
              segments: [],
            },
            sources: [
              {
                id: 'src-1',
                name: 'HistData 2020',
                file_path: 'C:\\xau.csv',
                file_hash: 'abc',
                imported_at: '2026-01-01T00:00:00Z',
                importer_version: '1.0.0',
                original_timezone: 'EST',
                priority: 200,
                row_count: 300000,
                status: 'completed',
              },
            ],
            segments: [
              {
                segment_id: 'seg-1',
                symbol: 'XAUUSD',
                native_resolution: '1m',
                start_utc: '2020-01-01T00:00:00Z',
                end_utc: '2020-12-31T23:59:00Z',
                row_count: 300000,
                source_id: 'src-1',
                source_name: 'HistData 2020',
                priority: 200,
                quality_score: 96.4,
                quality_breakdown: {
                  integrity_score: 35,
                  completeness_score: 29.4,
                  consistency_score: 20,
                  richness_score: 12,
                  total_score: 96.4,
                  deductions: [],
                },
                has_spread: false,
                has_volume: false,
                is_active: true,
              },
            ],
            seams: [],
            issues: [
              {
                id: 1,
                job_id: 'j1',
                symbol: 'XAUUSD',
                severity: 'info',
                type: 'all_zero_volume',
                start_utc: '2020-01-01T00:00:00Z',
                end_utc: '2020-12-31T23:59:00Z',
                count: 1,
                details: {},
              },
            ],
            quarantined_rows: [
              {
                id: 1,
                job_id: 'j1',
                symbol: 'XAUUSD',
                row_number: 42,
                raw_time: '20200101 000000',
                time_utc: '2020-01-01T05:00:00Z',
                reason: 'invalid_ohlc',
                raw_row: { open: 1500, high: 1400 },
              },
            ],
            quarantined_total: 1,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    render(<App bridge={createReadyBridge()} initialPage="data" />);

    expect(await screen.findByText('Data Manager')).toBeInTheDocument();
    expect((await screen.findAllByText('XAUUSD')).length).toBeGreaterThan(0);
    expect(await screen.findByText(/1m, 5m/)).toBeInTheDocument();

    // StatusBar starts at IST UTC+05:30 and timestamps render in IST
    const toggleBtn = await screen.findByRole('button', { name: 'IST UTC+05:30' });
    expect(toggleBtn).toBeInTheDocument();
    expect(screen.getAllByText(/2020-01-01 05:30:00 IST/).length).toBeGreaterThan(0);

    // Toggle to UTC -> persists UTC & timestamps switch cleanly
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(tzUpdates).toContain('UTC');
    });
    expect(screen.getByRole('button', { name: 'UTC UTC+00:00' })).toBeInTheDocument();

    // Delete button locked until typed symbol confirmation matches
    const delBtn = screen.getByRole('button', { name: 'Delete Symbol Data' });
    expect(delBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Confirm delete XAUUSD'), {
      target: { value: 'XAUUSD' },
    });
    expect(delBtn).toBeEnabled();

    // Validation & Quarantine tab renders quarantined row details
    fireEvent.click(screen.getByRole('tab', { name: 'Validation & Quarantine' }));
    expect(await screen.findByText('invalid_ohlc')).toBeInTheDocument();
    expect(screen.getByText('all_zero_volume')).toBeInTheDocument();

    // Instruments tab shows Delete blocked when has_data is true
    fireEvent.click(screen.getByRole('tab', { name: /Instruments/i }));
    const deleteInstBtn = await screen.findByRole('button', { name: 'Delete' });
    expect(deleteInstBtn).toBeDisabled();
  });
});
