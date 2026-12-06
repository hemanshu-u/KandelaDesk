import {
  Activity,
  BarChart3,
  Bell,
  CandlestickChart,
  Database,
  History,
  PenTool,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { NavPage } from '../Sidebar';

export interface TourStepSpec {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  tip: string;
  navTarget: NavPage;
  ctaLabel: string;
  icon: typeof Database;
}

export const ONBOARDING_TOUR_STEPS: readonly TourStepSpec[] = [
  {
    id: 'data_library',
    title: '1. Data Library',
    subtitle: 'Import & inspect your own historical market data',
    description:
      'Add CSV or Parquet files in Data Manager without altering source files. Trading Astra verifies UTC alignment, checks resolution seams, and quarantines malformed rows.',
    tip: 'Use Verify Timezone whenever source broker offsets or DST transitions are uncertain.',
    navTarget: 'data',
    ctaLabel: 'Open Data Manager',
    icon: Database,
  },
  {
    id: 'create_session',
    title: '2. Create a Session',
    subtitle: 'Configure symbol, date window & account simulation',
    description:
      'From Dashboard, launch the Session Wizard to choose an imported instrument, historical start/end dates, starting capital, leverage, spread, commission, and optional prop risk rules.',
    tip: 'Save frequent setups as Session Templates to spin up new runs in one click.',
    navTarget: 'dashboard',
    ctaLabel: 'Open Dashboard',
    icon: Sparkles,
  },
  {
    id: 'replay_bar',
    title: '3. Replay Bar',
    subtitle: 'Play, pause, step & rewind bar-by-bar with zero lookahead',
    description:
      'Control playback speed (bars/s or s/bar), step forward/back across native bars, advance to next session open, or rewind cleanly to test alternative decisions.',
    tip: 'Keyboard shortcuts: Space to Play/Pause, ArrowLeft / ArrowRight to step, Up/Down for speed.',
    navTarget: 'chart',
    ctaLabel: 'Open Chart',
    icon: History,
  },
  {
    id: 'trade_panel',
    title: '4. Trade Panel',
    subtitle: 'Exact Decimal risk sizing & Market/Pending order tickets',
    description:
      'Enter lot size directly or size automatically by Account % or Money Risk using your Stop Loss price. Preview margin, cost, and risk/reward before submitting.',
    tip: 'Shift+B / Shift+S trigger quick execution; Shift+L focuses the lot input immediately.',
    navTarget: 'chart',
    ctaLabel: 'Open Chart',
    icon: TrendingUp,
  },
  {
    id: 'on_chart_trading',
    title: '5. On-Chart Trading',
    subtitle: 'Direct brackets, Quick Buy/Sell & Right-Click Orders',
    description:
      'Drag Entry, Stop Loss, and Take Profit handles directly on the price canvas, right-click any price level to place Limit/Stop orders or alerts, or plan setups with Long/Short tools.',
    tip: 'Press Esc at any moment while dragging an order bracket to cancel safely.',
    navTarget: 'chart',
    ctaLabel: 'Open Chart',
    icon: CandlestickChart,
  },
  {
    id: 'drawings',
    title: '6. Drawings & Templates',
    subtitle: 'Annotate zones cleanly and star favorite tools',
    description:
      'Use trendlines, rays, rectangles, channels, Fibonacci tools, arrows, text notes, and templates. Pin your favorite tools via Star so a compact floating toolbar stays on chart.',
    tip: 'Hold Ctrl/Cmd while drawing to temporarily invert Magnet OHLC snapping.',
    navTarget: 'chart',
    ctaLabel: 'Open Chart',
    icon: PenTool,
  },
  {
    id: 'indicators',
    title: '7. Indicators',
    subtitle: 'Real-time overlays and stacked oscillator sub-panes',
    description:
      'Add EMA, SMA, Bollinger Bands, VWAP, RSI, MACD, ATR, Volume, and more (`Alt+I`). Save whole chart looks (scales, colors, indicators, legends) cleanly as Chart Templates.',
    tip: 'Chart Templates store appearance only and can apply across any instrument or session.',
    navTarget: 'chart',
    ctaLabel: 'Open Chart',
    icon: Activity,
  },
  {
    id: 'alerts',
    title: '8. Alerts',
    subtitle: 'Price & indicator conditions synchronized with Replay',
    description:
      'Create price cross or indicator crossover alerts (`Alt+Shift+A`) from the toolbar or right-click menu, drag price alert lines directly on the chart, and inspect triggered events in Bottom Dock.',
    tip: 'Configure sound chimes and OS desktop notifications under Settings -> Alerts.',
    navTarget: 'chart',
    ctaLabel: 'Open Chart',
    icon: Bell,
  },
  {
    id: 'results',
    title: '9. Results & Journal',
    subtitle: 'Analyze equity curve, compare runs & journal trades',
    description:
      'Inspect session metrics (Profit Factor, Max Drawdown, Expectancy, R-Multiples, Session Windows), attach chart screenshots & mistake tags per trade, and export PDF/CSV/JSON reports.',
    tip: 'Use Help anytime from the bottom-left sidebar to re-open this tour or view the Shortcuts Cheat Sheet.',
    navTarget: 'dashboard',
    ctaLabel: 'View Sessions',
    icon: BarChart3,
  },
];
