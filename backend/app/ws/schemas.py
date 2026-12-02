"""Canonical WebSocket message envelope and Phase 0 payload schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from app.alerts.schemas import (
    AlertEventSchema,
    WsAlertStatePayload,
    WsAlertTriggeredPayload,
)
from app.candles.models import Candle
from app.core.timeframes import Timeframe, utc_now_ms
from app.indicators.schemas import IndicatorTickPoint
from app.replay.models import ReplayEvent, ReplayState, RevealedBar
from app.sessions.schemas import (
    WsSessionEndOfRangePayload,
    WsSessionFinishedPayload,
    WsSessionStatePayload,
)
from app.trading.schemas import (
    AccountStateSchema,
    OrderSchema,
    PositionSchema,
    TradingEventItem,
    TradingStateResponse,
)

__all__ = [
    "WsAlertStatePayload",
    "WsAlertTriggeredPayload",
    "WsDataImportProgressPayload",
    "WsEchoPayload",
    "WsEnvelope",
    "WsHeartbeatPayload",
    "WsPongPayload",
    "WsReplayEventPayload",
    "WsReplayStatePayload",
    "WsReplayTickPayload",
    "WsSessionEndOfRangePayload",
    "WsSessionFinishedPayload",
    "WsSessionStatePayload",
    "WsTradingEventPayload",
    "WsTradingProgressPayload",
    "WsTradingRewoundPayload",
    "WsTradingStatePayload",
    "WsTradingUpdatePayload",
]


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


class WsReplayStatePayload(BaseModel):
    """Payload streamed on `replay.state` whenever replay status/settings change."""

    seq: int
    state: ReplayState
    tail_candle: Candle | None = None
    available_timeframes: list[Timeframe] = Field(default_factory=list)


class WsReplayTickPayload(BaseModel):
    """Batched bar frame streamed on `replay.tick` (`<= 30 Hz` max rate)."""

    seq: int
    state: ReplayState
    revealed_bars: list[RevealedBar] = Field(default_factory=list)
    tail_candle: Candle | None = None
    available_timeframes: list[Timeframe] = Field(default_factory=list)
    indicator_updates: list[IndicatorTickPoint] = Field(default_factory=list)
    alert_events: list[AlertEventSchema] = Field(default_factory=list)


class WsReplayEventPayload(BaseModel):
    """Structured notice streamed on `replay.event` (gap, resolution change, end, data_changed)."""

    seq: int
    replay_id: str
    event: ReplayEvent


class WsTradingStatePayload(BaseModel):
    """Payload streamed on `trading.state` on attach/reset/command/rewind/fault/stale."""

    state: TradingStateResponse


class WsTradingUpdatePayload(BaseModel):
    """Coalesced bar-tick trading snapshot on `trading.update` with matching replay `seq`."""

    runtime_id: str
    replay_id: str
    symbol: str
    seq: int
    runtime_seq: int
    status: str
    cursor_utc: datetime
    bar_close_utc: datetime
    account: AccountStateSchema
    quote_bid: str | None = None
    quote_ask: str | None = None
    quote_spread_price: str | None = None
    quote_spread_pips: str | None = None
    open_positions: list[PositionSchema] = Field(default_factory=list)
    pending_orders: list[OrderSchema] = Field(default_factory=list)
    events: list[TradingEventItem] = Field(default_factory=list)


class WsTradingEventPayload(BaseModel):
    """Individual important trading event streamed losslessly on `trading.event`."""

    replay_id: str
    event: TradingEventItem


class WsTradingRewoundPayload(BaseModel):
    """Rewind notification streamed on `trading.rewound` after Option A timeline jump."""

    replay_id: str
    from_cursor_utc: datetime
    to_cursor_utc: datetime
    to_bar_close_utc: datetime
    restored_checkpoint_cursor_utc: datetime
    replayed_bars: int
    replayed_commands: int
    discarded_commands: int
    seq: int
    state: TradingStateResponse


class WsTradingProgressPayload(BaseModel):
    """Progress notification streamed on `trading.progress` during long forward jumps."""

    replay_id: str
    runtime_id: str
    processed_bars: int
    total_estimate: int
    percent: int
    cursor_utc: datetime
