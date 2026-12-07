import { contextBridge, ipcRenderer } from 'electron';
import type {
  CrashRecoveryStatus,
  CrashReportPayload,
  KandelaDesktopBridge,
  SidecarStatusSnapshot,
} from '@kandeladesk/shared-types';

const bridge: KandelaDesktopBridge = {
  getSidecarStatus: () =>
    ipcRenderer.invoke('sidecar:status') as Promise<SidecarStatusSnapshot>,

  onSidecarStatus: (callback: (status: SidecarStatusSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: SidecarStatusSnapshot): void => {
      callback(snapshot);
    };
    ipcRenderer.on('sidecar:status-changed', listener);
    return () => {
      ipcRenderer.removeListener('sidecar:status-changed', listener);
    };
  },

  retryBackend: () =>
    ipcRenderer.invoke('sidecar:retry') as Promise<SidecarStatusSnapshot>,

  openLogsFolder: () =>
    ipcRenderer.invoke('system:open-logs') as Promise<{
      ok: boolean;
      path: string;
      error?: string;
    }>,

  getOldDataMigrationStatus: () =>
    ipcRenderer.invoke('migration:old-data-status'),

  deleteOldTradingAstraData: (confirmationText: string) =>
    ipcRenderer.invoke('migration:delete-old-data', confirmationText),

  getAppVersion: () => ipcRenderer.invoke('system:app-version') as Promise<string>,
  selectFiles: () => ipcRenderer.invoke('dialog:open-files') as Promise<string[]>,
  selectFolder: () => ipcRenderer.invoke('dialog:open-folder') as Promise<string | null>,
  saveExportFile: (
    defaultName: string,
    content: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ) =>
    ipcRenderer.invoke('dialog:save-file', defaultName, content, filters) as Promise<{
      ok: boolean;
      path?: string;
      exportsCopyPath?: string;
      error?: string;
    }>,

  showNotification: (title: string, body: string) =>
    ipcRenderer.invoke('desktop:notify', { title, body }) as Promise<{ ok: boolean }>,

  captureChartPage: (rect?: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('chart:capture-page', rect) as Promise<{
      ok: boolean;
      imageBase64?: string;
      mime?: 'image/png' | 'image/webp';
      width?: number;
      height?: number;
      error?: string;
    }>,

  exportPdfReport: (defaultName: string, htmlContent: string) =>
    ipcRenderer.invoke('export:pdf-report', defaultName, htmlContent) as Promise<{
      ok: boolean;
      path?: string;
      exportsCopyPath?: string;
      error?: string;
    }>,

  copyToExportsFolder: (filename: string, contentBase64?: string, contentText?: string) =>
    ipcRenderer.invoke('export:copy-to-folder', filename, contentBase64, contentText) as Promise<{
      ok: boolean;
      path?: string;
      error?: string;
    }>,

  openExternalUrl: (url: string) =>
    ipcRenderer.invoke('system:open-external', url) as Promise<{
      ok: boolean;
      error?: string;
    }>,

  openBundledDoc: (docName: 'LICENSE' | 'THIRD_PARTY_LICENSES.md') =>
    ipcRenderer.invoke('system:open-bundled-doc', docName) as Promise<{
      ok: boolean;
      path?: string;
      error?: string;
    }>,

  selectBackupFile: () =>
    ipcRenderer.invoke('dialog:open-backup-file') as Promise<string | null>,

  selectSaveBackupPath: (defaultName: string) =>
    ipcRenderer.invoke('dialog:save-backup-path', defaultName) as Promise<{
      ok: boolean;
      path?: string;
      error?: string;
    }>,

  restartApp: () =>
    ipcRenderer.invoke('system:restart-app') as Promise<{
      ok: boolean;
      error?: string;
    }>,

  getRecoveryStatus: () =>
    ipcRenderer.invoke('recovery:status') as Promise<CrashRecoveryStatus>,

  dismissRecoveryBanner: () =>
    ipcRenderer.invoke('recovery:dismiss') as Promise<{ ok: boolean }>,

  reportRendererCrash: (payload: CrashReportPayload) =>
    ipcRenderer.invoke('recovery:report-crash', payload) as Promise<{
      ok: boolean;
      reportPath?: string | null;
    }>,

  setWindowTheme: (theme: 'dark' | 'light') =>
    ipcRenderer.invoke('window:set-theme', theme) as Promise<{ ok: boolean }>,
};

contextBridge.exposeInMainWorld('kandelaDesktop', bridge);
