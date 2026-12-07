import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { KandelaDesktopBridge, SidecarStatusSnapshot } from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ErrorBoundary } from '../components/ErrorBoundary';

function createMockBridge(initialStatus: SidecarStatusSnapshot) {
  let listener: ((status: SidecarStatusSnapshot) => void) | null = null;
  const retryBackend = vi.fn().mockResolvedValue(initialStatus);
  const openLogsFolder = vi.fn().mockResolvedValue({ ok: true, path: 'C:\\logs' });
  const setWindowTheme = vi.fn().mockResolvedValue({ ok: true });

  const bridge: KandelaDesktopBridge = {
    getSidecarStatus: vi.fn().mockResolvedValue(initialStatus),
    onSidecarStatus: vi.fn((cb) => {
      listener = cb;
      return () => {
        listener = null;
      };
    }),
    retryBackend,
    openLogsFolder,
    getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
    selectFiles: vi.fn().mockResolvedValue([]),
    selectFolder: vi.fn().mockResolvedValue(null),
    saveExportFile: vi.fn().mockResolvedValue({ ok: true, path: 'C:\\report.json' }),
    setWindowTheme,
  };

  return {
    bridge,
    retryBackend,
    openLogsFolder,
    setWindowTheme,
    emitStatus: (next: SidecarStatusSnapshot) => listener?.(next),
  };
}

class StubWebSocket {
  static instances: StubWebSocket[] = [];
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  constructor(readonly url: string) {
    StubWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.onopen?.({});
      this.onmessage?.({
        data: JSON.stringify({
          type: 'heartbeat',
          channel: 'system.heartbeat',
          ts: 1700000000000,
          payload: { seq: 7, uptime_seconds: 1.5 },
        }),
      });
    });
  }

  send = vi.fn();
  close = vi.fn();
}

describe('Renderer Shell and System Page', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
    StubWebSocket.instances = [];
    vi.restoreAllMocks();
  });

  it('renders startup error screen with Retry and Open Logs buttons', async () => {
    const { bridge, retryBackend, openLogsFolder } = createMockBridge({
      state: 'error',
      attempt: 3,
      maxAttempts: 3,
      message: 'Backend failed to bind port.',
      errorDetails: 'Trace: bind failure',
    });

    render(<App bridge={bridge} />);

    expect(await screen.findByText('Backend Startup Failed')).toBeInTheDocument();
    expect(screen.getByText('Trace: bind failure')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Logs' }));

    expect(retryBackend).toHaveBeenCalledTimes(1);
    expect(openLogsFolder).toHaveBeenCalledTimes(1);
  });

  it('renders shell sidebar, status bar, health/system info, and live heartbeat', async () => {
    globalThis.WebSocket = StubWebSocket as unknown as typeof WebSocket;
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: '00:00',
            values: { display_timezone: 'Asia/Kolkata', daily_candle_anchor: '00:00' },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/v1/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_version: '0.1.0',
            backend_version: '0.1.0',
            uptime_seconds: 2.3,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 2 },
            data_dir: 'C:\\Users\\hp\\AppData\\Roaming\\KandelaDesk',
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          os: 'Windows',
          os_version: '10.0.26100',
          architecture: 'AMD64',
          python_version: '3.13.18',
          data_dir: 'C:\\Users\\hp\\AppData\\Roaming\\KandelaDesk',
          db_dir: 'C:\\Users\\hp\\AppData\\Roaming\\KandelaDesk\\db',
          market_dir: 'C:\\Users\\hp\\AppData\\Roaming\\KandelaDesk\\market',
          logs_dir: 'C:\\Users\\hp\\AppData\\Roaming\\KandelaDesk\\logs',
          pid: 4242,
        }),
        { status: 200 }
      );
    });

    const { bridge, emitStatus, setWindowTheme } = createMockBridge({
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
    });

    render(<App bridge={bridge} />);

    expect(await screen.findByText('System Diagnostics')).toBeInTheDocument();
    expect(await screen.findByText('ok (schema v2)')).toBeInTheDocument();
    expect(await screen.findByText('3.13.18')).toBeInTheDocument();
    expect(await screen.findByText('#7')).toBeInTheDocument();

    expect(screen.getByText('Backend: Connected')).toBeInTheDocument();
    expect(screen.getByText('WebSocket: Connected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dashboard/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Data/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Settings/i })).toBeInTheDocument();

    // Verify custom TitleBar theme toggle syncs document data-theme and Electron window bridge
    const themeToggleBtn = screen.getByTestId('titlebar-theme-toggle');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    fireEvent.click(themeToggleBtn);
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(setWindowTheme).toHaveBeenCalledWith('light');
    });
    fireEvent.click(screen.getByTestId('titlebar-theme-toggle'));
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(setWindowTheme).toHaveBeenCalledWith('dark');
    });

    // Verify reconnecting banner appears when sidecar temporarily drops
    act(() => {
      emitStatus({
        state: 'reconnecting',
        attempt: 1,
        maxAttempts: 3,
        message: 'Backend exited unexpectedly. Reconnecting (1/3)...',
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/Reconnecting \(1\/3\)/)).toBeInTheDocument();
    });
  });

  it('ErrorBoundary catches render errors and exposes Copy error details button', () => {
    const Boom = () => {
      throw new Error('Synthetic render failure');
    };
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>
    );

    expect(screen.getByText('Something went wrong in the UI')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy error details' })).toBeInTheDocument();
    consoleSpy.mockRestore();
  });
});
