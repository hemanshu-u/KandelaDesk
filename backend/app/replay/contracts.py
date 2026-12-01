"""Headless ReplayEngine & Phase 4 Checkpoint contracts."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from enum import StrEnum
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

if TYPE_CHECKING:
    from app.replay.models import ReplayState, RevealedBar
    from app.replay.window_store import BarPos, ReplayWindowStore

from pydantic import BaseModel, Field


class ReplayStatus(StrEnum):
    """Playback lifecycle states of the simulation replay engine."""

    IDLE = "idle"
    PLAYING = "playing"
    PAUSED = "paused"
    ENDED = "ended"


class StepUnit(StrEnum):
    """Granularity used when advancing/rewinding replay with step actions."""

    NATIVE = "native"
    TIMEFRAME = "timeframe"


class SpeedMode(StrEnum):
    """How playback speed is interpreted during continuous playback."""

    BARS_PER_SEC = "bars_per_sec"
    TIMEFRAME_PER_SEC = "timeframe_per_sec"


class GapKind(StrEnum):
    """Classification for market or data gaps crossed during replay."""

    WEEKEND = "weekend"
    HOLIDAY = "holiday"
    DATA_GAP = "data_gap"


class ReplayClockState(BaseModel):
    """Minimal clock snapshot schema exported cleanly to TypeScript contracts."""

    session_id: str
    symbol: str
    current_time_utc: datetime
    status: ReplayStatus = ReplayStatus.IDLE
    speed_multiplier: float = Field(default=1.0, gt=0.0)


@runtime_checkable
class ReplayClock(Protocol):
    """Abstract interface implemented by ReplayEngine for Phase 3/4 coordination."""

    def state(self) -> ReplayClockState:
        """Return the current simulation clock state."""
        ...

    async def play(self) -> Any:
        """Start or resume bar-by-bar playback."""
        ...

    async def pause(self) -> Any:
        """Pause playback at the current cursor."""
        ...

    async def step_forward(self, steps: int = 1) -> Any:
        """Advance playback by `steps` units."""
        ...

    async def seek(self, target_utc: datetime) -> Any:
        """Jump cursor deterministically to `target_utc` (snapping if needed)."""
        ...


@runtime_checkable
class CheckpointProvider(Protocol):
    """Hook allowing future Phase 4 trading state to snapshot & guard rewinds."""

    def has_open_orders_or_positions(self, replay_id: str) -> bool:
        """Return True when active trades prevent backward timeline jumps."""
        ...

    def create_snapshot(self, replay_id: str, replay_time_utc: datetime) -> dict[str, Any]:
        """Return serializable trading state checkpoint for persistence."""
        ...

    def restore_snapshot(self, replay_id: str, snapshot: dict[str, Any]) -> None:
        """Restore a previously captured trading state checkpoint."""
        ...


class NoopCheckpointProvider:
    """Default Phase 3 CheckpointProvider stub (no open trades before Phase 4)."""

    def has_open_orders_or_positions(self, replay_id: str) -> bool:
        """Always return False in Phase 3 before trading exists."""
        _ = replay_id
        return False

    def create_snapshot(self, replay_id: str, replay_time_utc: datetime) -> dict[str, Any]:
        """Return an empty versioned checkpoint payload."""
        return {
            "replay_id": replay_id,
            "replay_time_utc": replay_time_utc.isoformat().replace("+00:00", "Z"),
            "phase": 3,
        }

    def restore_snapshot(self, replay_id: str, snapshot: dict[str, Any]) -> None:
        """No-op restore until Phase 4 attaches account/order state."""
        _ = (replay_id, snapshot)


@runtime_checkable
class ReplayRuntimeHook(Protocol):
    """Hook binding an attached TradingRuntime atomically into ReplayEngine ticks & rewinds."""

    def ensure_can_advance(self) -> None:
        """Raise ConflictError when attached runtime blocks forward bar progression."""
        ...

    def on_bars_revealed(
        self,
        bars: Sequence[RevealedBar],
        *,
        seq: int,
        replay_state: ReplayState,
    ) -> None:
        """Feed revealed bars sequentially into the trading engine before tick broadcast."""
        ...

    async def on_forward_seek_chunk(
        self,
        bars: Sequence[RevealedBar],
        *,
        processed_count: int,
        total_estimate: int,
        replay_id: str,
    ) -> None:
        """Process an intermediate chunk during forward seek / next-day jump with progress."""
        ...

    async def on_forward_jump_complete(
        self,
        *,
        seq: int,
        replay_state: ReplayState,
        processed_bars: int,
    ) -> None:
        """Finalize state and emit update after forward jump completes."""
        ...

    async def on_rewind(
        self,
        *,
        target_pos: BarPos,
        target_bar: RevealedBar,
        store: ReplayWindowStore,
        seq: int,
        replay_state: ReplayState,
    ) -> None:
        """Rewind the attached trading runtime state deterministically to `target_bar`."""
        ...

    async def on_data_changed(
        self,
        *,
        new_data_version: int,
        replay_state: ReplayState,
    ) -> None:
        """Notify attached runtime that market data changed (transitioning to stale)."""
        ...

    async def on_playback_error(
        self,
        exc: Exception,
        replay_state: ReplayState,
    ) -> None:
        """Handle unexpected internal engine errors by faulting runtime cleanly."""
        ...

    async def on_replay_stopped(self, replay_id: str) -> None:
        """Notify bound coordinator when the replay session stops or shuts down."""
        ...
