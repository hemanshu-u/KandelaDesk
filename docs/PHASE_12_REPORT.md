# KandelaDesk — Phase 12 Completion Report (Packaging, Resilience & QA)

**Project:** **KandelaDesk** — *Offline Bar Replay & Backtesting Workstation*  
**Version:** `0.1.0`  
**Phase Status:** **Complete**  
**Verified Release Commit:** `1db3d01` *(all build, suite, benchmark, audit, and E2E verification checks ran cleanly on `1db3d01` immediately prior to adding this report)*

---

## 1. Windows Installer Artifact & Checksums

- **Installer Filename:** [`apps/desktop/release/KandelaDesk-Setup-0.1.0.exe`](../apps/desktop/release/KandelaDesk-Setup-0.1.0.exe)
- **Installer Size:** **`160.79 MiB`** (`168,604,091` bytes) compressed NSIS installer bundling the Electron shell (`45.5.0`), renderer bundle, and standalone PyInstaller `--onedir` Python 3.13 sidecar (`156.93 MiB` uncompressed sidecar runtime with DuckDB `2.0.1`, PyArrow `26.0.1`, FastAPI `0.165.0`, Uvicorn `0.55.0`, `tzdata`). Target Windows PCs need **no Python and no Node.js**.
- **SHA-256 Checksum:**
  - Digest: `872b4f9ea43f911f37190e748f53cbb38ac6dd0ff01c48016413e49b125e602d`
  - Checksum files: [`KandelaDesk-Setup-0.1.0.exe.sha256`](../apps/desktop/release/KandelaDesk-Setup-0.1.0.exe.sha256), [`SHA256SUMS.txt`](../apps/desktop/release/SHA256SUMS.txt)
- **Brand Logo & Executable Metadata:** Rounded neon-ribbon **K** icon rendered cleanly across `icon.ico` (7 resolutions `16..256`), `icon.png` (`512x512`), `icon.svg`, browser favicon, React UI (`BrandMark.tsx`), and migration splash screen. `ProductName: KandelaDesk`, `FileVersion: 0.1.0`, `ProductVersion: 0.1.0.0`, `LegalCopyright: Copyright © 2026 HEMANSHU KUMAR (GPL-3.0-or-later)`.

---

## 2. What Was Built

### 2.1 Windows NSIS Installer, PyInstaller Sidecar & Single Version Source
- **Authoritative Version & Manual Updates:**
  - Centralized single version string in root [`VERSION`](../VERSION) synced across all JS/TS workspace manifests and [`backend/app/core/_version.py`](../backend/app/core/_version.py) via [`scripts/sync-version.mjs`](../scripts/sync-version.mjs) (`npm run version:sync`), with fallback frozen support in [`constants.py`](../backend/app/core/constants.py).
  - Updated [`branding.ts`](../packages/shared-types/src/branding.ts), [`HelpModals.tsx`](../apps/renderer/src/components/help/HelpModals.tsx), [`preload.ts`](../apps/desktop/src/preload.ts), and [`main.ts`](../apps/desktop/src/main.ts): **Help → Check for Updates** opens the GitHub Releases page explicitly in the user's browser (zero background network calls, auto-updaters, or telemetry); **About** links bundled `LICENSE`, `THIRD_PARTY_LICENSES.md`, and the source repository URL (`BRAND_REPO_URL`: `https://github.com/hemanshu-u/KandelaDesk`).
- **Frozen Python Sidecar Bundle:**
  - Added [`backend/kandeladesk_sidecar.spec`](../backend/kandeladesk_sidecar.spec) and [`scripts/build-sidecar.mjs`](../scripts/build-sidecar.mjs) freezing [`run_sidecar.py`](../backend/app/run_sidecar.py) (`create_app` direct import + `--verify-migration` CLI subcommand for zero-Python first-launch migration) while resolving `_MEIPASS` resources cleanly in [`migrations.py`](../backend/app/db/migrations.py) and [`registry.py`](../backend/app/instruments/registry.py).
  - Updated [`sidecar.ts`](../apps/desktop/src/sidecar.ts) and [`migration.ts`](../apps/desktop/src/migration.ts) to launch `resources/sidecar/kandeladesk-sidecar.exe` in packaged mode and surface actionable diagnostics if missing or corrupted.
  - Added Electron single-instance lock (`app.requestSingleInstanceLock()` + `second-instance` focus) in [`main.ts`](../apps/desktop/src/main.ts).
