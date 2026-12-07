import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  BRAND_NAME,
  type DeleteOldDataResult,
  type OldDataMigrationStatus,
} from '@kandeladesk/shared-types';
import { getEnvWithFallback } from './env.js';
import type { DesktopLogger, DesktopPaths } from './logger.js';
import { resolveDefaultDataDir } from './logger.js';

export const MIGRATION_MARKER_FILENAME = 'migration_marker.json';
export const MIGRATION_INCOMPLETE_FILENAME = '.migration.incomplete';
export const MIGRATION_SCHEMA_VERSION = 1;
export const DELETE_CONFIRMATION_PHRASE = 'DELETE';

const DATA_COPY_SUBDIRS = [
  'db',
  'market',
  'sessions',
  'backups',
  'exports',
  'logs',
  'quarantine',
] as const;

const USERDATA_COPY_ITEMS = [
  'Local Storage',
  'IndexedDB',
  'Session Storage',
  'Preferences',
  'Local State',
] as const;

const SUBSTANTIAL_DATA_DIRS = [
  'db',
  'market',
  'sessions',
  'backups',
  'exports',
  'quarantine',
] as const;

export interface MigrationMarker {
  schema_version: number;
  status: 'completed';
  resolution: 'copied_and_verified' | 'kept_existing_target';
  app_version: string;
  migrated_at_utc: string;
  source_data_dir: string | null;
  source_userdata_dirs: string[];
  target_data_dir: string;
  target_userdata_dir: string;
  file_count: number;
  total_bytes: number;
  sqlite_hashes: Record<string, string>;
  session_state_hashes: Record<string, string>;
  sessions_checked: number;
  sessions_openable: number;
  journal_entries_count: number;
  drawings_count: number;
  templates_count: number;
  path_rewrites: Array<{ location: string; old: string; new: string }>;
}

export interface MigrationCandidates {
  oldDataDir: string | null;
  primaryOldUserDataDir: string | null;
  legacyCleanupPaths: string[];
  autoDetectEnabled: boolean;
}

export type ConflictChoice = 'keep_existing' | 'use_old' | 'cancel';
export type FailureChoice = 'retry' | 'cancel';

export interface MigrationOutcome {
  action: 'noop' | 'fresh' | 'migrated' | 'kept_existing' | 'abort';
  marker?: MigrationMarker;
  error?: string;
}

interface CopyItem {
  src: string;
  dst: string;
  relKey: string;
  size: number;
  kind: 'data' | 'userdata';
}

function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function directoryHasAnyFiles(dirPath: string): boolean {
  if (!existsSync(dirPath)) return false;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dirPath, entry.name);
      if (entry.isFile()) return true;
      if (entry.isDirectory() && directoryHasAnyFiles(full)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function hasSubstantialAppData(dataDir: string): boolean {
  if (!existsSync(dataDir)) return false;
  for (const sub of SUBSTANTIAL_DATA_DIRS) {
    if (directoryHasAnyFiles(join(dataDir, sub))) {
      return true;
    }
  }
  return false;
}

export function hasElectronStorageData(userDataDir: string): boolean {
  if (!existsSync(userDataDir)) return false;
  return USERDATA_COPY_ITEMS.some((item) => {
    const candidate = join(userDataDir, item);
    if (!existsSync(candidate)) return false;
    try {
      const st = lstatSync(candidate);
      if (st.isFile()) return st.size > 0;
      if (st.isDirectory()) return directoryHasAnyFiles(candidate);
    } catch {
      return false;
    }
    return false;
  });
}

function computePathSizeBytes(targetPath: string): number {
  if (!existsSync(targetPath)) return 0;
  try {
    const st = lstatSync(targetPath);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      total += computePathSizeBytes(join(targetPath, entry.name));
    }
    return total;
  } catch {
    return 0;
  }
}

function latestStorageMtimeMs(userDataDir: string): number {
  let latest = 0;
  for (const name of ['Local Storage', 'IndexedDB', 'Session Storage', 'Preferences']) {
    const p = join(userDataDir, name);
    try {
      if (existsSync(p)) {
        const m = statSync(p).mtimeMs;
        if (m > latest) latest = m;
      }
    } catch {
      // ignore stat failure
    }
  }
  return latest;
}

function getAppDataBaseDir(): string {
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support');
  }
  return process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
}

