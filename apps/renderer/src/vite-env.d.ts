/// <reference types="vite/client" />
import type { KandelaDesktopBridge } from '@kandeladesk/shared-types';

declare global {
  interface Window {
    kandelaDesktop?: KandelaDesktopBridge;
  }
}

export {};
