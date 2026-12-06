import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartCoverageResponse, Instrument, Timeframe, TimeframeCoverageSummary } from '@kandeladesk/shared-types';
import { KandelaApiClient } from '../api/client';
import { ChartStore } from '../chart/chartStore';
import { ChartToolbar } from '../components/chart/ChartToolbar';
import { ToastContainer } from '../components/common/ToastContainer';
import { deduplicateToasts, type ToastItem } from '../components/common/toastUtils';
import { ReplayStore } from '../replay/replayStore';

describe('ToastContainer deduplication, auto-dismiss & hover pause', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('deduplicates identical notices and caps visible toast stack at 3', () => {
    const dismiss = vi.fn();
    const base: ToastItem[] = [
      { id: '1', dedupeKey: 'a', severity: 'info', title: 'Alpha', detail: 'First', onDismiss: dismiss },
      { id: '2', dedupeKey: 'a', severity: 'info', title: 'Alpha', detail: 'First', onDismiss: dismiss },
      { id: '3', dedupeKey: 'b', severity: 'warn', title: 'Beta', detail: 'Second', onDismiss: dismiss },
      { id: '4', dedupeKey: 'c', severity: 'info', title: 'Gamma', detail: 'Third', onDismiss: dismiss },
      { id: '5', dedupeKey: 'd', severity: 'error', title: 'Delta', detail: 'Fourth', onDismiss: dismiss },
    ];
    const deduped = deduplicateToasts(base);
    expect(deduped.map((t) => t.title)).toEqual(['Beta', 'Gamma', 'Delta']);

    render(<ToastContainer toasts={base} />);
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.getByText('Delta')).toBeInTheDocument();
  });

  it('auto-dismisses after timeout, pauses on hover, and supports manual close', () => {
    const onDismiss = vi.fn();
    render(
      <ToastContainer
        toasts={[
          {
            id: 't1',
            dedupeKey: 'k1',
            severity: 'info',
            title: 'Notice',
            detail: 'Auto hides after 4.5s',
            actionLabel: 'Switch to 1H',
            onAction: vi.fn(),
            onDismiss,
            autoDismissMs: 4500,
          },
        ]}
      />,
    );

    const card = screen.getByRole('status');
    fireEvent.mouseEnter(card);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.mouseLeave(card);
    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Notice' }));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});

describe('ReplayStore event rate-limiting & inline state handling', () => {
  it('rate-limits repeated gap_skipped events and sets pausedByDataChange inline on data_changed', async () => {
    vi.useFakeTimers();
    try {
      const chartStore = new ChartStore();
      const replayStore = new ReplayStore(chartStore);

      const startPayload = {
        state: {
          replay_id: 'rpl_rate_1',
          symbol: 'XAUUSD',
          cursor_utc: '2024-06-03T12:00:00Z',
          replay_time_utc: '2024-06-03T12:01:00Z',
          native_resolution_at_cursor: '1m' as Timeframe,
          status: 'paused' as const,
          speed: 60,
          speed_mode: 'bars_per_sec' as const,
          step_unit: 'native' as const,
          viewed_timeframe: '1H' as Timeframe,
          data_version: 1,
          seq: 1,
          range_start_utc: '2024-06-01T00:00:00Z',
          range_end_utc: '2024-06-05T00:00:00Z',
          range_end_close_utc: '2024-06-05T00:01:00Z',
          last_bar: null,
          last_gap: null,
          last_resolution_change: null,
          snap_notice: null,
          checkpoint_snapshot: null,
        },
        tail_candle: null,
        available_timeframes: ['1m', '5m', '1H'] as Timeframe[],
      };

      const fakeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const u = String(input);
        if (u.endsWith('/api/v1/replay/start')) {
          return new Response(JSON.stringify(startPayload), { status: 200 });
        }
        if (u.includes('/api/v1/replay/state')) {
          return new Response(
            JSON.stringify({ active: true, state: { ...startPayload.state, status: 'paused' }, available_timeframes: ['1m', '5m', '1H'] }),
            { status: 200 },
          );
        }
        if (u.includes('/api/v1/chart/coverage')) {
          const cov: ChartCoverageResponse = {
            symbol: 'XAUUSD',
            data_version: 1,
            anchor: { tz: 'America/New_York', time: '17:00' },
            timeframes: [],
          };
          return new Response(JSON.stringify(cov), { status: 200 });
        }
        if (u.includes('/api/v1/chart/range')) {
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
        if (u.includes('/api/v1/chart/candles')) {
          return new Response(
            JSON.stringify({
              symbol: 'XAUUSD',
              timeframe: '1H',
              anchor: { tz: 'America/New_York', time: '17:00' },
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
              unavailable_ranges: [],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 200 });
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = fakeFetch;
      const apiClient = new KandelaApiClient({
        baseUrl: 'http://127.0.0.1:49999',
        token: 'tok',
      });
      replayStore.setApiClient(apiClient);
      try {
        await replayStore.startReplay({ symbol: 'XAUUSD', startUtc: '2024-06-03T12:00:00Z' });

      // First gap_skipped triggers notice
      replayStore.handleWsMessage({
        type: 'replay.tick',
        channel: 'replay.tick',
        ts: Date.now(),
        payload: {
          seq: 2,
          state: {
            ...startPayload.state,
            seq: 2,
            last_gap: {
              kind: 'weekend',
              from_utc: '2024-06-01T00:00:00Z',
              to_utc: '2024-06-03T00:00:00Z',
              duration_seconds: 172800,
              reason: 'Skipped market weekend gap 1.',
            },
          },
          revealed_bars: [],
          tail_candle: null,
          available_timeframes: ['1m', '5m', '1H'],
        },
      });
      replayStore.handleWsMessage({
        type: 'replay.event',
        channel: 'replay.event',
        ts: Date.now(),
        payload: {
          seq: 2,
          replay_id: 'rpl_rate_1',
          event: {
            event_type: 'gap_skipped',
            message: 'Skipped market weekend gap 1.',
            seq: 2,
            at_utc: '2024-06-03T00:00:00Z',
            details: {},
          },
        },
      });
      expect(replayStore.getState().notice?.title).toBe('Weekend gap skipped');

      // Dismiss and emit another weekend gap inside 4.5s cooldown -> rate-limited
      replayStore.dismissNotice();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      replayStore.handleWsMessage({
        type: 'replay.event',
        channel: 'replay.event',
        ts: Date.now(),
        payload: {
          seq: 3,
          replay_id: 'rpl_rate_1',
          event: {
            event_type: 'gap_skipped',
            message: 'Skipped market weekend gap 2.',
            seq: 3,
            at_utc: '2024-06-03T00:00:00Z',
            details: {},
          },
        },
      });
      expect(replayStore.getState().notice).toBeNull();

      // After cooldown expires, gap notice can fire again cleanly
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      replayStore.handleWsMessage({
        type: 'replay.event',
        channel: 'replay.event',
        ts: Date.now(),
        payload: {
          seq: 4,
          replay_id: 'rpl_rate_1',
          event: {
            event_type: 'gap_skipped',
            message: 'Skipped market weekend gap 3.',
            seq: 4,
            at_utc: '2024-06-03T00:00:00Z',
            details: {},
          },
        },
      });
      expect(replayStore.getState().notice?.title).toBe('Weekend gap skipped');

      // data_changed updates inline pausedByDataChange flag cleanly without noisy toast
      replayStore.dismissNotice();
      replayStore.handleWsMessage({
        type: 'replay.event',
        channel: 'replay.event',
        ts: Date.now(),
        payload: {
          seq: 5,
          replay_id: 'rpl_rate_1',
          event: {
            event_type: 'data_changed',
            message: 'Re-imported data.',
            seq: 5,
            at_utc: '2024-06-03T01:00:00Z',
            details: {},
          },
        },
      });
      expect(replayStore.getState().pausedByDataChange).toBe(true);
      expect(replayStore.getState().notice).toBeNull();
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChartToolbar responsive collapse into More menu', () => {
  it('collapses secondary controls into More chart controls popover at narrow widths', () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 740, configurable: true });
    try {
      const symbolItem: Instrument = {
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
      };
      const noop = vi.fn();
      render(
        <ChartToolbar
          symbols={[symbolItem]}
          activeSymbol="XAUUSD"
          activeTimeframe="1H"
          pinnedTimeframes={['1m', '5m', '15m', '30m', '1H', '4H', '1D']}
          coverageByTf={new Map<Timeframe, TimeframeCoverageSummary>()}
          visibleRangeSec={null}
          getTimeframeWindowStatus={() => 'available'}
          dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
          savingAnchor={false}
          displayTimezone="Asia/Kolkata"
          uiTheme="dark"
          scaleMode="normal"
          autoScale
          invertScale={false}
          hasFirstBar
          replayActive={false}
          replayPanelOpen={false}
          replayAvailableTimeframes={[]}
          jumpDateInput=""
          jumpTimeInput="12:00"
          calendarIsoValue=""
          dateError={null}
          onSelectSymbol={noop}
          onSelectTimeframe={noop}
          onTogglePinTimeframe={noop}
          onToggleReplay={noop}
          onChangeJumpDateText={noop}
          onChangeJumpTimeText={noop}
          onCalendarPick={noop}
          onSubmitJumpToDate={noop}
          onJumpFirst={noop}
          onJumpLast={noop}
          onResetView={noop}
          onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
          onToggleAutoScale={noop}
          onChangeScaleMode={noop}
          onToggleInvert={noop}
          onToggleTheme={noop}
          onChangeDisplayTimezone={noop}
          onToggleUtc={noop}
        />,
      );

      // Primary Controls stay visible while secondary items move into More menu
      expect(screen.getByRole('button', { name: 'Replay' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'First' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reset View' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'More chart controls' }));
      expect(screen.getByRole('dialog', { name: 'More chart controls' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Jump to First Bar' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reset View' })).toBeInTheDocument();

      // Clicking Go to Date... from overflow menu still opens the Go to Date popover
      fireEvent.click(screen.getByRole('button', { name: 'Go to Date...' }));
      expect(screen.getByRole('dialog', { name: 'Go to date and time' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true });
    }
  });

  it('highlights active toggle buttons in Chart Settings with btn-active and aria-pressed', () => {
    const symbolItem: Instrument = {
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
    };
    const noop = vi.fn();

    render(
      <ChartToolbar
        symbols={[symbolItem]}
        activeSymbol="XAUUSD"
        activeTimeframe="1H"
        pinnedTimeframes={['1m', '5m', '15m', '30m', '1H', '4H', '1D']}
        coverageByTf={new Map<Timeframe, TimeframeCoverageSummary>()}
        visibleRangeSec={null}
        getTimeframeWindowStatus={() => 'available'}
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        savingAnchor={false}
        displayTimezone="UTC"
        uiTheme="dark"
        scaleMode="log"
        autoScale={false}
        invertScale
        hasFirstBar
        replayActive={false}
        replayPanelOpen={false}
        replayAvailableTimeframes={[]}
        jumpDateInput=""
        jumpTimeInput="12:00"
        calendarIsoValue=""
        dateError={null}
        onSelectSymbol={noop}
        onSelectTimeframe={noop}
        onTogglePinTimeframe={noop}
        onToggleReplay={noop}
        onChangeJumpDateText={noop}
        onChangeJumpTimeText={noop}
        onCalendarPick={noop}
        onSubmitJumpToDate={noop}
        onJumpFirst={noop}
        onJumpLast={noop}
        onResetView={noop}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleAutoScale={noop}
        onChangeScaleMode={noop}
        onToggleInvert={noop}
        onToggleTheme={noop}
        onChangeDisplayTimezone={noop}
        onToggleUtc={noop}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    const autoBtn = screen.getByRole('button', { name: 'Auto' });
    const regBtn = screen.getByRole('button', { name: 'Reg' });
    const logBtn = screen.getByRole('button', { name: 'Log' });
    const invertBtn = screen.getByRole('button', { name: 'Invert' });
    const utcBtn = screen.getByRole('button', { name: 'UTC' });

    expect(autoBtn).toHaveAttribute('aria-pressed', 'false');
    expect(autoBtn).not.toHaveClass('btn-active');
    expect(regBtn).toHaveAttribute('aria-pressed', 'false');
    expect(logBtn).toHaveAttribute('aria-pressed', 'true');
    expect(logBtn).toHaveClass('btn-active');
    expect(invertBtn).toHaveAttribute('aria-pressed', 'true');
    expect(invertBtn).toHaveClass('btn-active');
    expect(utcBtn).toHaveAttribute('aria-pressed', 'true');
    expect(utcBtn).toHaveClass('btn-active');
  });
});
