# Trading Astra — Folder Map

> Note: On disk the workspace root is `TradingAstra/` (package name `trading-astra` in `package.json`), containing the monorepo layout directly without an extra nested subdirectory.

```text
TradingAstra/
├── apps/
│   ├── desktop/                  Electron main + preload (TypeScript -> bundled CJS)
│   │   ├── src/main.ts           Window creation, IPC handlers, crash logging
│   │   ├── src/sidecar.ts        Python sidecar spawn, port/token, health watch, tree kill
│   │   ├── src/preload.ts        Context-isolated window.astraDesktop bridge
│   │   └── src/logger.ts         Electron rotating file logger & path resolver
│   └── renderer/                 React + Vite SPA (TypeScript strict)
│       ├── src/api/              HTTP client (AstraApiClient) & WS client (AstraWebSocketClient)
│       ├── src/components/       ErrorBoundary, StartupScreen, Sidebar, StatusBar, data/ (Wizard, Library, Validation, Registry)
│       ├── src/pages/            SystemPage, DataPage + Phase 2/5 placeholders
│       ├── src/utils/            Display timezone formatter (`Asia/Kolkata` / UTC) & report download helpers
│       ├── src/styles/           CSS theme tokens (tokens.css) + layout (global.css)
│       └── src/test/             Vitest unit/component tests
├── backend/
│   ├── app/
│   │   ├── main.py               FastAPI app factory, lifespan, middleware, error handlers, startup staging cleanup
│   │   ├── run_sidecar.py        Sidecar entrypoint + Windows Job Object / parent watchdog
│   │   ├── core/                 Config/paths, logging, errors, timeframes, watchdog, AlertRule
│   │   ├── api/                  REST v1 routers (/health, /system, /settings, /instruments, /data)
│   │   ├── ws/                   WebSocket hub (/ws) with broadcast, envelope schemas, heartbeat/echo, data.import.*
│   │   ├── db/                   SQLite WAL manager, repositories, migration runner + 0001..0003 *.sql migrations
│   │   ├── market/               DuckDB connection + resolution-aware Parquet store & glob query helper
│   │   ├── providers/            DataProvider ABC, Bar/Capabilities/Coverage models, FileProvider
│   │   ├── ingestion/            Format detector, DST converter, gap-txt parser, TZ verifier, reconciler, streaming importer
│   │   ├── validation/           10-check streaming validator, asset-class/holiday gap rules, quality scorer, exports
│   │   ├── instruments/          Instrument model, presets.json, SqliteInstrumentRegistry (with delete guard)
│   │   ├── engine/               Phase 4 TradingEngine contract + README (no logic yet)
│   │   └── replay/               Phase 3 ReplayClock contract + README (no logic yet)
│   ├── tests/                    pytest suite (28 unit, validation, ingestion, & REST/WS tests)
│   ├── pyproject.toml            Python packaging, ruff, mypy, pytest configuration
│   └── requirements.txt          Pinned backend runtime & dev dependencies
├── packages/
│   └── shared-types/             Shared TS contracts auto-generated from backend OpenAPI JSON
├── docs/                         Architecture, coding rules, data discovery, decisions, phases
├── scripts/                      Dev runner, schema/type generator, sidecar integration test, initial import profile
├── package.json                  npm workspaces configuration & top-level scripts
└── README.md                     Install, dev, test, and build guide
```

## Placement Boundaries (What Must NOT Go Where)
- **`apps/renderer/`** MUST NOT contain trading calculations, candle resampling math, direct SQLite/DuckDB access, or hardcoded instrument specs.
- **`apps/desktop/`** MUST NOT duplicate business logic or market data parsing; it owns only windowing, OS shell integration (`openPath`), and sidecar process supervision.
- **`backend/app/`** MUST NOT import UI libraries or depend on Electron/Node.
- **`backend/app/instruments/`** MUST keep preset definitions in JSON data (`presets.json`), never in Python `if/else` symbol branches.
- **`packages/shared-types/src/generated/`** MUST NOT be edited manually; always regenerate via `npm run generate:types`.
- **External user data folders (e.g. `XauUsd bot\data`)** MUST NEVER be modified or written into; raw imports copy/convert into `%APPDATA%\TradingAstra\market\` starting in Phase 1.
