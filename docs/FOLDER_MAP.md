# KandelaDesk — Folder Map

> Note: On disk the workspace root holds the monorepo layout directly (package name `kandeladesk` in root `package.json`, scoped packages `@kandeladesk/*`) and works under any parent folder name (e.g. `KandelaDesk/`).

```text
KandelaDesk/
├── VERSION                       Single authoritative semver string synced across JS & Python
├── LICENSE                       GNU General Public License v3.0+
├── THIRD_PARTY_LICENSES.md       Full npm + Python dependency inventory & Phase 12 bundle audit
├── INSTALL.md                    Windows installer, SHA-256 verification & SmartScreen guide
├── RELEASE_CHECKLIST.md          Ordered pre-release verification, build, audit & GitHub steps
├── CHANGELOG.md                  Versioned release history
├── data/                         Read-only XAUUSD HistData M1 source folder (git-ignored; never modify/write into)
├── apps/
│   ├── desktop/                  Electron main + preload + NSIS packaging (TypeScript -> bundled CJS)
│   │   ├── src/main.ts           Window creation, single-instance lock, IPC handlers, recovery sentinel
│   │   ├── src/sidecar.ts        Bundled/dev Python sidecar resolution, port/token, health watch, tree kill
│   │   ├── src/crashHandler.ts   Electron/renderer local crash JSON reports & unexpected-exit sentinel
│   │   ├── src/migration.ts      Verified first-launch TradingAstra -> KandelaDesk migration
│   │   ├── src/preload.ts        Context-isolated window.kandelaDesktop bridge
│   │   ├── src/logger.ts         Electron rotating file logger & path resolver
│   │   └── packaging/installer.nsh  Custom NSIS uninstaller hook (unchecked delete-data option)
│   └── renderer/                 React + Vite SPA (TypeScript strict)
│       ├── src/api/              HTTP client (KandelaApiClient) & WS client (KandelaWebSocketClient)
│       ├── src/chart/            CandleFeed contract, HistoricalCandleFeed, ReplayCandleFeed, ChartStore, anchor presets, overlays/ (TradingChartOverlayPrimitive, DrawingOverlayPrimitive, AlertOverlayPrimitive & types)
│       ├── src/drawings/         Phase 7 DrawingStore (undo/redo, copy/paste, debounced batch autosave), decimal.js drawingMath (time-price anchors, gaps, Magnet, Fib, hit-test) & drawing types
│       ├── src/indicators/       Phase 8 IndicatorStore (catalog/scope/compute sync, O(1) replay tick updates, O(log N) crosshair readouts) & types
│       ├── src/alerts/           Phase 9 AlertStore (scoped CRUD, `(seenEventIds)` batched WS/step dedupe, audio/desktop notification triggers, rewind refresh) & types
│       ├── src/replay/           ReplayStore state machine & display-TZ DD-MM-YYYY HH:MM <-> UTC helpers
│       ├── src/trading/          TradingStore (~15fps throttled row reconciliation & windowed marker cache), decimal.js helpers, chartOverlayMath, Web Audio chimes & alert cues, hotkey matcher
│       ├── src/components/       ErrorBoundary, StartupScreen, Sidebar, StatusBar, AnchorControl, common/, analytics/ (SessionResultsView, CompareSessionsView, TradeJournalDrawer, AnalyticsCanvasCharts, MarkdownLitePreview, printReportHtml), chart/ (ChartToolbar, LeftToolRail, DrawingFloatingToolbar, OhlcLegend, ChartPane, ChartOrderContextMenu, ChartTemplatesPopover, WatchlistPanel, useChartTradingController, useChartDrawingController, BottomDock), data/ (+ ImportGuideCard), help/ (OnboardingTourModal, HelpModals, tourSteps), settings/ (BackupsSettingsPanel, HealthDiagnosticsPanel), alerts/ (AlertsModal), indicators/ (IndicatorsModal, IndicatorSettingsModal, IndicatorLegendOverlay), replay/, sessions/, trading/ (QuickTradeOverlay, TradePanel, OrderTicket, AccountStrip, QuoteBar, OpenPositionsMiniList, OrderConfirmModal, TradingShortcutsPopover, dock/ + ObjectsTab + AlertsTab)
│       ├── src/pages/            ChartPage, DashboardPage, DataPage, SettingsPage, SystemPage
│       ├── src/utils/            Display timezone formatter, DST-aware chart axis/crosshair formatter, layoutPrefs, settingsMigration, wizardPrefs, exportDownload
│       ├── src/watchlist/        Phase 11 Explorer Watchlist sorting, formatting, and Phase 13 live quote feed extension types
│       ├── src/styles/           Dark + Light CSS tokens (tokens.css) + layout (global.css)
│       └── src/test/             Vitest unit/component tests
├── backend/
│   ├── app/
│   │   ├── main.py               FastAPI app factory, lifespan, pre-migration/daily backups, background integrity task
│   │   ├── run_sidecar.py        Sidecar entrypoint, `--verify-migration` frozen CLI mode, crash hooks & Windows Job Object
│   │   ├── core/                 Config/paths, `_version.py`, logging, `crash_reports.py`, `migration_verify.py`, errors, timeframes, watchdog
│   │   ├── backups/              Phase 12 atomic verified ZIP backups, retention pruning, safety-backup restore & export/import
│   │   ├── health/               Phase 12 SQLite/session-checksum/Parquet/file integrity verification & non-destructive repairs
│   │   ├── candles/              Headless DuckDB/Parquet candle engine (alignment, planner, resampler, Parquet cache, CandleService)
│   │   ├── api/                  REST v1 routers (/health, /backups, /system, /settings, /instruments, /data (+ /sample), /chart, /chart-templates, /replay, /trading, /sessions, /drawings, /indicators, /alerts, /analytics, /journal)
│   │   ├── chart_templates/      Phase 11 appearance-only Chart Templates SQLite repository & Pydantic schemas
│   │   ├── analytics/            Phase 10 headless Decimal metrics, risk, 8 breakdowns, downsampled series, cache & streamed CSV/JSON exports
│   │   ├── journal/              Phase 10 SQLite trade journal & session review repository + size/magic-byte validated screenshot storage
│   │   ├── ws/                   WebSocket hub (/ws) with broadcast, envelope schemas, heartbeat/echo, data.import.*, replay.*, trading.*, alert.*
│   │   ├── db/                   SQLite WAL manager, repositories, migration runner + 0001..0012 *.sql migrations
│   │   ├── drawings/             Phase 7 SQLite drawing repository & Pydantic CRUD/batch/defaults schemas
│   │   ├── indicators/           Phase 8 headless calculators (Volume, EMA, RSI), extensible registry, SQLite repository & O(1) replay runtime
│   │   ├── alerts/               Phase 9 headless Decimal alert evaluator (`AlertEvaluatorEngine`), SQLite repository, and replay/WS runtime (`AlertRuntime`)
│   │   ├── market/               DuckDB connection + resolution-aware Parquet store & glob query helper
│   │   ├── providers/            DataProvider ABC, Bar/Capabilities/Coverage models, FileProvider
│   │   ├── ingestion/            Format detector, DST converter, gap-txt parser, TZ verifier, NFP verifier, reconciler, importer, `sample_data.py` (`SAMPLE_XAUUSD`)
│   │   ├── validation/           10-check streaming validator, asset-class/holiday gap rules, quality scorer, exports
│   │   ├── instruments/          Instrument model (`margin_mode`), presets.json, SqliteInstrumentRegistry (with delete guard)
│   │   ├── engine/               Headless Phase 4A/4B/4C TradingEngineCore (models, pricing, costs, risk, conversion, margin, orders, fills, account, events, calculations, scenarios)
│   │   ├── replay/               Headless ReplayEngine, ReplayManager, bounded ReplayWindowStore, ReplayRuntimeHook & CheckpointProvider, SQLite repo
│   │   ├── sessions/             Phase 5 backtest SessionManager, repository, atomic gzip blobs, Decimal validation & summary/equity curves
│   │   └── trading/              Headless Phase 4C TradingRuntime, TradingManager, shared config_builder, thinned checkpoints, command journal, REST Pydantic schemas
│   ├── tests/                    pytest suite (unit, ingestion, NFP proof, candles, replay, Phase 4A/4B/4C engine/runtime/API, Phase 5 sessions, Phase 7 drawings CRUD, Phase 8 indicators math/API/streaming, Phase 9 alerts evaluator/API/rewind, Phase 10 analytics metrics/risk/breakdowns/10k-perf/journal/API)
│   ├── kandeladesk_sidecar.spec  PyInstaller `--onedir` spec (excludes dev tooling, `pyarrow.tests`, `MetaTrader5`)
│   ├── pyproject.toml            Python packaging, ruff, mypy, pytest configuration
│   └── requirements.txt          Pinned backend runtime & dev dependencies
├── packages/
│   └── shared-types/             Shared TS contracts auto-generated from backend OpenAPI JSON & branding metadata
├── docs/                         Architecture, UI layout contract, coding rules, CLEAN_PC_TEST.md, decisions, metrics, USER_GUIDE.md, phases, Phase 12 report & showcase screenshots
├── scripts/                      Dev runner, schema/type generator, version sync, sidecar builder, checksums, license/bundle audit, installed-build E2E QA, benchmark & integration runners
├── package.json                  npm workspaces configuration & top-level scripts
└── README.md                     Install, dev, test, and build guide
```

## Placement Boundaries (What Must NOT Go Where)
- **`apps/renderer/`** MUST NOT contain trading calculations, candle resampling math, direct SQLite/DuckDB access, or hardcoded instrument specs.
- **`apps/desktop/`** MUST NOT duplicate business logic or market data parsing; it owns only windowing, OS shell integration (`openPath`), and sidecar process supervision.
- **`backend/app/`** MUST NOT import UI libraries or depend on Electron/Node.
- **`backend/app/instruments/`** MUST keep preset definitions in JSON data (`presets.json`), never in Python `if/else` symbol branches.
- **`packages/shared-types/src/generated/`** MUST NOT be edited manually; always regenerate via `npm run generate:types`.
- **Market source folders (repo-root `./data/` active git-ignored source, and archived `XauUsd bot\data\`)** MUST NEVER be modified, renamed, moved, or written into by any app code, script, or test; raw imports copy/convert into `%APPDATA%\KandelaDesk\market\` (migrated safely from `%APPDATA%\TradingAstra\`).
