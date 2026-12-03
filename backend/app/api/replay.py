"""REST endpoints and tail-candle/WS broadcasters for Phase 3 Replay (`/api/v1/replay`)."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Annotated, cast

if TYPE_CHECKING:
    from app.alerts.runtime import AlertRuntime
    from app.api.trading import TradingWsBroadcaster
    from app.indicators.runtime import IndicatorRuntime
    from app.sessions import SessionManager

from fastapi import APIRouter, Depends, Query, Request

from app.alerts.schemas import AlertEventSchema
from app.api.deps import require_auth
from app.api.schemas import (
    ReplayLastPositionResponse,
    ReplaySeekRequest,
    ReplaySessionRef,
    ReplaySessionSnapshotResponse,
    ReplaySpeedRequest,
    ReplayStartRequest,
    ReplayStateResponse,
    ReplayStepRequest,
    ReplayStepResponse,
    ReplayStepUnitRequest,
)
from app.candles import Candle, CandleService
from app.candles.alignment import get_bucket_bounds
from app.candles.resampler import aggregate_bars_python
from app.core.constants import (
    WS_CHANNEL_REPLAY_EVENT,
    WS_CHANNEL_REPLAY_STATE,
    WS_CHANNEL_REPLAY_TICK,
)
from app.core.errors import BadRequestError
from app.core.timeframes import Timeframe, ensure_utc, utc_now_ms
from app.indicators.schemas import IndicatorTickPoint
from app.replay import (
    ReplayEngine,
    ReplayEvent,
    ReplayManager,
    ReplayState,
    ReplayStepResult,
    SpeedMode,
    StepUnit,
)
from app.ws.hub import WebSocketHub
from app.ws.schemas import WsReplayEventPayload, WsReplayStatePayload, WsReplayTickPayload

router = APIRouter(prefix="/replay", tags=["replay"], dependencies=[Depends(require_auth)])


async def compute_tail_candle(
    engine: ReplayEngine,
    candle_service: CandleService,
    state: ReplayState | None = None,
) -> Candle | None:
    """Compute the latest forming or just-closed candle at `engine`'s cursor cleanly."""
    snap = state or engine.snapshot()
    last = snap.last_bar
    if last is None:
        return None
    if snap.viewed_timeframe == snap.native_resolution_at_cursor:
        return Candle(
            time_utc=last.bar.time_utc,
            open=last.bar.open,
            high=last.bar.high,
            low=last.bar.low,
            close=last.bar.close,
            volume=last.bar.volume,
            spread=last.bar.spread,
            spread_max=last.bar.spread,
            native_resolution=last.native_resolution,
            partial=False,
            anchor_mismatch=False,
            forming=False,
        )

    anchor = engine.store.anchor
    b_open, b_close = get_bucket_bounds(
        snap.replay_time_utc - timedelta(microseconds=1),
        snap.viewed_timeframe,
        anchor,
    )
    if snap.viewed_timeframe in (Timeframe.W1, Timeframe.MN1):
        col = await candle_service.get_candles(
            symbol=snap.symbol,
            timeframe=snap.viewed_timeframe,
            from_utc=b_open,
            as_of_utc=snap.replay_time_utc,
            anchor_override=anchor,
            limit=2,
        )
        if col.count <= 0:
            return None
        idx = col.count - 1
        return Candle(
            time_utc=ensure_utc(datetime.fromtimestamp(col.time[idx], tz=b_open.tzinfo)),
            open=col.open[idx],
            high=col.high[idx],
            low=col.low[idx],
            close=col.close[idx],
            volume=col.volume[idx],
            spread=col.spread[idx],
            spread_max=col.spread_max[idx],
            native_resolution=Timeframe(col.native_resolution[idx]),
            partial=col.partial[idx],
            anchor_mismatch=col.anchor_mismatch[idx],
            forming=col.forming[idx],
        )

    bucket_bars = await engine.store.collect_bars_in_bucket(b_open, engine.current_pos)
    if not bucket_bars:
        return None
    agg = aggregate_bars_python(
        bars_with_resolution=[(rb.bar, rb.native_resolution) for rb in bucket_bars],
        target_timeframe=snap.viewed_timeframe,
        anchor=anchor,
        avail_start=engine.store.first_bar.bar.time_utc,
        avail_end_excl=snap.replay_time_utc,
    )
    if not agg:
        return None
    tail = agg[-1]
    return tail.model_copy(update={"forming": b_close > snap.replay_time_utc})


