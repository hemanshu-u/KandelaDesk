# Trading Astra — User Guide

Trading Astra is an offline-first single-chart desktop trading replay, paper execution, charting, and trade journaling workspace built around bar-by-bar simulation with zero future look-ahead.

---

## 1. First Run & Guided Tour

- **Guided Onboarding Tour:** Automatically launches on your first startup and walks through all 9 workflow areas (*Data Library*, *Create a Session*, *Replay Bar*, *Trade Panel*, *On-Chart Trading*, *Drawings & Templates*, *Indicators*, *Alerts*, and *Results & Journal*). You can skip anytime or re-launch later from **Help (?) -> Launch Guided Tour** or **Settings -> General**.
- **Empty-State Hints:** When no market data or sessions exist yet, **Dashboard** and **Chart Watchlist** display quick action prompts pointing straight to **Data Manager**. Toggle empty-state hints anytime in **Settings -> General**.

---

## 2. Importing Market Data (Data Library)

1. Open **Data** from the left navigation rail.
2. Add CSV or Parquet files via **Import Market Data**. Source files are **never modified**; Trading Astra reads them read-only and stores normalized UTC Parquet partitions in its app data folder.
3. Review **Verify Timezone** when broker source offsets or DST switches are uncertain (for example, HistData EST/EDT vs UTC), inspect dual-timezone previews, and check the 10-point **Validation Report** & quality score.

---

## 3. Explorer Workspace, Watchlist & Chart Templates

### Explorer Mode & Watchlist Drawer
- Click **Watchlist** in the top chart toolbar to toggle the **Explorer Watchlist** side panel.
- Each entry shows **Symbol**, **Last Stored Price**, **Stored Date Range**, **Native Resolution** (e.g. `1m`), and **Quality Score**.
- **Search & Pin Favorites:** Filter by symbol/name and click the **Star** icon to pin priority instruments to the top.
- Click any instrument in **Explorer Mode** to load it onto the single workspace chart.
- Inside an active or ended **Session**, the Watchlist displays a **Locked** badge and symbol switching is disabled so session equity and replay history stay tied to one instrument.

### Chart Templates (Appearance Only)
- Open **Templates** from the top chart toolbar or **Right-Click -> Chart template** on the chart canvas.
- A Chart Template stores **only appearance**:
  - Active **Indicators** with their inputs, styles, and visibility
  - **Scale mode** (`Reg` / `Log` / `Pct`), **Auto-scale**, and **Invert** options
  - Optional custom **Candle, Background, and Grid colors**
  - **OHLC Legend**, **Indicator Legends**, and **Trade Overlay / Marker** display toggles
- Save, rename, delete, or star a template as **Default** for new charts & sessions. Applying a template never creates, modifies, or deletes your **drawings** or **trades**.

---

## 4. Creating & Managing Backtest Sessions

1. Open **Dashboard** and click **New Session** (5-step wizard: *Setup*, *Dates*, *Account & Costs*, optional *Risk/Challenge Rules*, *Review*). Frequent non-symbol/non-date setups can be saved as **Session Templates**.
2. Open any active/paused session card to enter the **Session Workspace** (shows **Session Header** with strategy name, progress `%`, Balance, Equity, Save timestamp, and **Session** menu for *View Results*, *End Session*, or *Back to Dashboard*).
3. **Ended Sessions** switch strictly to **Read-Only** mode: you can still inspect drawings/objects, scrub historical bars via Jump/Select bar, review **Results**, and edit **Journal** annotations & screenshots, while new orders and timeline mutations are blocked.
4. **Duplicate Session** lets you clone configuration into a clean new run, with checkboxes to optionally include **Drawings**, **Indicators**, **Alerts**, **Chart Template**, and **Journal / Screenshots**.

---

## 5. Bar-by-Bar Replay Controls

