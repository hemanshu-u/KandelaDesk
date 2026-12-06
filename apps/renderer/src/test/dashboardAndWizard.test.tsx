import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  InstrumentListResponse,
  SessionListResponse,
  SessionOpenResponse,
  SessionRecord,
  SessionTemplateListResponse,
  SessionTemplateRecord,
} from '@kandeladesk/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KandelaApiClient } from '../api/client';
import { NewSessionWizard } from '../components/sessions/NewSessionWizard';
import { DashboardPage } from '../pages/DashboardPage';

function makeSessionRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: overrides.id ?? 'sess-1',
    name: overrides.name ?? 'London - XAUUSD - 01-12-2026',
    strategy_name: overrides.strategy_name ?? 'London Breakout',
    notes: overrides.notes ?? '',
    tags: overrides.tags ?? ['gold'],
    symbol: overrides.symbol ?? 'XAUUSD',
    date_range_start_utc: overrides.date_range_start_utc ?? '2026-01-01T00:00:00Z',
    date_range_end_utc: overrides.date_range_end_utc ?? '2026-03-01T00:00:00Z',
    replay_start_utc: overrides.replay_start_utc ?? '2026-01-01T00:00:00Z',
    timeframe_last_used: overrides.timeframe_last_used ?? '1H',
    status: overrides.status ?? 'paused',
    pre_archive_status: overrides.pre_archive_status ?? null,
    end_reason: overrides.end_reason ?? null,
    account_config: overrides.account_config ?? {
      starting_balance: '10000.00',
      currency: 'USD',
      leverage: 100,
      mode: 'hedging',
    },
    cost_config: {},
    risk_config: {},
    challenge_config: {},
    conversion_rates: {},
    schema_version: 1,
    data_version: 1,
    created_at_utc: overrides.created_at_utc ?? '2026-12-01T08:00:00Z',
    updated_at_utc: overrides.updated_at_utc ?? '2026-12-01T09:00:00Z',
    last_opened_at_utc: overrides.last_opened_at_utc ?? '2026-12-01T09:00:00Z',
    ended_at_utc: overrides.ended_at_utc ?? null,
    summary: overrides.summary ?? {
      net_pnl: '450.00',
      return_percent: '4.50',
      gross_pnl: '462.00',
      total_trades: 6,
      winning_trades: 4,
      losing_trades: 2,
      win_rate_percent: '66.67',
      profit_factor: '2.25',
      max_drawdown_money: '120.00',
      max_drawdown_percent: '1.20',
      total_commission: '12.00',
      total_swap: '0.00',
      total_spread_cost: '0.00',
      total_slippage_cost: '0.00',
      total_costs: '12.00',
      days_simulated: 31,
      open_trades_count: 0,
      closed_at_end_count: 0,
      final_balance: '10450.00',
      final_equity: '10450.00',
      progress_percent: 42.5,
      cursor_utc: '2026-02-01T00:00:00Z',
      equity_sparkline: [
        { time_utc: '2026-01-01T00:00:00Z', equity: '10000.00', balance: '10000.00' },
        { time_utc: '2026-02-01T00:00:00Z', equity: '10450.00', balance: '10450.00' },
      ],
    },
  };
}

