import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AstraDesktopBridge, SidecarStatusSnapshot } from '@trading-astra/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const chartMockState = {
  lastOptions: null as Record<string, unknown> | null,
  candleDataCount: 0,
  volumeSeriesAdded: 0,
  volumeSeriesRemoved: 0,
  crosshairListeners: [] as Array<(p: { time?: number }) => void>,
  logicalRangeListeners: [] as Array<(r: { from: number; to: number } | null) => void>,
};

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: (_el: HTMLElement, options: Record<string, unknown>) => {
      chartMockState.lastOptions = options;
      const makeSeries = (isVol: boolean) => ({
        setData: (rows: unknown[]) => {
          if (!isVol) chartMockState.candleDataCount = rows.length;
        },
        applyOptions: vi.fn(),
      });
      return {
        applyOptions: (next: Record<string, unknown>) => {
          chartMockState.lastOptions = { ...chartMockState.lastOptions, ...next };
        },
        addSeries: (def: unknown) => {
          const isVol = def === actual.HistogramSeries;
          if (isVol) chartMockState.volumeSeriesAdded += 1;
          return makeSeries(isVol);
        },
        removeSeries: () => {
          chartMockState.volumeSeriesRemoved += 1;
        },
        panes: () => [{ setHeight: vi.fn() }, { setHeight: vi.fn() }],
        priceScale: () => ({ applyOptions: vi.fn() }),
        timeScale: () => ({
          fitContent: vi.fn(),
          setVisibleLogicalRange: vi.fn(),
          getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
          getVisibleRange: () => null,
          subscribeVisibleLogicalRangeChange: (fn: (r: { from: number; to: number } | null) => void) => {
            chartMockState.logicalRangeListeners.push(fn);
          },
          unsubscribeVisibleLogicalRangeChange: vi.fn(),
        }),
        subscribeCrosshairMove: (fn: (p: { time?: number }) => void) => {
          chartMockState.crosshairListeners.push(fn);
        },
        unsubscribeCrosshairMove: vi.fn(),
        remove: vi.fn(),
      };
    },
  };
});

import { App } from '../App';

class StubWs {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  constructor() {
    queueMicrotask(() => this.onopen?.({}));
  }
  send = vi.fn();
  close = vi.fn();
}

function createReadyBridge(): AstraDesktopBridge {
  const ready: SidecarStatusSnapshot = {
    state: 'ready',
    attempt: 0,
    maxAttempts: 3,
    message: 'Connected',
    config: {
      baseUrl: 'http://127.0.0.1:49999',
      wsUrl: 'ws://127.0.0.1:49999/ws',
      token: 'tok-chart',
      appVersion: '0.1.0',
    },
  };
  return {
    getSidecarStatus: vi.fn().mockResolvedValue(ready),
    onSidecarStatus: vi.fn(() => () => {}),
    retryBackend: vi.fn().mockResolvedValue(ready),
    openLogsFolder: vi.fn().mockResolvedValue({ ok: true, path: 'C:\\logs' }),
    getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
    selectFiles: vi.fn().mockResolvedValue([]),
    selectFolder: vi.fn().mockResolvedValue(null),
    saveExportFile: vi.fn().mockResolvedValue({ ok: true, path: 'C:\\out.json' }),
  };
}

