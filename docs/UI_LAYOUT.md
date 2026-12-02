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
│           │   │   ├── div[data-slot="buy-sell-overlay"] (reserved Phase 6B overlay hook)
│           │   │   ├── ChartPane (Lightweight Charts canvas + scissors cut-line + 240ms wipe)
│           │   │   └── div[data-slot="toast-stack"] (bottom-right non-blocking toasts)
│           │   ├── div[data-slot="replay-bar"]    (36px docked bar, mounted when Replay open/active)
│           │   └── section[data-slot="bottom-dock"] (resizable 150-540px, 250px default; Positions / Orders / History / Account)
│           └── aside[data-slot="trade-panel"]     (collapsible 280-420px, 320px default; AccountStrip, QuoteBar, OrderTicket, MiniList)
└── footer.status-bar (28px slim bar: Trading Panel toggle, Backend/WS pills, TZ switcher, Anchor, Version)
```

---

## 2. Named Plug-In Slots (`data-slot`)

| Slot Attribute | Component | Owner Phase | Purpose / Contract |
|---|---|---|---|
| `data-slot="app-rail"` | [Sidebar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/Sidebar.tsx) | 0 / 3.2 | Primary navigation (`Chart`, `Data`, `Settings`, `System`, `Dashboard` Phase 5 placeholder) + expand/collapse toggle. |
| `data-slot="top-toolbar"` | [ChartToolbar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/ChartToolbar.tsx) | 2 / 3.2 | Single `40px` control strip (`32px` targets): Symbol select, pinned timeframes (`1m 5m 15m 30m 1H 4H 1D`) + `"More timeframes"` pin/unpin menu, `Replay` button, disabled `Indicators` (Phase 8) & `Alerts` (Phase 9), `Go to Date` popover (look-ahead-guarded in Replay), `First`/`Latest`/`Reset`, responsive `"More"` overflow menu, and `Chart settings` popover (Scale, Anchor, Display TZ, Theme, Fullscreen). |
| `data-slot="left-tool-rail"` | [LeftToolRail.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/LeftToolRail.tsx) | 3.2 / 7 | `40px` vertical tool rail: active Crosshair cursor + clearly disabled drawing (`PenTool`, `Shapes`), measure/zoom (`Ruler`, `ZoomIn`), and modifier (`Magnet`, `Lock`, `EyeOff`) placeholders (`title="Drawing tools arrive in Phase 7"`). |
| `data-slot="buy-sell-overlay"` | [QuickTradeOverlay.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/trading/QuickTradeOverlay.tsx) | 6B | Top-left chart trading bar (`top: 40px; left: 10px`) displaying live `[SELL bid]`, spread badge, synced `[lot]` step input (`OrderTicket` bidirectional), `[BUY ask]`, and optional Total Floating P&L chip. Hidden in Explorer; disabled with reason tooltip when read-only, locked, stale, or faulted. Canvas `TradingChartOverlayPrimitive` draws draggable Entry/SL/TP & pending order lines, BE/Trailing guides, right-edge stacked tags, offscreen jump arrows, Long/Short Position Planning Tool boxes, and closed/pending trade markers directly in Lightweight Charts' HiDPI canvas. |
| `data-slot="replay-bar"` | [ReplayControlsBar.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/replay/ReplayControlsBar.tsx) | 3 / 3.2 | Slim `36px` docked bar directly above `[data-slot="bottom-dock"]`: split `[Select bar v]` menu (`Select bar on chart`, `Select date and time`, `Resume`), inline state pill (`Ready`, `Click a candle`, `Playing`, `Paused`, `Ended`, `Data changed — paused`), transport buttons, speed preset select, `1 bar` / `1 candle` unit toggle, replay open-time clock (`cursor_utc`), native badge, `Jump`, `Follow`, `?` shortcuts, `Exit`. |
| `data-slot="toast-stack"` | [ToastContainer.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/common/ToastContainer.tsx) | 3.2 / 6A | Non-blocking bottom-right toast stack inside `.chart-stage` (`bottom: 34px; right: 76px; max-width: 360px`), max 3 visible cards, deduplicated by `dedupeKey`, `4.5–5.5s` auto-dismiss (`0` / sticky for Stop-Out and Challenge result alerts), burst collapsing (`"N trades closed"`), manual close + optional action button. |
| `data-slot="bottom-dock"` | [BottomDock.tsx](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/BottomDock.tsx) | 6A | Resizable (`150–540px`, `250px` default) tabbed panel toggled via `.status-bar` `"Trading Panel"` button, `View all`, or `Shift+D`: interactive `Positions`, `Orders`, virtualized server-paged `History` (with filters, sort, column chooser, totals row, CSV export), and `Account` (full snapshot, Margin/Risk/Challenge progress, filtered trading events). |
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
  - `< 940px`: moves `First` and `Latest` jump buttons into `"More chart controls"`.
  - `< 860px`: also moves `Reset View`, `Indicators`, and `Alerts` into `"More chart controls"`.
  - `< 760px`: also moves inline `Go to Date` trigger into `"More chart controls"` while preserving `.tb-date-popover` mount anchor outside the conditional button so `"Go to Date..."` in the overflow menu still opens cleanly.
- **CSS narrow viewport compaction** (`@media (max-width: 960px)` in [global.css](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/styles/global.css)):
  - Hides `.rb-label-optional` text next to `Jump` and `Follow` icons on `.replay-bar`.
  - Compacts `.status-bar` badge padding and caps `.tz-select` width at `104px`, preventing wrapping or horizontal scrolling down to `853x480` (`1280x720` at Windows `150%` DPI scaling).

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
  - Chart session mode renders `[data-slot="session-header"]` cleanly above `[data-slot="top-toolbar"]`, locks symbol switching while preserving timeframe switches, disables playback & ticket mutations in `Ended · Read-Only` mode while leaving `Jump` timeline scrubbing and dock inspection enabled, and leaves `[data-slot="buy-sell-overlay"]` cleanly reserved for Phase 6B.

---

## 5. Animation & Motion Performance Contract

- **Hot path (`replay.tick` / `candleSeries.update` at up to `60–300 bars/s`):** Zero CSS transitions or DOM animations; updates bypass React state where possible and paint strictly inside the HTML5 canvas via Lightweight Charts incremental updates.
- **Confirm wipe transition:** One-shot `240ms` GPU-composited (`transform`, `opacity`) horizontal sweep (`.chart-replay-cut-wipe`) on cut-line click, paired with `180ms` entrance animations on `.replay-bar` and `.toast-card`.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` disables `.sidebar`, `.replay-bar`, `.chart-replay-cut-wipe`, and `.toast-card` animations and transitions.
