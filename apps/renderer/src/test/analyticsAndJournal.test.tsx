import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AnalyticsSettingsSchema,
  KandelaDesktopBridge,
  CompareSessionsResponse,
  JournalListResponse,
  JournalTagSuggestionsResponse,
  SessionAnalyticsResponse,
  SessionDetailResponse,
  SessionListResponse,
  SessionRecord,
  StrategyListAnalyticsResponse,
  TradeJournalEntry,
} from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { chartClickCallbacks, createSeriesMarkersMock } = vi.hoisted(() => ({
  chartClickCallbacks: [] as Array<(param: { time?: unknown; hoveredObjectId?: unknown }) => void>,
  createSeriesMarkersMock: vi.fn(),
}));

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createSeriesMarkers: createSeriesMarkersMock,
    createChart: () => ({
      applyOptions: vi.fn(),
      addSeries: () => ({ setData: vi.fn(), update: vi.fn(), applyOptions: vi.fn() }),
      removeSeries: vi.fn(),
      takeScreenshot: () => ({
        toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=',
      }),
      timeScale: () => ({
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
      }),
      subscribeClick: (cb: (param: { time?: unknown; hoveredObjectId?: unknown }) => void) => {
        chartClickCallbacks.push(cb);
      },
      unsubscribeClick: (cb: (param: { time?: unknown; hoveredObjectId?: unknown }) => void) => {
        const i = chartClickCallbacks.indexOf(cb);
        if (i >= 0) chartClickCallbacks.splice(i, 1);
      },
      remove: vi.fn(),
    }),
  };
});

import { KandelaApiClient } from '../api/client';
import { CompareSessionsView } from '../components/analytics/CompareSessionsView';
import { SessionResultsView } from '../components/analytics/SessionResultsView';
import { DashboardPage } from '../pages/DashboardPage';
import { SettingsPage } from '../pages/SettingsPage';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

function installCanvas2dMock() {
  const ctxMock = {
    clearRect: vi.fn(),
    scale: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ctxMock as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
    () => 'data:image/png;base64,canvasMock==',
  );
  return ctxMock;
}

function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: overrides.id ?? 'sess-1',
    name: overrides.name ?? 'XAUUSD Alpha Ended',
    strategy_name: overrides.strategy_name ?? 'ORB Breakout',
    notes: '',
    tags: ['xau'],
    symbol: overrides.symbol ?? 'XAUUSD',
    timeframe_last_used: '15m',
    date_range_start_utc: '2025-06-01T00:00:00Z',
    date_range_end_utc: '2025-06-30T23:59:00Z',
    replay_start_utc: '2025-06-01T00:00:00Z',
    status: overrides.status ?? 'ended',
    pre_archive_status: null,
    end_reason: 'end_of_data',
    account_config: { starting_balance: '10000.00', currency: 'USD', leverage: 100, mode: 'hedging' },
    cost_config: {},
    risk_config: {},
    challenge_config: {},
    conversion_rates: {},
    schema_version: 1,
    data_version: 1,
    created_at_utc: '2026-12-01T08:00:00Z',
    updated_at_utc: '2026-12-01T09:00:00Z',
    last_opened_at_utc: '2026-12-01T09:00:00Z',
    ended_at_utc: overrides.ended_at_utc ?? '2026-12-01T10:00:00Z',
    summary: overrides.summary,
  };
}

