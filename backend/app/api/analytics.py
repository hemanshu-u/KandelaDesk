"""REST API routes for Phase 10 `/api/v1/analytics` and full streamed exports."""

from __future__ import annotations

import base64
import binascii
import os
import re
from pathlib import Path
from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import StreamingResponse

from app.analytics.export import (
    iter_equity_csv_chunks,
    iter_trades_csv_chunks,
    serialize_full_results_json,
)
from app.analytics.models import (
    AnalyticsSettingsSchema,
    CompareSessionsRequest,
    CompareSessionsResponse,
    ExportCopyRequest,
    ExportCopyResponse,
    SessionAnalyticsResponse,
    StrategyListAnalyticsResponse,
    UpdateAnalyticsSettingsRequest,
)
from app.analytics.service import AnalyticsService
from app.analytics.settings_repo import AnalyticsSettingsRepository
from app.api.deps import require_auth
from app.core.config import Settings
from app.core.errors import BadRequestError
from app.core.paths import AstraPaths
from app.db.repositories import SettingsRepository
from app.journal.repository import JournalRepository

router = APIRouter(
    prefix="/analytics",
    tags=["analytics"],
    dependencies=[Depends(require_auth)],
)

_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
MAX_EXPORT_COPY_BYTES = 25 * 1024 * 1024


def _get_analytics_service(request: Request) -> AnalyticsService:
    return cast(AnalyticsService, request.app.state.analytics_service)


def _get_analytics_settings_repo(request: Request) -> AnalyticsSettingsRepository:
    return cast(AnalyticsSettingsRepository, request.app.state.analytics_settings_repo)


def _get_journal_repo(request: Request) -> JournalRepository:
    return cast(JournalRepository, request.app.state.journal_repo)


def _get_settings_repo(request: Request) -> SettingsRepository:
    return cast(SettingsRepository, request.app.state.settings_repo)


def _get_exports_dir(request: Request) -> Path:
    paths = cast(AstraPaths | None, getattr(request.app.state, "paths", None))
    if paths is None:
        settings = cast(Settings, request.app.state.settings)
        paths = settings.resolve_paths()
    paths.exports_dir.mkdir(parents=True, exist_ok=True)
    return paths.exports_dir


def _sanitize_export_filename(raw_name: str, fallback: str) -> str:
    leaf = Path(raw_name).name.strip()
    cleaned = _SAFE_FILENAME_RE.sub("_", leaf).strip("._")
    if not cleaned or ".." in cleaned:
        return fallback
    return cleaned[:160]


@router.get("/settings", response_model=AnalyticsSettingsSchema)
async def get_analytics_settings(request: Request) -> AnalyticsSettingsSchema:
    """Return configured UTC trading session windows, mistakes checklist, and RF rate."""
    return _get_analytics_settings_repo(request).get_settings()


@router.put("/settings", response_model=AnalyticsSettingsSchema)
async def update_analytics_settings(
    request: Request,
    payload: UpdateAnalyticsSettingsRequest,
) -> AnalyticsSettingsSchema:
    """Update analytics session windows, mistakes checklist, or risk-free rate."""
    repo = _get_analytics_settings_repo(request)
    updated = repo.update_settings(
        session_windows=payload.session_windows,
        mistakes_checklist=payload.mistakes_checklist,
        risk_free_rate_annual=payload.risk_free_rate_annual,
    )
    _get_analytics_service(request).invalidate_all()
    return updated


@router.get("/sessions/{session_id}", response_model=SessionAnalyticsResponse)
async def get_session_analytics(
    request: Request,
    session_id: str,
    max_points: Annotated[int, Query(ge=20, le=5000)] = 600,
) -> SessionAnalyticsResponse:
    """Return complete Decimal analytics, risk metrics, breakdowns, and series for a session."""
    svc = _get_analytics_service(request)
    return svc.get_session_analytics(session_id, max_points=max_points)


@router.get("/strategies", response_model=StrategyListAnalyticsResponse)
async def get_strategy_aggregates(
    request: Request,
    include_archived: Annotated[bool, Query()] = False,
) -> StrategyListAnalyticsResponse:
    """Return per-strategy rollup metrics and all-sessions portfolio totals."""
    svc = _get_analytics_service(request)
    return svc.list_strategy_aggregates(include_archived=include_archived)


@router.get("/strategies/{strategy_name}", response_model=SessionAnalyticsResponse)
async def get_strategy_analytics(
    request: Request,
    strategy_name: str,
    include_archived: Annotated[bool, Query()] = False,
    max_points: Annotated[int, Query(ge=20, le=5000)] = 600,
) -> SessionAnalyticsResponse:
    """Return aggregated analytics report across all sessions of `strategy_name`."""
    svc = _get_analytics_service(request)
    return svc.get_strategy_analytics(
        strategy_name,
        include_archived=include_archived,
        max_points=max_points,
    )


