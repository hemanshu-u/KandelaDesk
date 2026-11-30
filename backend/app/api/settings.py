"""Application settings REST router (`/api/v1/settings`)."""

from __future__ import annotations

from typing import cast

from fastapi import APIRouter, Depends, Request

from app.api.deps import require_auth
from app.api.schemas import AppSettingsResponse, UpdateDisplayTimezoneRequest
from app.db.repositories import SettingsRepository

router = APIRouter(prefix="/settings", tags=["settings"], dependencies=[Depends(require_auth)])


def _build_settings_response(repo: SettingsRepository) -> AppSettingsResponse:
    anchor = repo.get_daily_candle_anchor()
    return AppSettingsResponse(
        display_timezone=repo.get_display_timezone(),
        daily_candle_anchor=anchor,
        daily_candle_anchor_label=anchor.display_label,
        ui_theme=repo.get_ui_theme(),
        values=repo.get_all(),
    )


@router.get("", response_model=AppSettingsResponse)
async def get_settings(request: Request) -> AppSettingsResponse:
    """Return persisted application settings including active display timezone and anchor."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    return _build_settings_response(repo)


@router.put("/display-timezone", response_model=AppSettingsResponse)
async def update_display_timezone(
    payload: UpdateDisplayTimezoneRequest,
    request: Request,
) -> AppSettingsResponse:
    """Validate and persist the user's preferred IANA display timezone."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    repo.set_display_timezone(payload.display_timezone)
    return _build_settings_response(repo)
