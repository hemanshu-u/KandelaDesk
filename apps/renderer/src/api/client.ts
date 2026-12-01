import type {
  ApiErrorResponse,
  AppSettingsResponse,
  BackendConnectionConfig,
  CancelImportResponse,
  ChartCoverageResponse,
  ChartSymbolPrefsResponse,
  ColumnarCandles,
  DailyCandleAnchorSettingsResponse,
  DataLibraryListResponse,
  DeleteInstrumentResponse,
  DeleteSymbolDataResponse,
  HealthResponse,
  ImportJobListResponse,
  ImportJobRequest,
  ImportJobSummary,
  InspectFilesResponse,
  Instrument,
  InstrumentItemResponse,
  InstrumentListResponse,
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
  ScanFolderResponse,
  StartImportResponse,
  SymbolLibraryDetailResponse,
  SymbolRangeInfo,
  SystemInfoResponse,
  Timeframe,
  TimezoneVerificationReport,
  UpdateChartSymbolPrefsRequest,
  UpdateDailyCandleAnchorRequest,
  UpdateSourcePriorityResponse,
} from '@trading-astra/shared-types';

export class AstraApiError extends Error {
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
    this.name = 'AstraApiError';
    this.code = params.code;
    this.status = params.status;
    this.details = params.details ?? {};
    this.requestId = params.requestId;
  }
}

export type FetchLike = typeof fetch;

export class AstraApiClient {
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
      throw new AstraApiError({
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
        throw new AstraApiError({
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

      throw new AstraApiError({
        code: 'HTTP_ERROR',
        message: `Backend request failed with HTTP ${response.status}.`,
        status: response.status,
        requestId: responseReqId,
      });
    }

    return response;
  }
}