function makeAnalyticsFixture(opts: { empty?: boolean; zeroLosses?: boolean; readOnly?: boolean } = {}): SessionAnalyticsResponse {
  const empty = Boolean(opts.empty);
  const zeroLosses = Boolean(opts.zeroLosses);
  return {
    scope: 'session',
    session_id: 'sess-1',
    session_name: 'XAUUSD Alpha Ended',
    strategy_name: 'ORB Breakout',
    symbol: 'XAUUSD',
    currency: 'USD',
    status: opts.readOnly === false ? 'active' : 'ended',
    read_only: opts.readOnly ?? true,
    is_live: opts.readOnly === false,
    history_version: 3,
    display_timezone: 'Asia/Kolkata',
    period_start_utc: '2025-06-01T00:00:00Z',
    period_end_utc: '2025-06-30T23:59:00Z',
    cursor_utc: '2025-06-15T12:00:00Z',
    computed_at_utc: '2026-12-02T10:00:00Z',
    cache_hit: false,
    summary: {
      starting_balance: '10000.00',
      final_balance: empty ? '10000.00' : '10320.00',
      final_equity: empty ? '10000.00' : '10320.00',
      currency: 'USD',
      net_pnl: empty ? '0.00' : '320.00',
      gross_pnl: empty ? '0.00' : '345.00',
      return_percent: empty ? '0.00' : '3.20',
      total_trades: empty ? 0 : 2,
      winning_trades: empty ? 0 : zeroLosses ? 2 : 1,
      losing_trades: empty ? 0 : zeroLosses ? 0 : 1,
      breakeven_trades: 0,
      open_trades_count: 0,
      win_rate_percent: empty ? '0.00' : zeroLosses ? '100.00' : '50.00',
      profit_factor: empty || zeroLosses ? null : '2.60',
      profit_factor_display: empty || zeroLosses ? 'n/a' : '2.60',
      profit_factor_infinite: zeroLosses && !empty,
      expectancy_money: empty ? '0.00' : '160.00',
      expectancy_r: empty ? null : '1.40',
      avg_win: empty ? null : zeroLosses ? '160.00' : '420.00',
      avg_loss: empty || zeroLosses ? null : '-100.00',
      payoff_ratio: empty || zeroLosses ? null : '4.20',
      payoff_ratio_display: empty || zeroLosses ? 'n/a' : '4.20',
      avg_r: empty ? null : '1.40',
      best_r: empty ? null : '3.00',
      worst_r: empty ? null : '-1.00',
      r_trades_count: empty ? 0 : 2,
      best_trade_net: empty ? null : '420.00',
      best_trade_position_id: empty ? null : 'pos-1',
      worst_trade_net: empty ? null : '-100.00',
      worst_trade_position_id: empty ? null : 'pos-2',
      max_consecutive_wins: empty ? 0 : 1,
      max_consecutive_losses: empty || zeroLosses ? 0 : 1,
      avg_hold_seconds: empty ? 0 : 3600,
      min_hold_seconds: empty ? 0 : 1800,
      max_hold_seconds: empty ? 0 : 5400,
      time_in_market_seconds: empty ? 0 : 7200,
      total_elapsed_seconds: 86400,
      exposure_percent: empty ? '0.00' : '8.33',
      long_split: {
        trades: empty ? 0 : 1,
        winning_trades: empty ? 0 : 1,
        losing_trades: 0,
        breakeven_trades: 0,
        win_rate_percent: empty ? '0.00' : '100.00',
        net_pnl: empty ? '0.00' : '420.00',
        gross_pnl: empty ? '0.00' : '432.00',
        profit_factor: null,
        profit_factor_display: 'n/a',
        expectancy_money: empty ? '0.00' : '420.00',
        avg_r: empty ? null : '3.00',
      },
      short_split: {
        trades: empty ? 0 : 1,
        winning_trades: 0,
        losing_trades: empty ? 0 : 1,
        breakeven_trades: 0,
        win_rate_percent: '0.00',
        net_pnl: empty ? '0.00' : '-100.00',
        gross_pnl: empty ? '0.00' : '-87.00',
        profit_factor: null,
        profit_factor_display: 'n/a',
        expectancy_money: empty ? '0.00' : '-100.00',
        avg_r: empty ? null : '-1.00',
      },
      costs: {
        commission: empty ? '0.00' : '14.00',
        swap: empty ? '0.00' : '-2.00',
        spread: empty ? '0.00' : '6.00',
        slippage: empty ? '0.00' : '3.00',
        total_costs: empty ? '0.00' : '25.00',
        gross_pnl: empty ? '0.00' : '345.00',
        gross_profit: empty ? '0.00' : '432.00',
        share_of_gross_pnl_percent: empty ? null : '7.25',
        share_of_gross_profit_percent: empty ? null : '5.79',
        commission_share_percent: '56.00',
        swap_share_percent: '8.00',
        spread_share_percent: '24.00',
        slippage_share_percent: '12.00',
      },
      mae_mfe: {
        trades_with_excursion: empty ? 0 : 2,
        avg_mae_money: empty ? null : '-35.00',
        max_mae_money: empty ? null : '-50.00',
        avg_mfe_money: empty ? null : '260.00',
        max_mfe_money: empty ? null : '460.00',
      },
      ambiguous_fill_count: empty ? 0 : 1,
    },
    risk: {
      max_drawdown_money: empty ? '0.00' : '100.00',
      max_drawdown_percent: empty ? '0.00' : '0.96',
      max_drawdown_duration_seconds: empty ? 0 : 5400,
      max_drawdown_recovery_seconds: null,
      longest_drawdown_duration_seconds: empty ? 0 : 5400,
      is_recovered: true,
      sharpe_ratio: empty ? null : '1.85',
      sortino_ratio: empty ? null : '2.40',
      sharpe_display: empty ? 'n/a' : '1.85',
      sortino_display: empty ? 'n/a' : '2.40',
      sharpe_sortino_method: 'daily_simple_returns_sample_ddof1_annualized_sqrt252',
      sharpe_sortino_days: empty ? 0 : 5,
      sharpe_sortino_approximate: true,
      sharpe_sortino_note: empty
        ? 'Needs at least 2 trading days.'
        : 'Approximate (<30 trading days: 5d)',
      best_day_date: empty ? null : '2025-06-02',
      best_day_pnl: empty ? null : '420.00',
      best_day_return_percent: empty ? null : '4.20',
      worst_day_date: empty ? null : '2025-06-03',
      worst_day_pnl: empty ? null : '-100.00',
      worst_day_return_percent: empty ? null : '-0.96',
    },
    breakdowns: {
      by_hour: empty
        ? []
        : [
            {
              key: '13',
              label: '13:00',
              trades: 1,
              winning_trades: 1,
              losing_trades: 0,
              win_rate_percent: '100.00',
              net_pnl: '420.00',
              gross_pnl: '432.00',
              profit_factor: null,
              profit_factor_display: 'n/a',
              expectancy_money: '420.00',
            },
          ],
      by_weekday: empty
        ? []
        : [
            {
              key: 'Mon',
              label: 'Mon',
              trades: 1,
              winning_trades: 1,
              losing_trades: 0,
              win_rate_percent: '100.00',
              net_pnl: '420.00',
              gross_pnl: '432.00',
              profit_factor: null,
              profit_factor_display: 'n/a',
              expectancy_money: '420.00',
            },
          ],
      by_month: [],
      by_trading_session: [],
      by_side: [],
      by_close_reason: [],
      by_lot_bucket: [],
      by_holding_bucket: [],
    },
    series: {
      equity_curve: empty
        ? []
        : [
            {
              time_utc: '2025-06-02T08:00:00Z',
              time_sec: 1748851200,
              balance: '10000.00',
              equity: '10000.00',
              return_percent: '0.00',
              drawdown_money: '0.00',
              drawdown_percent: '0.00',
            },
            {
              time_utc: '2025-06-02T09:30:00Z',
              time_sec: 1748856600,
              balance: '10420.00',
              equity: '10420.00',
              return_percent: '4.20',
              drawdown_money: '0.00',
              drawdown_percent: '0.00',
            },
            {
              time_utc: '2025-06-03T10:30:00Z',
              time_sec: 1748946600,
              balance: '10320.00',
              equity: '10320.00',
              return_percent: '3.20',
              drawdown_money: '100.00',
              drawdown_percent: '0.96',
            },
          ],
      trade_markers: empty
        ? []
        : [
            {
              position_id: 'pos-1',
              open_time_utc: '2025-06-02T08:00:00Z',
              close_time_utc: '2025-06-02T09:30:00Z',
              time_sec: 1748856600,
              side: 'buy',
              volume: '0.50',
              net_pnl: '420.00',
              return_percent: '4.20',
              r_multiple: '3.00',
              close_reason: 'tp',
            },
            {
              position_id: 'pos-2',
              open_time_utc: '2025-06-03T09:30:00Z',
              close_time_utc: '2025-06-03T10:30:00Z',
              time_sec: 1748946600,
              side: 'sell',
              volume: '0.50',
              net_pnl: '-100.00',
              return_percent: '-0.96',
              r_multiple: '-1.00',
              close_reason: 'sl',
            },
          ],
      rolling_metrics: empty
        ? []
        : [
            {
              trade_index: 1,
              close_time_utc: '2025-06-02T09:30:00Z',
              window_size: 1,
              win_rate_percent: '100.00',
              expectancy_money: '420.00',
              expectancy_r: '3.00',
            },
          ],
      pnl_distribution: empty
        ? []
        : [
            {
              bin_start: '300',
              bin_end: '450',
              label: '300..450',
              count: 1,
              winners: 1,
              losers: 0,
            },
          ],
      daily_pnl: empty
        ? []
        : [{ period: '2025-06-02', net_pnl: '420.00', return_percent: '4.20', trades: 1, equity_end: '10420.00' }],
      weekly_pnl: [],
      monthly_pnl: [],
      monthly_grid: empty
        ? []
        : [
            {
              year: 2025,
              months: Array.from({ length: 12 }, (_, idx) => ({
                month: idx + 1,
                net_pnl: idx === 5 ? '320.00' : null,
                return_percent: idx === 5 ? '3.20' : null,
                trades: idx === 5 ? 2 : 0,
              })),
              ytd_pnl: '320.00',
              ytd_return_percent: '3.20',
              trades: 2,
            },
          ],
      equity_downsampled: false,
      equity_total_points: empty ? 0 : 3,
    },
    journal_summary: {
      annotated_trades: empty ? 0 : 1,
      hidden_entries: 0,
      has_review: false,
      review_rating: null,
    },
  };
}