class ReplayWsBroadcaster:
    """Connects headless ReplayManager callbacks to the FastAPI WebSocketHub cleanly."""

    def __init__(self, ws_hub: WebSocketHub, candle_service: CandleService) -> None:
        self._ws_hub = ws_hub
        self._candle_service = candle_service
        self._manager: ReplayManager | None = None
        self._trading_broadcaster: TradingWsBroadcaster | None = None
        self._session_manager: SessionManager | None = None
        self._indicator_runtime: IndicatorRuntime | None = None
        self._alert_runtime: AlertRuntime | None = None

    def bind_manager(self, manager: ReplayManager) -> None:
        """Bind owning ReplayManager once constructed."""
        self._manager = manager

    def bind_trading_broadcaster(self, broadcaster: TradingWsBroadcaster) -> None:
        """Attach TradingWsBroadcaster so `trading.update` aligns strictly with `replay.tick`."""
        self._trading_broadcaster = broadcaster

    def bind_session_manager(self, session_manager: SessionManager) -> None:
        """Attach SessionManager for autosave and range/challenge/finish hooks."""
        self._session_manager = session_manager

    def bind_indicator_runtime(self, indicator_runtime: IndicatorRuntime) -> None:
        """Attach IndicatorRuntime for O(1) incremental `replay.tick` updates."""
        self._indicator_runtime = indicator_runtime

    def bind_alert_runtime(self, alert_runtime: AlertRuntime) -> None:
        """Attach AlertRuntime for zero-look-ahead alert evaluation on revealed bars."""
        self._alert_runtime = alert_runtime

    async def on_state(self, state: ReplayState) -> None:
        """Broadcast `replay.state` envelope."""
        tail: Candle | None = None
        tfs: list[Timeframe] = []
        if self._manager is not None:
            engine = self._manager.get_active_for_symbol(state.symbol)
            if engine is not None and engine.snapshot().replay_id == state.replay_id:
                tfs = engine.available_timeframes()
                tail = await compute_tail_candle(engine, self._candle_service, state=state)
        payload = WsReplayStatePayload(
            seq=state.seq,
            state=state,
            tail_candle=tail,
            available_timeframes=tfs,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_REPLAY_STATE,
                "channel": WS_CHANNEL_REPLAY_STATE,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )
        if self._session_manager is not None:
            await self._session_manager.handle_replay_state(state)

    async def on_tick(self, result: ReplayStepResult) -> None:
        """Broadcast batched `replay.tick` frame envelope."""
        state = result.state
        tail: Candle | None = None
        tfs: list[Timeframe] = []
        if self._manager is not None:
            engine = self._manager.get_active_for_symbol(state.symbol)
            if engine is not None and engine.snapshot().replay_id == state.replay_id:
                tfs = engine.available_timeframes()
                tail = await compute_tail_candle(engine, self._candle_service, state=state)
        indicator_updates = (
            self._indicator_runtime.step_replay_tick(
                replay_id=state.replay_id,
                state=state,
                revealed_bars=result.revealed_bars,
                tail=tail,
            )
            if self._indicator_runtime is not None
            else []
        )
        alert_events = (
            await self._alert_runtime.evaluate_replay_step(
                replay_id=state.replay_id,
                state=state,
                revealed_bars=result.revealed_bars,
                tail=tail,
                indicator_updates=indicator_updates,
            )
            if self._alert_runtime is not None
            else []
        )
        payload = WsReplayTickPayload(
            seq=state.seq,
            state=state,
            revealed_bars=result.revealed_bars,
            tail_candle=tail,
            available_timeframes=tfs,
            indicator_updates=indicator_updates,
            alert_events=alert_events,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_REPLAY_TICK,
                "channel": WS_CHANNEL_REPLAY_TICK,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )
        if self._trading_broadcaster is not None:
            await self._trading_broadcaster.on_replay_tick(result)
        if self._session_manager is not None:
            await self._session_manager.handle_replay_tick(result)

    async def on_event(self, replay_id: str, event: ReplayEvent) -> None:
        """Broadcast structured `replay.event` envelope."""
        if str(event.event_type) in ("data_changed", "rewound"):
            if self._indicator_runtime is not None:
                self._indicator_runtime.invalidate_replay_cache(replay_id)
            if self._alert_runtime is not None and self._manager is not None:
                try:
                    eng = self._manager.get_session(replay_id)
                    snap = eng.snapshot()
                    await self._alert_runtime.handle_replay_rewind(
                        symbol=snap.symbol,
                        replay_time_utc=snap.replay_time_utc,
                        replay_id=replay_id,
                    )
                except Exception:
                    self._alert_runtime.invalidate_scope()
        payload = WsReplayEventPayload(
            seq=event.seq,
            replay_id=replay_id,
            event=event,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_REPLAY_EVENT,
                "channel": WS_CHANNEL_REPLAY_EVENT,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )


