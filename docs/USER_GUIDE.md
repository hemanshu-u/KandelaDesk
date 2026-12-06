# KandelaDesk — User Guide

KandelaDesk is an offline-first single-chart desktop trading replay, paper execution, charting, and trade journaling workspace built around bar-by-bar simulation with zero future look-ahead.

---

## 1. First Run & Guided Tour

- **Guided Onboarding Tour:** Automatically launches on your first startup and walks through all 9 workflow areas (*Data Library*, *Create a Session*, *Replay Bar*, *Trade Panel*, *On-Chart Trading*, *Drawings & Templates*, *Indicators*, *Alerts*, and *Results & Journal*). You can skip anytime or re-launch later from **Help (?) -> Launch Guided Tour** or **Settings -> General**.
- **Empty-State Hints:** When no market data or sessions exist yet, **Dashboard** and **Chart Watchlist** display quick action prompts pointing straight to **Data Manager**. Toggle empty-state hints anytime in **Settings -> General**.

---

## 2. Importing Market Data, 3-Step Guide & Synthetic Sample

- **3-Step In-App Import Guide:** Displayed automatically on the empty **Data** screen and inside **Import Wizard Help**:
  1. Download free 1-minute historical CSV bars from providers such as HistData (personal use) or export historical bars directly from your broker / MetaTrader 5. **You download external data yourself and remain responsible for complying with your data provider's terms.**
  2. Use **Import Market Data** to inspect columns, normalize timestamps, run the 10-check quality validator, and convert bars into local UTC Parquet partitions (source files are read-only and never altered).
  3. **Timezone Verification Tip:** In our checks, HistData `XAUUSD` CSVs used **`America/New_York`** for `2016–2018` and **`EST5EDT_EU`** for `2019–2026`. Both presets are built into the Import Wizard, and the month-by-month **Timezone Verifier** confirms DST alignment cleanly.
- **Deterministic Synthetic Sample (`SAMPLE_XAUUSD`):** Click **"Load sample data"** on the empty **Data** screen (or **Settings -> Data**) to generate ~3 months (`Jan–Mar 2025`, >80,000 bars) of deterministic, seeded synthetic 1m bars with zero external files. Everywhere `SAMPLE_XAUUSD` appears (Watchlist, Chart Legend, Session Cards, New Session Wizard, and Session Results), it is explicitly labeled **"Synthetic, not real prices"**. Remove it cleanly anytime from **Settings -> Data -> Remove Sample Data**; KandelaDesk works normally even with zero data loaded.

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

- Click **View Results** from Dashboard, `SessionHeader`, or end-of-session confirmation to open full analytics across **Overview**, **Trades**, **Breakdowns** (8 timezone-aware & UTC session dimensions), **Journal**, and **Costs & Execution**, with `$` / `%` toggle and full formulas documented in [METRICS.md](METRICS.md).
- Open **Journal Drawer** on any closed or open trade to record setups, emotion, 1–5 star rating, Markdown notes, mistake tags, and one-click chart **Screenshots**. Journal annotations remain editable even after ending a session.
- **Compare:** Select 2+ sessions (or click **Compare** from **Dashboard -> Strategies**) for normalized `% Return` curves and side-by-side metrics.
- **Exports:** Export **PDF Report** (light printable vector layout with inline charts & thumbnails), **CSV All Trades**, **CSV Equity Curve**, or **JSON Results** directly from Results -> **Export** (plus an automatic copy in `%APPDATA%\KandelaDesk\exports\`).

---

## 9. Settings, Backups, Help & Shortcuts Reference

Open **Settings** from the left rail to filter all **12 sections** by keyword (`General`, `Chart`, `Replay`, `Trading`, `Drawings`, `Indicators`, `Alerts`, `Journal / Analytics`, `Data`, `Backups`, `Shortcuts`, `Advanced`) or click **Reset section to defaults** on any card.

### Automatic Backups & Restore (**Settings -> Backups**)

- KandelaDesk automatically creates a verified backup archive once per UTC day on launch (configurable) and before applying SQLite database migrations, keeping the newest `7` archives (adjustable from `1` to `90`).
- Backups include **sessions, trade journals & screenshots, drawings, templates, alert rules/events, settings, and SQLite databases** — imported market Parquet files and derived candle caches are excluded to keep backups fast and compact.
- Click **Back up now** for an immediate snapshot, **Export / Import Backup...** to move archives safely across machines, or **Restore** on any verified backup: KandelaDesk first verifies ZIP CRCs, SHA-256 file hashes, and SQLite integrity, asks for confirmation, automatically captures a **safety backup** of your live workspace, atomically restores the snapshot, and reloads cleanly without ever overwriting a healthy backup with a corrupt one.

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

## 10. Troubleshooting, Crash Recovery, Health & Updates

- **Open Logs & Crash Reports:** Click **Help (?) -> Open Logs Folder** (or the sidebar folder icon) to open `%APPDATA%\KandelaDesk\logs`. Unhandled errors in Electron, the React UI, or the Python sidecar write local JSON crash reports (`logs/crashes/`) containing stack trace, version details, and recent log lines (strictly offline; zero network or telemetry).
- **Unexpected-Exit Recovery:** If KandelaDesk shuts down unexpectedly (power loss or process kill), the next launch displays a **Recovery Banner** with **Open logs**, **Health Diagnostics**, and automatically resumes the last active session from autosave.
- **Startup Integrity Checks & Safe Repairs (**Settings -> Advanced -> Health & Data Integrity**):** Each launch checks SQLite `PRAGMA integrity_check`, foreign keys, session state SHA-256 checksums, Parquet file readability, and missing journal attachments in the background without ever deleting user data. If an anomaly appears, run **Rebuild Candle Caches**, **Re-index & Recover Session Blobs** (promoting verified backup blobs), or jump to **Restore from Backup...**.
- **Manual Updates (**Help (?) -> Check for Updates**):** Opens the official GitHub Releases page in your browser — KandelaDesk never connects automatically in the background.
- **Scale & Display Options:** Switch **Dark / Light Theme**, **Display Timezone** (`IST`, `UTC`, or any IANA zone), and **Daily Candle Anchor** (`NY 17:00`, `UTC 00:00`, `IST 00:00`, or custom) via Chart Settings or **Settings -> General**.