function makeDetailFixture(empty = false): SessionDetailResponse {
  return {
    session: makeSession(),
    trades: empty
      ? []
      : [
          {
            id: '1',
            session_id: 'sess-1',
            position_id: 'pos-1',
            symbol: 'XAUUSD',
            side: 'buy',
            volume: '0.50',
            open_time_utc: '2025-06-02T08:00:00Z',
            close_time_utc: '2025-06-02T09:30:00Z',
            open_price: '3300.00',
            close_price: '3308.40',
            commission: '7.00',
            swap: '-1.00',
            spread_cost: '3.00',
            slippage_cost: '1.50',
            gross_pnl: '432.00',
            net_pnl: '420.00',
            close_reason: 'tp',
            r_multiple: '3.00',
            mae_money: '-20.00',
            mfe_money: '460.00',
            ambiguous: false,
          },
          {
            id: '2',
            session_id: 'sess-1',
            position_id: 'pos-2',
            symbol: 'XAUUSD',
            side: 'sell',
            volume: '0.50',
            open_time_utc: '2025-06-03T09:30:00Z',
            close_time_utc: '2025-06-03T10:30:00Z',
            open_price: '3312.00',
            close_price: '3314.00',
            commission: '7.00',
            swap: '-1.00',
            spread_cost: '3.00',
            slippage_cost: '1.50',
            gross_pnl: '-87.00',
            net_pnl: '-100.00',
            close_reason: 'sl',
            r_multiple: '-1.00',
            mae_money: '-50.00',
            mfe_money: '15.00',
            ambiguous: true,
          },
        ],
    equity_curve: [],
    current_data_version: 1,
    data_version_changed: false,
  };
}