def _get_replay_manager(request: Request) -> ReplayManager:
    return cast(ReplayManager, request.app.state.replay_manager)


def _get_candle_service(request: Request) -> CandleService:
    return cast(CandleService, request.app.state.candle_service)


def _get_session_manager(request: Request) -> SessionManager | None:
    return cast("SessionManager | None", getattr(request.app.state, "session_manager", None))


def _ensure_session_replay(request: Request, replay_id: str) -> str:
    sm = _get_session_manager(request)
    if sm is not None:
        sm.ensure_replay_allowed(replay_id)
    return replay_id


@router.post("/start", response_model=ReplayStateResponse)
async def start_replay(request: Request, payload: ReplayStartRequest) -> ReplayStateResponse:
    """Start a replay session at `start_utc`, or resume last remembered position."""
    sm = _get_session_manager(request)
    if sm is not None:
        sm.ensure_explorer_replay_start_allowed()
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)

    start_utc = (
        ensure_utc(payload.start_utc, assume_utc_if_naive=False)
        if payload.start_utc is not None
        else None
    )
    saved = manager.get_last_position(payload.symbol) if payload.resume else None
    if start_utc is None and saved is not None:
        start_utc = saved.cursor_utc

    viewed_tf = payload.viewed_timeframe or (saved.viewed_timeframe if saved else Timeframe.M1)
    speed = payload.speed if payload.speed is not None else (saved.speed if saved else 1.0)
    speed_mode = payload.speed_mode or (saved.speed_mode if saved else SpeedMode.BARS_PER_SEC)
    step_unit = payload.step_unit or (saved.step_unit if saved else StepUnit.NATIVE)

    engine = await manager.start_session(
        payload.symbol,
        start_utc=start_utc,
        viewed_timeframe=viewed_tf,
        speed=speed,
        speed_mode=speed_mode,
        step_unit=step_unit,
    )
    snap = engine.snapshot()
    tail = await compute_tail_candle(engine, candle_service, state=snap)
    return ReplayStateResponse(
        state=snap,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
    )


@router.post("/play", response_model=ReplayStateResponse)
async def play_replay(request: Request, payload: ReplaySessionRef) -> ReplayStateResponse:
    """Resume or start continuous replay playback."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    engine = manager.get_session(rid)
    snap = await engine.play()
    tail = await compute_tail_candle(engine, candle_service, state=snap)
    return ReplayStateResponse(
        state=snap,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
    )


@router.post("/pause", response_model=ReplayStateResponse)
async def pause_replay(request: Request, payload: ReplaySessionRef) -> ReplayStateResponse:
    """Pause continuous replay playback while keeping cursor unchanged."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    engine = manager.get_session(rid)
    snap = await engine.pause()
    await manager.flush_position_persist(rid)
    sm = _get_session_manager(request)
    if sm is not None and sm.active_session_id is not None and not sm.active_read_only:
        await sm.trigger_immediate_autosave()
    tail = await compute_tail_candle(engine, candle_service, state=snap)
    return ReplayStateResponse(
        state=snap,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
    )


