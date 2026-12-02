import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SidecarStatusSnapshot } from '@trading-astra/shared-types';
import { DesktopLogger, resolveDesktopPaths } from './logger.js';
import { BackendSidecarManager } from './sidecar.js';

const paths = resolveDesktopPaths();
const devMode = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL);
const logger = new DesktopLogger(paths, devMode || process.env.ASTRA_CONSOLE_LOG === '1');
const sidecar = new BackendSidecarManager(paths, logger, devMode);

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception in Electron main process', {
    message: error.message,
    stack: error.stack,
  });
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection in Electron main process', {
    reason: reason instanceof Error ? reason.stack ?? reason.message : String(reason),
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
});

function maybeWriteSmokeReadyFile(snapshot: SidecarStatusSnapshot): void {
  const readyFile = process.env.ASTRA_TEST_READY_FILE?.trim();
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

  const autoQuitMs = Number(process.env.ASTRA_TEST_AUTO_QUIT_MS || '0');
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

function createMainWindow(): BrowserWindow {
  const hiddenTest = process.env.ASTRA_HEADLESS_TEST === '1';
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1100,
    minHeight: 650,
    show: !hiddenTest,
    title: 'Trading Astra',
    backgroundColor: '#0d1117',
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
  ipcMain.handle('sidecar:status', () => sidecar.getStatus());
  ipcMain.handle('sidecar:retry', async () => sidecar.retry());
  ipcMain.handle('system:app-version', () => app.getVersion());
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

  ipcMain.handle(
    'dialog:save-file',
    async (
      _event,
      defaultName: string,
      content: string,
      filters?: Array<{ name: string; extensions: string[] }>,
    ) => {
      const opts = {
        title: 'Save Exported Report',
        defaultPath: defaultName,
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
        return { ok: true, path: res.filePath };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle(
    'desktop:notify',
    async (_event, payload: { title?: string; body?: string }) => {
      if (
        process.env.ASTRA_HEADLESS_TEST === '1' ||
        process.env.ASTRA_SUPPRESS_OS_NOTIFICATIONS === '1' ||
        !Notification.isSupported()
      ) {
        return { ok: false };
      }
      try {
        const note = new Notification({
          title: String(payload?.title || 'Trading Astra Alert'),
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
  await sidecar.stop();
  app.quit();
}

app.whenReady().then(async () => {
  logger.info('Trading Astra Electron main ready', {
    pid: process.pid,
    isPackaged: app.isPackaged,
    dataDir: paths.dataDir,
    logsDir: paths.logsDir,
  });

  registerIpcHandlers();
  mainWindow = createMainWindow();
  await sidecar.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
}).catch((err) => {
  logger.error('Failed during app.whenReady', {
    error: err instanceof Error ? err.stack ?? err.message : String(err),
  });
});

app.on('before-quit', (event) => {
  if (!isQuitting) {
    event.preventDefault();
    void shutdownAndQuit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    void shutdownAndQuit();
  }
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void shutdownAndQuit();
  });
}