@router.get("/all", response_model=SessionAnalyticsResponse)
async def get_all_sessions_analytics(
    request: Request,
    include_archived: Annotated[bool, Query()] = False,
    max_points: Annotated[int, Query(ge=20, le=5000)] = 600,
) -> SessionAnalyticsResponse:
    """Return portfolio analytics across all non-archived sessions."""
    svc = _get_analytics_service(request)
    return svc.get_all_sessions_analytics(
        include_archived=include_archived,
        max_points=max_points,
    )


@router.post("/compare", response_model=CompareSessionsResponse)
async def compare_sessions(
    request: Request,
    payload: CompareSessionsRequest,
) -> CompareSessionsResponse:
    """Compare 2+ sessions (or all of a strategy) with normalized equity curves & highlights."""
    svc = _get_analytics_service(request)
    return svc.compare_sessions(
        session_ids=payload.session_ids,
        strategy_name=payload.strategy_name,
    )


@router.get("/sessions/{session_id}/export/trades.csv")
async def export_session_trades_csv(
    request: Request,
    session_id: str,
) -> StreamingResponse:
    """Stream ALL closed trades (not just paged UI rows) with exact Decimal strings as CSV."""
    svc = _get_analytics_service(request)
    ds = svc.load_session_dataset(session_id)
    journal = _get_journal_repo(request).list_entries(session_id)
    tz = _get_settings_repo(request).get_display_timezone()
    fname = _sanitize_export_filename(f"{ds.record.name}_trades.csv", "trades.csv")
    return StreamingResponse(
        iter_trades_csv_chunks(
            session_id=session_id,
            trades=ds.trades,
            journal=journal,
            display_timezone=tz,
        ),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@router.get("/sessions/{session_id}/export/equity.csv")
async def export_session_equity_csv(
    request: Request,
    session_id: str,
) -> StreamingResponse:
    """Stream full equity, balance, drawdown, and return curve points as CSV."""
    svc = _get_analytics_service(request)
    ds = svc.load_session_dataset(session_id)
    tz = _get_settings_repo(request).get_display_timezone()
    fname = _sanitize_export_filename(f"{ds.record.name}_equity.csv", "equity.csv")
    return StreamingResponse(
        iter_equity_csv_chunks(
            session_id=session_id,
            equity_points=ds.equity_points,
            starting_balance=ds.starting_balance,
            display_timezone=tz,
        ),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@router.get("/sessions/{session_id}/export/results.json")
async def export_session_results_json(
    request: Request,
    session_id: str,
) -> Response:
    """Export complete JSON results including analytics, ALL trades, journals & review."""
    svc = _get_analytics_service(request)
    ds = svc.load_session_dataset(session_id)
    rep = svc.get_session_analytics(session_id, max_points=5000)
    journal = _get_journal_repo(request).list_entries(session_id)
    body = serialize_full_results_json(analytics=rep, trades=ds.trades, journal=journal)
    fname = _sanitize_export_filename(f"{ds.record.name}_results.json", "results.json")
    return Response(
        content=body,
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@router.post("/exports/copy", response_model=ExportCopyResponse)
async def copy_export_to_app_folder(
    request: Request,
    payload: ExportCopyRequest,
) -> ExportCopyResponse:
    """Write a verified copy of an exported report cleanly into `%APPDATA%/TradingAstra/exports`."""
    exports_dir = _get_exports_dir(request)
    safe_name = _sanitize_export_filename(payload.filename, "export_report.txt")
    target = (exports_dir / safe_name).resolve()
    if target.parent != exports_dir.resolve():
        raise BadRequestError("Invalid export filename.")

    if payload.content_base64 is not None:
        if len(payload.content_base64) > MAX_EXPORT_COPY_BYTES * 2:
            raise BadRequestError("Export artifact exceeds maximum size limit.")
        try:
            raw = base64.b64decode(payload.content_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise BadRequestError("Invalid base64 payload for export copy.") from exc
    elif payload.content_text is not None:
        raw = payload.content_text.encode("utf-8")
    else:
        raise BadRequestError("Either content_base64 or content_text must be provided.")

    if len(raw) > MAX_EXPORT_COPY_BYTES:
        raise BadRequestError("Export artifact exceeds maximum size limit.")

    tmp_path = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    try:
        with open(tmp_path, "wb") as fh:
            fh.write(raw)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    return ExportCopyResponse(
        ok=True,
        filename=safe_name,
        path=str(target),
        size_bytes=len(raw),
    )