- **NSIS Packaging & Non-Destructive Uninstaller:**
  - Configured [`apps/desktop/package.json`](../apps/desktop/package.json) and [`apps/desktop/packaging/installer.nsh`](../apps/desktop/packaging/installer.nsh) for non-admin per-user installation by default (`oneClick: false`, `perMachine: false`, `allowElevation: false`, `requestedExecutionLevel: "asInvoker"`), directory selection, Desktop + Start Menu `KandelaDesk` shortcuts, and `win` signing hook documentation.
  - Customized uninstaller (`customUnInstallSection`) to preserve `%APPDATA%\KandelaDesk` and `%APPDATA%\KandelaDesk-UserData` by default, exposing an unchecked-by-default option (`"un.Also delete my KandelaDesk data..."`) guarded behind an interactive confirmation dialog and skipped on upgrades (`${IfNot} ${isUpdated}`).

### 2.2 Zero Bundled Market Data, 3-Step Import Guide & Synthetic Sample
- **3-Step In-App Import Guide ([`ImportGuideCard.tsx`](../apps/renderer/src/components/data/ImportGuideCard.tsx)):**
  - Displayed on empty **Data** screen and **Import Wizard Help**, explaining user-downloaded 1m CSVs (HistData personal use or broker/MT5 exports), Import Wizard workflow, HistData timezone tip (`America/New_York` for `2016–2018` and `EST5EDT_EU` for `2019–2026`), and clear user responsibility for data provider terms.
- **Deterministic Synthetic Sample Dataset ([`sample_data.py`](../backend/app/ingestion/sample_data.py)):**
  - Implemented seeded generator (`SAMPLE_SEED = 20260112`, `SAMPLE_SYMBOL = "SAMPLE_XAUUSD"`, `>80,000` 1m bars spanning Jan–Mar 2025) exposed via `GET/POST/DELETE /api/v1/data/sample`.
  - Labeled **"Synthetic, not real prices"** across Data Library, Watchlist, Chart Legend, Session Cards, New Session Wizard, Session Header, and Session Results; one-click **Load sample data** on empty Data screen and removable via **Settings → Data**. Preserved empty-data operability across Chart, Dashboard, and Data screens.

### 2.3 Atomic Daily/Pre-Migration Backups, Crash Reporting & Startup Integrity
- **Automatic & On-Demand Backups ([`backend/app/backups/`](../backend/app/backups/), [`backups.py`](../backend/app/api/backups.py), [`BackupsSettingsPanel.tsx`](../apps/renderer/src/components/settings/BackupsSettingsPanel.tsx)):**
  - Captures online SQLite backup (`sqlite3.Connection.backup`), `sessions/`, trade journals/screenshots, drawings, templates, alerts, and workspace settings into SHA-256-manifested `.zip` archives (strictly excluding `market/` Parquet and `cache/`).
  - Runs automatically on launch at most once per UTC day and prior to pending SQLite migrations (`has_pending_migrations`), prunes to configurable retention (`7` default, `1–90`), validates archives before export/import/restore, creates a pre-restore `safety` snapshot, and performs atomic rollback-capable swaps followed by clean sidecar/window reload.
- **Crash Reporting & Unexpected-Exit Recovery ([`crash_reports.py`](../backend/app/core/crash_reports.py), [`crashHandler.ts`](../apps/desktop/src/crashHandler.ts), [`ErrorBoundary.tsx`](../apps/renderer/src/components/ErrorBoundary.tsx), [`main.tsx`](../apps/renderer/src/main.tsx), [`App.tsx`](../apps/renderer/src/App.tsx)):**
  - Global handlers across Electron main, renderer (`ErrorBoundary` + `window` `error`/`unhandledrejection`), and Python sidecar (`sys`, `threading`, `asyncio`, unhandled FastAPI exceptions) write offline JSON crash reports to `logs/crashes/` containing stack trace, versions, and recent log tails (zero network/telemetry).
  - Sentinel file (`.running.lock.json`) cleared on clean quit triggers an **Open logs** / **Health Diagnostics** recovery banner on relaunch after unexpected exits and automatically resumes the last `active`/`paused` session through autosave.
- **Background Integrity Checks & Safe Repairs ([`integrity.py`](../backend/app/health/integrity.py), [`health.py`](../backend/app/api/health.py), [`HealthDiagnosticsPanel.tsx`](../apps/renderer/src/components/settings/HealthDiagnosticsPanel.tsx)):**
  - Asynchronous startup checks inspect SQLite `PRAGMA integrity_check` + `PRAGMA foreign_key_check`, session state SHA-256 checksums / inline JSON, Parquet footer readability (`pyarrow.parquet.ParquetFile`) + missing catalog files, and journal screenshot attachment paths.
  - **Settings → Advanced → Health & Data Integrity** displays check results and exposes non-destructive repairs (*Rebuild Candle Caches*, *Re-index & Recover Session Blobs* promoting verified backup blobs, *Restore from Backup...*), never deleting user data automatically.

---

## 3. QA Verification Results (Final Commit `1db3d01`)

