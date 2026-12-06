import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChartTemplateSchema, SessionOpenResponse, SessionRecord } from '@kandeladesk/shared-types';
import { describe, expect, it, vi } from 'vitest';

vi.mock('lightweight-charts', async () => {
  const actual = await vi.importActual<typeof import('lightweight-charts')>('lightweight-charts');
  return {
    ...actual,
    createChart: () => ({
      applyOptions: vi.fn(),
      addSeries: () => ({ setData: vi.fn(), update: vi.fn(), applyOptions: vi.fn() }),
      removeSeries: vi.fn(),
      panes: () => [{ setHeight: vi.fn() }],
      priceScale: () => ({ applyOptions: vi.fn() }),
      timeScale: () => ({
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
        getVisibleRange: () => null,
        timeToCoordinate: () => 120,
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
      }),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      subscribeClick: vi.fn(),
      unsubscribeClick: vi.fn(),
      remove: vi.fn(),
    }),
  };
});

import type { KandelaApiClient } from '../api/client';
import { DuplicateSessionModal } from '../components/sessions/SessionDialogs';
import { ChartPage } from '../pages/ChartPage';

function makeExplorerMockClient(initialTemplates: ChartTemplateSchema[]) {
  const templatesStore = [...initialTemplates];
  const calls = {
    created: [] as Array<Record<string, unknown>>,
    applied: [] as Array<{ id: string; payload: Record<string, unknown> }>,
    renamed: [] as Array<{ id: string; name: string }>,
    setDefault: [] as string[],
    deleted: [] as string[],
  };

  const apiClient = {
    listInstruments: vi.fn().mockResolvedValue({
      instruments: [
        {
          instrument: {
            symbol: 'XAUUSD',
            display_name: 'Gold vs US Dollar',
            asset_class: 'commodity',
            base_currency: 'XAU',
            quote_currency: 'USD',
            digits: 2,
            pip_size: '0.1',
            tick_size: '0.01',
            tick_value: '1.0',
            contract_size: '100',
            min_lot: '0.01',
            lot_step: '0.01',
            max_lot: '100.0',
            default_spread_pips: '0.3',
            margin_mode: 'forex_leverage',
          },
          has_data: true,
        },
      ],
      presets: [],
    }),
    listLibrary: vi.fn().mockResolvedValue({
      symbols: [
        {
          symbol: 'XAUUSD',
          resolutions: ['1m', '1H'],
          row_count: 100,
          first_bar_utc: '2026-06-01T00:00:00Z',
          last_bar_utc: '2026-06-02T00:00:00Z',
        },
      ],
    }),
    getChartCoverage: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      data_version: 1,
      anchor: { tz: 'America/New_York', time: '17:00' },
      timeframes: [
        {
          timeframe: '1H',
          status: 'available',
          native_resolutions_used: ['1m'],
          available_from_utc: '2026-06-01T00:00:00Z',
          available_to_utc: '2026-06-02T00:00:00Z',
          unavailable_ranges: [],
        },
      ],
    }),
    getChartRange: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      first_bar_utc: '2026-06-01T00:00:00Z',
      last_bar_utc: '2026-06-02T00:00:00Z',
    }),
    getChartSymbolPrefs: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1H',
      scale_mode: 'normal',
      auto_scale: true,
      invert_scale: false,
      appearance: {},
    }),
    setChartSymbolPrefs: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1H',
      scale_mode: 'normal',
      auto_scale: true,
      invert_scale: false,
      appearance: {},
    }),
    getChartCandles: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1H',
      data_version: 1,
      anchor: { tz: 'America/New_York', time: '17:00' },
      has_more_left: false,
      spans: [],
      unavailable_ranges: [],
      time: [1780272000, 1780275600],
      open: [3300, 3305],
      high: [3310, 3315],
      low: [3295, 3300],
      close: [3305, 3312],
      volume: [120, 140],
      spread: [null, null],
      spread_max: [null, null],
      partial: [false, false],
      anchor_mismatch: [false, false],
      forming: [false, false],
      native_resolution: ['1m', '1m'],
    }),
    getReplayState: vi.fn().mockResolvedValue({ active: false, state: null }),
    listDrawings: vi.fn().mockResolvedValue({ drawings: [], tool_defaults: {} }),
    getIndicatorCatalog: vi.fn().mockResolvedValue({
      indicators: [
        {
          indicator_type: 'volume',
          display_name: 'Volume',
          category: 'volume',
          placement: 'pane',
          params_schema: [],
          outputs_schema: [
            { key: 'volume', label: 'Volume', series_type: 'histogram', default_color: '#22c55e' },
          ],
          guide_lines: [],
        },
        {
          indicator_type: 'ema',
          display_name: 'EMA',
          category: 'trend',
          placement: 'overlay',
          params_schema: [{ name: 'period', label: 'Period', kind: 'int', default: 20 }],
          outputs_schema: [
            { key: 'main', label: 'EMA', series_type: 'line', default_color: '#38bdf8' },
          ],
          guide_lines: [],
        },
      ],
    }),
    listIndicators: vi.fn().mockResolvedValue({
      instances: [
        {
          id: 'ind_vol_1',
          schema_version: 1,
          scope_type: 'explorer',
          session_id: null,
          symbol: 'XAUUSD',
          indicator_type: 'volume',
          name: 'Volume',
          params: {},
          styles: {},
          visible: true,
          z_order: 0,
          created_at_utc: '2026-06-01T00:00:00Z',
          updated_at_utc: '2026-06-01T00:00:00Z',
        },
      ],
    }),
    computeIndicators: vi.fn().mockResolvedValue({
      symbol: 'XAUUSD',
      timeframe: '1H',
      data_version: 1,
      time: [1780272000, 1780275600],
      items: [],
    }),
    listAlerts: vi.fn().mockResolvedValue({
      rules: [],
      events: [],
      unacknowledged_count: 0,
    }),
    listChartTemplates: vi.fn().mockImplementation(async () => ({
      templates: [...templatesStore],
    })),
    createChartTemplate: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => {
      calls.created.push(payload);
      const created: ChartTemplateSchema = {
        id: `ctpl_${templatesStore.length + 1}`,
        schema_version: 1,
        name: String(payload.name ?? ''),
        config: payload.config as ChartTemplateSchema['config'],
        is_default: Boolean(payload.is_default),
        created_at_utc: '2026-06-02T00:00:00Z',
        updated_at_utc: '2026-06-02T00:00:00Z',
      };
      if (created.is_default) {
        for (const t of templatesStore) t.is_default = false;
      }
      templatesStore.unshift(created);
      return created;
    }),
    updateChartTemplate: vi.fn().mockImplementation(async (id: string, patch: { name?: string }) => {
      if (patch.name) calls.renamed.push({ id, name: patch.name });
      const found = templatesStore.find((t) => t.id === id);
      if (!found) throw new Error('Not found');
      if (patch.name) found.name = patch.name;
      return { ...found };
    }),
    setDefaultChartTemplate: vi.fn().mockImplementation(async (id: string) => {
      calls.setDefault.push(id);
      let hit: ChartTemplateSchema | undefined;
      for (const t of templatesStore) {
        t.is_default = t.id === id;
        if (t.id === id) hit = t;
      }
      if (!hit) throw new Error('Not found');
      return { ...hit };
    }),
    deleteChartTemplate: vi.fn().mockImplementation(async (id: string) => {
      calls.deleted.push(id);
      const idx = templatesStore.findIndex((t) => t.id === id);
      if (idx >= 0) templatesStore.splice(idx, 1);
      return { template_id: id, deleted: true };
    }),
    applyChartTemplate: vi
      .fn()
      .mockImplementation(async (id: string, payload: Record<string, unknown>) => {
        calls.applied.push({ id, payload });
        const tpl = templatesStore.find((t) => t.id === id);
        if (!tpl) throw new Error('Not found');
        return {
          template: tpl,
          indicators: [
            {
              id: 'ind_applied_ema',
              schema_version: 1,
              scope_type: payload.scope_type,
              session_id: payload.session_id ?? null,
              symbol: payload.symbol,
              indicator_type: 'ema',
              name: 'EMA 21',
              params: { period: 21, source: 'close' },
              styles: { color: '#38bdf8' },
              visible: true,
              z_order: 0,
              created_at_utc: '2026-06-02T00:00:00Z',
              updated_at_utc: '2026-06-02T00:00:00Z',
            },
          ],
          scale_mode: tpl.config.scale_mode,
          auto_scale: tpl.config.auto_scale,
          invert_scale: tpl.config.invert_scale,
          colors: tpl.config.colors,
          legend: tpl.config.legend,
        };
      }),
  };

  return {
    apiClient: apiClient as unknown as KandelaApiClient,
    calls,
  };
}

