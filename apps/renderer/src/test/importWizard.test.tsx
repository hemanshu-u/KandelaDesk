import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KandelaApiClient } from '../api/client';
import { ImportWizardView } from '../components/data/ImportWizardView';

describe('ImportWizardView state machine and dual-timezone preview', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('walks through file inspection, timezone verification, dual preview, and live WS progress', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/data/inspect-files')) {
        return new Response(
          JSON.stringify({
            inspections: [
              {
                file_path: 'C:\\src\\DAT_ASCII_XAUUSD_M1_2020.csv',
                file_name: 'DAT_ASCII_XAUUSD_M1_2020.csv',
                file_size_bytes: 23000000,
                file_hash: 'h123',
                file_format: 'csv',
                delimiter: ';',
                decimal_separator: '.',
                has_header: false,
                columns: ['col_0', 'col_1', 'col_2', 'col_3', 'col_4', 'col_5'],
                timestamp_format: 'histdata_compact',
                has_explicit_offset: false,
                column_mapping: {
                  time_column: 'col_0',
                  open_column: 'col_1',
                  high_column: 'col_2',
                  low_column: 'col_3',
                  close_column: 'col_4',
                  volume_column: 'col_5',
                },
                detected_resolutions: ['1m'],
                segment_previews: [],
                bar_timestamp_convention: 'open',
                convention_reason: 'Period start boundaries',
                suggested_symbol: 'XAUUSD',
                resolved_registry_symbol: 'XAUUSD',
                suggested_timezone: 'EST',
                companion_gap_file: 'C:\\src\\DAT_ASCII_XAUUSD_M1_2020.txt',
                estimated_rows: 340000,
                already_imported: false,
                preview_head: [
                  {
                    row_number: 1,
                    raw_time: '20200101 180000',
                    parsed_utc: '2020-01-01T23:00:00Z',
                    open: 1517.2,
                    high: 1518.0,
                    low: 1517.0,
                    close: 1517.5,
                    volume: 0,
                  },
                ],
                preview_tail: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/data/verify-timezone')) {
        return new Response(
          JSON.stringify({
            target_file: 'C:\\src\\DAT_ASCII_XAUUSD_M1_2020.csv',
            reference_file: 'C:\\src\\exness_XAUUSD_H1.csv',
            months_analyzed: 12,
            recommended_timezone: 'EST',
            recommended_bar_convention: 'open',
            confidence: 0.991,
            dst_transitions_detected: [],
            monthly_results: [],
            notes: ['All overlapping months aligned strictly at fixed UTC-05:00 (no DST).'],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/data/imports')) {
        return new Response(
          JSON.stringify({ job_id: 'job-wiz-1', status: 'pending' }),
          { status: 202 },
        );
      }
      if (url.endsWith('/api/v1/data/imports/job-wiz-1')) {
        return new Response(
          JSON.stringify({
            id: 'job-wiz-1',
            status: 'running',
            progress: 0.4,
            stage: 'importing',
            total_files: 1,
            processed_files: 0,
            started_at: '2026-01-01T00:00:00Z',
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const apiClient = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:40000', token: 't' }, fetchMock);
    const onImportCompleted = vi.fn();
    const onGoToLibrary = vi.fn();

    const { rerender } = render(
      <ImportWizardView
        apiClient={apiClient}
        bridge={undefined}
        displayTimezone="Asia/Kolkata"
        registeredInstruments={[]}
        liveWsEvent={null}
        onImportCompleted={onImportCompleted}
        onGoToLibrary={onGoToLibrary}
      />,
    );

    // Step 1: Enter path manually and inspect
    const pathsArea = screen.getByLabelText(/Or paste explicit file path/i);
    fireEvent.change(pathsArea, { target: { value: 'C:\\src\\DAT_ASCII_XAUUSD_M1_2020.csv' } });
    fireEvent.click(screen.getByRole('button', { name: /Inspect & Preview Selected/i }));

    // Step 2: Check dual preview in IST & UTC and gap badge
    expect(await screen.findByText('DAT_ASCII_XAUUSD_M1_2020.csv')).toBeInTheDocument();
    expect(screen.getByText('Gap .txt Attached')).toBeInTheDocument();
    expect(screen.getByText('2020-01-02 04:30:00 IST')).toBeInTheDocument();
    expect(screen.getByText('2020-01-01 23:00:00 UTC')).toBeInTheDocument();

    // Run Timezone Verifier
    fireEvent.change(screen.getByLabelText(/UTC Reference File/i), {
      target: { value: 'C:\\src\\exness_XAUUSD_H1.csv' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Verify Source Timezone vs UTC Ref/i }));
    expect(await screen.findByText(/Timezone Verifier Result: EST/i)).toBeInTheDocument();

    // Step 3: Start import and check live WS progress
    fireEvent.click(screen.getByRole('button', { name: /Start Import/i }));
    expect(await screen.findByText(/job-wiz-1/i)).toBeInTheDocument();

    rerender(
      <ImportWizardView
        apiClient={apiClient}
        bridge={undefined}
        displayTimezone="Asia/Kolkata"
        registeredInstruments={[]}
        liveWsEvent={{
          jobId: 'job-wiz-1',
          eventType: 'progress',
          progress: 0.75,
          stage: 'streaming',
          fileName: 'DAT_ASCII_XAUUSD_M1_2020.csv',
          rowsProcessed: 250000,
        }}
        onImportCompleted={onImportCompleted}
        onGoToLibrary={onGoToLibrary}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/75%/)).toBeInTheDocument();
      expect(screen.getByText(/250000 rows/)).toBeInTheDocument();
    });
  });
});
