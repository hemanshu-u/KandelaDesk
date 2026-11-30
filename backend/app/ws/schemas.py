"""Canonical WebSocket message envelope and Phase 0 payload schemas."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from app.core.timeframes import utc_now_ms


class WsEnvelope(BaseModel):
    """Standard WebSocket message envelope used across every Trading Astra feature."""

    type: str = Field(min_length=1)
    channel: str = Field(min_length=1)
    ts: int = Field(default_factory=utc_now_ms)
    payload: dict[str, Any] = Field(default_factory=dict)


class WsHeartbeatPayload(BaseModel):
    """Payload emitted on `system.heartbeat`."""

    seq: int
    uptime_seconds: float


class WsPongPayload(BaseModel):
    """Payload returned in response to a client `ping` on `system.heartbeat`."""

    client_ts: int | None = None


class WsEchoPayload(BaseModel):
    """Payload echoed on `system.echo` to verify bidirectional messaging."""

    echo: dict[str, Any]
    received_ts: int


class WsDataImportProgressPayload(BaseModel):
    """Payload streamed on `data.import.progress`."""

    job_id: str
    file_index: int
    total_files: int
    file_name: str
    symbol: str
    stage: str
    progress: float
    rows_processed: int = 0
