"""Pydantic models for headless ReplayEngine state, bars, gaps, events, and persistence."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.timeframes import Timeframe, ensure_utc
from app.providers.models import Bar
from app.replay.contracts import GapKind, ReplayStatus, SpeedMode, StepUnit

REPLAY_SPEED_PRESETS: tuple[float, ...] = (
    1.0,
    2.0,
    5.0,
    10.0,
    30.0,
    60.0,
    120.0,
    300.0,
)
MAX_WS_TICK_HZ: float = 30.0


class RevealedBar(BaseModel):
    """Single native bar revealed by replay alongside its true resolution and close UTC."""

    bar: Bar
    native_resolution: Timeframe
    close_utc: datetime

    @field_validator("close_utc")
    @classmethod
    def _require_close_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)


class GapEncountered(BaseModel):
    """Metadata describing a weekend, holiday, or missing-data gap crossed in replay."""

    kind: GapKind
    from_utc: datetime
    to_utc: datetime
    duration_seconds: int = Field(ge=0)
    reason: str

    @field_validator("from_utc", "to_utc")
    @classmethod
    def _require_bounds_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)


class ResolutionTransition(BaseModel):
    """Notice emitted when replay crosses into a different native resolution segment."""

    from_resolution: Timeframe
    to_resolution: Timeframe
    at_utc: datetime
    step_mode: StepUnit

    @field_validator("at_utc")
    @classmethod
    def _require_at_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)


class SnapNotice(BaseModel):
    """Notice describing why a requested start/seek timestamp snapped to a valid bar."""

    requested_utc: datetime
    snapped_utc: datetime
    reason: str

    @field_validator("requested_utc", "snapped_utc")
    @classmethod
    def _require_snap_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)


class ReplayEvent(BaseModel):
    """Structured event emitted on transitions, gaps, end-of-data, or data changes."""

    event_type: Literal[
        "resolution_changed",
        "gap_skipped",
        "data_changed",
        "ended",
        "checkpoint_blocked",
    ]
    message: str
    seq: int = Field(ge=0)
    at_utc: datetime
    details: dict[str, Any] = Field(default_factory=dict)

    @field_validator("at_utc")
    @classmethod
    def _require_event_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)


class ReplayState(BaseModel):
    """Serializable authoritative replay session state stored server-side."""

    replay_id: str
    symbol: str
    cursor_utc: datetime
    replay_time_utc: datetime
    native_resolution_at_cursor: Timeframe
    status: ReplayStatus
    speed: float = Field(default=1.0, gt=0.0)
    speed_mode: SpeedMode = SpeedMode.BARS_PER_SEC
    step_unit: StepUnit = StepUnit.NATIVE
    viewed_timeframe: Timeframe = Timeframe.M1
    data_version: int = Field(default=1, ge=1)
    seq: int = Field(default=0, ge=0)
    range_start_utc: datetime
    range_end_utc: datetime
    range_end_close_utc: datetime
    last_bar: RevealedBar | None = None
    last_gap: GapEncountered | None = None
    last_resolution_change: ResolutionTransition | None = None
    snap_notice: SnapNotice | None = None
    checkpoint_snapshot: dict[str, Any] | None = None

    @field_validator(
        "cursor_utc",
        "replay_time_utc",
        "range_start_utc",
        "range_end_utc",
        "range_end_close_utc",
    )
    @classmethod
    def _require_timestamps_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)

    def to_dict(self) -> dict[str, Any]:
        """Serialize replay state into a JSON-safe dictionary for persistence/testing."""
        return self.model_dump(mode="json")

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> ReplayState:
        """Restore a ReplayState instance from a serialized dictionary."""
        return cls.model_validate(payload)


class ReplayStepResult(BaseModel):
    """Outcome of a single step, seek, or next-day jump command."""

    state: ReplayState
    revealed_bars: list[RevealedBar] = Field(default_factory=list)
    events: list[ReplayEvent] = Field(default_factory=list)


class ReplayLastPosition(BaseModel):
    """Persisted last replay cursor per symbol stored in SQLite."""

    symbol: str
    cursor_utc: datetime
    replay_time_utc: datetime
    viewed_timeframe: Timeframe
    native_resolution: Timeframe
    speed: float = Field(default=1.0, gt=0.0)
    speed_mode: SpeedMode = SpeedMode.BARS_PER_SEC
    step_unit: StepUnit = StepUnit.NATIVE
    data_version: int = Field(default=1, ge=1)
    updated_at_utc: datetime

    @field_validator("cursor_utc", "replay_time_utc", "updated_at_utc")
    @classmethod
    def _require_pos_utc(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)