- Open the docked **36 px Replay Bar** using **Replay** in the top toolbar (already active in sessions).
- Choose **Select bar** (scissors tool to cut directly on the chart with `Click` -> animated wipe) or click the chevron next to **Select bar** -> **Select date and time** or **Resume**.
- Control stepping:
  - Play / Pause (`Space`), Step Back (`ArrowLeft`), Step Forward (`ArrowRight`), Jump to Next Day Open (`Shift+ArrowRight`), Speed Up / Slow Down (`ArrowUp` / `ArrowDown`).
  - Switch step unit between **`1 bar`** (native 1m step) and **`1 candle`** (currently viewed chart timeframe).
  - Toggle **Follow** to keep the right edge tracking new bars or disable Follow to freely inspect older bars while replay plays.
  - All candle queries, indicators, and alerts strictly respect the active replay cursor (`cursor_utc`) with **zero look-ahead**.

---

## 6. Paper Trading & On-Chart Execution

- **Trade Panel (Right Sidebar, `Shift+T`):** Displays live Balance, Equity, Free Margin, Margin Level, Spread, Bid/Ask `QuoteBar`, **Order Ticket** (`Market`, `Limit`, `Stop`, `Stop-Limit` + `GTC`/`DAY`/`GTD`), **Risk Mode** (`Account %` or `Money Risk` auto-sized against Stop Loss), bi-directional **SL/TP Pips <-> Price <-> Money** conversion, `1R`/`2R`/`3R` presets, **Trailing Stop**, **Break-Even**, **OCO**, and live margin/commission **Preview**.
- **On-Chart Trading:**
  - Use the top-left **Quick Sell / Lot / Buy** bar for fast execution (one-click mode optional in Settings; confirmation dialog enabled by default).
  - Drag **Entry**, **SL**, **TP**, or **Pending Order** lines vertically on the canvas with live backend validation (press `Esc` or drag outside the chart to cancel).
  - **Right-click** any chart price level to place Limit/Stop orders, **Set Alert @ Price**, copy price, toggle overlays, apply Chart Templates, or remove all drawings/indicators.
  - Use **Long Position** / **Short Position** tools on the left drawing rail to size and convert planned R:R setups directly into orders.
- **Bottom Dock (`Shift+D`):** Inspect **Positions**, **Orders**, virtualized full **History**, **Account** summary, **Objects** drawing manager, and **Alerts** rules/trigger log.

---

## 7. Drawings, Indicators & Alerts

- **Drawings (Left Tool Rail):** Place `Trendline`, `Ray`, `Horizontal Line`, `Vertical Line`, `Rectangle`, `Parallel Channel`, `Fib Retracement`, `Fib Extension`, `Text`, `Arrow`, and temporary `Measure` ruler. Double-click any tool for sticky mode; toggle **Magnet** (`Alt+G` or hold `Ctrl`/`Cmd` to invert snapping); star favorite tools to keep a compact floating favorites strip on the chart; customize styles and click **Save as default** in the floating selection bar. Drawings use UTC `(time_utc, price)` anchors and persist independently of replay rewinds.
- **Indicators (`Alt+I`):** Open **Indicators** to add `Volume`, `EMA`, or `RSI` overlays and sub-panes. Adjust parameters and colors dynamically from **Settings** beside each legend item (`O(1)` incremental updates keep `60 bars/s` replay smooth).
- **Alerts (`Alt+Shift+A` or Right-Click / Crosshair `+`):** Trigger alerts on OHLC/derived price crosses or indicator crossovers with `once_only`, `once_per_bar`, or `once_per_bar_close` cadence, popup toasts, Web Audio tones, and desktop notifications. Rewinding re-prunes future triggers and re-arms `once_only` rules deterministically.

---

## 8. Analytics, Journal & Exports

