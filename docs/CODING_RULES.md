# KandelaDesk — Coding Rules

These rules apply permanently across all phases (Phase 0 through Phase 14).

## 1. Domain Invariants
- **No hardcoded symbols:** Never write `if symbol == "XAUUSD": ...` or hardcode digits/pip size/contract size in Python or TypeScript. Always resolve `Instrument` metadata from `InstrumentRegistry`.
- **UTC everywhere internally:** Never construct or persist naive `datetime` objects in backend domain models, database rows, or Parquet files. Use `app.core.timeframes.ensure_utc()` / `utc_now()` / `utc_now_ms()`. Convert to user display timezone only at UI presentation boundaries.
- **Single data pipeline:** Never bypass `DataProvider` to read raw CSV/Parquet/MT5 data inside replay, trading, or charting code.
- **Headless core:** `backend/app/` must never import UI frameworks or Electron/OS windowing concepts.

## 2. Typing & Static Analysis
- **Python 3.11+:** Full type annotations everywhere (`mypy --strict` must pass with 0 errors). Use Pydantic `BaseModel` for wire schemas and domain contracts, and `StrEnum` for closed string sets. Lint with `ruff check`.
- **TypeScript (`strict: true`):** `noImplicitAny`, `strictNullChecks`, `noUncheckedIndexedAccess`, and `noImplicitOverride` are enabled in `tsconfig.base.json`. Never use `any` or non-null assertions (`!`). `tsc --noEmit` and `eslint .` must pass with 0 errors.
- **Schema sync:** Never hand-duplicate backend REST response types in `apps/renderer` or `apps/desktop`. Update Pydantic models and regenerate `packages/shared-types` via `npm run generate:types`.

## 3. Error Handling & Logging
- **REST error envelope:** Every backend failure must flow through `KandelaError` (aliased as `AstraError`) or FastAPI global exception handlers to return `{ "error": { "code", "message", "details": { "request_id", ... } } }`.
- **Request ID correlation:** Preserve/generate `X-Request-ID` on every HTTP call and include it in backend logs (`backend.log`) and frontend `KandelaApiError`.
- **Never crash silently:** Global exception handlers must exist in FastAPI, Electron main (`uncaughtException` / `unhandledRejection` -> `electron.log`), and React (`ErrorBoundary` with "Copy error details").

## 4. Performance & UI Responsiveness
- **Never block the UI thread:** Heavy market parsing, resampling, indicator math, and backtest loops belong in the Python backend (or worker threads/async tasks), never synchronously in Electron main or React render paths.
- **File I/O safety:** Treat user-owned external raw data folders as strictly **read-only** unless explicitly writing to `%APPDATA%\KandelaDesk\`.

## 5. Testing Expectations
- Every backend contract, storage layer, API route, and WebSocket message type must have `pytest` tests using isolated `tmp_path` directories (`KANDELA_DATA_DIR`, with `ASTRA_DATA_DIR` deprecated fallback supported).
- Every frontend API/WS client and major UI shell state must have `Vitest` + React Testing Library coverage.
- Windows sidecar lifecycle changes must pass `npm run test:integration` verifying clean quit AND forced Electron termination leave zero orphan `python.exe` processes.

## 6. Commit Message Style
Use Conventional Commits:
- `feat(phase-N): ...` — new capability or phase milestone
- `fix(scope): ...` — bug fix
- `docs(scope): ...` — documentation updates
- `chore(scope): ...` — tooling, dependencies, CI/scripts
- `test(scope): ...` — tests only

## 7. Copyright & License Headers (Optional for New Files)
- Project-wide license is **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**; see root [`LICENSE`](../LICENSE).
- New source files may optionally include a concise SPDX header at the top (existing files do **not** require a mass header edit):
  - **TypeScript / JavaScript:**
    ```ts
    // SPDX-License-Identifier: GPL-3.0-or-later
    // KandelaDesk - Offline Bar Replay & Backtesting Workstation
    ```
  - **Python:**
    ```python
    # SPDX-License-Identifier: GPL-3.0-or-later
    # KandelaDesk - Offline Bar Replay & Backtesting Workstation
    ```
