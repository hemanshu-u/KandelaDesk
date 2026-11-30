/// <reference types="vite/client" />
import type { AstraDesktopBridge } from '@trading-astra/shared-types';

declare global {
  interface Window {
    astraDesktop?: AstraDesktopBridge;
  }
}

export {};
