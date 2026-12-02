"""REST API router for Phase 9 Alerts (`/api/v1/alerts`)."""

from __future__ import annotations

from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request

from app.alerts.runtime import AlertRuntime
from app.alerts.schemas import (
    AlertCreateRequest,
    AlertDeleteResponse,
    AlertEvaluateRequest,
    AlertEvaluateResponse,
    AlertEventsAckRequest,
    AlertEventsAckResponse,
    AlertListResponse,
    AlertRuleSchema,
    AlertScopeType,
    AlertUpdateRequest,
)
from app.api.deps import require_auth

router = APIRouter(prefix="/alerts", tags=["alerts"], dependencies=[Depends(require_auth)])


def _get_runtime(request: Request) -> AlertRuntime:
    return cast(AlertRuntime, request.app.state.alert_runtime)


@router.get("", response_model=AlertListResponse)
async def list_alerts(
    request: Request,
    scope_type: Annotated[AlertScopeType, Query()],
    symbol: Annotated[str, Query(min_length=1)],
    session_id: Annotated[str | None, Query()] = None,
) -> AlertListResponse:
    """List persisted alert rules and trigger events for a session or Explorer scope."""
    runtime = _get_runtime(request)
    return runtime.list_alerts(
        scope_type=scope_type,
        symbol=symbol,
        session_id=session_id,
    )


@router.post("", response_model=AlertRuleSchema)
async def create_alert(
    request: Request,
    payload: AlertCreateRequest,
) -> AlertRuleSchema:
    """Create and persist a new price or indicator alert rule."""
    runtime = _get_runtime(request)
    return runtime.create_rule(payload)


@router.patch("/{rule_id}", response_model=AlertRuleSchema)
async def update_alert(
    request: Request,
    rule_id: str,
    payload: AlertUpdateRequest,
) -> AlertRuleSchema:
    """Update alert rule threshold, conditions, delivery channels, or enabled status."""
    runtime = _get_runtime(request)
    return runtime.update_rule(rule_id, payload)


@router.delete("/{rule_id}", response_model=AlertDeleteResponse)
async def delete_alert(
    request: Request,
    rule_id: str,
) -> AlertDeleteResponse:
    """Remove an alert rule by ID."""
    runtime = _get_runtime(request)
    return AlertDeleteResponse(id=rule_id, deleted=runtime.delete_rule(rule_id))


@router.post("/events/ack", response_model=AlertEventsAckResponse)
async def acknowledge_alert_events(
    request: Request,
    payload: AlertEventsAckRequest,
) -> AlertEventsAckResponse:
    """Mark triggered alert events acknowledged or clear log for scope."""
    runtime = _get_runtime(request)
    return runtime.acknowledge_or_clear(payload)


@router.post("/evaluate", response_model=AlertEvaluateResponse)
async def evaluate_alert_bar(
    request: Request,
    payload: AlertEvaluateRequest,
) -> AlertEvaluateResponse:
    """Explicitly evaluate scoped alerts against a bar/tick (live feed or deterministic tests)."""
    runtime = _get_runtime(request)
    return await runtime.evaluate_manual_bar(payload)
