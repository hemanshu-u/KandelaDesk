# Third-Party Licenses — KandelaDesk

**KandelaDesk** is released under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**. See [`LICENSE`](LICENSE).

This inventory was generated from the exact installed `node_modules` and `backend/.venv` package metadata and verified against the packaged Phase 12 Windows installer (`app.asar`, `resources/renderer/`, `resources/sidecar/_internal/`).

---

## 1. Key Runtime Attributions (Preserved Notices)

| Component | Version | License | Role & Attribution Note |
|---|---|---|---|
| **TradingView Lightweight Charts™** (`lightweight-charts`) | `5.3.0` | `Apache-2.0` | Canvas OHLC/volume/indicator financial charting library by TradingView, Inc. (visible chart & Settings/About attributions preserved; `Apache-2.0` is compatible with `GPL-3.0-or-later`). |
| **decimal.js** | `10.6.0` | `MIT` | Exact base-10 arithmetic for renderer price/lot/margin display formatting. |
| **Lucide React** (`lucide-react`) | `1.85.0` | `ISC` | Original vector UI icons across toolbars, dock, settings, and workspace navigation. |
| **Plus Jakarta Sans** (`@fontsource-variable/plus-jakarta-sans`) | `5.3.1` | `OFL-1.1` | Bundled offline variable UI font (Copyright 2020 The Plus Jakarta Sans Project Authors; shipped as local `.woff2` font assets per SIL OFL 1.1 / GPLv3 font aggregation). |
| **JetBrains Mono** (`@fontsource-variable/jetbrains-mono`) | `5.3.1` | `OFL-1.1` | Bundled offline variable tabular monospace font for OHLC prices, financial metrics, and timestamps (Copyright 2020 The JetBrains Mono Project Authors; shipped as local `.woff2` font assets per SIL OFL 1.1 / GPLv3 font aggregation). |
| **Electron / Chromium / React / Vite** | `45.5.0` / `19.3.1` / `8.4.0` | `MIT` / Chromium BSD-style | Cross-platform desktop shell, UI framework, and bundler (`LICENSES.chromium.html` ships beside the Electron executable). |
| **Python 3.13 Runtime & OpenSSL 3** | `3.13.18` | `PSF-2.0` / `Apache-2.0` | Embedded via PyInstaller (`GPL-2.0-or-later WITH Bootloader-exception`, build-time freezer only — excluded from runtime sidecar). |
| **FastAPI / Pydantic / Starlette / Uvicorn** | `0.165.0` / `2.14.4` / `1.10.0` / `0.55.0` | `MIT` / `BSD-3-Clause` | Localhost REST & WebSocket Python sidecar runtime. |
| **DuckDB / Apache Arrow (PyArrow) / tzdata / SQLite** | `2.0.1` / `26.0.1` / `2026.6` / stdlib | `MIT` / `Apache-2.0` / `Public Domain` | Columnar Parquet analytics, timezone database, and embedded WAL relational storage. |
| **KandelaDesk AnalyticsCanvasCharts** | Internal | `GPL-3.0-or-later` | Zero-dependency internal HTML5 Canvas2D breakdown/histogram charts covered under KandelaDesk `GPL-3.0-or-later`. |

---

## 2. GPLv3 Compatibility Review & Phase 12 Bundle Audit

- **Shipped npm runtime packages (`npm ls --omit=dev`):** `14` entries (`react`, `react-dom`, `scheduler`, `csstype`, `decimal.js`, `lightweight-charts`, `fancy-canvas`, `lucide-react`, `@fontsource-variable/plus-jakarta-sans`, `@fontsource-variable/jetbrains-mono`, plus workspace packages) — code libraries use `MIT`/`ISC`/`Apache-2.0`, and bundled offline `.woff2` typefaces use `OFL-1.1` (SIL Open Font License 1.1, aggregated standalone font assets compatible with GPLv3 bundling).
- **Dev-only `caniuse-lite` (`CC-BY-4.0`) verification:** Confirmed **NOT present** in production `npm ls --omit=dev`, `app.asar`, `resources/renderer/`, or installed files. Build-time CSS tooling only.
- **Total scanned workspace `node_modules` (including dev tools):** `519` (`1` dev-only flagged `caniuse-lite`, excluded from installer).
- **Shipped Python runtime & transitive dependencies:** `fastapi`, `starlette`, `uvicorn`, `httptools`, `websockets`, `watchfiles`, `click`, `anyio`, `h11`, `idna`, `pydantic`, `pydantic_core`, `pydantic-settings`, `python-dotenv`, `PyYAML`, `annotated-doc`, `annotated-types`, `typing_extensions`, `typing-inspection`, `duckdb`, `pyarrow`, `tzdata` — all use `MIT`, `BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`, `PSF-2.0`, or `MPL-2.0`, all **GPLv3-compatible**.
- **Excluded dev/build Python packages & test fixtures:** `pytest`, `mypy`, `ruff`, `httpx`, `httpx2`, `httpcore`, `httpcore2`, `Pygments`, `iniconfig`, `pluggy`, `pyinstaller`, `setuptools`, `pefile`, `altgraph`, `pywin32-ctypes`, `pyarrow.tests`, and `pyarrow/include` are explicitly excluded from the PyInstaller sidecar bundle.
- **Proprietary External Dependency Planned for Phase 13 (`MetaTrader5` Python package):** **Confirmed NOT installed and NEVER bundled.** The `MetaTrader5` Python package carries proprietary terms from MetaQuotes Ltd that are incompatible with GPLv3 bundling. Per `ADR-079`, Phase 13 MT5 live integration will remain optional and require end users to install `MetaTrader5` directly into their environment at runtime rather than redistributing it with KandelaDesk installers or releases.