- Click **View Results** from Dashboard, `SessionHeader`, or end-of-session confirmation to open full analytics across **Overview**, **Trades**, **Breakdowns** (8 timezone-aware & UTC session dimensions), **Journal**, and **Costs & Execution**, with `$` / `%` toggle and full formulas documented in [METRICS.md](file:///c:/Users/hp/Desktop/TradingAstra/docs/METRICS.md).
- Open **Journal Drawer** on any closed or open trade to record setups, emotion, 1–5 star rating, Markdown notes, mistake tags, and one-click chart **Screenshots**. Journal annotations remain editable even after ending a session.
- **Compare:** Select 2+ sessions (or click **Compare** from **Dashboard -> Strategies**) for normalized `% Return` curves and side-by-side metrics.
- **Exports:** Export **PDF Report** (light printable vector layout with inline charts & thumbnails), **CSV All Trades**, **CSV Equity Curve**, or **JSON Results** directly from Results -> **Export** (plus an automatic copy in `%APPDATA%\TradingAstra\exports\`).

---

## 9. Settings, Help & Shortcuts Reference

Open **Settings** from the left rail to filter all **11 sections** by keyword (`General`, `Chart`, `Replay`, `Trading`, `Drawings`, `Indicators`, `Alerts`, `Journal / Analytics`, `Data`, `Shortcuts`, `Advanced`) or click **Reset section to defaults** on any card.

### Complete Keyboard Shortcuts (Cross-Area Conflict Checked)

| Area | Shortcut | Action | Configurable |
|---|---|---|---|
| **Replay** | `Space` | Play / Pause replay | Fixed |
| **Replay** | `ArrowLeft` / `ArrowRight` | Step Back / Step Forward 1 unit | Fixed |
| **Replay** | `Shift+ArrowRight` | Jump to Next Trading Day Open | Fixed |
| **Replay** | `ArrowUp` / `ArrowDown` | Increase / Decrease replay speed | Fixed |
| **Replay** | `Alt+R` | Reset chart zoom & fit price scale | Fixed |
| **Replay** | `Escape` | Cancel bar pick / line drag / modal | Fixed |
| **Trading** | `Shift+B` / `Shift+S` | Place Buy / Sell market order (default) | Yes |
| **Trading** | `Shift+L` | Focus Trade Panel Lot field | Yes |
| **Trading** | `Shift+T` / `Shift+D` | Toggle Trade Panel / Bottom Dock | Yes |
| **Trading** | `Shift+X` / `Ctrl+Shift+X` | Close Selected / Close All (confirm) | Yes |
| **Drawings** | `Alt+T` / `Alt+Y` | Trendline / Ray | Fixed |
| **Drawings** | `Alt+H` / `Alt+V` | Horizontal / Vertical Line | Fixed |
| **Drawings** | `Alt+B` / `Alt+C` | Rectangle / Parallel Channel | Fixed |
| **Drawings** | `Alt+F` / `Alt+E` | Fib Retracement / Fib Extension | Fixed |
| **Drawings** | `Alt+N` / `Alt+A` / `Alt+M` | Text / Arrow / Measure Ruler | Fixed |
| **Drawings** | `Alt+G` | Toggle Magnet (`Ctrl/Cmd` inverts temporarily) | Fixed |
| **Drawings** | `Ctrl+Z` / `Ctrl+Y` | Undo / Redo drawing edit | Fixed |
| **Drawings** | `Ctrl+C` / `Ctrl+V` / `Delete` | Copy / Paste / Delete selected drawing(s) | Fixed |
| **Indicators** | `Alt+I` | Open Indicators picker | Fixed |
| **Alerts** | `Alt+Shift+A` | Open Alerts dialog | Fixed |

View live conflict status anytime under **Help (?) -> Shortcuts Cheat Sheet** or **Settings -> Shortcuts**.

---

## 10. Troubleshooting & Logs

- **Open Logs:** Click the **Folder** icon in the bottom-left sidebar or **Help (?) -> Open Logs Folder** to inspect rotating Electron and Python sidecar logs.
- **Automatic Backend Recovery:** If the local Python sidecar unexpectedly exits while a session is open, Trading Astra automatically shows a reconnecting banner, restarts the backend process cleanly, and resumes your open session and state without data loss.
- **Scale & Display Options:** Switch **Dark / Light Theme**, **Display Timezone** (`IST`, `UTC`, or any IANA zone), and **Daily Candle Anchor** (`NY 17:00`, `UTC 00:00`, `IST 00:00`, or custom) via Chart Settings or **Settings -> General**.
