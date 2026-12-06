import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KandelaDesktopBridge, SidecarStatusSnapshot } from '@kandeladesk/shared-types';
import { App } from '../App';
import {
  formatReplayClockDisplay,
  parseDisplayDateTimeToUtcIso,
} from '../replay/replayDateUtils';

const { mockChartState, StubSocketHolder } = vi.hoisted(() => ({
  mockChartState: {
    setDataCalls: 0,
    updateCalls: 0,
    lastUpdatedTime: null as number | null,
    createOptions: null as Record<string, unknown> | null,
    scrollToRealTimeCalls: 0,
    setVisibleRangeCalls: 0,
    crosshairHandlers: [] as Array<(p: { time?: unknown }) => void>,
    clickHandlers: [] as Array<(p: { time?: unknown }) => void>,
  },
  StubSocketHolder: {
    instances: [] as Array<{
      onmessage: ((ev: { data: string }) => void) | null;
      emitServerJson: (msg: unknown) => void;
    }>,
  },
}));

vi.mock('lightweight-charts', () => ({
  ColorType: { Solid: 'solid' },
  CrosshairMode: { Normal: 0 },
  PriceScaleMode: { Normal: 0, Logarithmic: 1, Percentage: 2 },
  CandlestickSeries: 'CandlestickSeries',
  HistogramSeries: 'HistogramSeries',
  createChart: (_el: unknown, options: Record<string, unknown>) => {
    mockChartState.createOptions = options;
    return {
    applyOptions: vi.fn(),
    resize: vi.fn(),
    remove: vi.fn(),
    addSeries: (seriesType: string) => ({
      setData: (rows: unknown[]) => {
        if (seriesType === 'CandlestickSeries') {
          mockChartState.setDataCalls += 1;
        }
        void rows;
      },
      update: (item: { time?: number }) => {
        if (seriesType === 'CandlestickSeries') {
          mockChartState.updateCalls += 1;
          mockChartState.lastUpdatedTime = item.time ?? null;
        }
      },
      applyOptions: vi.fn(),
    }),
    removeSeries: vi.fn(),
    panes: () => [{ setHeight: vi.fn() }, { setHeight: vi.fn() }],
    subscribeCrosshairMove: (cb: (p: { time?: unknown }) => void) => {
      mockChartState.crosshairHandlers.push(cb);
    },
    unsubscribeCrosshairMove: (cb: (p: { time?: unknown }) => void) => {
      mockChartState.crosshairHandlers = mockChartState.crosshairHandlers.filter((f) => f !== cb);
    },
    subscribeClick: (cb: (p: { time?: unknown }) => void) => {
      mockChartState.clickHandlers.push(cb);
    },
    unsubscribeClick: (cb: (p: { time?: unknown }) => void) => {
      mockChartState.clickHandlers = mockChartState.clickHandlers.filter((f) => f !== cb);
    },
    timeScale: () => ({
      fitContent: vi.fn(),
      scrollToRealTime: () => {
        mockChartState.scrollToRealTimeCalls += 1;
      },
      timeToCoordinate: () => 240,
      getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
      setVisibleLogicalRange: () => {
        mockChartState.setVisibleRangeCalls += 1;
      },
      getVisibleRange: () => ({ from: 1717412400, to: 1717419600 }),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
    }),
  };
  },
}));

class ReplayMockWebSocket {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  constructor(url: string) {
    void url;
    StubSocketHolder.instances.push(this);
    queueMicrotask(() => {
      this.onopen?.({});
    });
  }

  send(): void {
    // ignore outbound pings in test
  }

  close(): void {
    this.readyState = 3;
  }