### Flagged / Non-Standard License Entries Resolved

| Ecosystem | Package | Version | License | Resolution |
|---|---|---|---|---|
| npm | `caniuse-lite` | `1.0.30001829` | `CC-BY-4.0` | Dev build-time browserlist data only — confirmed excluded from installer (`app.asar` & `renderer/`) via `scripts/audit_licenses_and_bundle.mjs`. |

---

## 3. Direct JS/TS Workspace Dependencies

| Package (Workspace) | Version | Category | License |
|---|---|---|---|
| `@eslint/js (.)` | `10.0.1` | Dev / Tooling | `MIT` |
| `concurrently (.)` | `10.0.7` | Dev / Tooling | `MIT` |
| `esbuild (.)` | `0.28.2` | Dev / Tooling | `MIT` |
| `eslint (.)` | `10.16.0` | Dev / Tooling | `MIT` |
| `eslint-plugin-react-hooks (.)` | `7.1.1` | Dev / Tooling | `MIT` |
| `eslint-plugin-react-refresh (.)` | `0.5.8` | Dev / Tooling | `MIT` |
| `openapi-typescript (.)` | `7.13.0` | Dev / Tooling | `MIT` |
| `typescript (.)` | `5.9.3` | Dev / Tooling | `Apache-2.0` |
| `typescript-eslint (.)` | `8.74.0` | Dev / Tooling | `MIT` |
| `wait-on (.)` | `9.5.1` | Dev / Tooling | `MIT` |
| `@fontsource-variable/jetbrains-mono (apps/renderer)` | `5.3.1` | Runtime (Bundled `.woff2` Font Assets) | `OFL-1.1` |
| `@fontsource-variable/plus-jakarta-sans (apps/renderer)` | `5.3.1` | Runtime (Bundled `.woff2` Font Assets) | `OFL-1.1` |
| `decimal.js (apps/renderer)` | `10.6.0` | Runtime | `MIT` |
| `lightweight-charts (apps/renderer)` | `5.3.0` | Runtime | `Apache-2.0` |
| `lucide-react (apps/renderer)` | `1.85.0` | Runtime | `ISC` |
| `react (apps/renderer)` | `19.3.1` | Runtime | `MIT` |
| `react-dom (apps/renderer)` | `19.3.1` | Runtime | `MIT` |
| `@testing-library/jest-dom (apps/renderer)` | `8.0.0` | Dev / Tooling | `MIT` |
| `@testing-library/react (apps/renderer)` | `16.3.3` | Dev / Tooling | `MIT` |
| `@types/react (apps/renderer)` | `19.3.3` | Dev / Tooling | `MIT` |
| `@types/react-dom (apps/renderer)` | `19.3.0` | Dev / Tooling | `MIT` |
| `@vitejs/plugin-react (apps/renderer)` | `6.3.0` | Dev / Tooling | `MIT` |
| `jsdom (apps/renderer)` | `31.0.1` | Dev / Tooling | `MIT` |
| `vite (apps/renderer)` | `8.4.0` | Dev / Tooling | `MIT` |
| `vitest (apps/renderer)` | `5.1.2` | Dev / Tooling | `MIT` |
| `@types/node (apps/desktop)` | `26.6.11` | Dev / Tooling | `MIT` |
| `electron (apps/desktop)` | `45.5.0` | Dev / Tooling | `MIT` |
| `electron-builder (apps/desktop)` | `26.18.0` | Dev / Tooling | `MIT` |
| `esbuild (apps/desktop)` | `0.28.2` | Dev / Tooling | `MIT` |

---

## 4. Python Dependencies (`backend/.venv`)