function makeMockFetch(
  sessions: SessionRecord[],
  archived: SessionRecord[] = [],
  templates: SessionTemplateRecord[] = [],
) {
  const libPayload = {
    symbols: [
      {
        symbol: 'XAUUSD',
        instrument: {
          symbol: 'XAUUSD',
          display_name: 'Gold Spot vs US Dollar',
          asset_class: 'commodities',
          digits: 2,
          pip_size: 0.01,
          tick_size: 0.01,
          tick_value: 1,
          contract_size: 100,
          lot_min: 0.01,
          lot_max: 100,
          lot_step: 0.01,
          base_currency: 'XAU',
          quote_currency: 'USD',
        },
        resolutions: ['1M', '1H', '1D'],
        start_utc: '2025-01-01T00:00:00Z',
        end_utc: '2026-11-30T23:59:00Z',
        total_rows: 100000,
        segment_count: 1,
        overall_quality_score: 99,
        has_spread: false,
        spread_from_utc: null,
        has_volume: true,
        issue_counts: {},
        quarantined_rows_count: 0,
      },
    ],
  };

  const inst = libPayload.symbols[0]?.instrument;
  const instPayload: InstrumentListResponse = {
    instruments: inst
      ? [
          {
            instrument: inst as never,
            has_data: true,
          },
        ]
      : [],
    presets: [],
  };

  return vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.includes('/api/v1/sessions?') || url.endsWith('/api/v1/sessions')) {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            session: makeSessionRecord({
              id: 'sess-created',
              name: body.name,
              strategy_name: body.strategy_name,
              symbol: body.symbol,
              status: 'draft',
            }),
            warnings: [],
          }),
          { status: 201 },
        );
      }
      const isArch = url.includes('status=archived') && url.includes('include_archived=true');
      const source = isArch ? archived : sessions;
      const listRes: SessionListResponse = {
        items: source,
        total: source.length,
        limit: 24,
        offset: 0,
        sort_by: 'last_opened',
        sort_desc: true,
        filter_status: null,
        stats: {
          total_sessions: sessions.length,
          active_sessions: sessions.filter((s) => s.status === 'active').length,
          paused_sessions: sessions.filter((s) => s.status === 'paused').length,
          draft_sessions: sessions.filter((s) => s.status === 'draft').length,
          ended_sessions: sessions.filter((s) => s.status === 'ended').length,
          total_net_pnl: '450.00',
          best_strategy: sessions[0]?.strategy_name ?? null,
          best_strategy_net_pnl: sessions[0]?.summary?.net_pnl ?? null,
          strategies: Array.from(new Set(sessions.map((s) => s.strategy_name))),
        },
        active_session_id: null,
      };
      return new Response(JSON.stringify(listRes), { status: 200 });
    }

    if (url.includes('/api/v1/sessions/range-check')) {
      return new Response(
        JSON.stringify({
          symbol: 'XAUUSD',
          first_bar_utc: '2026-08-31T00:00:00Z',
          last_bar_utc: '2026-11-30T23:59:00Z',
          has_bars_in_range: true,
          warnings: [],
          quote_preview: {
            symbol: 'XAUUSD',
            entry_price: '2650.00',
            margin_1_lot: '2650.00',
            pip_value_1_lot: '1.00',
            currency: 'USD',
            leverage: 100,
            conversion_rate_used: '1',
          },
        }),
        { status: 200 },
      );
    }

    if (url.includes('/api/v1/sessions/') && url.endsWith('/open')) {
      const res: SessionOpenResponse = {
        session: makeSessionRecord({ id: 'sess-created', status: 'active' }),
        read_only: false,
        warnings: [],
        replay_state: {
          state: {
            replay_id: 'rep-1',
            symbol: 'XAUUSD',
            cursor_utc: '2026-09-01T00:00:00Z',
            replay_time_utc: '2026-09-01T00:00:00Z',
            native_resolution_at_cursor: '1m',
            status: 'paused',
            speed: 2,
            speed_mode: 'bars_per_sec',
            step_unit: 'timeframe',
            viewed_timeframe: '1H',
            data_version: 1,
            seq: 1,
            range_start_utc: '2026-08-31T00:00:00Z',
            range_end_utc: '2026-11-30T23:59:00Z',
            range_end_close_utc: '2026-12-01T00:00:00Z',
            last_bar: null,
          },
          tail_candle: null,
          available_timeframes: ['1m', '5m', '15m', '30m', '1H', '4H', '1D'],
        },
        trading_state: {
          runtime_id: 'rt-1',
          replay_id: 'rep-1',
          symbol: 'XAUUSD',
          symbols: ['XAUUSD'],
          status: 'active',
          bound_data_version: 1,
          runtime_seq: 1,
          replay_seq: 1,
          cursor_utc: '2026-09-01T00:00:00Z',
          replay_time_utc: '2026-09-01T00:00:00Z',
          account: {
            currency: 'USD',
            balance: '10000.00',
            equity: '10000.00',
            floating_pnl: '0.00',
            used_margin: '0.00',
            free_margin: '10000.00',
            margin_level: null,
            leverage: 100,
            mode: 'hedging',
            label: '',
            ambiguous_fills: 0,
            updated_at_utc: '2026-09-01T00:00:00Z',
            commission_total: '0.00',
            swap_total: '0.00',
            spread_cost_total: '0.00',
            slippage_cost_total: '0.00',
            gross_realized_pnl: '0.00',
            net_realized_pnl: '0.00',
            realized_pnl: '0.00',
            margin_call_active: false,
            risk_locked: false,
            challenge_status: 'disabled',
          },
          open_positions: [],
          pending_orders: [],
          checkpoint_count: 1,
          journal_count: 0,
        },
        chart_state: {},
        state_version: 1,
      };
      return new Response(JSON.stringify(res), { status: 200 });
    }

    if (url.includes('/api/v1/sessions/') && method === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const updated = makeSessionRecord({ name: body.name ?? 'Renamed' });
      sessions[0] = updated;
      return new Response(JSON.stringify(updated), { status: 200 });
    }

    if (url.includes('/api/v1/sessions/') && method === 'DELETE') {
      return new Response(JSON.stringify({ session_id: 'sess-1', deleted: true }), {
        status: 200,
      });
    }

    if (url.endsWith('/api/v1/data/library')) {
      return new Response(JSON.stringify(libPayload), { status: 200 });
    }

    if (url.endsWith('/api/v1/instruments')) {
      return new Response(JSON.stringify(instPayload), { status: 200 });
    }

    if (url.includes('/api/v1/chart/candles')) {
      return new Response(
        JSON.stringify({
          symbol: 'XAUUSD',
          timeframe: '1D',
          time: [1735689600, 1764460800],
          open: [2600, 2640],
          high: [2620, 2660],
          low: [2590, 2630],
          close: [2610, 2650],
          volume: [100, 120],
        }),
        { status: 200 },
      );
    }

    if (url.endsWith('/api/v1/session-templates')) {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const rec: SessionTemplateRecord = {
          id: 'tpl-created',
          name: body.name,
          config: body.config,
          is_default: Boolean(body.is_default),
          created_at_utc: '2026-12-01T09:00:00Z',
          updated_at_utc: '2026-12-01T09:00:00Z',
        };
        templates.push(rec);
        return new Response(JSON.stringify(rec), { status: 201 });
      }
      const res: SessionTemplateListResponse = { templates };
      return new Response(JSON.stringify(res), { status: 200 });
    }

    return new Response(JSON.stringify({}), { status: 200 });
  });
}

