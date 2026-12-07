/**
 * Shared TypeScript contracts mirroring backend FastAPI/Pydantic schemas.
 * Regenerate `src/generated/api-schema.ts` via `npm run generate:types`.
 */

import type { components } from './generated/api-schema.js';

export type { components, operations, paths } from './generated/api-schema.js';
export * from './branding.js';

export type HealthResponse = components['schemas']['HealthResponse'];
export type DbStatus = components['schemas']['DbStatus'];
export type IntegrityCheckItem = components['schemas']['IntegrityCheckItem'];
export type IntegrityIssueItem = components['schemas']['IntegrityIssueItem'];
export type IntegrityReport = components['schemas']['IntegrityReport'];
export type IntegrityStatus = IntegrityReport['status'];
export type IntegrityRepairAction = components['schemas']['IntegrityRepairRequest']['action'];
export type IntegrityRepairResponse = components['schemas']['IntegrityRepairResponse'];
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
export type WsTradingStatePayload = components['schemas']['WsTradingStatePayload'];
export type WsTradingUpdatePayload = components['schemas']['WsTradingUpdatePayload'];
export type WsTradingEventPayload = components['schemas']['WsTradingEventPayload'];
export type WsTradingRewoundPayload = components['schemas']['WsTradingRewoundPayload'];
export type WsTradingProgressPayload = components['schemas']['WsTradingProgressPayload'];
export type WsSessionStatePayload = components['schemas']['WsSessionStatePayload'];
export type WsSessionEndOfRangePayload = components['schemas']['WsSessionEndOfRangePayload'];
export type WsSessionFinishedPayload = components['schemas']['WsSessionFinishedPayload'];

export type AccountMode = components['schemas']['AccountMode'];
export type IntrabarPolicy = components['schemas']['IntrabarPolicy'];
export type MarginPriceBasis = components['schemas']['MarginPriceBasis'];
export type SpreadUnit = components['schemas']['SpreadUnit'];
export type CommissionMode = components['schemas']['CommissionMode'];
export type SwapUnit = components['schemas']['SwapUnit'];
export type StopOutOrder = components['schemas']['StopOutOrder'];
export type DailyLossBasis = components['schemas']['DailyLossBasis'];
export type DrawdownMode = components['schemas']['DrawdownMode'];
export type DistanceUnit = components['schemas']['DistanceUnit'];
export type TimeInForce = components['schemas']['TimeInForce'];
export type ChallengeStatus = components['schemas']['ChallengeStatus'];
export type CloseReason = components['schemas']['CloseReason'];
export type OrderStatus = components['schemas']['OrderStatus'];
export type PositionStatus = components['schemas']['PositionStatus'];
export type RuntimeStatus = components['schemas']['RuntimeStatus'];
export type AccountStateSchema = components['schemas']['AccountStateSchema'];
export type OrderSchema = components['schemas']['OrderSchema'];
export type PositionSchema = components['schemas']['PositionSchema'];
export type TradingEventItem = components['schemas']['TradingEventItem'];
export type EquityPointItem = components['schemas']['EquityPointItem'];
export type RiskRulesStateSchema = components['schemas']['RiskRulesStateSchema'];
export type ChallengeRulesStateSchema = components['schemas']['ChallengeRulesStateSchema'];
export type TradingRulesStateSchema = components['schemas']['TradingRulesStateSchema'];
export type TradingStateResponse = components['schemas']['TradingStateResponse'];
export type TrailingStopInput = components['schemas']['TrailingStopInput'];
export type BreakEvenInput = components['schemas']['BreakEvenInput'];
export type PlaceOrderRequest = components['schemas']['PlaceOrderRequest'];
export type PlaceOrderResponse = components['schemas']['PlaceOrderResponse'];
export type ModifyOrderRequest = components['schemas']['ModifyOrderRequest'];
export type LinkOrdersRequest = components['schemas']['LinkOrdersRequest'];
export type CancelAllOrdersRequest = components['schemas']['CancelAllOrdersRequest'];
export type ClosePositionRequest = components['schemas']['ClosePositionRequest'];
export type CloseAllPositionsRequest = components['schemas']['CloseAllPositionsRequest'];
export type ReversePositionRequest = components['schemas']['ReversePositionRequest'];
export type ModifyPositionRequest = components['schemas']['ModifyPositionRequest'];
export type MoveBreakEvenRequest = components['schemas']['MoveBreakEvenRequest'];
export type TradingActionResponse = components['schemas']['TradingActionResponse'];
export type TradingEventsResponse = components['schemas']['TradingEventsResponse'];
export type TradingEquityResponse = components['schemas']['TradingEquityResponse'];
export type TradingHistoryTotalsSchema = components['schemas']['TradingHistoryTotalsSchema'];
export type TradingHistoryResponse = components['schemas']['TradingHistoryResponse'];
export type TradingPreviewRequest = components['schemas']['TradingPreviewRequest'];
export type TradingPreviewResponse = components['schemas']['TradingPreviewResponse'];
export type RiskCalcRequest = components['schemas']['RiskCalcRequest'];
export type RiskCalcResponse = components['schemas']['RiskCalcResponse'];
export type TradingQuoteResponse = components['schemas']['TradingQuoteResponse'];
export type TradingSlTpConvertRequest = components['schemas']['TradingSlTpConvertRequest'];
export type TradingSlTpConvertResponse = components['schemas']['TradingSlTpConvertResponse'];
export type PositionToolPreviewRequest = components['schemas']['PositionToolPreviewRequest'];
export type PositionToolPreviewResponse = components['schemas']['PositionToolPreviewResponse'];
export type TradingSettingsSchema = components['schemas']['TradingSettingsSchema'];
export type UpdateTradingSettingsRequest = components['schemas']['UpdateTradingSettingsRequest'];
export type SpreadConfigInput = components['schemas']['SpreadConfigInput'];
export type CommissionConfigInput = components['schemas']['CommissionConfigInput'];
export type SlippageConfigInput = components['schemas']['SlippageConfigInput'];
export type SwapConfigInput = components['schemas']['SwapConfigInput'];
export type MarginCallConfigInput = components['schemas']['MarginCallConfigInput'];
export type StopOutConfigInput = components['schemas']['StopOutConfigInput'];
export type RiskConfigInput = components['schemas']['RiskConfigInput'];
export type ChallengeConfigInput = components['schemas']['ChallengeConfigInput'];

