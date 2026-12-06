"""Application settings REST router (`/api/v1/settings`)."""

from __future__ import annotations

from typing import cast

from fastapi import APIRouter, Depends, Request

from app.analytics.models import AnalyticsSettingsSchema
from app.analytics.service import AnalyticsService
from app.analytics.settings_repo import AnalyticsSettingsRepository
from app.api.deps import require_auth
from app.api.schemas import (
    AppSettingsResponse,
    ChartSymbolPrefsResponse,
    DailyCandleAnchorPresetItem,
    DailyCandleAnchorSettingsResponse,
    TradingSettingsSchema,
    UpdateChartSymbolPrefsRequest,
    UpdateDailyCandleAnchorRequest,
    UpdateDisplayTimezoneRequest,
    UpdateTradingSettingsRequest,
    UpdateUiThemeRequest,
)
from app.candles import CandleService
from app.core.anchors import DAILY_ANCHOR_PRESETS, DailyCandleAnchor
from app.core.errors import BadRequestError
from app.core.timeframes import Timeframe
from app.db.repositories import SettingsRepository

router = APIRouter(prefix="/settings", tags=["settings"], dependencies=[Depends(require_auth)])


def _build_settings_response(
    repo: SettingsRepository,
    analytics_repo: AnalyticsSettingsRepository | None = None,
) -> AppSettingsResponse:
    anchor = repo.get_daily_candle_anchor()
    analytics_cfg = (
        analytics_repo.get_settings()
        if analytics_repo is not None
        else AnalyticsSettingsSchema()
    )
    return AppSettingsResponse(
        display_timezone=repo.get_display_timezone(),
        daily_candle_anchor=anchor,
        daily_candle_anchor_label=anchor.display_label,
        ui_theme=repo.get_ui_theme(),
        trading=TradingSettingsSchema.model_validate(repo.get_trading_settings()),
        analytics=analytics_cfg,
        values=repo.get_all(),
    )


@router.get("", response_model=AppSettingsResponse)
async def get_settings(request: Request) -> AppSettingsResponse:
    """Return persisted application settings including active display timezone and anchor."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    arepo = cast(
        AnalyticsSettingsRepository | None,
        getattr(request.app.state, "analytics_settings_repo", None),
    )
    return _build_settings_response(repo, arepo)


@router.put("/display-timezone", response_model=AppSettingsResponse)
async def update_display_timezone(
    payload: UpdateDisplayTimezoneRequest,
    request: Request,
) -> AppSettingsResponse:
    """Validate and persist the user's preferred IANA display timezone."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    arepo = cast(
        AnalyticsSettingsRepository | None,
        getattr(request.app.state, "analytics_settings_repo", None),
    )
    repo.set_display_timezone(payload.display_timezone)
    asvc = cast(
        AnalyticsService | None,
        getattr(request.app.state, "analytics_service", None),
    )
    if asvc is not None:
        asvc.invalidate_all()
    return _build_settings_response(repo, arepo)


@router.get("/daily-candle-anchor", response_model=DailyCandleAnchorSettingsResponse)
async def get_daily_candle_anchor(request: Request) -> DailyCandleAnchorSettingsResponse:
    """Return active daily candle anchor alongside named presets."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    anchor = repo.get_daily_candle_anchor()
    presets = [
        DailyCandleAnchorPresetItem(name=name, anchor=preset)
        for name, preset in DAILY_ANCHOR_PRESETS.items()
    ]
    return DailyCandleAnchorSettingsResponse(
        anchor=anchor,
        label=anchor.display_label,
        presets=presets,
    )


@router.put("/daily-candle-anchor", response_model=AppSettingsResponse)
async def update_daily_candle_anchor(
    payload: UpdateDailyCandleAnchorRequest,
    request: Request,
) -> AppSettingsResponse:
    """Validate and persist the daily candle anchor, invalidating anchor-aligned caches."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    candle_service = cast(CandleService, request.app.state.candle_service)

    if payload.preset is not None:
        preset_key = payload.preset.strip()
        if preset_key not in DAILY_ANCHOR_PRESETS:
            raise BadRequestError(
                f"Unknown daily candle anchor preset {payload.preset!r}.",
                details={"preset": payload.preset, "available": list(DAILY_ANCHOR_PRESETS)},
            )
        next_anchor = DAILY_ANCHOR_PRESETS[preset_key].model_copy()
    else:
        if not payload.tz or not payload.time:
            raise BadRequestError(
                "Specify either `preset` or both `tz` and `time` for daily_candle_anchor."
            )
        next_anchor = DailyCandleAnchor(tz=payload.tz, time=payload.time)

    saved = repo.set_daily_candle_anchor(next_anchor)
    candle_service.invalidate_for_anchor_change(saved)
    replay_manager = getattr(request.app.state, "replay_manager", None)
    if replay_manager is not None:
        await replay_manager.notify_anchor_changed(saved)
    return _build_settings_response(
        repo,
        cast(
            AnalyticsSettingsRepository | None,
            getattr(request.app.state, "analytics_settings_repo", None),
        ),
    )


