# Clean PC Manual Test Checklist (`docs/CLEAN_PC_TEST.md`)

Run this checklist manually on a **fresh Windows 10/11 PC (or clean VM)** that has **no Python, no Node.js, and no Git installed** before publishing a GitHub Release.

---

## Pre-Test Verification

1. **Checksum Check:**
   ```powershell
   CertUtil -hashfile KandelaDesk-Setup-<version>.exe SHA256
   ```
   Confirm the hash matches `KandelaDesk-Setup-<version>.exe.sha256` exactly.
2. Confirm neither `python` nor `node` exists on the clean machine (`where python`, `where node` both fail in PowerShell/CMD).

---

## 1. Fresh Install & SmartScreen Behavior

- [ ] Double-click `KandelaDesk-Setup-<version>.exe`.
- [ ] **SmartScreen Prompt (expected on unsigned open-source builds):** Click **More info** -> **Run anyway**.
- [ ] Verify **no UAC Administrator password prompt** appears (per-user install by default).
- [ ] Confirm you can browse and choose a custom installation directory (`allowToChangeInstallationDirectory`).
- [ ] Finish setup; verify **Desktop shortcut** (`KandelaDesk`) and **Start Menu shortcut** exist with the **KD icon**.
- [ ] Right-click the installed executable -> **Properties > Details**; confirm Product Name (`KandelaDesk`), File Version (`<version>`), and Copyright (`HEMANSHU KUMAR`) are populated.

---

## 2. Empty-Data Launch, About & Manual Updates

- [ ] Launch KandelaDesk from the Desktop shortcut. Verify the startup screen progresses smoothly to `Backend: Connected` with **zero terminal windows flashing**.
- [ ] Confirm the app opens cleanly with **no bundled real market data**:
  - **Dashboard** works cleanly with empty session list.
  - **Chart** opens cleanly with an empty state hint.
  - **Data** displays the 3-step **In-App Import Guide** (HistData timezone notes, MT5/broker CSV export notes, provider-terms notice) and **"Load sample data"**.
- [ ] Click **Help > About & Licenses**:
  - Confirm author (`HEMANSHU KUMAR`), app version, `GNU General Public License v3.0+`, and **TradingView Lightweight Charts™ (Apache-2.0)** attribution.
  - Click **LICENSE**, **THIRD_PARTY_LICENSES.md**, and the source repository URL placeholder to confirm links work.
- [ ] Click **Help > Check for Updates**: confirm your default browser opens the GitHub Releases page (no silent downloads or background update checks).

---

## 3. Sample Dataset, Backtesting & Export Workflow

- [ ] On the **Data** page, click **"Load sample data"**.
- [ ] Verify `SAMPLE_XAUUSD` appears labeled **"Synthetic, not real prices"**.
- [ ] Create a new session on `SAMPLE_XAUUSD` and open the Chart Workspace:
  - Verify the header and OHLC legend clearly mark `SAMPLE_XAUUSD` as **"Synthetic, not real prices"**.
  - Step forward with Replay, place a Market Buy/Sell order, step forward, verify P&L updates, then **Rewind** and confirm replay & account state rewind cleanly.
  - Place and close a trade.
  - Add a **Drawing** (horizontal line/trendline), an **Indicator** (EMA/RSI), and a price **Alert**.
- [ ] End the session, open **Session Results**, open **Export**, and export:
  - [ ] **PDF Report** (verify readable charts & trade summary in generated `.pdf`).
  - [ ] **CSV: All Closed Trades** (open `.csv` and confirm trade rows).

---

## 4. Import Real CSV (Optional Smoke Check on User-Supplied File)

- [ ] On **Data > Import Wizard**, inspect the **In-App Import Guide** (`America/New_York` 2016–2018 vs `EST5EDT_EU` 2019–2026 notes for HistData XAUUSD).
- [ ] If you have your own CSV file, import it cleanly and verify bars display in Chart.

---

## 5. Backups, Crash Recovery & Integrity Health

- [ ] Go to **Settings > Backups**:
  - Confirm an automatic **Daily auto** backup already exists (fast & small — verify Parquet market files are NOT inside the `.zip`).
  - Click **Back up now** and confirm a **Manual** backup row appears with size & UTC timestamp.
  - Change a setting (e.g., Default Replay Speed -> `12`), then click **Restore** on your earlier backup -> confirm the safety-backup dialog -> confirm workspace reloads and Default Replay Speed reverts back cleanly.
- [ ] Go to **Settings > Advanced > Health & Data Integrity**:
  - Click **Run Integrity Checks** -> verify **SQLite Database Integrity**, **Session State Checksums**, **Market Parquet Readability**, and **Referenced Workspace Files** all report **OK**.
- [ ] **Unexpected Exit Recovery Test:** Kill `KandelaDesk.exe` via Windows Task Manager (**End task**):
  - Open Task Manager -> confirm `kandeladesk-sidecar.exe` also terminates automatically within a few seconds (**0 orphan processes**).
  - Relaunch KandelaDesk -> confirm the **Unexpected Exit Recovery banner** appears with **Open logs**, **Health Diagnostics**, and **Dismiss**, and your last active session resumes from autosave.
  - Click **Open logs** -> confirm `%APPDATA%\KandelaDesk\logs` opens in Explorer.

---

## 6. Clean Sample Removal, Upgrade & Uninstall

- [ ] Go to **Settings > Data** -> click **Remove Sample Data** -> confirm `SAMPLE_XAUUSD` is removed cleanly and the app still works normally with 0 datasets.
- [ ] **Upgrade Test:** With KandelaDesk closed, run a newer/re-run `KandelaDesk-Setup-<version>.exe` into the same folder. Relaunch and verify **all prior sessions, trades, drawings, and backups remain intact**.
- [ ] **Uninstall Test (Default — Keep Data):**
  - Uninstall via **Windows Settings > Installed apps > KandelaDesk** (or `Uninstall KandelaDesk.exe`).
  - Verify the checkbox **"Also delete my KandelaDesk data..."** is **UNCHECKED** by default. Leave it unchecked and finish uninstalling.
  - Confirm the install directory and shortcuts are removed, **0 background processes remain**, and `%APPDATA%\KandelaDesk` (sessions, trades, backups, logs) **is completely preserved**.
  - (Optional final cleanup on test VM only) Re-install/uninstall and check **"Also delete my KandelaDesk data"** only if you want to verify the explicit confirmation warning before full removal.
