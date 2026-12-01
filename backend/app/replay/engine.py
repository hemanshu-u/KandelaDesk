"""Headless ReplayEngine and ReplayManager with drift-corrected async clock."""

from __future__ import annotations

import asyncio
import contextlib
import time
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

from app.candles.alignment import RESOLUTION_RANK, get_bucket_bounds
from app.core.anchors import DailyCandleAnchor
from app.core.errors import BadRequestError, ConflictError, NotFoundError, SessionReadOnlyError
from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc, parse_iso_utc
from app.instruments.models import Instrument
from app.providers.base import DataProvider
from app.replay.contracts import (
    CheckpointProvider,
    GapKind,
    NoopCheckpointProvider,
    ReplayClockState,
    ReplayRuntimeHook,
    ReplayStatus,
    SpeedMode,
    StepUnit,
)
from app.replay.models import (
    MAX_WS_TICK_HZ,
    REPLAY_SPEED_PRESETS,
    GapEncountered,
    ReplayEvent,
    ReplayLastPosition,
    ReplayState,
    ReplayStepResult,
    ResolutionTransition,
    RevealedBar,
)
from app.replay.repository import ReplayPositionRepository
from app.replay.window_store import BarPos, ReplayWindowStore
from app.validation.gaps import classify_gap
from app.validation.models import IssueType

StateCallback = Callable[[ReplayState], Awaitable[None] | None]
TickCallback = Callable[[ReplayStepResult], Awaitable[None] | None]
EventCallback = Callable[[str, ReplayEvent], Awaitable[None] | None]


async def _maybe_await(result: Awaitable[None] | None) -> None:
    if result is not None:
        await result


def _classify_crossed_gap(
    prev_close_utc: datetime,
    next_open_utc: datetime,
    *,
    instrument: Instrument | None,
) -> GapEncountered | None:
    """Classify any positive gap `[prev_close_utc, next_open_utc)` between bars."""
    if next_open_utc <= prev_close_utc:
        return None
    duration_seconds = int((next_open_utc - prev_close_utc).total_seconds())
    if instrument is not None:
        issue_type, reason = classify_gap(prev_close_utc, next_open_utc, instrument=instrument)
        if issue_type == IssueType.GAP_EXPECTED_WEEKEND:
            kind = GapKind.WEEKEND
        elif issue_type == IssueType.GAP_EXPECTED_HOLIDAY:
            kind = GapKind.HOLIDAY
        else:
            kind = GapKind.DATA_GAP
        return GapEncountered(
            kind=kind,
            from_utc=prev_close_utc,
            to_utc=next_open_utc,
            duration_seconds=duration_seconds,
            reason=reason,
        )

    # Fallback when called headlessly without an InstrumentRegistry record.
    if duration_seconds >= 24 * 3600 and (
        prev_close_utc.weekday() in (4, 5, 6) or next_open_utc.weekday() in (5, 6, 0)
    ):
        kind = GapKind.WEEKEND
        reason = "Weekend market closure skipped."
    else:
        kind = GapKind.DATA_GAP
        reason = f"Missing bars skipped ({duration_seconds}s gap)."
    return GapEncountered(
        kind=kind,
        from_utc=prev_close_utc,
        to_utc=next_open_utc,
        duration_seconds=duration_seconds,
        reason=reason,
    )