describe('DashboardPage & NewSessionWizard (Phase 5)', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders first-run empty state when no sessions exist', async () => {
    const fetchMock = makeMockFetch([]);
    const client = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' }, fetchMock);

    render(
      <DashboardPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        activeSessionId={null}
        onSessionOpened={vi.fn()}
        onResumeActiveChart={vi.fn()}
        onGoToData={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    expect(await screen.findByText('Start Your First Backtest Session')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create New Session' })).toBeInTheDocument();
  });

  it('supports strategy grouping, archived section, inline rename, and typed delete guard', async () => {
    const s1 = makeSessionRecord({ id: 's1', name: 'Gold Swing', strategy_name: 'Trend Follow' });
    const s2 = makeSessionRecord({
      id: 's2',
      name: 'Gold Scalp',
      strategy_name: 'Breakout',
      status: 'ended',
    });
    const arch = makeSessionRecord({ id: 's3', name: 'Old Archived Run', status: 'archived' });

    const fetchMock = makeMockFetch([s1, s2], [arch]);
    const client = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' }, fetchMock);
    const onNotify = vi.fn();

    render(
      <DashboardPage
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        activeSessionId={null}
        onSessionOpened={vi.fn()}
        onResumeActiveChart={vi.fn()}
        onGoToData={vi.fn()}
        onNotify={onNotify}
      />,
    );

    expect(await screen.findByText('Gold Swing')).toBeInTheDocument();
    expect(screen.getByText('Gold Scalp')).toBeInTheDocument();

    // Group by strategy shows strategy group headings
    fireEvent.click(screen.getByRole('button', { name: /Group by strategy/i }));
    expect(screen.getByRole('heading', { name: 'Trend Follow' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Breakout' })).toBeInTheDocument();

    // Expand Archived section
    fireEvent.click(screen.getByRole('button', { name: /Archived Sessions \(1\)/i }));
    expect(await screen.findByText('Old Archived Run')).toBeInTheDocument();

    // Inline rename first card
    fireEvent.click(screen.getByRole('button', { name: 'Rename Gold Swing' }));
    const renameInput = screen.getByLabelText('Session name');
    fireEvent.change(renameInput, { target: { value: 'Gold Swing v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/sessions/s1'),
        expect.objectContaining({ method: 'PATCH' }),
      );
    });

    // Typed confirmation guard on delete modal
    fireEvent.click(screen.getByRole('button', { name: 'Delete Gold Scalp' }));
    const deleteBtn = screen.getByRole('button', { name: 'Delete Permanently' });
    expect(deleteBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Typed delete confirmation'), {
      target: { value: 'wrong-text' },
    });
    expect(deleteBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Typed delete confirmation'), {
      target: { value: 'DELETE' },
    });
    expect(deleteBtn).not.toBeDisabled();
  });

  it('walks through all 5 Wizard steps with conditional conversion rate, collapsed Step 4, and opens chart on submit', async () => {
    const fetchMock = makeMockFetch([]);
    const client = new KandelaApiClient({ baseUrl: 'http://127.0.0.1:49999', token: 'tok' }, fetchMock);
    const onSessionOpened = vi.fn();

    render(
      <NewSessionWizard
        apiClient={client}
        displayTimezone="Asia/Kolkata"
        existingStrategies={['NY Open']}
        onClose={vi.fn()}
        onSessionOpened={onSessionOpened}
        onGoToData={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    const strategyInput = await screen.findByPlaceholderText('e.g. London Breakout');

    // Step 1 requires Strategy name
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect(screen.getByText('Strategy name is required.')).toBeInTheDocument();

    fireEvent.change(strategyInput, { target: { value: 'NY Open' } });
    const sessionNameInput = screen.getByPlaceholderText('Strategy - Symbol - DD-MM-YYYY') as HTMLInputElement;
    expect(sessionNameInput.value).toContain('NY Open - XAUUSD -');

    // Step 1 -> Step 2
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect(await screen.findByText(/Market bars verified inside window/i)).toBeInTheDocument();

    // Step 2 -> Step 3
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    // Conversion rate hidden when currency == quote currency (USD)
    expect(screen.queryByText(/Fixed conversion rate/i)).not.toBeInTheDocument();

    // Switching to INR shows fixed conversion rate & requires positive value
    fireEvent.click(screen.getByRole('button', { name: 'INR' }));
    expect(screen.getByText(/Fixed conversion rate: 1 USD = \? INR/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect(screen.getByText(/Fixed rate 1 USD = \? INR is required/i)).toBeInTheDocument();

    // Switch back to USD and advance to Step 4
    fireEvent.click(screen.getByRole('button', { name: 'USD' }));
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));

    // Step 4 Advanced is collapsed by default
    const advBtn = screen.getByRole('button', {
      name: /Advanced Realism, Safety, Risk & Challenge Settings/i,
    });
    expect(advBtn).toHaveAttribute('aria-expanded', 'false');

    // Step 4 -> Step 5 Review & Start
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect(await screen.findByText('1.00 lot margin estimate')).toBeInTheDocument();
    expect(screen.getByText('2650.00 USD')).toBeInTheDocument();

    // Create & Start calls createSession + openSession
    fireEvent.click(screen.getByRole('button', { name: /Create & Start Session/i }));

    await waitFor(() => {
      expect(onSessionOpened).toHaveBeenCalledTimes(1);
    });
  });
});
