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
export type WsDataImportProgressPayload = components['schemas']['WsDataImportProgressPayload'];
export type WsReplayStatePayload = components['schemas']['WsReplayStatePayload'];
export type WsReplayTickPayload = components['schemas']['WsReplayTickPayload'];
export type WsReplayEventPayload = components['schemas']['WsReplayEventPayload'];

export type AppSettingsResponse = components['schemas']['AppSettingsResponse'];
export type DailyCandleAnchor = components['schemas']['DailyCandleAnchor'];
export type DailyCandleAnchorPresetItem = components['schemas']['DailyCandleAnchorPresetItem'];
export type DailyCandleAnchorSettingsResponse =
  components['schemas']['DailyCandleAnchorSettingsResponse'];
export type UpdateDailyCandleAnchorRequest =
  components['schemas']['UpdateDailyCandleAnchorRequest'];
export type UpdateDisplayTimezoneRequest = components['schemas']['UpdateDisplayTimezoneRequest'];
export type UpdateUiThemeRequest = components['schemas']['UpdateUiThemeRequest'];
export type ChartSymbolPrefsResponse = components['schemas']['ChartSymbolPrefsResponse'];
export type UpdateChartSymbolPrefsRequest = components['schemas']['UpdateChartSymbolPrefsRequest'];
export type Candle = components['schemas']['Candle'];
export type ColumnarCandles = components['schemas']['ColumnarCandles'];
export type CoverageSpan = components['schemas']['CoverageSpan'];
export type UnavailableRange = components['schemas']['UnavailableRange'];
export type TimeframeCoverageSummary = components['schemas']['TimeframeCoverageSummary'];
export type ChartCoverageResponse = components['schemas']['ChartCoverageResponse'];
export type SymbolRangeInfo = components['schemas']['SymbolRangeInfo'];
export type InstrumentItemResponse = components['schemas']['InstrumentItemResponse'];
export type InstrumentListResponse = components['schemas']['InstrumentListResponse'];
export type AddPresetRequest = components['schemas']['AddPresetRequest'];
export type DeleteInstrumentResponse = components['schemas']['DeleteInstrumentResponse'];

export type QualityBreakdown = components['schemas']['QualityBreakdown'];
export type ResolutionCoverageSegment = components['schemas']['ResolutionCoverageSegment'];
export type ColumnMapping = components['schemas']['ColumnMapping'];
export type PreviewRow = components['schemas']['PreviewRow'];
export type DetectedSegmentPreview = components['schemas']['DetectedSegmentPreview'];
export type FileInspectionResult = components['schemas']['FileInspectionResult'];
export type TimestampFormat = components['schemas']['TimestampFormat'];
export type BarTimestampConvention = components['schemas']['BarTimestampConvention'];
export type IssueSeverity = components['schemas']['IssueSeverity'];
export type IssueType = components['schemas']['IssueType'];
export type MonthlyTimezoneMatch = components['schemas']['MonthlyTimezoneMatch'];
export type TimezoneVerificationReport = components['schemas']['TimezoneVerificationReport'];
export type ImportFileConfig = components['schemas']['ImportFileConfig'];
export type ImportJobRequest = components['schemas']['ImportJobRequest'];
export type ImportJobSummary = components['schemas']['ImportJobSummary'];

export type ScanFolderFileItem = components['schemas']['ScanFolderFileItem'];
export type ScanFolderResponse = components['schemas']['ScanFolderResponse'];
export type InspectFilesResponse = components['schemas']['InspectFilesResponse'];
export type StartImportResponse = components['schemas']['StartImportResponse'];
export type CancelImportResponse = components['schemas']['CancelImportResponse'];
export type ImportJobListResponse = components['schemas']['ImportJobListResponse'];
export type DataSourceSummary = components['schemas']['DataSourceSummary'];
export type SourceSeamSummary = components['schemas']['SourceSeamSummary'];
export type ValidationIssueItem = components['schemas']['ValidationIssueItem'];
export type QuarantinedRowItem = components['schemas']['QuarantinedRowItem'];
export type SymbolLibrarySummary = components['schemas']['SymbolLibrarySummary'];
export type DataLibraryListResponse = components['schemas']['DataLibraryListResponse'];
export type SymbolLibraryDetailResponse = components['schemas']['SymbolLibraryDetailResponse'];
export type UpdateSourcePriorityResponse = components['schemas']['UpdateSourcePriorityResponse'];
export type RevalidateSymbolResponse = components['schemas']['RevalidateSymbolResponse'];
export type DeleteSymbolDataResponse = components['schemas']['DeleteSymbolDataResponse'];

export type ReplayStatus = components['schemas']['ReplayStatus'];
export type ReplayClockState = components['schemas']['ReplayClockState'];
export type StepUnit = components['schemas']['StepUnit'];
export type SpeedMode = components['schemas']['SpeedMode'];
export type GapKind = components['schemas']['GapKind'];
export type RevealedBar = components['schemas']['RevealedBar'];
export type GapEncountered = components['schemas']['GapEncountered'];
export type ResolutionTransition = components['schemas']['ResolutionTransition'];
export type SnapNotice = components['schemas']['SnapNotice'];
export type ReplayEvent = components['schemas']['ReplayEvent'];
export type ReplayState = components['schemas']['ReplayState'];
export type ReplayLastPosition = components['schemas']['ReplayLastPosition'];
export type ReplayStartRequest = components['schemas']['ReplayStartRequest'];
export type ReplaySessionRef = components['schemas']['ReplaySessionRef'];
export type ReplayStepRequest = components['schemas']['ReplayStepRequest'];
export type ReplaySeekRequest = components['schemas']['ReplaySeekRequest'];
export type ReplaySpeedRequest = components['schemas']['ReplaySpeedRequest'];
export type ReplayStepUnitRequest = components['schemas']['ReplayStepUnitRequest'];
export type ReplayStateResponse = components['schemas']['ReplayStateResponse'];
export type ReplayStepResponse = components['schemas']['ReplayStepResponse'];
export type ReplaySessionSnapshotResponse = components['schemas']['ReplaySessionSnapshotResponse'];
export type ReplayLastPositionResponse = components['schemas']['ReplayLastPositionResponse'];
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
  selectFiles: () => Promise<string[]>;
  selectFolder: () => Promise<string | null>;
  saveExportFile: (
    defaultName: string,
    content: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
}
