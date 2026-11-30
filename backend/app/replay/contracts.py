"""ReplayClock contract for Phase 3 bar-by-bar replay."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Protocol, runtime_checkable

from pydantic import BaseModel, Field


class ReplayStatus(StrEnum):
    """Playback lifecycle states of the simulation clock."""

    STOPPED = "stopped"
    PLAYING = "playing"
    PAUSED = "paused"


class ReplayClockState(BaseModel):
    """Snapshot of the simulation replay clock in UTC."""

    session_id: str
    symbol: str
    current_time_utc: datetime
    status: ReplayStatus = ReplayStatus.STOPPED
    speed_multiplier: float = Field(default=1.0, gt=0.0)


@runtime_checkable
class ReplayClock(Protocol):
    """Deterministic simulation clock advancing market time in UTC (Phase 3)."""

    def state(self) -> ReplayClockState:
        """Return the current immutable clock snapshot."""
        ...

    async def play(self) -> ReplayClockState:
        """Start or resume automated bar advancement."""
        ...

    async def pause(self) -> ReplayClockState:
        """Pause automated advancement without losing the current cursor."""
        ...

    async def step_forward(self, steps: int = 1) -> ReplayClockState:
        """Advance the clock deterministically by `steps` base bars."""
        ...

    async def seek(self, target_utc: datetime) -> ReplayClockState:
        """Move the replay cursor to `target_utc`."""
        ...
