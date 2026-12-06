# KandelaDesk — System Architecture (Phase 0 -> 11.1)

## 1. Permanent Project Rules

1. **No hardcoded symbols:** XAUUSD is just the first preset. All instrument specifications (`digits`, `pip_size`, `tick_size`, `tick_value`, `contract_size`, `lot_min/max/step`, currencies, aliases) come exclusively from `InstrumentRegistry`.
2. **One `DataProvider` interface:** All historical and live market data flows through `DataProvider` (`backend/app/providers/base.py`). `FileProvider` (Parquet via DuckDB) and future live providers (such as MT5 in Phase 13) plug in behind the same contract with zero changes to chart, replay, or trading code.
3. **`1m` (or tick) data is the single source of truth:** Higher timeframes (`5m`, `15m`, `30m`, `1H`, `4H`, `1D`, `1W`, `1M`) are always derived from base data, never stored as independent conflicting truth.
4. **One `TradingEngine`:** Manual replay trading (Phase 6), automated strategy runs (Phase 14), and live/paper execution (Phase 13) share the exact same trading engine (Phase 4).
5. **UTC everywhere internally:** All timestamps stored in SQLite, Parquet, DuckDB, and Python/API contracts are UTC (ISO-8601 `Z`/`+00:00` or integer UTC epoch ms). Local timezone conversion happens strictly at UI display time.
6. **Headless core:** Market storage, data providers, replay, trading, and alerts live in Python with zero UI framework dependencies and full unit test coverage.
7. **Original design:** No TradingView code, branding, or assets. Open-source libraries only with documented licenses.

---

## 2. Process Model & Sidecar Architecture

```mermaid
flowchart LR
  subgraph Electron["Electron Desktop Shell (apps/desktop)"]
    Main["Main Process (main.ts)\nSidecar Lifecycle + IPC + Logs"]
    Preload["Preload Bridge (preload.ts)\ncontextIsolation + sandbox"]
  end

  subgraph Renderer["React + Vite UI (apps/renderer)"]
    UI["Shell & System Page\nApiClient + WsClient"]
  end

  subgraph Backend["Python Sidecar (backend/app)"]
    API["FastAPI REST (/api/v1)\nAuth + Request ID + Error Envelope"]
    WS["WebSocket Hub (/ws)\nEnvelope + Heartbeat + Echo"]
    Core["Core Contracts\nInstrumentRegistry / DataProvider\nReplayClock (stub) / TradingEngine (stub)"]
    SQLite[("SQLite (WAL)\napp_meta, settings, instruments")]
    DuckDB[("DuckDB + Parquet\nmarket/<SYMBOL>/...")]
  end

  Main <-->|"IPC"| Preload
  Preload <-->|"window.kandelaDesktop"| UI
  Main -->|"Spawns & monitors\nKANDELA_PARENT_PID + Token"| Backend
  UI <-->|"HTTP Bearer Token\n127.0.0.1:<port>"| API
  UI <-->|"WS ?token=...\n127.0.0.1:<port>"| WS
  API --> Core
  WS --> Core
  Core --> SQLite
  Core --> DuckDB
```

### Sidecar Security & Orphan Prevention (Windows First)
1. **Loopback binding:** `Settings.host` validates strictly against `{"127.0.0.1", "localhost", "::1"}` and defaults to `127.0.0.1` on an ephemeral free port selected by Electron. Binding `0.0.0.0` is rejected.
2. **Per-launch auth token:** Electron generates a 32-byte random hex token (`KANDELA_AUTH_TOKEN`, with deprecated `ASTRA_AUTH_TOKEN` fallback), passed via environment variables (not CLI args) to the Python sidecar and via Electron IPC to the renderer. Every `/api/v1/*` request (`X-Kandela-Token` with `X-Astra-Token` fallback) and `/ws` handshake validates this token in constant time (`hmac.compare_digest`).
3. **Triple-layer Windows orphan prevention:**
   - Graceful HTTP `POST /api/v1/system/shutdown` during normal Electron quit.
   - `taskkill /PID <pid> /T /F` process-tree kill fallback in `BackendSidecarManager`.
   - `ParentProcessWatchdog` inside Python (`kernel32.OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject` on `KANDELA_PARENT_PID`) plus a Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) in `run_sidecar.py`, so even if Electron crashes or is terminated via Task Manager, no `python.exe` sidecar or reloader worker remains alive.
4. **Crash recovery:** Unexpected backend exit triggers `"reconnecting"` state with up to 3 automatic restart attempts (`800ms`, `1600ms`, `3200ms` backoff). Persistent startup/runtime failure transitions to `"error"` with **Retry** and **Open Logs** controls.

---

## 3. Data Directory & Storage Layout

