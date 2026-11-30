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