describe('Phase 11 Chart Templates UI & Duplicate modal', () => {
  it('saves, renames, sets default, applies, and deletes chart templates cleanly', async () => {
    const initial: ChartTemplateSchema[] = [
      {
        id: 'ctpl_seed',
        schema_version: 1,
        name: 'Clean EMA',
        is_default: false,
        config: {
          scale_mode: 'log',
          auto_scale: false,
          invert_scale: true,
          indicators: [
            {
              indicator_type: 'ema',
              name: 'EMA 21',
              params: { period: 21, source: 'close' },
              styles: { color: '#38bdf8' },
              visible: true,
              z_order: 0,
            },
          ],
          colors: {
            up_color: '#10b981',
            down_color: '#ef4444',
            wick_up_color: '#10b981',
            wick_down_color: '#ef4444',
            border_up_color: '#10b981',
            border_down_color: '#ef4444',
            background_color: null,
            grid_color: null,
          },
          legend: {
            show_ohlc_legend: true,
            show_indicator_legend: false,
            chart_show_trade_lines: true,
            chart_trade_label_mode: 'pips',
            chart_show_trade_markers: true,
            chart_show_pending_markers: true,
            chart_show_total_pnl_chip: false,
          },
        },
        created_at_utc: '2026-06-01T00:00:00Z',
        updated_at_utc: '2026-06-01T00:00:00Z',
      },
    ];

    const { apiClient, calls } = makeExplorerMockClient(initial);
    const onUpdateTrading = vi.fn().mockResolvedValue(undefined);

    render(
      <ChartPage
        apiClient={apiClient}
        displayTimezone="UTC"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="dark"
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
        onUpdateTradingSettings={onUpdateTrading}
      />,
    );

    const templatesBtn = await screen.findByRole('button', { name: 'Chart templates' });
    fireEvent.click(templatesBtn);

    const pop = await screen.findByTestId('chart-templates-popover');
    // Save current appearance as new default template
    const nameInput = within(pop).getByLabelText('Chart template name');
    fireEvent.change(nameInput, { target: { value: 'London Clean' } });
    fireEvent.click(within(pop).getByLabelText(/Set as default for new charts/i));
    fireEvent.click(within(pop).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.created).toHaveLength(1));
    const savedConfig = calls.created[0]?.config as Record<string, unknown>;
    expect(savedConfig).toBeTruthy();
    expect('drawings' in savedConfig).toBe(false);
    expect('trades' in savedConfig).toBe(false);
    expect(Array.isArray(savedConfig.indicators)).toBe(true);

    // Apply seeded template -> swaps indicators & hides indicator legend
    const applySeedBtn = within(pop).getByRole('button', { name: /^Clean EMA/i });
    fireEvent.click(applySeedBtn);
    await waitFor(() => expect(calls.applied).toHaveLength(1));
    expect(calls.applied[0]?.id).toBe('ctpl_seed');
    expect(onUpdateTrading).toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByLabelText('Chart indicator legends')).toBeNull();
    });

    // Rename & set default & delete
    fireEvent.click(within(pop).getByLabelText('Rename template Clean EMA'));
    const renInput = within(pop).getByLabelText('Rename Clean EMA');
    fireEvent.change(renInput, { target: { value: 'EMA Renamed' } });
    fireEvent.click(within(pop).getByLabelText('Confirm rename Clean EMA'));
    await waitFor(() => expect(calls.renamed[0]).toEqual({ id: 'ctpl_seed', name: 'EMA Renamed' }));

    fireEvent.click(within(pop).getByLabelText('Set EMA Renamed as default'));
    await waitFor(() => expect(calls.setDefault).toContain('ctpl_seed'));

    fireEvent.click(within(pop).getByLabelText('Delete template EMA Renamed'));
    await waitFor(() => expect(calls.deleted).toContain('ctpl_seed'));
  });

  it('blocks applying templates in ended read-only session and supports duplicate copy_chart_template', async () => {
    const { apiClient, calls } = makeExplorerMockClient([
      {
        id: 'ctpl_ro',
        schema_version: 1,
        name: 'Read Only Template',
        is_default: false,
        config: {
          scale_mode: 'normal',
          auto_scale: true,
          invert_scale: false,
          indicators: [],
          colors: {
            up_color: null,
            down_color: null,
            wick_up_color: null,
            wick_down_color: null,
            border_up_color: null,
            border_down_color: null,
            background_color: null,
            grid_color: null,
          },
          legend: {
            show_ohlc_legend: true,
            show_indicator_legend: true,
            chart_show_trade_lines: true,
            chart_trade_label_mode: 'both',
            chart_show_trade_markers: true,
            chart_show_pending_markers: false,
            chart_show_total_pnl_chip: false,
          },
        },
        created_at_utc: '2026-06-01T00:00:00Z',
        updated_at_utc: '2026-06-01T00:00:00Z',
      },
    ]);

    const endedSession: SessionRecord = {
      id: 'sess_ended_1',
      name: 'Ended Session',
      strategy_name: 'Breakout',
      notes: '',
      tags: [],
      symbol: 'XAUUSD',
      timeframe_last_used: '1H',
      date_range_start_utc: '2026-06-01T00:00:00Z',
      date_range_end_utc: '2026-06-02T00:00:00Z',
      replay_start_utc: '2026-06-01T00:00:00Z',
      status: 'ended',
      pre_archive_status: null,
      created_at_utc: '2026-06-01T00:00:00Z',
      updated_at_utc: '2026-06-02T00:00:00Z',
      last_opened_at_utc: '2026-06-02T00:00:00Z',
      ended_at_utc: '2026-06-02T00:00:00Z',
      end_reason: 'manual',
      account_config: { starting_balance: '10000.00', currency: 'USD', leverage: 100 },
      cost_config: {},
      risk_config: {},
      challenge_config: {},
      conversion_rates: {},
      schema_version: 1,
      data_version: 1,
    };

    const openRes: SessionOpenResponse = {
      session: endedSession,
      read_only: true,
      warnings: [],
      replay_state: {
        state: {
          replay_id: 'rpl_ro_1',
          symbol: 'XAUUSD',
          cursor_utc: '2026-06-01T12:00:00Z',
          replay_time_utc: '2026-06-01T13:00:00Z',
          viewed_timeframe: '1H',
          native_resolution_at_cursor: '1m',
          speed: 1,
          speed_mode: 'bars_per_sec',
          step_unit: 'native',
          status: 'paused',
          seq: 1,
          data_version: 1,
          range_start_utc: '2026-06-01T00:00:00Z',
          range_end_utc: '2026-06-02T00:00:00Z',
          range_end_close_utc: '2026-06-02T00:01:00Z',
          last_bar: null,
        },
        tail_candle: null,
        available_timeframes: ['1m', '1H'],
      },
      trading_state: {
        runtime_id: 'rt_ro_1',
        replay_id: 'rpl_ro_1',
        symbol: 'XAUUSD',
        symbols: ['XAUUSD'],
        status: 'finished',
        bound_data_version: 1,
        runtime_seq: 1,
        replay_seq: 1,
        cursor_utc: '2026-06-01T12:00:00Z',
        replay_time_utc: '2026-06-01T13:00:00Z',
        account: {
          currency: 'USD',
          balance: '10000.00',
          equity: '10000.00',
          used_margin: '0.00',
          free_margin: '10000.00',
          margin_level: null,
          floating_pnl: '0.00',
          gross_realized_pnl: '0.00',
          net_realized_pnl: '0.00',
          realized_pnl: '0.00',
          commission_total: '0.00',
          swap_total: '0.00',
          spread_cost_total: '0.00',
          slippage_cost_total: '0.00',
          leverage: 100,
          mode: 'hedging',
          label: '',
          ambiguous_fills: 0,
          updated_at_utc: '2026-06-01T12:00:00Z',
          margin_call_active: false,
          risk_locked: false,
          challenge_status: 'disabled',
        },
        open_positions: [],
        pending_orders: [],
        checkpoint_count: 1,
        journal_count: 0,
      },
      chart_state: { timeframe: '1H', scale_mode: 'normal', auto_scale: true, invert_scale: false },
      saved_at_utc: '2026-06-02T00:00:00Z',
      state_version: 1,
    };

    render(
      <ChartPage
        apiClient={apiClient}
        displayTimezone="UTC"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="dark"
        initialSessionOpenData={openRes}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    const templatesBtn = await screen.findByRole('button', { name: 'Chart templates' });
    fireEvent.click(templatesBtn);
    const pop = await screen.findByTestId('chart-templates-popover');
    const roBtn = within(pop).getByRole('button', { name: /^Read Only Template/i });
    expect(roBtn).toBeDisabled();
    fireEvent.click(roBtn);
    expect(calls.applied).toHaveLength(0);

    // DuplicateSessionModal exposes copy_chart_template checked by default
    const onDup = vi.fn().mockResolvedValue(undefined);
    render(
      <DuplicateSessionModal
        session={endedSession}
        displayTimezone="UTC"
        busy={false}
        error={null}
        onConfirm={onDup}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/Copy chart appearance & template/i)).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Create Copy' }));
    await waitFor(() =>
      expect(onDup).toHaveBeenCalledWith(
        expect.objectContaining({ copy_chart_template: true }),
      ),
    );
  });
});
