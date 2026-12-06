import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  KandelaDesktopBridge,
  ChartCoverageResponse,
  SidecarStatusSnapshot,
} from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCoverageEraChips,
  buildVisibleRangeHonestyNotice,
  epochSecToDdMmYyyy,
  getTimeframeStatusInWindow,
  isoDateToDdMmYyyy,
  parseJumpDateInput,
} from '../chart/coverageHonesty';

const paneSpy = {
  setVisibleLogicalRange: vi.fn(),
  setDataCalls: 0,
  lastViewportCmd: null as unknown,
};

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: () => {
      const makeSeries = () => ({
        setData: () => {
          paneSpy.setDataCalls += 1;
        },
        applyOptions: vi.fn(),
      });
      return {
        applyOptions: vi.fn(),
        addSeries: () => makeSeries(),
        removeSeries: vi.fn(),
        panes: () => [{ setHeight: vi.fn() }, { setHeight: vi.fn() }],
        priceScale: () => ({ applyOptions: vi.fn() }),
        timeScale: () => ({
          fitContent: vi.fn(),
          setVisibleLogicalRange: paneSpy.setVisibleLogicalRange,
          getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
          getVisibleRange: () => null,
          subscribeVisibleLogicalRangeChange: vi.fn(),
          unsubscribeVisibleLogicalRangeChange: vi.fn(),
        }),
        subscribeCrosshairMove: vi.fn(),
        unsubscribeCrosshairMove: vi.fn(),
        remove: vi.fn(),
      };
    },
  };
});

import { App } from '../App';

