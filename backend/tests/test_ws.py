"""Tests for authenticated WebSocket connections, heartbeat, and echo channels."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core.config import Settings


def test_websocket_rejects_missing_or_wrong_token(client: TestClient) -> None:
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws"):
        pass

    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws?token=invalid"):
        pass


def test_websocket_heartbeat_ping_pong_and_echo(
    client: TestClient,
    test_settings: Settings,
) -> None:
    with client.websocket_connect(f"/ws?token={test_settings.auth_token}") as ws:
        # Initial server heartbeat should arrive immediately
        hb = ws.receive_json()
        assert hb["type"] == "heartbeat"
        assert hb["channel"] == "system.heartbeat"
        assert isinstance(hb["ts"], int)
        assert hb["payload"]["seq"] == 1

        # Client ping -> server pong
        ws.send_json(
            {
                "type": "ping",
                "channel": "system.heartbeat",
                "ts": 1700000000000,
                "payload": {},
            }
        )
        # Drain any background heartbeat frames until pong arrives
        pong = None
        for _ in range(5):
            msg = ws.receive_json()
            if msg["type"] == "pong":
                pong = msg
                break
        assert pong is not None
        assert pong["channel"] == "system.heartbeat"
        assert pong["payload"]["client_ts"] == 1700000000000

        # Echo channel
        ws.send_json(
            {
                "type": "echo",
                "channel": "system.echo",
                "ts": 1700000000123,
                "payload": {"hello": "astra", "count": 42},
            }
        )
        echo = None
        for _ in range(5):
            msg = ws.receive_json()
            if msg["channel"] == "system.echo":
                echo = msg
                break
        assert echo is not None
        assert echo["type"] == "echo"
        assert echo["payload"]["echo"] == {"hello": "astra", "count": 42}
        assert echo["payload"]["received_ts"] == 1700000000123

        # Unsupported future channel returns structured WS error without closing socket
        ws.send_json(
            {
                "type": "subscribe",
                "channel": "replay.tick",
                "ts": 1700000000200,
                "payload": {},
            }
        )
        err = None
        for _ in range(5):
            msg = ws.receive_json()
            if msg["type"] == "error":
                err = msg
                break
        assert err is not None
        assert err["channel"] == "replay.tick"
        assert err["payload"]["code"] == "UNSUPPORTED_CHANNEL"
