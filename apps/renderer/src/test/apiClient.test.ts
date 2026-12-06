import { describe, expect, it, vi } from 'vitest';
import { KandelaApiClient, KandelaApiError } from '../api/client';
import {
  KandelaWebSocketClient,
  type WebSocketLike,
  type WsConnectionState,
} from '../api/wsClient';

describe('KandelaApiClient', () => {
  it('attaches bearer auth and parses structured backend errors', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing or invalid sidecar authentication token.',
            details: { request_id: 'req-abc-123' },
          },
        }),
        {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            'X-Request-ID': 'req-abc-123',
          },
        }
      )
    );

    const client = new KandelaApiClient(
      { baseUrl: 'http://127.0.0.1:41234', token: 'secret-tok' },
      fetchMock
    );

    await expect(client.getHealth()).rejects.toMatchObject({
      name: 'KandelaApiError',
      code: 'UNAUTHORIZED',
      status: 401,
      requestId: 'req-abc-123',
    } satisfies Partial<KandelaApiError>);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const headers = firstCall?.[1]?.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer secret-tok');
    expect(headers.get('X-Request-ID')).toBeTruthy();
  });

  it('throws NETWORK_ERROR when fetch rejects', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'));
    const client = new KandelaApiClient(
      { baseUrl: 'http://127.0.0.1:41234', token: 'tok' },
      fetchMock
    );

    await expect(client.getSystemInfo()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 0,
      message: 'ECONNREFUSED',
    });
  });
});

class MockWebSocket implements WebSocketLike {
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'closed' });
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  triggerUnexpectedClose(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: 'abnormal' });
  }
}

describe('KandelaWebSocketClient', () => {
  it('reconnects with exponential backoff after unexpected close and stops on disconnect', () => {
    vi.useFakeTimers();
    const sockets: MockWebSocket[] = [];
    const states: WsConnectionState[] = [];

    const client = new KandelaWebSocketClient({
      wsUrl: 'ws://127.0.0.1:45555/ws',
      token: 'ws-tok',
      baseBackoffMs: 500,
      maxBackoffMs: 2000,
      createSocket: (url) => {
        const s = new MockWebSocket(url);
        sockets.push(s);
        return s;
      },
      onStateChange: (state) => {
        states.push(state);
      },
    });

    client.connect();
    expect(sockets).toHaveLength(1);
    const firstSocket = sockets[0];
    expect(firstSocket).toBeDefined();
    expect(firstSocket?.url).toBe('ws://127.0.0.1:45555/ws?token=ws-tok');

    firstSocket?.triggerOpen();
    expect(states).toContain('connected');

    // Drop connection -> schedules reconnect in 500ms
    firstSocket?.triggerUnexpectedClose();
    expect(states[states.length - 1]).toBe('reconnecting');

    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    // Drop again before open -> schedules reconnect in 1000ms (2^1 * 500)
    const secondSocket = sockets[1];
    expect(secondSocket).toBeDefined();
    secondSocket?.triggerUnexpectedClose();
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);

    const thirdSocket = sockets[2];
    expect(thirdSocket).toBeDefined();
    thirdSocket?.triggerOpen();
    expect(client.sendPing()).toBe(true);
    expect(thirdSocket?.sent).toHaveLength(1);

    client.disconnect();
    expect(states[states.length - 1]).toBe('disconnected');
    vi.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(3);

    vi.useRealTimers();
  });
});
