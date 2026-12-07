# Installing KandelaDesk (`INSTALL.md`)

**KandelaDesk** ships as a standalone Windows desktop installer (`KandelaDesk-Setup-<version>.exe`) with an embedded Chromium shell and bundled Python analytics/replay engine. **No separate Python, Node.js, or database installation is required.**

---

## 1. System Requirements

- **Operating System:** Windows 10 or Windows 11 (64-bit, `x64`)
- **Disk Space:** ~500 MB for application binaries, plus space for any historical market data you choose to import
- **Privileges:** **No Administrator password required.** KandelaDesk installs per-user by default (default directory: `%LOCALAPPDATA%\Programs\KandelaDesk`)
- **Offline Operation:** Works 100% offline after installation; no background network checks or telemetry are ever performed

---

## 2. Verifying the Download (SHA-256)

Before running the installer, verify its SHA-256 checksum against the published `KandelaDesk-Setup-<version>.exe.sha256` (or `SHA256SUMS.txt`) file on GitHub Releases:

```powershell
CertUtil -hashfile KandelaDesk-Setup-<version>.exe SHA256
```

Compare the printed hex digest with `KandelaDesk-Setup-<version>.exe.sha256`.

---

## 3. Running the Installer & Windows SmartScreen

1. Double-click `KandelaDesk-Setup-<version>.exe`.
2. **Windows Defender SmartScreen Warning (Expected for Unsigned Open-Source Releases):**
   Open-source community builds are distributed unsigned unless a code-signing certificate is configured at release time. Windows SmartScreen may show *"Windows protected your PC"* or *"Unknown publisher"*:
   - Click **More info**
   - Review the verified SHA-256 checksum you checked in Step 2
   - Click **Run anyway**
   *(Maintainer note: Authentic Authenticode signing plugs directly into `electron-builder` via environment variables `CSC_LINK` / `WIN_CSC_LINK` and `CSC_KEY_PASSWORD` / `WIN_CSC_KEY_PASSWORD`, or custom `sign` script configuration inside `apps/desktop/package.json` `"build"."win"`, without altering app code.)*
3. Choose your preferred installation folder (default `%LOCALAPPDATA%\Programs\KandelaDesk`).
4. Finish setup. KandelaDesk adds **Desktop** and **Start Menu** shortcuts with the **KandelaDesk** icon.

---

## 4. Upgrading & Uninstalling (Your Data Is Safe)

- **Upgrading:** Run the newer `KandelaDesk-Setup-<version>.exe` into the same installation location. All sessions, trades, drawings, indicators, alerts, settings, local backups, and imported market data remain intact (a pre-migration backup snapshot is also taken automatically if a SQLite schema migration is needed).
- **Uninstalling:** Remove KandelaDesk via **Windows Settings > Installed apps** or `Uninstall KandelaDesk.exe`:
  - **By default, your data is preserved.** `%APPDATA%\KandelaDesk` and `%APPDATA%\KandelaDesk-UserData` are kept untouched so re-installing later keeps all work.
  - A separate, **unchecked-by-default** option — **"Also delete my KandelaDesk data"** — displays an explicit warning and confirmation prompt before removing user data.
- **Silent CLI flags (IT / automated testing):**
  - Silent install: `KandelaDesk-Setup-<version>.exe /S /D=C:\Path\To\KandelaDesk`
  - Silent uninstall (keeps user data): `Uninstall KandelaDesk.exe /S`

---

## 5. Manual Updates & Source Repository

KandelaDesk never performs automatic background updates, network polls, or telemetry. To check for newer releases manually, click **Help (?) -> Check for Updates** inside the app to open the GitHub Releases page in your default browser.