export type SessionStatus = components['schemas']['SessionStatus'];
export type SessionEndReason = components['schemas']['SessionEndReason'];
export type SessionSortField = components['schemas']['SessionSortField'];
export type SessionEquityPoint = components['schemas']['SessionEquityPoint'];
export type SessionTradeRecord = components['schemas']['SessionTradeRecord'];
export type SessionSummary = components['schemas']['SessionSummary'];
export type SessionRecord = components['schemas']['SessionRecord'];
export type SessionDashboardStats = components['schemas']['SessionDashboardStats'];
export type SessionQuotePreview = components['schemas']['SessionQuotePreview'];
export type SessionValidationWarningSchema = components['schemas']['SessionValidationWarningSchema'];
export type SessionRangeCheckRequest = components['schemas']['SessionRangeCheckRequest'];
export type SessionRangeCheckResponse = components['schemas']['SessionRangeCheckResponse'];
export type SessionCreateRequest = components['schemas']['SessionCreateRequest'];
export type SessionCreateResponse = components['schemas']['SessionCreateResponse'];
export type SessionUpdateRequest = components['schemas']['SessionUpdateRequest'];
export type SessionChartStateUpdateRequest = components['schemas']['SessionChartStateUpdateRequest'];
export type SessionEndRequest = components['schemas']['SessionEndRequest'];
export type SessionEndResponse = components['schemas']['SessionEndResponse'];
export type SessionDuplicateRequest = components['schemas']['SessionDuplicateRequest'];
export type SessionListResponse = components['schemas']['SessionListResponse'];
export type SessionDetailResponse = components['schemas']['SessionDetailResponse'];
export type SessionOpenResponse = components['schemas']['SessionOpenResponse'];
export type SessionSaveResponse = components['schemas']['SessionSaveResponse'];
export type SessionActiveResponse = components['schemas']['SessionActiveResponse'];
export type SessionDeleteResponse = components['schemas']['SessionDeleteResponse'];
export type SessionTemplateRecord = components['schemas']['SessionTemplateRecord'];
export type SessionTemplateCreateRequest = components['schemas']['SessionTemplateCreateRequest'];
export type SessionTemplateUpdateRequest = components['schemas']['SessionTemplateUpdateRequest'];
export type SessionTemplateListResponse = components['schemas']['SessionTemplateListResponse'];
export type SessionTemplateDeleteResponse = components['schemas']['SessionTemplateDeleteResponse'];