const REALISTIC_XAUUSD_COVERAGE: ChartCoverageResponse = {
  symbol: 'XAUUSD',
  data_version: 1,
  anchor: { tz: 'Asia/Kolkata', time: '00:00' },
  timeframes: [
    {
      timeframe: '1m',
      status: 'partial',
      available_from_utc: '2016-01-03T23:01:00Z',
      available_to_utc: '2020-12-31T21:59:00Z',
      finest_native_resolutions: ['1m'],
      unavailable_ranges: [
        {
          start_utc: '2016-12-30T21:49:00Z',
          end_utc: '2017-01-02T23:01:00Z',
          reason: 'Finest stored resolution in this range is 1D; 1m cannot be constructed.',
          finest_available_resolution: '1D',
        },
        {
          start_utc: '2020-12-31T21:59:00Z',
          end_utc: '2021-07-02T10:15:00Z',
          reason: 'Finest stored resolution in this range is 1H; 1m cannot be constructed.',
          finest_available_resolution: '1H',
        },
        {
          start_utc: '2021-07-02T10:15:00Z',
          end_utc: '2026-06-01T20:00:00Z',
          reason: 'Finest stored resolution in this range is 15m; 1m cannot be constructed.',
          finest_available_resolution: '15m',
        },
      ],
      spans: [
        {
          start_utc: '2016-01-03T23:01:00Z',
          end_utc: '2016-12-30T21:49:00Z',
          status: 'available',
          native_resolution: '1m',
        },
        {
          start_utc: '2016-12-30T21:49:00Z',
          end_utc: '2017-01-02T23:01:00Z',
          status: 'unavailable',
          native_resolution: '1D',
        },
        {
          start_utc: '2017-01-02T23:01:00Z',
          end_utc: '2020-12-31T21:59:00Z',
          status: 'available',
          native_resolution: '1m',
        },
        {
          start_utc: '2020-12-31T21:59:00Z',
          end_utc: '2021-07-02T10:15:00Z',
          status: 'unavailable',
          native_resolution: '1H',
        },
        {
          start_utc: '2021-07-02T10:15:00Z',
          end_utc: '2026-06-01T20:00:00Z',
          status: 'unavailable',
          native_resolution: '15m',
        },
        {
          start_utc: '2026-06-01T20:00:00Z',
          end_utc: '2026-11-27T19:45:00Z',
          status: 'unavailable',
          native_resolution: '5m',
        },
      ],
    },
    {
      timeframe: '1H',
      status: 'partial',
      available_from_utc: '2016-01-03T23:01:00Z',
      available_to_utc: '2026-11-27T20:00:00Z',
      finest_native_resolutions: ['1m', '1H', '15m', '5m'],
      unavailable_ranges: [
        {
          start_utc: '2016-12-30T21:49:00Z',
          end_utc: '2017-01-02T23:01:00Z',
          reason: 'Finest stored resolution in this range is 1D.',
          finest_available_resolution: '1D',
        },
      ],
      spans: [
        {
          start_utc: '2016-01-03T23:01:00Z',
          end_utc: '2020-12-31T21:59:00Z',
          status: 'available',
          native_resolution: '1m',
        },
        {
          start_utc: '2020-12-31T21:59:00Z',
          end_utc: '2021-07-02T10:15:00Z',
          status: 'available',
          native_resolution: '1H',
        },
        {
          start_utc: '2021-07-02T10:15:00Z',
          end_utc: '2026-06-01T20:00:00Z',
          status: 'available',
          native_resolution: '15m',
        },
        {
          start_utc: '2026-06-01T20:00:00Z',
          end_utc: '2026-11-27T19:45:00Z',
          status: 'available',
          native_resolution: '5m',
        },
      ],
    },
    {
      timeframe: '15m',
      status: 'partial',
      available_from_utc: '2016-01-03T23:01:00Z',
      available_to_utc: '2026-11-27T19:45:00Z',
      finest_native_resolutions: ['1m', '15m', '5m'],
      unavailable_ranges: [],
      spans: [
        {
          start_utc: '2016-01-03T23:01:00Z',
          end_utc: '2020-12-31T21:59:00Z',
          status: 'available',
          native_resolution: '1m',
        },
        {
          start_utc: '2021-07-02T10:15:00Z',
          end_utc: '2026-06-01T20:00:00Z',
          status: 'available',
          native_resolution: '15m',
        },
        {
          start_utc: '2026-06-01T20:00:00Z',
          end_utc: '2026-11-27T19:45:00Z',
          status: 'available',
          native_resolution: '5m',
        },
      ],
    },
    {
      timeframe: '1D',
      status: 'available',
      available_from_utc: '2016-01-03T23:01:00Z',
      available_to_utc: '2026-11-27T20:00:00Z',
      finest_native_resolutions: ['1m', '1D', '1H', '15m', '5m'],
      unavailable_ranges: [],
      spans: [
        {
          start_utc: '2016-01-03T23:01:00Z',
          end_utc: '2016-12-30T21:49:00Z',
          status: 'available',
          native_resolution: '1m',
        },
        {
          start_utc: '2016-12-30T21:49:00Z',
          end_utc: '2017-01-02T23:01:00Z',
          status: 'available',
          native_resolution: '1D',
        },
        {
          start_utc: '2017-01-02T23:01:00Z',
          end_utc: '2020-12-31T21:59:00Z',
          status: 'available',
          native_resolution: '1m',
        },
        {
          start_utc: '2020-12-31T21:59:00Z',
          end_utc: '2021-07-02T10:15:00Z',
          status: 'available',
          native_resolution: '1H',
        },
        {
          start_utc: '2021-07-02T10:15:00Z',
          end_utc: '2026-06-01T20:00:00Z',
          status: 'available',
          native_resolution: '15m',
        },
        {
          start_utc: '2026-06-01T20:00:00Z',
          end_utc: '2026-11-27T19:45:00Z',
          status: 'available',
          native_resolution: '5m',
        },
      ],
    },
  ],
};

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

