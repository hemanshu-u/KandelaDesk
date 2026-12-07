# KandelaDesk

**KandelaDesk — Offline Bar Replay & Backtesting Workstation**

An offline-first Windows desktop application for practicing and backtesting trades on historical market data with bar-by-bar replay, deterministic execution simulation, charting, analytics, and trade journaling.

<p>
  <a href="https://github.com/hemanshu-u/KandelaDesk/releases/download/v0.1.0/KandelaDesk-Setup-0.1.0.exe">
    <img src="docs/assets/download-button.svg" alt="Download KandelaDesk v0.1.0 for Windows" height="48">
  </a>
  &nbsp;&nbsp;
  <a href="https://kandela.yourtradebook.com">
    <img src="docs/assets/website-button.svg" alt="Visit KandelaDesk website" height="48">
  </a>
</p>

<sub>Windows 10/11 (64-bit) · <code>160.79 MiB</code> · <a href="https://github.com/hemanshu-u/KandelaDesk/releases/download/v0.1.0/KandelaDesk-Setup-0.1.0.exe.sha256">SHA-256 Checksum</a> · <a href="INSTALL.md">SmartScreen &amp; Install Guide</a> · <a href="https://github.com/hemanshu-u/KandelaDesk/releases">All Releases</a></sub>

> **100% Offline & Open Source (`v0.1.0`):** Standalone Windows installer (`KandelaDesk-Setup-0.1.0.exe` with bundled Python sidecar), zero telemetry, zero bundled real market data (+ 3-step CSV/MT5 import guide & `SAMPLE_XAUUSD` synthetic demo), atomic local backups, crash recovery, and startup data-integrity diagnostics.

---

## End-User Installation (Windows 10/11)

End users **do not** need Python, Node.js, or Git. Download `KandelaDesk-Setup-<version>.exe` from [GitHub Releases](https://github.com/hemanshu-u/KandelaDesk/releases) and follow [`INSTALL.md`](INSTALL.md) (including SHA-256 verification and Windows SmartScreen guidance for unsigned open-source builds).

---

## Screenshots *(Captured on Built-In Synthetic `SAMPLE_XAUUSD` Data)*

| Obsidian Dark Workspace | Alabaster Light Workspace |
|---|---|
| ![Chart Workspace (Dark)](docs/screenshots/chart-workspace-dark.png) | ![Chart Workspace (Light)](docs/screenshots/chart-workspace-light.png) |
| ![Dashboard (Dark)](docs/screenshots/dashboard-dark.png) | ![Dashboard (Light)](docs/screenshots/dashboard-light.png) |
| ![Session Analytics (Dark)](docs/screenshots/analytics-results-dark.png) | ![Data Library & Sample Dataset (Dark)](docs/screenshots/data-library-dark.png) |

---

## Developer Prerequisites (Building from Source on Windows 10/11)

- **Node.js** 20+ (verified on Node `v26.3.0` / `npm 11.16.0`)
- **Python** 3.11+ (verified on Python `3.13.18`)
- **Git**

---

## Developer Setup & Running from Source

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

3. **Generate shared TypeScript contracts from backend OpenAPI schema & run dev mode:**
   ```powershell
   npm run generate:types
   npm run dev
   ```

> **Note on Market Data & Screenshots:** KandelaDesk ships **zero real market data** (HistData, Exness, or broker CSVs). Use **Load sample data** (`SAMPLE_XAUUSD`, labeled *Synthetic, not real prices*) on the empty **Data** screen for demos, onboarding, and documentation screenshots, or import your own CSV/MT5 exports using the 3-step in-app guide.

---

## Testing, Linting & Packaging

- **Run all unit & component tests (backend `pytest` + frontend `Vitest`):** `npm test`
- **Run strict type checks (`tsc --noEmit` + `mypy --strict`):** `npm run typecheck`
- **Run linters (`eslint .` + `ruff check`):** `npm run lint`
- **Run Windows sidecar integration tests:** `npm run test:integration`
- **Build unpacked desktop app (`apps/desktop/release/win-unpacked/`):** `npm run build:app`
- **Build Windows NSIS Installer (`apps/desktop/release/KandelaDesk-Setup-<version>.exe` + SHA-256):** `npm run dist:win`
- **Run license & bundle audit:** `node scripts/audit_licenses_and_bundle.mjs`
- **Run automated installed-build E2E test (clean temp profile, no Python/Node on `PATH`):** `npm run test:e2e:installed`

---

## License

KandelaDesk is free software licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**. See [`LICENSE`](LICENSE) for the full license text and [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) for audited open-source dependency attributions (including TradingView Lightweight Charts™, Apache License 2.0). Proprietary broker connectors (such as the optional `MetaTrader5` package planned for Phase 13) are **never** bundled and remain user-installed.

---

## Documentation

- [Installation Guide](INSTALL.md)
- [User Guide](docs/USER_GUIDE.md)
- [Release Checklist](RELEASE_CHECKLIST.md)
- [Clean-PC Manual QA Checklist](docs/CLEAN_PC_TEST.md)
- [Changelog](CHANGELOG.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Architecture Decisions](docs/DECISIONS.md)
- [Folder Map](docs/FOLDER_MAP.md)
- [Phase Roadmap](docs/PHASES.md)
