import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import { AUTHOR_NAME, BRAND_REPO_URL } from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import {
  AboutLicensesModal,
  HelpMenuPopover,
  ShortcutsCheatSheetModal,
} from '../components/help/HelpModals';
import { OnboardingTourModal } from '../components/help/OnboardingTourModal';
import { ONBOARDING_TOUR_STEPS } from '../components/help/tourSteps';
import { DashboardPage } from '../pages/DashboardPage';
import { ChartPage } from '../pages/ChartPage';
import { DEFAULT_TRADING_SETTINGS } from '../trading/tradingStore';

afterEach(() => {
  cleanup();
});

describe('Phase 11 Onboarding Tour, Empty-State Hints, Help Menu & Shortcuts Cheat Sheet', () => {
  it('walks through all 9 guided tour steps and supports Skip & Finish', () => {
    const onComplete = vi.fn();
    const onSkip = vi.fn();
    const onNavigate = vi.fn();

    render(
      <OnboardingTourModal
        open
        onComplete={onComplete}
        onSkip={onSkip}
        onNavigate={onNavigate}
      />,
    );

    expect(ONBOARDING_TOUR_STEPS).toHaveLength(9);
    expect(screen.getByText('1. Data Library')).toBeInTheDocument();

    for (let i = 1; i < 9; i += 1) {
      fireEvent.click(screen.getByTestId('tour-next-btn'));
      expect(screen.getByText(ONBOARDING_TOUR_STEPS[i]?.title ?? '')).toBeInTheDocument();
    }

    fireEvent.click(screen.getByTestId('tour-finish-btn'));
    expect(onComplete).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('tour-skip-btn'));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('opens Help menu items, renders About & licenses, and surfaces cross-area hotkey conflicts', () => {
    const onOpenShortcuts = vi.fn();
    const onLaunchTour = vi.fn();
    const onOpenAbout = vi.fn();
    const onCheckUpdates = vi.fn();
    const onOpenLogs = vi.fn();

    render(
      <HelpMenuPopover
        open
        onOpenShortcuts={onOpenShortcuts}
        onLaunchTour={onLaunchTour}
        onOpenAbout={onOpenAbout}
        onCheckUpdates={onCheckUpdates}
        onOpenLogs={onOpenLogs}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('help-item-shortcuts'));
    expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('help-item-tour'));
    expect(onLaunchTour).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('help-item-about'));
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('help-item-updates'));
    expect(onCheckUpdates).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('help-item-logs'));
    expect(onOpenLogs).toHaveBeenCalledTimes(1);

    cleanup();

    // Shortcuts Cheat Sheet shows all 5 areas & zero conflict when defaults used
    const { rerender } = render(
      <ShortcutsCheatSheetModal
        open
        tradingHotkeys={DEFAULT_TRADING_SETTINGS.hotkeys}
        onOpenShortcutSettings={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('cheat-sheet-no-conflicts')).toBeInTheDocument();
    expect(screen.getByTestId('cheat-area-replay')).toBeInTheDocument();
    expect(screen.getByTestId('cheat-area-trading')).toBeInTheDocument();
    expect(screen.getByTestId('cheat-area-drawings')).toBeInTheDocument();
    expect(screen.getByTestId('cheat-area-indicators')).toBeInTheDocument();
    expect(screen.getByTestId('cheat-area-alerts')).toBeInTheDocument();

    // Conflict across areas detected cleanly
    rerender(
      <ShortcutsCheatSheetModal
        open
        tradingHotkeys={{ ...DEFAULT_TRADING_SETTINGS.hotkeys, buy: 'Alt+T' }}
        onOpenShortcutSettings={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('cheat-sheet-conflicts')).toHaveTextContent(/Alt\+T/i);

    cleanup();

    const onOpenExternal = vi.fn();
    const onOpenDoc = vi.fn();
    render(
      <AboutLicensesModal
        open
        appVersion="0.1.0"
        backendVersion="0.1.0"
        onOpenExternalUrl={onOpenExternal}
        onOpenBundledDoc={onOpenDoc}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('about-licenses-modal')).toHaveTextContent(/KandelaDesk/i);
    expect(screen.getByTestId('about-licenses-modal')).toHaveTextContent(
      /KandelaDesk - Offline Bar Replay & Backtesting Workstation/i,
    );
    expect(screen.getByTestId('about-author-line')).toHaveTextContent(AUTHOR_NAME);
    expect(screen.getByTestId('about-author-line')).toHaveTextContent(/Copyright \(C\) 2026/i);
    expect(screen.getByTestId('about-license-line')).toHaveTextContent(/GPL-3\.0-or-later/i);
    expect(screen.getByTestId('about-repo-url')).toHaveTextContent(BRAND_REPO_URL);
    fireEvent.click(screen.getByTestId('about-open-license-btn'));
    expect(onOpenDoc).toHaveBeenCalledWith('LICENSE');
    fireEvent.click(screen.getByTestId('about-open-third-party-btn'));
    expect(onOpenDoc).toHaveBeenCalledWith('THIRD_PARTY_LICENSES.md');
    fireEvent.click(screen.getByTestId('about-open-repo-btn'));
    expect(onOpenExternal).toHaveBeenCalledWith(BRAND_REPO_URL);
    expect(screen.getByTestId('about-licenses-modal')).toHaveTextContent(/Lightweight Charts/i);
    expect(screen.getByTestId('about-licenses-modal')).toHaveTextContent(/decimal\.js/i);
    expect(screen.getByTestId('about-licenses-modal')).toHaveTextContent(/DuckDB/i);
  });

  it('displays helpful empty-state hints on ChartPage and DashboardPage when no data/sessions exist', async () => {
    const onOpenData = vi.fn();
    const onLaunchTour = vi.fn();

    const emptyClient = {
      listInstruments: vi.fn().mockResolvedValue({ instruments: [] }),
      getWatchlist: vi.fn().mockResolvedValue({
        items: [],
        favorites: [],
        price_source: 'stored_history',
        live_feed_extension_point: 'phase_13_live_quote_provider',
      }),
      listChartTemplates: vi.fn().mockResolvedValue({ templates: [] }),
      getReplayState: vi.fn().mockResolvedValue({ active: false, state: null }),
      listDrawings: vi.fn().mockResolvedValue({ drawings: [], tool_defaults: {} }),
      getIndicatorCatalog: vi.fn().mockResolvedValue({ indicators: [] }),
      listIndicators: vi.fn().mockResolvedValue({ instances: [] }),
      listAlerts: vi.fn().mockResolvedValue({ rules: [], events: [], unacknowledged_count: 0 }),
      listSessions: vi.fn().mockResolvedValue({
        sessions: [],
        total: 0,
        stats: {
          total_sessions: 0,
          active_sessions: 0,
          paused_sessions: 0,
          draft_sessions: 0,
          ended_sessions: 0,
          total_net_pnl: '0.00',
          best_strategy: null,
          best_strategy_net_pnl: null,
        },
        strategies: [],
      }),
    } as unknown as KandelaApiClient;

    render(
      <ChartPage
        apiClient={emptyClient}
        displayTimezone="UTC"
        dailyCandleAnchor={{ tz: 'America/New_York', time: '17:00' }}
        uiTheme="dark"
        showEmptyStateHints
        onOpenData={onOpenData}
        onLaunchTour={onLaunchTour}
        onChangeAnchor={vi.fn().mockResolvedValue(undefined)}
        onToggleTheme={vi.fn()}
      />,
    );

    const hintCard = await screen.findByTestId('chart-no-data-hint');
    expect(hintCard).toHaveTextContent(/No historical instruments are imported yet/i);
    fireEvent.click(screen.getByRole('button', { name: 'Open Data Library' }));
    expect(onOpenData).toHaveBeenCalledTimes(1);

    cleanup();

    render(
      <DashboardPage
        apiClient={emptyClient}
        displayTimezone="UTC"
        activeSessionId={null}
        showEmptyStateHints
        onSessionOpened={vi.fn()}
        onResumeActiveChart={vi.fn()}
        onGoToData={onOpenData}
        onLaunchTour={onLaunchTour}
        onNotify={vi.fn()}
      />,
    );

    const hero = await screen.findByTestId('dashboard-empty-hero');
    expect(hero).toHaveTextContent(/1\. Import Historical Data/i);
    fireEvent.click(screen.getByRole('button', { name: 'Launch Guided Tour' }));
    await waitFor(() => expect(onLaunchTour).toHaveBeenCalledTimes(1));
  });
});