@router.post("/step", response_model=ReplayStepResponse)
async def step_replay(request: Request, payload: ReplayStepRequest) -> ReplayStepResponse:
    """Step forward/backward or jump to next trading day's open cleanly."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    engine = manager.get_session(rid)

    if payload.next_day:
        result = await engine.next_day_open()
    elif payload.direction == "backward":
        result = await engine.step_back(steps=payload.steps, unit=payload.unit)
    else:
        result = await engine.step_forward(steps=payload.steps, unit=payload.unit)

    tail = await compute_tail_candle(engine, candle_service, state=result.state)
    ind_runtime = cast(
        "IndicatorRuntime | None", getattr(request.app.state, "indicator_runtime", None)
    )
    indicator_updates: list[IndicatorTickPoint] = []
    if ind_runtime is not None:
        if payload.direction == "backward":
            ind_runtime.invalidate_replay_cache(rid)
        else:
            indicator_updates = ind_runtime.step_replay_tick(
                replay_id=rid,
                state=result.state,
                revealed_bars=result.revealed_bars,
                tail=tail,
            )
    alert_runtime = cast(
        "AlertRuntime | None", getattr(request.app.state, "alert_runtime", None)
    )
    alert_events: list[AlertEventSchema] = []
    if alert_runtime is not None:
        if payload.direction == "backward":
            await alert_runtime.handle_replay_rewind(
                symbol=result.state.symbol,
                replay_time_utc=result.state.replay_time_utc,
                replay_id=rid,
            )
        else:
            alert_events = await alert_runtime.evaluate_replay_step(
                replay_id=rid,
                state=result.state,
                revealed_bars=result.revealed_bars,
                tail=tail,
                indicator_updates=indicator_updates,
            )
    sm = getattr(request.app.state, "session_manager", None)
    if sm is not None:
        sm.sync_active_journal_and_analytics(force=(payload.direction == "backward"))
    return ReplayStepResponse(
        state=result.state,
        revealed_bars=result.revealed_bars,
        events=result.events,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
        indicator_updates=indicator_updates,
        alert_events=alert_events,
    )


@router.post("/seek", response_model=ReplayStepResponse)
async def seek_replay(request: Request, payload: ReplaySeekRequest) -> ReplayStepResponse:
    """Jump cursor deterministically to `target_utc`."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    engine = manager.get_session(rid)
    target = ensure_utc(payload.target_utc, assume_utc_if_naive=False)
    result = await engine.seek(target)
    ind_runtime = cast(
        "IndicatorRuntime | None", getattr(request.app.state, "indicator_runtime", None)
    )
    if ind_runtime is not None:
        ind_runtime.invalidate_replay_cache(rid)
    alert_runtime = cast(
        "AlertRuntime | None", getattr(request.app.state, "alert_runtime", None)
    )
    if alert_runtime is not None:
        await alert_runtime.handle_replay_rewind(
            symbol=result.state.symbol,
            replay_time_utc=result.state.replay_time_utc,
            replay_id=rid,
        )
    sm = getattr(request.app.state, "session_manager", None)
    if sm is not None:
        sm.sync_active_journal_and_analytics(force=True)
    tail = await compute_tail_candle(engine, candle_service, state=result.state)
    return ReplayStepResponse(
        state=result.state,
        revealed_bars=result.revealed_bars,
        events=result.events,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
    )


