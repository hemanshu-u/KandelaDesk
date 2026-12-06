import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KandelaApiClient } from '../api/client';
import { OhlcLegend } from '../components/chart/OhlcLegend';
import { WatchlistPanel } from '../components/chart/WatchlistPanel';
import { DataLibraryView } from '../components/data/DataLibraryView';
import { ImportWizardView } from '../components/data/ImportWizardView';
import { SettingsPage } from '../pages/SettingsPage';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

afterEach(() => {
  cleanup();
});

describe('Phase 12 Import Guide and Synthetic SAMPLE_XAUUSD UI', () => {
  it('renders 3-step import guide and one-click Load sample data on empty Data screen and Import Wizard', async () => {
    const loadSampleData = vi.fn().mockResolvedValue({
      status: {
        loaded: true,
        symbol: 'SAMPLE_XAUUSD',
        label: 'Synthetic, not real prices',
        row_count: 86400,
        start_utc: '2025-01-01T23:00:00Z',
        end_utc: '2025-03-31T21:59:00Z',
      },
      summary: {
        symbol: 'SAMPLE_XAUUSD',
        resolutions: ['1m'],
        total_rows: 86400,
        segment_count: 1,
        overall_quality_score: 98,
        has_spread: false,
        has_volume: true,
        is_synthetic: true,
        synthetic_notice: 'Synthetic, not real prices',
        segments: [],
      },
    });
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const client = {
      loadSampleData,
    } as unknown as KandelaApiClient;

    render(
      <DataLibraryView
        apiClient={client}
        bridge={undefined}
        displayTimezone="UTC"
        symbols={[]}
        selectedSymbol={null}
        detail={null}
        loading={false}
        onSelectSymbol={vi.fn()}
        onRefresh={onRefresh}
        onOpenImportWizard={vi.fn()}
        onOpenValidationTab={vi.fn()}
      />,
    );

    const guide = screen.getByTestId('data-empty-import-guide');
    expect(guide).toHaveTextContent(/HistData/i);
    expect(guide).toHaveTextContent(/America\/New_York/i);
    expect(guide).toHaveTextContent(/EST5EDT_EU/i);
    expect(guide).toHaveTextContent(/provider.*terms/i);

    fireEvent.click(screen.getByTestId('load-sample-data-btn'));
    await waitFor(() => expect(loadSampleData).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));

    cleanup();

    render(
      <ImportWizardView
        apiClient={client}
        bridge={undefined}
        displayTimezone="UTC"
        registeredInstruments={[]}
        liveWsEvent={null}
        onImportCompleted={vi.fn()}
        onGoToLibrary={vi.fn()}
      />,
    );
    const wizardGuide = screen.getByTestId('import-wizard-guide');
    expect(wizardGuide).toHaveTextContent(/America\/New_York/i);
    expect(wizardGuide).toHaveTextContent(/EST5EDT_EU/i);
  });

  it('labels SAMPLE_XAUUSD as synthetic, not real prices across Watchlist, Chart Legend, and Settings > Data', async () => {
    render(
      <WatchlistPanel
        open
        items={[
          {
            symbol: 'SAMPLE_XAUUSD',
            display_name: 'Sample Gold vs USD (Synthetic, not real prices)',
            native_resolution: '1m',
            resolutions: ['1m'],
            start_utc: '2025-01-01T23:00:00Z',
            end_utc: '2025-03-31T21:59:00Z',
            total_rows: 86400,
            overall_quality_score: 98,
            last_stored_price: 2710.5,
            last_stored_price_utc: '2025-03-31T21:59:00Z',
            price_source: 'stored_history',
            is_favorite: false,
            is_synthetic: true,
            synthetic_notice: 'Synthetic, not real prices',
            digits: 2,
            asset_class: 'metal',
          },
        ]}
        favorites={[]}
        activeSymbol="SAMPLE_XAUUSD"
        symbolLocked={false}
        displayTimezone="UTC"
        onSelectSymbol={vi.fn()}
        onToggleFavorite={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('watchlist-row-SAMPLE_XAUUSD')).toHaveTextContent(
      /Synthetic, not real prices/i,
    );

    cleanup();

    render(
      <OhlcLegend
        symbol="SAMPLE_XAUUSD"
        timeframe="1H"
        digits={2}
        isSynthetic
        bar={{
          time: 1740000000,
          open: 2700,
          high: 2705,
          low: 2698,
          close: 2703,
          volume: 120,
          spread: null,
          spreadMax: null,
          nativeResolution: '1m',
          partial: false,
          anchorMismatch: false,
        }}
        displayTimezone="UTC"
        anchor={{ tz: 'America/New_York', time: '17:00' }}
        coverage={null}
        symbolRange={null}
      />,
    );
    expect(screen.getByTestId('chart-synthetic-notice')).toHaveTextContent(
      /Synthetic, not real prices/i,
    );

    cleanup();

    let loaded = true;
    const getSampleDataStatus = vi.fn().mockImplementation(async () => ({
      loaded,
      symbol: 'SAMPLE_XAUUSD',
      label: 'Synthetic, not real prices',
      row_count: loaded ? 86400 : 0,
      start_utc: loaded ? '2025-01-01T23:00:00Z' : null,
      end_utc: loaded ? '2025-03-31T21:59:00Z' : null,
    }));
    const removeSampleData = vi.fn().mockImplementation(async () => {
      loaded = false;
      return { removed: true, symbol: 'SAMPLE_XAUUSD', delete_result: null };
    });

    const settingsClient = {
      getSampleDataStatus,
      removeSampleData,
    } as unknown as KandelaApiClient;

    render(
      <SettingsPage
        apiClient={settingsClient}
        uiTheme="dark"
        displayTimezone="UTC"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        tradingSettings={DEFAULT_TRADING_SETTINGS}
        onChangeUiTheme={vi.fn()}
        onChangeDisplayTimezone={vi.fn()}
        onToggleUtc={vi.fn()}
        onChangeDailyAnchor={vi.fn().mockResolvedValue(undefined)}
        onUpdateTradingSettings={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId('settings-sample-status-badge')).toHaveTextContent(/Loaded/i),
    );
    fireEvent.click(screen.getByTestId('settings-remove-sample-btn'));
    await waitFor(() => expect(removeSampleData).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('settings-sample-status-badge')).toHaveTextContent(/Not loaded/i),
    );
  });
});
