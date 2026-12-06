import type { WsEnvelope } from '@kandeladesk/shared-types';

export type WsConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface KandelaWsOptions {
  wsUrl: string;
  token: string;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  createSocket?: WebSocketFactory;
  onStateChange?: (state: WsConnectionState, reconnectAttempt: number) => void;
  onMessage?: (envelope: WsEnvelope) => void;
}

const WS_OPEN_STATE = 1;

export class KandelaWebSocketClient {
  private readonly wsUrl: string;
  private readonly token: string;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly createSocket: WebSocketFactory;
  private readonly onStateChange?: (state: WsConnectionState, reconnectAttempt: number) => void;
  private readonly onMessage?: (envelope: WsEnvelope) => void;

  private socket: WebSocketLike | null = null;
  private manuallyClosed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: KandelaWsOptions) {
    this.wsUrl = options.wsUrl;
    this.token = options.token;
    this.baseBackoffMs = options.baseBackoffMs ?? 500;
    this.maxBackoffMs = options.maxBackoffMs ?? 8_000;
    this.createSocket =
      options.createSocket ??
      ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.onStateChange = options.onStateChange;
    this.onMessage = options.onMessage;
  }

  connect(): void {
    this.manuallyClosed = false;
    this.clearReconnectTimer();
    this.openSocket(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close(1000, 'client_disconnect');
      this.socket = null;
    }
    this.reconnectAttempt = 0;
    this.onStateChange?.('disconnected', 0);
  }

  sendEnvelope<TPayload extends Record<string, unknown>>(
    type: string,
    channel: string,
    payload: TPayload
  ): boolean {
    if (!this.socket || this.socket.readyState !== WS_OPEN_STATE) {
      return false;
    }
    const envelope: WsEnvelope<TPayload> = {
      type,
      channel,
      ts: Date.now(),
      payload,
    };
    this.socket.send(JSON.stringify(envelope));
    return true;
  }

  sendPing(): boolean {
    return this.sendEnvelope('ping', 'system.heartbeat', {});
  }

  sendEcho(payload: Record<string, unknown>): boolean {
    return this.sendEnvelope('echo', 'system.echo', payload);
  }

  private openSocket(initialState: WsConnectionState): void {
    this.onStateChange?.(initialState, this.reconnectAttempt);

    const separator = this.wsUrl.includes('?') ? '&' : '?';
    const fullUrl = `${this.wsUrl}${separator}token=${encodeURIComponent(this.token)}`;
    const ws = this.createSocket(fullUrl);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.reconnectAttempt = 0;
      this.onStateChange?.('connected', 0);
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as WsEnvelope;
        if (parsed && typeof parsed.channel === 'string' && typeof parsed.type === 'string') {
          this.onMessage?.(parsed);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onerror = () => {
      // Closure triggers reconnect logic below
    };

    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null;
      }
      if (this.manuallyClosed) {
        this.onStateChange?.('disconnected', 0);
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    this.reconnectAttempt += 1;
    const delayMs = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * 2 ** (this.reconnectAttempt - 1)
    );
    this.onStateChange?.('reconnecting', this.reconnectAttempt);
    this.reconnectTimer = setTimeout(() => {
      if (!this.manuallyClosed) {
        this.openSocket('reconnecting');
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
