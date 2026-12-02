import { contextBridge, ipcRenderer } from 'electron';
import type { AstraDesktopBridge, SidecarStatusSnapshot } from '@trading-astra/shared-types';

const bridge: AstraDesktopBridge = {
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
      error?: string;
    }>,

  showNotification: (title: string, body: string) =>
    ipcRenderer.invoke('desktop:notify', { title, body }) as Promise<{ ok: boolean }>,
};

contextBridge.exposeInMainWorld('astraDesktop', bridge);
