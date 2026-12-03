"""REST API routes for Phase 10 `/api/v1/journal` (annotations editable on ended sessions)."""

from __future__ import annotations

from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse

from app.analytics.service import AnalyticsService
from app.api.deps import require_auth
from app.core.errors import NotFoundError
from app.journal.models import (
    JournalDeleteResponse,
    JournalListResponse,
    JournalScreenshotUploadRequest,
    JournalTagSuggestionsResponse,
    SessionReviewRecord,
    SessionReviewResponse,
    SessionReviewUpsertRequest,
    TradeJournalEntry,
    TradeJournalUpsertRequest,
)
from app.journal.repository import JournalRepository

router = APIRouter(
    prefix="/journal",
    tags=["journal"],
    dependencies=[Depends(require_auth)],
)


def _get_journal_repo(request: Request) -> JournalRepository:
    return cast(JournalRepository, request.app.state.journal_repo)


def _invalidate_session_analytics(request: Request, session_id: str) -> None:
    svc = cast(AnalyticsService | None, getattr(request.app.state, "analytics_service", None))
    if svc is not None:
        svc.invalidate_session(session_id)


@router.get("/tags/suggestions", response_model=JournalTagSuggestionsResponse)
async def list_journal_tag_suggestions(
    request: Request,
    session_id: Annotated[str | None, Query()] = None,
) -> JournalTagSuggestionsResponse:
    """Return distinct tags, setup labels, and emotions for autocomplete."""
    return _get_journal_repo(request).list_tag_suggestions(session_id=session_id)


@router.get("/sessions/{session_id}", response_model=JournalListResponse)
async def list_session_journal(
    request: Request,
    session_id: str,
    include_hidden: Annotated[bool, Query()] = False,
    tag: Annotated[str | None, Query()] = None,
    emotion: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query()] = None,
) -> JournalListResponse:
    """List trade journal annotations and session review (filterable by tag/emotion/search)."""
    return _get_journal_repo(request).list_entries(
        session_id,
        include_hidden=include_hidden,
        tag=tag,
        emotion=emotion,
        search=search,
    )


@router.get(
    "/sessions/{session_id}/positions/{position_id}",
    response_model=TradeJournalEntry,
)
async def get_trade_journal_entry(
    request: Request,
    session_id: str,
    position_id: str,
) -> TradeJournalEntry:
    """Fetch a single visible trade journal annotation."""
    entry = _get_journal_repo(request).get_entry(session_id, position_id, include_hidden=False)
    if entry is None:
        raise NotFoundError(
            f"Journal entry for position {position_id!r} not found.",
            details={"session_id": session_id, "position_id": position_id},
        )
    return entry


@router.put(
    "/sessions/{session_id}/positions/{position_id}",
    response_model=TradeJournalEntry,
)
async def upsert_trade_journal_entry(
    request: Request,
    session_id: str,
    position_id: str,
    payload: TradeJournalUpsertRequest,
) -> TradeJournalEntry:
    """Create or update trade journal annotations (allowed on ended read-only sessions)."""
    entry = _get_journal_repo(request).upsert_entry(
        session_id,
        position_id,
        note=payload.note,
        tags=payload.tags,
        emotion=payload.emotion,
        confidence_rating=payload.confidence_rating,
        clear_rating=payload.clear_rating,
        setup_label=payload.setup_label,
        mistakes=payload.mistakes,
    )
    _invalidate_session_analytics(request, session_id)
    return entry


@router.delete(
    "/sessions/{session_id}/positions/{position_id}",
    response_model=JournalDeleteResponse,
)
async def delete_trade_journal_entry(
    request: Request,
    session_id: str,
    position_id: str,
) -> JournalDeleteResponse:
    """Delete a trade journal entry and its screenshot files (allowed on ended sessions)."""
    deleted = _get_journal_repo(request).delete_entry(session_id, position_id)
    _invalidate_session_analytics(request, session_id)
    return JournalDeleteResponse(
        deleted=deleted,
        session_id=session_id,
        position_id=position_id,
    )


@router.post(
    "/sessions/{session_id}/positions/{position_id}/screenshots",
    response_model=TradeJournalEntry,
)
async def upload_trade_screenshot(
    request: Request,
    session_id: str,
    position_id: str,
    payload: JournalScreenshotUploadRequest,
) -> TradeJournalEntry:
    """Attach a size-capped compressed PNG/WebP chart screenshot to a journal entry."""
    entry, _ = _get_journal_repo(request).add_screenshot(
        session_id,
        position_id,
        image_base64=payload.image_base64,
        mime=payload.mime,
        width=payload.width,
        height=payload.height,
        caption=payload.caption,
        captured_at_utc=payload.captured_at_utc,
    )
    _invalidate_session_analytics(request, session_id)
    return entry


@router.get(
    "/sessions/{session_id}/positions/{position_id}/screenshots/{screenshot_id}",
)
async def get_trade_screenshot_file(
    request: Request,
    session_id: str,
    position_id: str,
    screenshot_id: str,
) -> FileResponse:
    """Serve stored screenshot image bytes cleanly with token auth."""
    file_path, mime = _get_journal_repo(request).get_screenshot_file(
        session_id, position_id, screenshot_id
    )
    return FileResponse(path=file_path, media_type=mime)


@router.delete(
    "/sessions/{session_id}/positions/{position_id}/screenshots/{screenshot_id}",
    response_model=TradeJournalEntry,
)
async def delete_trade_screenshot(
    request: Request,
    session_id: str,
    position_id: str,
    screenshot_id: str,
) -> TradeJournalEntry:
    """Remove a screenshot reference and unlink its file from the session folder."""
    entry = _get_journal_repo(request).delete_screenshot(
        session_id, position_id, screenshot_id
    )
    _invalidate_session_analytics(request, session_id)
    return entry


@router.get("/sessions/{session_id}/review", response_model=SessionReviewResponse)
async def get_session_review(
    request: Request,
    session_id: str,
) -> SessionReviewResponse:
    """Fetch session-level review note and rating if any."""
    rev = _get_journal_repo(request).get_review(session_id)
    return SessionReviewResponse(session_id=session_id, review=rev)


@router.put("/sessions/{session_id}/review", response_model=SessionReviewRecord)
async def upsert_session_review(
    request: Request,
    session_id: str,
    payload: SessionReviewUpsertRequest,
) -> SessionReviewRecord:
    """Save or update session-level review note & rating (allowed on ended sessions)."""
    rev = _get_journal_repo(request).upsert_review(
        session_id,
        note=payload.note,
        rating=payload.rating,
        clear_rating=payload.clear_rating,
        tags=payload.tags,
    )
    _invalidate_session_analytics(request, session_id)
    return rev
