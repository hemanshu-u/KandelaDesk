import type {
  ApiErrorResponse,
  BackendConnectionConfig,
  HealthResponse,
  SystemInfoResponse,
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

  async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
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

    return (await response.json()) as T;
  }
}