export type DrawingScopeType = components['schemas']['DrawingScopeType'];
export type DrawingToolType = components['schemas']['DrawingToolType'];
export type DrawingBatchOpKind = components['schemas']['DrawingBatchOpKind'];
export type DrawingAnchorSchema = components['schemas']['DrawingAnchorSchema'];
export type ChartDrawingSchema = components['schemas']['ChartDrawingSchema'];
export type DrawingCreateRequest = components['schemas']['DrawingCreateRequest'];
export type DrawingUpdateRequest = components['schemas']['DrawingUpdateRequest'];
export type DrawingBatchItem = components['schemas']['DrawingBatchItem'];
export type DrawingBatchRequest = components['schemas']['DrawingBatchRequest'];
export type DrawingListResponse = components['schemas']['DrawingListResponse'];
export type DrawingBatchResponse = components['schemas']['DrawingBatchResponse'];
export type DrawingDeleteResponse = components['schemas']['DrawingDeleteResponse'];
export type DrawingClearScopeResponse = components['schemas']['DrawingClearScopeResponse'];
export type DrawingToolDefaultSchema = components['schemas']['DrawingToolDefaultSchema'];
export type UpdateDrawingToolDefaultRequest =
  components['schemas']['UpdateDrawingToolDefaultRequest'];
export type DrawingToolDefaultsResponse = components['schemas']['DrawingToolDefaultsResponse'];

export type AppSettingsResponse = components['schemas']['AppSettingsResponse'];
export type WorkspacePreferencesSchema = components['schemas']['WorkspacePreferencesSchema'];
export type UpdateWorkspacePreferencesRequest =
  components['schemas']['UpdateWorkspacePreferencesRequest'];
export type SettingsSectionId = components['schemas']['ResetSettingsSectionRequest']['section'];
export type ResetSettingsSectionRequest = components['schemas']['ResetSettingsSectionRequest'];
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
export type ChartTemplateScopeType = components['schemas']['ChartTemplateScopeType'];
export type ChartTemplateIndicatorSpec = components['schemas']['ChartTemplateIndicatorSpec'];
export type ChartTemplateColorsSchema = components['schemas']['ChartTemplateColorsSchema'];
export type ChartTemplateLegendOptionsSchema =
  components['schemas']['ChartTemplateLegendOptionsSchema'];
export type ChartTemplateConfigSchema = components['schemas']['ChartTemplateConfigSchema'];
export type ChartTemplateSchema = components['schemas']['ChartTemplateSchema'];
export type ChartTemplateCreateRequest = components['schemas']['ChartTemplateCreateRequest'];
export type ChartTemplateUpdateRequest = components['schemas']['ChartTemplateUpdateRequest'];
export type ChartTemplateListResponse = components['schemas']['ChartTemplateListResponse'];
export type ChartTemplateDeleteResponse = components['schemas']['ChartTemplateDeleteResponse'];
export type ChartTemplateApplyRequest = components['schemas']['ChartTemplateApplyRequest'];
export type ChartTemplateApplyResponse = components['schemas']['ChartTemplateApplyResponse'];
export type WatchlistItemSchema = components['schemas']['WatchlistItemSchema'];
export type WatchlistResponse = components['schemas']['WatchlistResponse'];
export type WatchlistFavoritesUpdateRequest =
  components['schemas']['WatchlistFavoritesUpdateRequest'];

/** Phase 13 extension contract for future live quote feeds (not active in Phase 11). */
export interface LiveQuoteTick {
  symbol: string;
  bid: number;
  ask: number;
  timestampUtc: string;
}

export interface LiveQuoteFeedExtension {
  readonly mode: 'stored_history' | 'live_feed';
  subscribe?(symbols: string[], onTick: (tick: LiveQuoteTick) => void): () => void;
}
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
export type SampleDatasetStatusResponse = components['schemas']['SampleDatasetStatusResponse'];
export type SampleDatasetLoadResponse = components['schemas']['SampleDatasetLoadResponse'];
export type SampleDatasetDeleteResponse = components['schemas']['SampleDatasetDeleteResponse'];

