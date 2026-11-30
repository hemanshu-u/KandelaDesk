/**
 * Shared TypeScript contracts mirroring backend FastAPI/Pydantic schemas.
 * Regenerate `src/generated/api-schema.ts` via `npm run generate:types`.
 */

import type { components } from './generated/api-schema.js';

export type { components, operations, paths } from './generated/api-schema.js';

export type HealthResponse = components['schemas']['HealthResponse'];
export type DbStatus = components['schemas']['DbStatus'];
export type SystemInfoResponse = components['schemas']['SystemInfoResponse'];
export type ShutdownResponse = components['schemas']['ShutdownResponse'];
export type ApiErrorBody = components['schemas']['ErrorBody'];
export type ApiErrorResponse = components['schemas']['ErrorResponse'];

export type Instrument = components['schemas']['Instrument'];
export type TradingHoursHint = components['schemas']['TradingHoursHint'];
export type AssetClass = components['schemas']['AssetClass'];
export type Bar = components['schemas']['Bar'];
export type ProviderCapabilities = components['schemas']['ProviderCapabilities'];
export type Timeframe = components['schemas']['Timeframe'];

export type WsEnvelope<TPayload = Record<string, unknown>> = {
  type: string;
  channel: string;
  ts: number;
  payload: TPayload;
};

export type WsHeartbeatPayload = components['schemas']['WsHeartbeatPayload'];
export type WsPongPayload = components['schemas']['WsPongPayload'];
export type WsEchoPayload = components['schemas']['WsEchoPayload'];

export type ReplayStatus = components['schemas']['ReplayStatus'];
export type ReplayClockState = components['schemas']['ReplayClockState'];
export type OrderSide = components['schemas']['OrderSide'];
export type OrderType = components['schemas']['OrderType'];
export type OrderRequest = components['schemas']['OrderRequest'];
export type PositionSnapshot = components['schemas']['PositionSnapshot'];
export type AccountSnapshot = components['schemas']['AccountSnapshot'];
export type AlertConditionType = components['schemas']['AlertConditionType'];
export type AlertRule = components['schemas']['AlertRule'];

export type SidecarLifecycleState =
  | 'starting'
  | 'ready'
  | 'reconnecting'
  | 'error'
  | 'stopped';

export interface BackendConnectionConfig {
  baseUrl: string;
  wsUrl: string;
  token: string;
  appVersion: string;
}

export interface SidecarStatusSnapshot {
  state: SidecarLifecycleState;
  attempt: number;
  maxAttempts: number;
  message: string;
  errorDetails?: string;
  config?: BackendConnectionConfig;
}

export interface AstraDesktopBridge {
  getSidecarStatus: () => Promise<SidecarStatusSnapshot>;
  onSidecarStatus: (callback: (status: SidecarStatusSnapshot) => void) => () => void;
  retryBackend: () => Promise<SidecarStatusSnapshot>;
  openLogsFolder: () => Promise<{ ok: boolean; path: string; error?: string }>;
  getAppVersion: () => Promise<string>;
}
