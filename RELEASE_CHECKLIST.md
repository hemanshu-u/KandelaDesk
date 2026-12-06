# Release Checklist — KandelaDesk

Follow every step below strictly in order before tagging and publishing a GitHub Release.

---

## 1. Version Bump (Single Source of Truth)

- [ ] Update the root [`VERSION`](VERSION) file (e.g., `0.1.0` -> `0.2.0`).
- [ ] Run version synchronization across all JS/TS & Python manifests:
  ```powershell
  npm run version:sync
  ```
- [ ] Update [`CHANGELOG.md`](CHANGELOG.md) with dated changes for the target version.
- [ ] Confirm source/release URLs in [`packages/shared-types/src/branding.ts`](packages/shared-types/src/branding.ts) (`BRAND_REPO_URL`, `BRAND_RELEASES_URL`) point to the active public GitHub repository.

---

## 2. Repo & Market Data Hygiene Check

- [ ] Confirm `data/` remains git-ignored (`git check-ignore -v data/`).
- [ ] Verify **no real HistData, Exness, or market CSV/Parquet files** exist in tracked files or git history:
  ```powershell
  git ls-files "*.csv" "*.parquet" "*.tsv" "*.zip" "*.gz"
  git rev-list --objects --all | Select-String -Pattern "\.(csv|parquet|tsv|zip|gz)$|histdata|exness"
  ```
  *(Note: Only synthetic test generators and documentation strings should exist — never proprietary/provider market data rows.)*
- [ ] Confirm real user data (`%APPDATA%\KandelaDesk` and repo-root `./data/`) has not been touched by any tests.

---

## 3. Code Quality, Type Checks & Full Test Suite

- [ ] Regenerate API types if any backend schema changed: `npm run generate:types`
- [ ] Run strict type checking (`tsc --noEmit` across all workspaces + `mypy --strict`):
  ```powershell
  npm run typecheck
  ```
- [ ] Run linters (`eslint .` + `ruff check`):
  ```powershell
  npm run lint
  ```
- [ ] Run full backend & frontend test suites on the release commit:
  ```powershell
  npm test
  ```
- [ ] Run Windows sidecar process lifecycle integration tests:
  ```powershell
  npm run test:integration
  ```
- [ ] Run heavy-chart Electron performance benchmark (`scripts/benchmark_phase11_electron.mjs`) to verify step-to-paint latency and heap stability remain within Phase 11 targets.

---

## 4. Build Windows Installer & Audit Licenses/Bundle

- [ ] Ensure `MetaTrader5` is **NOT** installed in `backend/.venv` and **NOT** listed in `backend/pyproject.toml` runtime dependencies or `backend/requirements.txt`.
- [ ] (Optional Code Signing) If signing with an Authenticode certificate, set `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` before running `dist:win`. Otherwise release proceeds as an unsigned open-source build with SHA-256 verification.
- [ ] Build the PyInstaller sidecar + Windows NSIS installer + SHA-256 checksums:
  ```powershell
  npm run dist:win
  ```
- [ ] Verify artifacts exist under `apps/desktop/release/`:
  - `KandelaDesk-Setup-<version>.exe`
  - `KandelaDesk-Setup-<version>.exe.sha256`
  - `SHA256SUMS.txt`
- [ ] Run the automated License & Packaged Bundle Audit:
  ```powershell
  node scripts/audit_licenses_and_bundle.mjs
  ```
  Confirm:
  - `0` dev-only packages (`caniuse-lite`, `pytest`, `mypy`, `ruff`, `vitest`, etc.) shipped inside installer
  - `MetaTrader5` completely absent
  - `0` `.parquet`/`.csv` market data files shipped (`pyarrow.tests` excluded)
  - `LICENSE` and `THIRD_PARTY_LICENSES.md` bundled inside `resources/` with TradingView Lightweight Charts attribution preserved.

---

## 5. Automated & Clean-PC End-to-End QA

- [ ] Run automated installed-build E2E test (clean temp profile, Python/Node stripped from `PATH`):
  ```powershell
  npm run test:e2e:installed
  ```
- [ ] Complete the manual Clean PC test on a separate Windows 10/11 machine/VM following [`docs/CLEAN_PC_TEST.md`](docs/CLEAN_PC_TEST.md).

---

## 6. Publish GitHub Release

- [ ] Commit final release notes/version bump (`git status` clean) and create signed/annotated git tag:
  ```powershell
  git tag -a v<version> -m "Release KandelaDesk v<version>"
  git push origin master --tags
  ```
- [ ] Create the GitHub Release for `v<version>`, paste the release notes from `CHANGELOG.md`, note the Windows SmartScreen unsigned-build verification instructions, and upload:
  1. `apps/desktop/release/KandelaDesk-Setup-<version>.exe`
  2. `apps/desktop/release/KandelaDesk-Setup-<version>.exe.sha256`
  3. `apps/desktop/release/SHA256SUMS.txt`