export type BackupReason = components['schemas']['BackupReason'];
export type BackupFileEntry = components['schemas']['BackupFileEntry'];
export type BackupManifest = components['schemas']['BackupManifest'];
export type BackupRecord = components['schemas']['BackupRecord'];
export type BackupListResponse = components['schemas']['BackupListResponse'];
export type BackupVerifyResponse = components['schemas']['BackupVerifyResponse'];
export type BackupRestoreResponse = components['schemas']['BackupRestoreResponse'];
export type BackupExportResponse = components['schemas']['BackupExportResponse'];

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
export type AlertScopeType = components['schemas']['AlertScopeType'];
export type AlertSourceKind = components['schemas']['AlertSourceKind'];
export type AlertTargetKind = components['schemas']['AlertTargetKind'];
export type AlertPriceField = components['schemas']['AlertPriceField'];
export type AlertTriggerMode = components['schemas']['AlertTriggerMode'];
export type AlertSoundCue = components['schemas']['AlertSoundCue'];
export type AlertRuleSchema = components['schemas']['AlertRuleSchema'];
export type AlertEventSchema = components['schemas']['AlertEventSchema'];
export type AlertListResponse = components['schemas']['AlertListResponse'];
export type AlertCreateRequest = components['schemas']['AlertCreateRequest'];
export type AlertUpdateRequest = components['schemas']['AlertUpdateRequest'];
export type AlertDeleteResponse = components['schemas']['AlertDeleteResponse'];
export type AlertEventsAckRequest = components['schemas']['AlertEventsAckRequest'];
export type AlertEventsAckResponse = components['schemas']['AlertEventsAckResponse'];
export type AlertEvaluateRequest = components['schemas']['AlertEvaluateRequest'];
export type AlertEvaluateResponse = components['schemas']['AlertEvaluateResponse'];
export type WsAlertTriggeredPayload = components['schemas']['WsAlertTriggeredPayload'];
export type WsAlertStatePayload = components['schemas']['WsAlertStatePayload'];
export type IndicatorScopeType = components['schemas']['IndicatorScopeType'];
export type IndicatorPlacement = components['schemas']['IndicatorPlacement'];
export type IndicatorParamKind = components['schemas']['IndicatorParamKind'];
export type IndicatorSourceField = components['schemas']['IndicatorSourceField'];
export type IndicatorSeriesType = components['schemas']['IndicatorSeriesType'];
export type IndicatorParamSpec = components['schemas']['IndicatorParamSpec'];
export type IndicatorOutputSpec = components['schemas']['IndicatorOutputSpec'];
export type IndicatorGuideLineSpec = components['schemas']['IndicatorGuideLineSpec'];
export type IndicatorDefinitionSchema = components['schemas']['IndicatorDefinitionSchema'];
export type IndicatorCatalogResponse = components['schemas']['IndicatorCatalogResponse'];
export type ChartIndicatorSchema = components['schemas']['ChartIndicatorSchema'];
export type IndicatorListResponse = components['schemas']['IndicatorListResponse'];
export type IndicatorCreateRequest = components['schemas']['IndicatorCreateRequest'];
export type IndicatorUpdateRequest = components['schemas']['IndicatorUpdateRequest'];
export type IndicatorDeleteResponse = components['schemas']['IndicatorDeleteResponse'];
export type IndicatorComputeSeriesData = components['schemas']['IndicatorComputeSeriesData'];
export type IndicatorComputeItem = components['schemas']['IndicatorComputeItem'];
export type IndicatorComputeRequest = components['schemas']['IndicatorComputeRequest'];
export type IndicatorComputeResponse = components['schemas']['IndicatorComputeResponse'];
export type IndicatorTickPoint = components['schemas']['IndicatorTickPoint'];

// Phase 10 Analytics & Journal schemas
export type SessionWindowConfig = components['schemas']['SessionWindowConfig'];
export type AnalyticsSettingsSchema = components['schemas']['AnalyticsSettingsSchema'];
export type UpdateAnalyticsSettingsRequest = components['schemas']['UpdateAnalyticsSettingsRequest'];
export type SideSplitStats = components['schemas']['SideSplitStats'];
export type CostsBreakdown = components['schemas']['CostsBreakdown'];
export type MaeMfeStats = components['schemas']['MaeMfeStats'];
export type RiskMetrics = components['schemas']['RiskMetrics'];
export type AnalyticsSummary = components['schemas']['AnalyticsSummary'];
export type BreakdownBucket = components['schemas']['BreakdownBucket'];
export type AnalyticsBreakdowns = components['schemas']['AnalyticsBreakdowns'];
export type EquityCurveChartPoint = components['schemas']['EquityCurveChartPoint'];
export type AnalyticsTradeMarker = components['schemas']['AnalyticsTradeMarker'];
export type RollingStatPoint = components['schemas']['RollingStatPoint'];
export type PnlDistributionBin = components['schemas']['PnlDistributionBin'];
export type PeriodPnlRow = components['schemas']['PeriodPnlRow'];
export type MonthlyGridCell = components['schemas']['MonthlyGridCell'];
export type MonthlyGridYearRow = components['schemas']['MonthlyGridYearRow'];
export type AnalyticsSeries = components['schemas']['AnalyticsSeries'];
export type JournalCountsSummary = components['schemas']['JournalCountsSummary'];
export type SessionAnalyticsResponse = components['schemas']['SessionAnalyticsResponse'];
export type StrategyAggregateRow = components['schemas']['StrategyAggregateRow'];
export type StrategyListAnalyticsResponse = components['schemas']['StrategyListAnalyticsResponse'];
export type CompareMetricCell = components['schemas']['CompareMetricCell'];
export type CompareMetricRow = components['schemas']['CompareMetricRow'];
export type CompareSessionCurve = components['schemas']['CompareSessionCurve'];
export type CompareSessionsResponse = components['schemas']['CompareSessionsResponse'];
export type CompareSessionsRequest = components['schemas']['CompareSessionsRequest'];
export type ExportCopyRequest = components['schemas']['ExportCopyRequest'];
export type ExportCopyResponse = components['schemas']['ExportCopyResponse'];
export type JournalScreenshotRef = components['schemas']['JournalScreenshotRef'];
export type TradeJournalEntry = components['schemas']['TradeJournalEntry'];
export type SessionReviewRecord = components['schemas']['SessionReviewRecord'];
export type SessionReviewResponse = components['schemas']['SessionReviewResponse'];
export type TradeJournalUpsertRequest = components['schemas']['TradeJournalUpsertRequest'];
export type SessionReviewUpsertRequest = components['schemas']['SessionReviewUpsertRequest'];
export type JournalScreenshotUploadRequest = components['schemas']['JournalScreenshotUploadRequest'];
export type JournalListResponse = components['schemas']['JournalListResponse'];
export type JournalTagSuggestionsResponse = components['schemas']['JournalTagSuggestionsResponse'];
export type JournalDeleteResponse = components['schemas']['JournalDeleteResponse'];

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

