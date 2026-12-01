# Trading Astra — Roadmap & Phase Status

| Phase | Name | Status | Scope Summary |
|---:|---|---|---|
| **0** | **Foundation & Architecture** | **Complete** | Monorepo, Electron sidecar lifecycle, FastAPI/WS foundation, SQLite migrations, DuckDB/Parquet check, core contracts (`InstrumentRegistry`, `DataProvider`, `Timeframe`, stub contracts), minimal dark UI shell, `DATA_NOTES.md`, full docs & test suite |
| **1** | **Data Manager** | **Complete** | Resolution-aware Parquet/SQLite catalog, streaming read-only importer, month-by-month TZ verifier, 10-check validator & quarantine, Data Manager UI, IST/UTC global display switcher |
| **1.1** | **Data Manager Fix & Fill** | **Complete** | Filled Jan–Mar 2021 XAUUSD hole (`exness_XAUUSD_H1`/`H4`, priorities `95`/`90`), automated 2016–2020 NFP timezone proof (`scripts/verify_nfp_timezones.py` + pytest), live PyPI `httpx2` verification |
| **1.2** | **2021–2026 XAUUSD 1m Backfill** | **Complete** | Read-only backfill of 16 HistData 2021–Nov 2026 XAUUSD 1m CSVs (`2,035,498` active 1m bars at priority `190`, `America/New_York`, `82/82` baseline hashes unchanged), 2021–2026 monthly TZ & NFP proof (`54/70` / `77.14%`), constant-phase & PyArrow row-group candle cache optimizations |
| **2** | **Candle Engine + Chart** | **Complete** | DuckDB/Parquet headless resampling engine (`1m..1M` + `2H`), DST-aware `{tz, time}` anchor alignment (`NY 17:00` default), range honesty & `partial`/`anchor_mismatch` flags, versioned Parquet cache, `/api/v1/chart/*` API, Lightweight Charts viewer (`CandleFeed`, Dark/Light themes, TZ-aware axes, Settings UI) |
| **2.1** | **Chart Bug Fixes** | **Complete** | Visible-range coverage banner evaluation (`coverageHonesty.ts`), centered Go-to-date & Switch-TF viewport positioning (`viewportCommand`), non-overflowing banner buttons, explicit `DD-MM-YYYY` + calendar picker parser, native resolution era strip & orange dot tooltips, regression Vitest coverage |
| **3** | **Replay Engine** | **Complete** | Headless `ReplayEngine`/`ReplayManager` with bounded LRU `ReplayWindowStore`, reversible step/seek, NY DST `1D` steps, resolution & gap transitions, `CheckpointProvider` stub, SQLite `replay_last_positions`, server-side zero-look-ahead & live forming tail, `/api/v1/replay/*` + `replay.*` WS, `ReplayCandleFeed` + cut-line bar picker + shortcuts UI |
| **3.1** | **Data Cleanup & HistData Re-Import** | **Complete** | Atomic XAUUSD purge + full backup, retired Exness XAUUSD sources, read-only git-ignored `data/` HistData `1m`-only import (`3,801,970` bars @ priority `200`, `spread = NULL`), custom `EST5EDT_EU` TZ (2019–2026) + `111/130` NFP proof, empirical Rule `2B` micro-rewind recovery, sparse-column `5m` cold build optimization (`1,241.1 ms`) |
| **3.2** | **UI Layout Pass** | **Complete** | Full-bleed workspace shell (collapsible rail, left tool rail placeholder, collapsible bottom dock, slim status bar), single-row responsive `ChartToolbar` + `"More"` overflow, floating OHLC legend with merged native-coverage popover, docked `36px` replay bar with `[Select bar v]`, scissors cut-line & `240ms` wipe animation, open-time clock (`cursor_utc`), bottom-right deduplicated/rate-limited toasts, polished Light/Dark themes, and multi-resolution + DPI Electron layout audit |
| **4** | **Trading Engine** | Planned | Headless `TradingEngine` implementation (orders, positions, SL/TP, spread, margin, PnL; optional simulated spread default `0`) |
| **5** | **Sessions + Dashboard** | Planned | SQLite session/account persistence, session launcher, dashboard overview |
| **6** | **Trading UI** | Planned | Order ticket, DOM/quick trade bar, position/order manager, chart trade overlays |
| **7** | **Drawing Tools** | Planned | Trendlines, channels, fibs, rectangles, text annotations persisted per session |
| **8** | **Indicators** | Planned | Built-in technical indicators computed headless + overlay/pane rendering |
| **9** | **Alerts** | Planned | `AlertRule` engine evaluation (`alert.*` WS events), sound/desktop notifications |
| **10** | **Analytics + Journal** | Planned | Trade journal, equity curve, R-multiples, drawdown/winrate stats, CSV/report export |
| **11** | **Workspace + Polish** | Planned | Multi-pane layouts, keyboard shortcuts, settings persistence, performance polish |
| **12** | **Packaging + QA** | Planned | Bundled Python runtime (PyInstaller/embed), Windows NSIS/MSIX installer, E2E QA |
| **13** | **MT5 Live Integration** | Planned | `MT5DataProvider` + live/paper execution adapter plugging into `DataProvider` & `TradingEngine` |
| **14** | **Strategy Automation** | Planned | Headless strategy runner using `TradingEngine` for backtests and automated execution |
