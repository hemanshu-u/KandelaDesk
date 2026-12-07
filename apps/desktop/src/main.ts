import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, shell } from 'electron';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  BRAND_APP_ID,
  BRAND_NAME,
  type CrashRecoveryStatus,
  type CrashReportPayload,
  type SidecarStatusSnapshot,
} from '@kandeladesk/shared-types';
import {
  clearLaunchRecoverySentinel,
  initLaunchRecoverySentinel,
  writeDesktopCrashReport,
} from './crashHandler.js';
import { drainDeprecatedEnvNotices, getEnvWithFallback } from './env.js';
import { DesktopLogger, resolveDefaultDataDir, resolveDesktopPaths } from './logger.js';
import {
  deleteOldTradingAstraData,
  getOldDataMigrationStatus,
  runFirstLaunchMigration,
} from './migration.js';
import { BackendSidecarManager } from './sidecar.js';

app.setName(BRAND_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId(BRAND_APP_ID);
}
nativeTheme.themeSource = 'dark';

const paths = resolveDesktopPaths();
const hasExplicitUserDataArg = process.argv.some((arg) =>
  arg.startsWith('--user-data-dir'),
);
if (!hasExplicitUserDataArg) {
  const envUserData = getEnvWithFallback('KANDELA_USER_DATA_DIR', 'ASTRA_USER_DATA_DIR');
  const targetUserData = envUserData
    ? resolve(envUserData)
    : paths.isCustomDataDir
      ? resolve(`${paths.dataDir}-UserData`)
      : resolveDefaultDataDir('KandelaDesk-UserData');
  app.setPath('userData', targetUserData);
}

const devMode = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL);
const consoleLogFlag = getEnvWithFallback('KANDELA_CONSOLE_LOG', 'ASTRA_CONSOLE_LOG');
const logger = new DesktopLogger(paths, devMode || consoleLogFlag === '1', true);
const sidecar = new BackendSidecarManager(paths, logger, devMode);

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let isMigrationPending = true;
let launchRecoveryStatus: CrashRecoveryStatus = {
  unexpectedExit: false,
  previousStartedAtUtc: null,
  latestCrashReportPath: null,
  reason: null,
};

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception in Electron main process', {
    message: error.message,
    stack: error.stack,
  });
  writeDesktopCrashReport(paths, {
    source: 'electron-main',
    message: error.message,
    stack: error.stack,
    context: { phase: 'uncaughtException' },
  });
});

process.on('unhandledRejection', (reason) => {
  const stackOrMsg = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
  logger.error('Unhandled promise rejection in Electron main process', {
    reason: stackOrMsg,
  });
  writeDesktopCrashReport(paths, {
    source: 'electron-main',
    message: reason instanceof Error ? reason.message : String(reason),
    stack: stackOrMsg,
    context: { phase: 'unhandledRejection' },
  });
});

function broadcastStatus(snapshot: SidecarStatusSnapshot): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sidecar:status-changed', snapshot);
  }
}

sidecar.on('status', (snapshot: SidecarStatusSnapshot) => {
  broadcastStatus(snapshot);
  maybeWriteSmokeReadyFile(snapshot);
  if (snapshot.state === 'error' && !isQuitting) {
    writeDesktopCrashReport(paths, {
      source: 'sidecar-exit',
      message: snapshot.message,
      stack: snapshot.errorDetails ?? '',
      context: { state: snapshot.state },
    });
  }
});