describe('Chart Viewer, Legend, Range Honesty, Paging & Themes', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  beforeEach(() => {
    chartMockState.lastOptions = null;
    chartMockState.candleDataCount = 0;
    chartMockState.volumeSeriesAdded = 0;
    chartMockState.volumeSeriesRemoved = 0;
    chartMockState.crosshairListeners = [];
    chartMockState.logicalRangeListeners = [];
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
    vi.restoreAllMocks();
  });

  it('renders chart controls, OHLC legend, unavailable tooltip, honest banner switch, left paging, and theme toggle', async () => {
    globalThis.WebSocket = StubWs as unknown as typeof WebSocket;

    const candleRequests: string[] = [];
    let currentTheme: 'dark' | 'light' = 'dark';

    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'America/New_York', time: '17:00' },
            daily_candle_anchor_label: 'NY 17:00',
            ui_theme: currentTheme,
            values: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/settings/theme')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { ui_theme: 'dark' | 'light' };
        currentTheme = body.ui_theme;
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'America/New_York', time: '17:00' },
            daily_candle_anchor_label: 'NY 17:00',
            ui_theme: currentTheme,
            values: {},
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
            uptime_seconds: 1,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 4 },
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
            python_version: '3.13',
            data_dir: 'C:\\data',
            db_dir: 'C:\\data\\db',
            market_dir: 'C:\\data\\market',
            logs_dir: 'C:\\data\\logs',
            pid: 100,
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
                  display_name: 'Gold / US Dollar',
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
                  broker_aliases: [],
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
                resolutions: ['15m'],
                total_rows: 100,
                segment_count: 1,
                overall_quality_score: 99,
                has_spread: true,
                has_volume: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/coverage')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            data_version: 1,
            anchor: { tz: 'America/New_York', time: '17:00' },
            timeframes: [
              {
                timeframe: '1m',
                status: 'unavailable',
                finest_native_resolutions: [],
                unavailable_ranges: [
                  {
                    start_utc: '2024-01-01T00:00:00Z',
                    end_utc: '2024-02-01T00:00:00Z',
                    reason: 'Finest stored resolution in this range is 15m; 1m cannot be constructed.',
                    finest_available_resolution: '15m',
                  },
                ],
                spans: [],
              },
              {
                timeframe: '5m',
                status: 'partial',
                available_from_utc: '2024-01-01T00:00:00Z',
                available_to_utc: '2024-01-03T00:00:00Z',
                finest_native_resolutions: ['1m'],
                unavailable_ranges: [
                  {
                    start_utc: '2024-01-03T00:00:00Z',
                    end_utc: '2024-02-01T00:00:00Z',
                    reason: 'Finest stored resolution in this range is 15m.',
                    finest_available_resolution: '15m',
                  },
                ],
                spans: [],
              },
              {
                timeframe: '15m',
                status: 'available',
                available_from_utc: '2024-01-01T00:00:00Z',
                available_to_utc: '2024-02-01T00:00:00Z',
                finest_native_resolutions: ['15m'],
                unavailable_ranges: [],
                spans: [],
              },
              {
                timeframe: '1H',
                status: 'available',
                available_from_utc: '2024-01-01T00:00:00Z',
                available_to_utc: '2024-02-01T00:00:00Z',
                finest_native_resolutions: ['15m'],
                unavailable_ranges: [],
                spans: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/range')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            first_bar_utc: '2024-01-01T00:00:00Z',
            last_bar_utc: '2024-02-01T00:00:00Z',
            available_resolutions: ['15m'],
            data_version: 1,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/settings/chart-prefs/')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            timeframe: '5m',
            scale_mode: 'normal',
            invert_scale: false,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/candles')) {
        candleRequests.push(url);
        const parsedUrl = new URL(url);
        const tf = parsedUrl.searchParams.get('timeframe') ?? '1H';
        const hasBefore = parsedUrl.searchParams.has('before');
        const tBase = hasBefore ? 1704150000 : 1704236400;
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            timeframe: tf,
            anchor: { tz: 'America/New_York', time: '17:00' },
            data_version: 1,
            count: 2,
            has_more_left: !hasBefore,
            time: [tBase, tBase + 3600],
            open: [2041.25, 2044.1],
            high: [2046.8, 2048.5],
            low: [2040.0, 2043.2],
            close: [2044.1, 2047.9],
            volume: [310, 420],
            spread: [15, 19],
            spread_max: [17, 21],
            partial: [false, false],
            anchor_mismatch: [false, false],
            native_resolution: [tf === '15m' ? '15m' : '1m', tf === '15m' ? '15m' : '1m'],
            native_resolution_by_range: [],
            unavailable_ranges:
              tf === '5m'
                ? [
                    {
                      start_utc: '2024-01-03T00:00:00Z',
                      end_utc: '2024-02-01T00:00:00Z',
                      reason: 'Finest stored resolution in this range is 15m.',
                      finest_available_resolution: '15m',
                    },
                  ]
                : [],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<App bridge={createReadyBridge()} initialPage="chart" />);

    // Saved timeframe '5m' (built from 1m) loads initial bars + compact Native badge + volume sub-pane
    expect(await screen.findByText('2047.90')).toBeInTheDocument();
    const nativeBadge = screen.getByTestId('legend-coverage-badge');
    expect(nativeBadge).toHaveTextContent('Native 1m');
    expect(chartMockState.volumeSeriesAdded).toBe(1);

    // Clicking Native badge opens merged coverage list popover cleanly
    fireEvent.click(nativeBadge);
    expect(screen.getByLabelText('Stored native resolution coverage')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close coverage details' }));

    // Alerts placeholder & unbuilt Brush remain disabled while Phase 7 drawing tools & Phase 8 Indicators are enabled
    expect(screen.getByRole('button', { name: 'Indicators' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Alerts' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Trendline' })).toBeEnabled();
    const brushTool = screen.getByRole('button', { name: 'Brush tool (Future phase)' });
    expect(brushTool).toBeDisabled();
    expect(brushTool.getAttribute('title')).toContain('disabled');

    // Bottom trading dock starts collapsed and toggles cleanly from status bar
    expect(screen.queryByRole('tab', { name: /^Positions/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Trading Panel' }));
    expect(screen.getByRole('tab', { name: /^Positions/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    expect(screen.getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse bottom dock' }));
    expect(screen.queryByRole('tab', { name: /^Positions/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand bottom dock' }));
    expect(screen.getByRole('tab', { name: /^Positions/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse bottom dock' }));

    // Pin/unpin extra timeframe (1W) via More timeframes popover
    fireEvent.click(screen.getByRole('button', { name: 'More timeframes' }));
    const pin1W = await screen.findByRole('button', { name: 'Pin 1W' });
    fireEvent.click(pin1W);
    expect(screen.getByRole('button', { name: 'Unpin 1W' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unpin 1W' }));
    fireEvent.click(screen.getByRole('button', { name: 'More timeframes' }));

    // 1m button is disabled with explanatory tooltip
    const m1Btn = screen.getByRole('button', { name: '1m' });
    expect(m1Btn).toBeDisabled();
    expect(m1Btn.getAttribute('title')).toContain('15m');

    // Honest banner offers 1-click switch to 15m without silent auto-switch
    const switchBtn = await screen.findByRole('button', { name: 'Switch to 15m' });
    fireEvent.click(switchBtn);
    await waitFor(() => {
      expect(screen.getByTestId('legend-coverage-badge')).toHaveTextContent('Native 15m');
    });

    // Crosshair hover updates OHLC legend to hovered bar (2041.25 open / 2044.10 close)
    act(() => {
      chartMockState.crosshairListeners.forEach((cb) => cb({ time: 1704236400 }));
    });
    expect(await screen.findByText('2041.25')).toBeInTheDocument();

    // Scroll to left edge triggers cursor page fetch (`before=...`)
    act(() => {
      chartMockState.logicalRangeListeners.forEach((cb) => cb({ from: 5, to: 100 }));
    });
    await waitFor(() => {
      expect(candleRequests.some((r) => r.includes('before=1704236400'))).toBe(true);
    });

    // Theme toggle inside Chart Settings persists light mode cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch to Light theme' }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    });
  });

  it('hides volume sub-pane when volume is null and updates daily anchor via Settings page', async () => {
    globalThis.WebSocket = StubWs as unknown as typeof WebSocket;
    let putAnchorCalled = false;

    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'America/New_York', time: '17:00' },
            daily_candle_anchor_label: 'NY 17:00',
            ui_theme: 'dark',
            values: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/settings/daily-candle-anchor') && init?.method === 'PUT') {
        putAnchorCalled = true;
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'UTC', time: '00:00' },
            daily_candle_anchor_label: 'UTC 00:00',
            ui_theme: 'dark',
            values: {},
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
            uptime_seconds: 1,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 4 },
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
            python_version: '3.13',
            data_dir: 'C:\\data',
            db_dir: 'C:\\data\\db',
            market_dir: 'C:\\data\\market',
            logs_dir: 'C:\\data\\logs',
            pid: 100,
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
                  symbol: 'EURUSD',
                  display_name: 'Euro vs US Dollar',
                  asset_class: 'forex',
                  digits: 5,
                  pip_size: 0.0001,
                  tick_size: 0.00001,
                  tick_value: 1,
                  contract_size: 100000,
                  lot_min: 0.01,
                  lot_max: 100,
                  lot_step: 0.01,
                  base_currency: 'EUR',
                  quote_currency: 'USD',
                  margin_currency: 'EUR',
                  broker_aliases: [],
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
                symbol: 'EURUSD',
                resolutions: ['1H'],
                total_rows: 10,
                segment_count: 1,
                overall_quality_score: 100,
                has_spread: false,
                has_volume: false,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/coverage')) {
        return new Response(
          JSON.stringify({
            symbol: 'EURUSD',
            data_version: 1,
            anchor: { tz: 'America/New_York', time: '17:00' },
            timeframes: [
              {
                timeframe: '1H',
                status: 'available',
                available_from_utc: '2024-01-01T00:00:00Z',
                available_to_utc: '2024-01-02T00:00:00Z',
                finest_native_resolutions: ['1H'],
                unavailable_ranges: [],
                spans: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/range')) {
        return new Response(
          JSON.stringify({
            symbol: 'EURUSD',
            first_bar_utc: '2024-01-01T00:00:00Z',
            last_bar_utc: '2024-01-02T00:00:00Z',
            available_resolutions: ['1H'],
            data_version: 1,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/settings/chart-prefs/')) {
        return new Response(
          JSON.stringify({ symbol: 'EURUSD', timeframe: '1H', scale_mode: 'normal', invert_scale: false }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/candles')) {
        return new Response(
          JSON.stringify({
            symbol: 'EURUSD',
            timeframe: '1H',
            anchor: { tz: 'America/New_York', time: '17:00' },
            data_version: 1,
            count: 1,
            has_more_left: false,
            time: [1704067200],
            open: [1.10234],
            high: [1.1045],
            low: [1.1011],
            close: [1.10388],
            volume: [null],
            spread: [null],
            spread_max: [null],
            partial: [false],
            anchor_mismatch: [false],
            native_resolution: ['1H'],
            native_resolution_by_range: [],
            unavailable_ranges: [],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<App bridge={createReadyBridge()} initialPage="chart" />);

    expect(await screen.findByText('1.10388')).toBeInTheDocument();
    expect(chartMockState.volumeSeriesAdded).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'UTC 00:00' }));
    await waitFor(() => {
      expect(putAnchorCalled).toBe(true);
    });
  });
});