class ReplayEngine:
    """Deterministic headless bar-by-bar simulation engine for one instrument."""

    def __init__(
        self,
        store: ReplayWindowStore,
        *,
        replay_id: str | None = None,
        initial_pos: BarPos,
        initial_bar: RevealedBar,
        viewed_timeframe: Timeframe = Timeframe.M1,
        speed: float = 1.0,
        speed_mode: SpeedMode = SpeedMode.BARS_PER_SEC,
        step_unit: StepUnit = StepUnit.NATIVE,
        data_version: int = 1,
        status: ReplayStatus = ReplayStatus.PAUSED,
        seq: int = 0,
        instrument: Instrument | None = None,
        checkpoint_provider: CheckpointProvider | None = None,
        data_version_getter: Callable[[], int] | None = None,
        monotonic_clock: Callable[[], float] | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        on_state: StateCallback | None = None,
        on_tick: TickCallback | None = None,
        on_event: EventCallback | None = None,
        bounded_range: bool = False,
        session_read_only: bool = False,
    ) -> None:
        self._store = store
        self._bounded_range = bounded_range
        self._session_read_only = session_read_only
        self._pos = initial_pos
        self._current_bar = initial_bar
        self._instrument = instrument
        self._checkpoint_provider: CheckpointProvider = (
            checkpoint_provider or NoopCheckpointProvider()
        )
        self._data_version_getter = data_version_getter
        self._clock = monotonic_clock or time.monotonic
        self._sleep = sleep_fn or asyncio.sleep
        self._on_state = on_state
        self._on_tick = on_tick
        self._on_event = on_event

        effective_tf = self._normalize_viewed_timeframe(
            viewed_timeframe, initial_bar.native_resolution
        )
        self._state = ReplayState(
            replay_id=replay_id or f"rpl_{uuid.uuid4().hex[:12]}",
            symbol=store.symbol,
            cursor_utc=initial_bar.bar.time_utc,
            replay_time_utc=initial_bar.close_utc,
            native_resolution_at_cursor=initial_bar.native_resolution,
            status=status,
            speed=speed,
            speed_mode=speed_mode,
            step_unit=step_unit,
            viewed_timeframe=effective_tf,
            data_version=max(1, data_version),
            seq=max(0, seq),
            range_start_utc=store.first_bar.bar.time_utc,
            range_end_utc=store.last_bar.bar.time_utc,
            range_end_close_utc=store.last_bar.close_utc,
            last_bar=initial_bar,
            checkpoint_snapshot=self._checkpoint_provider.create_snapshot(
                replay_id or "pending", initial_bar.close_utc
            ),
        )
        self._state.checkpoint_snapshot = self._checkpoint_provider.create_snapshot(
            self._state.replay_id, self._state.replay_time_utc
        )
        self._lock = asyncio.Lock()
        self._play_task: asyncio.Task[None] | None = None
        self._runtime_hook: ReplayRuntimeHook | None = None

    @property
    def exclusive_lock(self) -> asyncio.Lock:
        """Single exclusive lock serializing replay ticks with attached trading commands."""
        return self._lock

    @property
    def runtime_hook(self) -> ReplayRuntimeHook | None:
        """Attached TradingRuntime hook, if any."""
        return self._runtime_hook

    def set_runtime_hook(self, hook: ReplayRuntimeHook | None) -> None:
        """Attach or detach an atomic trading runtime hook."""
        self._runtime_hook = hook

    @classmethod
    async def create(
        cls,
        provider: DataProvider,
        symbol: str,
        *,
        start_utc: datetime | None = None,
        viewed_timeframe: Timeframe = Timeframe.M1,
        speed: float = 1.0,
        speed_mode: SpeedMode = SpeedMode.BARS_PER_SEC,
        step_unit: StepUnit = StepUnit.NATIVE,
        anchor: DailyCandleAnchor | None = None,
        data_version: int = 1,
        instrument: Instrument | None = None,
        checkpoint_provider: CheckpointProvider | None = None,
        data_version_getter: Callable[[], int] | None = None,
        monotonic_clock: Callable[[], float] | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        on_state: StateCallback | None = None,
        on_tick: TickCallback | None = None,
        on_event: EventCallback | None = None,
        replay_id: str | None = None,
        min_time_utc: datetime | None = None,
        max_time_utc: datetime | None = None,
        bounded_range: bool = False,
        session_read_only: bool = False,
        max_chunks: int = 6,
        max_bars: int = 65_000,
    ) -> ReplayEngine:
        """Initialize a `ReplayWindowStore` and construct a ready-to-step `ReplayEngine`."""
        _validate_speed(speed, speed_mode)
        store = ReplayWindowStore(
            provider,
            symbol,
            anchor=anchor,
            min_time_utc=min_time_utc,
            max_time_utc=max_time_utc,
            max_chunks=max_chunks,
            max_bars=max_bars,
        )
        await store.initialize()
        if start_utc is None:
            pos, bar, snap_notice = store.first_pos, store.first_bar, None
        else:
            pos, bar, snap_notice = await store.snap_to_bar(
                ensure_utc(start_utc, assume_utc_if_naive=False)
            )
        engine = cls(
            store,
            replay_id=replay_id,
            initial_pos=pos,
            initial_bar=bar,
            viewed_timeframe=viewed_timeframe,
            speed=speed,
            speed_mode=speed_mode,
            step_unit=step_unit,
            data_version=data_version,
            instrument=instrument,
            checkpoint_provider=checkpoint_provider,
            data_version_getter=data_version_getter,
            monotonic_clock=monotonic_clock,
            sleep_fn=sleep_fn,
            on_state=on_state,
            on_tick=on_tick,
            on_event=on_event,
            bounded_range=bounded_range,
            session_read_only=session_read_only,
        )
        engine._state.snap_notice = snap_notice
        return engine

    @property
    def bounded_range(self) -> bool:
        """True when replay range boundaries are strictly enforced for a session."""
        return self._bounded_range

    @property
    def session_read_only(self) -> bool:
        """True when replay belongs to an ended read-only inspection session."""
        return self._session_read_only

    def set_session_read_only(self, read_only: bool) -> None:
        """Freeze mutating replay playback/steps while keeping inspection scrubbing open."""
        self._session_read_only = read_only

    @property
    def store(self) -> ReplayWindowStore:
        """Expose underlying bounded window store for inspection and testing."""
        return self._store

    @property
    def current_pos(self) -> BarPos:
        """Expose exact internal chunk/bar position for aligned tail aggregation."""
        return self._pos

    def available_timeframes(self) -> list[Timeframe]:
        """Return chart timeframes eligible at the current replay cursor."""
        return self._store.available_timeframes_at(self._state.cursor_utc)

    def state(self) -> ReplayClockState:
        """Implement `ReplayClock.state()` for compatibility with shared contracts."""
        return ReplayClockState(
            session_id=self._state.replay_id,
            symbol=self._state.symbol,
            current_time_utc=self._state.replay_time_utc,
            status=self._state.status,
            speed_multiplier=self._state.speed,
        )

    def snapshot(self) -> ReplayState:
        """Return a shallow defensive copy of the authoritative `ReplayState`."""
        return self._state.model_copy(deep=True)

    def to_dict(self) -> dict[str, Any]:
        """Serialize current engine state and optional session bounds into JSON."""
        data = self._state.to_dict()
        data["_session_bounds"] = {
            "bounded_range": self._bounded_range,
            "min_time_utc": (
                format_iso_utc(self._store.min_time_utc)
                if self._store.min_time_utc is not None
                else None
            ),
            "max_time_utc": (
                format_iso_utc(self._store.max_time_utc)
                if self._store.max_time_utc is not None
                else None
            ),
        }
        return data

    @classmethod
    async def from_dict(
        cls,
        payload: dict[str, Any],
        provider: DataProvider,
        *,
        anchor: DailyCandleAnchor | None = None,
        instrument: Instrument | None = None,
        checkpoint_provider: CheckpointProvider | None = None,
        data_version_getter: Callable[[], int] | None = None,
        monotonic_clock: Callable[[], float] | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        on_state: StateCallback | None = None,
        on_tick: TickCallback | None = None,
        on_event: EventCallback | None = None,
        session_read_only: bool = False,
        min_time_override: datetime | None = None,
        max_time_override: datetime | None = None,
    ) -> ReplayEngine:
        """Rehydrate a `ReplayEngine` cleanly from a serialized state payload."""
        bounds = payload.get("_session_bounds")
        bounded_range = False
        min_t = min_time_override
        max_t = max_time_override
        if isinstance(bounds, dict):
            bounded_range = bool(bounds.get("bounded_range", False))
            if min_t is None and bounds.get("min_time_utc"):
                min_t = parse_iso_utc(str(bounds["min_time_utc"]))
            if max_t is None and bounds.get("max_time_utc"):
                max_t = parse_iso_utc(str(bounds["max_time_utc"]))
        saved = ReplayState.from_dict(payload)
        store = ReplayWindowStore(
            provider,
            saved.symbol,
            anchor=anchor,
            min_time_utc=min_t,
            max_time_utc=max_t,
        )
        await store.initialize()
        pos, bar, snap = await store.snap_to_bar(saved.cursor_utc)
        restored_status = (
            ReplayStatus.PAUSED if saved.status == ReplayStatus.PLAYING else saved.status
        )
        engine = cls(
            store,
            replay_id=saved.replay_id,
            initial_pos=pos,
            initial_bar=bar,
            viewed_timeframe=saved.viewed_timeframe,
            speed=saved.speed,
            speed_mode=saved.speed_mode,
            step_unit=saved.step_unit,
            data_version=saved.data_version,
            status=restored_status,
            seq=saved.seq,
            instrument=instrument,
            checkpoint_provider=checkpoint_provider,
            data_version_getter=data_version_getter,
            monotonic_clock=monotonic_clock,
            sleep_fn=sleep_fn,
            on_state=on_state,
            on_tick=on_tick,
            on_event=on_event,
            bounded_range=bounded_range,
            session_read_only=session_read_only,
        )
        engine._state.snap_notice = snap or saved.snap_notice
        engine._state.last_gap = saved.last_gap
        engine._state.last_resolution_change = saved.last_resolution_change
        if saved.checkpoint_snapshot is not None:
            engine._checkpoint_provider.restore_snapshot(saved.replay_id, saved.checkpoint_snapshot)
            engine._state.checkpoint_snapshot = saved.checkpoint_snapshot
        return engine

    @staticmethod
    def _normalize_viewed_timeframe(viewed: Timeframe, native_res: Timeframe) -> Timeframe:
        if RESOLUTION_RANK[viewed] < RESOLUTION_RANK[native_res]:
            return native_res
        return viewed

    def _next_seq(self) -> int:
        self._state.seq += 1
        return self._state.seq

    def _sync_position_fields(
        self,
        pos: BarPos,
        bar: RevealedBar,
        *,
        events: list[ReplayEvent],
        gap: GapEncountered | None = None,
    ) -> None:
        prev_res = self._state.native_resolution_at_cursor
        self._pos = pos
        self._current_bar = bar
        self._state.cursor_utc = bar.bar.time_utc
        self._state.replay_time_utc = bar.close_utc
        self._state.native_resolution_at_cursor = bar.native_resolution
        self._state.last_bar = bar
        self._state.last_gap = gap
        self._state.viewed_timeframe = self._normalize_viewed_timeframe(
            self._state.viewed_timeframe,
            bar.native_resolution,
        )
        self._state.checkpoint_snapshot = self._checkpoint_provider.create_snapshot(
            self._state.replay_id,
            bar.close_utc,
        )
        if prev_res != bar.native_resolution:
            transition = ResolutionTransition(
                from_resolution=prev_res,
                to_resolution=bar.native_resolution,
                at_utc=bar.bar.time_utc,
                step_mode=self._state.step_unit,
            )
            self._state.last_resolution_change = transition
            events.append(
                ReplayEvent(
                    event_type="resolution_changed",
                    message=(
                        f"Native resolution changed from {prev_res.value} to "
                        f"{bar.native_resolution.value} at {bar.bar.time_utc.isoformat()}."
                    ),
                    seq=self._state.seq,
                    at_utc=bar.bar.time_utc,
                    details={
                        "from_resolution": prev_res.value,
                        "to_resolution": bar.native_resolution.value,
                    },
                )
            )
        if gap is not None:
            events.append(
                ReplayEvent(
                    event_type="gap_skipped",
                    message=gap.reason,
                    seq=self._state.seq,
                    at_utc=gap.to_utc,
                    details={
                        "kind": gap.kind.value,
                        "from_utc": gap.from_utc.isoformat(),
                        "to_utc": gap.to_utc.isoformat(),
                        "duration_seconds": gap.duration_seconds,
                    },
                )
            )

    async def _emit_state(self) -> None:
        if self._on_state is not None:
            await _maybe_await(self._on_state(self.snapshot()))

    async def _emit_tick(self, result: ReplayStepResult) -> None:
        if self._on_tick is not None:
            await _maybe_await(self._on_tick(result))
        if self._on_event is not None:
            for ev in result.events:
                await _maybe_await(self._on_event(self._state.replay_id, ev))

    async def _cancel_play_task(self) -> None:
        task = self._play_task
        self._play_task = None
        if task is not None and not task.done():
            current = asyncio.current_task()
            if task is not current:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    async def _check_data_version_unlocked(self) -> bool:
        """Check whether underlying symbol data changed; pause & reload if stale."""
        if self._data_version_getter is None:
            return False
        current_version = self._data_version_getter()
        if current_version == self._state.data_version:
            return False

        self._state.status = ReplayStatus.PAUSED
        self._next_seq()
        await self._store.refresh()
        pos, bar, snap = await self._store.snap_to_bar(self._state.cursor_utc)
        self._state.data_version = current_version
        self._state.range_start_utc = self._store.first_bar.bar.time_utc
        self._state.range_end_utc = self._store.last_bar.bar.time_utc
        self._state.range_end_close_utc = self._store.last_bar.close_utc
        self._state.snap_notice = snap
        events: list[ReplayEvent] = []
        self._sync_position_fields(pos, bar, events=events, gap=None)
        ev = ReplayEvent(
            event_type="data_changed",
            message=(
                f"Underlying market data changed for {self._state.symbol} "
                f"(version {current_version}); replay paused cleanly."
            ),
            seq=self._state.seq,
            at_utc=bar.close_utc,
            details={"data_version": current_version},
        )
        if self._runtime_hook is not None:
            await self._runtime_hook.on_data_changed(
                new_data_version=current_version,
                replay_state=self.snapshot(),
            )
        await self._emit_state()
        if self._on_event is not None:
            await _maybe_await(self._on_event(self._state.replay_id, ev))
        return True

    async def check_data_version(self) -> bool:
        """Public check invoked on data imports/version bumps; returns True if changed."""
        changed = False
        async with self._lock:
            changed = await self._check_data_version_unlocked()
        if changed:
            await self._cancel_play_task()
        return changed

    async def play(self) -> ReplayState:
        """Start or resume continuous playback using the drift-corrected async clock."""
        if self._session_read_only:
            raise SessionReadOnlyError()
        emit = False
        async with self._lock:
            await self._check_data_version_unlocked()
            if self._runtime_hook is not None:
                self._runtime_hook.ensure_can_advance()
            if (self._pos.chunk_id, self._pos.bar_index) >= (
                self._store.last_pos.chunk_id,
                self._store.last_pos.bar_index,
            ):
                self._state.status = ReplayStatus.ENDED
                self._next_seq()
                ended_ev = ReplayEvent(
                    event_type="ended",
                    message=f"Reached end of stored history for {self._state.symbol}.",
                    seq=self._state.seq,
                    at_utc=self._state.replay_time_utc,
                )
                await self._emit_state()
                if self._on_event is not None:
                    await _maybe_await(self._on_event(self._state.replay_id, ended_ev))
                return self.snapshot()

            if self._state.status != ReplayStatus.PLAYING:
                self._state.status = ReplayStatus.PLAYING
                self._next_seq()
                if self._play_task is None or self._play_task.done():
                    self._play_task = asyncio.create_task(self._playback_loop())
                emit = True
        if emit:
            await self._emit_state()
        return self.snapshot()

    async def pause(self) -> ReplayState:
        """Pause playback while preserving the current cursor cleanly."""
        if self._session_read_only:
            raise SessionReadOnlyError()
        changed = False
        async with self._lock:
            if self._state.status == ReplayStatus.PLAYING:
                self._state.status = ReplayStatus.PAUSED
                self._next_seq()
                changed = True
        await self._cancel_play_task()
        if changed:
            await self._emit_state()
        return self.snapshot()

    async def stop(self) -> ReplayState:
        """Stop playback cleanly and put status into IDLE."""
        async with self._lock:
            self._state.status = ReplayStatus.IDLE
            self._next_seq()
        await self._cancel_play_task()
        await self._emit_state()
        return self.snapshot()

    async def set_speed(
        self,
        speed: float,
        *,
        speed_mode: SpeedMode | None = None,
    ) -> ReplayState:
        """Update playback speed presets or `1 candle/s` timeframe playback mode."""
        target_mode = speed_mode or self._state.speed_mode
        _validate_speed(speed, target_mode)
        async with self._lock:
            self._state.speed = float(speed)
            self._state.speed_mode = target_mode
            self._next_seq()
        await self._emit_state()
        return self.snapshot()

    async def set_step_unit(
        self,
        step_unit: StepUnit,
        *,
        viewed_timeframe: Timeframe | None = None,
    ) -> ReplayState:
        """Switch step granularity (`native` vs `timeframe`) and optional viewed timeframe."""
        async with self._lock:
            self._state.step_unit = step_unit
            if viewed_timeframe is not None:
                self._state.viewed_timeframe = self._normalize_viewed_timeframe(
                    viewed_timeframe, self._state.native_resolution_at_cursor
                )
            self._next_seq()
        await self._emit_state()
        return self.snapshot()

    async def set_viewed_timeframe(self, viewed_timeframe: Timeframe) -> ReplayState:
        """Update the chart's viewed timeframe without moving the replay cursor."""
        async with self._lock:
            self._state.viewed_timeframe = self._normalize_viewed_timeframe(
                viewed_timeframe, self._state.native_resolution_at_cursor
            )
            self._next_seq()
        await self._emit_state()
        return self.snapshot()

    async def set_anchor(self, anchor: DailyCandleAnchor) -> ReplayState:
        """Update the candle alignment anchor while keeping cursor UTC unchanged."""
        async with self._lock:
            self._store.set_anchor(anchor)
            self._next_seq()
        await self._emit_state()
        return self.snapshot()

    async def step_forward(
        self,
        steps: int = 1,
        *,
        unit: StepUnit | None = None,
    ) -> ReplayStepResult:
        """Advance replay by `steps` units (`native` bars or `viewed_timeframe` candles)."""
        if self._session_read_only:
            raise SessionReadOnlyError()
        if steps < 1:
            raise BadRequestError("steps must be >= 1.")
        async with self._lock:
            if await self._check_data_version_unlocked():
                return ReplayStepResult(state=self.snapshot(), revealed_bars=[], events=[])
            step_mode = unit or self._state.step_unit
            if (
                step_mode == StepUnit.TIMEFRAME
                and self._state.viewed_timeframe == self._state.native_resolution_at_cursor
            ):
                step_mode = StepUnit.NATIVE
            result = await self._advance_unlocked(steps=steps, unit=step_mode)
        await self._emit_tick(result)
        return result

    async def step_back(
        self,
        steps: int = 1,
        *,
        unit: StepUnit | None = None,
    ) -> ReplayStepResult:
        """Rewind replay by `steps` units; Option A runtime rewinds trading state atomically."""
        if self._session_read_only:
            raise SessionReadOnlyError()
        if steps < 1:
            raise BadRequestError("steps must be >= 1.")
        paused_task = False
        async with self._lock:
            if (
                self._bounded_range
                and (self._pos.chunk_id, self._pos.bar_index)
                <= (self._store.first_pos.chunk_id, self._store.first_pos.bar_index)
            ):
                raise ConflictError(
                    "Cannot step backward before the session date range start.",
                    api_code="session_range_bounded",
                    details={"replay_id": self._state.replay_id},
                )
            if (
                self._runtime_hook is None
                and self._checkpoint_provider.has_open_orders_or_positions(self._state.replay_id)
            ):
                raise ConflictError(
                    "Cannot step backward while open orders or positions exist.",
                    details={"replay_id": self._state.replay_id},
                )
            prev_pos = self._pos
            if self._state.status == ReplayStatus.PLAYING:
                self._state.status = ReplayStatus.PAUSED
                paused_task = True
            step_mode = unit or self._state.step_unit
            if (
                step_mode == StepUnit.TIMEFRAME
                and self._state.viewed_timeframe == self._state.native_resolution_at_cursor
            ):
                step_mode = StepUnit.NATIVE

            self._next_seq()
            events: list[ReplayEvent] = []
            self._state.snap_notice = None
            cur_pos = self._pos
            cur_bar = self._current_bar

            if step_mode == StepUnit.NATIVE:
                for _ in range(steps):
                    prv = await self._store.step_prev(cur_pos)
                    if prv is None:
                        break
                    cur_pos, cur_bar = prv
            else:
                for _ in range(steps):
                    if (cur_pos.chunk_id, cur_pos.bar_index) <= (
                        self._store.first_pos.chunk_id,
                        self._store.first_pos.bar_index,
                    ):
                        break
                    b_open, _ = get_bucket_bounds(
                        cur_bar.bar.time_utc,
                        self._state.viewed_timeframe,
                        self._store.anchor,
                    )
                    prev_target = await self._store.find_last_closing_at_or_before(b_open)
                    if prev_target is None:
                        cur_pos, cur_bar = self._store.first_pos, self._store.first_bar
                        break
                    nxt_pos, nxt_bar = prev_target
                    if (nxt_pos.chunk_id, nxt_pos.bar_index) >= (
                        cur_pos.chunk_id,
                        cur_pos.bar_index,
                    ):
                        prv = await self._store.step_prev(cur_pos)
                        if prv is None:
                            break
                        cur_pos, cur_bar = prv
                    else:
                        cur_pos, cur_bar = nxt_pos, nxt_bar

            if (cur_pos.chunk_id, cur_pos.bar_index) < (
                self._store.last_pos.chunk_id,
                self._store.last_pos.bar_index,
            ) and self._state.status == ReplayStatus.ENDED:
                self._state.status = ReplayStatus.PAUSED
            self._sync_position_fields(cur_pos, cur_bar, events=events, gap=None)
            if self._runtime_hook is not None and (cur_pos.chunk_id, cur_pos.bar_index) != (
                prev_pos.chunk_id,
                prev_pos.bar_index,
            ):
                await self._runtime_hook.on_rewind(
                    target_pos=cur_pos,
                    target_bar=cur_bar,
                    store=self._store,
                    seq=self._state.seq,
                    replay_state=self.snapshot(),
                )
            result = ReplayStepResult(state=self.snapshot(), revealed_bars=[], events=events)
        if paused_task:
            await self._cancel_play_task()
        await self._emit_state()
        if self._on_event is not None:
            for ev in result.events:
                await _maybe_await(self._on_event(self._state.replay_id, ev))
        return result

    async def _feed_forward_jump_unlocked(
        self,
        *,
        old_pos: BarPos,
        target_pos: BarPos,
    ) -> int:
        """Feed every intervening bar in `(old_pos, target_pos]` to attached runtime hook."""
        hook = self._runtime_hook
        if hook is None:
            return 0
        hook.ensure_can_advance()
        total_est = self._store.estimate_bar_count(old_pos, target_pos)
        processed = 0
        try:
            async for batch in self._store.iter_bar_chunks(
                old_pos, target_pos, batch_size=2048
            ):
                await hook.on_forward_seek_chunk(
                    batch,
                    processed_count=processed,
                    total_estimate=total_est,
                    replay_id=self._state.replay_id,
                )
                processed += len(batch)
        except Exception as exc:
            self._state.status = ReplayStatus.PAUSED
            await hook.on_playback_error(exc, self.snapshot())
            raise ConflictError(
                f"Trading runtime faulted during forward jump: {exc}",
                details={"replay_id": self._state.replay_id},
            ) from exc
        return processed

    async def seek(self, target_utc: datetime) -> ReplayStepResult:
        """Jump cursor deterministically to `target_utc` with runtime forward/rewind sync."""
        target = ensure_utc(target_utc, assume_utc_if_naive=False)
        paused_task = False
        emit_tick_result: ReplayStepResult | None = None
        async with self._lock:
            if (
                self._bounded_range
                and not self._session_read_only
                and target < self._store.first_bar.bar.time_utc
            ):
                raise ConflictError(
                    "Cannot jump before the session date range start.",
                    api_code="session_range_bounded",
                    details={
                        "replay_id": self._state.replay_id,
                        "range_start_utc": format_iso_utc(self._store.first_bar.bar.time_utc),
                    },
                )
            is_backward = target < self._state.cursor_utc
            if (
                self._runtime_hook is None
                and not self._session_read_only
                and is_backward
                and self._checkpoint_provider.has_open_orders_or_positions(self._state.replay_id)
            ):
                raise ConflictError(
                    "Cannot seek backward while open orders or positions exist.",
                    details={"replay_id": self._state.replay_id},
                )
            if self._state.status == ReplayStatus.PLAYING:
                self._state.status = ReplayStatus.PAUSED
                paused_task = True
            self._next_seq()
            old_pos = self._pos
            pos, bar, snap_notice = await self._store.snap_to_bar(target)
            old_key = (old_pos.chunk_id, old_pos.bar_index)
            new_key = (pos.chunk_id, pos.bar_index)
            hook = self._runtime_hook if not self._session_read_only else None
            processed_jump = 0
            if hook is not None and new_key > old_key:
                processed_jump = await self._feed_forward_jump_unlocked(
                    old_pos=old_pos, target_pos=pos
                )

            self._state.snap_notice = snap_notice
            events: list[ReplayEvent] = []
            prev_status = self._state.status
            if not self._session_read_only and new_key >= (
                self._store.last_pos.chunk_id,
                self._store.last_pos.bar_index,
            ):
                self._state.status = ReplayStatus.ENDED
            elif not self._session_read_only and self._state.status == ReplayStatus.ENDED:
                self._state.status = ReplayStatus.PAUSED
            self._sync_position_fields(pos, bar, events=events, gap=None)
            if (
                not self._session_read_only
                and self._state.status == ReplayStatus.ENDED
                and (prev_status != ReplayStatus.ENDED or new_key >= (
                    self._store.last_pos.chunk_id,
                    self._store.last_pos.bar_index,
                ))
            ):
                events.append(
                    ReplayEvent(
                        event_type="ended",
                        message=f"Reached end of stored history for {self._state.symbol}.",
                        seq=self._state.seq,
                        at_utc=bar.close_utc,
                    )
                )

            if hook is not None:
                snap_state = self.snapshot()
                if new_key < old_key:
                    await hook.on_rewind(
                        target_pos=pos,
                        target_bar=bar,
                        store=self._store,
                        seq=self._state.seq,
                        replay_state=snap_state,
                    )
                elif new_key > old_key:
                    await hook.on_forward_jump_complete(
                        seq=self._state.seq,
                        replay_state=snap_state,
                        processed_bars=processed_jump,
                    )
            result = ReplayStepResult(state=self.snapshot(), revealed_bars=[bar], events=events)
            emit_tick_result = result
        if paused_task:
            await self._cancel_play_task()
        await self._emit_state()
        if self._on_event is not None and emit_tick_result is not None:
            for ev in emit_tick_result.events:
                await _maybe_await(self._on_event(self._state.replay_id, ev))
        return emit_tick_result

    async def next_day_open(self) -> ReplayStepResult:
        """Jump cursor cleanly to the first valid bar of the next trading day."""
        if self._session_read_only:
            raise SessionReadOnlyError()
        paused_task = False
        async with self._lock:
            if self._state.status == ReplayStatus.PLAYING:
                self._state.status = ReplayStatus.PAUSED
                paused_task = True
            self._next_seq()
            events: list[ReplayEvent] = []
            self._state.snap_notice = None
            old_pos = self._pos
            _, next_day_start = get_bucket_bounds(
                self._state.replay_time_utc,
                Timeframe.D1,
                self._store.anchor,
            )
            found = await self._store.find_bar_at_or_after(next_day_start)
            if found is None:
                pos, bar = self._store.last_pos, self._store.last_bar
                hit_end = True
            else:
                pos, bar = found
                hit_end = (pos.chunk_id, pos.bar_index) >= (
                    self._store.last_pos.chunk_id,
                    self._store.last_pos.bar_index,
                )
            hook = self._runtime_hook
            old_key = (old_pos.chunk_id, old_pos.bar_index)
            new_key = (pos.chunk_id, pos.bar_index)
            processed_jump = 0
            if hook is not None and new_key > old_key:
                processed_jump = await self._feed_forward_jump_unlocked(
                    old_pos=old_pos, target_pos=pos
                )

            gap = _classify_crossed_gap(
                self._current_bar.close_utc,
                bar.bar.time_utc,
                instrument=self._instrument,
            )
            self._sync_position_fields(pos, bar, events=events, gap=gap)
            if hit_end:
                self._state.status = ReplayStatus.ENDED
                events.append(
                    ReplayEvent(
                        event_type="ended",
                        message=f"Reached end of stored history for {self._state.symbol}.",
                        seq=self._state.seq,
                        at_utc=bar.close_utc,
                    )
                )
            if hook is not None and new_key > old_key:
                await hook.on_forward_jump_complete(
                    seq=self._state.seq,
                    replay_state=self.snapshot(),
                    processed_bars=processed_jump,
                )
            result = ReplayStepResult(state=self.snapshot(), revealed_bars=[bar], events=events)
        if paused_task:
            await self._cancel_play_task()
        await self._emit_state()
        if self._on_event is not None:
            for ev in result.events:
                await _maybe_await(self._on_event(self._state.replay_id, ev))
        return result

    async def _advance_unlocked(self, *, steps: int, unit: StepUnit) -> ReplayStepResult:
        if self._runtime_hook is not None:
            self._runtime_hook.ensure_can_advance()
        self._next_seq()
        self._state.snap_notice = None
        events: list[ReplayEvent] = []
        revealed: list[RevealedBar] = []
        cur_pos = self._pos
        cur_bar = self._current_bar
        latest_gap: GapEncountered | None = None
        hit_end = False

        if unit == StepUnit.NATIVE:
            for _ in range(steps):
                nxt = await self._store.step_next(cur_pos)
                if nxt is None:
                    hit_end = True
                    break
                nxt_pos, nxt_bar = nxt
                gap = _classify_crossed_gap(
                    cur_bar.close_utc,
                    nxt_bar.bar.time_utc,
                    instrument=self._instrument,
                )
                if gap is not None:
                    latest_gap = gap
                revealed.append(nxt_bar)
                cur_pos, cur_bar = nxt_pos, nxt_bar
                self._sync_position_fields(cur_pos, cur_bar, events=events, gap=gap)
        else:
            for _ in range(steps):
                target_result = await self._advance_one_timeframe_target(cur_pos, cur_bar)
                if target_result is None:
                    hit_end = True
                    break
                target_pos, target_bar, gap = target_result
                if gap is not None:
                    latest_gap = gap
                step_bars = await self._store.collect_bars_up_to(cur_pos, target_pos)
                if not step_bars or (
                    step_bars[-1].bar.time_utc != target_bar.bar.time_utc
                ):
                    step_bars = [*step_bars, target_bar]
                revealed.extend(step_bars)
                cur_pos, cur_bar = target_pos, target_bar
                self._sync_position_fields(cur_pos, cur_bar, events=events, gap=gap)

        if latest_gap is not None:
            self._state.last_gap = latest_gap
        else:
            self._state.last_gap = None

        at_end = (cur_pos.chunk_id, cur_pos.bar_index) >= (
            self._store.last_pos.chunk_id,
            self._store.last_pos.bar_index,
        )
        if hit_end or at_end:
            self._state.status = ReplayStatus.ENDED
            events.append(
                ReplayEvent(
                    event_type="ended",
                    message=f"Reached end of stored history for {self._state.symbol}.",
                    seq=self._state.seq,
                    at_utc=cur_bar.close_utc,
                )
            )
        snap_state = self.snapshot()
        if self._runtime_hook is not None and revealed:
            try:
                self._runtime_hook.on_bars_revealed(
                    revealed,
                    seq=self._state.seq,
                    replay_state=snap_state,
                )
            except Exception as exc:
                self._state.status = ReplayStatus.PAUSED
                await self._runtime_hook.on_playback_error(exc, self.snapshot())
                raise ConflictError(
                    f"Trading runtime faulted during bar processing: {exc}",
                    details={"replay_id": self._state.replay_id},
                ) from exc
        return ReplayStepResult(state=snap_state, revealed_bars=revealed, events=events)

    async def _advance_one_timeframe_target(
        self,
        cur_pos: BarPos,
        cur_bar: RevealedBar,
    ) -> tuple[BarPos, RevealedBar, GapEncountered | None] | None:
        _, bucket_close = get_bucket_bounds(
            cur_bar.close_utc,
            self._state.viewed_timeframe,
            self._store.anchor,
        )
        # Check if there is at least one unrevealed bar before switching buckets across a gap.
        nxt = await self._store.step_next(cur_pos)
        if nxt is None:
            return None
        nxt_pos, nxt_bar = nxt
        gap: GapEncountered | None = None
        if nxt_bar.close_utc > bucket_close:
            gap = _classify_crossed_gap(
                cur_bar.close_utc,
                nxt_bar.bar.time_utc,
                instrument=self._instrument,
            )
            _, bucket_close = get_bucket_bounds(
                nxt_bar.bar.time_utc,
                self._state.viewed_timeframe,
                self._store.anchor,
            )

        target_pair = await self._store.find_last_closing_at_or_before(bucket_close)
        if target_pair is None or (target_pair[0].chunk_id, target_pair[0].bar_index) < (
            nxt_pos.chunk_id,
            nxt_pos.bar_index,
        ):
            return nxt_pos, nxt_bar, gap
        return target_pair[0], target_pair[1], gap

    async def _playback_loop(self) -> None:
        frame_period = 1.0 / MAX_WS_TICK_HZ
        last_step_at = self._clock()
        try:
            while True:
                async with self._lock:
                    if self._state.status != ReplayStatus.PLAYING:
                        return
                    step_interval = 1.0 / self._state.speed
                    use_timeframe = (
                        self._state.speed_mode == SpeedMode.TIMEFRAME_PER_SEC
                        or self._state.step_unit == StepUnit.TIMEFRAME
                    )

                sleep_for = max(frame_period, step_interval)
                await self._sleep(sleep_for)

                step_result: ReplayStepResult | None = None
                ended_after = False
                data_changed = False
                runtime_faulted = False
                async with self._lock:
                    if self._state.status != ReplayStatus.PLAYING:
                        return
                    if await self._check_data_version_unlocked():
                        data_changed = True
                    else:
                        now = self._clock()
                        elapsed = max(0.0, now - last_step_at)
                        due_steps = int((elapsed + 1e-9) / step_interval)
                        if due_steps <= 0:
                            continue
                        steps_to_run = min(due_steps, 128)
                        last_step_at += steps_to_run * step_interval
                        unit = (
                            StepUnit.TIMEFRAME
                            if (
                                use_timeframe
                                and self._state.viewed_timeframe
                                != self._state.native_resolution_at_cursor
                            )
                            else StepUnit.NATIVE
                        )
                        try:
                            step_result = await self._advance_unlocked(
                                steps=steps_to_run,
                                unit=unit,
                            )
                            ended_after = step_result.state.status == ReplayStatus.ENDED
                        except ConflictError:
                            runtime_faulted = True

                if data_changed:
                    return
                if runtime_faulted:
                    await self._emit_state()
                    return
                if step_result is not None and (
                    step_result.revealed_bars or step_result.events
                ):
                    await self._emit_tick(step_result)
                if ended_after:
                    await self._emit_state()
                    return
        except asyncio.CancelledError:
            raise