export function resolveMigrationCandidates(paths: DesktopPaths): MigrationCandidates {
  const customOldDataDir = getEnvWithFallback(
    'KANDELA_MIGRATION_OLD_DATA_DIR',
    'ASTRA_MIGRATION_OLD_DATA_DIR',
  );
  const customOldUserDataDir = getEnvWithFallback(
    'KANDELA_MIGRATION_OLD_USERDATA_DIR',
    'ASTRA_MIGRATION_OLD_USERDATA_DIR',
  );

  // Never touch real %APPDATA%\TradingAstra during isolated temp-dir tests unless
  // explicit KANDELA_MIGRATION_OLD_* overrides are supplied.
  if (paths.isCustomDataDir && !customOldDataDir && !customOldUserDataDir) {
    return {
      oldDataDir: null,
      primaryOldUserDataDir: null,
      legacyCleanupPaths: [],
      autoDetectEnabled: false,
    };
  }

  const candidateOldData = customOldDataDir
    ? resolve(customOldDataDir)
    : resolveDefaultDataDir('TradingAstra');
  const oldDataDir = existsSync(candidateOldData) ? candidateOldData : null;

  const userDataCandidates: string[] = [];
  const legacyCleanupPaths: string[] = [];
  if (oldDataDir) {
    legacyCleanupPaths.push(oldDataDir);
  }

  if (customOldUserDataDir) {
    const resolvedUd = resolve(customOldUserDataDir);
    if (existsSync(resolvedUd)) {
      userDataCandidates.push(resolvedUd);
      legacyCleanupPaths.push(resolvedUd);
    }
  } else {
    const base = getAppDataBaseDir();
    const exclusiveLegacyUserDirs = [
      resolveDefaultDataDir('Trading Astra'),
      join(base, '@trading-astra', 'desktop'),
      resolveDefaultDataDir('trading-astra'),
    ];
    for (const dir of exclusiveLegacyUserDirs) {
      if (existsSync(dir)) {
        userDataCandidates.push(resolve(dir));
      }
    }
    const exclusiveRoots = [
      resolveDefaultDataDir('Trading Astra'),
      join(base, '@trading-astra'),
      resolveDefaultDataDir('trading-astra'),
    ];
    for (const root of exclusiveRoots) {
      const r = resolve(root);
      if (existsSync(r) && !legacyCleanupPaths.includes(r)) {
        legacyCleanupPaths.push(r);
      }
    }
  }

  const populatedUserDirs = userDataCandidates
    .filter((dir) => hasElectronStorageData(dir))
    .sort((a, b) => latestStorageMtimeMs(b) - latestStorageMtimeMs(a));
  const primaryOldUserDataDir = populatedUserDirs[0] ?? userDataCandidates[0] ?? null;

  return {
    oldDataDir,
    primaryOldUserDataDir,
    legacyCleanupPaths,
    autoDetectEnabled: true,
  };
}

export function readMigrationMarker(targetDataDir: string): MigrationMarker | null {
  const markerPath = join(targetDataDir, MIGRATION_MARKER_FILENAME);
  if (!existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf-8')) as Partial<MigrationMarker>;
    if (parsed && parsed.status === 'completed' && typeof parsed.migrated_at_utc === 'string') {
      return parsed as MigrationMarker;
    }
  } catch {
    return null;
  }
  return null;
}

function collectFilesRecursively(
  srcRoot: string,
  dstRoot: string,
  relBase: string,
  kind: 'data' | 'userdata',
  skipCache: boolean,
  out: CopyItem[],
): void {
  if (!existsSync(srcRoot)) return;
  let st;
  try {
    st = lstatSync(srcRoot);
  } catch {
    return;
  }
  if (st.isFile()) {
    out.push({ src: srcRoot, dst: dstRoot, relKey: relBase, size: st.size, kind });
    return;
  }
  if (!st.isDirectory()) return;

  for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
    const nextRel = relBase ? `${relBase}/${entry.name}` : entry.name;
    // Skip transient staging directories or cache if caller opted out of cache copy.
    if (kind === 'data' && nextRel === 'cache/import_staging') continue;
    if (kind === 'data' && skipCache && nextRel === 'cache') continue;
    // Skip Chromium lock/cache noise inside userData; copy needed state dirs & prefs cleanly.
    if (kind === 'userdata' && entry.name.toLowerCase() === 'lockfile') continue;
    const childSrc = join(srcRoot, entry.name);
    const childDst = join(dstRoot, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(childSrc, childDst, nextRel, kind, skipCache, out);
    } else if (entry.isFile()) {
      const fStat = lstatSync(childSrc);
      out.push({
        src: childSrc,
        dst: childDst,
        relKey: nextRel,
        size: fStat.size,
        kind,
      });
    }
  }
}

function buildCopyPlan(
  candidates: MigrationCandidates,
  targetDataDir: string,
  targetUserDataDir: string,
): CopyItem[] {
  const skipCache =
    getEnvWithFallback('KANDELA_MIGRATION_SKIP_CACHE', 'ASTRA_MIGRATION_SKIP_CACHE') === '1';
  const items: CopyItem[] = [];

  if (candidates.oldDataDir) {
    const srcRoot = candidates.oldDataDir;
    const dirsToScan: string[] = [...DATA_COPY_SUBDIRS];
    if (!skipCache) dirsToScan.push('cache');
    for (const sub of dirsToScan) {
      collectFilesRecursively(
        join(srcRoot, sub),
        join(targetDataDir, sub),
        sub,
        'data',
        skipCache,
        items,
      );
    }
    // Copy any unexpected user folders/files in oldDataDir excluding transient files
    if (existsSync(srcRoot)) {
      for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
        if (
          (dirsToScan as readonly string[]).includes(entry.name) ||
          entry.name === 'cache' ||
          entry.name === MIGRATION_INCOMPLETE_FILENAME ||
          entry.name === MIGRATION_MARKER_FILENAME
        ) {
          continue;
        }
        collectFilesRecursively(
          join(srcRoot, entry.name),
          join(targetDataDir, entry.name),
          entry.name,
          'data',
          skipCache,
          items,
        );
      }
    }
  }

  if (candidates.primaryOldUserDataDir && existsSync(candidates.primaryOldUserDataDir)) {
    for (const itemName of USERDATA_COPY_ITEMS) {
      const srcItem = join(candidates.primaryOldUserDataDir, itemName);
      if (existsSync(srcItem)) {
        collectFilesRecursively(
          srcItem,
          join(targetUserDataDir, itemName),
          `userData/${itemName}`,
          'userdata',
          skipCache,
          items,
        );
      }
    }
  }

  return items;
}

function resolveMigrationLogsDir(targetDataDir: string): string {
  return join(dirname(targetDataDir), 'KandelaDesk-Migration-Logs');
}

