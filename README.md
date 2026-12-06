# KandelaDesk

**KandelaDesk - Offline Bar Replay & Backtesting Workstation**

An offline-first Windows desktop application for practicing and backtesting trades on historical market data with bar-by-bar replay, deterministic execution simulation, charting, analytics, and trade journaling.

> **Current Stage:** Phase 11.1 Complete — Data Manager, Candle Engine (`1m..1M`), Deterministic Replay & Trading Engine, Drawing Tools, Indicators, Alerts, Analytics & Journal, Chart Templates, Explorer Watchlist, 11-Section Settings, Brand Rename (`KandelaDesk`), Safe Data Migration (`%APPDATA%\TradingAstra\` -> `%APPDATA%\KandelaDesk\`), and `GPL-3.0-or-later` licensing. MT5 live integration and strategy automation belong to Phases 13–14.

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
- **Build unpacked Windows desktop executable (`apps/desktop/release/win-unpacked/KandelaDesk.exe`):**
  ```powershell
  npm run build:app
  ```

---

## License

KandelaDesk is free software licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**. See [`LICENSE`](LICENSE) for the full license text and [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) for open-source dependency attributions (including TradingView Lightweight Charts™, Apache License 2.0). Note that any future proprietary broker connectors (such as the optional MetaTrader5 Python package planned for Phase 13) are not bundled and must be installed separately by the user.

---

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Coding Rules](docs/CODING_RULES.md)
- [Folder Map](docs/FOLDER_MAP.md)
- [Data Folder Discovery Notes](docs/DATA_NOTES.md)
- [Architecture Decisions](docs/DECISIONS.md)
- [Phase Roadmap](docs/PHASES.md)