function maybeWriteSmokeReadyFile(snapshot: SidecarStatusSnapshot): void {
  const readyFile = getEnvWithFallback('KANDELA_TEST_READY_FILE', 'ASTRA_TEST_READY_FILE');
  if (!readyFile || snapshot.state !== 'ready') {
    return;
  }
  const runtime = sidecar.getRuntimeInfo();
  writeFileSync(
    readyFile,
    JSON.stringify({
      electronPid: process.pid,
      backendPid: runtime.backendPid,
      port: runtime.port,
      baseUrl: runtime.baseUrl,
      writtenAt: Date.now(),
    }),
    'utf-8'
  );

  const autoQuitMs = Number(
    getEnvWithFallback('KANDELA_TEST_AUTO_QUIT_MS', 'ASTRA_TEST_AUTO_QUIT_MS') || '0',
  );
  if (autoQuitMs > 0) {
    setTimeout(() => {
      void shutdownAndQuit();
    }, autoQuitMs);
  }
}

function resolveRendererEntry(): { type: 'url'; value: string } | { type: 'file'; value: string } {
  const devUrl = process.env.VITE_DEV_SERVER_URL?.trim();
  if (devUrl) {
    return { type: 'url', value: devUrl };
  }

  const packagedIndex = join(process.resourcesPath, 'renderer', 'index.html');
  if (app.isPackaged && existsSync(packagedIndex)) {
    return { type: 'file', value: packagedIndex };
  }

  return {
    type: 'file',
    value: resolve(__dirname, '../../renderer/dist/index.html'),
  };
}

function resolveWindowIconPath(): string | undefined {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'assets', 'icon.png'),
        join(process.resourcesPath, 'assets', 'icon.ico'),
      ]
    : [
        resolve(__dirname, '../assets/icon.png'),
        resolve(__dirname, '../assets/icon.ico'),
      ];
  return candidates.find((p) => existsSync(p));
}

const WINDOW_THEME_CONFIG = {
  dark: {
    backgroundColor: '#09090d',
    overlayColor: '#0e0e14',
    symbolColor: '#ebe8f5',
    accentColor: '#262134',
  },
  light: {
    backgroundColor: '#f4f4f8',
    overlayColor: '#ffffff',
    symbolColor: '#1b1a26',
    accentColor: '#d0cde0',
  },
} as const;

let currentWindowTheme: 'dark' | 'light' = 'dark';

function applyWindowTheme(win: BrowserWindow | null, theme: 'dark' | 'light'): void {
  currentWindowTheme = theme;
  nativeTheme.themeSource = theme;
  if (!win || win.isDestroyed()) return;
  const palette = WINDOW_THEME_CONFIG[theme];
  win.setBackgroundColor(palette.backgroundColor);
  if (process.platform === 'win32') {
    win.setTitleBarOverlay({
      color: palette.overlayColor,
      symbolColor: palette.symbolColor,
      height: 34,
    });
    win.setAccentColor(palette.accentColor);
  }
}