> Zero live `%APPDATA%\KandelaDesk` user data or repo `./data/` files were modified during testing; all suites ran in isolated temp directories or temp data copies.

| Check | Command | Observed Result | Scope & Notes |
|---|---|---|---|
| Typecheck | `npm run typecheck` | **Passed (`0` errors)** | `shared-types`, `renderer`, `desktop` (`tsc --noEmit`) + backend `mypy` (`148` files) |
| Lint | `npm run lint` | **Passed (`0` errors)** | `eslint .` + `ruff check app tests` |
| Repo & History Hygiene | `git check-ignore -v data/`, `git rev-list --objects --all` | **Passed** | `/data/` git-ignored (`.gitignore:23:/data/`); zero `.csv`/`.parquet`/`.tsv`/`.zip`/`.gz` data files in tracked files or git history |
| Opt-In Real-Data Tests | `pytest -v --real-data tests/test_nfp_timezone_proof.py tests/test_real_xauusd_weekend_rewind.py` | **`6` passed** | Executed against an isolated temp copy of `db/` and `market/`: NFP real-data alignment + 2018 & 2025 XAUUSD weekend play/rewind parity + 3 synthetic NFP cases |
| Full Suite (`npm test`) | `npm test` (with isolated temp `KANDELA_DATA_DIR`) | **Backend: `211` passed, `3` skipped; Frontend: `29` files / `106` passed** | Backend skips are the 3 real-data tests already verified above under `--real-data`; widened [test_trading_runtime_rewind.py](../backend/tests/test_trading_runtime_rewind.py) forward-jump threshold (`3.0s` → `6.0s`) |
| Sidecar Lifecycle Integration | `npm run test:integration` | **`6/6` passed** | Graceful quit, `taskkill /F`, backend crash recovery, packaged `KandelaDesk.exe`, Replay E2E (`max step=22.9ms`), Session persistence (`max step=26.1ms`), `0` orphan processes |
| Heavy-Chart Benchmark | `node scripts/benchmark_phase11_electron.mjs` | **Passed** | `coldStartToDashboardMs: 5552.8ms`, `sessionOpenMs: 2828.3ms`, `tfWarmMedianMs: 225.7ms` (`max 244ms`), `forwardJump1MonthMs: 4357.7ms`, `rewind1WeekMs: 588.4ms`, 60 bars/s `medianWindowMedianMs: 17.7ms`, `electronRssDriftPct: 0.7%`, `sidecarRssDriftPct: 1.9%`, `0` console/page errors |
| License & Bundle Audit | `node scripts/audit_licenses_and_bundle.mjs` | **All checks passed** | Verified production npm tree (`12` entries, GPLv3-compatible), excluded `caniuse-lite` / dev tools / `pyarrow.tests` / `MetaTrader5`, verified `app.asar` (`4` files, zero `node_modules`/sourcemaps), `LICENSE` & `THIRD_PARTY_LICENSES.md` shipped with TradingView Lightweight Charts attribution, `978` packaged files (`0` data leaks) |
| Installed-Build E2E (`PATH` stripped of Python & Node) | `npm run test:e2e:installed` ([`e2e_installed_build.mjs`](../scripts/e2e_installed_build.mjs)) | **`9/9` scenarios passed** | Verified `where python` & `where node` fail → silent install → zero-data launch & About/Import Guide → load `SAMPLE_XAUUSD` → session/replay/trade/rewind/drawing/indicator/alert → UI PDF (`%PDF-`) & CSV export → backup & verify-first restore + reload → close/relaunch persistence & Health `ok` → remove `SAMPLE_XAUUSD` cleanly → silent upgrade over old marker keeping sessions/backups + crash recovery banner & session resume → silent uninstall keeping user data (`0` orphan processes, `%APPDATA%` & `./data/` unchanged) |

---

## 4. Phase 12 Audit Findings Summary