  emitServerJson(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function createBridge(): KandelaDesktopBridge {
  const ready: SidecarStatusSnapshot = {
    state: 'ready',
    attempt: 1,
    maxAttempts: 3,
    message: 'Ready',
    config: {
      baseUrl: 'http://127.0.0.1:49999',
      wsUrl: 'ws://127.0.0.1:49999/ws',
      token: 'replay-test-token',
      appVersion: '0.1.0',
    },
  };
  return {
    getSidecarStatus: vi.fn().mockResolvedValue(ready),
    onSidecarStatus: vi.fn().mockReturnValue(() => undefined),
    retryBackend: vi.fn().mockResolvedValue(ready),
    openLogsFolder: vi.fn().mockResolvedValue({ ok: true, path: 'C:/logs' }),
    getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
    selectFiles: vi.fn().mockResolvedValue([]),
    selectFolder: vi.fn().mockResolvedValue(null),
    saveExportFile: vi.fn().mockResolvedValue({ ok: true }),
  };
}

describe('Phase 3 Replay date conversion utils', () => {
  it('converts DD-MM-YYYY HH:MM in Asia/Kolkata accurately to UTC ISO and rejects invalid dates', () => {
    const parsed = parseDisplayDateTimeToUtcIso('03-06-2024 18:00', 'Asia/Kolkata');
    expect(parsed).toEqual({ ok: true, isoUtc: '2024-06-03T12:30:00Z' });
    expect(formatReplayClockDisplay('2024-06-03T12:30:00Z', 'Asia/Kolkata')).toBe(
      '2024-06-03 18:00 IST',
    );
    expect(formatReplayClockDisplay('2024-06-03T12:30:00Z', 'UTC')).toBe(
      '2024-06-03 12:30 UTC',
    );

    const badLeap = parseDisplayDateTimeToUtcIso('30-02-2024 12:00', 'Asia/Kolkata');
    expect(badLeap.ok).toBe(false);
  });
});

describe('Phase 3 Replay UI workflow, shortcuts, WS ticks, and resolution disabling', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  beforeEach(() => {
    mockChartState.setDataCalls = 0;
    mockChartState.updateCalls = 0;
    mockChartState.lastUpdatedTime = null;
    mockChartState.createOptions = null;
    mockChartState.scrollToRealTimeCalls = 0;
    mockChartState.setVisibleRangeCalls = 0;
    mockChartState.crosshairHandlers = [];
    mockChartState.clickHandlers = [];
    StubSocketHolder.instances = [];
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
    vi.restoreAllMocks();
  });

  it('supports pick-bar start, shortcuts, incremental tail updates, TF lock on 5m, and seq-gap resync', async () => {
    globalThis.WebSocket = ReplayMockWebSocket as unknown as typeof WebSocket;

    const apiCalls: Array<{ path: string; body?: unknown }> = [];
    let currentReplaySeq = 1;
    let currentReplayStatus = 'paused';
    let currentViewedTf = '1H';
    let currentStepUnit = 'native';
    let currentSpeed = 1;
    let currentSpeedMode = 'bars_per_sec';
    let currentNativeRes = '1m';
    let availableTfs = ['1m', '5m', '15m', '30m', '1H', '2H', '4H', '1D', '1W', '1M'];
    let replayActive = false;

    const makeReplayState = (overrides: Record<string, unknown> = {}) => ({
      replay_id: 'rpl_ui_1',
      symbol: 'XAUUSD',
      cursor_utc: '2024-06-03T12:00:00Z',
      replay_time_utc: '2024-06-03T12:01:00Z',
      native_resolution_at_cursor: currentNativeRes,
      status: currentReplayStatus,
      speed: currentSpeed,
      speed_mode: currentSpeedMode,
      step_unit: currentStepUnit,
      viewed_timeframe: currentViewedTf,
      data_version: 1,
      seq: currentReplaySeq,
      range_start_utc: '2024-06-01T00:00:00Z',
      range_end_utc: '2024-06-05T00:00:00Z',
      range_end_close_utc: '2024-06-05T00:01:00Z',
      last_bar: null,
      last_gap: null,
      last_resolution_change: null,
      snap_notice: null,
      checkpoint_snapshot: null,
      ...overrides,
    });

    const tailCandleAt = (isoOpen: string, closeVal: number, forming = true) => ({
      time_utc: isoOpen,
      open: 2310.0,
      high: closeVal + 1.0,
      low: 2309.0,
      close: closeVal,
      volume: 15,
      spread: 18,
      spread_max: 18,
      native_resolution: currentNativeRes,
      partial: forming,
      anchor_mismatch: false,
      forming,
    });

    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const parsedBody =
        typeof init?.body === 'string' && init.body.length > 0
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      apiCalls.push({ path: url.replace('http://127.0.0.1:49999', ''), body: parsedBody });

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
      if (url.endsWith('/api/v1/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_version: '0.1.0',
            backend_version: '0.1.0',
            uptime_seconds: 1,
            db_status: { sqlite: 'ok', duckdb: 'ok', sqlite_schema_version: 5 },
            data_dir: 'C:/data',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/system/info')) {
        return new Response(
          JSON.stringify({
            os: 'Windows',
            os_version: '11',
            architecture: 'x64',
            python_version: '3.13',
            data_dir: 'C:/data',
            db_dir: 'C:/data/db',
            market_dir: 'C:/data/market',
            logs_dir: 'C:/data/logs',
            pid: 1,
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
                  asset_class: 'commodity',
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
                },
                alias_count: 0,
              },
            ],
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
                resolutions: ['1m'],
                row_count: 1000,
                first_utc: '2024-06-01T00:00:00Z',
                last_utc: '2024-06-05T00:00:00Z',
                data_version: 1,
                quality_score: 100,
                has_spread: true,
                has_volume: true,
                source_count: 1,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/settings/chart-prefs/')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            timeframe: '1H',
            scale_mode: 'normal',
            invert_scale: false,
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
            timeframes: ['1m', '5m', '15m', '30m', '1H', '2H', '4H', '1D', '1W', '1M'].map(
              (tf) => ({
                timeframe: tf,
                status: 'available',
                available_from_utc: '2024-06-01T00:00:00Z',
                available_to_utc: '2024-06-05T00:00:00Z',
                finest_native_resolutions: ['1m'],
                unavailable_ranges: [],
                spans: [
                  {
                    start_utc: '2024-06-01T00:00:00Z',
                    end_utc: '2024-06-05T00:00:00Z',
                    status: 'available',
                    native_resolution: '1m',
                  },
                ],
              }),
            ),
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/range')) {
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            first_bar_utc: '2024-06-01T00:00:00Z',
            last_bar_utc: '2024-06-05T00:00:00Z',
            available_resolutions: ['1m'],
            data_version: 1,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/chart/candles')) {
        const ts1 = 1717412400; // 2024-06-03 11:00Z
        const ts2 = 1717416000; // 2024-06-03 12:00Z
        return new Response(
          JSON.stringify({
            symbol: 'XAUUSD',
            timeframe: currentViewedTf,
            anchor: { tz: 'America/New_York', time: '17:00' },
            data_version: 1,
            count: 2,
            has_more_left: false,
            time: [ts1, ts2],
            open: [2300, 2310],
            high: [2312, 2315],
            low: [2298, 2309],
            close: [2310, 2312],
            volume: [100, 50],
            spread: [18, 18],
            spread_max: [18, 18],
            partial: [false, true],
            anchor_mismatch: [false, false],
            forming: [false, replayActive],
            native_resolution: [currentNativeRes, currentNativeRes],
            native_resolution_by_range: [],
            unavailable_ranges: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/replay/state')) {
        return new Response(
          JSON.stringify({
            active: replayActive,
            state: replayActive ? makeReplayState() : null,
            tail_candle: replayActive ? tailCandleAt('2024-06-03T12:00:00Z', 2312.0) : null,
            available_timeframes: availableTfs,
            last_position: {
              symbol: 'XAUUSD',
              cursor_utc: '2024-06-02T10:00:00Z',
              replay_time_utc: '2024-06-02T10:01:00Z',
              viewed_timeframe: '1H',
              native_resolution: '1m',
              speed: 1,
              speed_mode: 'bars_per_sec',
              step_unit: 'native',
              data_version: 1,
              updated_at_utc: '2024-06-02T10:01:00Z',
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/start')) {
        replayActive = true;
        currentReplaySeq = 2;
        return new Response(
          JSON.stringify({
            state: makeReplayState(),
            tail_candle: tailCandleAt('2024-06-03T12:00:00Z', 2312.5),
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/play')) {
        currentReplayStatus = 'playing';
        currentReplaySeq += 1;
        return new Response(
          JSON.stringify({
            state: makeReplayState(),
            tail_candle: tailCandleAt('2024-06-03T12:00:00Z', 2313.0),
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/pause')) {
        currentReplayStatus = 'paused';
        currentReplaySeq += 1;
        return new Response(
          JSON.stringify({
            state: makeReplayState(),
            tail_candle: tailCandleAt('2024-06-03T12:00:00Z', 2313.0),
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/step')) {
        currentReplaySeq += 1;
        const dir = parsedBody?.direction;
        const nextDay = Boolean(parsedBody?.next_day);
        const curUtc = nextDay
          ? '2024-06-03T22:00:00Z'
          : dir === 'backward'
            ? '2024-06-03T12:00:00Z'
            : '2024-06-03T12:01:00Z';
        const rplTime = nextDay
          ? '2024-06-03T22:01:00Z'
          : dir === 'backward'
            ? '2024-06-03T12:01:00Z'
            : '2024-06-03T12:02:00Z';
        return new Response(
          JSON.stringify({
            state: makeReplayState({ cursor_utc: curUtc, replay_time_utc: rplTime }),
            revealed_bars: [],
            events: [],
            tail_candle: tailCandleAt('2024-06-03T12:00:00Z', dir === 'backward' ? 2312.5 : 2314.0),
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/seek')) {
        currentReplaySeq += 1;
        return new Response(
          JSON.stringify({
            state: makeReplayState({
              cursor_utc: '2024-06-03T12:35:00Z',
              replay_time_utc: '2024-06-03T12:36:00Z',
              snap_notice: {
                requested_utc: String(parsedBody?.target_utc ?? ''),
                snapped_utc: '2024-06-03T12:35:00Z',
                reason: 'Snapped to next valid bar.',
              },
            }),
            revealed_bars: [],
            events: [],
            tail_candle: tailCandleAt('2024-06-03T12:00:00Z', 2315.5),
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/speed')) {
        currentReplaySeq += 1;
        currentSpeed = Number(parsedBody?.speed ?? 1);
        currentSpeedMode = String(parsedBody?.speed_mode ?? currentSpeedMode);
        return new Response(
          JSON.stringify({
            state: makeReplayState(),
            tail_candle: null,
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/step-unit')) {
        currentReplaySeq += 1;
        if (parsedBody?.step_unit) currentStepUnit = String(parsedBody.step_unit);
        if (parsedBody?.viewed_timeframe) currentViewedTf = String(parsedBody.viewed_timeframe);
        return new Response(
          JSON.stringify({
            state: makeReplayState(),
            tail_candle: tailCandleAt('2024-06-03T12:00:00Z', 2314.0),
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/replay/stop')) {
        replayActive = false;
        return new Response(
          JSON.stringify({
            state: makeReplayState({ status: 'idle' }),
            tail_candle: null,
            available_timeframes: availableTfs,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<App bridge={createBridge()} initialPage="chart" />);

    // Open Replay bar & check [Select bar v] dropdown menu shows saved resume item
    const replayToggle = await screen.findByRole('button', { name: 'Replay' });
    await act(async () => {
      fireEvent.click(replayToggle);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Select bar options' }));
    });
    expect(await screen.findByRole('menuitem', { name: /Resume \(2024-06-02/i })).toBeInTheDocument();

    // Enter Pick-Bar Cut mode via menu, verify Esc cancels cleanly, then re-enter via split button
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Select bar on chart' }));
    });
    expect(screen.getByTestId('replay-status-pill')).toHaveTextContent('Click a candle');

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.getByTestId('replay-status-pill')).toHaveTextContent('Ready');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Select bar' }));
    });
    expect(screen.getByTestId('replay-status-pill')).toHaveTextContent('Click a candle');

    await act(async () => {
      for (const h of mockChartState.crosshairHandlers) {
        (h as (arg: unknown) => void)({ time: 1717416000, point: { x: 140, y: 120 } });
      }
    });
    expect(screen.getByTestId('replay-cut-axis-pill')).toHaveTextContent(
      "Replay from: Mon 3 Jun '24 17:30",
    );

    await act(async () => {
      for (const h of mockChartState.clickHandlers) {
        (h as (arg: unknown) => void)({ time: 1717416000, point: { x: 140, y: 120 } });
      }
    });

    // Active Replay bar + IST clock showing bar open time (17:30 IST matching chart) + Native badge
    // Auto-follow defaults to OFF and chart keeps manual pan position fixed on new bars
    await waitFor(() => {
      expect(screen.getByTestId('replay-clock')).toHaveTextContent('2024-06-03 17:30 IST');
      expect(screen.getByTestId('replay-native-badge')).toHaveTextContent('1m');
      expect(screen.getByRole('button', { name: 'Follow replay cursor' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });
    const tsCreateOpts = (mockChartState.createOptions?.timeScale ?? {}) as Record<string, unknown>;
    expect(tsCreateOpts.shiftVisibleRangeOnNewBar).toBe(false);
    expect(tsCreateOpts.allowShiftVisibleRangeOnWhitespaceReplacement).toBe(false);

    // Keyboard shortcuts should NOT fire while focused inside Jump <input>
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Jump replay cursor' }));
    });
    const jumpInput = screen.getByLabelText(/Jump to \(/i);
    fireEvent.keyDown(jumpInput, { key: 'ArrowRight' });
    expect(apiCalls.some((c) => c.path.endsWith('/api/v1/replay/step'))).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close jump popover' }));
    });

    // Keyboard shortcuts DO fire outside inputs: Right steps forward incrementally!
    const updatesBefore = mockChartState.updateCalls;
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    await waitFor(() => {
      expect(apiCalls.some((c) => c.path.endsWith('/api/v1/replay/step'))).toBe(true);
      expect(mockChartState.updateCalls).toBeGreaterThan(updatesBefore);
    });

    // Shift+Right triggers next_day, Space triggers play, Up increases speed
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
      fireEvent.keyDown(window, { key: 'ArrowUp' });
    });
    await waitFor(() => {
      expect(
        apiCalls.some(
          (c) =>
            c.path.endsWith('/api/v1/replay/step') &&
            (c.body as { next_day?: boolean })?.next_day === true,
        ),
      ).toBe(true);
      expect(apiCalls.some((c) => c.path.endsWith('/api/v1/replay/play'))).toBe(true);
      expect(apiCalls.some((c) => c.path.endsWith('/api/v1/replay/speed'))).toBe(true);
    });

    // Jump using DD-MM-YYYY HH:MM displays snap notice cleanly
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Jump replay cursor' }));
    });
    fireEvent.change(screen.getByLabelText(/Jump to \(/i), {
      target: { value: '03-06-2024 18:05' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Jump' }));
    });
    await waitFor(() => {
      expect(screen.getByText(/Cursor aligned/i)).toBeInTheDocument();
    });

    // Toggle step unit cleanly ("1 candle")
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '1 candle' }));
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '1 candle' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(
        apiCalls.some(
          (c) =>
            c.path.endsWith('/api/v1/replay/step-unit') &&
            (c.body as { step_unit?: string })?.step_unit === 'timeframe',
        ),
      ).toBe(true);
    });

    // WS replay.tick advancing into 5m native disables `1m` button cleanly + surfaces resolution banner
    currentNativeRes = '5m';
    availableTfs = ['5m', '15m', '30m', '1H', '2H', '4H', '1D', '1W', '1M'];
    const ws = StubSocketHolder.instances[0];
    expect(ws).toBeDefined();
    await act(async () => {
      ws?.emitServerJson({
        type: 'replay.tick',
        channel: 'replay.tick',
        ts: Date.now(),
        payload: {
          seq: currentReplaySeq + 1,
          state: makeReplayState({
            cursor_utc: '2024-06-03T14:00:00Z',
            replay_time_utc: '2024-06-03T14:05:00Z',
            native_resolution_at_cursor: '5m',
            seq: currentReplaySeq + 1,
          }),
          revealed_bars: [],
          tail_candle: tailCandleAt('2024-06-03T14:00:00Z', 2321.5),
          available_timeframes: availableTfs,
        },
      });
      ws?.emitServerJson({
        type: 'replay.event',
        channel: 'replay.event',
        ts: Date.now(),
        payload: {
          seq: currentReplaySeq + 1,
          replay_id: 'rpl_ui_1',
          event: {
            event_type: 'resolution_changed',
            message: 'Native resolution changed from 1m to 5m.',
            seq: currentReplaySeq + 1,
            at_utc: '2024-06-03T14:00:00Z',
            details: {},
          },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '1m' })).toBeDisabled();
      expect(screen.getByText(/Native resolution changed from 1m to 5m/i)).toBeInTheDocument();
    });

    // Simulated WS seq gap triggers /api/v1/replay/state resync automatically
    const stateCallsBeforeGap = apiCalls.filter((c) => c.path.includes('/api/v1/replay/state')).length;
    await act(async () => {
      ws?.emitServerJson({
        type: 'replay.tick',
        channel: 'replay.tick',
        ts: Date.now(),
        payload: {
          seq: currentReplaySeq + 10,
          state: makeReplayState({
            seq: currentReplaySeq + 10,
          }),
          revealed_bars: [],
          tail_candle: tailCandleAt('2024-06-03T14:00:00Z', 2322.0),
          available_timeframes: availableTfs,
        },
      });
    });
    await waitFor(() => {
      const stateCallsAfterGap = apiCalls.filter((c) =>
        c.path.includes('/api/v1/replay/state'),
      ).length;
      expect(stateCallsAfterGap).toBeGreaterThan(stateCallsBeforeGap);
    });

    // Go to Date toolbar popover blocks future dates beyond replay cursor
    const candleCallsBeforeFutureJump = apiCalls.filter((c) =>
      c.path.includes('/api/v1/chart/candles'),
    ).length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Go to date' }));
    });
    fireEvent.change(screen.getByLabelText(/DD-MM-YYYY/i), {
      target: { value: '10-06-2024' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/after the current cursor/i);
    expect(
      apiCalls.filter((c) => c.path.includes('/api/v1/chart/candles')).length,
    ).toBe(candleCallsBeforeFutureJump);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close Go to Date' }));
    });

    // Exit replay cleanly calls /api/v1/replay/stop (Follow remained OFF so chart never jumped right)
    expect(mockChartState.scrollToRealTimeCalls).toBe(0);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Exit replay' }));
    });
    await waitFor(() => {
      expect(apiCalls.some((c) => c.path.endsWith('/api/v1/replay/stop'))).toBe(true);
    });
  });
});
