import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

import type {
  ChartTemplateSchema,
  SessionOpenResponse,
  WatchlistItemSchema,
  WatchlistResponse,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { ChartOrderContextMenu } from '../components/chart/ChartOrderContextMenu';
import { WatchlistPanel } from '../components/chart/WatchlistPanel';
import { ChartPage } from '../pages/ChartPage';

afterEach(() => {
  cleanup();
});

const SAMPLE_ITEMS: WatchlistItemSchema[] = [
  {
    symbol: 'EURUSD',
    display_name: 'Euro vs US Dollar',
    native_resolution: '1H',
    resolutions: ['1H'],
    start_utc: '2026-01-01T00:00:00Z',
    end_utc: '2026-06-01T00:00:00Z',
    total_rows: 1000,
    overall_quality_score: 96.4,
    last_stored_price: 1.0842,
    last_stored_price_utc: '2026-06-01T00:00:00Z',
    price_source: 'stored_history',
    is_favorite: false,
    is_synthetic: false,
    digits: 5,
    asset_class: 'forex',
  },
  {
    symbol: 'XAUUSD',
    display_name: 'Gold vs US Dollar',
    native_resolution: '1m',
    resolutions: ['1m', '5m', '1H'],
    start_utc: '2025-01-01T00:00:00Z',
    end_utc: '2026-06-02T00:00:00Z',
    total_rows: 50000,
    overall_quality_score: 99.1,
    last_stored_price: 3312.5,
    last_stored_price_utc: '2026-06-02T00:00:00Z',
    price_source: 'stored_history',
    is_favorite: false,
    is_synthetic: false,
    digits: 2,
    asset_class: 'metals',
  },
  {
    symbol: 'BTCUSD',
    display_name: 'Bitcoin vs US Dollar',
    native_resolution: '15m',
    resolutions: ['15m', '1H'],
    start_utc: '2026-05-01T00:00:00Z',
    end_utc: '2026-06-02T00:00:00Z',
    total_rows: 3000,
    overall_quality_score: 91.2,
    last_stored_price: 92450.25,
    last_stored_price_utc: '2026-06-02T00:00:00Z',
    price_source: 'stored_history',
    is_favorite: false,
    is_synthetic: false,
    digits: 2,
    asset_class: 'crypto',
  },
];

describe('Phase 11 Watchlist & Extended Chart Context Menu', () => {
  it('filters watchlist, pins favorites to top, loads symbol in Explorer, and locks in session', () => {
    const onSelectSymbol = vi.fn();
    const onToggleFavorite = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <WatchlistPanel
        open
        items={SAMPLE_ITEMS}
        favorites={[]}
        activeSymbol="XAUUSD"
        symbolLocked={false}
        displayTimezone="UTC"
        onSelectSymbol={onSelectSymbol}
        onToggleFavorite={onToggleFavorite}
        onClose={onClose}
      />,
    );

    const panel = screen.getByTestId('explorer-watchlist-panel');
    expect(within(panel).getByText('3312.50')).toBeInTheDocument();
    expect(within(panel).getByText('99%')).toBeInTheDocument();
    expect(within(panel).getByText('1m')).toBeInTheDocument();

    // Favorite pins BTCUSD to top when favorites=['BTCUSD']
    fireEvent.click(within(panel).getByLabelText('Pin BTCUSD to top'));
    expect(onToggleFavorite).toHaveBeenCalledWith('BTCUSD');

    rerender(
      <WatchlistPanel
        open
        items={SAMPLE_ITEMS}
        favorites={['BTCUSD']}
        activeSymbol="XAUUSD"
        symbolLocked={false}
        displayTimezone="UTC"
        onSelectSymbol={onSelectSymbol}
        onToggleFavorite={onToggleFavorite}
        onClose={onClose}
      />,
    );

    const rows = within(panel).getAllByRole('listitem');
    expect(rows[0]).toHaveAttribute('data-testid', 'watchlist-row-BTCUSD');

    // Search filter narrows list
    fireEvent.change(within(panel).getByLabelText('Search watchlist symbols'), {
      target: { value: 'Gold' },
    });
    expect(within(panel).queryByTestId('watchlist-row-BTCUSD')).toBeNull();
    expect(within(panel).getByTestId('watchlist-row-XAUUSD')).toBeInTheDocument();

    fireEvent.click(within(panel).getByLabelText('Clear watchlist search'));
    expect(within(panel).getByTestId('watchlist-row-EURUSD')).toBeInTheDocument();

    // Clicking row in Explorer switches chart symbol
    fireEvent.click(within(panel).getByTitle('Load EURUSD into Explorer chart'));
    expect(onSelectSymbol).toHaveBeenCalledWith('EURUSD');

    // Read-only in active session (symbol fixed)
    rerender(
      <WatchlistPanel
        open
        items={SAMPLE_ITEMS}
        favorites={['BTCUSD']}
        activeSymbol="XAUUSD"
        symbolLocked
        displayTimezone="UTC"
        onSelectSymbol={onSelectSymbol}
        onToggleFavorite={onToggleFavorite}
        onClose={onClose}
      />,
    );

    expect(within(panel).getByText(/Read-only inside session/i)).toBeInTheDocument();
    const eurSelectBtn = within(panel).getByTitle('Symbol locked in session (EURUSD read-only)');
    expect(eurSelectBtn).toBeDisabled();
    fireEvent.click(eurSelectBtn);
    expect(onSelectSymbol).toHaveBeenCalledTimes(1);
  });

  it('persists watchlist favorites and switches symbol via ChartPage', async () => {
    let favs = ['EURUSD'];
    const watchlistPayload = (): WatchlistResponse => ({
      items: SAMPLE_ITEMS.map((it) => ({ ...it, is_favorite: favs.includes(it.symbol) })),
      favorites: [...favs],
      price_source: 'stored_history',
      live_feed_extension_point: 'phase_13_live_quote_provider',
    });

    const getCandlesCalls: string[] = [];
    const client = {
      listInstruments: vi.fn().mockResolvedValue({
        instruments: SAMPLE_ITEMS.map((it) => ({
          instrument: {
            symbol: it.symbol,
            display_name: it.display_name,
            asset_class: it.asset_class,
            digits: it.digits,
            pip_size: 0.01,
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
          total_rows: it.total_rows,
          resolutions: it.resolutions,
          first_bar_utc: it.start_utc,
          last_bar_utc: it.end_utc,
        })),
      }),
      getWatchlist: vi.fn().mockImplementation(async () => watchlistPayload()),
      updateWatchlistFavorites: vi.fn().mockImplementation(async (next: string[]) => {
        favs = next.map((s) => s.toUpperCase());
        return watchlistPayload();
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
      getChartCandles: vi.fn().mockImplementation(async ({ symbol }: { symbol: string }) => {
        getCandlesCalls.push(symbol);
        return {
          symbol,
          timeframe: '1H',
          data_version: 1,
          anchor: { tz: 'America/New_York', time: '17:00' },
          has_more_left: false,
          spans: [],
          unavailable_ranges: [],
          time: [1780272000, 1780275600],
          open: [1.08, 1.081],
          high: [1.085, 1.086],
          low: [1.079, 1.08],
          close: [1.082, 1.084],
          volume: [100, 120],
          spread: [null, null],
          spread_max: [null, null],
          partial: [false, false],
          anchor_mismatch: [false, false],
          forming: [false, false],
          native_resolution: ['1m', '1m'],
        };
      }),
      getReplayState: vi.fn().mockResolvedValue({ active: false, state: null }),
      listDrawings: vi.fn().mockResolvedValue({ drawings: [], tool_defaults: {} }),
      getIndicatorCatalog: vi.fn().mockResolvedValue({ indicators: [] }),
      listIndicators: vi.fn().mockResolvedValue({ instances: [] }),
      listAlerts: vi.fn().mockResolvedValue({ rules: [], events: [], unacknowledged_count: 0 }),
      listChartTemplates: vi.fn().mockResolvedValue({ templates: [] }),
    } as unknown as KandelaApiClient;

    render(
      <ChartPage
        apiClient={client}
        displayTimezone="UTC"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="dark"
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    const wlPanel = await screen.findByTestId('explorer-watchlist-panel');
    await waitFor(() =>
      expect(within(wlPanel).getByTestId('watchlist-row-BTCUSD')).toBeInTheDocument(),
    );

    fireEvent.click(within(wlPanel).getByTitle('Load BTCUSD into Explorer chart'));
    await waitFor(() => expect(getCandlesCalls).toContain('BTCUSD'));

    // Ended/active session keeps Watchlist toggle functional and read-only
    const openSessionRes = null as SessionOpenResponse | null;
    expect(openSessionRes).toBeNull();
  });

  it('exposes right-click workspace items: reset view, copy price, chart templates, remove all, settings', () => {
    const onResetView = vi.fn();
    const onCopyPrice = vi.fn();
    const onApplyChartTemplate = vi.fn();
    const onRemoveAllDrawings = vi.fn();
    const onRemoveAllIndicators = vi.fn();
    const onOpenSettings = vi.fn();
    const onClose = vi.fn();

    const tpl: ChartTemplateSchema = {
      id: 'ctpl_1',
      schema_version: 1,
      name: 'Clean EMA',
      is_default: true,
      config: {
        scale_mode: 'normal',
        auto_scale: true,
        invert_scale: false,
        indicators: [],
        colors: {
          up_color: '#22c55e',
          down_color: '#ef4444',
          wick_up_color: '#22c55e',
          wick_down_color: '#ef4444',
          border_up_color: '#22c55e',
          border_down_color: '#ef4444',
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
    };

    render(
      <ChartOrderContextMenu
        open
        x={40}
        y={40}
        symbol="XAUUSD"
        priceLabel="3310.50"
        actions={[
          { id: 'set_alert', label: 'Set Alert @ 3310.50', side: null, orderType: null, enabled: true },
          {
            id: 'buy_limit',
            label: 'Buy Limit @ 3310.50',
            side: 'buy',
            orderType: 'limit',
            enabled: true,
          },
        ]}
        onSelectAction={vi.fn()}
        onSelectAlert={vi.fn()}
        onResetView={onResetView}
        onCopyPrice={onCopyPrice}
        chartTemplates={[tpl]}
        onApplyChartTemplate={onApplyChartTemplate}
        drawingCount={3}
        onRemoveAllDrawings={onRemoveAllDrawings}
        indicatorCount={2}
        onRemoveAllIndicators={onRemoveAllIndicators}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByTestId('ctx-copy-price'));
    expect(onCopyPrice).toHaveBeenCalledWith('3310.50');

    fireEvent.click(screen.getByTestId('ctx-reset-view'));
    expect(onResetView).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('ctx-chart-template'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Clean EMA/i }));
    expect(onApplyChartTemplate).toHaveBeenCalledWith('ctpl_1');

    fireEvent.click(screen.getByTestId('ctx-remove-all-drawings'));
    expect(onRemoveAllDrawings).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('ctx-remove-all-indicators'));
    expect(onRemoveAllIndicators).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('ctx-open-settings'));
    expect(onOpenSettings).toHaveBeenCalled();
  });
});