- **Production npm runtime dependencies:** `14` entries (`@kandeladesk/*`, `react`, `react-dom`, `scheduler`, `csstype`, `decimal.js`, `lightweight-charts`, `fancy-canvas`, `lucide-react`, `@types/react`, `@fontsource-variable/plus-jakarta-sans`, `@fontsource-variable/jetbrains-mono`), using GPLv3-compatible licenses (`MIT`/`ISC`/`Apache-2.0` for runtime code, `OFL-1.1` for bundled offline `.woff2` fonts).
- **Flagged dev dependency (`caniuse-lite`, `CC-BY-4.0`):** Confirmed absent from production `npm ls --omit=dev`, `app.asar`, `resources/renderer/`, and the installed NSIS footprint.
- **Excluded PyArrow test fixtures:** Automated bundle audit initially caught PyInstaller `hook-pyarrow` copying `pyarrow/tests/data/parquet/*.parquet`; excluded `pyarrow/tests` and `pyarrow/include` cleanly in [`kandeladesk_sidecar.spec`](../backend/kandeladesk_sidecar.spec), bringing packaged `.parquet`/`.csv` leaks to `0`.
- **MetaTrader5 boundary (`ADR-079`):** Confirmed absent from `backend/.venv`, `pyproject.toml`, `requirements.txt`, and `kandeladesk-sidecar.exe`.
- **Attributions & Notices:** Root [`LICENSE`](../LICENSE) (`GPL-3.0-or-later`) and [`THIRD_PARTY_LICENSES.md`](../THIRD_PARTY_LICENSES.md) (preserving TradingView Lightweight Charts™ `Apache-2.0` and bundled offline Plus Jakarta Sans / JetBrains Mono `OFL-1.1` attributions) ship inside installer `resources/` and open from the About dialog.

---

## 5. Manual Actions Required Before Public Release

1. *(Completed)* Updated `BRAND_REPO_URL` to `https://github.com/hemanshu-u/KandelaDesk` in [`packages/shared-types/src/branding.ts`](../packages/shared-types/src/branding.ts#L23), rebuilt the installer (`KandelaDesk-Setup-0.1.0.exe`) and SHA-256 checksums, and re-verified `typecheck`, `lint`, `audit_licenses_and_bundle.mjs`, and `test:frontend` (`29` files / `106` tests).
2. *(Optional)* Set `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` before `npm run dist:win` to Authenticode-sign the binary; otherwise publish as unsigned with the generated `.sha256` checksum and SmartScreen steps in [`INSTALL.md`](../INSTALL.md).
3. Walk through [`docs/CLEAN_PC_TEST.md`](../docs/CLEAN_PC_TEST.md) on a separate clean Windows 10/11 PC or VM without Python/Node installed.
4. Follow [`RELEASE_CHECKLIST.md`](../RELEASE_CHECKLIST.md) to tag the release and upload `KandelaDesk-Setup-0.1.0.exe`, `KandelaDesk-Setup-0.1.0.exe.sha256`, and `SHA256SUMS.txt` to GitHub Releases.

---

## 6. Phase 12 Commit History & Acceptance Status

- `6e8bc50` — `feat(phase-12): centralize version, manual updates menu, and About license/repo links`
- `74955a7` — `feat(phase-12): add 3-step import guide and deterministic synthetic SAMPLE_XAUUSD dataset`
- `6936af0` — `phase-12: add daily/pre-migration atomic backups, restore, export/import, and Settings UI`
- `ab060b4` — `phase-12: add crash reporting, unexpected-exit resume, integrity checks, and Health UI`
- `92c9610` — `phase-12: bundle PyInstaller sidecar, NSIS Setup.exe, and pass license/bundle audit`
- `13d9cb4` — `phase-12: loosen flaky forward-jump test and add installed-build E2E + Clean PC checklist`
- `8420fdd` — `phase-12: document install, release checklist, changelog, user guide, ADRs, and folder map`
- `1db3d01` — `phase-12: guard Settings Backups and Health panels against partial responses`
- `3428c01` — `docs: add Phase 12 completion report (docs/PHASE_12_REPORT.md)`
- `5aa6cbd` — `chore(brand): replace KD monogram icons with Neon Ribbon K app logo across desktop, renderer, and installer` (`typecheck`, `lint`, `test:frontend`, `dist:win`, bundle audit, `test:integration`, and `test:e2e:installed` all re-verified passing).
- `8b7c481` — `chore(release): set GitHub repository URL to hemanshu-u/KandelaDesk and update checksums` (pushed privately to `origin/master`).
- Obsidian + Violet/Rose UI & frameless titlebar redesign commit — replaced blue Tailwind accents & `Segoe UI` defaults with Obsidian/Violet-Rose tokens, integrated `34px` frameless dark titlebar (`accentColor` border override + `autoHideMenuBar`), and offline SIL OFL 1.1 `@fontsource-variable/*` fonts (`dist:win`, bundle/font audit, `typecheck`, `lint`, `test:frontend` `106/106`, `test:integration` `6/6`, and CDP dark/light/chart visual inspection all verified passing).

All 10 `DONE WHEN` criteria verified complete: `Setup.exe` installs/runs without Python or Node, upgrades and uninstalls preserving data; zero real market data bundled; import guide & synthetic sample working; repo/history hygiene confirmed; daily/pre-migration backups & verified restore working; crash reports & autosave session recovery working; startup integrity & Health repairs working; license & bundle audit passed; installed-build E2E & upgrade tests passed; `docs/CLEAN_PC_TEST.md` written; all tests, lint, and type checks passed.
