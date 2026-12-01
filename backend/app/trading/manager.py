"""Lifecycle manager for active replay-bound TradingRuntime sessions."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from app.core.errors import NotFoundError
from app.engine import AccountConfig
from app.instruments.models import Instrument
from app.replay import ReplayManager
from app.trading.models import RewindSummary, RuntimeStatus, TradingProgressUpdate
from app.trading.runtime import (
    DEFAULT_CHECKPOINT_BAR_INTERVAL,
    DEFAULT_CHECKPOINT_CMD_INTERVAL,
    EventNotifyCallback,
    ProgressNotifyCallback,
    RewoundNotifyCallback,
    StateNotifyCallback,
    TradingRuntime,
    UpdateNotifyCallback,
)


class TradingManager:
    """Manages attached TradingRuntime instances mapped by replay_id."""

    def __init__(
        self,
        *,
        replay_manager: ReplayManager,
        instrument_getter: Callable[[str], Instrument | None],
        on_state: StateNotifyCallback | None = None,
        on_update: UpdateNotifyCallback | None = None,
        on_event: EventNotifyCallback | None = None,
        on_rewound: RewoundNotifyCallback | None = None,
        on_progress: ProgressNotifyCallback | None = None,
    ) -> None:
        self._replay_manager = replay_manager
        self._instrument_getter = instrument_getter
        self._on_state = on_state
        self._on_update = on_update
        self._on_event = on_event
        self._on_rewound = on_rewound
        self._on_progress = on_progress
        self._runtimes: dict[str, TradingRuntime] = {}

    def attach_restored(
        self,
        *,
        replay_id: str,
        runtime_payload: dict[str, Any],
        read_only: bool = False,
    ) -> TradingRuntime:
        """Rehydrate a persisted TradingRuntime onto an existing active ReplayEngine."""
        replay_engine = self._replay_manager.get_session(replay_id)
        existing = self._runtimes.pop(replay_id, None)
        if existing is not None:
            replay_engine.set_runtime_hook(None)
        rt = TradingRuntime.from_dict(
            runtime_payload,
            replay_engine=replay_engine,
            on_state=self._handle_state,
            on_update=self._on_update,
            on_event=self._on_event,
            on_rewound=self._on_rewound,
            on_progress=self._on_progress,
        )
        rt.set_read_only(read_only)
        if read_only:
            replay_engine.set_runtime_hook(None)
        self._runtimes[replay_id] = rt
        return rt

    def set_callbacks(
        self,
        *,
        on_state: StateNotifyCallback | None = None,
        on_update: UpdateNotifyCallback | None = None,
        on_event: EventNotifyCallback | None = None,
        on_rewound: RewoundNotifyCallback | None = None,
        on_progress: ProgressNotifyCallback | None = None,
    ) -> None:
        """Bind or replace broadcaster callbacks dynamically after app wiring."""
        self._on_state = on_state
        self._on_update = on_update
        self._on_event = on_event
        self._on_rewound = on_rewound
        self._on_progress = on_progress
        for rt in self._runtimes.values():
            rt._on_state = self._handle_state
            rt._on_update = on_update
            rt._on_event = on_event
            rt._on_rewound = on_rewound
            rt._on_progress = on_progress

    async def _handle_state(self, state_payload: dict[str, Any]) -> None:
        if state_payload.get("status") == RuntimeStatus.DETACHED.value:
            rid = str(state_payload.get("replay_id", ""))
            self._runtimes.pop(rid, None)
        if self._on_state is not None:
            res: Awaitable[None] | None = self._on_state(state_payload)
            if res is not None:
                await res

    def _get_instrument_or_raise(self, symbol: str) -> Instrument:
        norm = symbol.strip().upper()
        inst = self._instrument_getter(norm)
        if inst is None:
            raise NotFoundError(
                f"Instrument {norm!r} not found in registry.",
                details={"symbol": norm},
            )
        return inst

    async def attach(
        self,
        *,
        replay_id: str,
        account_config: AccountConfig,
        checkpoint_bar_interval: int = DEFAULT_CHECKPOINT_BAR_INTERVAL,
        checkpoint_cmd_interval: int = DEFAULT_CHECKPOINT_CMD_INTERVAL,
    ) -> TradingRuntime:
        """Attach a new TradingRuntime onto an active ReplayEngine."""
        replay_engine = self._replay_manager.get_session(replay_id)
        existing = self._runtimes.pop(replay_id, None)
        if existing is not None:
            await existing.detach()

        r_state = replay_engine.snapshot()
        inst = self._get_instrument_or_raise(r_state.symbol)
        runtime = TradingRuntime.attach(
            replay_engine=replay_engine,
            account_config=account_config,
            instruments=[inst],
            checkpoint_bar_interval=checkpoint_bar_interval,
            checkpoint_cmd_interval=checkpoint_cmd_interval,
            on_state=self._handle_state,
            on_update=self._on_update,
            on_event=self._on_event,
            on_rewound=self._on_rewound,
            on_progress=self._on_progress,
        )
        self._runtimes[replay_id] = runtime
        await self._handle_state(runtime.build_state_payload(replay_seq=r_state.seq))
        return runtime

    def get_runtime(self, replay_id: str) -> TradingRuntime:
        """Return attached TradingRuntime for replay_id, or raise NotFoundError."""
        rt = self._runtimes.get(replay_id)
        if rt is None or rt.status == RuntimeStatus.DETACHED:
            self._runtimes.pop(replay_id, None)
            raise NotFoundError(
                f"Trading runtime not attached for replay session {replay_id!r}.",
                details={"replay_id": replay_id},
            )
        return rt

    def get_optional_runtime(self, replay_id: str) -> TradingRuntime | None:
        """Return active TradingRuntime for replay_id if attached, else None."""
        rt = self._runtimes.get(replay_id)
        if rt is None or rt.status == RuntimeStatus.DETACHED:
            return None
        return rt

    def resolve_replay_id(self, replay_id: str | None = None) -> str:
        """Resolve an explicit replay_id or single attached trading session."""
        if replay_id:
            return replay_id.strip()
        active_ids = [
            rid
            for rid, rt in self._runtimes.items()
            if rt.status != RuntimeStatus.DETACHED
        ]
        if len(active_ids) == 1:
            return active_ids[0]
        if not active_ids:
            raise NotFoundError("No active trading runtime is currently attached.")
        raise NotFoundError(
            "Multiple trading runtimes are active; supply explicit replay_id.",
            details={"active_replay_ids": active_ids},
        )

    async def detach(self, replay_id: str) -> dict[str, Any]:
        """Detach and remove the runtime bound to replay_id."""
        rt = self.get_runtime(replay_id)
        payload = await rt.detach()
        self._runtimes.pop(replay_id, None)
        return payload

    async def shutdown(self) -> None:
        """Cleanly detach all active trading runtimes during backend shutdown."""
        for rid in list(self._runtimes.keys()):
            rt = self._runtimes.pop(rid, None)
            if rt is not None and rt.status != RuntimeStatus.DETACHED:
                await rt.detach()


__all__ = [
    "RewindSummary",
    "TradingManager",
    "TradingProgressUpdate",
    "TradingRuntime",
]
