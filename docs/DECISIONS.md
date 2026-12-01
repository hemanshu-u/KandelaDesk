# Architecture Decision Log (ADRs)

## ADR-001: Electron + React Renderer + Python FastAPI Sidecar
- **Decision:** Run the desktop shell in Electron with a React/TypeScript renderer, communicating with a localhost-bound Python 3.11+ FastAPI/Uvicorn sidecar via authenticated REST + WebSocket.
- **Why:** Python gives native access to DuckDB, PyArrow, quantitative libraries, and future MT5 Python bindings while keeping core logic headless and unit-testable independently of UI. Electron + Vite provides responsive native Windows packaging and modern UI tooling.

## ADR-002: DuckDB + Partitioned Parquet for Market Data; SQLite for App Metadata
- **Decision:** Store historical 1m bars as Hive-partitioned Parquet (`market/<SYMBOL>/timeframe_base=1m/year=YYYY/month=MM/part-*.parquet`) queried through DuckDB, and store application state (`app_meta`, `settings`, `instruments`, and future sessions/trades) in SQLite (WAL mode, `foreign_keys=ON`) with a custom versioned SQL migration runner.
- **Why:** Columnar Parquet + DuckDB scans tens of millions of OHLCV rows in milliseconds without bloating transactional databases, while SQLite with explicit `.sql` migrations avoids heavyweight ORM coupling in Phase 0 and keeps schema history transparent and deterministic.

## ADR-003: 1-Minute (or Tick) Data as Single Source of Truth
- **Decision:** Store only base granularity (`1m` or future tick) as canonical truth and derive all higher timeframes (`5m`..`1M`) dynamically (implemented in Phase 2).
- **Why:** Pre-aggregated files drift out of sync across providers (confirmed during Phase 0 inspection of `XauUsd bot\data`, where `mt5_exness_XAUUSD_M15/H1/H4` contained daily bars for 2016–2021). One source of truth eliminates cross-timeframe inconsistencies during bar replay and backtesting.

## ADR-004: Single Headless TradingEngine Across All Execution Modes
- **Decision:** Define one `TradingEngine` contract shared by manual replay (Phase 6), automated strategy backtests (Phase 14), and live/paper adapters (Phase 13).
- **Why:** Prevents divergence between manual practice results and automated strategy evaluation, and keeps margin/lot/PnL accounting in one tested module.

## ADR-005: Triple-Layer Windows Sidecar Cleanup
- **Decision:** Combine graceful HTTP shutdown (`/api/v1/system/shutdown`), `taskkill /PID <pid> /T /F` in Electron, a Windows Job Object (`KILL_ON_JOB_CLOSE`), and a Python `kernel32.OpenProcess(SYNCHRONIZE)` parent-PID watchdog (`ASTRA_PARENT_PID`).
- **Why:** On Windows, killing Electron via Task Manager or `TerminateProcess` prevents JS `before-quit` hooks from running, and Uvicorn `--reload` spawns worker subprocesses that outlive parent kills without a Job Object / parent watchdog.

## ADR-006: npm Workspaces and Python `venv` + Pinned `requirements.txt`
- **Decision:** Use `npm` workspaces (`npm 11.16.0`) and `python -m venv` + pinned `backend/requirements.txt` (`Python 3.13.18`) instead of `pnpm` or `uv`.
- **Why:** Neither `pnpm` nor `uv` is installed on the target host, whereas `npm` workspaces and `venv` + `pip` are built-in, explicitly allowed by the tech spec, and require zero global toolchain changes.

## ADR-007: TypeScript 5.9.3 Pin and OpenAPI Contract Generation
- **Decision:** Pin `typescript@5.9.3` (instead of `typescript@7.0.2`) across JS workspaces and generate `packages/shared-types/src/generated/api-schema.ts` via `backend/app/core/schema_export.py` + `openapi-typescript@7.13.0`.
- **Why:** `openapi-typescript@7.13.0` (`^5.x`) and `typescript-eslint@8.74.0` (`<6.1.0`) enforce TypeScript `<6.x` peer constraints. Exporting core Pydantic contract models alongside FastAPI routes ensures REST + domain types stay strictly synchronized with the Python backend.

## ADR-008: Windows `tzdata` Dependency for DuckDB UTC Queries
- **Decision:** Include `tzdata==2026.6` in `backend/requirements.txt`.
- **Why:** On Windows, Python's stdlib `zoneinfo` lacks bundled IANA timezones, causing DuckDB `SET TimeZone = 'UTC'` Parquet reads to raise `InvalidInputException` unless `tzdata` is installed.