function makeMockClient(opts: { empty?: boolean; zeroLosses?: boolean } = {}) {
  const analyticsRes = makeAnalyticsFixture(opts);
  const detailRes = makeDetailFixture(Boolean(opts.empty));
  const initialEntry: TradeJournalEntry = {
    id: 'j-1',
    session_id: 'sess-1',
    position_id: 'pos-1',
    note: '**Clean** breakout retest',
    tags: ['london-breakout'],
    emotion: 'Calm',
    confidence_rating: 4,
    setup_label: 'ORB Retest',
    mistakes: [],
    screenshots: [],
    hidden: false,
    created_at_utc: '2026-12-02T09:00:00Z',
    updated_at_utc: '2026-12-02T09:00:00Z',
  };
  let entriesState: TradeJournalEntry[] = opts.empty ? [] : [initialEntry];

  const journalState: JournalListResponse = {
    session_id: 'sess-1',
    entries: entriesState,
    review: null,
    hidden_count: 0,
  };
  const suggState: JournalTagSuggestionsResponse = {
    tags: ['london-breakout', 'trend-follow'],
    setups: ['ORB Retest'],
    emotions: ['Calm', 'FOMO'],
  };
  let cfgState: AnalyticsSettingsSchema = {
    session_windows: [
      { name: 'Asia', start_utc: '00:00', end_utc: '08:00' },
      { name: 'London', start_utc: '07:00', end_utc: '16:00' },
      { name: 'New York', start_utc: '13:00', end_utc: '22:00' },
    ],
    mistakes_checklist: ['Early Exit', 'Chased Entry'],
    risk_free_rate_annual: '0',
  };

  const client = {
    getSessionDetail: vi.fn().mockResolvedValue(detailRes),
    getSessionAnalytics: vi.fn().mockResolvedValue(analyticsRes),
    listSessionJournal: vi.fn().mockImplementation(async () => ({
      ...journalState,
      entries: entriesState,
    })),
    getJournalTagSuggestions: vi.fn().mockResolvedValue(suggState),
    getAnalyticsSettings: vi.fn().mockImplementation(async () => cfgState),
    updateAnalyticsSettings: vi.fn().mockImplementation(async (patch: Partial<AnalyticsSettingsSchema>) => {
      cfgState = { ...cfgState, ...patch };
      return cfgState;
    }),
    upsertTradeJournal: vi.fn().mockImplementation(async (_sid: string, pid: string, req: Partial<TradeJournalEntry>) => {
      const updated: TradeJournalEntry = {
        id: `j-${pid}`,
        session_id: 'sess-1',
        position_id: pid,
        note: req.note ?? '',
        tags: req.tags ?? [],
        emotion: req.emotion ?? '',
        confidence_rating: req.confidence_rating ?? null,
        setup_label: req.setup_label ?? '',
        mistakes: req.mistakes ?? [],
        screenshots: entriesState.find((e) => e.position_id === pid)?.screenshots ?? [],
        hidden: false,
        created_at_utc: '2026-12-02T09:00:00Z',
        updated_at_utc: '2026-12-02T09:05:00Z',
      };
      entriesState = [...entriesState.filter((e) => e.position_id !== pid), updated];
      return updated;
    }),
    uploadTradeScreenshot: vi.fn().mockImplementation(async (_sid: string, pid: string) => {
      const target = entriesState.find((e) => e.position_id === pid) ?? initialEntry;
      const updated: TradeJournalEntry = {
        ...target,
        position_id: pid,
        screenshots: [
          {
            id: 'shot-1',
            filename: 'shot-1.png',
            mime: 'image/png',
            size_bytes: 1200,
            captured_at_utc: '2026-12-02T09:06:00Z',
            caption: 'BUY @ 3300.00',
          },
        ],
      };
      entriesState = [...entriesState.filter((e) => e.position_id !== pid), updated];
      return updated;
    }),
    deleteTradeScreenshot: vi.fn().mockImplementation(async (_sid: string, pid: string) => {
      const target = entriesState.find((e) => e.position_id === pid) ?? initialEntry;
      const updated: TradeJournalEntry = { ...target, screenshots: [] };
      entriesState = [...entriesState.filter((e) => e.position_id !== pid), updated];
      return updated;
    }),
    fetchScreenshotDataUrl: vi.fn().mockResolvedValue('data:image/png;base64,iVBORw0KGgo='),
    upsertSessionReview: vi.fn().mockResolvedValue({
      session_id: 'sess-1',
      note: 'Followed plan consistently.',
      rating: 4,
      tags: ['disciplined'],
      created_at_utc: '2026-12-02T10:00:00Z',
      updated_at_utc: '2026-12-02T10:00:00Z',
    }),
    exportSessionTradesCsv: vi.fn().mockResolvedValue('position_id,net_pnl\npos-1,420.00\npos-2,-100.00\n'),
    exportSessionEquityCsv: vi.fn().mockResolvedValue('time_utc,equity\n2025-06-02T08:00:00Z,10000.00\n'),
    exportSessionResultsJson: vi.fn().mockResolvedValue('{"summary":{"net_pnl":"320.00"}}'),
    copyExportToAppFolder: vi.fn().mockResolvedValue({ ok: true, filename: 'copy', path: 'C:/exports/copy', size_bytes: 12 }),
    listSessions: vi.fn().mockResolvedValue({
      items: [makeSession({ id: 'sess-1', name: 'Run A' }), makeSession({ id: 'sess-2', name: 'Run B' })],
      total: 2,
      limit: 500,
      offset: 0,
      sort_by: 'last_opened',
      sort_desc: true,
      filter_status: null,
      stats: {
        total_sessions: 2,
        active_sessions: 0,
        paused_sessions: 0,
        draft_sessions: 0,
        ended_sessions: 2,
        total_net_pnl: '470.00',
        best_strategy: 'ORB Breakout',
        best_strategy_net_pnl: '470.00',
        strategies: ['ORB Breakout'],
      },
      active_session_id: null,
    } satisfies SessionListResponse),
    getStrategyAggregates: vi.fn().mockResolvedValue({
      strategies: [
        {
          strategy_name: 'ORB Breakout',
          sessions_count: 2,
          ended_sessions_count: 2,
          total_trades: 5,
          winning_trades: 4,
          losing_trades: 1,
          win_rate_percent: '80.00',
          net_pnl: '470.00',
          gross_pnl: '500.00',
          profit_factor: '4.50',
          profit_factor_display: '4.50',
          avg_drawdown_percent: '0.80',
          avg_drawdown_money: '80.00',
          max_drawdown_percent: '1.10',
          symbols: ['XAUUSD'],
          session_ids: ['sess-1', 'sess-2'],
        },
      ],
      all_sessions_summary: analyticsRes.summary,
      all_sessions_risk: analyticsRes.risk,
      display_timezone: 'Asia/Kolkata',
    } satisfies StrategyListAnalyticsResponse),
    compareSessions: vi.fn().mockResolvedValue({
      sessions: [
        {
          session_id: 'sess-1',
          session_name: 'Run A',
          strategy_name: 'ORB Breakout',
          symbol: 'XAUUSD',
          currency: 'USD',
          status: 'ended',
          normalized_points: analyticsRes.series.equity_curve,
        },
        {
          session_id: 'sess-2',
          session_name: 'Run B',
          strategy_name: 'ORB Breakout',
          symbol: 'XAUUSD',
          currency: 'USD',
          status: 'ended',
          normalized_points: analyticsRes.series.equity_curve,
        },
      ],
      comparison_rows: [
        {
          metric_key: 'net_pnl',
          label: 'Net P&L',
          higher_is_better: true,
          cells: [
            { session_id: 'sess-1', value: '320.00', is_best: true, is_worst: false },
            { session_id: 'sess-2', value: '150.00', is_best: false, is_worst: true },
          ],
        },
      ],
      display_timezone: 'Asia/Kolkata',
    } satisfies CompareSessionsResponse),
  } as unknown as KandelaApiClient;

  return { client, mockEntriesRef: () => entriesState };
}