function createBridge(): KandelaDesktopBridge {
  const ready: SidecarStatusSnapshot = {
    state: 'ready',
    attempt: 0,
    maxAttempts: 3,
    message: 'Connected',
    config: {
      baseUrl: 'http://127.0.0.1:49999',
      wsUrl: 'ws://127.0.0.1:49999/ws',
      token: 'tok-repro',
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

describe('Phase 2.1 bug reproductions: 2021 Go-to-date banner, Switch button & viewport centering', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
    paneSpy.setVisibleLogicalRange.mockClear();
    paneSpy.setDataCalls = 0;
    vi.restoreAllMocks();
  });

  it('shows finest resolution 1H (not 2016 1D) and centers viewport when jumping to 01-06-2021 on 1m', async () => {
    globalThis.WebSocket = StubWs as unknown as typeof WebSocket;

    const candleRequests: URL[] = [];

    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const urlStr = String(input);
      if (urlStr.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'Asia/Kolkata', time: '00:00' },
            daily_candle_anchor_label: 'IST 00:00',
            ui_theme: 'dark',
            values: {},
          }),
          { status: 200 },
        );
      }
      if (urlStr.endsWith('/api/v1/health')) {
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
      if (urlStr.endsWith('/api/v1/system/info')) {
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
            pid: 1,
          }),
          { status: 200 },
        );
      }
      if (urlStr.endsWith('/api/v1/instruments')) {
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
      if (urlStr.endsWith('/api/v1/data/library')) {
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: 'XAUUSD',
                resolutions: ['1m', '1H', '15m', '5m', '1D'],
                total_rows: 1000,
                segment_count: 5,
                overall_quality_score: 95,
                has_spread: true,
                has_volume: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (urlStr.includes('/api/v1/chart/coverage')) {
        return new Response(JSON.stringify(REALISTIC_XAUUSD_COVERAGE), { status: 200 });
      }
      if (urlStr.includes('/api/v1/chart/range')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            first_bar_utc: '2016-01-03T23:01:00Z',
            last_bar_utc: '2026-11-27T19:40:00Z',
            available_resolutions: ['1m', '1D', '1H', '15m', '5m'],
            data_version: 1,
          }),
          { status: 200 },
        );
      }
      if (urlStr.includes('/api/v1/settings/chart-prefs/')) {
        return new Response(
          JSON.stringify({ symbol: 'XAUUSD', timeframe: '1H', scale_mode: 'normal', invert_scale: false }),
          { status: 200 },
        );
      }
      if (urlStr.includes('/api/v1/chart/candles')) {
        const parsed = new URL(urlStr);
        candleRequests.push(parsed);
        const tf = parsed.searchParams.get('timeframe') ?? '1H';
        if (tf === '1m' && parsed.searchParams.has('from')) {
          // Real behavior: no 1m in June 2021 -> 0 bars + all symbol unavailable_ranges
          return new Response(
            JSON.stringify({
              symbol: 'XAUUSD',
              timeframe: '1m',
              anchor: { tz: 'Asia/Kolkata', time: '00:00' },
              data_version: 1,
              count: 0,
              has_more_left: false,
              time: [],
              open: [],
              high: [],
              low: [],
              close: [],
              volume: [],
              spread: [],
              spread_max: [],
              partial: [],
              anchor_mismatch: [],
              native_resolution: [],
              native_resolution_by_range: [],
              unavailable_ranges: REALISTIC_XAUUSD_COVERAGE.timeframes[0]?.unavailable_ranges ?? [],
            }),
            { status: 200 },
          );
        }
        // Return realistic 1H bars in 2021 or latest
        const tJun1 = Math.floor(Date.UTC(2021, 5, 1, 0, 0, 0) / 1000);
        const times = Array.from({ length: 10 }, (_, idx) => tJun1 - 5 * 3600 + idx * 3600);
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            timeframe: tf,
            anchor: { tz: 'Asia/Kolkata', time: '00:00' },
            data_version: 1,
            count: times.length,
            has_more_left: true,
            time: times,
            open: times.map(() => 1900),
            high: times.map(() => 1905),
            low: times.map(() => 1898),
            close: times.map(() => 1902),
            volume: times.map(() => 100),
            spread: times.map(() => 20),
            spread_max: times.map(() => 25),
            partial: times.map(() => false),
            anchor_mismatch: times.map(() => false),
            native_resolution: times.map(() => '1H'),
            native_resolution_by_range: [],
            unavailable_ranges: [],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<App bridge={createBridge()} initialPage="chart" />);
    await screen.findByText('1902.00');

    // Switch to 1m, then open Go to Date popover and enter unambiguous DD-MM-YYYY date 01-06-2021
    fireEvent.click(screen.getByRole('button', { name: '1m' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to date' }));
    const dateInput = screen.getByLabelText(/DD-MM-YYYY/i);
    fireEvent.change(dateInput, { target: { value: '01-06-2021' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));

    // BUG 1 + BUG 3 reproduction: Banner must recommend 1H (NOT 1D!), show 2021 dates (NOT 2016-12-31!),
    // and query centered around 2021-06-01 (from < 2021-06-01 < to)!
    const switchBtn = await screen.findByRole('button', { name: 'Switch to 1H' });
    expect(switchBtn).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Switch to 1D' })).not.toBeInTheDocument();

    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('2021');
    expect(banner.textContent).not.toContain('2016-12-31');

    // BUG 2 reproduction: Query was centered on 2021-06-01 (from < Jun 1 < to)
    const last1mReq = [...candleRequests].reverse().find((u) => u.searchParams.get('timeframe') === '1m');
    expect(last1mReq).toBeDefined();
    const qFrom = Number(last1mReq?.searchParams.get('from'));
    const qTo = Number(last1mReq?.searchParams.get('to'));
    const jun1Center = Math.floor(Date.UTC(2021, 5, 1, 12, 0, 0) / 1000);
    expect(qFrom).toBeLessThan(jun1Center);
    expect(qTo).toBeGreaterThan(jun1Center);

    // BUG 2 cont.: Clicking "Switch to 1H" preserves centered 2021-06-01 range & centers ChartPane viewport
    paneSpy.setVisibleLogicalRange.mockClear();
    fireEvent.click(switchBtn);
    await waitFor(() => {
      const h1JumpReq = [...candleRequests]
        .reverse()
        .find((u) => u.searchParams.get('timeframe') === '1H' && u.searchParams.has('from'));
      expect(h1JumpReq).toBeDefined();
      expect(Number(h1JumpReq?.searchParams.get('from'))).toBeLessThan(jun1Center);
      expect(Number(h1JumpReq?.searchParams.get('to'))).toBeGreaterThan(jun1Center);
      expect(paneSpy.setVisibleLogicalRange).toHaveBeenCalled();
    });

    // BUG 5 / Merged Coverage Popover: clicking legend Native badge opens merged coverage list without slivers
    fireEvent.click(screen.getByTestId('legend-coverage-badge'));
    expect(screen.getByLabelText('Stored native resolution coverage')).toBeInTheDocument();
  });

  it('re-centers viewport on same-timeframe Go-to-date jump and rejects invalid DD-MM-YYYY dates', async () => {
    globalThis.WebSocket = StubWs as unknown as typeof WebSocket;
    const candleRequests: URL[] = [];

    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const urlStr = String(input);
      if (urlStr.endsWith('/api/v1/settings')) {
        return new Response(
          JSON.stringify({
            display_timezone: 'Asia/Kolkata',
            daily_candle_anchor: { tz: 'Asia/Kolkata', time: '00:00' },
            daily_candle_anchor_label: 'IST 00:00',
            ui_theme: 'dark',
            values: {},
          }),
          { status: 200 },
        );
      }
      if (urlStr.endsWith('/api/v1/health')) {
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
      if (urlStr.endsWith('/api/v1/system/info')) {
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
            pid: 1,
          }),
          { status: 200 },
        );
      }
      if (urlStr.endsWith('/api/v1/instruments')) {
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
      if (urlStr.endsWith('/api/v1/data/library')) {
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: 'XAUUSD',
                resolutions: ['1m', '1H', '15m', '5m', '1D'],
                total_rows: 1000,
                segment_count: 5,
                overall_quality_score: 95,
                has_spread: true,
                has_volume: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (urlStr.includes('/api/v1/chart/coverage')) {
        return new Response(JSON.stringify(REALISTIC_XAUUSD_COVERAGE), { status: 200 });
      }
      if (urlStr.includes('/api/v1/chart/range')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            first_bar_utc: '2016-01-03T23:01:00Z',
            last_bar_utc: '2026-11-27T19:40:00Z',
            available_resolutions: ['1m', '1D', '1H', '15m', '5m'],
            data_version: 1,
          }),
          { status: 200 },
        );
      }
      if (urlStr.includes('/api/v1/settings/chart-prefs/')) {
        return new Response(
          JSON.stringify({ symbol: 'XAUUSD', timeframe: '1H', scale_mode: 'normal', invert_scale: false }),
          { status: 200 },
        );
      }
      if (urlStr.includes('/api/v1/chart/candles')) {
        const parsed = new URL(urlStr);
        candleRequests.push(parsed);
        const tf = parsed.searchParams.get('timeframe') ?? '1H';
        const isJump = parsed.searchParams.has('from');
        const tStart = isJump
          ? Math.floor(Date.UTC(2021, 5, 1, 8, 0, 0) / 1000)
          : Math.floor(Date.UTC(2026, 10, 27, 10, 0, 0) / 1000);
        const times = Array.from({ length: 12 }, (_, idx) => tStart + idx * 3600);
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            timeframe: tf,
            anchor: { tz: 'Asia/Kolkata', time: '00:00' },
            data_version: 1,
            count: times.length,
            has_more_left: true,
            time: times,
            open: times.map(() => (isJump ? 1901 : 2650)),
            high: times.map(() => (isJump ? 1908 : 2655)),
            low: times.map(() => (isJump ? 1899 : 2645)),
            close: times.map(() => (isJump ? 1906.25 : 2652.5)),
            volume: times.map(() => 100),
            spread: times.map(() => 20),
            spread_max: times.map(() => 25),
            partial: times.map(() => false),
            anchor_mismatch: times.map(() => false),
            native_resolution: times.map(() => (isJump ? '1H' : '5m')),
            native_resolution_by_range: [],
            unavailable_ranges: [],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<App bridge={createBridge()} initialPage="chart" />);
    await screen.findByText('2652.50');

    const initialReqCount = candleRequests.length;
    fireEvent.click(screen.getByRole('button', { name: 'Go to date' }));
    const dateInput = screen.getByLabelText(/DD-MM-YYYY/i);
    fireEvent.change(dateInput, { target: { value: '31-02-2021' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid calendar date/i);
    expect(candleRequests.length).toBe(initialReqCount);

    paneSpy.setVisibleLogicalRange.mockClear();
    fireEvent.change(dateInput, { target: { value: '01-06-2021' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));

    expect(await screen.findByText('1906.25')).toBeInTheDocument();
    expect(paneSpy.setVisibleLogicalRange).toHaveBeenCalled();

    // Wait: inside June 2021, 1H is completely available (no dot) while 1m explains partial/unavailable
    const h1Btn = screen.getByRole('button', { name: '1H' });
    expect(h1Btn.querySelector('.tf-partial-dot')).toBeNull();
    const m1Btn = screen.getByRole('button', { name: '1m' });
    expect(m1Btn.querySelector('.tf-partial-dot')).not.toBeNull();
    expect(m1Btn.getAttribute('title')).toContain('Partial or unavailable in the visible range');
  });
});

