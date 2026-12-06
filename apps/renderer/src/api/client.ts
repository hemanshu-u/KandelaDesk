import type {
  AlertCreateRequest,
  AlertDeleteResponse,
  AlertEvaluateRequest,
  AlertEvaluateResponse,
  AlertEventsAckRequest,
  AlertEventsAckResponse,
  AlertListResponse,
  AlertRuleSchema,
  AlertScopeType,
  AlertUpdateRequest,
  AnalyticsSettingsSchema,
  ApiErrorResponse,
  AppSettingsResponse,
  BackendConnectionConfig,
  BackupExportResponse,
  BackupListResponse,
  BackupReason,
  BackupRecord,
  BackupRestoreResponse,
  BackupVerifyResponse,
  CancelAllOrdersRequest,
  CancelImportResponse,
  ChartCoverageResponse,
  ChartDrawingSchema,
  ChartIndicatorSchema,
  ChartSymbolPrefsResponse,
  ChartTemplateApplyRequest,
  ChartTemplateApplyResponse,
  ChartTemplateCreateRequest,
  ChartTemplateDeleteResponse,
  ChartTemplateListResponse,
  ChartTemplateSchema,
  ChartTemplateUpdateRequest,
  CloseAllPositionsRequest,
  ClosePositionRequest,
  ColumnarCandles,
  CompareSessionsRequest,
  CompareSessionsResponse,
  DailyCandleAnchorSettingsResponse,
  DataLibraryListResponse,
  DeleteInstrumentResponse,
  DeleteSymbolDataResponse,
  DrawingBatchRequest,
  DrawingBatchResponse,
  DrawingClearScopeResponse,
  DrawingCreateRequest,
  DrawingDeleteResponse,
  DrawingListResponse,
  DrawingScopeType,
  DrawingToolDefaultSchema,
  DrawingToolDefaultsResponse,
  DrawingToolType,
  DrawingUpdateRequest,
  ExportCopyRequest,
  ExportCopyResponse,
  HealthResponse,
  ImportJobListResponse,
  ImportJobRequest,
  ImportJobSummary,
  IndicatorCatalogResponse,
  IntegrityRepairAction,
  IntegrityRepairResponse,
  IntegrityReport,
  IndicatorComputeRequest,
  IndicatorComputeResponse,
  IndicatorCreateRequest,
  IndicatorDeleteResponse,
  IndicatorListResponse,
  IndicatorScopeType,
  IndicatorUpdateRequest,
  InspectFilesResponse,
  Instrument,
  InstrumentItemResponse,
  InstrumentListResponse,
  JournalDeleteResponse,
  JournalListResponse,
  JournalScreenshotUploadRequest,
  JournalTagSuggestionsResponse,
  LinkOrdersRequest,
  ModifyOrderRequest,
  ModifyPositionRequest,
  MoveBreakEvenRequest,
  PlaceOrderRequest,
  PlaceOrderResponse,
  PositionToolPreviewRequest,
  PositionToolPreviewResponse,
  ReplayLastPositionResponse,
  ReplaySeekRequest,
  ReplaySessionSnapshotResponse,
  ReplaySpeedRequest,
  ReplayStartRequest,
  ReplayStateResponse,
  ReplayStepRequest,
  ReplayStepResponse,
  ReplayStepUnitRequest,
  RevalidateSymbolResponse,
  ReversePositionRequest,
  RiskCalcRequest,
  RiskCalcResponse,
  SampleDatasetDeleteResponse,
  SampleDatasetLoadResponse,
  SampleDatasetStatusResponse,
  ScanFolderResponse,
  SessionActiveResponse,
  SettingsSectionId,
  SessionAnalyticsResponse,
  SessionChartStateUpdateRequest,
  SessionCreateRequest,
  SessionCreateResponse,
  SessionDeleteResponse,
  SessionDetailResponse,
  SessionDuplicateRequest,
  SessionEndRequest,
  SessionEndResponse,
  SessionListResponse,
  SessionOpenResponse,
  SessionRangeCheckRequest,
  SessionRangeCheckResponse,
  SessionRecord,
  SessionReviewRecord,
  SessionReviewResponse,
  SessionReviewUpsertRequest,
  SessionSaveResponse,
  SessionSortField,
  SessionStatus,
  SessionTemplateCreateRequest,
  SessionTemplateDeleteResponse,
  SessionTemplateListResponse,
  SessionTemplateRecord,
  SessionTemplateUpdateRequest,
  SessionUpdateRequest,
  StartImportResponse,
  StrategyListAnalyticsResponse,
  SymbolLibraryDetailResponse,
  SymbolRangeInfo,
  SystemInfoResponse,
  Timeframe,
  TimezoneVerificationReport,
  TradeJournalEntry,
  TradeJournalUpsertRequest,
  TradingActionResponse,
  TradingEquityResponse,
  TradingEventsResponse,
  TradingHistoryResponse,
  TradingPreviewRequest,
  TradingPreviewResponse,
  TradingQuoteResponse,
  TradingSlTpConvertRequest,
  TradingSlTpConvertResponse,
  TradingStateResponse,
  UpdateAnalyticsSettingsRequest,
  UpdateChartSymbolPrefsRequest,
  UpdateDailyCandleAnchorRequest,
  UpdateSourcePriorityResponse,
  UpdateTradingSettingsRequest,
  UpdateWorkspacePreferencesRequest,
  WatchlistResponse,
} from '@kandeladesk/shared-types';

