# Trading Astra — Chart Workspace Layout Specification

> Added in **Phase 3.2 (UI Layout Pass)**. Defines every layout region, named Phase 4–11 extension slot, responsive breakpoint, persistence boundary, and animation rule so future phases plug into stable containers cleanly.

## 1. Workspace Shell Hierarchy

```text
.app-shell (flex column, height: 100vh)
├── .app-body (flex row, flex: 1, min-height: 0)
│   ├── aside[data-slot="app-rail"]          (52px collapsed / 196px expanded)
│   └── main.main-content-chart (flex column, flex: 1, min-width: 0)
│       ├── div[data-slot="top-toolbar"]    (40px single-row toolbar + "More" overflow)
│       └── .chart-workspace-body (flex row, flex: 1, min-height: 0)
│           ├── aside[data-slot="left-tool-rail"]  (40px vertical drawing/tool rail)
│           ├── .chart-main-column (flex column, flex: 1, min-width: 0)
│           │   ├── .chart-stage (relative, flex: 1, min-height: 240px)
│           │   │   ├── .ohlc-legend-overlay (floating OHLC + clickable "Native <res>" badge)
│           │   │   ├── div[data-slot="buy-sell-overlay"] (Phase 6B quick Sell/Lot/Buy/Total-P&L bar)
│           │   │   ├── ChartPane (Lightweight Charts canvas + scissors cut-line + 240ms wipe)
│           │   │   └── div[data-slot="toast-stack"] (bottom-right non-blocking toasts)
│           │   ├── div[data-slot="replay-bar"]    (36px docked bar, mounted when Replay open/active)
│           │   └── section[data-slot="bottom-dock"] (resizable 150-540px, 250px default; Positions / Orders / History / Account / Objects)
│           └── aside[data-slot="trade-panel"]     (collapsible 280-420px, 320px default; AccountStrip, QuoteBar, OrderTicket, MiniList)
└── footer.status-bar (28px slim bar: Trading Panel toggle, Backend/WS pills, TZ switcher, Anchor, Version)
```

---

## 2. Named Plug-In Slots (`data-slot`)