Default Windows data root: `%APPDATA%\KandelaDesk\` (overridable via `KANDELA_DATA_DIR`; logs overridable via `KANDELA_LOG_DIR`; Electron profile stored separately in `%APPDATA%\KandelaDesk-UserData\`; deprecated `ASTRA_*` fallbacks log warnings and remain supported).

```text
%APPDATA%\KandelaDesk\
├── db\
│   └── trading_astra.db      SQLite (WAL mode, foreign_keys=ON, versioned SQL migrations; internal filename preserved)
├── market\
│   └── <SYMBOL>\
│       └── timeframe_base=1m\
│           └── year=YYYY\
│               └── month=MM\
│                   └── part-*.parquet
├── logs\
│   ├── backend.log           Rotating structured JSON logs (5 MB x 5)
│   └── electron.log          Electron main process JSON logs (5 MB x 5)
├── backups\
├── exports\
└── cache\
```

### Parquet Schema Convention (Implemented for reads in Phase 0; ingestion in Phase 1)
- Partition layout: `market/<SYMBOL>/timeframe_base=1m/year=YYYY/month=MM/part-*.parquet`
- Columns:
  - `time_utc`: `TIMESTAMP WITH TIME ZONE` (UTC)
  - `open`: `DOUBLE` (`float64`)
  - `high`: `DOUBLE` (`float64`)
  - `low`: `DOUBLE` (`float64`)
  - `close`: `DOUBLE` (`float64`)
  - `volume`: `DOUBLE` (`float64`, `>= 0`)
  - `spread`: `DOUBLE` nullable (`float64 | None`)
  - `source`: `VARCHAR` (`str | None`)

---

## 4. API & WebSocket Wire Contracts

### REST (`/api/v1`)
- `GET /api/v1/health`: status, `app_version`, `backend_version`, `uptime_seconds`, `db_status` (`sqlite`, `duckdb`, `sqlite_schema_version`), `data_dir`.
- `GET /api/v1/system/info`: OS, OS build, architecture, Python version, resolved paths, sidecar `pid`.
- `POST /api/v1/system/shutdown`: clean shutdown signal from Electron.
- Every response includes `X-Request-ID`.
- Every error returns `{ "error": { "code": "...", "message": "...", "details": { "request_id": "...", ... } } }`.
- TypeScript types in `packages/shared-types` are generated directly from the backend OpenAPI + Pydantic schemas via `npm run generate:types`.

### WebSocket (`/ws`) Envelope
All WebSocket messages across every phase use one uniform envelope:
```json
{
  "type": "heartbeat",
  "channel": "system.heartbeat",
  "ts": 1700000000000,
  "payload": {}
}
```
- **Implemented in Phase 0:** `system.heartbeat` (`heartbeat` tick, `ping` -> `pong`) and `system.echo` (`echo`).
- **Reserved channel namespaces:** `replay.*` (Phase 3), `trade.*` (Phase 4/6), `alert.*` (Phase 9), `market.live.*` (Phase 13).

---

## 5. Core Interfaces & Phase Boundaries

- **`Instrument` & `InstrumentRegistry`** (`backend/app/instruments/`): SQLite-backed CRUD + case-insensitive canonical & broker alias resolution + JSON preset loader (`presets.json`).
- **`DataProvider` & `FileProvider`** (`backend/app/providers/`): Async data contract (`get_symbols`, `get_history`, `get_range`, `subscribe_live`, `unsubscribe_live`, `capabilities`) + `Bar` model + `FileProvider` reading 1m Parquet via `DuckDBMarketStore`.
- **`Timeframe` & UTC Helpers** (`backend/app/core/timeframes.py`): Canonical timeframes (`1m`..`1M`) and strict UTC conversion utilities (no resampling until Phase 2).
- **`ReplayClock` & `ReplayEngine` (Phase 3)** ([replay/](../backend/app/replay)): Owns deterministic UTC simulation cursor (`idle`, `playing`, `paused`, `ended`), bounded LRU `ReplayWindowStore` over `DataProvider`, reversible step/seek symmetry, gap & resolution transitions, `CheckpointProvider` hooks for Phase 4, and SQLite last-position persistence. Broadcasts `replay.state`, `replay.tick` (`<= 30 Hz`), and `replay.event` over WebSocket.
- **`TradingEngine` (Phase 4 contract)** (`backend/app/engine/contracts.py`): Owns order validation against `Instrument` specs, fills, position accounting, SL/TP triggers, and equity/margin calculation across manual, strategy, and live modes. Never reads Parquet files directly or touches UI state.
- **`AlertRule` & `AlertEvaluator` (Phase 9 contract)** (`backend/app/core/contracts.py`): Evaluates price/indicator rules against closed or live bars in UTC and emits `alert.*` notifications without mutating orders or chart state.

---

## 6. Third-Party Open-Source Licenses

All dependencies are open-source (no proprietary or TradingView code/assets):
- **Backend:** FastAPI (MIT), Uvicorn (BSD-3-Clause), Pydantic & pydantic-settings (MIT), DuckDB (MIT), PyArrow (Apache-2.0), tzdata (Apache-2.0), pytest (MIT), httpx2 (BSD-3-Clause), ruff (MIT), mypy (MIT).
- **Frontend / Desktop:** Electron (MIT), React & React DOM (MIT), Vite (MIT), TypeScript (Apache-2.0), TradingView Lightweight Charts™ (`lightweight-charts@5.3.0`, Apache-2.0 — canvas OHLC/volume rendering with attribution), Lucide React (`lucide-react@1.85.0`, ISC — original vector UI icons), Vitest (MIT), ESLint (MIT), typescript-eslint (MIT), openapi-typescript (MIT), esbuild (MIT), electron-builder (MIT).

## Phase 1 Additions (Data Manager)

- **Resolution-Aware Parquet Layout:**
  - Native 1-minute data: `%APPDATA%\KandelaDesk\market\<SYMBOL>\timeframe_base=1m\year=YYYY\month=MM\part-<source_id>.parquet`
  - Native coarser data (never synthesized into fake 1m bars): `%APPDATA%\KandelaDesk\market\<SYMBOL>\resolution=<5m|15m|30m|1H|4H|1D>\year=YYYY\month=MM\part-<source_id>.parquet`
  - Arrow/Parquet schema (17 columns): `time_utc` (TIMESTAMP UTC bar OPEN time), `open`, `high`, `low`, `close`, `volume` (nullable), `spread` (nullable), `bid_open..bid_close` (nullable), `ask_open..ask_close` (nullable), `source_id`, `is_active` (bool).
- **SQLite Migration `0003_data_manager.sql`:** Adds `data_sources`, `data_segments`, `import_jobs`, `validation_issues`, `quarantined_rows`, `source_seams`, and seeds `settings` keys `display_timezone='Asia/Kolkata'` and `daily_candle_anchor='00:00'` (reserved for Phase 2).
- **Backend Packages & Routers:**
  - `backend/app/ingestion/`: streaming format detector, DST-aware UTC converter, HistData `.txt` gap parser, month-by-month timezone verification tool, priority overlap reconciler + seam calculator, chunked atomic staging importer (`clean_orphaned_staging_dirs` on startup).
  - `backend/app/validation/`: 10-check streaming validator, asset-class & holiday gap classifier, transparent 0–100 quality scorer, JSON/CSV report exporters.
  - `backend/app/providers/FileProvider`: implements resolution-aware `get_history(..., resolution=...)` (filtering `is_active = TRUE`) and `get_resolution_coverage(symbol)`.
  - REST routers: `/api/v1/settings`, `/api/v1/instruments` (with `409 Conflict` delete guard when market data exists), `/api/v1/data/*`.
  - WebSocket broadcast channel: `data.import.*` (`progress`, `completed`, `failed`, `cancelled`).
- **Electron & Frontend:**
  - `dialog:open-files`, `dialog:open-folder`, and `dialog:save-file` IPC bridges in Electron `main.ts`/`preload.ts`.
  - `DataPage` (`Library`, `Import Wizard`, `Validation & Quarantine`, `Instruments`), visual Resolution Coverage timeline bar, dual-timezone previews, and persistent global Display Timezone toggle (`IST UTC+05:30` default / one-click `UTC` / IANA selector) in `StatusBar`.

## Phase 2 Additions (Candle Engine & Chart Viewer)

- **Headless Candle Engine (`backend/app/candles/`):**
  - Supports `1m`, `5m`, `15m`, `30m`, `1H`, `2H`, `4H`, `1D`, `1W`, `1M` via `DataProvider` (`FileProvider` SQL fast path via `DuckDBParquetBackedProvider` protocol, plus generic `DataProvider.get_history` fallback for future `MT5DataProvider` / test providers).
  - DST-aware anchor alignment (`alignment.py`): defines `D/W/M` and intraday anchor boundaries in the configured IANA anchor timezone (`NY 17:00` default -> `23h` spring / `25h` fall trading days; Sunday `17:00 NY` weekly open; calendar month `1st` at anchor time).
  - Range honesty (`planner.py`): sweep-line partitions active segments (`is_active = TRUE`) by finest eligible resolution (`target % native == 0`), emits explicit `UnavailableRange` markers when requested resolution exceeds native data, and marks `partial` / `anchor_mismatch` flags cleanly.
  - Versioned Parquet Cache (`cache.py`): stores aggregated `5m..1M` series under `%APPDATA%\KandelaDesk\cache\candles\<SYMBOL>\<tf_slug>_<anchor_key>_v<data_version>.parquet` (`m1` vs `mn1` prevents Windows NTFS case collisions; native `1m` reads directly with month-partition pruning). `symbol_data_versions` increments atomically on import commit, priority change, revalidation, and delete; anchor updates invalidate `D/W/M` and anchor-aligned caches.
- **SQLite Migration `0004_candle_engine.sql`:** Migrates epoch-seeded Phase 1 `daily_candle_anchor` (`'00:00'`) to structured `{"tz":"America/New_York","time":"17:00"}` while preserving customized plain strings in UTC; seeds `ui_theme='dark'`; creates `symbol_data_versions` and `chart_symbol_prefs`.
- **Chart & Settings REST APIs (`/api/v1/chart/*`, `/api/v1/settings/*`):**
  - `GET /api/v1/chart/candles`: cursor-paged (`before`, `limit`), compact columnar OHLCV + spread + honesty flags & coverage metadata.
  - `GET /api/v1/chart/coverage`, `GET /api/v1/chart/range`, `GET/PUT /api/v1/settings/daily-candle-anchor`, `PUT /api/v1/settings/theme`, `GET/PUT /api/v1/settings/chart-prefs/{symbol}`.
- **Chart Viewer UI (`apps/renderer/`):**
  - `CandleFeed` abstraction + `HistoricalCandleFeed` (LRU page cache + request deduplication) + framework-agnostic `ChartStore` (`src/chart/`).
  - Reusable `<ChartPane>` backed by TradingView `lightweight-charts@5.3.0` (Apache-2.0), conditional volume histogram sub-pane, DST-aware `Intl` time axis & crosshair formatting (`src/utils/chartTime.ts`), hover/idle OHLC legend (`OhlcLegend.tsx`), Dark/Light theme CSS tokens, `ChartPage` (`ErrorBoundary`-wrapped) & `SettingsPage`.

## Phase 3 Additions (Replay Engine)

- **Headless Replay Engine (`backend/app/replay/`):**
  - `ReplayWindowStore` slices `plan_finest_native_slices` intervals from `DataProvider` into resolution-scaled chunks capped by LRU (`max_chunks=6`, `max_bars=25,000`), keeping full-year 1m replay memory bounded without holding all bars in RAM.
  - `ReplayEngine` & `ReplayManager` track monotonic `seq`, `cursor_utc` (last revealed bar open), `replay_time_utc` (`cursor_utc + native_step`), `native_resolution_at_cursor`, speed presets (`1..300 bars/s` + `timeframe_per_sec`), `step_unit` (`native` vs `timeframe`), drift-corrected `asyncio` loop coalesced to `<= ~30 Hz`, gap classification (`weekend`, `holiday`, `data_gap`), `resolution_changed`, `data_changed` (auto-pause & reload on `data_version` bump), `ended`, and Phase 4 `CheckpointProvider` rewind guard.
- **SQLite Migration `0005_replay_positions.sql`:** Adds `replay_last_positions` per symbol so Replay UI offers one-click resume from the last saved cursor.
- **Server-Side Zero Look-Ahead (`backend/app/candles/`, `/api/v1/chart/*`):**
  - Optional `replay_id` and `as_of` query parameters constrain `/api/v1/chart/candles`, `/api/v1/chart/coverage`, and `/api/v1/chart/range` strictly to bars closing `<= replay_time_utc`.
  - Reads closed buckets strictly `< curr_b_open` from Parquet cache while computing any active incomplete candle live from `DataProvider` (`forming = True`, never persisted to Parquet cache) and hiding post-cursor spans/unavailable metadata.
- **Replay API & UI (`backend/app/api/replay.py`, `apps/renderer/`):**
  - `/api/v1/replay/{start,play,pause,step,seek,speed,step-unit,stop,state,last-position}` plus `replay.state`, `replay.tick`, and `replay.event` WS streams.
  - `ReplayCandleFeed` + `ReplayStore` + docked single-row `<ReplayControlsBar>` / `<ReplayShortcutsPopover>`, scissors cut-line picker (`Replay from: <Day D Mon 'YY HH:mm>` axis chip + `240ms` wipe confirm animation), `series.update()` incremental tail painting, automatic `seq`-gap/reconnect resync, unavailable finer timeframe disabling, and scoped keyboard shortcuts (`Space`, `←`, `→`, `Shift+→`, `↑`, `↓`, `Esc`).

## Phase 3.2 Additions (UI Layout Pass)

- **Workspace Shell & Named Plug-In Architecture ([UI_LAYOUT.md](UI_LAYOUT.md)):**
  - Slim collapsible navigation icon rail (`app-rail`), single `40px` `ResizeObserver`-aware `[data-slot="top-toolbar"]`, vertical `40px` disabled Phase 7 `[data-slot="left-tool-rail"]`, reserved Phase 6 `[data-slot="buy-sell-overlay"]`, docked `36px` `[data-slot="replay-bar"]`, bottom-right `[data-slot="toast-stack"]`, collapsible `[data-slot="bottom-dock"]` (collapsed by default), and slim `28px` `StatusBar`.
  - Original icon set powered by `lucide-react` (ISC); non-blocking bottom-right toast stack with deduplication, hover-pause auto-dismiss, and `gap_skipped` cooldown rate-limiting; polished Light/Dark theme tokens (`color-scheme`, contrast AA, `:focus-visible`).

## Phase 4A Additions (Headless Trading Engine Core)

- **Deterministic Decimal Engine (`backend/app/engine/`):**
  - Completely headless, I/O-free simulation engine (`TradingEngineCore`) operating exclusively on UTC timestamps and exact `Decimal` arithmetic (`ROUND_HALF_UP` to instrument `digits`, `lot_step`, and account `money_decimals`), never reading system time, DB, or random sources.
  - Pluggable interfaces for spreads (`SpreadModel`, Phase 4A default `ZeroSpread`), FX conversions (`ConversionProvider`, `FixedRateProvider` with inverse + entered-rate triangulation and explicit `MISSING_CONVERSION_RATE` rejections), and margins (`MarginModel`, `StandardMarginModel`).
  - Supports `HEDGING` and `NETTING` per account, user-configured leverage (`1..5000`), all four order types (`market`, `limit`, `stop`, `stop_limit`), gap-open fills and slippage, SL/TP validation and triggers, intrabar ambiguity resolution (`pessimistic`, `optimistic`, `ohlc_path`) with `ambiguous_fills` auditing, partial closes, modifications, `close_all`, `reverse_position`, append-only `EventLog`, interval-sampled `EquityRecorder`, JSON-safe `to_dict`/`from_dict`, and a JSON scenario runner (`scenarios.py`).
  - Documented in detail in [TRADING_ENGINE.md](TRADING_ENGINE.md).
- **SQLite Migration `0006_instrument_margin_mode.sql`:** Adds `margin_mode TEXT NOT NULL DEFAULT 'standard'` to `instruments`, syncs `InstrumentRegistry`, and exports `MarginMode` + `OrderType.STOP_LIMIT` in OpenAPI/@kandeladesk/shared-types without adding Phase 4B costs or Phase 4C replay/API wiring yet.

## Phase 4B Additions (Trading Costs, Margin Safety, Risk & Automation)

- **Headless Realism, Safety & Order Automation (`backend/app/engine/`):**
  - **Bid/Ask Spread & Costs (`pricing.py`, `costs.py`):** Bar OHLC treated as bid (`ask = bid + spread` quantized to tick size) via `ZeroSpread` (default), `FixedSpread`, `SessionSpread`, and `DataSpread`; commissions via `ZeroCommission` (default), `FixedPerLotCommission` (`per_lot_per_side` / `per_lot_round_turn`), and `PercentNotionalCommission`; adverse slippage via `ZeroSlippage` (default), `FixedSlippage`, and `RangeProportionalSlippage`; explicit `gross_realized_pnl`, `realized_pnl`, `net_realized_pnl`, `commission_total`, `swap_total`, `spread_cost_total`, and `slippage_cost_total` tracking.
  - **Overnight Swaps & Margin Safety (`costs.py`, `engine.py`):** Anchor-aware rollover calculation (`17:00 NY` DST-aware default; weekend skipping & configurable triple-swap weekday vs 7-day crypto), `MarginPriceBasis` (`current_price` default for 4A parity, `open_price` broker mode), hysteresis-armed `MarginCallConfig`, and ordered intrabar `StopOutConfig` liquidation (`largest_loss_first` / `most_recent_first`).
  - **Risk Rules, Challenge Mode & Automation (`risk.py`, `engine.py`):** `RiskConfig` (`max_open_positions`, `max_lot_per_order`, `max_total_lots`, daily loss reset by trading anchor, static/trailing HWM drawdown, `block_new_orders` / `close_all_and_lock`), `ChallengeConfig` (profit target, daily/total loss, `min_trading_days`, `time_limit_days`, `freeze`/`close_all`, `ConsistencyRuleHook`), strict no-look-ahead `TrailingStopConfig` & one-shot/manual `BreakEvenRule` (with optional commission+swap recovery), OCO (`link_orders`, `place_oco_orders`, `place_bracket`) with `IntrabarPolicy` tie-breaking, and `GTC`/`DAY`/`GTD` expiration. All defaults preserve exact Phase 4A behavior without UI, REST, or replay wiring (deferred to Phase 4C).

## Phase 4C Additions (Trading Runtime, Rewind & APIs)

- **Headless Trading Runtime (`backend/app/trading/`):**
  - `TradingRuntime` (`runtime.py`, `models.py`, `manager.py`) binds one `TradingEngineCore` cleanly to one `ReplayEngine` via `ReplayRuntimeHook` ([contracts.py](../backend/app/replay/contracts.py)), keeping per-symbol metadata dictionaries extensible to multiple symbols and preserving full `to_dict`/`from_dict` serialization for Phase 5 persistence.
  - **Atomic Bar & Command Synchronization:** Trading commands (`execute_command`) and replay tick advancement share `ReplayEngine.exclusive_lock`, guaranteeing bar revelation, `TradingEngineCore.process_bar`, checkpoint capture, and state snapshot occur atomically *before* WebSocket broadcast. Long forward jumps (`seek`, `next_day_open`) stream every intermediate bar in bounded chunks via `ReplayWindowStore.iter_bar_chunks` so stops, limits, swaps, risk rules, and margin checks never skip bars while reporting `trading.progress`.
  - **Option A Rewind (`snapshot_light` / `restore_light` + Command Journal):** Backward `step_back` and `seek` never block on open trades when a runtime is bound; instead, `TradingRuntime.on_rewind` restores the latest thinned O(1) `LightEngineSnapshot` (`250` bars / `10` cmds / UTC day cadence, thinned past `64` dense recent entries via daily/weekly middle to `<= 320` checkpoints total + permanent baseline), replays intermediate bars strictly `<= T` from `ReplayWindowStore`, re-applies surviving `CommandJournalEntry` operations at `<= T`, truncates future history/journal entries, and tracks position `MAE`/`MFE`/`R-multiple` across timeline branches.
  - **Pure Sizing, Preview & Quote Helpers (`calculations.py`, `engine.py`):** Zero-side-effect `calculate_position_size_by_risk`, `preview_order`, `preview_position_modify`, and `get_symbol_quote` reuse engine validation and `Decimal` conversion helpers.
  - **Lifecycle Guards:** `finish_session` flattens open trades / cancels pending orders cleanly; underlying data changes trigger `stale` status blocking execution until reset/acknowledgement; internal bar errors transition to `faulted`, pause replay automatically, emit `trading.state`, and recover on reset or rewind.
- **REST & WebSocket Trading Surface (`backend/app/api/trading.py`, `backend/app/ws/schemas.py`):**
  - Token-authenticated `/api/v1/trading/{attach,reset,detach,finish,state,orders,orders/link,positions/close-all,positions/{id}/...,events,equity,history,preview,risk-calc,quote}` routes preserving `EngineErrorCode` values in the `{error: {code, message, details}}` envelope, defaulting `margin_price_basis` to `"open_price"` on `POST /attach`.
  - WebSocket channels `trading.state`, `trading.update` (coalesced `<= 30 Hz` paired with matching `replay.tick` `seq`), `trading.event` (lossless events enriched with `bar_close_utc` alongside engine `time_utc` bar open), `trading.rewound`, and `trading.progress`, exported cleanly via [schema_export.py](../backend/app/core/schema_export.py) to `@kandeladesk/shared-types`.

## Phase 5 Additions (Sessions & Dashboard)

- **Backtest Session Persistence & Lifecycle (`backend/app/sessions/` & Migration `0007_sessions.sql`):**
  - SQLite tables `sessions`, `session_state` (`inline` JSON under 64 KB or atomic gzip+SHA-256 `state_v<N>.json.gz` files in `%APPDATA%\KandelaDesk\sessions\<id>\` with previous-version backup failover), `session_trades`, `session_equity` (`<= 500` point downsampled curve), and `session_templates`.
  - Single-active-session model ([manager.py](../backend/app/sessions/manager.py)): opening any writable or ended session saves & closes any prior active session first; ended sessions open strictly in Read-Only mode (`SessionReadOnlyError` `409` on mutating endpoints, visual `/replay/seek` scrubbing allowed).
  - Bounded range enforcement across `CandlePlanner`, `CandleService`, `ReplayWindowStore`, `ReplayEngine`, and `GET /api/v1/chart/*` when a session is active, plus Explorer `replay_last_positions` debouncing (`2.0s` async off tick hot path, skipped while sessions own replay).
  - Safe shutdown flush: Electron `before-quit` waits up to `3,000ms` on `POST /api/v1/system/shutdown` while `SessionManager.shutdown()` persists active session state with a `2.5s` bound.
- **Session REST, WebSocket & Dashboard UI:**
  - Endpoints `/api/v1/sessions/*` and `/api/v1/session-templates/*` plus WS channels `session.state`, `session.saved`, `session.end_of_range`, `session.finished` ([sessions.py](../backend/app/api/sessions.py)).
  - Dashboard (`DashboardPage`, `SessionCard`, `EquitySparkline`), 5-step `NewSessionWizard` (strategy templates, `DD-MM-YYYY` display TZ + presets, conditional FX conversion rate, collapsed Step 4 Advanced, live quote margin/pip preview), `SessionHeader`, `EndOfRangeDialog`, and `SessionResultsModal` without premature Phase 6 order-entry panels.

## Phase 6A Additions (Trading Panel UI & TradingStore)

- **Decoupled Trading Store (`apps/renderer/src/trading/tradingStore.ts`):**
  - Strictly separate from `ChartStore` and `ReplayStore`. On session open (`attachSession`), loads `GET /api/v1/trading/{state,quote,events,history}` and subscribes to `trading.{state,update,event,rewound,progress}` WebSocket envelopes.
  - **Seq-Aligned Incremental Sync & Throttling:** Applies `trading.update` incrementally with `runtime_seq` monotonicity checks; reconciles `openPositions` and `pendingOrders` rows by equality so memoized table rows only re-render when changed; caps React snapshot emissions at `~15 fps` (`66 ms` cadence) during `60 bars/s` playback so UI step-to-paint latency stays well below `50 ms`. Automatically triggers a full `GET /api/v1/trading/{state,quote,events,history}` resync on `runtime_seq` gap, WebSocket reconnect, or `trading.state`.
  - **Option A Rewind Consistency:** On `trading.rewound`, truncates in-memory open/pending/history/event rows past the rewound cursor immediately, emits `"Rewound to <time>, later trades undone."`, clears stale challenge/error state, and re-fetches authoritative backend state/history/events so zero ghost rows remain.
  - **Explicit Panel State Machine:** Maps status cleanly across `no_session` (Explorer callout), `active`, `read_only`, `stale`, `faulted`, `locked` (risk/challenge), and `finished`.
- **UI Decimal Safety & Zero Trading Math (`decimalMath.ts`):**
  - Uses `decimal.js` (`v10.6.0`, MIT License) for all price/lot/money parsing, fixed-digit formatting, step snapping, sorting, and display totals; all pre-trade margin/commission/risk/SL/TP/P&L numbers originate strictly from `/api/v1/trading/{preview,risk-calc,sl-tp-convert,quote,state}` and send Decimal strings over HTTP.
- **UI Persistence:** Global execution defaults, audio preferences (OFF by default), and custom hotkey mappings persist in SQLite (`/api/v1/settings/trading`); per-session ticket values (`last_lot`, SL/TP units, risk mode, order type, TIF) persist in `session_state.chart_state.ticket_prefs`; panel/dock geometry and table column widths/visibility persist in `localStorage` (`kandela.ui.layout.v1`, auto-migrated from `astra.ui.layout.v1`).

## Phase 6B Additions (On-Chart Trading Overlays & Canvas Primitives)

- **Canvas Overlay Architecture (`TradingChartOverlayPrimitive`):**
  - Attached to the primary candlestick series via Lightweight Charts `ISeriesPrimitive` (`zOrder: 'top'`), drawing position Entry/SL/TP lines, thin dashed Break-Even and Trailing Stop guides, Pending Order lines, Draft Ticket Preview lines, Long/Short Position Tool R/R regions, stacked non-overlapping right-edge pill tags with leader lines, off-screen directional arrows (`scrollToPrice`), and closed/pending historical trade markers directly onto HiDPI canvas without per-tick DOM nodes.
  - All pixel ↔ price conversions use live `series.priceToCoordinate` / `series.coordinateToPrice` so `Normal`, `Logarithmic`, `Percentage`, and `Inverted` scales remain exact even during active `60 bars/s` replay.
- **Zero-UI-Math Chart Interaction Controller (`useChartTradingController`):**
  - Translates vertical drags snapped via `decimal.js` (`snapPriceToTick`) into debounced backend validation calls (`POST /api/v1/trading/preview` for position/order/draft previews and `POST /api/v1/trading/position-tool-preview` for planning boxes), enforces wrong-side rejection, supports `Escape` and out-of-bounds cancel, locks chart pan/zoom during drags, and performs optimistic `PATCH` + deterministic rollback on API failure.
  - Hosts top-left `QuickTradeOverlay` (`[data-slot="buy-sell-overlay"]`, bidirectionally lot-synced with `OrderTicket`), right-click & `520ms` long-press `ChartOrderContextMenu` (price-relative order enablement), and `LeftToolRail` Long/Short Position Planning Tools.
- **Strict Rewind & Windowed Marker Caching:**
  - `TradingStore` maintains cached closed/historical marker windows (`ensureChartMarkersForWindow` via `GET /api/v1/trading/history?window_overlap=true`) filtered strictly `<= cursorUtc`; `attachSession`, `detachSession`, and `trading.rewound` purge all overlay/marker/planning-tool caches with zero ghost overlays.
- **Phase 6B Backend Extensions (Small Gaps) & Replay Tail Fix:**
  - Extended `POST /api/v1/trading/preview` with optional `order_id` (`preview_order_modify`), added `POST /api/v1/trading/position-tool-preview` (`preview_position_tool`), added `window_overlap` query support to `GET /api/v1/trading/history`, persisted 5 Chart Trade Overlay settings (`chart_show_trade_lines`, `chart_trade_label_mode`, `chart_show_trade_markers`, `chart_show_pending_markers`, `chart_show_total_pnl_chip`) in SQLite `TradingSettingsSchema`, and aligned `read_native_1m_window_duckdb` + `ChartStore.loadSymbolAndTimeframe` `beforeEpochSec` tail pagination so `1m` replay sessions load at the active `cursor_utc`.

## Phase 7 Additions (Drawing Tools)

- **SQLite Drawing Persistence & API (`backend/app/drawings/`, `backend/app/api/drawings.py`):**
  - Migration [0008_drawings.sql](../backend/app/db/migrations/0008_drawings.sql) adds `chart_drawings` (scoped by `(scope_type='session', session_id, symbol)` or `(scope_type='explorer', symbol)` with foreign-key `ON DELETE CASCADE` on `sessions`, `schema_version`, `props_json`, `visible_timeframes_json`, `z_order`, `locked`, `hidden`, UTC timestamps) and `drawing_tool_defaults`.
  - Token-authenticated `/api/v1/drawings` REST endpoints support `list`, `create`, `patch`, `delete`, atomic `batch` upserts/deletes/reorders, and per-tool defaults (`GET/PUT/DELETE /defaults/{tool_type}`), rejecting mutations on `ended` sessions with `409 session_read_only`. `DuplicateSessionRequest` includes `copy_drawings` (`True` default).
- **Renderer Drawing Engine (`apps/renderer/src/drawings/`, `DrawingOverlayPrimitive`):**
  - Framework-agnostic `DrawingStore` (`apps/renderer/src/drawings/drawingStore.ts`) manages active/sticky tools, Magnet toggle, `Undo`/`Redo` snapshots, `Copy`/`Paste`, debounced (`280 ms`) batch syncing, and per-tool `"Save as default"` presets completely separate from `TradingStore`, `ReplayStore`, and replay rewind paths.
  - Pure `decimal.js` & geometry module [drawingMath.ts](../apps/renderer/src/drawings/drawingMath.ts) handles `(time_utc, price)` anchor transforms across timeframes, weekend/holiday gaps, future whitespace extrapolation, OHLC+tick Magnet snapping, Fib retracement/extension levels, temporary `Measure` metrics, and `8 px` screen hit-testing across all chart scale modes.
  - Canvas primitive [DrawingOverlayPrimitive.ts](../apps/renderer/src/chart/overlays/DrawingOverlayPrimitive.ts) (`zOrder: 'normal'`) renders cached `PreparedDrawing[]` geometry, live drafts, Measure boxes, and Magnet snap halos directly via HiDPI Canvas2D paired with `LeftToolRail`, `DrawingFloatingToolbar`, `useChartDrawingController`, and memoized/virtualized `ObjectsTab` (`Trade-hit markers` toggle included).

## Phase 8 Additions (Technical Indicators — Volume, EMA, RSI)

- **Headless Python Indicator Engine & Registry (`backend/app/indicators/`, `backend/app/api/indicators.py`):**
  - Strictly decoupled `IndicatorCalculator` ABC and `IndicatorRegistry` (`DEFAULT_INDICATOR_REGISTRY`) compute **Volume** (directional histogram + optional SMA), **EMA** (SMA-seeded exponential moving average), and **RSI** (Wilder smoothing + `70/50/30` guides + optional SMA) completely in Python with zero UI-thread math.
  - Declarative `IndicatorDefinitionSchema` (`params_schema`, `outputs_schema`, `guide_lines`, `price_scale_min`/`price_scale_max`) drives frontend forms automatically so new indicators require zero SQL migrations or custom modal code; user custom scripts stay cleanly deferred to Phase 14.
  - Incremental `IndicatorIncrementalState` separates committed closed bars from transient intra-bar `_PendingBar` updates, matching batch `init_and_compute` down to floating-point machine precision across forming-candle ticks.
  - `IndicatorRuntime` (`compute_window`) fetches `[warmup + visible]` candles using cursor-aligned descending `before_utc` bounds (`replay_id`, `as_of_utc`, `min_utc`) so zero future data leaks, caches tail states by `replay_id` for O(1) `step_replay_tick` updates in `WsReplayTickPayload.indicator_updates` and `ReplayStepResponse.indicator_updates`, and invalidates caches automatically on rewind (`step_back`), `seek`, `stop`, and `data_changed`.
- **SQLite Persistence (`backend/app/db/migrations/0009_indicators.sql`):**
  - Migration `0009_indicators.sql` creates `chart_indicators` (no brittle `indicator_type` CHECK constraint; `ON DELETE CASCADE` to `sessions`) and `indicator_scope_init` so default **Volume** is auto-seeded once per writable `(scope_type, session_id, symbol)` and stays deleted/hidden when removed.
  - Token-authenticated `/api/v1/indicators` endpoints (`GET /catalog`, `GET ""`, `POST ""`, `PATCH /{id}`, `DELETE /{id}`, `POST /compute`) enforce `409 session_read_only` on ended sessions; `DuplicateSessionRequest` includes `copy_indicators` (`True` default).
- **Multi-Pane Renderer (`apps/renderer/src/indicators/`, `ChartPane`, `IndicatorLegendOverlay`):**
  - `IndicatorStore` synchronizes persisted configs, debounces compute calls away from `60 bars/s` forward ticks, forwards WS/REST `IndicatorTickPoint[]` updates via direct `subscribeTickUpdates` -> `ChartPaneHandle.applyIndicatorTickUpdates`, performs O(log N) binary-search crosshair readouts, and preserves legacy mocked-chart volume fallback when `hasAuthoritativeConfig` is `false`.
  - `ChartPane` manages Lightweight Charts v5 overlay series (`pane 0`) and sequential dedicated indicator sub-panes (`pane >= 1`, `WhitespaceData` for warmup nulls, RSI `[0..100]` `autoscaleInfoProvider`, dashed `70/50/30` `createPriceLine` guides, ResizeObserver pane measurements) paired with enabled `Indicators (Alt+I)` toolbar trigger, searchable `IndicatorsModal`, data-driven `IndicatorSettingsModal`, and `IndicatorLegendOverlay`.

## Phase 9 Additions (Price & Indicator Alerts)

- **Headless Python Alert Evaluator & Runtime (`backend/app/alerts/`, `backend/app/api/alerts.py`):**
  - Strictly decoupled `DefaultAlertEvaluator` and `AlertEvaluatorEngine` evaluate active rules in exact Python `Decimal` across `cross_above`, `cross_below`, `crossing`, `greater_than`, and `less_than` comparing candle OHLC / derived price fields (`close`, `open`, `high`, `low`, `hl2`, `hlc3`, `ohlc4`) or active indicator outputs (`EMA`, `RSI`, `Volume`) against fixed thresholds or second indicator series, supporting `once_only`, `once_per_bar`, `once_per_bar_close`, and UTC `expires_at_utc` bounds.
  - `AlertRuntime` coordinates live evaluation with `ReplayWsBroadcaster.on_tick` and `POST /api/v1/replay/step` using `(replay_id, seq)` caching so an alert never double-fires, falls back cleanly to `IndicatorRuntime.compute_window(..., instance_ids=None)` once to warm O(1) tail caches when missing, pushes `alert.triggered` and `alert.state` over WebSockets plus `ReplayStepResponse.alert_events` / `WsReplayTickPayload.alert_events`, and clears transient crossover state cleanly on edits/deletes.
  - Under Option A rewind (`step_back` / `seek`), `AlertRepository.prune_replay_events_after` removes `alert_events` with `bar_time_utc >= replay_time_utc`, recalculates `triggered_count` & last-trigger timestamps, re-arms `once_only` rules whose remaining triggers reach `0`, and broadcasts `alert.state` (`reason="rewound"`).
- **SQLite Persistence & Notifications (`0010_alerts.sql`, `apps/desktop/src/`):**
  - Migration [0010_alerts.sql](../backend/app/db/migrations/0010_alerts.sql) creates `alert_rules` (`ON DELETE CASCADE` on `sessions` and `chart_indicators`) and `alert_events` (`ON DELETE CASCADE` on `sessions`, `ON DELETE SET NULL` on `alert_rules`). REST `/api/v1/alerts` (`GET ""`, `POST ""`, `PATCH /{rule_id}`, `DELETE /{rule_id}`, `POST /events/ack`, `POST /evaluate`) enforces `409 session_read_only` on ended sessions; `DuplicateSessionRequest` includes `copy_alerts` (`True` default).
  - Electron exposes `desktop:notify` (`KandelaDesktopBridge.showNotification`, suppressed when `KANDELA_HEADLESS_TEST=1` or `KANDELA_SUPPRESS_OS_NOTIFICATIONS=1`) alongside Web Audio cues (`alert_ping`, `alert_chime`, `alert_urgent`) and `alert_sound_enabled` / `alert_desktop_enabled` persisted in `TradingSettingsSchema`.
- **Renderer Store, Canvas Overlay & Alerts UI (`apps/renderer/src/alerts/`, `AlertOverlayPrimitive.ts`, `AlertsModal.tsx`, `AlertsTab.tsx`):**
  - `AlertStore` maintains scoped rule/event lists, deduplicates triggers via `seenEventIds`, batches burst deliveries via `ingestTriggeredEventsBatch`, throttles sound/desktop cues, and refreshes cleanly on rewind/WS sync.
  - `AlertOverlayPrimitive` (`ISeriesPrimitive<Time>`) renders horizontal price alert lines and pill tags in Lightweight Charts canvas, supporting vertical tick-snapped drag-to-reprice (`PATCH /api/v1/alerts/{id}`) and double-click editing (`AlertsModal`), paired with `Alerts (Alt+Shift+A)` toolbar button + unread dot, right-click `"Set Alert @ <price>"`, Alert toasts, and `BottomDock` `Alerts` tab (Rules + Log + Mark Read / Clear Log) visible in both Explorer and Sessions.

## Phase 10 Additions (Analytics, Performance Reporting & Trade Journal)

- **Headless Decimal Analytics Engine & Cache (`backend/app/analytics/`, `backend/app/api/analytics.py`):**
  - Strictly decoupled Python `Decimal` analytics layer (`calculator.py`, `metrics.py`, `risk.py`, `breakdowns.py`, `series.py`, `service.py`, `cache.py`, `export.py`) computes every headline statistic, drawdown episode, daily-return `ddof=1` `sqrt(252)` Sharpe/Sortino, exposure interval union, cost share, MAE/MFE stats, 8 dimensional breakdowns (using `display_timezone` DST rules vs configurable UTC session windows), envelope-downsampled equity curves, rolling stats, histograms, and monthly grids without any UI metric math (full formulas in [METRICS.md](METRICS.md)).
  - Running sessions inspect current rewind-adjusted `TradingRuntime` history (`is_live=true`), while ended sessions read persisted `session_trades`/`session_equity`; `AnalyticsCache` keys entries by `(session_id, history_version, display_timezone, settings_hash)` and invalidates automatically on trade changes, Option A rewinds, timezone switches, or settings updates.
  - Token-authenticated `/api/v1/analytics` endpoints serve `/settings`, `/sessions/{id}`, `/strategies` (per-strategy rollups + all-sessions portfolio totals), `/strategies/{name}`, `/all`, `/compare` (2+ session IDs or all runs of a strategy with normalized `%` curves and best/worst matrix), streamed exports (`/export/trades.csv`, `/export/equity.csv`, `/export/results.json`), and `/exports/copy`.
- **SQLite Persistence, Rewind-Safe Journal & Electron Screenshot/PDF IPC (`0011_analytics_and_journal.sql`, `backend/app/journal/`, `apps/desktop/src/main.ts`):**
  - Migration [0011_analytics_and_journal.sql](../backend/app/db/migrations/0011_analytics_and_journal.sql) adds `spread_cost`, `slippage_cost`, and `ambiguous` columns to `session_trades`, plus `trade_journal` (`(session_id, position_id)` unique, tags/mistakes JSON, emotion, confidence rating, setup, screenshot refs, `hidden` flag), `session_review`, and `analytics_settings`.
  - Under Option A rewind, `JournalRepository` hides (`hidden=1`) undone trades rather than deleting them, restores (`hidden=0`) if those `position_id`s reappear, and purges hidden entries & screenshot files on session end/delete. Ended sessions enforce `409 session_read_only` on trading state while keeping journal/review annotations (`PUT/DELETE/POST /api/v1/journal/*`) editable (`optional copy_journal` & `copy_journal_screenshots` on session duplicate; cascade delete cleans `%APPDATA%\KandelaDesk\sessions\<id>\screenshots\`).
  - Electron IPC (`chart:capture-page`, `export:pdf-report`, `export:copy-to-folder`, and updated `dialog:save-file`) captures only the visible chart bounds (`<= cursor_utc`), prints light-themed HTML reports via sandboxed `BrowserWindow.webContents.printToPDF()`, and mirrors every export into `%APPDATA%\KandelaDesk\exports\`.
- **Renderer Results, Journal, Compare & Settings UI (`apps/renderer/src/components/analytics/`, `apps/renderer/src/pages/`):**
  - Full `SessionResultsView` (`Overview`, `Trades`, `Breakdowns`, `Journal`, `Costs & Execution`, `$`/`%` toggle, `Export` menu), `CompareSessionsView`, `DashboardPage` `Strategies` tab, `TradeJournalDrawer` (Markdown-lite preview, autocomplete tags/setups, mistakes checklist, screenshot capture/thumbnail/delete), `HistoryTab` full streamed backend CSV export, and `SettingsPage` `Analytics & Trade Journal` configuration (`Lightweight Charts v5.3.0` Apache-2.0 for curves + zero-dependency Canvas2D renderers under internal MIT attribution).

## Phase 11 Additions (Workspace, Polish & Performance)

- **Appearance-Only Chart Templates (`backend/app/chart_templates/`, `0012_workspace_chart_templates.sql`, `/api/v1/chart-templates`):**
  - Migration [0012_workspace_chart_templates.sql](../backend/app/db/migrations/0012_workspace_chart_templates.sql) adds `chart_templates` plus `sessions.chart_appearance_json` and `chart_symbol_prefs.{auto_scale, appearance_json}` so single-chart appearance (indicators with settings, scale mode/auto/invert, optional candle/background/grid colors, OHLC/indicator/trade-overlay legend toggles) persists across Explorer and Sessions without ever storing or altering drawings or trades.
  - Endpoints `/api/v1/chart-templates` (`GET`, `POST`, `PATCH /{id}`, `POST /{id}/default`, `DELETE /{id}`, `POST /{id}/apply`) work across any symbol or writable session, reject mutations on ended sessions (`409 session_read_only`), restore appearance cleanly on session reopen, and inherit cleanly on session duplicate (`copy_chart_template`).
- **Explorer Watchlist & Phase 13 Extension Point (`GET /api/v1/data/watchlist`, `PUT /api/v1/data/watchlist/favorites`):**
  - Aggregates imported catalog metadata (symbol name, display name, last stored bar close price, UTC start/end range, native resolution, overall quality score) with persisted favorite pins in SQLite settings (`watchlist.favorites`). Live quote streaming stays out of scope behind the typed `LiveQuoteFeedExtension` interface in `shared-types` / [watchlistTypes.ts](../apps/renderer/src/watchlist/watchlistTypes.ts) reserved for Phase 13.
  - Inside active or ended sessions, switching instruments is locked read-only (`symbolLocked`) in both `WatchlistPanel` and `ChartToolbar`; clicking a symbol in Explorer switches the single Explorer chart directly.
- **11-Section Searchable Settings, Migration, Onboarding & Help:**
  - `SettingsPage` organizes workspace configuration into 11 searchable sections (`General`, `Chart`, `Replay`, `Trading`, `Drawings`, `Indicators`, `Alerts`, `Journal / Analytics`, `Data`, `Shortcuts`, `Advanced`) backed by SQLite (`/api/v1/settings/workspace` & `POST /api/v1/settings/reset-section`), with one-time `localStorage` migration (`storageKeys.ts` + `settingsMigration.ts`) for legacy `astra.*` keys.
  - `hotkeys.ts` (`getAllShortcutItems`, `detectAllShortcutConflicts`) validates bindings across all five areas (`Replay`, `Trading`, `Drawings`, `Indicators`, `Alerts`) in both `SettingsPage` and `HelpMenuPopover` -> Shortcuts Cheat Sheet alongside `About & Licenses` and `Open Logs Folder`, paired with a skippable 9-step `OnboardingTourModal` and empty-state hints.
- **Performance, Memory & Real-Data Stability Fixes:**
  - **Backend:** DuckDB connection pooling, Parquet partition pruning & fast range metadata reads (`duckdb_store.py`), bounded caches across `CandleService`, `IndicatorRuntime`, and `FileProvider`, and tightened `test_nfp_proof_real_data_mode` (`>= 80.0%` pass rate and zero `+/-60m` DST-hour errors).
  - **Frontend:** Isolated 60 Hz canvas/overlay tick channels (`OhlcLegend`, `LiveReplayClockCluster`, `IndicatorStore.subscribeTickUpdates`), cached trade marker windows (`ChartStore`/`TradingStore`) and alert metric/FX caches, bounded chart/indicator live window trims (`5,000 -> 4,000` bars), and `liveRef` static-callback refactors across `useChartTradingController` and `ChartPage.tsx` eliminating V8 shared-scope closure retention across 60 bars/s playback.
  - **Resilience:** `BackendSidecarManager` automatic reconnection + `App.tsx` auto-reopen of interrupted active sessions verified under live backend termination, WCAG AA dark/light contrast, `1100x650..1920x1080` (`100/125/150%`) layout checks, and `0` orphan `python.exe` teardown.

---

## 7. Phase 11.1 (KandelaDesk Rename, Safe Migration & GPLv3)

- **Central Branding & Original Iconography:**
  - Single branding/author config in [`branding.ts`](../packages/shared-types/src/branding.ts) (`AUTHOR_NAME`, `COPYRIGHT_LINE`, subtitle `"KandelaDesk - Offline Bar Replay & Backtesting Workstation"`, `BRAND_APP_ID = "com.kandeladesk.desktop"`, `BRAND_EXE_NAME = "KandelaDesk.exe"`).
  - Original `"KD"` candlestick-monogram SVG/PNG/ICO assets (`apps/desktop/assets/icon.*`, `apps/renderer/public/icon.svg`, `BrandMark.tsx`) with zero third-party branding.
  - Workspace package scope renamed to `@kandeladesk/*` (`kandelaDesktop` preload bridge, `kandeladesk` logger namespace, `KandelaError`, `KANDELA_*` env vars with deprecated `ASTRA_*` fallbacks, and relative source-hash baselines independent of workspace parent folder name).
- **Safe First-Launch Data Migration ([`migration.ts`](../apps/desktop/src/migration.ts), [`migration_verify.py`](../backend/app/core/migration_verify.py)):**
  - Detects `%APPDATA%\TradingAstra\` + legacy Chromium `userData` (`Trading Astra`, `@trading-astra/desktop`, `trading-astra`) when `%APPDATA%\KandelaDesk\` does not exist yet (separating Chromium `userData` to `%APPDATA%\KandelaDesk-UserData\` and copying Chromium `Local Storage` / `IndexedDB` / `Preferences` before opening any `BrowserWindow`).
  - Displays `"Migrating your data to KandelaDesk..."` splash with live progress while **copying (never moving)** DBs, Parquet market data, `.json.gz` sessions, caches, backups, exports, logs, and profile storage.
  - Verifies exact file counts & byte sizes, SHA-256 of SQLite DBs & `.json.gz` blobs, SQLite `PRAGMA integrity_check`, session openability, journal/drawings/templates counts, and internal AppData path rewrites while leaving external source CSV paths untouched; writes `migration_marker.json` and leaves source folders untouched.
  - Rolls back partial targets on failure (`.migration.incomplete`, error prompt with **Retry** / **Open logs** / **Quit**), prompts explicitly when both folders exist (never merges silently), stays idempotent on subsequent launches, and exposes **Settings -> Advanced -> Old data from Trading Astra** with typed `DELETE` cleanup only after verified migration.
- **GNU GPLv3 Licensing (`GPL-3.0-or-later`):**
  - Root [`LICENSE`](../LICENSE) (`GNU GENERAL PUBLIC LICENSE Version 3`), `"GPL-3.0-or-later"` metadata across all packages, optional SPDX header convention in [`CODING_RULES.md`](CODING_RULES.md), and [`THIRD_PARTY_LICENSES.md`](../THIRD_PARTY_LICENSES.md) (retaining TradingView Lightweight Charts `Apache-2.0` attribution and documenting that proprietary Phase 13 `MetaTrader5` components are user-installed only).