| Package | Version | License | GPLv3 Compatibility |
|---|---|---|---|
| `annotated-doc` | `0.0.7` | `MIT` | Compatible (GPLv3-compatible) |
| `annotated-types` | `0.8.0` | `MIT` | Compatible (GPLv3-compatible) |
| `anyio` | `4.16.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ast_serialize` | `0.13.1` | `MIT` | Compatible (GPLv3-compatible) |
| `certifi` | `2026.11.20` | `MPL-2.0` | Compatible (GPLv3-compatible) |
| `click` | `8.5.1` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `colorama` | `0.4.6` | `BSD` | Compatible (GPLv3-compatible) |
| `duckdb` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `fastapi` | `0.165.0` | `MIT` | Compatible (GPLv3-compatible) |
| `h11` | `0.16.0` | `MIT` | Compatible (GPLv3-compatible) |
| `httpcore` | `1.0.9` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `httpcore2` | `2.16.2` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `httptools` | `0.9.0` | `MIT` | Compatible (GPLv3-compatible) |
| `httpx` | `0.29.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `httpx2` | `2.16.2` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `idna` | `3.20` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `iniconfig` | `2.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `librt` | `0.17.0` | `MIT` | Compatible (GPLv3-compatible) |
| `mypy` | `2.4.1` | `MIT` | Compatible (GPLv3-compatible) |
| `mypy_extensions` | `1.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `opentelemetry-api` | `1.45.2` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `packaging` | `26.4` | `Apache-2.0 OR BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `pathspec` | `1.1.1` | `MPL-2.0` | Compatible (GPLv3-compatible) |
| `pip` | `26.3` | `MIT` | Compatible (GPLv3-compatible) |
| `pluggy` | `1.7.0` | `MIT` | Compatible (GPLv3-compatible) |
| `pyarrow` | `26.0.1` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `pydantic` | `2.14.4` | `MIT` | Compatible (GPLv3-compatible) |
| `pydantic-settings` | `2.16.3` | `MIT` | Compatible (GPLv3-compatible) |
| `pydantic_core` | `2.50.5` | `MIT` | Compatible (GPLv3-compatible) |
| `Pygments` | `2.21.0` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `pytest` | `9.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `python-dotenv` | `1.2.4` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `PyYAML` | `6.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `ruff` | `0.17.6` | `MIT` | Compatible (GPLv3-compatible) |
| `starlette` | `1.10.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `truststore` | `0.10.5` | `MIT` | Compatible (GPLv3-compatible) |
| `typing-inspection` | `0.4.5` | `MIT` | Compatible (GPLv3-compatible) |
| `typing_extensions` | `4.16.0` | `PSF-2.0` | Compatible (GPLv3-compatible) |
| `tzdata` | `2026.6` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `uvicorn` | `0.55.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `watchfiles` | `1.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `websockets` | `17.4` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |

### Python License Summary Counts

- `Apache-2.0`: 3
- `Apache-2.0 OR BSD-2-Clause`: 1
- `BSD`: 1
- `BSD-2-Clause`: 1
- `BSD-3-Clause`: 10
- `MIT`: 23
- `MPL-2.0`: 2
- `PSF-2.0`: 1

---

## 5. Full npm Dependency Tree (`node_modules`)

### npm License Summary Counts

- `(MIT OR CC0-1.0)`: 2
- `(WTFPL OR MIT)`: 1
- `0BSD`: 1
- `Apache-2.0`: 27
- `BSD-2-Clause`: 13
- `BSD-3-Clause`: 19
- `BlueOak-1.0.0`: 12
- `CC-BY-4.0`: 1
- `ISC`: 43
- `MIT`: 395
- `MPL-2.0`: 2
- `Python-2.0`: 1
- `WTFPL`: 1
- `WTFPL OR ISC`: 1

<details>
<summary>Click to expand all 519 installed npm packages</summary>

| Package | Version | License | GPLv3 Compatibility |
|---|---|---|---|
| `@adobe/css-tools` | `4.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/code-frame` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/compat-data` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/core` | `7.29.16` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/generator` | `7.29.16` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-compilation-targets` | `7.29.13` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-globals` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-module-imports` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-module-transforms` | `7.29.16` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-string-parser` | `7.29.15` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-validator-identifier` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helper-validator-option` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/helpers` | `7.29.16` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/parser` | `7.29.15` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/runtime` | `7.29.16` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/template` | `7.29.7` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/traverse` | `7.29.16` | `MIT` | Compatible (GPLv3-compatible) |
| `@babel/types` | `7.29.15` | `MIT` | Compatible (GPLv3-compatible) |
| `@cacheable/memory` | `2.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@cacheable/utils` | `2.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron-internal/extract-zip` | `1.0.10` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/asar` | `3.4.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/fuses` | `1.8.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/get` | `3.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/get` | `5.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/notarize` | `2.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/osx-sign` | `1.3.3` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `@electron/rebuild` | `4.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/universal` | `2.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@electron/windows-sign` | `1.2.2` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `@esbuild/win32-x64` | `0.28.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@eslint-community/eslint-utils` | `4.10.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@eslint-community/regexpp` | `4.12.4` | `MIT` | Compatible (GPLv3-compatible) |
| `@eslint/config-array` | `0.23.7` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@eslint/config-helpers` | `0.7.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@eslint/core` | `1.2.1` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@eslint/js` | `10.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@eslint/object-schema` | `3.0.5` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@eslint/plugin-kit` | `0.7.3` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@exodus/bytes` | `1.16.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@hapi/address` | `5.1.1` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `@hapi/formula` | `3.0.2` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `@hapi/hoek` | `11.0.7` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `@hapi/pinpoint` | `2.0.1` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `@hapi/tlds` | `1.1.7` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `@hapi/topo` | `6.0.2` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `@humanfs/core` | `0.19.2` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@humanfs/node` | `0.16.8` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@humanfs/types` | `0.15.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@humanwhocodes/module-importer` | `1.0.1` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@humanwhocodes/retry` | `0.4.3` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@isaacs/fs-minipass` | `4.0.1` | `ISC` | Compatible (GPLv3-compatible) |
| `@isaacs/nonrecursive-glob-match` | `1.1.0` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `@jridgewell/gen-mapping` | `0.3.13` | `MIT` | Compatible (GPLv3-compatible) |
| `@jridgewell/remapping` | `2.3.5` | `MIT` | Compatible (GPLv3-compatible) |
| `@jridgewell/resolve-uri` | `3.1.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@jridgewell/sourcemap-codec` | `1.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@jridgewell/trace-mapping` | `0.3.31` | `MIT` | Compatible (GPLv3-compatible) |
| `@keyv/bigmap` | `1.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@keyv/serialize` | `1.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@malept/cross-spawn-promise` | `2.0.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `@malept/flatpak-bundler` | `0.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@noble/hashes` | `1.8.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@oxc-project/types` | `0.160.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@peculiar/asn1-schema` | `2.11.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@peculiar/json-schema` | `1.1.12` | `MIT` | Compatible (GPLv3-compatible) |
| `@peculiar/utils` | `2.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@peculiar/webcrypto` | `1.7.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@redocly/ajv` | `8.11.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@redocly/config` | `0.22.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@redocly/openapi-core` | `1.34.24` | `MIT` | Compatible (GPLv3-compatible) |
| `@rolldown/binding-win32-x64-msvc` | `1.3.4` | `MIT` | Compatible (GPLv3-compatible) |
| `@rolldown/pluginutils` | `1.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@sindresorhus/is` | `4.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@standard-schema/spec` | `1.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@szmarczak/http-timer` | `4.0.6` | `MIT` | Compatible (GPLv3-compatible) |
| `@testing-library/dom` | `10.4.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@testing-library/jest-dom` | `8.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@testing-library/react` | `16.3.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/aria-query` | `5.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/cacheable-request` | `6.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/chai` | `5.2.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/debug` | `4.1.13` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/deep-eql` | `4.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/esrecurse` | `4.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/estree` | `1.0.11` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/fs-extra` | `9.0.13` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/http-cache-semantics` | `4.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/json-schema` | `7.0.15` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/keyv` | `3.1.4` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/ms` | `2.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/node` | `24.19.4` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/node` | `26.6.11` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/react` | `19.3.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/react-dom` | `19.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@types/responselike` | `1.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/eslint-plugin` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/parser` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/project-service` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/scope-manager` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/tsconfig-utils` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/type-utils` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/types` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/typescript-estree` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/utils` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@typescript-eslint/visitor-keys` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@vitejs/plugin-react` | `6.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `@vitest/mocker` | `5.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@vitest/spy` | `5.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `@xmldom/xmldom` | `0.8.15` | `MIT` | Compatible (GPLv3-compatible) |
| `abbrev` | `4.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `acorn` | `8.19.0` | `MIT` | Compatible (GPLv3-compatible) |
| `acorn-jsx` | `5.3.2` | `MIT` | Compatible (GPLv3-compatible) |
| `agent-base` | `6.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `agent-base` | `7.1.4` | `MIT` | Compatible (GPLv3-compatible) |
| `ajv` | `6.15.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ajv` | `8.20.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ansi-colors` | `4.1.3` | `MIT` | Compatible (GPLv3-compatible) |
| `ansi-regex` | `5.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `ansi-regex` | `6.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ansi-styles` | `4.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ansi-styles` | `5.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ansi-styles` | `6.2.3` | `MIT` | Compatible (GPLv3-compatible) |
| `app-builder-lib` | `26.18.0` | `MIT` | Compatible (GPLv3-compatible) |
| `argparse` | `2.0.1` | `Python-2.0` | Compatible (GPLv3-compatible) |
| `aria-query` | `5.3.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `asn1js` | `3.1.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `assertion-error` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `async` | `3.2.6` | `MIT` | Compatible (GPLv3-compatible) |
| `async-exit-hook` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `asynckit` | `0.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `at-least-node` | `1.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `aws4` | `1.13.2` | `MIT` | Compatible (GPLv3-compatible) |
| `axios` | `1.21.1` | `MIT` | Compatible (GPLv3-compatible) |
| `balanced-match` | `1.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `balanced-match` | `4.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `base64-js` | `1.5.1` | `MIT` | Compatible (GPLv3-compatible) |
| `baseline-browser-mapping` | `2.11.41` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `bcp-47` | `2.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `bcp-47-match` | `2.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `benchmark` | `1.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `bluebird` | `3.7.2` | `MIT` | Compatible (GPLv3-compatible) |
| `boolean` | `3.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `brace-expansion` | `1.1.22` | `MIT` | Compatible (GPLv3-compatible) |
| `brace-expansion` | `2.1.8` | `MIT` | Compatible (GPLv3-compatible) |
| `brace-expansion` | `5.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `browserslist` | `4.29.6` | `MIT` | Compatible (GPLv3-compatible) |
| `buffer-from` | `1.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `builder-util` | `26.16.0` | `MIT` | Compatible (GPLv3-compatible) |
| `builder-util-runtime` | `9.7.0` | `MIT` | Compatible (GPLv3-compatible) |
| `bytestreamjs` | `2.0.1` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `cacheable` | `2.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `cacheable-lookup` | `5.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `cacheable-request` | `7.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `call-bind-apply-helpers` | `1.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `caniuse-lite` | `1.0.30001829` | `CC-BY-4.0` | FLAGGED (CC-BY-4.0; dev build-time data only, verify attribution/non-bundling) |
| `chai` | `6.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `chalk` | `4.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `chalk` | `5.6.2` | `MIT` | Compatible (GPLv3-compatible) |
| `change-case` | `5.4.4` | `MIT` | Compatible (GPLv3-compatible) |
| `chownr` | `3.0.0` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `chromium-pickle-js` | `0.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `ci-info` | `4.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `ci-info` | `4.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `cliui` | `8.0.1` | `ISC` | Compatible (GPLv3-compatible) |
| `cliui` | `9.0.1` | `ISC` | Compatible (GPLv3-compatible) |
| `clone-response` | `1.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `color-convert` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `color-name` | `1.1.4` | `MIT` | Compatible (GPLv3-compatible) |
| `colorette` | `1.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `combined-stream` | `1.0.8` | `MIT` | Compatible (GPLv3-compatible) |
| `commander` | `5.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `commander` | `9.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `compare-version` | `0.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `concat-map` | `0.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `concurrently` | `10.0.7` | `MIT` | Compatible (GPLv3-compatible) |
| `convert-source-map` | `2.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `core-util-is` | `1.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `cross-dirname` | `0.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `cross-spawn` | `7.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `css.escape` | `1.5.1` | `MIT` | Compatible (GPLv3-compatible) |
| `csstype` | `3.2.4` | `MIT` | Compatible (GPLv3-compatible) |
| `data-urls` | `8.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `debug` | `4.4.3` | `MIT` | Compatible (GPLv3-compatible) |
| `decimal.js` | `10.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `decompress-response` | `6.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `deep-is` | `0.1.4` | `MIT` | Compatible (GPLv3-compatible) |
| `defer-to-connect` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `define-data-property` | `1.1.4` | `MIT` | Compatible (GPLv3-compatible) |
| `define-properties` | `1.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `delayed-stream` | `1.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `dequal` | `2.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `detect-libc` | `2.1.2` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `detect-node` | `2.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `dir-compare` | `4.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `dmg-builder` | `26.18.0` | `MIT` | Compatible (GPLv3-compatible) |
| `dom-accessibility-api` | `0.5.16` | `MIT` | Compatible (GPLv3-compatible) |
| `dom-accessibility-api` | `0.6.3` | `MIT` | Compatible (GPLv3-compatible) |
| `dotenv` | `16.6.1` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `dotenv-expand` | `11.0.7` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `dunder-proto` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `duplexer2` | `0.1.4` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `ejs` | `3.1.10` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `electron` | `45.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `electron-builder` | `26.18.0` | `MIT` | Compatible (GPLv3-compatible) |
| `electron-builder-squirrel-windows` | `26.18.0` | `MIT` | Compatible (GPLv3-compatible) |
| `electron-publish` | `26.18.0` | `MIT` | Compatible (GPLv3-compatible) |
| `electron-to-chromium` | `1.5.495` | `ISC` | Compatible (GPLv3-compatible) |
| `electron-winstaller` | `5.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `emoji-regex` | `10.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `emoji-regex` | `8.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `end-of-stream` | `1.4.5` | `MIT` | Compatible (GPLv3-compatible) |
| `entities` | `9.0.0` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `env-paths` | `2.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `env-paths` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `err-code` | `2.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `es-define-property` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `es-errors` | `1.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `es-module-lexer` | `2.3.2` | `MIT` | Compatible (GPLv3-compatible) |
| `es-object-atoms` | `1.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `es-set-tostringtag` | `2.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `es6-error` | `4.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `esbuild` | `0.28.2` | `MIT` | Compatible (GPLv3-compatible) |
| `escalade` | `3.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `escape-string-regexp` | `4.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `eslint` | `10.16.0` | `MIT` | Compatible (GPLv3-compatible) |
| `eslint-plugin-react-hooks` | `7.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `eslint-plugin-react-refresh` | `0.5.8` | `MIT` | Compatible (GPLv3-compatible) |
| `eslint-scope` | `9.1.2` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `eslint-visitor-keys` | `3.4.3` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `eslint-visitor-keys` | `5.0.1` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `espree` | `11.2.0` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `esquery` | `1.7.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `esrecurse` | `4.3.0` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `estraverse` | `5.3.0` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `estree-walker` | `3.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `esutils` | `2.0.3` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `expect-type` | `1.4.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `exponential-backoff` | `3.1.3` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `fancy-canvas` | `2.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `fast-deep-equal` | `3.1.3` | `MIT` | Compatible (GPLv3-compatible) |
| `fast-json-stable-stringify` | `2.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `fast-levenshtein` | `2.0.6` | `MIT` | Compatible (GPLv3-compatible) |
| `fast-uri` | `3.1.9` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `fdir` | `6.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `file-entry-cache` | `11.1.5` | `MIT` | Compatible (GPLv3-compatible) |
| `filelist` | `1.0.6` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `find-up` | `5.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `flat-cache` | `6.1.23` | `MIT` | Compatible (GPLv3-compatible) |
| `flatted` | `3.4.4` | `ISC` | Compatible (GPLv3-compatible) |
| `follow-redirects` | `1.16.3` | `MIT` | Compatible (GPLv3-compatible) |
| `form-data` | `4.0.6` | `MIT` | Compatible (GPLv3-compatible) |
| `fs-extra` | `10.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `fs-extra` | `11.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `fs-extra` | `11.4.1` | `MIT` | Compatible (GPLv3-compatible) |
| `fs-extra` | `7.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `fs-extra` | `8.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `fs-extra` | `9.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `fs.realpath` | `1.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `function-bind` | `1.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `gensync` | `1.0.0-beta.2` | `MIT` | Compatible (GPLv3-compatible) |
| `get-caller-file` | `2.0.5` | `ISC` | Compatible (GPLv3-compatible) |
| `get-east-asian-width` | `1.7.0` | `MIT` | Compatible (GPLv3-compatible) |
| `get-intrinsic` | `1.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `get-proto` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `get-stream` | `5.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `glob` | `7.2.3` | `ISC` | Compatible (GPLv3-compatible) |
| `glob-parent` | `6.0.2` | `ISC` | Compatible (GPLv3-compatible) |
| `global-agent` | `3.0.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `globalthis` | `1.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `gopd` | `1.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `got` | `11.8.6` | `MIT` | Compatible (GPLv3-compatible) |
| `graceful-fs` | `4.2.12` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `has-flag` | `4.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `has-property-descriptors` | `1.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `has-symbols` | `1.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `has-tostringtag` | `1.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `hashery` | `1.5.1` | `MIT` | Compatible (GPLv3-compatible) |
| `hasown` | `2.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `hermes-estree` | `0.25.1` | `MIT` | Compatible (GPLv3-compatible) |
| `hermes-parser` | `0.25.1` | `MIT` | Compatible (GPLv3-compatible) |
| `hookified` | `1.15.1` | `MIT` | Compatible (GPLv3-compatible) |
| `hookified` | `2.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `hosted-git-info` | `4.1.0` | `ISC` | Compatible (GPLv3-compatible) |
| `html-encoding-sniffer` | `7.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `http-cache-semantics` | `4.3.0` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `http-proxy-agent` | `7.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `http2-wrapper` | `1.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `https-proxy-agent` | `5.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `https-proxy-agent` | `7.0.6` | `MIT` | Compatible (GPLv3-compatible) |
| `ignore` | `5.3.2` | `MIT` | Compatible (GPLv3-compatible) |
| `ignore` | `7.0.17` | `MIT` | Compatible (GPLv3-compatible) |
| `imurmurhash` | `0.1.4` | `MIT` | Compatible (GPLv3-compatible) |
| `indent-string` | `4.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `index-to-position` | `1.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `inflight` | `1.0.6` | `ISC` | Compatible (GPLv3-compatible) |
| `inherits` | `2.0.4` | `ISC` | Compatible (GPLv3-compatible) |
| `is-alphabetical` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `is-alphanumerical` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `is-decimal` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `is-extglob` | `2.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `is-fullwidth-code-point` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `is-glob` | `4.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `is-potential-custom-element-name` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `isarray` | `1.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `isbinaryfile` | `4.0.10` | `MIT` | Compatible (GPLv3-compatible) |
| `isbinaryfile` | `5.0.7` | `MIT` | Compatible (GPLv3-compatible) |
| `isexe` | `2.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `isexe` | `3.1.5` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `isexe` | `4.0.0` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `jake` | `10.9.4` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `jiti` | `2.7.0` | `MIT` | Compatible (GPLv3-compatible) |
| `joi` | `18.3.2` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `js-levenshtein` | `1.1.6` | `MIT` | Compatible (GPLv3-compatible) |
| `js-tokens` | `4.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `js-yaml` | `4.3.2` | `MIT` | Compatible (GPLv3-compatible) |
| `jsdom` | `31.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `jsesc` | `3.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `json-buffer` | `3.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `json-schema-traverse` | `0.4.1` | `MIT` | Compatible (GPLv3-compatible) |
| `json-schema-traverse` | `1.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `json-stable-stringify-without-jsonify` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `json-stringify-safe` | `5.0.1` | `ISC` | Compatible (GPLv3-compatible) |
| `json5` | `2.2.3` | `MIT` | Compatible (GPLv3-compatible) |
| `jsonfile` | `4.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `jsonfile` | `6.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `keyv` | `4.5.4` | `MIT` | Compatible (GPLv3-compatible) |
| `keyv` | `5.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `lazy-val` | `1.0.5` | `MIT` | Compatible (GPLv3-compatible) |
| `levn` | `0.4.1` | `MIT` | Compatible (GPLv3-compatible) |
| `lightningcss` | `1.33.0` | `MPL-2.0` | Compatible (GPLv3-compatible) |
| `lightningcss-win32-x64-msvc` | `1.33.0` | `MPL-2.0` | Compatible (GPLv3-compatible) |
| `lightweight-charts` | `5.3.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `locate-path` | `6.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `lodash` | `4.18.1` | `MIT` | Compatible (GPLv3-compatible) |
| `lowercase-keys` | `2.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `lru-cache` | `11.5.4` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `lru-cache` | `5.1.1` | `ISC` | Compatible (GPLv3-compatible) |
| `lru-cache` | `6.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `lucide-react` | `1.85.0` | `ISC` | Compatible (GPLv3-compatible) |
| `lz-string` | `1.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `magic-string` | `1.4.5` | `MIT` | Compatible (GPLv3-compatible) |
| `matcher` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `math-intrinsics` | `1.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `mime` | `2.6.0` | `MIT` | Compatible (GPLv3-compatible) |
| `mime-db` | `1.52.0` | `MIT` | Compatible (GPLv3-compatible) |
| `mime-types` | `2.1.35` | `MIT` | Compatible (GPLv3-compatible) |
| `mimic-response` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `mimic-response` | `3.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `min-indent` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `minimatch` | `10.2.6` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `minimatch` | `11.0.9` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `minimatch` | `3.1.5` | `ISC` | Compatible (GPLv3-compatible) |
| `minimatch` | `5.1.9` | `ISC` | Compatible (GPLv3-compatible) |
| `minimatch` | `9.0.9` | `ISC` | Compatible (GPLv3-compatible) |
| `minimist` | `1.2.8` | `MIT` | Compatible (GPLv3-compatible) |
| `minipass` | `7.1.3` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `minizlib` | `3.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `mkdirp` | `0.5.6` | `MIT` | Compatible (GPLv3-compatible) |
| `ms` | `2.1.3` | `MIT` | Compatible (GPLv3-compatible) |
| `nanoid` | `3.3.20` | `MIT` | Compatible (GPLv3-compatible) |
| `napi-windows-process-start-time` | `0.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `natural-compare` | `1.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `node-abi` | `4.43.0` | `MIT` | Compatible (GPLv3-compatible) |
| `node-api-version` | `0.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `node-gyp` | `12.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `node-int64` | `0.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `node-releases` | `2.0.66` | `MIT` | Compatible (GPLv3-compatible) |
| `nopt` | `9.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `normalize-url` | `6.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `object-keys` | `1.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `obug` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `once` | `1.4.0` | `ISC` | Compatible (GPLv3-compatible) |
| `openapi-typescript` | `7.13.0` | `MIT` | Compatible (GPLv3-compatible) |
| `optionator` | `0.9.4` | `MIT` | Compatible (GPLv3-compatible) |
| `p-cancelable` | `2.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `p-limit` | `3.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `p-locate` | `5.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `parse-json` | `8.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `parse5` | `8.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `parse5-parser-stream` | `8.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `path-exists` | `4.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `path-is-absolute` | `1.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `path-key` | `3.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `pe-library` | `0.4.1` | `MIT` | Compatible (GPLv3-compatible) |
| `picocolors` | `1.1.1` | `ISC` | Compatible (GPLv3-compatible) |
| `picomatch` | `4.0.7` | `MIT` | Compatible (GPLv3-compatible) |
| `pkijs` | `3.4.3` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `plist` | `3.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `pluralize` | `8.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `postcss` | `8.5.34` | `MIT` | Compatible (GPLv3-compatible) |
| `postject` | `1.0.0-alpha.6` | `MIT` | Compatible (GPLv3-compatible) |
| `prelude-ls` | `1.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `pretty-format` | `27.5.1` | `MIT` | Compatible (GPLv3-compatible) |
| `proc-log` | `6.1.0` | `ISC` | Compatible (GPLv3-compatible) |
| `process-nextick-args` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `progress` | `2.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `promise-retry` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `proper-lockfile` | `4.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `proxy-from-env` | `2.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `pump` | `3.0.4` | `MIT` | Compatible (GPLv3-compatible) |
| `punycode` | `2.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `pvtsutils` | `1.3.6` | `MIT` | Compatible (GPLv3-compatible) |
| `pvutils` | `1.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `qified` | `0.10.1` | `MIT` | Compatible (GPLv3-compatible) |
| `quick-lru` | `5.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `react` | `19.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `react-dom` | `19.3.1` | `MIT` | Compatible (GPLv3-compatible) |
| `react-is` | `17.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `read-binary-file-arch` | `1.0.6` | `MIT` | Compatible (GPLv3-compatible) |
| `readable-stream` | `2.3.8` | `MIT` | Compatible (GPLv3-compatible) |
| `redent` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `require-directory` | `2.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `require-from-string` | `2.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `resedit` | `1.7.2` | `MIT` | Compatible (GPLv3-compatible) |
| `resolve-alpn` | `1.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `responselike` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `retry` | `0.12.0` | `MIT` | Compatible (GPLv3-compatible) |
| `rimraf` | `2.6.3` | `ISC` | Compatible (GPLv3-compatible) |
| `roarr` | `2.15.4` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `rolldown` | `1.3.4` | `MIT` | Compatible (GPLv3-compatible) |
| `rxjs` | `7.8.2` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `safe-buffer` | `5.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `sanitize-filename` | `1.6.5` | `WTFPL OR ISC` | Compatible (GPLv3-compatible; MIT/ISC dual option preferred where declared) |
| `sax` | `1.6.1` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `saxes` | `6.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `scheduler` | `0.28.0` | `MIT` | Compatible (GPLv3-compatible) |
| `semver` | `5.7.3` | `ISC` | Compatible (GPLv3-compatible) |
| `semver` | `6.3.2` | `ISC` | Compatible (GPLv3-compatible) |
| `semver` | `7.7.4` | `ISC` | Compatible (GPLv3-compatible) |
| `semver` | `7.8.6` | `ISC` | Compatible (GPLv3-compatible) |
| `semver-compare` | `1.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `serialize-error` | `7.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `shebang-command` | `2.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `shebang-regex` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `shell-quote` | `1.12.0` | `MIT` | Compatible (GPLv3-compatible) |
| `signal-exit` | `3.0.7` | `ISC` | Compatible (GPLv3-compatible) |
| `simple-update-notifier` | `2.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `source-map` | `0.6.1` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `source-map-js` | `1.3.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `source-map-support` | `0.5.21` | `MIT` | Compatible (GPLv3-compatible) |
| `sprintf-js` | `1.1.3` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `stat-mode` | `1.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `std-env` | `4.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `string-width` | `4.2.3` | `MIT` | Compatible (GPLv3-compatible) |
| `string-width` | `7.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `string_decoder` | `1.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `strip-ansi` | `6.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `strip-ansi` | `7.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `strip-indent` | `3.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `sumchecker` | `3.0.1` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `supports-color` | `10.2.2` | `MIT` | Compatible (GPLv3-compatible) |
| `supports-color` | `7.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `tar` | `7.5.24` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `temp` | `0.9.4` | `MIT` | Compatible (GPLv3-compatible) |
| `temp-file` | `3.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `tiny-async-pool` | `1.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `tinybench` | `6.2.5` | `MIT` | Compatible (GPLv3-compatible) |
| `tinyexec` | `1.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `tinyglobby` | `0.2.17` | `MIT` | Compatible (GPLv3-compatible) |
| `tldts` | `7.6.3` | `MIT` | Compatible (GPLv3-compatible) |
| `tldts-core` | `7.6.3` | `MIT` | Compatible (GPLv3-compatible) |
| `tmp` | `0.2.7` | `MIT` | Compatible (GPLv3-compatible) |
| `tmp-promise` | `3.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `tough-cookie` | `6.1.0` | `BSD-3-Clause` | Compatible (GPLv3-compatible) |
| `tr46` | `7.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `tree-kill` | `1.2.2` | `MIT` | Compatible (GPLv3-compatible) |
| `truncate-utf8-bytes` | `1.0.2` | `WTFPL` | Compatible (GPLv3-compatible; MIT/ISC dual option preferred where declared) |
| `ts-api-utils` | `2.5.0` | `MIT` | Compatible (GPLv3-compatible) |
| `tslib` | `2.9.1` | `0BSD` | Compatible (GPLv3-compatible) |
| `type-check` | `0.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `type-fest` | `0.13.1` | `(MIT OR CC0-1.0)` | Compatible (GPLv3-compatible) |
| `type-fest` | `4.41.0` | `(MIT OR CC0-1.0)` | Compatible (GPLv3-compatible) |
| `typescript` | `5.9.3` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `typescript-eslint` | `8.74.0` | `MIT` | Compatible (GPLv3-compatible) |
| `undici` | `6.29.1` | `MIT` | Compatible (GPLv3-compatible) |
| `undici` | `7.30.2` | `MIT` | Compatible (GPLv3-compatible) |
| `undici` | `8.14.0` | `MIT` | Compatible (GPLv3-compatible) |
| `undici-types` | `7.24.6` | `MIT` | Compatible (GPLv3-compatible) |
| `undici-types` | `8.9.0` | `MIT` | Compatible (GPLv3-compatible) |
| `universalify` | `0.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `universalify` | `2.0.1` | `MIT` | Compatible (GPLv3-compatible) |
| `unzipper` | `0.12.5` | `MIT` | Compatible (GPLv3-compatible) |
| `update-browserslist-db` | `1.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `uri-js` | `4.4.1` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `uri-js-replace` | `1.0.3` | `MIT` | Compatible (GPLv3-compatible) |
| `utf8-byte-length` | `1.0.5` | `(WTFPL OR MIT)` | Compatible (GPLv3-compatible; MIT/ISC dual option preferred where declared) |
| `util-deprecate` | `1.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `vite` | `8.4.0` | `MIT` | Compatible (GPLv3-compatible) |
| `vitest` | `5.1.2` | `MIT` | Compatible (GPLv3-compatible) |
| `w3c-xmlserializer` | `6.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `wait-on` | `9.5.1` | `MIT` | Compatible (GPLv3-compatible) |
| `webcrypto-core` | `1.9.2` | `MIT` | Compatible (GPLv3-compatible) |
| `webidl-conversions` | `8.0.1` | `BSD-2-Clause` | Compatible (GPLv3-compatible) |
| `whatwg-mimetype` | `5.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `whatwg-url` | `17.3.0` | `MIT` | Compatible (GPLv3-compatible) |
| `which` | `2.0.2` | `ISC` | Compatible (GPLv3-compatible) |
| `which` | `5.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `which` | `6.0.1` | `ISC` | Compatible (GPLv3-compatible) |
| `why-is-node-running` | `3.2.1` | `MIT` | Compatible (GPLv3-compatible) |
| `word-wrap` | `1.2.5` | `MIT` | Compatible (GPLv3-compatible) |
| `wrap-ansi` | `7.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `wrap-ansi` | `9.0.2` | `MIT` | Compatible (GPLv3-compatible) |
| `wrappy` | `1.0.2` | `ISC` | Compatible (GPLv3-compatible) |
| `xml-name-validator` | `5.0.0` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `xmlbuilder` | `15.1.1` | `MIT` | Compatible (GPLv3-compatible) |
| `xmlchars` | `2.2.0` | `MIT` | Compatible (GPLv3-compatible) |
| `y18n` | `5.0.8` | `ISC` | Compatible (GPLv3-compatible) |
| `yallist` | `3.1.1` | `ISC` | Compatible (GPLv3-compatible) |
| `yallist` | `4.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `yallist` | `5.0.0` | `BlueOak-1.0.0` | Compatible (GPLv3-compatible) |
| `yaml-ast-parser` | `0.0.43` | `Apache-2.0` | Compatible (GPLv3-compatible) |
| `yargs` | `17.7.3` | `MIT` | Compatible (GPLv3-compatible) |
| `yargs` | `18.0.0` | `MIT` | Compatible (GPLv3-compatible) |
| `yargs-parser` | `21.1.1` | `ISC` | Compatible (GPLv3-compatible) |
| `yargs-parser` | `22.0.0` | `ISC` | Compatible (GPLv3-compatible) |
| `yocto-queue` | `0.1.0` | `MIT` | Compatible (GPLv3-compatible) |
| `zod` | `4.6.7` | `MIT` | Compatible (GPLv3-compatible) |
| `zod-validation-error` | `4.0.2` | `MIT` | Compatible (GPLv3-compatible) |

</details>