def _validate_speed(speed: float, speed_mode: SpeedMode) -> None:
    if speed <= 0:
        raise BadRequestError("Replay speed must be greater than 0.")
    if speed_mode == SpeedMode.BARS_PER_SEC and float(speed) not in REPLAY_SPEED_PRESETS:
        raise BadRequestError(
            f"Unsupported replay speed {speed}. Allowed presets: {REPLAY_SPEED_PRESETS}.",
            details={"speed": speed, "allowed": list(REPLAY_SPEED_PRESETS)},
        )


class ReplayManager:
    """Orchestrates active replay sessions, debounced SQLite writes, and data guards."""

    def __init__(
        self,
        provider: DataProvider,
        position_repo: ReplayPositionRepository,
        *,
        anchor_getter: Callable[[], DailyCandleAnchor] | None = None,
        instrument_getter: Callable[[str], Instrument | None] | None = None,
        data_version_getter: Callable[[str], int] | None = None,
        checkpoint_provider: CheckpointProvider | None = None,
        on_state: StateCallback | None = None,
        on_tick: TickCallback | None = None,
        on_event: EventCallback | None = None,
        position_persist_debounce_seconds: float = 2.0,
    ) -> None:
        self._provider = provider
        self._position_repo = position_repo
        self._anchor_getter = anchor_getter or DailyCandleAnchor
        self._instrument_getter = instrument_getter
        self._data_version_getter = data_version_getter
        self._checkpoint_provider = checkpoint_provider or NoopCheckpointProvider()
        self._on_state = on_state
        self._on_tick = on_tick
        self._on_event = on_event
        self._persist_debounce_seconds = max(0.0, float(position_persist_debounce_seconds))
        self._sessions: dict[str, ReplayEngine] = {}
        self._by_symbol: dict[str, str] = {}
        self._persist_enabled: dict[str, bool] = {}
        self._pending_persist: dict[str, ReplayState] = {}
        self._persist_tasks: dict[str, asyncio.Task[None]] = {}
        self._position_write_count = 0

    async def start_session(
        self,
        symbol: str,
        *,
        start_utc: datetime | None = None,
        viewed_timeframe: Timeframe = Timeframe.M1,
        speed: float = 1.0,
        speed_mode: SpeedMode = SpeedMode.BARS_PER_SEC,
        step_unit: StepUnit = StepUnit.NATIVE,
    ) -> ReplayEngine:
        """Start (or replace) an active replay session for `symbol`."""
        sym = symbol.strip().upper()
        existing_id = self._by_symbol.get(sym)
        if existing_id is not None:
            await self.stop_session(existing_id)

        instrument = self._instrument_getter(sym) if self._instrument_getter else None
        getter = self._data_version_getter
        version_fn = (lambda: getter(sym)) if getter is not None else None
        initial_version = version_fn() if version_fn is not None else 1

        engine = await ReplayEngine.create(
            self._provider,
            sym,
            start_utc=start_utc,
            viewed_timeframe=viewed_timeframe,
            speed=speed,
            speed_mode=speed_mode,
            step_unit=step_unit,
            anchor=self._anchor_getter(),
            data_version=initial_version,
            instrument=instrument,
            checkpoint_provider=self._checkpoint_provider,
            data_version_getter=version_fn,
            on_state=self._handle_engine_state,
            on_tick=self._handle_engine_tick,
            on_event=self._on_event,
        )
        snap = engine.snapshot()
        self._sessions[snap.replay_id] = engine
        self._by_symbol[sym] = snap.replay_id
        self._persist_enabled[snap.replay_id] = True
        self._persist_position(snap)
        if self._on_state is not None:
            await _maybe_await(self._on_state(snap))
        return engine

    async def attach_session_engine(
        self,
        engine: ReplayEngine,
        *,
        persist_explorer_position: bool = False,
    ) -> ReplayEngine:
        """Mount a pre-created/restored ReplayEngine (used by formal trading sessions)."""
        snap = engine.snapshot()
        existing_id = self._by_symbol.get(snap.symbol)
        if existing_id is not None and existing_id != snap.replay_id:
            await self.stop_session(existing_id)
        engine._on_state = self._handle_engine_state
        engine._on_tick = self._handle_engine_tick
        engine._on_event = self._on_event
        self._sessions[snap.replay_id] = engine
        self._by_symbol[snap.symbol] = snap.replay_id
        self._persist_enabled[snap.replay_id] = persist_explorer_position
        if persist_explorer_position:
            self._persist_position(snap)
        if self._on_state is not None:
            await _maybe_await(self._on_state(snap))
        return engine

    @property
    def position_write_count(self) -> int:
        """Diagnostic counter of actual SQLite `replay_last_positions` upserts."""
        return self._position_write_count

    def get_session(self, replay_id: str) -> ReplayEngine:
        """Return active `ReplayEngine` by `replay_id` or raise `NotFoundError`."""
        engine = self._sessions.get(replay_id)
        if engine is None:
            raise NotFoundError(
                f"Replay session {replay_id!r} not found.",
                details={"replay_id": replay_id},
            )
        return engine

    def get_active_for_symbol(self, symbol: str) -> ReplayEngine | None:
        """Return currently active `ReplayEngine` for `symbol`, if any."""
        rid = self._by_symbol.get(symbol.strip().upper())
        if rid is None:
            return None
        return self._sessions.get(rid)

    def get_last_position(self, symbol: str) -> ReplayLastPosition | None:
        """Return saved last replay position for `symbol` from SQLite."""
        return self._position_repo.get(symbol.strip().upper())

    def list_sessions(self) -> list[ReplayState]:
        """List snapshots of all currently active replay sessions."""
        return [engine.snapshot() for engine in self._sessions.values()]

    async def stop_session(self, replay_id: str) -> ReplayState | None:
        """Stop, save final cursor, and remove a replay session cleanly."""
        engine = self._sessions.pop(replay_id, None)
        if engine is None:
            return None
        persist_explorer = self._persist_enabled.pop(replay_id, True)
        self._cancel_persist_timer(replay_id)
        hook = engine.runtime_hook
        snap = await engine.stop()
        if hook is not None:
            await hook.on_replay_stopped(replay_id)
        if self._by_symbol.get(snap.symbol) == replay_id:
            del self._by_symbol[snap.symbol]
        if persist_explorer:
            self._pending_persist.pop(replay_id, None)
            await asyncio.to_thread(self._persist_position, snap)
        return snap

    async def notify_anchor_changed(self, anchor: DailyCandleAnchor) -> None:
        """Propagate updated anchor setting cleanly to all active replay engines."""
        for engine in self._sessions.values():
            await engine.set_anchor(anchor)

    async def notify_data_version_changed(self, symbol: str) -> None:
        """Check and pause any active replay whose underlying symbol data changed."""
        engine = self.get_active_for_symbol(symbol)
        if engine is not None:
            await engine.check_data_version()

    async def shutdown(self) -> None:
        """Stop and clean up every active replay session during backend shutdown."""
        for replay_id in list(self._sessions.keys()):
            await self.stop_session(replay_id)
        for task in list(self._persist_tasks.values()):
            task.cancel()
        self._persist_tasks.clear()
        self._pending_persist.clear()

    def _cancel_persist_timer(self, replay_id: str) -> None:
        task = self._persist_tasks.pop(replay_id, None)
        if task is not None and not task.done():
            task.cancel()

    def _schedule_position_persist(self, state: ReplayState) -> None:
        rid = state.replay_id
        if not self._persist_enabled.get(rid, True):
            return
        self._pending_persist[rid] = state
        if self._persist_debounce_seconds <= 0:
            self._persist_position(state)
            self._pending_persist.pop(rid, None)
            return
        existing = self._persist_tasks.get(rid)
        if existing is not None and not existing.done():
            existing.cancel()

        async def _debounced_flush() -> None:
            try:
                await asyncio.sleep(self._persist_debounce_seconds)
                latest = self._pending_persist.pop(rid, None)
                if (
                    latest is not None
                    and rid in self._sessions
                    and self._persist_enabled.get(rid, True)
                ):
                    await asyncio.to_thread(self._persist_position, latest)
            except asyncio.CancelledError:
                return
            finally:
                if self._persist_tasks.get(rid) is asyncio.current_task():
                    self._persist_tasks.pop(rid, None)

        self._persist_tasks[rid] = asyncio.create_task(_debounced_flush())

    async def flush_position_persist(self, replay_id: str) -> None:
        """Flush any pending debounced replay position write immediately."""
        if not self._persist_enabled.get(replay_id, True):
            return
        self._cancel_persist_timer(replay_id)
        pending = self._pending_persist.pop(replay_id, None)
        if pending is None:
            engine = self._sessions.get(replay_id)
            if engine is None:
                return
            pending = engine.snapshot()
        await asyncio.to_thread(self._persist_position, pending)

    async def _handle_engine_state(self, state: ReplayState) -> None:
        if self._persist_enabled.get(state.replay_id, True):
            self._schedule_position_persist(state)
        if self._on_state is not None:
            await _maybe_await(self._on_state(state))

    async def _handle_engine_tick(self, result: ReplayStepResult) -> None:
        if self._persist_enabled.get(result.state.replay_id, True):
            self._schedule_position_persist(result.state)
        if self._on_tick is not None:
            await _maybe_await(self._on_tick(result))

    def _persist_position(self, state: ReplayState) -> None:
        self._position_write_count += 1
        self._position_repo.upsert(
            ReplayLastPosition(
                symbol=state.symbol,
                cursor_utc=state.cursor_utc,
                replay_time_utc=state.replay_time_utc,
                viewed_timeframe=state.viewed_timeframe,
                native_resolution=state.native_resolution_at_cursor,
                speed=state.speed,
                speed_mode=state.speed_mode,
                step_unit=state.step_unit,
                data_version=state.data_version,
                updated_at_utc=state.replay_time_utc,
            )
        )