function createMainWindow(): BrowserWindow {
  const hiddenTest = getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1';
  const iconPath = resolveWindowIconPath();
  const initialPalette = WINDOW_THEME_CONFIG[currentWindowTheme];
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1100,
    minHeight: 650,
    show: !hiddenTest,
    title: BRAND_NAME,
    ...(iconPath ? { icon: iconPath } : {}),
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    ...(process.platform === 'win32'
      ? {
          titleBarOverlay: {
            color: initialPalette.overlayColor,
            symbolColor: initialPalette.symbolColor,
            height: 34,
          },
          accentColor: initialPalette.accentColor,
        }
      : {}),
    backgroundColor: initialPalette.backgroundColor,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const entry = resolveRendererEntry();
  logger.info('Loading renderer entry', entry);
  if (entry.type === 'url') {
    void win.loadURL(entry.value);
  } else {
    void win.loadFile(entry.value);
  }

  win.webContents.on('did-finish-load', () => {
    broadcastStatus(sidecar.getStatus());
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle('window:set-theme', (_event, rawTheme: unknown) => {
    const nextTheme = rawTheme === 'light' ? 'light' : 'dark';
    applyWindowTheme(mainWindow, nextTheme);
    return { ok: true };
  });
  ipcMain.handle('sidecar:status', () => sidecar.getStatus());
  ipcMain.handle('sidecar:retry', async () => sidecar.retry());
  ipcMain.handle('system:app-version', () => app.getVersion());
  ipcMain.handle('migration:old-data-status', () => getOldDataMigrationStatus(paths));
  ipcMain.handle('migration:delete-old-data', (_event, confirmationText: string) =>
    deleteOldTradingAstraData(paths, String(confirmationText ?? '')),
  );
  ipcMain.handle('system:open-logs', async () => {
    try {
      mkdirSync(paths.logsDir, { recursive: true });
      const err = await shell.openPath(paths.logsDir);
      if (err) {
        return { ok: false, path: paths.logsDir, error: err };
      }
      return { ok: true, path: paths.logsDir };
    } catch (error) {
      return {
        ok: false,
        path: paths.logsDir,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle('system:open-external', async (_event, rawUrl: string) => {
    const cleaned = String(rawUrl ?? '').trim();
    if (!cleaned.startsWith('https://')) {
      return { ok: false, error: 'Only HTTPS external links are permitted.' };
    }
    if (getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1') {
      logger.info('External URL launch suppressed in headless test mode', { url: cleaned });
      return { ok: true };
    }
    try {
      await shell.openExternal(cleaned);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle('system:open-bundled-doc', async (_event, docName: string) => {
    const allowed = new Set(['LICENSE', 'THIRD_PARTY_LICENSES.md']);
    if (!allowed.has(docName)) {
      return { ok: false, error: `Unsupported document: ${docName}` };
    }
    const candidates = [
      join(process.resourcesPath, docName),
      resolve(__dirname, '../../..', docName),
      resolve(__dirname, '../../../..', docName),
      resolve(process.cwd(), docName),
    ];
    const target = candidates.find((p) => existsSync(p));
    if (!target) {
      return { ok: false, error: `Bundled file ${docName} not found.` };
    }
    if (getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1') {
      return { ok: true, path: target };
    }
    try {
      const err = await shell.openPath(target);
      if (err) {
        return { ok: false, path: target, error: err };
      }
      return { ok: true, path: target };
    } catch (error) {
      return {
        ok: false,
        path: target,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle('dialog:open-files', async () => {
    const opts = {
      title: 'Select Historical Market Data Files',
      properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
      filters: [
        { name: 'Market Data', extensions: ['csv', 'tsv', 'txt', 'parquet'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:open-folder', async () => {
    const opts = {
      title: 'Select Folder Containing Historical Market Data',
      properties: ['openDirectory'] as Array<'openDirectory'>,
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle('dialog:open-backup-file', async () => {
    const headlessSkipDialog =
      getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1' &&
      getEnvWithFallback('KANDELA_ALLOW_NATIVE_DIALOGS', 'ASTRA_ALLOW_NATIVE_DIALOGS') !== '1';
    if (headlessSkipDialog) {
      const override = getEnvWithFallback('KANDELA_TEST_BACKUP_FILE', 'ASTRA_TEST_BACKUP_FILE');
      return override || null;
    }
    const opts = {
      title: 'Select KandelaDesk Backup Archive',
      properties: ['openFile'] as Array<'openFile'>,
      filters: [{ name: 'KandelaDesk Backups', extensions: ['zip'] }],
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle('dialog:save-backup-path', async (_event, defaultName: string) => {
    const safeDefault = basename(String(defaultName || 'kandeladesk-backup.zip')).replace(
      /[^A-Za-z0-9._-]+/g,
      '_',
    );
    const headlessSkipDialog =
      getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1' &&
      getEnvWithFallback('KANDELA_ALLOW_NATIVE_DIALOGS', 'ASTRA_ALLOW_NATIVE_DIALOGS') !== '1';
    if (headlessSkipDialog) {
      mkdirSync(paths.exportsDir, { recursive: true });
      return { ok: true, path: join(paths.exportsDir, safeDefault) };
    }
    const opts = {
      title: 'Export KandelaDesk Backup Archive',
      defaultPath: safeDefault,
      filters: [{ name: 'KandelaDesk Backups', extensions: ['zip'] }],
    };
    const res = mainWindow
      ? await dialog.showSaveDialog(mainWindow, opts)
      : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) {
      return { ok: false };
    }
    return { ok: true, path: res.filePath };
  });

  ipcMain.handle('system:restart-app', async () => {
    try {
      const snapshot = await sidecar.retry();
      if (snapshot.state !== 'ready') {
        return { ok: false, error: snapshot.errorDetails || snapshot.message };
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle('recovery:status', () => launchRecoveryStatus);
  ipcMain.handle('recovery:dismiss', () => {
    launchRecoveryStatus = {
      unexpectedExit: false,
      previousStartedAtUtc: null,
      latestCrashReportPath: null,
      reason: null,
    };
    return { ok: true };
  });
  ipcMain.handle('recovery:report-crash', (_event, payload: CrashReportPayload) => {
    const reportPath = writeDesktopCrashReport(paths, {
      source: payload?.source ?? 'renderer',
      message: String(payload?.message || 'Renderer crash'),
      stack: payload?.stack,
      componentStack: payload?.componentStack,
      url: payload?.url,
    });
    logger.error('Renderer reported crash', {
      source: payload?.source,
      message: payload?.message,
      reportPath,
    });
    return { ok: true, reportPath };
  });

  ipcMain.handle(
    'dialog:save-file',
    async (
      _event,
      defaultName: string,
      content: string,
      filters?: Array<{ name: string; extensions: string[] }>,
    ) => {
      const safeDefault = basename(String(defaultName || 'export_report.txt')).replace(
        /[^A-Za-z0-9._-]+/g,
        '_',
      );
      const headlessSkipDialog =
        getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1' &&
        getEnvWithFallback('KANDELA_ALLOW_NATIVE_DIALOGS', 'ASTRA_ALLOW_NATIVE_DIALOGS') !== '1';
      mkdirSync(paths.exportsDir, { recursive: true });

      if (headlessSkipDialog) {
        const directPath = join(paths.exportsDir, safeDefault);
        try {
          writeFileSync(directPath, content, 'utf-8');
          return { ok: true, path: directPath, exportsCopyPath: directPath };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }

      const opts = {
        title: 'Save Exported Report',
        defaultPath: safeDefault,
        filters: filters ?? [{ name: 'All Files', extensions: ['*'] }],
      };
      const res = mainWindow
        ? await dialog.showSaveDialog(mainWindow, opts)
        : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) {
        return { ok: false };
      }
      try {
        writeFileSync(res.filePath, content, 'utf-8');
        const chosenLeaf = basename(res.filePath).replace(/[^A-Za-z0-9._-]+/g, '_') || safeDefault;
        const exportsCopyPath = join(paths.exportsDir, chosenLeaf);
        if (resolve(exportsCopyPath) !== resolve(res.filePath)) {
          writeFileSync(exportsCopyPath, content, 'utf-8');
        }
        return { ok: true, path: res.filePath, exportsCopyPath };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle(
    'export:copy-to-folder',
    async (
      _event,
      filename: string,
      contentBase64?: string,
      contentText?: string,
    ) => {
      const safeName =
        basename(String(filename || 'export_report.txt')).replace(/[^A-Za-z0-9._-]+/g, '_') ||
        'export_report.txt';
      try {
        mkdirSync(paths.exportsDir, { recursive: true });
        const target = join(paths.exportsDir, safeName);
        if (typeof contentBase64 === 'string') {
          writeFileSync(target, Buffer.from(contentBase64, 'base64'));
        } else {
          writeFileSync(target, String(contentText ?? ''), 'utf-8');
        }
        return { ok: true, path: target };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle(
    'chart:capture-page',
    async (
      _event,
      rect?: { x: number; y: number; width: number; height: number },
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { ok: false, error: 'Main window unavailable.' };
      }
      try {
        const bounds =
          rect && rect.width >= 10 && rect.height >= 10
            ? {
                x: Math.max(0, Math.round(rect.x)),
                y: Math.max(0, Math.round(rect.y)),
                width: Math.max(10, Math.round(rect.width)),
                height: Math.max(10, Math.round(rect.height)),
              }
            : undefined;
        let image = await mainWindow.webContents.capturePage(bounds);
        let size = image.getSize();
        let pngBuf = image.toPNG();
        const MAX_PNG_BYTES = 1_400_000;
        for (let attempt = 0; attempt < 4 && pngBuf.length > MAX_PNG_BYTES; attempt += 1) {
          const nextW = Math.max(320, Math.round(size.width * 0.78));
          image = image.resize({ width: nextW });
          size = image.getSize();
          pngBuf = image.toPNG();
        }
        return {
          ok: true,
          imageBase64: pngBuf.toString('base64'),
          mime: 'image/png' as const,
          width: size.width,
          height: size.height,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle(
    'export:pdf-report',
    async (_event, defaultName: string, htmlContent: string) => {
      const safeDefault =
        basename(String(defaultName || 'session_report.pdf')).replace(
          /[^A-Za-z0-9._-]+/g,
          '_',
        ) || 'session_report.pdf';
      const headlessSkipDialog =
        getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1' &&
        getEnvWithFallback('KANDELA_ALLOW_NATIVE_DIALOGS', 'ASTRA_ALLOW_NATIVE_DIALOGS') !== '1';
      mkdirSync(paths.exportsDir, { recursive: true });

      let targetPath = join(paths.exportsDir, safeDefault);
      if (!headlessSkipDialog) {
        const opts = {
          title: 'Export Session Analytics PDF Report',
          defaultPath: safeDefault,
          filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
        };
        const res = mainWindow
          ? await dialog.showSaveDialog(mainWindow, opts)
          : await dialog.showSaveDialog(opts);
        if (res.canceled || !res.filePath) {
          return { ok: false };
        }
        targetPath = res.filePath;
      }

      const tempHtmlPath = join(
        app.getPath('temp'),
        `kandeladesk_print_${Date.now()}_${Math.random().toString(16).slice(2)}.html`,
      );
      let printWin: BrowserWindow | null = null;
      try {
        writeFileSync(tempHtmlPath, htmlContent, 'utf-8');
        printWin = new BrowserWindow({
          show: false,
          width: 1024,
          height: 1400,
          backgroundColor: '#ffffff',
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        await printWin.loadFile(tempHtmlPath);
        await new Promise<void>((r) => setTimeout(r, 120));
        const pdfBuf = await printWin.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
        });
        writeFileSync(targetPath, pdfBuf);
        const copyLeaf = basename(targetPath).replace(/[^A-Za-z0-9._-]+/g, '_') || safeDefault;
        const exportsCopyPath = join(paths.exportsDir, copyLeaf);
        if (resolve(exportsCopyPath) !== resolve(targetPath)) {
          writeFileSync(exportsCopyPath, pdfBuf);
        }
        return { ok: true, path: targetPath, exportsCopyPath };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        if (printWin && !printWin.isDestroyed()) {
          printWin.destroy();
        }
        try {
          unlinkSync(tempHtmlPath);
        } catch {
          // ignore cleanup failure
        }
      }
    },
  );

  ipcMain.handle(
    'desktop:notify',
    async (_event, payload: { title?: string; body?: string }) => {
      if (
        getEnvWithFallback('KANDELA_HEADLESS_TEST', 'ASTRA_HEADLESS_TEST') === '1' ||
        getEnvWithFallback(
          'KANDELA_SUPPRESS_OS_NOTIFICATIONS',
          'ASTRA_SUPPRESS_OS_NOTIFICATIONS',
        ) === '1' ||
        !Notification.isSupported()
      ) {
        return { ok: false };
      }
      try {
        const note = new Notification({
          title: String(payload?.title || `${BRAND_NAME} Alert`),
          body: String(payload?.body || ''),
          silent: true,
        });
        note.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
          }
        });
        note.show();
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  );
}

async function shutdownAndQuit(): Promise<void> {
  if (isQuitting) return;
  isQuitting = true;
  clearLaunchRecoverySentinel(paths);
  await sidecar.stop();
  app.quit();
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('render-process-gone', (_event, _webContents, details) => {
  if (details.reason !== 'clean-exit') {
    const reportPath = writeDesktopCrashReport(paths, {
      source: 'renderer',
      message: `Renderer process exited unexpectedly: ${details.reason} (exitCode=${details.exitCode})`,
      context: { reason: details.reason, exitCode: details.exitCode },
    });
    logger.error('Renderer process gone', { ...details, reportPath });
  }
});

app.on('child-process-gone', (_event, details) => {
  if (details.reason !== 'clean-exit') {
    const reportPath = writeDesktopCrashReport(paths, {
      source: 'electron-main',
      message: `Child process (${details.type}) exited unexpectedly: ${details.reason}`,
      context: { type: details.type, reason: details.reason, exitCode: details.exitCode },
    });
    logger.error('Child process gone', { ...details, reportPath });
  }
});

app.whenReady().then(async () => {
  if (!singleInstanceLock) {
    return;
  }
  let migrationBackendDeps: { backendDir: string; pythonBin?: string; sidecarExe?: string } = {
    backendDir: process.cwd(),
  };
  try {
    const launch = sidecar.resolveLaunchTarget();
    migrationBackendDeps = {
      backendDir: launch.backendDir,
      pythonBin: launch.pythonBin,
      sidecarExe: launch.sidecarExe,
    };
  } catch (err) {
    logger.warn('Sidecar executable precheck failed before migration', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  const migrationOutcome = await runFirstLaunchMigration({
    paths,
    targetUserDataDir: app.getPath('userData'),
    logger,
    backendDeps: migrationBackendDeps,
  });

  if (migrationOutcome.action === 'abort') {
    isMigrationPending = false;
    isQuitting = true;
    app.exit(1);
    return;
  }

  logger.ensureLogDir();
  launchRecoveryStatus = initLaunchRecoverySentinel(paths);
  if (launchRecoveryStatus.unexpectedExit) {
    logger.warn('Detected unexpected exit on previous launch', {
      previousStartedAtUtc: launchRecoveryStatus.previousStartedAtUtc,
      latestCrashReportPath: launchRecoveryStatus.latestCrashReportPath,
    });
  }
  for (const notice of drainDeprecatedEnvNotices()) {
    logger.warn('Deprecated environment variable used; switch to KANDELA_*', {
      legacyName: notice.legacyName,
      primaryName: notice.primaryName,
    });
  }
  logger.info('KandelaDesk Electron main ready', {
    pid: process.pid,
    isPackaged: app.isPackaged,
    dataDir: paths.dataDir,
    logsDir: paths.logsDir,
    userDataDir: app.getPath('userData'),
    migrationAction: migrationOutcome.action,
  });

  registerIpcHandlers();
  const sidecarStartPromise = sidecar.start();
  mainWindow = createMainWindow();
  isMigrationPending = false;
  await sidecarStartPromise;

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
}).catch((err) => {
  logger.ensureLogDir();
  logger.error('Failed during app.whenReady', {
    error: err instanceof Error ? err.stack ?? err.message : String(err),
  });
  app.exit(1);
});

app.on('before-quit', (event) => {
  if (!isQuitting) {
    event.preventDefault();
    void shutdownAndQuit();
  }
});

app.on('window-all-closed', () => {
  if (isMigrationPending) {
    return;
  }
  if (process.platform !== 'darwin') {
    void shutdownAndQuit();
  }
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void shutdownAndQuit();
  });
}