function writeMigrationDiagnosticLog(
  logsDir: string,
  filename: string,
  payload: Record<string, unknown>,
): string {
  mkdirSync(logsDir, { recursive: true });
  const target = join(logsDir, filename);
  writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  return target;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function readSplashLogoTag(): string {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'assets', 'icon.png')]
    : [resolve(__dirname, '../assets/icon.png'), join(process.resourcesPath, 'assets', 'icon.png')];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        const b64 = readFileSync(p).toString('base64');
        return `<img src="data:image/png;base64,${b64}" alt="${BRAND_NAME}" width="38" height="38" style="display:block;border-radius:9px;" />`;
      } catch {
        // fallback cleanly
      }
    }
  }
  return '<div class="badge">K</div>';
}

function findBundledFontFile(prefix: string): string | null {
  const searchDirs = app.isPackaged
    ? [join(process.resourcesPath, 'renderer', 'assets')]
    : [
        resolve(__dirname, '../../../node_modules/@fontsource-variable/plus-jakarta-sans/files'),
        resolve(__dirname, '../../../node_modules/@fontsource-variable/jetbrains-mono/files'),
        resolve(__dirname, '../../renderer/node_modules/@fontsource-variable/plus-jakarta-sans/files'),
        resolve(__dirname, '../../renderer/node_modules/@fontsource-variable/jetbrains-mono/files'),
        resolve(__dirname, '../../renderer/dist/assets'),
      ];
  for (const dir of searchDirs) {
    if (!existsSync(dir)) continue;
    try {
      const match = readdirSync(dir).find(
        (name) => name.startsWith(prefix) && name.endsWith('.woff2'),
      );
      if (match) return join(dir, match);
    } catch {
      // Ignore unreadable candidate dir
    }
  }
  return null;
}

function readSplashFontFaceCss(): string {
  const specs: Array<{ family: string; weight: string; prefix: string }> = [
    {
      family: 'Plus Jakarta Sans Variable',
      weight: '200 800',
      prefix: 'plus-jakarta-sans-latin-wght-normal',
    },
    {
      family: 'JetBrains Mono Variable',
      weight: '100 800',
      prefix: 'jetbrains-mono-latin-wght-normal',
    },
  ];
  const rules: string[] = [];
  for (const spec of specs) {
    const file = findBundledFontFile(spec.prefix);
    if (!file) continue;
    try {
      const b64 = readFileSync(file).toString('base64');
      rules.push(
        `@font-face { font-family: '${spec.family}'; font-style: normal; font-weight: ${spec.weight}; font-display: swap; src: url(data:font/woff2;base64,${b64}) format('woff2-variations'); }`,
      );
    } catch {
      // Fall back safely to system-ui
    }
  }
  return rules.join('\n');
}

