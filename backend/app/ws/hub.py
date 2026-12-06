"""Authenticated WebSocket hub supporting heartbeat and echo channels."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from typing import Any, cast

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status
from pydantic import ValidationError

from app.api.deps import verify_token_value
from app.core.constants import (
    AUTH_TOKEN_HEADER,
    LEGACY_AUTH_TOKEN_HEADER,
    WS_CHANNEL_ECHO,
    WS_CHANNEL_HEARTBEAT,
    WS_PATH,
)
from app.core.timeframes import utc_now_ms
from app.ws.schemas import (
    WsEchoPayload,
    WsEnvelope,
    WsHeartbeatPayload,
    WsPongPayload,
)

logger = logging.getLogger("kandeladesk.ws")

router = APIRouter()


class WebSocketHub:
    """Manages active authenticated WebSocket clients and dispatches channel messages.

    Future channels (`replay.*`, `trade.*`, `alert.*`, `market.live.*`) will register
    handlers in `_handle_message` without changing the `WsEnvelope` wire contract.
    """

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()

    @property
    def active_count(self) -> int:
        """Return number of currently connected WebSocket clients."""
        return len(self._connections)

    async def broadcast(self, message: dict[str, Any]) -> None:
        """Broadcast a structured envelope dictionary to every connected client."""
        if not self._connections:
            return
        envelope = WsEnvelope.model_validate(message).model_dump()
        dead: list[WebSocket] = []
        for conn in list(self._connections):
            try:
                await conn.send_json(envelope)
            except Exception:
                dead.append(conn)
        for conn in dead:
            self._connections.discard(conn)

    async def handle_connection(
        self,
        websocket: WebSocket,
        *,
        expected_token: str,
        heartbeat_interval_seconds: float,
        started_monotonic: float,
    ) -> None:
        """Authenticate, accept, stream heartbeats, and dispatch client messages."""
        provided_token = self._extract_ws_token(websocket)
        if not verify_token_value(provided_token, expected_token):
            logger.warning("Rejected unauthorized WebSocket connection attempt.")
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        await websocket.accept()
        self._connections.add(websocket)
        logger.info("WebSocket client connected (active=%d)", self.active_count)

        heartbeat_task = asyncio.create_task(
            self._heartbeat_loop(
                websocket,
                interval_seconds=heartbeat_interval_seconds,
                started_monotonic=started_monotonic,
            )
        )
        try:
            while True:
                raw_text = await websocket.receive_text()
                await self._dispatch_raw(websocket, raw_text)
        except WebSocketDisconnect:
            logger.info("WebSocket client disconnected")
        finally:
            heartbeat_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await heartbeat_task
            self._connections.discard(websocket)

    @staticmethod
    def _extract_ws_token(websocket: WebSocket) -> str | None:
        query_token = websocket.query_params.get("token")
        if query_token:
            return query_token.strip()
        header_token = websocket.headers.get(AUTH_TOKEN_HEADER)
        if header_token:
            return header_token.strip()
        legacy_header_token = websocket.headers.get(LEGACY_AUTH_TOKEN_HEADER)
        if legacy_header_token:
            return legacy_header_token.strip()
        auth_header = websocket.headers.get("authorization")
        if auth_header:
            parts = auth_header.split(" ", 1)
            if len(parts) == 2 and parts[0].lower() == "bearer":
                return parts[1].strip()
        return None

    async def _heartbeat_loop(
        self,
        websocket: WebSocket,
        *,
        interval_seconds: float,
        started_monotonic: float,
    ) -> None:
        seq = 0
        while True:
            seq += 1
            envelope = WsEnvelope(
                type="heartbeat",
                channel=WS_CHANNEL_HEARTBEAT,
                ts=utc_now_ms(),
                payload=WsHeartbeatPayload(
                    seq=seq,
                    uptime_seconds=round(max(0.0, time.monotonic() - started_monotonic), 3),
                ).model_dump(),
            )
            await websocket.send_json(envelope.model_dump())
            await asyncio.sleep(interval_seconds)

    async def _dispatch_raw(self, websocket: WebSocket, raw_text: str) -> None:
        try:
            message = WsEnvelope.model_validate_json(raw_text)
        except ValidationError as exc:
            err = WsEnvelope(
                type="error",
                channel="system.error",
                ts=utc_now_ms(),
                payload={
                    "code": "INVALID_WS_MESSAGE",
                    "message": "Message does not match WsEnvelope schema.",
                    "details": {"errors": exc.errors()},
                },
            )
            await websocket.send_json(err.model_dump())
            return

        if message.channel == WS_CHANNEL_HEARTBEAT and message.type == "ping":
            pong = WsEnvelope(
                type="pong",
                channel=WS_CHANNEL_HEARTBEAT,
                ts=utc_now_ms(),
                payload=WsPongPayload(client_ts=message.ts).model_dump(),
            )
            await websocket.send_json(pong.model_dump())
            return

        if message.channel == WS_CHANNEL_ECHO:
            echo = WsEnvelope(
                type="echo",
                channel=WS_CHANNEL_ECHO,
                ts=utc_now_ms(),
                payload=WsEchoPayload(
                    echo=message.payload,
                    received_ts=message.ts,
                ).model_dump(),
            )
            await websocket.send_json(echo.model_dump())
            return

        # Placeholder routing hook for future phases:
        # - replay.*       (Phase 3)
        # - trade.*        (Phase 4 / Phase 6)
        # - alert.*        (Phase 9)
        # - market.live.*  (Phase 13)
        unknown = WsEnvelope(
            type="error",
            channel=message.channel,
            ts=utc_now_ms(),
            payload={
                "code": "UNSUPPORTED_CHANNEL",
                "message": f"Channel {message.channel!r} is not implemented in Phase 0.",
            },
        )
        await websocket.send_json(unknown.model_dump())


@router.websocket(WS_PATH)
async def websocket_endpoint(websocket: WebSocket) -> None:
    """Authenticated WebSocket entrypoint at `/ws`."""
    hub = cast(WebSocketHub, websocket.app.state.ws_hub)
    settings = websocket.app.state.settings
    started_monotonic = cast(float, websocket.app.state.started_monotonic)
    await hub.handle_connection(
        websocket,
        expected_token=settings.auth_token,
        heartbeat_interval_seconds=settings.ws_heartbeat_interval_seconds,
        started_monotonic=started_monotonic,
    )