## ADR-009: HistData Timezone Handling Note (for Phase 1)
- **Decision:** Record empirical evidence in `DATA_NOTES.md` that the user's `DAT_ASCII_XAUUSD_M1_2020.csv` timestamps reflect **US Eastern local time with DST (`America/New_York`)** (`UTC-5` in January, `UTC-4` in July), not fixed `UTC-5`.
- **Why:** Assuming fixed `UTC-5` silently shifts summer bars by 1 hour; Phase 1 ingestion must provide explicit timezone configuration and DST overlap verification.

## ADR-010: `httpx2` Audit & Phase 1.1 PyPI Verification
- **Decision:** Keep `httpx2==2.16.2` in `backend/requirements.txt` and `pyproject.toml` (`dev` test dependency) rather than switching back to `httpx`.
- **Why (Verified via `pip show` & Live PyPI JSON):**
  - `pip show httpx2`: `Name: httpx2`, `Version: 2.16.2`, `Summary: The next generation HTTP client.`, `Home-page: https://github.com/pydantic/httpx2`, `Author-email: Tom Christie <tom@tomchristie.com>`, `License-Expression: BSD-3-Clause`, `Requires: anyio, httpcore2, idna, truststore`.
  - Live PyPI JSON (`https://pypi.org/pypi/httpx2/2.16.2/json`): Project URL `https://pypi.org/project/httpx2/`, Maintainer/Publisher `"Pydantic Services Inc." <engineering@pydantic.dev>`, release timestamp `2026-11-16T10:12:18.192333Z` (`httpx2-2.16.2-py3-none-any.whl`).
  - Dependents: Used solely by `starlette==1.10.0` (`starlette/testclient.py`, backing FastAPI's `TestClient` in pytest), which imports `httpx2` first and raises `StarletteDeprecationWarning` if legacy `httpx` is used.

## ADR-014: Early-2021 Sub-Daily Hole Fill (`95`/`90` Priority) & NFP Data Preservation (Phase 1.1)
- **Decision:** Add `exness_XAUUSD_H1.csv` (`priority=95`) and `exness_XAUUSD_H4.csv` (`priority=90`) to the initial import profile, and leave stored 2016–2020 `1m` timestamps untouched after running the automated NFP proof.
- **Why:** Assigning `95`/`90` below `1m` (`200`) and `mt5_exness` intraday (`120`/`110`/`100`) fills the `2021-01-01..2021-03-02` sub-daily gap (`958` `1H` bars, `261` `4H` bars) while keeping overlapped `2021-03..2026` coarse rows in Parquet as `is_active = FALSE`. On the 60 NFP releases (`2016–2020`), `59/60` months align without timezone shift (`51/60 = 85.00%` exact peak minute, `8` micro-structure cascades within `-1m..+11m` or NYSE cash open), and only `2019-11-01` exhibits `-60m` (`11:30 UTC`) due to European DST lag; stored data is intentionally preserved pending user review.

### ADR-011: Float64 Price Storage Rounded to Instrument Digits on Import
- **Decision:** Store OHLC and bid/ask quote columns as IEEE-754 `float64` in Parquet, rounding each imported bar price to `instrument.digits` (plus derived spread rounded similarly) during row normalization before validation and Parquet serialization.
- **Why:** DuckDB and PyArrow execute vectorized aggregations, OHLC math, and spread calculations natively on `float64` without fixed-point scaling boilerplate across asset classes whose digits span `2` (`XAUUSD`) through `5` (`EURUSD`), while rounding on import eliminates CSV/Yahoo float tails (e.g., `1651.2300000000002` -> `1651.23`).

### ADR-012: Empirical HistData Timezone Verification Over Static Documentation (`America/New_York` + DST Fall-Back Quarantine)
- **Decision:** Default HistData imports to `America/New_York` (backed by month-by-month UTC reference verification) rather than static fixed `EST` (`UTC-05:00`), and quarantine repeated non-monotonic fallback bars transparently rather than mutating source timestamps silently.
- **Why:** Month-by-month alignment of `DAT_ASCII_XAUUSD_M1_2020.csv` against UTC `exness_XAUUSD_H1.csv` showed seasonal shifts between `UTC-05:00` (winter) and `UTC-04:00` (summer) across 49 of 52 weeks (`confidence=0.974`), proving fixed `EST` would shift April–October data by 1 full hour. Remaining repeated wall-clock fall-back bars on EU DST transition Sundays (`2019-10-27` and `2020-10-25`) are captured as non-monotonic rows in `quarantined_rows` so the user can audit every rejected row.

### ADR-013: Priority Overlap Retention via `is_active` Flag and Derived Quote-Price Spread
- **Decision:** Never delete losing rows when two sources overlap; mark losing rows `is_active = FALSE` inside their source Parquet partitions and filter `is_active = TRUE` in `FileProvider`. For bid/ask sources without an explicit `spread` column (Exness CSVs), compute `spread = round(ask_close - bid_close, digits)` in quote-currency price units (`spread_unit='price'`) and populate `bid_*` / `ask_*`.
- **Why:** Retaining `is_active = FALSE` rows makes overlap priority changes reversible (`PUT /api/v1/data/sources/{id}/priority`) without re-reading raw source files, and storing quote-currency spread consistently alongside `spread_unit` prevents confusion between price units (Exness `0.02`) and broker points (MT5 `20`).

## ADR-015: Structured `daily_candle_anchor` `{tz, time}` Migration & Weekly/Monthly Anchor Semantics
- **Decision:** Migrate `settings.daily_candle_anchor` in `0004_candle_engine.sql` to `{"tz":"America/New_York","time":"17:00"}` when still holding the untouched epoch-seeded Phase 1 placeholder (`'00:00'` with `updated_at_utc = '1970-01-01T00:00:00Z'`), while upgrading customized plain `HH:MM` values to `{"tz":"UTC","time":"<HH:MM>"}` and parsing legacy plain strings safely in `parse_daily_candle_anchor()`. For `1W`, anchors with `hour >= 12` (e.g., `NY 17:00`) open Sunday at `anchor.time`, whereas morning/midnight anchors (`UTC 00:00`, `IST 00:00`) open Monday ISO week at `anchor.time`. For `1M`, monthly buckets open on calendar day `1` in `anchor.tz` at `anchor.time`.
- **Why:** Upgrading only the epoch placeholder respects user-entered values backward-compatibly while defaulting new and unconfigured installs to industry-standard New York `17:00` settlement with exact DST transitions (`23h`/`25h` trading days) and clean alignment between `1D`, `1W`, and `1M` boundaries.

## ADR-016: Two-Stage DuckDB Aggregation, Partition-Pruned `1m`, and Windows-Safe Cache Keys
- **Decision:** Run vectorized DuckDB SQL over active Parquet partitions using two-stage `pre_1h` + `ASOF JOIN` when anchor boundaries are hourly and inputs are sub-hourly (and O(N) epoch hashing for step-aligned intraday frames), write `SNAPPY`-compressed (`ROW_GROUP_SIZE 25000`) cache files keyed by `<tf_enum_name_lower>_<anchor_hash>_v<data_version>.parquet` (`m1` vs `mn1`), and serve native `1m` queries via month-partition-pruned direct Parquet scans instead of duplicating raw `1m` partitions into `cache/candles/`.
- **Why:** On Windows NTFS (`case-insensitive`), using `Timeframe.value` directly (`1m` vs `1M`) causes filename collisions; enum names (`m1` vs `mn1`) are OS-safe. Two-stage `pre_1h` avoids sorting 2M+ rows inside `ASOF JOIN`, and direct month-pruned `1m` reads cut cold latency from `~6.0 s` (copying 21 MB) to `< 0.2 s` while keeping `5m..1M` cold builds under `1.31 s` and warm reads under `0.29 s`.

## ADR-017: Bucket Spread Aggregation and `partial` / `anchor_mismatch` Semantics
- **Decision:** Aggregate `spread` per bucket using `arg_max(spread, time_utc)` (latest non-null spread inside the bucket) while also surfacing `spread_max = max(spread)`. Flag a candle `partial = TRUE` when covered source seconds fall below expected bucket coverage (`< nominal_s` for `1m..4H`, `< 70%` / `> 2h` edge clip for `1D`, `< 48%` / edge mid-week cut tolerating `48h` FX weekend close for `1W`, `< 45%` / edge cut for `1M`), and flag `anchor_mismatch = TRUE` when bars of resolution `>= 1H` do not align evenly to bucket open boundaries (such as UTC-midnight native `1D` under `NY 17:00`).
- **Why:** Recording both last and max spread avoids masking illiquid rollover spikes while preserving representative closing quotes, and market-aware partial thresholds prevent normal weekend closures from falsely flagging healthy FX weeks as partial.

## ADR-018: TradingView Lightweight Charts (Apache-2.0) Behind `CandleFeed` & Chart Store
- **Decision:** Use open-source `lightweight-charts@5.3.0` (Apache-2.0 License, with visible chart attribution and notice) wrapped in `<ChartPane>`, fed strictly via the abstract `CandleFeed` (`loadHistory`, `subscribe`, `reset`) contract and external `ChartStore` (`useSyncExternalStore`). Axis ticks and crosshair labels format live UTC epoch timestamps using `Intl.DateTimeFormat` for the global IANA `displayTimezone`.
- **Why:** Keeping rendering, feed transport/LRU caching, and chart state decoupled lets Phase 3 Replay and Phase 13 live feeds plug straight into `<ChartPane>` with zero UI rewrites, while `Intl`-formatted UTC timestamps render DST-accurately across any timezone without mutating internal timestamps.


## ADR-019: 2021–2026 XAUUSD 1m Backfill Priority, Timezone & Rewind Quarantine (Phase 1.2)
- **Context:** Sixteen newly added HistData XAUUSD 1m CSVs (5 annual `2021–2025` plus 11 monthly `202601–202611`) were verified against Exness UTC `M15`/`H1`/`H4`/`M5` across every overlapping month (`2021-01`..`2026-11`).
- **Decision:** Import all 16 files through `ImportJobManager` at `priority = 190` (strictly below Phase 1's `2016–2020` `priority = 200`, strictly above all fallback Exness `M5`/`15m`/`1H`/`4H`/`1D` sources at `90–150`) using `America/New_York` (`open` timestamp convention), matching `ADR-012` without re-importing existing sources. Keep `spread = NULL` (no spread column present) and record zero-filled volume (`has_volume = 0`), while preserving `out_of_order` and `duplicate_conflict` rewind rows from annual Oct EU-DST transitions (`295` rows across `2021–2025`) and 2026-06..2026-11 micro-rewinds (`2,029` rows) in SQLite quarantine.
- **Consequences:** All `2016-01-03..2026-11-13` trading weeks now have continuous `1m` base data (`3,801,970` active `1m` rows, `XAUUSD` `data_version = 2`), while `82/82` source hashes in `C:\Users\hp\Desktop\XauUsd bot\data` remain bit-for-bit untouched.

## ADR-020: Constant-Phase Candle Grouping, Adaptive Pre-Aggregation & PyArrow Row-Group Cache Reader (Phase 1.2)
- **Context:** Doubling `1m` rows from `1.74M` to `3.80M` exposed two performance bottlenecks under non-hourly anchors such as `IST 00:00` (`+05:30`, `phase = 1800s`): (1) `ep % 3600 == 0` checks disabled O(N) hash grouping and two-stage pre-aggregation, pushing `1H..1M` cold builds to `3.0–4.4s`; (2) DuckDB warm Top-N reads on sorted cache Parquet files still scanned row groups at `130–380 ms`.
- **Decision:** Generalize [resampler.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/candles/resampler.py) to detect any constant phase offset (`len({ep % step}) == 1`) across anchor boundaries for both direct grouping (`M5..H1`) and two-stage sub-hourly pre-aggregation (`H2..MN1`, probing `3600, 1800, 900, 300` while passing `native_rank >= 4` coarse rows unbinned), coalesce `_build_slices_union_sql` per resolution, keep all Parquet caches sorted ascending (`SNAPPY`, `ROW_GROUP_SIZE 25000`), and read sorted caches via PyArrow `ParquetFile` row-group min/max pruning (`23–42 ms` warm across all resampled timeframes, `717–1,046 ms` cold for `15m..1M`, `1,723 ms` cold for `5m` full 10.9-year sort).
- **Consequences:** Zero special-casing by symbol or timezone (`IST 00:00`, `UTC 00:00`, and `NY 17:00` DST all use exact O(N) paths with 100% parity against pure Python).

## ADR-021: Bounded LRU `ReplayWindowStore` & Coalesced `<= 30 Hz` Drift-Corrected Clock (Phase 3)
- **Context:** XAUUSD contains `3.80M` 1-minute bars (`10.9` years). Loading a whole year (~350k+ bars) into Python RAM or pushing 300 unbatched WebSocket frames/s over localhost would bloat heap and flood React renders.
- **Decision:** Keep [ReplayWindowStore](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/replay/window_store.py) strictly behind `DataProvider` (`get_resolution_coverage` + `get_history`), slice disjoint finest-native intervals into `1-day` (`1m`) to `3650-day` (`1D..1M`) chunks cached in an LRU bounded by `max_chunks=6` and `max_bars=25,000`, and coalesce playback in [ReplayEngine](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/replay/engine.py) (`MAX_WS_TICK_HZ = 30.0`) with drift-accumulated scheduling (`steps_to_run` carry-over so zero bars drop on hiccups) plus injectable monotonic clock/sleep functions for deterministic testing.
- **Consequences:** Full-year `2023` seek/step sweeps stay around `~12–16 MB` Python heap delta, and `300 bars/s` delivers all bars losslessly in `<= 30` batched WebSocket frames per second with strictly monotonic `seq`.

## ADR-022: Server-Side Zero-Look-Ahead Cache Prefix + Uncached Live Forming Tail (Phase 3)
- **Context:** Phase 2 Parquet caches (`cache/candles/`) pre-aggregate full-history OHLCV up to `2026-11-27`. Rewinding replay to an earlier date must neither leak future candles/ranges/unavailable notices nor contaminate shared Parquet caches with incomplete forming candles.
- **Decision:** Enforce `as_of_utc` / `replay_id` (`min(replay_time_utc, explicit_as_of)`) server-side across [CandleService](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/candles/service.py) and [chart API routes](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/api/chart.py). Reuse cached Parquet buckets only strictly prior to `curr_b_open` (`get_bucket_bounds(as_of_utc - 1us)`), compute any active tail `[curr_b_open, as_of_utc)` on demand via `aggregate_bars_python` with `forming = (b_close > as_of_utc)` without writing it to disk, and clip `/chart/range` + `/chart/coverage` via `plan_finest_native_slices(..., as_of_utc=...)`. Compute intraday (`5m..1D`) `tail_candle` for `replay.tick` directly from cached `ReplayWindowStore` chunks in RAM (`< 2 ms`) and `1W`/`1M` via `CandleService`.
- **Consequences:** Client tampering cannot retrieve post-cursor candles or future metadata, Parquet caches remain unpolluted, and `1m -> 1H` stepping remains `< 2 ms` end-to-end inside Python.

## ADR-023: Replay UI `CandleFeed` Decoupling, Incremental Canvas Updates & Scoped Shortcuts (Phase 3)
- **Decision:** Implement [ReplayCandleFeed](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/chart/replayFeed.ts) behind the shared `CandleFeed` interface, reverse `mergeSortedBars` precedence in [ChartStore](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/chart/chartStore.ts) so forming bar updates overwrite cleanly, upgrade [ChartPane](file:///c:/Users/hp/Desktop/TradingAstra/apps/renderer/src/components/chart/ChartPane.tsx) to invoke `candleSeries.update()` incrementally on tail updates/appends, detect WS `seq` gaps or reconnects to trigger `/api/v1/replay/state` resync, disable finer timeframes `< native_resolution_at_cursor` in `ChartPage`, and guard keyboard shortcuts (`Space`, `←`, `→`, `Shift+→`, `↑`, `↓`, `Esc`) against firing inside inputs/selects/contentEditable elements.
- **Why:** Reusing `<ChartPane>` via `CandleFeed` keeps chart rendering cleanly separated from simulation logic while delivering responsive frame updates without full chart resets.

## ADR-024: HistData-Only `1m` Single Source of Truth for `XAUUSD` & Exness Retirement (Phase 3.1)
- **Context:** Keeping Exness/MT5 `5m`/`15m`/`1H`/`4H`/`1D` XAUUSD sources alongside HistData `1m` introduced resolution seams, priority juggling, and spread discontinuities (`2026-11-13` `1m -> 5m`, Jan 2021 coarse bridges). The user consolidated all HistData `M1` files (`2016–2026-11-13`, `42` files = `21` CSVs + `21` `.txt` gap logs) into `C:\Users\hp\Desktop\TradingAstra\data`.
- **Decision:** Retire all Exness/MT5 XAUUSD files from active app storage and [run_initial_import.py](file:///c:/Users/hp/Desktop/TradingAstra/scripts/run_initial_import.py). Keep `C:\Users\hp\Desktop\XauUsd bot\data` untouched as an archived external folder (`source_hashes_baseline.json` `archived_sources`), mark `data/` git-ignored and read-only, purge all previous XAUUSD store/cache/seam/quarantine/prefs data atomically, and re-import XAUUSD solely from `data/` as native `1m` at uniform `priority = 200` (`data_version = 4`). Leave `EURUSD` (`1H`) and `BTCUSD` (`15m`) untouched.
- **Consequences:** XAUUSD has zero coarse segments, zero resolution seams, and all higher timeframes (`5m..1M` + `2H`) derive strictly from `1m` via DuckDB/Parquet resampling.

## ADR-025: `NULL` Stored Spread for XAUUSD + Optional Phase 4 Simulated Spread Setting (Phase 3.1)
- **Context:** HistData M1 exports omit bid/ask quotes and spread columns.
- **Decision:** Preserve `spread = NULL` (and `bid_*`/`ask_* = NULL`) in XAUUSD Parquet partitions; never synthesize or impute spread in the data or candle layer. Phase 4 (`TradingEngine` / Backtester) will add an optional user-configured simulated spread setting (default `0`).
- **Consequences:** Historical bars remain truthful to source data (`has_spread = False`), while strategy simulation retains clean explicit spread modeling later.

## ADR-026: Split XAUUSD Historical Timezone Policy (`America/New_York` 2016–2018, Custom `EST5EDT_EU` 2019–2026) (Phase 3.1)
- **Context:** Source-independent Sunday opens, October DST repeat timestamps, archived `exness_XAUUSD_H1.csv` correlations, and BLS NFP spikes proved that HistData switched EST/EDT under US DST in `2016–2018`, then switched EST/EDT on **European DST** transition Sundays (last Sunday of March and last Sunday of October at `01:00 UTC`) in `2019–2026`.
- **Decision:** Implement named custom timezone `EST5EDT_EU` in [timezone_utils.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/ingestion/timezone_utils.py) (with aliases `EU_EASTERN`, `AMERICA/NEW_YORK_EU_DST` and exposure in Import Wizard UI) shifting `Europe/London` `-5h` (`UTC-05:00` EU winter / `UTC-04:00` EU summer). Apply `America/New_York` to `2016–2018` and `EST5EDT_EU` to `2019–2026`.
- **Consequences:** March/October EU-US gap weeks align accurately (`2026-03` correlation `0.3901 -> 0.9920`; `2026-10` `0.7450 -> 0.9982`), and full-range NFP proof (`2016–2026`) improves from `105/130` (`80.77%`) to `111/130` (`85.38%`) with zero DST-hour errors.

## ADR-027: Windowed Micro-Rewind Recovery & Rule `2B` Non-Flat Promotion (Phase 3.1)
- **Context:** `202606–202611` HistData files contain `1,018` `-60s` micro-rewinds producing `2,036` conflicting duplicate timestamps (plus `60` repeated Oct EU fall-back rows per year in `2019–2025` stepping `-59m`).
- **Decision:** Add a streaming `10m` sliding min-heap reorder buffer in [importer.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/ingestion/importer.py). Deduplicate exact OHLC duplicates cleanly (`84` skipped in `2019–2025`), pass large `-59m` out-of-order repeats straight to quarantine (`336` quarantined), and for micro-rewind conflicts apply **Rule `2B`** empirically verified against `exness_XAUUSD_M5_180d.csv` (`99.0%` high, `65.9%` low, `83.7%` close, `82.4%` combined HLC win rate): if the first chronological row is flat (`high == low`) and a conflicting twin has `high > low`, promote the unmodified non-flat row and quarantine the flat twin; otherwise keep chronological first and quarantine conflicts without altering prices.
- **Consequences:** Recovered `879` full non-flat `1m` bars across `202606–202611` (`0` flat-over-non-flat replacements) while preserving full auditability in `quarantined_rows`.

## ADR-028: Atomic Symbol Purge Routine & Sparse-Column Candle Cache Fast Path (Phase 3.1)
- **Context:** Purging `XAUUSD` cleanly before re-import required transactional removal across DuckDB Parquet partitions, SQLite metadata tables, cache files, quarantine artifacts, chart preferences, and replay cursor state. Separately, full-history `5m` cold cache generation initially measured `1,771.2 ms` (`> 1.5s` target).
- **Decision:** Add [purge_symbol_market_data](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/ingestion/purge.py) with staged staging/SQLite transaction + filesystem backup rollback (`DELETE /api/v1/data/symbols/{symbol}`), and skip reading/aggregating `volume`/`spread` columns in [resampler.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/candles/resampler.py) / [service.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/candles/service.py) when active segments have `has_volume = False` or `has_spread = False` alongside single-resolution constant projection.
- **Consequences:** Atomic XAUUSD purge leaves `EURUSD`/`BTCUSD` untouched; `5m` cold build drops to `1,241.1 ms` (`warm 20.8 ms`) and all `1m..1M` timeframes stay below `1.5s` cold / `300 ms` warm.