export class KandelaApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;
  readonly requestId?: string;

  constructor(params: {
    code: string;
    message: string;
    status: number;
    details?: Record<string, unknown>;
    requestId?: string;
  }) {
    super(params.message);
    this.name = 'KandelaApiError';
    this.code = params.code;
    this.status = params.status;
    this.details = params.details ?? {};
    this.requestId = params.requestId;
  }
}

export type FetchLike = typeof fetch;

export class KandelaApiClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: Pick<BackendConnectionConfig, 'baseUrl' | 'token'>, fetchImpl?: FetchLike) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.token = config.token;
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async getHealth(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>('/api/v1/health');
  }

  async getIntegrityReport(): Promise<IntegrityReport> {
    return this.requestJson<IntegrityReport>('/api/v1/health/integrity');
  }

  async runIntegrityChecks(): Promise<IntegrityReport> {
    return this.requestJson<IntegrityReport>('/api/v1/health/integrity/run', {
      method: 'POST',
    });
  }

  async runIntegrityRepair(action: IntegrityRepairAction): Promise<IntegrityRepairResponse> {
    return this.requestJson<IntegrityRepairResponse>('/api/v1/health/repair', {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  }

  async getSystemInfo(): Promise<SystemInfoResponse> {
    return this.requestJson<SystemInfoResponse>('/api/v1/system/info');
  }

  async getSettings(): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings');
  }

  async setDisplayTimezone(displayTimezone: string): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings/display-timezone', {
      method: 'PUT',
      body: JSON.stringify({ display_timezone: displayTimezone }),
    });
  }

  async getDailyCandleAnchor(): Promise<DailyCandleAnchorSettingsResponse> {
    return this.requestJson<DailyCandleAnchorSettingsResponse>('/api/v1/settings/daily-candle-anchor');
  }

  async setDailyCandleAnchor(
    payload: UpdateDailyCandleAnchorRequest,
  ): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings/daily-candle-anchor', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async setUiTheme(uiTheme: 'dark' | 'light'): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings/theme', {
      method: 'PUT',
      body: JSON.stringify({ ui_theme: uiTheme }),
    });
  }

  async updateTradingSettings(payload: UpdateTradingSettingsRequest): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings/trading', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async updateWorkspacePreferences(
    payload: UpdateWorkspacePreferencesRequest,
  ): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings/workspace', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async resetSettingsSection(section: SettingsSectionId): Promise<AppSettingsResponse> {
    return this.requestJson<AppSettingsResponse>('/api/v1/settings/reset-section', {
      method: 'POST',
      body: JSON.stringify({ section }),
    });
  }

  async getChartSymbolPrefs(symbol: string): Promise<ChartSymbolPrefsResponse> {
    return this.requestJson<ChartSymbolPrefsResponse>(
      `/api/v1/settings/chart-prefs/${encodeURIComponent(symbol)}`,
    );
  }

  async setChartSymbolPrefs(
    symbol: string,
    payload: UpdateChartSymbolPrefsRequest,
  ): Promise<ChartSymbolPrefsResponse> {
    return this.requestJson<ChartSymbolPrefsResponse>(
      `/api/v1/settings/chart-prefs/${encodeURIComponent(symbol)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  }

  async getChartRange(
    symbol: string,
    options?: { replayId?: string; asOf?: string },
  ): Promise<SymbolRangeInfo> {
    const qs = new URLSearchParams({ symbol });
    if (options?.replayId) qs.set('replay_id', options.replayId);
    if (options?.asOf) qs.set('as_of', options.asOf);
    return this.requestJson<SymbolRangeInfo>(`/api/v1/chart/range?${qs.toString()}`);
  }

  async getChartCoverage(
    symbol: string,
    options?: { replayId?: string; asOf?: string },
  ): Promise<ChartCoverageResponse> {
    const qs = new URLSearchParams({ symbol });
    if (options?.replayId) qs.set('replay_id', options.replayId);
    if (options?.asOf) qs.set('as_of', options.asOf);
    return this.requestJson<ChartCoverageResponse>(`/api/v1/chart/coverage?${qs.toString()}`);
  }

  async getChartCandles(params: {
    symbol: string;
    timeframe: Timeframe;
    from?: string | number;
    to?: string | number;
    before?: string | number;
    limit?: number;
    replayId?: string;
    asOf?: string;
  }): Promise<ColumnarCandles> {
    const qs = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
    });
    if (params.from !== undefined) qs.set('from', String(params.from));
    if (params.to !== undefined) qs.set('to', String(params.to));
    if (params.before !== undefined) qs.set('before', String(params.before));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.replayId) qs.set('replay_id', params.replayId);
    if (params.asOf) qs.set('as_of', params.asOf);
    return this.requestJson<ColumnarCandles>(`/api/v1/chart/candles?${qs.toString()}`);
  }

  async startReplay(payload: ReplayStartRequest): Promise<ReplayStateResponse> {
    return this.requestJson<ReplayStateResponse>('/api/v1/replay/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async playReplay(replayId: string): Promise<ReplayStateResponse> {
    return this.requestJson<ReplayStateResponse>('/api/v1/replay/play', {
      method: 'POST',
      body: JSON.stringify({ replay_id: replayId }),
    });
  }

  async pauseReplay(replayId: string): Promise<ReplayStateResponse> {
    return this.requestJson<ReplayStateResponse>('/api/v1/replay/pause', {
      method: 'POST',
      body: JSON.stringify({ replay_id: replayId }),
    });
  }

  async stepReplay(payload: ReplayStepRequest): Promise<ReplayStepResponse> {
    return this.requestJson<ReplayStepResponse>('/api/v1/replay/step', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async seekReplay(payload: ReplaySeekRequest): Promise<ReplayStepResponse> {
    return this.requestJson<ReplayStepResponse>('/api/v1/replay/seek', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async setReplaySpeed(payload: ReplaySpeedRequest): Promise<ReplayStateResponse> {
    return this.requestJson<ReplayStateResponse>('/api/v1/replay/speed', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async setReplayStepUnit(payload: ReplayStepUnitRequest): Promise<ReplayStateResponse> {
    return this.requestJson<ReplayStateResponse>('/api/v1/replay/step-unit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async stopReplay(replayId: string): Promise<ReplayStateResponse> {
    return this.requestJson<ReplayStateResponse>('/api/v1/replay/stop', {
      method: 'POST',
      body: JSON.stringify({ replay_id: replayId }),
    });
  }

  async getReplayState(params?: {
    replayId?: string;
    symbol?: string;
  }): Promise<ReplaySessionSnapshotResponse> {
    const qs = new URLSearchParams();
    if (params?.replayId) qs.set('replay_id', params.replayId);
    if (params?.symbol) qs.set('symbol', params.symbol);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<ReplaySessionSnapshotResponse>(`/api/v1/replay/state${suffix}`);
  }

  async getReplayLastPosition(symbol: string): Promise<ReplayLastPositionResponse> {
    return this.requestJson<ReplayLastPositionResponse>(
      `/api/v1/replay/last-position?symbol=${encodeURIComponent(symbol)}`,
    );
  }

  async listInstruments(): Promise<InstrumentListResponse> {
    return this.requestJson<InstrumentListResponse>('/api/v1/instruments');
  }

  async createInstrument(instrument: Instrument): Promise<InstrumentItemResponse> {
    return this.requestJson<InstrumentItemResponse>('/api/v1/instruments', {
      method: 'POST',
      body: JSON.stringify(instrument),
    });
  }

  async updateInstrument(symbol: string, instrument: Instrument): Promise<InstrumentItemResponse> {
    return this.requestJson<InstrumentItemResponse>(
      `/api/v1/instruments/${encodeURIComponent(symbol)}`,
      {
        method: 'PUT',
        body: JSON.stringify(instrument),
      },
    );
  }

  async addInstrumentPreset(symbol: string): Promise<InstrumentItemResponse> {
    return this.requestJson<InstrumentItemResponse>('/api/v1/instruments/presets', {
      method: 'POST',
      body: JSON.stringify({ symbol }),
    });
  }

  async deleteInstrument(symbol: string): Promise<DeleteInstrumentResponse> {
    return this.requestJson<DeleteInstrumentResponse>(
      `/api/v1/instruments/${encodeURIComponent(symbol)}`,
      { method: 'DELETE' },
    );
  }

  async scanFolder(folderPath: string): Promise<ScanFolderResponse> {
    return this.requestJson<ScanFolderResponse>('/api/v1/data/scan-folder', {
      method: 'POST',
      body: JSON.stringify({ folder_path: folderPath }),
    });
  }

  async inspectFiles(filePaths: string[]): Promise<InspectFilesResponse> {
    return this.requestJson<InspectFilesResponse>('/api/v1/data/inspect-files', {
      method: 'POST',
      body: JSON.stringify({ file_paths: filePaths }),
    });
  }

  async verifyTimezone(
    targetFile: string,
    referenceFile: string,
  ): Promise<TimezoneVerificationReport> {
    return this.requestJson<TimezoneVerificationReport>('/api/v1/data/verify-timezone', {
      method: 'POST',
      body: JSON.stringify({ target_file: targetFile, reference_file: referenceFile }),
    });
  }

  async startImport(request: ImportJobRequest): Promise<StartImportResponse> {
    return this.requestJson<StartImportResponse>('/api/v1/data/imports', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  async listImportJobs(limit = 50): Promise<ImportJobListResponse> {
    return this.requestJson<ImportJobListResponse>(`/api/v1/data/imports?limit=${limit}`);
  }

  async getImportJob(jobId: string): Promise<ImportJobSummary> {
    return this.requestJson<ImportJobSummary>(
      `/api/v1/data/imports/${encodeURIComponent(jobId)}`,
    );
  }

  async cancelImportJob(jobId: string): Promise<CancelImportResponse> {
    return this.requestJson<CancelImportResponse>(
      `/api/v1/data/imports/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' },
    );
  }

  async listLibrary(): Promise<DataLibraryListResponse> {
    return this.requestJson<DataLibraryListResponse>('/api/v1/data/library');
  }

  async getWatchlist(): Promise<WatchlistResponse> {
    return this.requestJson<WatchlistResponse>('/api/v1/data/watchlist');
  }

  async updateWatchlistFavorites(favorites: string[]): Promise<WatchlistResponse> {
    return this.requestJson<WatchlistResponse>('/api/v1/data/watchlist/favorites', {
      method: 'PUT',
      body: JSON.stringify({ favorites }),
    });
  }

  async getLibraryDetail(symbol: string): Promise<SymbolLibraryDetailResponse> {
    return this.requestJson<SymbolLibraryDetailResponse>(
      `/api/v1/data/library/${encodeURIComponent(symbol)}`,
    );
  }

  async revalidateSymbol(symbol: string): Promise<RevalidateSymbolResponse> {
    return this.requestJson<RevalidateSymbolResponse>(
      `/api/v1/data/library/${encodeURIComponent(symbol)}/revalidate`,
      { method: 'POST' },
    );
  }

  async exportValidationReport(symbol: string, format: 'json' | 'csv'): Promise<string> {
    return this.requestText(
      `/api/v1/data/library/${encodeURIComponent(symbol)}/export?format=${format}`,
    );
  }

  async deleteSymbolData(symbol: string): Promise<DeleteSymbolDataResponse> {
    return this.requestJson<DeleteSymbolDataResponse>(
      `/api/v1/data/library/${encodeURIComponent(symbol)}`,
      { method: 'DELETE' },
    );
  }

  async updateSourcePriority(
    sourceId: string,
    priority: number,
  ): Promise<UpdateSourcePriorityResponse> {
    return this.requestJson<UpdateSourcePriorityResponse>(
      `/api/v1/data/sources/${encodeURIComponent(sourceId)}/priority`,
      {
        method: 'PUT',
        body: JSON.stringify({ priority }),
      },
    );
  }

  async getSampleDataStatus(): Promise<SampleDatasetStatusResponse> {
    return this.requestJson<SampleDatasetStatusResponse>('/api/v1/data/sample');
  }

  async loadSampleData(): Promise<SampleDatasetLoadResponse> {
    return this.requestJson<SampleDatasetLoadResponse>('/api/v1/data/sample', {
      method: 'POST',
    });
  }

  async removeSampleData(): Promise<SampleDatasetDeleteResponse> {
    return this.requestJson<SampleDatasetDeleteResponse>('/api/v1/data/sample', {
      method: 'DELETE',
    });
  }

  // ------------------------------------------------------------------
  // Phase 5: Backtest Sessions, Templates & Runtime State
  // ------------------------------------------------------------------
  async listSessions(params?: {
    status?: SessionStatus;
    strategy?: string;
    symbol?: string;
    search?: string;
    includeArchived?: boolean;
    sortBy?: SessionSortField;
    sortDesc?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<SessionListResponse> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.strategy) qs.set('strategy', params.strategy);
    if (params?.symbol) qs.set('symbol', params.symbol);
    if (params?.search) qs.set('search', params.search);
    if (params?.includeArchived !== undefined) {
      qs.set('include_archived', String(params.includeArchived));
    }
    if (params?.sortBy) qs.set('sort_by', params.sortBy);
    if (params?.sortDesc !== undefined) qs.set('sort_desc', String(params.sortDesc));
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<SessionListResponse>(`/api/v1/sessions${suffix}`);
  }

  async getActiveSession(): Promise<SessionActiveResponse> {
    return this.requestJson<SessionActiveResponse>('/api/v1/sessions/active');
  }

  async checkSessionRange(payload: SessionRangeCheckRequest): Promise<SessionRangeCheckResponse> {
    return this.requestJson<SessionRangeCheckResponse>('/api/v1/sessions/range-check', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async createSession(payload: SessionCreateRequest): Promise<SessionCreateResponse> {
    return this.requestJson<SessionCreateResponse>('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getSessionDetail(sessionId: string): Promise<SessionDetailResponse> {
    return this.requestJson<SessionDetailResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    );
  }

  async updateSession(sessionId: string, payload: SessionUpdateRequest): Promise<SessionRecord> {
    return this.requestJson<SessionRecord>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async updateSessionChartState(
    sessionId: string,
    payload: SessionChartStateUpdateRequest,
  ): Promise<{ session_id: string; chart_state: Record<string, unknown> }> {
    return this.requestJson<{ session_id: string; chart_state: Record<string, unknown> }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/chart-state`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  }

  async openSession(sessionId: string): Promise<SessionOpenResponse> {
    return this.requestJson<SessionOpenResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/open`,
      { method: 'POST' },
    );
  }

  async saveSession(sessionId: string): Promise<SessionSaveResponse> {
    return this.requestJson<SessionSaveResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/save`,
      { method: 'POST' },
    );
  }

  async pauseSession(sessionId: string): Promise<SessionRecord> {
    return this.requestJson<SessionRecord>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/pause`,
      { method: 'POST' },
    );
  }

  async closeActiveSession(): Promise<SessionActiveResponse> {
    return this.requestJson<SessionActiveResponse>('/api/v1/sessions/close-active', {
      method: 'POST',
    });
  }

  async endSession(
    sessionId: string,
    payload?: SessionEndRequest,
  ): Promise<SessionEndResponse> {
    return this.requestJson<SessionEndResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/end`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? { close_open_positions: true }),
      },
    );
  }

  async duplicateSession(
    sessionId: string,
    payload?: SessionDuplicateRequest,
  ): Promise<SessionCreateResponse> {
    return this.requestJson<SessionCreateResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/duplicate`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? { copy_period: true }),
      },
    );
  }

  async archiveSession(sessionId: string): Promise<SessionRecord> {
    return this.requestJson<SessionRecord>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/archive`,
      { method: 'POST' },
    );
  }

  async unarchiveSession(sessionId: string): Promise<SessionRecord> {
    return this.requestJson<SessionRecord>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/unarchive`,
      { method: 'POST' },
    );
  }

  async deleteSession(sessionId: string): Promise<SessionDeleteResponse> {
    return this.requestJson<SessionDeleteResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    );
  }

  async listSessionTemplates(): Promise<SessionTemplateListResponse> {
    return this.requestJson<SessionTemplateListResponse>('/api/v1/session-templates');
  }

  async createSessionTemplate(
    payload: SessionTemplateCreateRequest,
  ): Promise<SessionTemplateRecord> {
    return this.requestJson<SessionTemplateRecord>('/api/v1/session-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateSessionTemplate(
    templateId: string,
    payload: SessionTemplateUpdateRequest,
  ): Promise<SessionTemplateRecord> {
    return this.requestJson<SessionTemplateRecord>(
      `/api/v1/session-templates/${encodeURIComponent(templateId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async setDefaultSessionTemplate(templateId: string): Promise<SessionTemplateRecord> {
    return this.requestJson<SessionTemplateRecord>(
      `/api/v1/session-templates/${encodeURIComponent(templateId)}/set-default`,
      { method: 'POST' },
    );
  }

  async deleteSessionTemplate(templateId: string): Promise<SessionTemplateDeleteResponse> {
    return this.requestJson<SessionTemplateDeleteResponse>(
      `/api/v1/session-templates/${encodeURIComponent(templateId)}`,
      { method: 'DELETE' },
    );
  }

  // ------------------------------------------------------------------
  // Phase 11: Chart Templates
  // ------------------------------------------------------------------
  async listChartTemplates(): Promise<ChartTemplateListResponse> {
    return this.requestJson<ChartTemplateListResponse>('/api/v1/chart-templates');
  }

  async createChartTemplate(
    payload: ChartTemplateCreateRequest,
  ): Promise<ChartTemplateSchema> {
    return this.requestJson<ChartTemplateSchema>('/api/v1/chart-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateChartTemplate(
    templateId: string,
    payload: ChartTemplateUpdateRequest,
  ): Promise<ChartTemplateSchema> {
    return this.requestJson<ChartTemplateSchema>(
      `/api/v1/chart-templates/${encodeURIComponent(templateId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async setDefaultChartTemplate(templateId: string): Promise<ChartTemplateSchema> {
    return this.requestJson<ChartTemplateSchema>(
      `/api/v1/chart-templates/${encodeURIComponent(templateId)}/default`,
      { method: 'POST' },
    );
  }

  async deleteChartTemplate(templateId: string): Promise<ChartTemplateDeleteResponse> {
    return this.requestJson<ChartTemplateDeleteResponse>(
      `/api/v1/chart-templates/${encodeURIComponent(templateId)}`,
      { method: 'DELETE' },
    );
  }

  async applyChartTemplate(
    templateId: string,
    payload: ChartTemplateApplyRequest,
  ): Promise<ChartTemplateApplyResponse> {
    return this.requestJson<ChartTemplateApplyResponse>(
      `/api/v1/chart-templates/${encodeURIComponent(templateId)}/apply`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  }

  async getTradingState(replayId?: string): Promise<TradingStateResponse> {
    const qs = replayId ? `?replay_id=${encodeURIComponent(replayId)}` : '';
    return this.requestJson<TradingStateResponse>(`/api/v1/trading/state${qs}`);
  }

  async getTradingQuote(params?: {
    replayId?: string;
    symbol?: string;
  }): Promise<TradingQuoteResponse> {
    const qs = new URLSearchParams();
    if (params?.replayId) qs.set('replay_id', params.replayId);
    if (params?.symbol) qs.set('symbol', params.symbol);
    const tail = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<TradingQuoteResponse>(`/api/v1/trading/quote${tail}`);
  }

  async previewTradingOrder(payload: TradingPreviewRequest): Promise<TradingPreviewResponse> {
    return this.requestJson<TradingPreviewResponse>('/api/v1/trading/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async previewPositionTool(
    payload: PositionToolPreviewRequest,
  ): Promise<PositionToolPreviewResponse> {
    return this.requestJson<PositionToolPreviewResponse>('/api/v1/trading/position-tool-preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async calculateRiskSize(payload: RiskCalcRequest): Promise<RiskCalcResponse> {
    return this.requestJson<RiskCalcResponse>('/api/v1/trading/risk-calc', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async convertSlTp(
    payload: TradingSlTpConvertRequest,
  ): Promise<TradingSlTpConvertResponse> {
    return this.requestJson<TradingSlTpConvertResponse>('/api/v1/trading/sl-tp-convert', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async placeTradingOrder(payload: PlaceOrderRequest): Promise<PlaceOrderResponse> {
    return this.requestJson<PlaceOrderResponse>('/api/v1/trading/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async modifyTradingOrder(
    orderId: string,
    payload: ModifyOrderRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/orders/${encodeURIComponent(orderId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async cancelTradingOrder(orderId: string, replayId?: string): Promise<TradingActionResponse> {
    const qs = replayId ? `?replay_id=${encodeURIComponent(replayId)}` : '';
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/orders/${encodeURIComponent(orderId)}${qs}`,
      { method: 'DELETE' },
    );
  }

  async cancelAllTradingOrders(
    payload?: CancelAllOrdersRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>('/api/v1/trading/orders/cancel-all', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  }

  async linkTradingOrdersOco(payload: LinkOrdersRequest): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>('/api/v1/trading/orders/link', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async closeTradingPosition(
    positionId: string,
    payload?: ClosePositionRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/positions/${encodeURIComponent(positionId)}/close`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  async deleteClosedTradingPosition(
    positionId: string,
    replayId?: string,
  ): Promise<TradingActionResponse> {
    const qs = replayId ? `?replay_id=${encodeURIComponent(replayId)}` : '';
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/positions/${encodeURIComponent(positionId)}${qs}`,
      { method: 'DELETE' },
    );
  }

  async closeAllTradingPositions(
    payload?: CloseAllPositionsRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>('/api/v1/trading/positions/close-all', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  }

  async reverseTradingPosition(
    positionId: string,
    payload?: ReversePositionRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/positions/${encodeURIComponent(positionId)}/reverse`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  async modifyTradingPosition(
    positionId: string,
    payload: ModifyPositionRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/positions/${encodeURIComponent(positionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async movePositionToBreakEven(
    positionId: string,
    payload?: MoveBreakEvenRequest,
  ): Promise<TradingActionResponse> {
    return this.requestJson<TradingActionResponse>(
      `/api/v1/trading/positions/${encodeURIComponent(positionId)}/break-even`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  async getTradingHistory(params?: {
    replayId?: string;
    symbol?: string;
    startUtc?: string;
    endUtc?: string;
    windowOverlap?: boolean;
    outcome?: 'win' | 'loss' | 'breakeven';
    side?: 'buy' | 'sell';
    closeReason?: string;
    sortBy?: string;
    sortDesc?: boolean;
    limit?: number;
    offset?: number;
    includeOrders?: boolean;
  }): Promise<TradingHistoryResponse> {
    const qs = new URLSearchParams();
    if (params?.replayId) qs.set('replay_id', params.replayId);
    if (params?.symbol) qs.set('symbol', params.symbol);
    if (params?.startUtc) qs.set('start_utc', params.startUtc);
    if (params?.endUtc) qs.set('end_utc', params.endUtc);
    if (params?.windowOverlap !== undefined) qs.set('window_overlap', String(params.windowOverlap));
    if (params?.outcome) qs.set('outcome', params.outcome);
    if (params?.side) qs.set('side', params.side);
    if (params?.closeReason) qs.set('close_reason', params.closeReason);
    if (params?.sortBy) qs.set('sort_by', params.sortBy);
    if (params?.sortDesc !== undefined) qs.set('sort_desc', String(params.sortDesc));
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    if (params?.includeOrders !== undefined) qs.set('include_orders', String(params.includeOrders));
    const tail = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<TradingHistoryResponse>(`/api/v1/trading/history${tail}`);
  }

  async getTradingEvents(params?: {
    replayId?: string;
    sinceSeq?: number;
  }): Promise<TradingEventsResponse> {
    const qs = new URLSearchParams();
    if (params?.replayId) qs.set('replay_id', params.replayId);
    if (params?.sinceSeq !== undefined) qs.set('since_seq', String(params.sinceSeq));
    const tail = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<TradingEventsResponse>(`/api/v1/trading/events${tail}`);
  }

  async getTradingEquity(replayId?: string): Promise<TradingEquityResponse> {
    const qs = replayId ? `?replay_id=${encodeURIComponent(replayId)}` : '';
    return this.requestJson<TradingEquityResponse>(`/api/v1/trading/equity${qs}`);
  }

  async listDrawings(params: {
    scopeType: DrawingScopeType;
    symbol: string;
    sessionId?: string | null;
  }): Promise<DrawingListResponse> {
    const qs = new URLSearchParams();
    qs.set('scope_type', params.scopeType);
    qs.set('symbol', params.symbol);
    if (params.sessionId) qs.set('session_id', params.sessionId);
    return this.requestJson<DrawingListResponse>(`/api/v1/drawings?${qs.toString()}`);
  }

  async createDrawing(payload: DrawingCreateRequest): Promise<ChartDrawingSchema> {
    return this.requestJson<ChartDrawingSchema>('/api/v1/drawings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateDrawing(
    drawingId: string,
    payload: DrawingUpdateRequest,
  ): Promise<ChartDrawingSchema> {
    return this.requestJson<ChartDrawingSchema>(
      `/api/v1/drawings/${encodeURIComponent(drawingId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async deleteDrawing(drawingId: string): Promise<DrawingDeleteResponse> {
    return this.requestJson<DrawingDeleteResponse>(
      `/api/v1/drawings/${encodeURIComponent(drawingId)}`,
      {
        method: 'DELETE',
      },
    );
  }

  async batchMutateDrawings(payload: DrawingBatchRequest): Promise<DrawingBatchResponse> {
    return this.requestJson<DrawingBatchResponse>('/api/v1/drawings/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async clearDrawingsScope(params: {
    scopeType: DrawingScopeType;
    symbol: string;
    sessionId?: string | null;
    includeLocked?: boolean;
  }): Promise<DrawingClearScopeResponse> {
    const qs = new URLSearchParams();
    qs.set('scope_type', params.scopeType);
    qs.set('symbol', params.symbol);
    if (params.sessionId) qs.set('session_id', params.sessionId);
    if (params.includeLocked !== undefined) {
      qs.set('include_locked', String(params.includeLocked));
    }
    return this.requestJson<DrawingClearScopeResponse>(`/api/v1/drawings?${qs.toString()}`, {
      method: 'DELETE',
    });
  }

  async getDrawingToolDefaults(): Promise<DrawingToolDefaultsResponse> {
    return this.requestJson<DrawingToolDefaultsResponse>('/api/v1/drawings/defaults');
  }

  async updateDrawingToolDefault(
    toolType: DrawingToolType,
    props: Record<string, unknown>,
  ): Promise<DrawingToolDefaultSchema> {
    return this.requestJson<DrawingToolDefaultSchema>(
      `/api/v1/drawings/defaults/${encodeURIComponent(toolType)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ props }),
      },
    );
  }

  async getIndicatorCatalog(): Promise<IndicatorCatalogResponse> {
    return this.requestJson<IndicatorCatalogResponse>('/api/v1/indicators/catalog');
  }

  async listIndicators(params: {
    scopeType: IndicatorScopeType;
    symbol: string;
    sessionId?: string | null;
    seedDefaults?: boolean;
  }): Promise<IndicatorListResponse> {
    const qs = new URLSearchParams();
    qs.set('scope_type', params.scopeType);
    qs.set('symbol', params.symbol);
    if (params.sessionId) qs.set('session_id', params.sessionId);
    if (params.seedDefaults !== undefined) {
      qs.set('seed_defaults', String(params.seedDefaults));
    }
    return this.requestJson<IndicatorListResponse>(`/api/v1/indicators?${qs.toString()}`);
  }

  async createIndicator(payload: IndicatorCreateRequest): Promise<ChartIndicatorSchema> {
    return this.requestJson<ChartIndicatorSchema>('/api/v1/indicators', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateIndicator(
    indicatorId: string,
    payload: IndicatorUpdateRequest,
  ): Promise<ChartIndicatorSchema> {
    return this.requestJson<ChartIndicatorSchema>(
      `/api/v1/indicators/${encodeURIComponent(indicatorId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async deleteIndicator(indicatorId: string): Promise<IndicatorDeleteResponse> {
    return this.requestJson<IndicatorDeleteResponse>(
      `/api/v1/indicators/${encodeURIComponent(indicatorId)}`,
      {
        method: 'DELETE',
      },
    );
  }

  async computeIndicators(
    payload: IndicatorComputeRequest,
  ): Promise<IndicatorComputeResponse> {
    return this.requestJson<IndicatorComputeResponse>('/api/v1/indicators/compute', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async listAlerts(params: {
    scopeType: AlertScopeType;
    symbol: string;
    sessionId?: string | null;
  }): Promise<AlertListResponse> {
    const qs = new URLSearchParams({
      scope_type: params.scopeType,
      symbol: params.symbol,
    });
    if (params.sessionId) {
      qs.set('session_id', params.sessionId);
    }
    return this.requestJson<AlertListResponse>(`/api/v1/alerts?${qs.toString()}`);
  }

  async createAlert(payload: AlertCreateRequest): Promise<AlertRuleSchema> {
    return this.requestJson<AlertRuleSchema>('/api/v1/alerts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateAlert(ruleId: string, payload: AlertUpdateRequest): Promise<AlertRuleSchema> {
    return this.requestJson<AlertRuleSchema>(
      `/api/v1/alerts/${encodeURIComponent(ruleId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  }

  async deleteAlert(ruleId: string): Promise<AlertDeleteResponse> {
    return this.requestJson<AlertDeleteResponse>(
      `/api/v1/alerts/${encodeURIComponent(ruleId)}`,
      { method: 'DELETE' },
    );
  }

  async acknowledgeAlertEvents(
    payload: AlertEventsAckRequest,
  ): Promise<AlertEventsAckResponse> {
    return this.requestJson<AlertEventsAckResponse>('/api/v1/alerts/events/ack', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async evaluateAlertBar(payload: AlertEvaluateRequest): Promise<AlertEvaluateResponse> {
    return this.requestJson<AlertEvaluateResponse>('/api/v1/alerts/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  // ------------------------------------------------------------------
  // Phase 10 Analytics, Compare & Streamed Exports
  // ------------------------------------------------------------------
  async getAnalyticsSettings(): Promise<AnalyticsSettingsSchema> {
    return this.requestJson<AnalyticsSettingsSchema>('/api/v1/analytics/settings');
  }

  async updateAnalyticsSettings(
    payload: UpdateAnalyticsSettingsRequest,
  ): Promise<AnalyticsSettingsSchema> {
    return this.requestJson<AnalyticsSettingsSchema>('/api/v1/analytics/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getSessionAnalytics(
    sessionId: string,
    maxPoints = 600,
  ): Promise<SessionAnalyticsResponse> {
    return this.requestJson<SessionAnalyticsResponse>(
      `/api/v1/analytics/sessions/${encodeURIComponent(sessionId)}?max_points=${maxPoints}`,
    );
  }

  async getStrategyAggregates(
    includeArchived = false,
  ): Promise<StrategyListAnalyticsResponse> {
    return this.requestJson<StrategyListAnalyticsResponse>(
      `/api/v1/analytics/strategies?include_archived=${includeArchived ? 'true' : 'false'}`,
    );
  }

  async getStrategyAnalytics(
    strategyName: string,
    includeArchived = false,
  ): Promise<SessionAnalyticsResponse> {
    return this.requestJson<SessionAnalyticsResponse>(
      `/api/v1/analytics/strategies/${encodeURIComponent(strategyName)}?include_archived=${
        includeArchived ? 'true' : 'false'
      }`,
    );
  }

  async getAllSessionsAnalytics(
    includeArchived = false,
  ): Promise<SessionAnalyticsResponse> {
    return this.requestJson<SessionAnalyticsResponse>(
      `/api/v1/analytics/all?include_archived=${includeArchived ? 'true' : 'false'}`,
    );
  }

  async compareSessions(
    payload: CompareSessionsRequest,
  ): Promise<CompareSessionsResponse> {
    return this.requestJson<CompareSessionsResponse>('/api/v1/analytics/compare', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async exportSessionTradesCsv(sessionId: string): Promise<string> {
    return this.requestText(
      `/api/v1/analytics/sessions/${encodeURIComponent(sessionId)}/export/trades.csv`,
    );
  }

  async exportSessionEquityCsv(sessionId: string): Promise<string> {
    return this.requestText(
      `/api/v1/analytics/sessions/${encodeURIComponent(sessionId)}/export/equity.csv`,
    );
  }

  async exportSessionResultsJson(sessionId: string): Promise<string> {
    return this.requestText(
      `/api/v1/analytics/sessions/${encodeURIComponent(sessionId)}/export/results.json`,
    );
  }

  async copyExportToAppFolder(payload: ExportCopyRequest): Promise<ExportCopyResponse> {
    return this.requestJson<ExportCopyResponse>('/api/v1/analytics/exports/copy', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  // ------------------------------------------------------------------
  // Phase 10 Trade Journal, Tags, Screenshots & Session Reviews
  // ------------------------------------------------------------------
  async getJournalTagSuggestions(
    sessionId?: string,
  ): Promise<JournalTagSuggestionsResponse> {
    const q = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
    return this.requestJson<JournalTagSuggestionsResponse>(`/api/v1/journal/tags/suggestions${q}`);
  }

  async listSessionJournal(
    sessionId: string,
    params?: { includeHidden?: boolean; tag?: string; emotion?: string; search?: string },
  ): Promise<JournalListResponse> {
    const qs = new URLSearchParams();
    if (params?.includeHidden) qs.set('include_hidden', 'true');
    if (params?.tag) qs.set('tag', params.tag);
    if (params?.emotion) qs.set('emotion', params.emotion);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<JournalListResponse>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}${suffix}`,
    );
  }

  async upsertTradeJournal(
    sessionId: string,
    positionId: string,
    payload: TradeJournalUpsertRequest,
  ): Promise<TradeJournalEntry> {
    return this.requestJson<TradeJournalEntry>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(
        positionId,
      )}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  }

  async deleteTradeJournal(
    sessionId: string,
    positionId: string,
  ): Promise<JournalDeleteResponse> {
    return this.requestJson<JournalDeleteResponse>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(
        positionId,
      )}`,
      { method: 'DELETE' },
    );
  }

  async uploadTradeScreenshot(
    sessionId: string,
    positionId: string,
    payload: JournalScreenshotUploadRequest,
  ): Promise<TradeJournalEntry> {
    return this.requestJson<TradeJournalEntry>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(
        positionId,
      )}/screenshots`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  }

  async deleteTradeScreenshot(
    sessionId: string,
    positionId: string,
    screenshotId: string,
  ): Promise<TradeJournalEntry> {
    return this.requestJson<TradeJournalEntry>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(
        positionId,
      )}/screenshots/${encodeURIComponent(screenshotId)}`,
      { method: 'DELETE' },
    );
  }

  async fetchScreenshotDataUrl(
    sessionId: string,
    positionId: string,
    screenshotId: string,
  ): Promise<string> {
    const response = await this.performFetch(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(
        positionId,
      )}/screenshots/${encodeURIComponent(screenshotId)}`,
    );
    const buf = await response.arrayBuffer();
    const contentType = response.headers.get('content-type') ?? 'image/png';
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return `data:${contentType};base64,${btoa(binary)}`;
  }

  async getSessionReview(sessionId: string): Promise<SessionReviewResponse> {
    return this.requestJson<SessionReviewResponse>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/review`,
    );
  }

  async upsertSessionReview(
    sessionId: string,
    payload: SessionReviewUpsertRequest,
  ): Promise<SessionReviewRecord> {
    return this.requestJson<SessionReviewRecord>(
      `/api/v1/journal/sessions/${encodeURIComponent(sessionId)}/review`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  }

  async listBackups(): Promise<BackupListResponse> {
    return this.requestJson<BackupListResponse>('/api/v1/backups');
  }

  async createBackup(reason: BackupReason = 'manual'): Promise<BackupRecord> {
    return this.requestJson<BackupRecord>('/api/v1/backups', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async verifyBackup(backupId: string): Promise<BackupVerifyResponse> {
    return this.requestJson<BackupVerifyResponse>(
      `/api/v1/backups/${encodeURIComponent(backupId)}/verify`,
    );
  }

  async restoreBackup(backupId: string): Promise<BackupRestoreResponse> {
    return this.requestJson<BackupRestoreResponse>(
      `/api/v1/backups/${encodeURIComponent(backupId)}/restore`,
      { method: 'POST' },
    );
  }

  async exportBackup(backupId: string, targetPath: string): Promise<BackupExportResponse> {
    return this.requestJson<BackupExportResponse>(
      `/api/v1/backups/${encodeURIComponent(backupId)}/export`,
      {
        method: 'POST',
        body: JSON.stringify({ target_path: targetPath }),
      },
    );
  }

  async importBackup(filePath: string): Promise<BackupRecord> {
    return this.requestJson<BackupRecord>('/api/v1/backups/import', {
      method: 'POST',
      body: JSON.stringify({ file_path: filePath }),
    });
  }

  async deleteBackup(backupId: string): Promise<{ backup_id: string; deleted: boolean }> {
    return this.requestJson<{ backup_id: string; deleted: boolean }>(
      `/api/v1/backups/${encodeURIComponent(backupId)}`,
      { method: 'DELETE' },
    );
  }

  async requestText(path: string, init?: RequestInit): Promise<string> {
    const response = await this.performFetch(path, init);
    return response.text();
  }

  async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.performFetch(path, init);
    return (await response.json()) as T;
  }

  private async performFetch(path: string, init?: RequestInit): Promise<Response> {
    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req-${Date.now()}`;

    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    headers.set('X-Request-ID', requestId);
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers,
      });
    } catch (err) {
      throw new KandelaApiError({
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Unable to reach backend server.',
        status: 0,
        requestId,
      });
    }

    const responseReqId = response.headers.get('X-Request-ID') ?? requestId;

    if (!response.ok) {
      let parsed: ApiErrorResponse | null;
      try {
        parsed = (await response.json()) as ApiErrorResponse;
      } catch {
        parsed = null;
      }

      if (parsed?.error) {
        throw new KandelaApiError({
          code: parsed.error.code,
          message: parsed.error.message,
          status: response.status,
          details: parsed.error.details ?? {},
          requestId:
            typeof parsed.error.details?.request_id === 'string'
              ? parsed.error.details.request_id
              : responseReqId,
        });
      }

      throw new KandelaApiError({
        code: 'HTTP_ERROR',
        message: `Backend request failed with HTTP ${response.status}.`,
        status: response.status,
        requestId: responseReqId,
      });
    }

    return response;
  }
}