| Slot Attribute | Component | Owner Phase | Purpose / Contract |
|---|---|---|---|
| `data-slot="app-rail"` | [Sidebar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/Sidebar.tsx) | 0 / 3.2 / 5 / 10 | Primary navigation (`Dashboard` / `Sessions` / `Strategies` / `Results` / `Compare`, `Chart`, `Data`, `Settings`, `System`) + expand/collapse toggle. |
| `data-slot="top-toolbar"` | [ChartToolbar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/ChartToolbar.tsx) | 2 / 3.2 / 8 / 9 / 11 | Single `40px` control strip (`32px` targets): `Watchlist` toggle drawer, Symbol select, pinned timeframes (`1m 5m 15m 30m 1H 4H 1D`) + `"More timeframes"` pin/unpin menu, `Replay` button, Phase 8 `Indicators (Alt+I)` picker trigger with active count badge, Phase 9 `Alerts (Alt+Shift+A)` trigger with rule badge & unread dot, Phase 11 `Templates` (`ChartTemplatesPopover`) save/apply/rename/default/colors/legends menu, `Go to Date` popover (look-ahead-guarded in Replay), `First`/`Latest`/`Reset`, responsive `"More"` overflow menu, and `Chart settings` popover (Scale, Anchor, Display TZ, Theme, Fullscreen). |
| `data-slot="left-tool-rail"` | [LeftToolRail.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/LeftToolRail.tsx) | 3.2 / 6B / 7 | `40px` vertical tool rail: `Cursor`, interactive Phase 7 drawing tools (`Trendline`, `Ray`, `Horizontal Line`, `Vertical Line`, `Rectangle`, `Parallel Channel`, `Fib Retracement`, `Fib Extension`, `Text`, `Arrow`), Phase 6B `Long/Short Position` planning tools, temporary `Measure` ruler, zoom buttons, disabled `Brush` placeholder, and rail toggles (`Magnet` with Ctrl/Cmd invert, `Lock All`, `Hide All`, confirmed `Delete All`). |
| `data-slot="buy-sell-overlay"` | [QuickTradeOverlay.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/trading/QuickTradeOverlay.tsx) | 6B | Top-left chart trading bar (`top: 40px; left: 10px`) displaying live `[SELL bid]`, spread badge, synced `[lot]` step input (`OrderTicket` bidirectional), `[BUY ask]`, and optional Total Floating P&L chip. Hidden in Explorer; disabled with reason tooltip when read-only, locked, stale, or faulted. Canvas `TradingChartOverlayPrimitive` draws draggable Entry/SL/TP & pending order lines, BE/Trailing guides, right-edge stacked tags, offscreen jump arrows, Long/Short Position Planning Tool boxes, and closed/pending trade markers directly in Lightweight Charts' HiDPI canvas. |
| `data-slot="replay-bar"` | [ReplayControlsBar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/replay/ReplayControlsBar.tsx) | 3 / 3.2 | Slim `36px` docked bar directly above `[data-slot="bottom-dock"]`: split `[Select bar v]` menu (`Select bar on chart`, `Select date and time`, `Resume`), inline state pill (`Ready`, `Click a candle`, `Playing`, `Paused`, `Ended`, `Data changed — paused`), transport buttons, speed preset select, `1 bar` / `1 candle` unit toggle, replay open-time clock (`cursor_utc`), native badge, `Jump`, `Follow`, `?` shortcuts, `Exit`. |
| `data-slot="toast-stack"` | [ToastContainer.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/common/ToastContainer.tsx) | 3.2 / 6A / 9 | Non-blocking bottom-right toast stack inside `.chart-stage` (`bottom: 12px; right: 76px; max-width: 296px`), deduplicated by `dedupeKey`, `4.5–7s` auto-dismiss (`0` / sticky for Stop-Out and Challenge result alerts), burst collapsing, manual close + optional action button (`Alerts` log quick-jump on alert popups). |
| `data-slot="bottom-dock"` | [BottomDock.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/BottomDock.tsx) | 6A / 7 / 9 | Resizable (`150–540px`, `250px` default) tabbed panel toggled via `.status-bar` `"Trading Panel"` button, `View all`, or `Shift+D`: interactive `Positions`, `Orders`, virtualized server-paged `History`, `Account`, Phase 7 `Objects` tree (select, rename, Z-reorder, hide/lock, Undo/Redo, Hide/Lock/Delete All, `Trade-hit markers` toggle; virtualized above 60 rows), and Phase 9 `Alerts` tab (`Rules` toggle/edit/delete & `Log` trigger history with `Mark Read` / `Clear Log`, active in both Explorer and Sessions). |
| `data-slot="trade-panel"` | [TradePanel.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/trading/TradePanel.tsx) | 6A | Collapsible and resizable (`280–420px`, `320px` default) right-side trading panel: `AccountStrip` (balances, margin chips, risk lock, challenge progress, ambiguous fills tooltip), `QuoteBar`, `OrderTicket` (Market/Limit/Stop/Stop-Limit, GTC/DAY/GTD, lot presets, Risk Sizing mode, bi-directional SL/TP unit conversion & 1R/2R/3R helpers, Advanced trailing/BE/OCO/tag, 150ms debounced `/preview`, confirmation vs one-click), `OpenPositionsMiniList` (top 5), and `TradingShortcutsPopover` (`?`). Explorer mode displays `"Open or create a session to trade"` with Dashboard link; Read-Only/Stale/Faulted/Locked/Finished sessions disable ticket controls with explicit status banners. |

---

## 3. Non-Colliding Trading Keyboard Shortcuts (Phase 6A)

All configurable in **Settings -> Trading & Execution** with live collision checks against reserved Replay shortcuts (`Space`, `ArrowLeft`, `ArrowRight`, `Shift+ArrowRight`, `ArrowUp`, `ArrowDown`, `Escape`) and suppressed whenever focus is inside an editable field or blocking modal:
- `Shift+B`: Buy order (respects One-Click setting)
- `Shift+S`: Sell order (respects One-Click setting)
- `Shift+L`: Focus Lot field (opens Trade Panel if collapsed)
- `Shift+T`: Toggle Trade Panel
- `Shift+D`: Toggle Bottom Dock
- `Shift+X`: Close selected open position (respects One-Click setting)
- `Ctrl+Shift+X`: Close All open positions (always opens confirmation dialog)

---

## 3. Responsive Breakpoints & Desktop Window Sizing