describe('Phase 2.1 pure helpers: DD-MM-YYYY date parser & visible-range honesty logic', () => {
  it('parses DD-MM-YYYY and DD/MM/YYYY unambiguously and rejects invalid dates', () => {
    const june1 = parseJumpDateInput('01-06-2021');
    expect(june1.ok).toBe(true);
    if (june1.ok) {
      expect(june1.isoDate).toBe('2021-06-01');
      expect(june1.ddMmYyyy).toBe('01-06-2021');
      expect(june1.epochMidSec).toBe(Math.floor(Date.UTC(2021, 5, 1, 12, 0, 0) / 1000));
    }

    const slash = parseJumpDateInput('01/06/2021');
    expect(slash.ok).toBe(true);
    if (slash.ok) {
      expect(slash.isoDate).toBe('2021-06-01');
    }

    const calendarIso = parseJumpDateInput('2021-06-01');
    expect(calendarIso.ok).toBe(true);
    if (calendarIso.ok) {
      expect(calendarIso.ddMmYyyy).toBe('01-06-2021');
    }

    expect(isoDateToDdMmYyyy('2021-06-01')).toBe('01-06-2021');
    expect(epochSecToDdMmYyyy(Math.floor(Date.UTC(2021, 5, 1, 12, 0, 0) / 1000), 'Asia/Kolkata')).toBe(
      '01-06-2021',
    );

    expect(parseJumpDateInput('')).toMatchObject({ ok: false });
    expect(parseJumpDateInput('31-02-2021')).toMatchObject({ ok: false });
    expect(parseJumpDateInput('15-13-2021')).toMatchObject({ ok: false });
    expect(parseJumpDateInput('not-a-date')).toMatchObject({ ok: false });
  });

  it('evaluates 2016 era, 2021 era, multi-resolution windows, era chips, and orange-dot status accurately', () => {
    const anchor = { tz: 'Asia/Kolkata', time: '00:00' };

    // 2016 era on 1m -> available, no banner
    const jun2016From = Math.floor(Date.UTC(2016, 5, 1, 0, 0, 0) / 1000);
    const jun2016To = Math.floor(Date.UTC(2016, 5, 2, 0, 0, 0) / 1000);
    expect(
      buildVisibleRangeHonestyNotice({
        timeframe: '1m',
        bars: [
          {
            time: jun2016From + 3600,
            open: 1210,
            high: 1212,
            low: 1209,
            close: 1211,
            volume: 10,
            spread: 20,
            spreadMax: 25,
            partial: false,
            anchorMismatch: false,
            nativeResolution: '1m',
          },
        ],
        coverage: REALISTIC_XAUUSD_COVERAGE,
        anchor,
        displayTimezone: 'Asia/Kolkata',
        visibleRangeSec: { from: jun2016From, to: jun2016To },
      }),
    ).toBeNull();
    expect(getTimeframeStatusInWindow(REALISTIC_XAUUSD_COVERAGE, '1m', jun2016From, jun2016To)).toBe(
      'available',
    );

    // 2021 era on 1m -> unavailable, suggests 1H and shows 2021 IST range (never 1D / 2016-12-31)
    const jun2021From = Math.floor(Date.UTC(2021, 5, 1, 0, 0, 0) / 1000);
    const jun2021To = Math.floor(Date.UTC(2021, 5, 2, 0, 0, 0) / 1000);
    const notice2021 = buildVisibleRangeHonestyNotice({
      timeframe: '1m',
      bars: [],
      coverage: REALISTIC_XAUUSD_COVERAGE,
      anchor,
      displayTimezone: 'Asia/Kolkata',
      visibleRangeSec: { from: jun2021From, to: jun2021To },
    });
    expect(notice2021).not.toBeNull();
    expect(notice2021?.suggestedTimeframe).toBe('1H');
    expect(notice2021?.title).toContain('2021-06-01');
    expect(notice2021?.detail).toContain('1H');
    expect(notice2021?.detail).not.toContain('2016-12-31');

    // Multi-resolution range spanning June 25 2021 (1H) to July 10 2021 (15m)
    const mixedFrom = Math.floor(Date.UTC(2021, 5, 25, 0, 0, 0) / 1000);
    const mixedTo = Math.floor(Date.UTC(2021, 6, 10, 0, 0, 0) / 1000);
    const mixedOn1m = buildVisibleRangeHonestyNotice({
      timeframe: '1m',
      bars: [],
      coverage: REALISTIC_XAUUSD_COVERAGE,
      anchor,
      displayTimezone: 'Asia/Kolkata',
      visibleRangeSec: { from: mixedFrom, to: mixedTo },
    });
    expect(mixedOn1m?.suggestedTimeframe).toBe('15m');
    expect(mixedOn1m?.detail).toContain('1H');
    expect(mixedOn1m?.detail).toContain('15m');
    expect(mixedOn1m?.detail).toContain('Sub-ranges:');

    // Era summary chips from /coverage
    const chips = buildCoverageEraChips(REALISTIC_XAUUSD_COVERAGE, 'Asia/Kolkata');
    expect(chips.map((c) => c.label)).toEqual([
      '2016-2020: 1m',
      '2021: 1H',
      '2021-2026: 15m',
      '2026: 5m',
    ]);
  });
});