export interface OldDataMigrationStatus {
  oldDataPresent: boolean;
  oldDataPaths: string[];
  totalSizeBytes: number;
  migrationSucceeded: boolean;
  migratedAtUtc: string | null;
  migratedFileCount: number;
  canDeleteOldData: boolean;
  oldDataDir: string | null;
  oldUserDataDirs: string[];
}

export interface DeleteOldDataResult {
  ok: boolean;
  deletedPaths: string[];
  freedBytes: number;
  error?: string;
}

export interface CrashReportPayload {
  source: 'electron-main' | 'renderer' | 'renderer-boundary' | 'sidecar-exit';
  message: string;
  stack?: string;
  componentStack?: string;
  url?: string;
}

export interface CrashRecoveryStatus {
  unexpectedExit: boolean;
  previousStartedAtUtc: string | null;
  latestCrashReportPath: string | null;
  reason: string | null;
}

export interface KandelaDesktopBridge {
  getSidecarStatus: () => Promise<SidecarStatusSnapshot>;
  onSidecarStatus: (callback: (status: SidecarStatusSnapshot) => void) => () => void;
  retryBackend: () => Promise<SidecarStatusSnapshot>;
  openLogsFolder: () => Promise<{ ok: boolean; path: string; error?: string }>;
  getOldDataMigrationStatus?: () => Promise<OldDataMigrationStatus>;
  deleteOldTradingAstraData?: (confirmationText: string) => Promise<DeleteOldDataResult>;
  getAppVersion: () => Promise<string>;
  selectFiles: () => Promise<string[]>;
  selectFolder: () => Promise<string | null>;
  saveExportFile: (
    defaultName: string,
    content: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ) => Promise<{ ok: boolean; path?: string; exportsCopyPath?: string; error?: string }>;
  showNotification?: (title: string, body: string) => Promise<{ ok: boolean }>;
  captureChartPage?: (rect?: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<{
    ok: boolean;
    imageBase64?: string;
    mime?: 'image/png' | 'image/webp';
    width?: number;
    height?: number;
    error?: string;
  }>;
  exportPdfReport?: (
    defaultName: string,
    htmlContent: string,
  ) => Promise<{
    ok: boolean;
    path?: string;
    exportsCopyPath?: string;
    error?: string;
  }>;
  copyToExportsFolder?: (
    filename: string,
    contentBase64?: string,
    contentText?: string,
  ) => Promise<{
    ok: boolean;
    path?: string;
    error?: string;
  }>;
  openExternalUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  openBundledDoc?: (
    docName: 'LICENSE' | 'THIRD_PARTY_LICENSES.md',
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  selectBackupFile?: () => Promise<string | null>;
  selectSaveBackupPath?: (defaultName: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
  restartApp?: () => Promise<{ ok: boolean; error?: string }>;
  getRecoveryStatus?: () => Promise<CrashRecoveryStatus>;
  dismissRecoveryBanner?: () => Promise<{ ok: boolean }>;
  reportRendererCrash?: (payload: CrashReportPayload) => Promise<{ ok: boolean; reportPath?: string | null }>;
  setWindowTheme?: (theme: 'dark' | 'light') => Promise<{ ok: boolean }>;
}