- **Electron minimum window size** ([main.ts](file:///c:/Users/hp/Desktop/TradingAstra/apps/desktop/src/main.ts)): `minWidth: 1100`, `minHeight: 650`.
- **ChartToolbar `ResizeObserver` collapse** ([ChartToolbar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/ChartToolbar.tsx)):
  - `< 1180px` (`.chart-toolbar-compact`): hides optional `Watchlist` text label, compacts gaps and symbol dropdown (`max-width: 112px`), truncates long active template names (`max-width: 88px`), and moves `First` and `Latest` jump buttons into `"More chart controls"`.
  - `< 1010px`: also moves `Reset View`, `Indicators`, `Alerts`, and `Chart Templates...` into `"More chart controls"` while keeping `ChartTemplatesPopover` mounted cleanly from the overflow menu.
  - `< 840px`: also moves inline `Go to Date` trigger into `"More chart controls"` while preserving `.tb-date-popover` mount anchor outside the conditional button.
- **ReplayControlsBar `ResizeObserver` compaction** ([ReplayControlsBar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/replay/ReplayControlsBar.tsx)):
  - `< 860px` (`.replay-bar-compact`): hides `.rb-label-optional` text next to `Jump` and `Follow` icons and tightens button padding.
  - `< 740px` (`.replay-bar-tight`): hides `.rb-label-select-bar` (`Select bar` text) and `.replay-mode-pill` and compacts `.replay-clock-readout` so replay controls stay single-row (`36px`) even inside a `1100x650` window with `TradePanel` open (`690px` chart stage width).
- **CSS narrow viewport compaction** (`@media (max-width: 960px)` in [global.css](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/styles/global.css)):
  - Hides `.rb-label-optional`, compacts `.status-bar` badge padding, and caps `.tz-select` width at `104px`, preventing wrapping or horizontal scrolling across `1100x650..1920x1080` at `100%`, `125%`, and `150%` DPI scaling.

---

## 4. State Persistence Split

- **`localStorage` (`astra.ui.layout.v1`)** via [layoutPrefs.ts](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/utils/layoutPrefs.ts):
  - `railExpanded: boolean` (default `false`)
  - `bottomDockOpen: boolean` (default `false`), `bottomDockTab: 'positions' | 'orders' | 'history' | 'account'`, `bottomDockHeight: number` (default `250`, range `150–540`)
  - `tradePanelOpen: boolean` (default `true`), `tradePanelWidth: number` (default `320`, range `280–420`)
  - `pinnedTimeframes: Timeframe[]` (default `['1m', '5m', '15m', '30m', '1H', '4H', '1D']`)
  - `columnWidths: Record<string, Record<string, number>>` & `historyVisibleColumns: string[] | null`
- **Backend SQLite (`/api/v1/settings`, `/api/v1/settings/trading` & `/api/v1/settings/chart-prefs/{symbol}`):**
  - Global `ui_theme` (`'dark' | 'light'`), `display_timezone` (`'Asia/Kolkata'` default), `daily_candle_anchor` (`NY 17:00` / custom), `trading` (`one_click_trading=false`, `confirm_order_ticket=true`, `default_lot='0.01'`, default panel/dock visibility, sound alerts off by default + volume, custom non-colliding `hotkeys`), per-symbol `timeframe`, `scale_mode`, `invert_scale`.
- **Phase 5 & 6A Session State:**
  - Wizard non-date/non-symbol convenience defaults cached under `localStorage` (`astra.wizard.defaults.v1`) via [wizardPrefs.ts](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/utils/wizardPrefs.ts); named templates & session chart/ticket state (`timeframe`, `scale_mode`, `auto_scale`, `invert_scale`, `visible_from_sec`, `visible_to_sec`, `ticket_prefs`) persisted in SQLite (`session_templates`, `session_state`) without polluting Explorer `chart_symbol_prefs`.
  - Chart session mode renders `[data-slot="session-header"]` cleanly above `[data-slot="top-toolbar"]`, locks symbol switching while preserving timeframe switches, disables playback & ticket/drawing mutations in `Ended · Read-Only` mode while leaving `Jump` timeline scrubbing, `Measure`, and drawing/dock inspection enabled, and renders `[data-slot="buy-sell-overlay"]` cleanly at top-left in active sessions.
- **Phase 7 Drawing Tools & Selection Toolbar:**
  - `LeftToolRail` tools support click-click/click-drag placement and double-click sticky persistence (`Alt+T/Y/H/V/B/C/F/E/N/A/M`, `Alt+G` Magnet, `Ctrl/Cmd+Z/Y` Undo/Redo, `Ctrl/Cmd+C/V` Copy/Paste, `Delete`/`Backspace`), documented live in `TradingShortcutsPopover`.
  - Selecting a drawing opens `DrawingFloatingToolbar` (color swatch + presets, width, dash, opacity, fill opacity, Ext L/R, Fib levels popover, per-TF visibility, `"Save as default"`, Lock, Hide, Clone, Front/Back, Delete) clear of `[data-slot="buy-sell-overlay"]`.
  - Reference screenshots verified across both themes on real `XAUUSD` data: [phase7-drawings-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase7-drawings-dark.png) and [phase7-drawings-light.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase7-drawings-light.png).
- **Phase 8 Indicators, Settings & Multi-Pane Legends:**
  - Enabled `Indicators` toolbar button (`Alt+I` shortcut, documented in `TradingShortcutsPopover`) opens `IndicatorsModal` exposing the 3 built-in indicators (`Volume`, `EMA`, `RSI`) plus active `"On Chart"` controls (Eye, Settings, Remove).
  - Data-driven `IndicatorSettingsModal` (`Inputs` / `Style` / `Reset Defaults`) renders automatically from backend `params_schema`.
  - Overlay legends stack below `[data-slot="buy-sell-overlay"]` (`top: 84px` in active sessions, `top: 42px` in Explorer), while each visible `'pane'` indicator (`Volume`, `RSI`) renders its header legend dynamically at its measured sub-pane top (`topPx + 6px`) with live crosshair/latest readouts and quick Eye/Settings/Remove actions.
  - Reference screenshots verified across both themes on real `XAUUSD` data: [phase8-indicators-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase8-indicators-dark.png) and [phase8-indicators-light.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase8-indicators-light.png).
- **Phase 9 Alerts, Canvas Tags, Dock Log & Notifications:**
  - Enabled `Alerts` toolbar button (`Alt+Shift+A` shortcut, documented in `TradingShortcutsPopover`) opens `AlertsModal` (`Create / Edit Alert`, `Rules`, `Trigger Log`) supporting Price/Indicator rules, condition types, `once_only`/`once_per_bar`/`once_per_bar_close` cadence, optional expiration, delivery toggles (`popup_toast`, `sound_enabled` + previewable cues, `desktop_notification`), and accent color swatches.
  - Right-click `"Set Alert @ <price>"` in `ChartOrderContextMenu` opens `AlertsModal` prefilled with the clicked chart price and smart `cross_above`/`cross_below` direction for advanced configuration, while hovering the chart crosshair renders a floating right-axis `(+)` quick-add button (`[data-testid="chart-quick-alert-plus"]`) flush beside the price scale that creates a smart price alert in one click with zero prompts; `AlertOverlayPrimitive` renders price alert lines & pills (with an inline 1-click `×` delete button in writable sessions) directly on canvas with vertical drag-to-reprice and double-click edit.
  - `BottomDock` `Alerts` tab and `SettingsPage` Audio/Desktop toggles (`alert_sound_enabled`, `alert_desktop_enabled`) remain usable across Explorer and active sessions, while ended sessions lock mutations with explicit banners.
  - Reference screenshots verified across both themes on real `XAUUSD` data: [phase9-alerts-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase9-alerts-dark.png) and [phase9-alerts-light.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase9-alerts-light.png).

- **Phase 10 Analytics, Results, Journal, Compare & Exports:**
  - `DashboardPage` adds `Sessions` | `Strategies` segmented tabs (displaying per-strategy rollup metrics: sessions count, ended count, trades, win rate, profit factor, net P&L, avg/max DD%, symbols, and `Compare (N)` launch) plus a global `Compare` action; `SessionCard`, running/ended `SessionHeader` `View Results`, and end-of-session confirmation (`End Session & View Results`) open full `SessionResultsView` (replaces the compact summary dialog).
  - `SessionResultsView` presents session header badges (`Live · Rewind-Adjusted` vs `Ended · Read-Only`), `$ Currency` / `% Return` toggle, `Export` dropdown (`Export PDF Report`, `CSV: All Closed Trades`, `CSV: Equity Curve`, `JSON: Full Results`), and 5 tabs: `Overview` (KPI stat cards, Lightweight Charts equity+drawdown curve with clickable trade markers jumping to `Trades`, Long/Short split, MAE/MFE, Canvas2D P&L distribution, rolling win rate/expectancy, Monthly Returns grid / Periodic tables), `Trades` (multi-filter search/result/side/tag/emotion table with journal badges & CSV export), `Breakdowns` (8 Canvas2D breakdown charts), `Journal` (Session Review rating/note/tags + filtered trade journal cards), and `Costs & Execution`.
  - `TradeJournalDrawer` (editable from `PositionsTab`, `HistoryTab`, chart markers, and `SessionResultsView`, and remaining editable on ended read-only sessions) captures Markdown-lite notes, autocomplete tags/setups, emotion, 1–5 star confidence rating, custom `analytics_settings.mistakes_checklist`, and native Electron `captureChartPage` thumbnails.
  - `CompareSessionsView` overlays 2+ selected sessions or all runs of a strategy on a normalized `% Return` Lightweight Charts curve with side-by-side metric comparison and best/worst cell highlights.
  - Reference screenshots verified across themes on real `XAUUSD` data: [phase10-results-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase10-results-dark.png), [phase10-results-light.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase10-results-light.png), [phase10-journal-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase10-journal-dark.png), and [phase10-compare-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase10-compare-dark.png).

- **Phase 11 Chart Templates, Watchlist, Onboarding, Help & 11-Section Settings:**
  - Single-chart appearance templates (`ChartTemplatesPopover`, chart context-menu `Chart template` submenu) persist indicators + inputs/styles, scale mode/auto/invert, candle/chart/grid color overrides, and OHLC/indicator/trade-overlay legend options, applying across any symbol or session without ever reading, modifying, or cloning drawings or trades.
  - Collapsible Explorer `WatchlistPanel` (`chart-watchlist-toggle`) lists imported instruments (`last_stored_price`, date range, `native_resolution`, quality score) with live search filter, favorite pinning (`Star`), click-to-load in Explorer, and explicit read-only lock badge (`symbolLocked`) inside active/ended sessions.
  - First-run `OnboardingTourModal` (9 steps covering Data Library through Results & Journal; skippable & re-launchable from Sidebar Help or Settings) pairs with empty-state hints (`show_empty_state_hints`), `HelpMenuPopover` (`Shortcuts Cheat Sheet` across all 5 hotkey areas with cross-area conflict detection, `About & Licenses`, and `Open Logs Folder`), and an 11-section searchable `SettingsPage` (`General`, `Chart`, `Replay`, `Trading`, `Drawings`, `Indicators`, `Alerts`, `Journal / Analytics`, `Data`, `Shortcuts`, `Advanced`) with per-section `"Reset section to defaults"`.
  - WCAG AA contrast (`>= 4.5:1` across surface/elevated backgrounds) and multi-DPI scaling (`1100x650..1920x1080` at `100/125/150%`) verified visually in both themes: [phase11-workspace-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase11-workspace-dark.png), [phase11-workspace-light.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase11-workspace-light.png), [phase11-settings-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase11-settings-dark.png), [phase11-settings-light.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase11-settings-light.png), and [phase11-tour-and-help-dark.png](file:///c:/Users/hp/Desktop/TradingAstra/docs/ui/phase11-tour-and-help-dark.png).

---

## 5. Animation & Motion Performance Contract

- **Hot path (`replay.tick` / `candleSeries.update` at up to `60–300 bars/s`):** Zero CSS transitions or DOM animations; updates bypass React state where possible and paint strictly inside the HTML5 canvas via Lightweight Charts incremental updates.
- **Confirm wipe transition:** One-shot `240ms` GPU-composited (`transform`, `opacity`) horizontal sweep (`.chart-replay-cut-wipe`) on cut-line click, paired with `180ms` entrance animations on `.replay-bar` and `.toast-card`.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` disables `.sidebar`, `.replay-bar`, `.chart-replay-cut-wipe`, and `.toast-card` animations and transitions.