function createSplashWindow(hiddenTest: boolean): BrowserWindow {
  const logoTag = readSplashLogoTag();
  const fontCss = readSplashFontFaceCss();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Migrating your data to KandelaDesk...</title>
<style>
  ${fontCss}
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: "Plus Jakarta Sans Variable", system-ui, sans-serif;
    background: #09090d;
    color: #f1eff7;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100vh;
    padding: 20px;
  }
  .card {
    width: 100%;
    background: #111118;
    border: 1px solid #242332;
    border-radius: 12px;
    padding: 22px 24px;
  }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
  .badge {
    width: 38px; height: 38px; border-radius: 9px;
    background: #0d0a16; border: 1px solid #9333ea;
    color: #ec4899; font-weight: 800; font-size: 16px;
    display: flex; align-items: center; justify-content: center;
  }
  h1 { margin: 0; font-size: 16px; letter-spacing: -0.01em; }
  .sub { color: #a19eb4; font-size: 12px; margin-top: 2px; }
  .bar-bg {
    width: 100%; height: 8px; background: #0c0c12;
    border-radius: 999px; overflow: hidden; margin: 14px 0 8px;
    border: 1px solid #242332;
  }
  .bar-fill {
    height: 100%; width: 5%;
    background: linear-gradient(90deg, #9333ea, #ec4899);
    transition: width 120ms ease;
  }
  .meta { display: flex; justify-content: space-between; font-size: 12px; color: #d6d3e6; font-variant-numeric: tabular-nums; }
  #pct { font-family: "JetBrains Mono Variable", monospace; font-variant-numeric: tabular-nums; }
  .note { margin-top: 10px; font-size: 11px; color: #76738a; }
</style>
</head>
<body>
  <div class="card">
    <div class="brand">
      ${logoTag}
      <div>
        <h1>Migrating your data to KandelaDesk...</h1>
        <div class="sub">Copying &amp; verifying databases, sessions, journal &amp; market files safely</div>
      </div>
    </div>
    <div class="bar-bg"><div class="bar-fill" id="bar"></div></div>
    <div class="meta">
      <span id="stage">Preparing safe copy...</span>
      <span id="pct">0%</span>
    </div>
    <div class="note">Your original Trading Astra folder stays completely untouched.</div>
  </div>
</body>
</html>`;

  const win = new BrowserWindow({
    width: 520,
    height: 250,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    ...(process.platform === 'win32' ? { accentColor: '#262134' } : {}),
    show: !hiddenTest,
    title: 'Migrating your data to KandelaDesk...',
    backgroundColor: '#09090d',
    webPreferences: {
      partition: 'kandela-migration-splash',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return win;
}

async function updateSplashProgress(
  win: BrowserWindow | null,
  pct: number,
  stageText: string,
): Promise<void> {
  if (!win || win.isDestroyed()) return;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  try {
    await win.webContents.executeJavaScript(
      `(() => {
        const b = document.getElementById('bar');
        const p = document.getElementById('pct');
        const s = document.getElementById('stage');
        if (b) b.style.width = '${clamped}%';
        if (p) p.textContent = '${clamped}%';
        if (s) s.textContent = ${JSON.stringify(stageText)};
      })();`,
    );
  } catch {
    // Ignore transient splash update errors
  }
}

async function promptConflictResolution(
  oldDataDir: string,
  targetDataDir: string,
  hiddenTest: boolean,
): Promise<ConflictChoice> {
  const autoChoice = getEnvWithFallback(
    'KANDELA_MIGRATION_CONFLICT_CHOICE',
    'ASTRA_MIGRATION_CONFLICT_CHOICE',
  );
  if (autoChoice === 'keep_existing' || autoChoice === 'use_old' || autoChoice === 'cancel') {
    return autoChoice;
  }

  return new Promise<ConflictChoice>((resolveChoice) => {
    const channel = `kandela-migration-conflict-${Date.now()}`;
    let settled = false;
    const finish = (choice: ConflictChoice, win: BrowserWindow) => {
      if (settled) return;
      settled = true;
      ipcMain.removeAllListeners(channel);
      if (!win.isDestroyed()) win.destroy();
      resolveChoice(choice);
    };

    const fontCss = readSplashFontFaceCss();
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${BRAND_NAME} — Existing Data Conflict</title>
<style>
  ${fontCss}
  body { margin: 0; font-family: "Plus Jakarta Sans Variable", system-ui, sans-serif; background: #09090d; color: #f1eff7; padding: 22px; }
  .card { background: #111118; border: 1px solid #242332; border-radius: 10px; padding: 20px; }
  h1 { margin: 0 0 8px; font-size: 17px; color: #fbbf24; }
  p { font-size: 13px; color: #d6d3e6; line-height: 1.45; margin: 8px 0; }
  code { display: block; font-family: "JetBrains Mono Variable", monospace; background: #0c0c12; border: 1px solid #242332; padding: 6px 8px; border-radius: 6px; font-size: 11px; margin: 4px 0; word-break: break-all; color: #e6e3f0; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
  button { padding: 8px 14px; border-radius: 6px; border: 1px solid #36344a; background: #181822; color: #f1eff7; font-family: inherit; font-weight: 600; cursor: pointer; font-size: 12px; }
  button.primary { background: #9333ea; border-color: #a855f7; color: #ffffff; }
</style>
</head>
<body>
  <div class="card">
    <h1>Both Trading Astra and KandelaDesk folders contain data</h1>
    <p>To prevent silent merging or data loss, choose which folder KandelaDesk should use:</p>
    <code>Existing KandelaDesk: ${escapeHtml(targetDataDir)}</code>
    <code>Legacy Trading Astra: ${escapeHtml(oldDataDir)}</code>
    <div class="actions">
      <button id="keep-btn" class="primary" onclick="choose('keep_existing')">Use existing KandelaDesk</button>
      <button id="use-old-btn" onclick="choose('use_old')">Back up &amp; copy Trading Astra data</button>
      <button id="cancel-btn" onclick="choose('cancel')">Quit</button>
    </div>
  </div>
  <script>
    const { ipcRenderer } = require('electron');
    function choose(c) { ipcRenderer.send(${JSON.stringify(channel)}, c); }
  </script>
</body>
</html>`;

    const win = new BrowserWindow({
      width: 580,
      height: 330,
      resizable: false,
      autoHideMenuBar: true,
      ...(process.platform === 'win32' ? { accentColor: '#262134' } : {}),
      show: !hiddenTest,
      title: `${BRAND_NAME} — Choose Data Folder`,
      backgroundColor: '#09090d',
      webPreferences: {
        partition: 'kandela-migration-conflict',
        nodeIntegration: true,
        contextIsolation: false,
      },
    });
    ipcMain.once(channel, (_evt, choice: ConflictChoice) => {
      finish(
        choice === 'keep_existing' || choice === 'use_old' ? choice : 'cancel',
        win,
      );
    });
    win.on('closed', () => {
      if (!settled) {
        settled = true;
        ipcMain.removeAllListeners(channel);
        resolveChoice('cancel');
      }
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
}

async function promptMigrationError(
  errorMessage: string,
  logsDir: string,
  hiddenTest: boolean,
): Promise<FailureChoice> {
  const autoAction = getEnvWithFallback(
    'KANDELA_MIGRATION_ERROR_CHOICE',
    'ASTRA_MIGRATION_ERROR_CHOICE',
  );
  if (autoAction === 'retry' || autoAction === 'cancel') {
    return autoAction;
  }

  return new Promise<FailureChoice>((resolveChoice) => {
    const channel = `kandela-migration-err-${Date.now()}`;
    const openLogsChannel = `kandela-migration-open-logs-${Date.now()}`;
    let settled = false;
    const finish = (choice: FailureChoice, win: BrowserWindow) => {
      if (settled) return;
      settled = true;
      ipcMain.removeAllListeners(channel);
      ipcMain.removeAllListeners(openLogsChannel);
      if (!win.isDestroyed()) win.destroy();
      resolveChoice(choice);
    };

    const fontCss = readSplashFontFaceCss();
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${BRAND_NAME} — Migration Error</title>
<style>
  ${fontCss}
  body { margin: 0; font-family: "Plus Jakarta Sans Variable", system-ui, sans-serif; background: #09090d; color: #f1eff7; padding: 22px; }
  .card { background: #171018; border: 1px solid #991b1b; border-radius: 10px; padding: 20px; }
  h1 { margin: 0 0 8px; font-size: 17px; color: #fca5a5; }
  p { font-size: 13px; color: #e6e3f0; line-height: 1.45; }
  pre { font-family: "JetBrains Mono Variable", monospace; background: #0c0c12; border: 1px solid #242332; padding: 10px; border-radius: 6px; font-size: 11px; white-space: pre-wrap; max-height: 120px; overflow: auto; }
  .actions { display: flex; gap: 8px; margin-top: 14px; }
  button { padding: 8px 14px; border-radius: 6px; border: 1px solid #36344a; background: #181822; color: #f1eff7; font-family: inherit; font-weight: 600; cursor: pointer; font-size: 12px; }
  button.primary { background: #9333ea; border-color: #a855f7; color: #ffffff; }
</style>
</head>
<body>
  <div class="card">
    <h1>Data Migration Failed — App Did Not Start</h1>
    <p>Your original Trading Astra data was not modified, and any partial KandelaDesk copy was safely removed.</p>
    <pre>${escapeHtml(errorMessage)}</pre>
    <div class="actions">
      <button id="retry-btn" class="primary" onclick="sendChoice('retry')">Retry</button>
      <button id="open-logs-btn" onclick="openLogs()">Open logs</button>
      <button id="quit-btn" onclick="sendChoice('cancel')">Quit</button>
    </div>
  </div>
  <script>
    const { ipcRenderer } = require('electron');
    function sendChoice(c) { ipcRenderer.send(${JSON.stringify(channel)}, c); }
    function openLogs() { ipcRenderer.send(${JSON.stringify(openLogsChannel)}); }
  </script>
</body>
</html>`;

    const win = new BrowserWindow({
      width: 560,
      height: 340,
      resizable: false,
      autoHideMenuBar: true,
      ...(process.platform === 'win32' ? { accentColor: '#262134' } : {}),
      show: !hiddenTest,
      title: `${BRAND_NAME} — Migration Error`,
      backgroundColor: '#09090d',
      webPreferences: {
        partition: 'kandela-migration-error',
        nodeIntegration: true,
        contextIsolation: false,
      },
    });
    ipcMain.on(openLogsChannel, () => {
      mkdirSync(logsDir, { recursive: true });
      void shell.openPath(logsDir);
    });
    ipcMain.once(channel, (_evt, choice: FailureChoice) => {
      finish(choice === 'retry' ? 'retry' : 'cancel', win);
    });
    win.on('closed', () => {
      if (!settled) {
        settled = true;
        ipcMain.removeAllListeners(channel);
        ipcMain.removeAllListeners(openLogsChannel);
        resolveChoice('cancel');
      }
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
}

function cleanupPartialTargetSafely(
  targetDataDir: string,
  targetUserDataDir: string,
  copiedUserDataSubpaths: string[],
): void {
  const incompleteFlag = join(targetDataDir, MIGRATION_INCOMPLETE_FILENAME);
  const completedFlag = join(targetDataDir, MIGRATION_MARKER_FILENAME);
  // Strict safety: ONLY remove targetDataDir if OUR incomplete marker exists and completion marker does not.
  if (existsSync(incompleteFlag) && !existsSync(completedFlag)) {
    rmSync(targetDataDir, { recursive: true, force: true });
  }
  for (const relSub of copiedUserDataSubpaths) {
    const p = join(targetUserDataDir, relSub);
    if (existsSync(p)) {
      try {
        rmSync(p, { recursive: true, force: true });
      } catch {
        // Ignore if Chromium holds a transient lock on non-app userData cache
      }
    }
  }
}

export interface MigrationVerifyBackendDeps {
  backendDir: string;
  pythonBin?: string;
  sidecarExe?: string;
}

export async function runFirstLaunchMigration(opts: {
  paths: DesktopPaths;
  targetUserDataDir: string;
  logger: DesktopLogger;
  backendDeps: MigrationVerifyBackendDeps;
}): Promise<MigrationOutcome> {
  const { paths, targetUserDataDir, logger, backendDeps } = opts;
  const hiddenTest = getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1';
  const candidates = resolveMigrationCandidates(paths);

  const statusFile = getEnvWithFallback(
    'KANDELA_TEST_MIGRATION_STATUS_FILE',
    'ASTRA_TEST_MIGRATION_STATUS_FILE',
  );
  const recordStatus = (payload: Record<string, unknown>) => {
    if (!statusFile) return;
    try {
      mkdirSync(dirname(statusFile), { recursive: true });
      writeFileSync(statusFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    } catch {
      // Ignore test trace failure
    }
  };

  for (;;) {
    const existingMarker = readMigrationMarker(paths.dataDir);
    const incompletePath = join(paths.dataDir, MIGRATION_INCOMPLETE_FILENAME);

    if (existingMarker && !existsSync(incompletePath)) {
      recordStatus({ state: 'noop', marker: existingMarker });
      return { action: 'noop', marker: existingMarker };
    }

    // Handle crash/interruption left behind by a prior run
    if (existsSync(incompletePath) && !existingMarker) {
      const diagLogs = resolveMigrationLogsDir(paths.dataDir);
      const errMsg =
        'Previous migration to KandelaDesk was interrupted before completion. ' +
        'Partial target data was removed while keeping Trading Astra data intact.';
      writeMigrationDiagnosticLog(diagLogs, 'migration-error.log', {
        ts: new Date().toISOString(),
        stage: 'interrupted_previous_run',
        error: errMsg,
        oldDataDir: candidates.oldDataDir,
        targetDataDir: paths.dataDir,
      });
      cleanupPartialTargetSafely(paths.dataDir, targetUserDataDir, []);
      recordStatus({ state: 'error', error: errMsg, logsDir: diagLogs });
      const choice = await promptMigrationError(errMsg, diagLogs, hiddenTest);
      if (choice === 'retry') {
        continue;
      }
      return { action: 'abort', error: errMsg };
    }

    const oldHasData = Boolean(
      candidates.oldDataDir && hasSubstantialAppData(candidates.oldDataDir),
    );
    const oldHasUserData = Boolean(
      candidates.primaryOldUserDataDir && hasElectronStorageData(candidates.primaryOldUserDataDir),
    );

    if (!oldHasData && !oldHasUserData) {
      recordStatus({ state: 'fresh' });
      return { action: 'fresh' };
    }

    // Both old and new folders already exist with substantial data -> prompt user, never merge silently.
    if (hasSubstantialAppData(paths.dataDir)) {
      recordStatus({
        state: 'conflict',
        oldDataDir: candidates.oldDataDir,
        targetDataDir: paths.dataDir,
      });
      const choice = await promptConflictResolution(
        candidates.oldDataDir ?? candidates.primaryOldUserDataDir ?? '',
        paths.dataDir,
        hiddenTest,
      );
      if (choice === 'cancel') {
        return { action: 'abort', error: 'User cancelled migration folder selection.' };
      }
      if (choice === 'keep_existing') {
        const marker: MigrationMarker = {
          schema_version: MIGRATION_SCHEMA_VERSION,
          status: 'completed',
          resolution: 'kept_existing_target',
          app_version: app.getVersion(),
          migrated_at_utc: new Date().toISOString(),
          source_data_dir: candidates.oldDataDir,
          source_userdata_dirs: candidates.primaryOldUserDataDir
            ? [candidates.primaryOldUserDataDir]
            : [],
          target_data_dir: paths.dataDir,
          target_userdata_dir: targetUserDataDir,
          file_count: 0,
          total_bytes: 0,
          sqlite_hashes: {},
          session_state_hashes: {},
          sessions_checked: 0,
          sessions_openable: 0,
          journal_entries_count: 0,
          drawings_count: 0,
          templates_count: 0,
          path_rewrites: [],
        };
        mkdirSync(paths.dataDir, { recursive: true });
        writeFileSync(
          join(paths.dataDir, MIGRATION_MARKER_FILENAME),
          `${JSON.stringify(marker, null, 2)}\n`,
          'utf-8',
        );
        return { action: 'kept_existing', marker };
      }

      // choice === 'use_old': back up existing target safely (never silently overwrite/merge)
      const backupDir = `${paths.dataDir}.pre-migration-backup-${Date.now()}`;
      renameSync(paths.dataDir, backupDir);
    }

    // Perform full copy + verification with splash progress.
    // Copy Electron userData entries BEFORE creating any BrowserWindow so Chromium never opens
    // an empty Local Storage / IndexedDB LevelDB directory first and overwrites copied files.
    let splash: BrowserWindow | null = null;
    const copiedUserSubpaths: string[] = [];
    try {
      mkdirSync(paths.dataDir, { recursive: true });
      writeFileSync(
        incompletePath,
        JSON.stringify({ startedAtUtc: new Date().toISOString(), appVersion: app.getVersion() }),
        'utf-8',
      );

      const rawPlan = buildCopyPlan(candidates, paths.dataDir, targetUserDataDir);
      const plan = rawPlan.filter(
        (it) => !(it.kind === 'userdata' && basename(it.src) === 'LOCK'),
      );
      const userDataItems = plan.filter((it) => it.kind === 'userdata');
      const dataItems = plan.filter((it) => it.kind === 'data');
      const totalFiles = plan.length;
      const totalBytes = plan.reduce((acc, it) => acc + it.size, 0);

      let userDataVerifiedBytes = 0;
      for (const item of userDataItems) {
        mkdirSync(dirname(item.dst), { recursive: true });
        copyFileSync(item.src, item.dst);
        const topItem = item.relKey.split('/')[1];
        if (topItem && !copiedUserSubpaths.includes(topItem)) {
          copiedUserSubpaths.push(topItem);
        }
        if (!existsSync(item.dst)) {
          throw new Error(`Copied userData file missing at destination: ${item.relKey}`);
        }
        const dstSize = statSync(item.dst).size;
        if (dstSize !== item.size) {
          throw new Error(
            `Byte size mismatch for ${item.relKey}: expected ${item.size}, got ${dstSize}`,
          );
        }
        userDataVerifiedBytes += dstSize;
      }

      splash = createSplashWindow(hiddenTest);
      await updateSplashProgress(splash, 5, 'Scanning Trading Astra files...');

      const dataTotal = dataItems.length;
      for (let i = 0; i < dataTotal; i += 1) {
        const item = dataItems[i];
        if (!item) continue;
        mkdirSync(dirname(item.dst), { recursive: true });
        copyFileSync(item.src, item.dst);
        if (i % 15 === 0 || i === dataTotal - 1) {
          const pct = 8 + Math.round(((i + 1) / Math.max(1, dataTotal)) * 62);
          await updateSplashProgress(
            splash,
            pct,
            `Copying ${i + 1}/${dataTotal}: ${basename(item.src)}`,
          );
        }
        if (
          i === Math.floor(dataTotal / 2) &&
          getEnvWithFallback('KANDELA_MIGRATION_SIMULATE_FAIL', 'ASTRA_MIGRATION_SIMULATE_FAIL') ===
            'copy'
        ) {
          throw new Error('Simulated interrupted copy failure (KANDELA_MIGRATION_SIMULATE_FAIL=copy).');
        }
      }

      // Verification Step 1: exact file counts & byte sizes
      await updateSplashProgress(splash, 74, 'Verifying file counts and byte sizes...');
      let verifiedBytes = userDataVerifiedBytes;
      for (const item of dataItems) {
        if (!existsSync(item.dst)) {
          throw new Error(`Copied file missing at destination: ${item.relKey}`);
        }
        const dstSize = statSync(item.dst).size;
        if (dstSize !== item.size) {
          throw new Error(
            `Byte size mismatch for ${item.relKey}: expected ${item.size}, got ${dstSize}`,
          );
        }
        verifiedBytes += dstSize;
      }
      if (verifiedBytes !== totalBytes) {
        throw new Error(`Total copied bytes mismatch: expected ${totalBytes}, got ${verifiedBytes}`);
      }

      // Verification Step 2: SHA-256 of SQLite DBs & session .json.gz files
      await updateSplashProgress(splash, 82, 'Verifying SHA-256 checksums...');
      for (const item of plan) {
        if (item.kind !== 'data') continue;
        const low = item.relKey.toLowerCase();
        if (
          low.endsWith('.db') ||
          low.endsWith('.sqlite') ||
          low.endsWith('.sqlite3') ||
          low.endsWith('.json.gz')
        ) {
          const srcHash = sha256File(item.src);
          const dstHash = sha256File(item.dst);
          if (srcHash !== dstHash) {
            throw new Error(`SHA-256 verification failed for ${item.relKey}`);
          }
        }
      }

      if (
        getEnvWithFallback('KANDELA_MIGRATION_SIMULATE_FAIL', 'ASTRA_MIGRATION_SIMULATE_FAIL') ===
        'verify'
      ) {
        throw new Error(
          'Simulated verification failure (KANDELA_MIGRATION_SIMULATE_FAIL=verify).',
        );
      }

      // Verification Step 3: Python SQLite PRAGMA integrity_check, session openability, path check
      await updateSplashProgress(splash, 90, 'Checking SQLite integrity and sessions...');
      const commonArgs = [
        '--target',
        paths.dataDir,
        ...(candidates.oldDataDir ? ['--source', candidates.oldDataDir] : []),
        '--new-userdata',
        targetUserDataDir,
        ...(candidates.primaryOldUserDataDir
          ? ['--old-userdata', candidates.primaryOldUserDataDir]
          : []),
      ];
      const verifyExecutable = backendDeps.sidecarExe || backendDeps.pythonBin;
      if (!verifyExecutable) {
        throw new Error('No sidecar or Python executable available to verify migrated data.');
      }
      const pyArgs = backendDeps.sidecarExe
        ? ['--verify-migration', ...commonArgs]
        : ['-m', 'app.core.migration_verify', ...commonArgs];
      const pyRes = spawnSync(verifyExecutable, pyArgs, {
        cwd: backendDeps.backendDir,
        env: backendDeps.sidecarExe
          ? { ...process.env }
          : {
              ...process.env,
              PYTHONPATH: backendDeps.backendDir,
            },
        encoding: 'utf-8',
        windowsHide: true,
      });
      if (pyRes.status !== 0) {
        const stderr = (pyRes.stderr || '').trim();
        const stdout = (pyRes.stdout || '').trim();
        let reason = stderr || stdout || `migration_verify exited with code ${pyRes.status}`;
        try {
          const parsedErr = JSON.parse(stdout) as { error?: string };
          if (parsedErr.error) reason = parsedErr.error;
        } catch {
          // keep raw message
        }
        throw new Error(reason);
      }
      const pySummary = JSON.parse((pyRes.stdout || '{}').trim()) as {
        ok?: boolean;
        sqlite_hashes?: Record<string, string>;
        session_state_hashes?: Record<string, string>;
        sessions_checked?: number;
        sessions_openable?: number;
        journal_entries_count?: number;
        drawings_count?: number;
        templates_count?: number;
        path_rewrites?: Array<{ location: string; old: string; new: string }>;
      };
      if (!pySummary.ok) {
        throw new Error('Backend session and SQLite verification returned ok=false.');
      }

      // Finalize: remove .incomplete, write marker
      const marker: MigrationMarker = {
        schema_version: MIGRATION_SCHEMA_VERSION,
        status: 'completed',
        resolution: 'copied_and_verified',
        app_version: app.getVersion(),
        migrated_at_utc: new Date().toISOString(),
        source_data_dir: candidates.oldDataDir,
        source_userdata_dirs: candidates.primaryOldUserDataDir
          ? [candidates.primaryOldUserDataDir]
          : [],
        target_data_dir: paths.dataDir,
        target_userdata_dir: targetUserDataDir,
        file_count: totalFiles,
        total_bytes: totalBytes,
        sqlite_hashes: pySummary.sqlite_hashes ?? {},
        session_state_hashes: pySummary.session_state_hashes ?? {},
        sessions_checked: pySummary.sessions_checked ?? 0,
        sessions_openable: pySummary.sessions_openable ?? 0,
        journal_entries_count: pySummary.journal_entries_count ?? 0,
        drawings_count: pySummary.drawings_count ?? 0,
        templates_count: pySummary.templates_count ?? 0,
        path_rewrites: pySummary.path_rewrites ?? [],
      };
      writeFileSync(
        join(paths.dataDir, MIGRATION_MARKER_FILENAME),
        `${JSON.stringify(marker, null, 2)}\n`,
        'utf-8',
      );
      if (existsSync(incompletePath)) {
        rmSync(incompletePath, { force: true });
      }

      await updateSplashProgress(splash, 100, 'Migration verified successfully.');
      if (splash && !splash.isDestroyed()) splash.destroy();

      logger.ensureLogDir();
      logger.info('First-launch migration from Trading Astra completed and verified', {
        fileCount: marker.file_count,
        totalBytes: marker.total_bytes,
        sessionsChecked: marker.sessions_checked,
        sessionsOpenable: marker.sessions_openable,
        pathRewrites: marker.path_rewrites.length,
      });

      recordStatus({ state: 'migrated', marker });
      return { action: 'migrated', marker };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      if (splash && !splash.isDestroyed()) splash.destroy();
      const diagLogs = resolveMigrationLogsDir(paths.dataDir);
      writeMigrationDiagnosticLog(diagLogs, 'migration-error.log', {
        ts: new Date().toISOString(),
        stage: 'copy_or_verify',
        error: errorMsg,
        oldDataDir: candidates.oldDataDir,
        targetDataDir: paths.dataDir,
      });
      cleanupPartialTargetSafely(paths.dataDir, targetUserDataDir, copiedUserSubpaths);

      recordStatus({ state: 'error', error: errorMsg, logsDir: diagLogs });
      const choice = await promptMigrationError(errorMsg, diagLogs, hiddenTest);
      if (choice === 'retry') {
        continue;
      }
      return { action: 'abort', error: errorMsg };
    }
  }
}

export function getOldDataMigrationStatus(paths: DesktopPaths): OldDataMigrationStatus {
  const marker = readMigrationMarker(paths.dataDir);
  const candidates = resolveMigrationCandidates(paths);

  const existingLegacyPaths: string[] = [];
  let totalSizeBytes = 0;
  for (const p of candidates.legacyCleanupPaths) {
    if (existsSync(p)) {
      // Extra safety guard: never report target data dir itself
      if (resolve(p) === resolve(paths.dataDir)) continue;
      existingLegacyPaths.push(p);
      totalSizeBytes += computePathSizeBytes(p);
    }
  }

  const oldUserDataDirs = existingLegacyPaths.filter((p) => p !== candidates.oldDataDir);
  const oldDataPresent = existingLegacyPaths.length > 0;
  const migrationSucceeded = Boolean(marker && marker.status === 'completed');

  return {
    oldDataPresent,
    oldDataPaths: existingLegacyPaths,
    totalSizeBytes,
    migrationSucceeded,
    migratedAtUtc: marker?.migrated_at_utc ?? null,
    migratedFileCount: marker?.file_count ?? 0,
    canDeleteOldData: Boolean(oldDataPresent && migrationSucceeded),
    oldDataDir:
      candidates.oldDataDir && existsSync(candidates.oldDataDir) ? candidates.oldDataDir : null,
    oldUserDataDirs,
  };
}

export function deleteOldTradingAstraData(
  paths: DesktopPaths,
  confirmationText: string,
): DeleteOldDataResult {
  if (confirmationText.trim() !== DELETE_CONFIRMATION_PHRASE) {
    return {
      ok: false,
      deletedPaths: [],
      freedBytes: 0,
      error: `Type "${DELETE_CONFIRMATION_PHRASE}" exactly to confirm removing old Trading Astra folders.`,
    };
  }

  const status = getOldDataMigrationStatus(paths);
  if (!status.migrationSucceeded) {
    return {
      ok: false,
      deletedPaths: [],
      freedBytes: 0,
      error: 'Old Trading Astra data cannot be deleted until migration succeeds and is verified.',
    };
  }
  if (!status.oldDataPresent || status.oldDataPaths.length === 0) {
    return {
      ok: false,
      deletedPaths: [],
      freedBytes: 0,
      error: 'No legacy Trading Astra data folders were found.',
    };
  }

  const deletedPaths: string[] = [];
  let freedBytes = 0;
  for (const legacyPath of status.oldDataPaths) {
    const resolved = resolve(legacyPath);
    // Triple safety check: never delete KandelaDesk target directory or anything unrelated
    if (resolved === resolve(paths.dataDir)) continue;
    const leaf = basename(resolved).toLowerCase();
    const isLegacyNamed =
      leaf.includes('tradingastra') ||
      leaf.includes('trading astra') ||
      leaf.includes('trading-astra') ||
      resolved.toLowerCase().includes('@trading-astra') ||
      Boolean(getEnvWithFallback('KANDELA_MIGRATION_OLD_DATA_DIR', 'ASTRA_MIGRATION_OLD_DATA_DIR')) ||
      Boolean(
        getEnvWithFallback(
          'KANDELA_MIGRATION_OLD_USERDATA_DIR',
          'ASTRA_MIGRATION_OLD_USERDATA_DIR',
        ),
      );
    if (!isLegacyNamed) continue;

    try {
      const bytes = computePathSizeBytes(resolved);
      rmSync(resolved, { recursive: true, force: true });
      deletedPaths.push(resolved);
      freedBytes += bytes;
    } catch (err) {
      return {
        ok: false,
        deletedPaths,
        freedBytes,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: true, deletedPaths, freedBytes };
}
