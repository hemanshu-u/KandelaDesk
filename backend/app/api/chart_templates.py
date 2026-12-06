"""REST API routes for Phase 11 Chart Templates (`/api/v1/chart-templates`)."""

from __future__ import annotations

from typing import cast

from fastapi import APIRouter, Depends, Request

from app.alerts.repository import AlertRepository
from app.alerts.runtime import AlertRuntime
from app.alerts.schemas import AlertScopeType
from app.api.deps import require_auth
from app.chart_templates import (
    ChartTemplateApplyRequest,
    ChartTemplateApplyResponse,
    ChartTemplateCreateRequest,
    ChartTemplateDeleteResponse,
    ChartTemplateListResponse,
    ChartTemplateRepository,
    ChartTemplateSchema,
    ChartTemplateScopeType,
    ChartTemplateUpdateRequest,
)
from app.core.timeframes import Timeframe
from app.db.repositories import SettingsRepository
from app.indicators.repository import IndicatorRepository
from app.indicators.runtime import IndicatorRuntime
from app.indicators.schemas import IndicatorScopeType
from app.sessions.manager import SessionManager

router = APIRouter(
    prefix="/chart-templates",
    tags=["chart-templates"],
    dependencies=[Depends(require_auth)],
)


def _get_repo(request: Request) -> ChartTemplateRepository:
    return cast(ChartTemplateRepository, request.app.state.chart_template_repo)


@router.get("", response_model=ChartTemplateListResponse)
async def list_chart_templates(request: Request) -> ChartTemplateListResponse:
    """List saved chart appearance templates (default first, then alphabetical)."""
    repo = _get_repo(request)
    return ChartTemplateListResponse(templates=repo.list_templates())


@router.post("", response_model=ChartTemplateSchema)
async def create_chart_template(
    request: Request,
    payload: ChartTemplateCreateRequest,
) -> ChartTemplateSchema:
    """Save a chart's appearance (indicators, scale mode, colors, legend options)."""
    repo = _get_repo(request)
    return repo.create_template(
        name=payload.name,
        config=payload.config,
        is_default=payload.is_default,
    )


@router.patch("/{template_id}", response_model=ChartTemplateSchema)
async def update_chart_template(
    request: Request,
    template_id: str,
    payload: ChartTemplateUpdateRequest,
) -> ChartTemplateSchema:
    """Rename, overwrite appearance config, or toggle default status for a chart template."""
    repo = _get_repo(request)
    return repo.update_template(
        template_id,
        name=payload.name,
        config=payload.config,
        is_default=payload.is_default,
    )


@router.post("/{template_id}/default", response_model=ChartTemplateSchema)
async def set_default_chart_template(
    request: Request,
    template_id: str,
) -> ChartTemplateSchema:
    """Mark one saved chart template as the default for new charts/sessions."""
    repo = _get_repo(request)
    return repo.update_template(template_id, is_default=True)


@router.delete("/{template_id}", response_model=ChartTemplateDeleteResponse)
async def delete_chart_template(
    request: Request,
    template_id: str,
) -> ChartTemplateDeleteResponse:
    """Delete a saved chart template without modifying any applied session/Explorer states."""
    repo = _get_repo(request)
    return ChartTemplateDeleteResponse(
        template_id=template_id,
        deleted=repo.delete_template(template_id),
    )


@router.post("/{template_id}/apply", response_model=ChartTemplateApplyResponse)
async def apply_chart_template(
    request: Request,
    template_id: str,
    payload: ChartTemplateApplyRequest,
) -> ChartTemplateApplyResponse:
    """Apply a chart template cleanly to any Explorer symbol or writable Session."""
    tpl_repo = _get_repo(request)
    tpl = tpl_repo.get_template_or_raise(template_id)
    ind_repo = cast(IndicatorRepository, request.app.state.indicator_repo)
    ind_runtime = cast(IndicatorRuntime, request.app.state.indicator_runtime)
    alert_runtime = cast(AlertRuntime | None, getattr(request.app.state, "alert_runtime", None))
    alert_repo = cast(AlertRepository | None, getattr(request.app.state, "alert_repo", None))
    _ = alert_repo

    appearance = {
        "chart_template_id": tpl.id,
        "chart_template_name": tpl.name,
        "scale_mode": tpl.config.scale_mode,
        "auto_scale": tpl.config.auto_scale,
        "invert_scale": tpl.config.invert_scale,
        "colors": tpl.config.colors.model_dump(mode="json"),
        "legend": tpl.config.legend.model_dump(mode="json"),
    }

    ind_scope = (
        IndicatorScopeType.SESSION
        if payload.scope_type == ChartTemplateScopeType.SESSION
        else IndicatorScopeType.EXPLORER
    )
    if payload.scope_type == ChartTemplateScopeType.SESSION:
        sm = cast(SessionManager, request.app.state.session_manager)
        assert payload.session_id is not None
        # Validate writable BEFORE mutating indicators so 409 blocks cleanly
        await sm.apply_chart_appearance(payload.session_id, appearance)

    specs = [
        (
            spec.indicator_type,
            spec.name,
            spec.params,
            spec.styles,
            spec.visible,
            spec.z_order,
        )
        for spec in tpl.config.indicators
    ]
    created_indicators = ind_repo.replace_scope_indicators(
        scope_type=ind_scope,
        session_id=payload.session_id,
        symbol=payload.symbol,
        specs=specs,
    )
    ind_runtime.invalidate_replay_cache()
    if alert_runtime is not None:
        alert_runtime.invalidate_scope(
            scope_type=(
                AlertScopeType.SESSION
                if payload.scope_type == ChartTemplateScopeType.SESSION
                else AlertScopeType.EXPLORER
            ),
            session_id=payload.session_id,
            symbol=payload.symbol,
        )

    if payload.scope_type == ChartTemplateScopeType.EXPLORER:
        settings_repo = cast(SettingsRepository, request.app.state.settings_repo)
        existing_prefs = settings_repo.get_chart_symbol_prefs(payload.symbol)
        existing_tf = str(existing_prefs.get("timeframe")) if existing_prefs else Timeframe.H1.value
        settings_repo.set_chart_symbol_prefs(
            symbol=payload.symbol,
            timeframe=existing_tf,
            visible_from_utc=(
                str(existing_prefs["visible_from_utc"])
                if existing_prefs and existing_prefs.get("visible_from_utc")
                else None
            ),
            visible_to_utc=(
                str(existing_prefs["visible_to_utc"])
                if existing_prefs and existing_prefs.get("visible_to_utc")
                else None
            ),
            scale_mode=tpl.config.scale_mode,
            auto_scale=tpl.config.auto_scale,
            invert_scale=tpl.config.invert_scale,
            appearance=appearance,
        )

    return ChartTemplateApplyResponse(
        template=tpl,
        indicators=created_indicators,
        scale_mode=tpl.config.scale_mode,
        auto_scale=tpl.config.auto_scale,
        invert_scale=tpl.config.invert_scale,
        colors=tpl.config.colors,
        legend=tpl.config.legend,
    )