@router.post("/speed", response_model=ReplayStateResponse)
async def set_replay_speed(request: Request, payload: ReplaySpeedRequest) -> ReplayStateResponse:
    """Update continuous playback speed preset or timeframe playback mode."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    engine = manager.get_session(rid)
    snap = await engine.set_speed(payload.speed, speed_mode=payload.speed_mode)
    tail = await compute_tail_candle(engine, candle_service, state=snap)
    return ReplayStateResponse(
        state=snap,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
    )


@router.post("/step-unit", response_model=ReplayStateResponse)
async def set_replay_step_unit(
    request: Request, payload: ReplayStepUnitRequest
) -> ReplayStateResponse:
    """Switch step granularity (`native` vs `timeframe`) and/or viewed chart timeframe."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    engine = manager.get_session(rid)
    if payload.step_unit is not None:
        snap = await engine.set_step_unit(
            payload.step_unit,
            viewed_timeframe=payload.viewed_timeframe,
        )
    elif payload.viewed_timeframe is not None:
        snap = await engine.set_viewed_timeframe(payload.viewed_timeframe)
    else:
        raise BadRequestError("Provide at least one of step_unit or viewed_timeframe.")
    sm = _get_session_manager(request)
    if sm is not None and sm.active_session_id is not None and not sm.active_read_only:
        await sm.update_chart_state(
            sm.active_session_id,
            timeframe=snap.viewed_timeframe,
        )
    tail = await compute_tail_candle(engine, candle_service, state=snap)
    return ReplayStateResponse(
        state=snap,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
    )


@router.post("/stop", response_model=ReplayStateResponse)
async def stop_replay(request: Request, payload: ReplaySessionRef) -> ReplayStateResponse:
    """Stop active replay session and persist its final cursor position."""
    manager = _get_replay_manager(request)
    rid = _ensure_session_replay(request, payload.replay_id)
    sm = _get_session_manager(request)
    if sm is not None and sm.active_replay_id == rid:
        closed_rec = await sm.close_active_session()
        if closed_rec is None:
            raise BadRequestError("Replay session could not be stopped.")
        raise BadRequestError(
            "Use POST /api/v1/sessions/close-active to exit an active trading session."
        )
    engine = manager.get_session(rid)
    tfs = engine.available_timeframes()
    snap = await manager.stop_session(rid)
    ind_runtime = cast(
        "IndicatorRuntime | None", getattr(request.app.state, "indicator_runtime", None)
    )
    if ind_runtime is not None:
        ind_runtime.invalidate_replay_cache(rid)
    if snap is None:
        raise BadRequestError("Replay session could not be stopped.")
    return ReplayStateResponse(state=snap, tail_candle=None, available_timeframes=tfs)


@router.get("/state", response_model=ReplaySessionSnapshotResponse)
async def get_replay_state(
    request: Request,
    replay_id: Annotated[str | None, Query()] = None,
    symbol: Annotated[str | None, Query()] = None,
) -> ReplaySessionSnapshotResponse:
    """Fetch active replay state snapshot (by `replay_id` or `symbol`) and last position."""
    manager = _get_replay_manager(request)
    candle_service = _get_candle_service(request)
    sm = _get_session_manager(request)
    active_session_replay_id = sm.active_replay_id if sm is not None else None

    engine: ReplayEngine | None = None
    if replay_id is not None:
        engine = manager.get_session(replay_id)
    elif symbol is not None:
        candidate = manager.get_active_for_symbol(symbol)
        if candidate is not None and candidate.snapshot().replay_id != active_session_replay_id:
            engine = candidate
    else:
        for state in manager.list_sessions():
            if state.replay_id != active_session_replay_id:
                engine = manager.get_session(state.replay_id)
                break

    sym_lookup = (
        symbol.strip().upper() if symbol else (engine.snapshot().symbol if engine else None)
    )
    last_pos = manager.get_last_position(sym_lookup) if sym_lookup else None

    if engine is None:
        return ReplaySessionSnapshotResponse(
            active=False,
            state=None,
            tail_candle=None,
            available_timeframes=[],
            last_position=last_pos,
        )

    snap = engine.snapshot()
    tail = await compute_tail_candle(engine, candle_service, state=snap)
    return ReplaySessionSnapshotResponse(
        active=True,
        state=snap,
        tail_candle=tail,
        available_timeframes=engine.available_timeframes(),
        last_position=last_pos,
    )


@router.get("/last-position", response_model=ReplayLastPositionResponse)
async def get_last_replay_position(
    request: Request,
    symbol: Annotated[str, Query(min_length=1)],
) -> ReplayLastPositionResponse:
    """Return the persisted last replay cursor position for `symbol`."""
    manager = _get_replay_manager(request)
    cleaned = symbol.strip().upper()
    return ReplayLastPositionResponse(
        symbol=cleaned,
        position=manager.get_last_position(cleaned),
    )
