"""REST API routes for Phase 8 `/api/v1/indicators`."""

from __future__ import annotations

from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request

from app.api.chart import resolve_session_and_as_of_utc
from app.api.deps import require_auth
from app.indicators.registry import IndicatorRegistry
from app.indicators.repository import IndicatorRepository
from app.indicators.runtime import IndicatorRuntime
from app.indicators.schemas import (
    ChartIndicatorSchema,
    IndicatorCatalogResponse,
    IndicatorComputeRequest,
    IndicatorComputeResponse,
    IndicatorCreateRequest,
    IndicatorDeleteResponse,
    IndicatorListResponse,
    IndicatorScopeType,
    IndicatorUpdateRequest,
)

router = APIRouter(
    prefix="/indicators",
    tags=["indicators"],
    dependencies=[Depends(require_auth)],
)


def _get_registry(request: Request) -> IndicatorRegistry:
    return cast(IndicatorRegistry, request.app.state.indicator_registry)


def _get_repo(request: Request) -> IndicatorRepository:
    return cast(IndicatorRepository, request.app.state.indicator_repo)


def _get_runtime(request: Request) -> IndicatorRuntime:
    return cast(IndicatorRuntime, request.app.state.indicator_runtime)


@router.get("/catalog", response_model=IndicatorCatalogResponse)
async def get_indicator_catalog(request: Request) -> IndicatorCatalogResponse:
    """List built-in and registered indicator definitions and parameter schemas."""
    registry = _get_registry(request)
    return IndicatorCatalogResponse(indicators=registry.list_definitions())


@router.get("", response_model=IndicatorListResponse)
async def list_indicators(
    request: Request,
    scope_type: Annotated[IndicatorScopeType, Query()],
    symbol: Annotated[str, Query(min_length=1)],
    session_id: Annotated[str | None, Query()] = None,
    seed_defaults: Annotated[bool, Query()] = True,
) -> IndicatorListResponse:
    """List persisted chart indicator instances for `(scope_type, session_id, symbol)`."""
    repo = _get_repo(request)
    instances = repo.list_indicators(
        scope_type=scope_type,
        symbol=symbol,
        session_id=session_id,
        seed_default_volume=seed_defaults,
    )
    return IndicatorListResponse(instances=instances)


@router.post("", response_model=ChartIndicatorSchema)
async def create_indicator(
    request: Request,
    payload: IndicatorCreateRequest,
) -> ChartIndicatorSchema:
    """Create and persist a new chart indicator instance."""
    repo = _get_repo(request)
    runtime = _get_runtime(request)
    created = repo.create_indicator(payload)
    runtime.invalidate_replay_cache()
    return created


@router.patch("/{indicator_id}", response_model=ChartIndicatorSchema)
async def update_indicator(
    request: Request,
    indicator_id: str,
    payload: IndicatorUpdateRequest,
) -> ChartIndicatorSchema:
    """Update indicator inputs, styling, visibility, name, or z-order."""
    repo = _get_repo(request)
    runtime = _get_runtime(request)
    updated = repo.update_indicator(indicator_id, payload)
    runtime.invalidate_replay_cache()
    return updated


@router.delete("/{indicator_id}", response_model=IndicatorDeleteResponse)
async def delete_indicator(request: Request, indicator_id: str) -> IndicatorDeleteResponse:
    """Remove an indicator instance by ID."""
    repo = _get_repo(request)
    runtime = _get_runtime(request)
    deleted = repo.delete_indicator(indicator_id)
    runtime.invalidate_replay_cache()
    alert_runtime = getattr(request.app.state, "alert_runtime", None)
    if deleted and alert_runtime is not None:
        alert_runtime.invalidate_scope()
    return IndicatorDeleteResponse(id=indicator_id, deleted=deleted)


@router.post("/compute", response_model=IndicatorComputeResponse)
async def compute_indicators(
    request: Request,
    payload: IndicatorComputeRequest,
) -> IndicatorComputeResponse:
    """Compute aligned indicator outputs strictly bounded by session/replay zero look-ahead."""
    min_utc, as_of_utc = resolve_session_and_as_of_utc(
        request,
        symbol=payload.symbol,
        replay_id=payload.replay_id,
        as_of_raw=payload.as_of,
    )
    runtime = _get_runtime(request)
    return await runtime.compute_window(
        payload,
        min_utc=min_utc,
        as_of_utc=as_of_utc,
    )
