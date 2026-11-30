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
};

contextBridge.exposeInMainWorld('astraDesktop', bridge);