@router.put("/theme", response_model=AppSettingsResponse)
async def update_ui_theme(
    payload: UpdateUiThemeRequest,
    request: Request,
) -> AppSettingsResponse:
    """Validate and persist the global UI color theme (`dark` or `light`)."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    repo.set_ui_theme(payload.ui_theme)
    return _build_settings_response(
        repo,
        cast(
            AnalyticsSettingsRepository | None,
            getattr(request.app.state, "analytics_settings_repo", None),
        ),
    )


@router.put("/trading", response_model=AppSettingsResponse)
async def update_trading_settings(
    payload: UpdateTradingSettingsRequest,
    request: Request,
) -> AppSettingsResponse:
    """Validate and persist trading UX, sound alert, and hotkey settings."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    repo.set_trading_settings(payload.model_dump(exclude_none=True))
    return _build_settings_response(
        repo,
        cast(
            AnalyticsSettingsRepository | None,
            getattr(request.app.state, "analytics_settings_repo", None),
        ),
    )


@router.get("/chart-prefs/{symbol}", response_model=ChartSymbolPrefsResponse)
async def get_chart_symbol_prefs(symbol: str, request: Request) -> ChartSymbolPrefsResponse:
    """Return remembered chart timeframe/range/scale preferences for `symbol`."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    cleaned = symbol.strip().upper()
    if not cleaned:
        raise BadRequestError("Symbol must not be empty.")
    existing = repo.get_chart_symbol_prefs(cleaned)
    if existing is None:
        return ChartSymbolPrefsResponse(symbol=cleaned, timeframe=Timeframe.H1)
    return ChartSymbolPrefsResponse.model_validate(existing)


@router.put("/chart-prefs/{symbol}", response_model=ChartSymbolPrefsResponse)
async def update_chart_symbol_prefs(
    symbol: str,
    payload: UpdateChartSymbolPrefsRequest,
    request: Request,
) -> ChartSymbolPrefsResponse:
    """Save remembered chart timeframe, visible range, and scale settings for `symbol`."""
    repo = cast(SettingsRepository, request.app.state.settings_repo)
    saved = repo.set_chart_symbol_prefs(
        symbol=symbol,
        timeframe=payload.timeframe.value,
        visible_from_utc=payload.visible_from_utc,
        visible_to_utc=payload.visible_to_utc,
        scale_mode=payload.scale_mode,
        auto_scale=payload.auto_scale,
        invert_scale=payload.invert_scale,
        appearance=payload.appearance,
    )
    sm = getattr(request.app.state, "session_manager", None)
    if (
        sm is not None
        and sm.active_session_id is not None
        and not sm.active_read_only
        and str(saved.get("symbol", "")).upper() == symbol.strip().upper()
    ):
        await sm.update_chart_state(
            sm.active_session_id,
            timeframe=payload.timeframe,
            scale_mode=payload.scale_mode,
            auto_scale=payload.auto_scale,
            invert_scale=payload.invert_scale,
        )
    return ChartSymbolPrefsResponse.model_validate(saved)
