# Trading Astra

**Trading Astra** is a Windows desktop application for practicing and backtesting trades on historical market data with a realistic trading account simulator.

> **Current Stage:** Phase 2 — Data Manager + Candle Engine & Chart Viewer (headless DuckDB/Parquet candle resampling across `1m..1M` with DST-aware anchors, range-honesty guards, Parquet cache, interactive TradingView Lightweight Charts™ canvas, Dark/Light themes, Settings UI). Replay, trading, drawing tools, indicators, alerts, and MT5 live integration belong to later phases.

---

## Prerequisites (Windows 10/11)

- **Node.js** 20+ (verified on Node `v26.3.0` / `npm 11.16.0`)
- **Python** 3.11+ (verified on Python `3.13.18`)
- **Git**

---

## Setup & Installation

1. **Install JavaScript workspace dependencies:**
   ```powershell
   npm install
   ```

2. **Create Python virtual environment and install pinned dependencies:**
   ```powershell
   python -m venv backend\.venv
   backend\.venv\Scripts\python.exe -m pip install --upgrade pip
   backend\.venv\Scripts\pip.exe install -r backend\requirements.txt
   ```

3. **Generate shared TypeScript contracts from backend OpenAPI schema:**
   ```powershell
   npm run generate:types
   ```

---

## Running in Development Mode

Starts the Vite React dev server (with Fast Refresh), watches Electron main/preload TypeScript builds, and launches Electron which spawns and supervises the Python FastAPI sidecar (`--reload` enabled):

```powershell
npm run dev
```

---

## Testing, Linting & Type Checking

- **Run all unit & component tests (backend pytest + frontend Vitest):**
  ```powershell
  npm test
  ```
- **Run backend tests only:**
  ```powershell
  npm run test:backend
  ```
- **Run frontend tests only:**
  ```powershell
  npm run test:frontend
  ```
- **Run linters (`eslint` + `ruff`):**
  ```powershell
  npm run lint
  ```
- **Run strict type checks (`tsc --noEmit` across all TS packages + `mypy` strict):**
  ```powershell
  npm run typecheck
  ```
- **Run Windows sidecar lifecycle integration test** (launches the app, verifies `/health` auth & readiness, closes normally, then relaunches and force-kills Electron with `taskkill /F` to confirm **zero** `python.exe` processes remain):
  ```powershell
  npm run test:integration
  ```

---

## Building the Desktop App

- **Build all workspaces (`shared-types`, `renderer`, `desktop`):**
  ```powershell
  npm run build
  ```
- **Build unpacked Windows desktop executable (`apps/desktop/release/win-unpacked/Trading Astra.exe`):**
  ```powershell
  npm run build:app
  ```

---

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Coding Rules](docs/CODING_RULES.md)
- [Folder Map](docs/FOLDER_MAP.md)
- [Data Folder Discovery Notes](docs/DATA_NOTES.md)
- [Architecture Decisions](docs/DECISIONS.md)
- [Phase Roadmap](docs/PHASES.md)