function makeMockBridge(): KandelaDesktopBridge {
  return {
    getSidecarStatus: vi.fn(),
    onSidecarStatus: vi.fn(() => () => {}),
    retryBackend: vi.fn(),
    openLogsFolder: vi.fn(),
    getAppVersion: vi.fn().mockResolvedValue('0.1.0'),
    selectFiles: vi.fn(),
    selectFolder: vi.fn(),
    saveExportFile: vi.fn().mockResolvedValue({
      ok: true,
      path: 'C:/Users/test/Downloads/export.csv',
      exportsCopyPath: 'C:/AppData/TradingAstra/exports/export.csv',
    }),
    captureChartPage: vi.fn().mockResolvedValue({
      ok: true,
      imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      mime: 'image/png',
      width: 800,
      height: 500,
    }),
    exportPdfReport: vi.fn().mockResolvedValue({
      ok: true,
      path: 'C:/Users/test/Downloads/report.pdf',
      exportsCopyPath: 'C:/AppData/TradingAstra/exports/report.pdf',
    }),
    copyToExportsFolder: vi.fn(),
  };
}

describe('Phase 10 Analytics, Journal, Compare & Exports UI', () => {
  afterEach(() => {
    window.localStorage.clear();
    chartClickCallbacks.length = 0;
    createSeriesMarkersMock.mockReset();
    vi.restoreAllMocks();
  });

  it('renders stat cards, n/a profit factor, $/% unit toggle, canvas charts & clicks chart marker to jump to trade', async () => {
    const ctxMock = installCanvas2dMock();
    const { client } = makeMockClient({ zeroLosses: true });
    const bridge = makeMockBridge();

    render(
      <SessionResultsView
        sessionId="sess-1"
        apiClient={client}
        bridge={bridge}
        displayTimezone="Asia/Kolkata"
        uiTheme="dark"
        onBack={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    expect(await screen.findByText('XAUUSD Alpha Ended')).toBeInTheDocument();
    expect(screen.getByText('Ended · Read-Only')).toBeInTheDocument();
    expect(screen.getByText('n/a · n/a')).toBeInTheDocument();
    expect(screen.getByText('Approx')).toBeInTheDocument();
    expect(screen.getByTestId('analytics-equity-chart')).toBeInTheDocument();
    expect(screen.getByTestId('analytics-drawdown-chart')).toBeInTheDocument();
    await waitFor(() => {
      expect(createSeriesMarkersMock).toHaveBeenCalled();
      expect(ctxMock.fillRect).toHaveBeenCalled();
    });

    // Unit toggle $ -> %
    fireEvent.click(screen.getByRole('button', { name: '% Return' }));
    expect(screen.getAllByText('+3.20%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('-0.96%')).toBeInTheDocument();

    // Marker click jumps directly to Trades tab & highlights row
    const clickCb = chartClickCallbacks[0];
    expect(clickCb).toBeDefined();
    act(() => {
      clickCb?.({ hoveredObjectId: 'pos-1' });
    });
    expect(await screen.findByLabelText('Filter result')).toBeInTheDocument();
    expect(screen.getByText('pos-1').closest('tr')).toHaveClass('row-highlighted');

    // Breakdowns tab renders all canvas charts
    fireEvent.click(screen.getByRole('button', { name: /Breakdowns/i }));
    expect(await screen.findByText('By Hour (Asia/Kolkata)')).toBeInTheDocument();
    expect(screen.getByText('By Trading Session (UTC Windows)')).toBeInTheDocument();
  });

  it('supports filtering trades, editing journal & screenshots even on ended sessions, and exports PDF/CSV/JSON', async () => {
    installCanvas2dMock();
    const { client } = makeMockClient();
    const bridge = makeMockBridge();
    const onNotify = vi.fn();

    render(
      <SessionResultsView
        sessionId="sess-1"
        apiClient={client}
        bridge={bridge}
        displayTimezone="Asia/Kolkata"
        uiTheme="dark"
        onBack={vi.fn()}
        onNotify={onNotify}
      />,
    );

    await screen.findByText('XAUUSD Alpha Ended');

    // Open Trades tab & filter by tag & outcome
    fireEvent.click(screen.getByRole('button', { name: /Trades \(2\)/i }));
    expect(await screen.findByText('pos-2')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter tag'), { target: { value: 'london-breakout' } });
    expect(screen.queryByText('pos-2')).not.toBeInTheDocument();
    expect(screen.getByText('pos-1')).toBeInTheDocument();

    // Edit journal on ended read-only session
    fireEvent.click(screen.getByRole('button', { name: /#london-breakout/i }));
    expect(await screen.findByRole('dialog', { name: 'Trade Journal pos-1' })).toBeInTheDocument();

    // Capture & delete screenshot
    fireEvent.click(screen.getByRole('button', { name: /Capture Chart/i }));
    await waitFor(() => {
      expect(bridge.captureChartPage).toHaveBeenCalledTimes(1);
      expect(client.uploadTradeScreenshot).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByAltText('BUY @ 3300.00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete screenshot shot-1.png' }));
    await waitFor(() => {
      expect(client.deleteTradeScreenshot).toHaveBeenCalledWith('sess-1', 'pos-1', 'shot-1');
    });

    // Save note + mistake + rating
    fireEvent.click(screen.getByLabelText('Early Exit'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Journal' }));
    await waitFor(() => {
      expect(client.upsertTradeJournal).toHaveBeenCalled();
    });

    // Session-level review in Journal tab (editable on ended session)
    fireEvent.click(screen.getByRole('button', { name: /Journal \(1\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Session rate 4 out of 5' }));
    fireEvent.change(screen.getByLabelText(/Session Review Notes/i), {
      target: { value: 'Followed plan cleanly.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Session Review' }));
    await waitFor(() => {
      expect(client.upsertSessionReview).toHaveBeenCalledWith(
        'sess-1',
        expect.objectContaining({ note: 'Followed plan cleanly.', rating: 4 }),
      );
    });

    // Export dropdown: PDF + Trades CSV + Equity CSV + Results JSON
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export PDF Report' }));
    await waitFor(() => {
      expect(bridge.exportPdfReport).toHaveBeenCalledTimes(1);
    });
    const htmlSent = String(vi.mocked(bridge.exportPdfReport ?? vi.fn()).mock.calls[0]?.[1] ?? '');
    expect(htmlSent).toContain('XAUUSD Alpha Ended');
    expect(htmlSent).toContain('pos-1');

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /CSV: All Closed Trades/i }));
    await waitFor(() => {
      expect(client.exportSessionTradesCsv).toHaveBeenCalledWith('sess-1');
      expect(bridge.saveExportFile).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: 'CSV: Equity Curve' }));
    await waitFor(() => {
      expect(client.exportSessionEquityCsv).toHaveBeenCalledWith('sess-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: 'JSON: Full Results' }));
    await waitFor(() => {
      expect(client.exportSessionResultsJson).toHaveBeenCalledWith('sess-1');
    });
  });

  it('handles empty session results state cleanly without errors', async () => {
    installCanvas2dMock();
    const { client } = makeMockClient({ empty: true });

    render(
      <SessionResultsView
        sessionId="sess-1"
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        uiTheme="light"
        onBack={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    expect(
      await screen.findByText('No equity points recorded yet for this session.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Breakdowns/i }));
    expect(await screen.findByText('No closed trades yet to break down.')).toBeInTheDocument();
  });

  it('renders Dashboard Strategies view, Compare best/worst highlights, and Analytics Settings', async () => {
    installCanvas2dMock();
    const { client } = makeMockClient();
    const onOpenCompare = vi.fn();

    render(
      <DashboardPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        activeSessionId={null}
        onSessionOpened={vi.fn()}
        onResumeActiveChart={vi.fn()}
        onGoToData={vi.fn()}
        onOpenCompare={onOpenCompare}
        onNotify={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('tab', { name: 'Strategies' }));
    const stratView = await screen.findByTestId('dashboard-strategies-view');
    expect(stratView).toBeInTheDocument();
    expect(within(stratView).getByText('ORB Breakout')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Compare \(2\)/i }));
    expect(onOpenCompare).toHaveBeenCalledWith(['sess-1', 'sess-2'], 'ORB Breakout');

    // Compare view highlights best/worst cells
    render(
      <CompareSessionsView
        apiClient={client}
        initialSessionIds={['sess-1', 'sess-2']}
        uiTheme="dark"
        onBack={vi.fn()}
      />,
    );
    expect(await screen.findByText('Side-by-Side Metric Comparison')).toBeInTheDocument();
    const cmpPage = screen.getByTestId('compare-sessions-page');
    const bestCell = within(cmpPage).getByText('320.00').closest('td');
    const worstCell = within(cmpPage).getByText('150.00').closest('td');
    expect(bestCell).toHaveClass('compare-cell-best');
    expect(worstCell).toHaveClass('compare-cell-worst');

    // Analytics Settings save & license attribution check
    render(
      <SettingsPage
        apiClient={client}
        uiTheme="dark"
        displayTimezone="Asia/Kolkata"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onChangeUiTheme={vi.fn()}
        onChangeDisplayTimezone={vi.fn()}
        onToggleUtc={vi.fn()}
        onChangeDailyAnchor={vi.fn()}
        onUpdateTradingSettings={vi.fn()}
      />,
    );
    fireEvent.change(await screen.findByPlaceholderText('Add custom mistake item + Enter'), {
      target: { value: 'Revenge Trade' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Save Analytics Settings' }));
    await waitFor(() => {
      expect(client.updateAnalyticsSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          mistakes_checklist: ['Early Exit', 'Chased Entry', 'Revenge Trade'],
        }),
      );
    });
  });
});
