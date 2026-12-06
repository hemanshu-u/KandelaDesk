"""REST API routes and WebSocket broadcaster for Phase 5 `/api/v1/sessions` & templates."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import require_auth
from app.api.replay import compute_tail_candle
from app.api.schemas import ReplayStateResponse
from app.candles import CandleService
from app.core.constants import (
    WS_CHANNEL_SESSION_END_OF_RANGE,
    WS_CHANNEL_SESSION_FINISHED,
    WS_CHANNEL_SESSION_STATE,
)
from app.core.timeframes import utc_now_ms
from app.sessions import (
    SessionEndReason,
    SessionManager,
    SessionRecord,
    SessionSortField,
    SessionStatus,
    SessionSummary,
    SessionTemplateRecord,
)
from app.sessions.schemas import (
    SessionActiveResponse,
    SessionChartStateUpdateRequest,
    SessionCreateRequest,
    SessionCreateResponse,
    SessionDeleteResponse,
    SessionDetailResponse,
    SessionDuplicateRequest,
    SessionEndRequest,
    SessionEndResponse,
    SessionListResponse,
    SessionOpenResponse,
    SessionRangeCheckRequest,
    SessionRangeCheckResponse,
    SessionSaveResponse,
    SessionTemplateCreateRequest,
    SessionTemplateDeleteResponse,
    SessionTemplateListResponse,
    SessionTemplateUpdateRequest,
    SessionUpdateRequest,
    WsSessionEndOfRangePayload,
    WsSessionFinishedPayload,
    WsSessionStatePayload,
)
from app.trading.schemas import TradingStateResponse
from app.ws.hub import WebSocketHub

router = APIRouter(
    prefix="/sessions", tags=["sessions"], dependencies=[Depends(require_auth)]
)
templates_router = APIRouter(
    prefix="/session-templates",
    tags=["session-templates"],
    dependencies=[Depends(require_auth)],
)


class SessionWsBroadcaster:
    """Broadcasts `session.state`, `session.end_of_range`, and `session.finished` envelopes."""

    def __init__(self, ws_hub: WebSocketHub) -> None:
        self._ws_hub = ws_hub

    async def on_session_state(
        self,
        session: SessionRecord,
        read_only: bool,
        saved_at_utc: datetime | None,
        state_version: int,
    ) -> None:
        """Broadcast `session.state` update with autosave timestamp."""
        payload = WsSessionStatePayload(
            session=session,
            read_only=read_only,
            saved_at_utc=saved_at_utc,
            state_version=state_version,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_SESSION_STATE,
                "channel": WS_CHANNEL_SESSION_STATE,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )

    async def on_end_of_range(
        self,
        session_id: str,
        replay_id: str,
        cursor_utc: datetime,
        open_trades_count: int,
    ) -> None:
        """Prompt UI when simulation reaches the end of the session date range."""
        payload = WsSessionEndOfRangePayload(
            session_id=session_id,
            replay_id=replay_id,
            cursor_utc=cursor_utc,
            open_trades_count=open_trades_count,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_SESSION_END_OF_RANGE,
                "channel": WS_CHANNEL_SESSION_END_OF_RANGE,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )

    async def on_session_finished(
        self,
        session: SessionRecord,
        end_reason: SessionEndReason,
        summary: SessionSummary,
    ) -> None:
        """Broadcast final read-only results summary when challenge/wipeout/end triggers."""
        payload = WsSessionFinishedPayload(
            session=session,
            end_reason=end_reason,
            summary=summary,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_SESSION_FINISHED,
                "channel": WS_CHANNEL_SESSION_FINISHED,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )


def _get_session_manager(request: Request) -> SessionManager:
    return cast(SessionManager, request.app.state.session_manager)


def _get_candle_service(request: Request) -> CandleService:
    return cast(CandleService, request.app.state.candle_service)


@router.get("", response_model=SessionListResponse)
def list_sessions(
    request: Request,
    status: Annotated[SessionStatus | None, Query()] = None,
    strategy: Annotated[str | None, Query()] = None,
    symbol: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query()] = None,
    include_archived: Annotated[bool, Query()] = False,
    sort_by: Annotated[SessionSortField, Query()] = SessionSortField.LAST_OPENED,
    sort_desc: Annotated[bool, Query()] = True,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> SessionListResponse:
    """List backtest sessions with filtering, sorting, pagination & KPI summary."""
    sm = _get_session_manager(request)
    items, total, stats = sm.list_sessions(
        status=status,
        strategy=strategy,
        symbol=symbol,
        search=search,
        include_archived=include_archived,
        sort_by=sort_by,
        sort_desc=sort_desc,
        limit=limit,
        offset=offset,
    )
    return SessionListResponse(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
        sort_by=sort_by,
        sort_desc=sort_desc,
        filter_status=status,
        stats=stats,
        active_session_id=sm.active_session_id,
    )


@router.get("/active", response_model=SessionActiveResponse)
async def get_active_session(request: Request) -> SessionActiveResponse:
    """Return currently open session reference, if any."""
    sm = _get_session_manager(request)
    if sm.active_session_id is None:
        return SessionActiveResponse(active=False)
    rec = sm.get_session_detail(sm.active_session_id)[0]
    return SessionActiveResponse(
        active=True,
        session=rec,
        read_only=sm.active_read_only,
        replay_id=sm.active_replay_id,
        runtime_id=sm.active_runtime_id,
        saved_at_utc=sm.last_saved_at_utc,
        state_version=sm.last_state_version,
        chart_state=sm.active_chart_state(),
    )


@router.post("/range-check", response_model=SessionRangeCheckResponse)
async def check_session_range(
    request: Request, payload: SessionRangeCheckRequest
) -> SessionRangeCheckResponse:
    """Check range bounds, gap/duration warnings & 1-lot quote margin estimate for Wizard."""
    sm = _get_session_manager(request)
    sym, first_utc, last_utc, has_bars, warnings, quote = await sm.check_range_and_quote(
        symbol=payload.symbol,
        date_range_start_utc=payload.date_range_start_utc,
        date_range_end_utc=payload.date_range_end_utc,
        replay_start_utc=payload.replay_start_utc,
        currency=payload.currency,
        leverage=payload.leverage,
        conversion_rates=payload.conversion_rates,
    )
    return SessionRangeCheckResponse(
        symbol=sym,
        first_bar_utc=first_utc,
        last_bar_utc=last_utc,
        has_bars_in_range=has_bars,
        warnings=warnings,
        quote_preview=quote,
    )


@router.post("/close-active", response_model=SessionActiveResponse)
async def close_active_session(request: Request) -> SessionActiveResponse:
    """Save (if writable) and close currently open session cleanly."""
    sm = _get_session_manager(request)
    closed = await sm.close_active_session()
    return SessionActiveResponse(active=False, session=closed)


@router.post("", response_model=SessionCreateResponse)
async def create_session(
    request: Request, payload: SessionCreateRequest
) -> SessionCreateResponse:
    """Validate wizard inputs strictly and persist a new draft session."""
    sm = _get_session_manager(request)
    rec, warnings = await sm.create_session(payload)
    return SessionCreateResponse(session=rec, warnings=warnings)


@router.get("/{session_id}", response_model=SessionDetailResponse)
def get_session_detail(request: Request, session_id: str) -> SessionDetailResponse:
    """Fetch single session metadata, persisted closed trades & downsampled equity curve."""
    sm = _get_session_manager(request)
    rec, trades, equity, cur_ver, changed = sm.get_session_detail(session_id)
    return SessionDetailResponse(
        session=rec,
        trades=trades,
        equity_curve=equity,
        current_data_version=cur_ver,
        data_version_changed=changed,
    )


@router.patch("/{session_id}", response_model=SessionRecord)
def update_session_metadata(
    request: Request, session_id: str, payload: SessionUpdateRequest
) -> SessionRecord:
    """Update editable session metadata (rename, strategy, notes, tags)."""
    sm = _get_session_manager(request)
    return sm.update_session_metadata(
        session_id,
        name=payload.name,
        strategy_name=payload.strategy_name,
        notes=payload.notes,
        tags=payload.tags,
    )


@router.put("/{session_id}/chart-state")
async def update_session_chart_state(
    request: Request, session_id: str, payload: SessionChartStateUpdateRequest
) -> dict[str, Any]:
    """Update and autosave chart timeframe/scale/viewport for an active open session."""
    sm = _get_session_manager(request)
    state = await sm.update_chart_state(
        session_id,
        timeframe=payload.timeframe,
        scale_mode=payload.scale_mode,
        auto_scale=payload.auto_scale,
        invert_scale=payload.invert_scale,
        visible_from_sec=payload.visible_from_sec,
        visible_to_sec=payload.visible_to_sec,
        ticket_prefs=payload.ticket_prefs,
        colors=payload.colors,
        legend=payload.legend,
        chart_template_id=payload.chart_template_id,
        chart_template_name=payload.chart_template_name,
        clear_chart_template=bool(payload.clear_chart_template),
    )
    return {"session_id": session_id, "chart_state": state}


@router.post("/{session_id}/open", response_model=SessionOpenResponse)
async def open_session(request: Request, session_id: str) -> SessionOpenResponse:
    """Open, resume, or inspect (read-only if ended) a session, closing any previous open one."""
    sm = _get_session_manager(request)
    cs = _get_candle_service(request)
    rec, read_only, warnings, eng, rt, chart_state = await sm.open_session(session_id)
    r_snap = eng.snapshot()
    tail = await compute_tail_candle(eng, cs, state=r_snap)
    return SessionOpenResponse(
        session=rec,
        read_only=read_only,
        warnings=warnings,
        replay_state=ReplayStateResponse(
            state=r_snap,
            tail_candle=tail,
            available_timeframes=eng.available_timeframes(),
        ),
        trading_state=TradingStateResponse.model_validate(
            rt.build_state_payload(replay_seq=r_snap.seq)
        ),
        chart_state=chart_state,
        saved_at_utc=sm.last_saved_at_utc,
        state_version=sm.last_state_version,
    )


@router.post("/{session_id}/save", response_model=SessionSaveResponse)
async def save_session(request: Request, session_id: str) -> SessionSaveResponse:
    """Save active session state explicitly (blocked with `session_read_only` if ended)."""
    sm = _get_session_manager(request)
    rec, saved_at, ver, mode = await sm.save_session(session_id)
    return SessionSaveResponse(
        session=rec, saved_at_utc=saved_at, state_version=ver, storage_mode=mode
    )


@router.post("/{session_id}/pause", response_model=SessionRecord)
async def pause_session(request: Request, session_id: str) -> SessionRecord:
    """Pause playback cleanly and persist checkpoint state."""
    sm = _get_session_manager(request)
    return await sm.pause_session(session_id)


@router.post("/{session_id}/end", response_model=SessionEndResponse)
async def end_session(
    request: Request,
    session_id: str,
    payload: SessionEndRequest | None = None,
) -> SessionEndResponse:
    """Finalize session, compute summary, lock runtime, and mark read-only."""
    sm = _get_session_manager(request)
    req = payload or SessionEndRequest()
    rec, summary, trades, equity = await sm.end_session(
        session_id,
        close_open_positions=req.close_open_positions,
        cancel_pending_orders=req.cancel_pending_orders,
        end_reason=req.end_reason,
    )
    return SessionEndResponse(
        session=rec, summary=summary, trades=trades, equity_curve=equity
    )


@router.post("/{session_id}/duplicate", response_model=SessionCreateResponse)
async def duplicate_session(
    request: Request,
    session_id: str,
    payload: SessionDuplicateRequest | None = None,
) -> SessionCreateResponse:
    """Duplicate session configuration into a clean draft session (zero trades/state)."""
    sm = _get_session_manager(request)
    req = payload or SessionDuplicateRequest()
    rec, warnings = await sm.duplicate_session(
        session_id,
        name=req.name,
        strategy_name=req.strategy_name,
        copy_period=req.copy_period,
        copy_drawings=req.copy_drawings,
        copy_indicators=req.copy_indicators,
        copy_alerts=req.copy_alerts,
        copy_chart_template=req.copy_chart_template,
        copy_journal=req.copy_journal,
        copy_journal_screenshots=req.copy_journal_screenshots,
        date_range_start_utc=req.date_range_start_utc,
        date_range_end_utc=req.date_range_end_utc,
        replay_start_utc=req.replay_start_utc,
    )
    return SessionCreateResponse(session=rec, warnings=warnings)


@router.post("/{session_id}/archive", response_model=SessionRecord)
async def archive_session(request: Request, session_id: str) -> SessionRecord:
    """Archive a session (saving & closing first if active)."""
    sm = _get_session_manager(request)
    return await sm.archive_session(session_id)


@router.post("/{session_id}/unarchive", response_model=SessionRecord)
async def unarchive_session(request: Request, session_id: str) -> SessionRecord:
    """Restore an archived session back to its prior status."""
    sm = _get_session_manager(request)
    return await sm.unarchive_session(session_id)


@router.delete("/{session_id}", response_model=SessionDeleteResponse)
async def delete_session(request: Request, session_id: str) -> SessionDeleteResponse:
    """Delete a session, its trades/equity rows, and any compressed state files."""
    sm = _get_session_manager(request)
    deleted = await sm.delete_session(session_id)
    return SessionDeleteResponse(session_id=session_id, deleted=deleted)


# ----------------------------------------------------------------------
# Session Templates Routes (`/api/v1/session-templates`)
# ----------------------------------------------------------------------
@templates_router.get("", response_model=SessionTemplateListResponse)
async def list_session_templates(request: Request) -> SessionTemplateListResponse:
    """List saved strategy setup templates."""
    sm = _get_session_manager(request)
    return SessionTemplateListResponse(templates=sm.list_templates())


@templates_router.post("", response_model=SessionTemplateRecord)
async def create_session_template(
    request: Request, payload: SessionTemplateCreateRequest
) -> SessionTemplateRecord:
    """Create a reusable session setup template (excluding symbol & dates)."""
    sm = _get_session_manager(request)
    return sm.create_template(
        name=payload.name,
        config=payload.config,
        is_default=payload.is_default,
    )


@templates_router.patch("/{template_id}", response_model=SessionTemplateRecord)
async def update_session_template(
    request: Request, template_id: str, payload: SessionTemplateUpdateRequest
) -> SessionTemplateRecord:
    """Update template name, settings, or default flag."""
    sm = _get_session_manager(request)
    return sm.update_template(
        template_id,
        name=payload.name,
        config=payload.config,
        is_default=payload.is_default,
    )


@templates_router.post("/{template_id}/set-default", response_model=SessionTemplateRecord)
async def set_default_session_template(
    request: Request, template_id: str
) -> SessionTemplateRecord:
    """Mark `template_id` as the default setup template."""
    sm = _get_session_manager(request)
    return sm.update_template(template_id, is_default=True)


@templates_router.delete("/{template_id}", response_model=SessionTemplateDeleteResponse)
async def delete_session_template(
    request: Request, template_id: str
) -> SessionTemplateDeleteResponse:
    """Delete a session template by ID."""
    sm = _get_session_manager(request)
    return SessionTemplateDeleteResponse(
        template_id=template_id, deleted=sm.delete_template(template_id)
    )
