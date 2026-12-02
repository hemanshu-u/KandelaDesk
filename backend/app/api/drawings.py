"""REST API routes for Phase 7 `/api/v1/drawings`."""

from __future__ import annotations

from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import require_auth
from app.drawings.repository import DrawingRepository
from app.drawings.schemas import (
    ChartDrawingSchema,
    DrawingBatchRequest,
    DrawingBatchResponse,
    DrawingClearScopeResponse,
    DrawingCreateRequest,
    DrawingDeleteResponse,
    DrawingListResponse,
    DrawingScopeType,
    DrawingToolDefaultSchema,
    DrawingToolDefaultsResponse,
    DrawingToolType,
    DrawingUpdateRequest,
    UpdateDrawingToolDefaultRequest,
)

router = APIRouter(
    prefix="/drawings",
    tags=["drawings"],
    dependencies=[Depends(require_auth)],
)


def _get_repo(request: Request) -> DrawingRepository:
    return cast(DrawingRepository, request.app.state.drawing_repo)


@router.get("", response_model=DrawingListResponse)
async def list_drawings(
    request: Request,
    scope_type: Annotated[DrawingScopeType, Query()],
    symbol: Annotated[str, Query(min_length=1)],
    session_id: Annotated[str | None, Query()] = None,
) -> DrawingListResponse:
    """List persisted chart drawings for `(scope_type, session_id, symbol)` plus tool defaults."""
    repo = _get_repo(request)
    drawings = repo.list_drawings(
        scope_type=scope_type,
        symbol=symbol,
        session_id=session_id,
    )
    tool_defaults = repo.get_tool_defaults()
    return DrawingListResponse(drawings=drawings, tool_defaults=tool_defaults)


@router.post("", response_model=ChartDrawingSchema)
async def create_drawing(
    request: Request,
    payload: DrawingCreateRequest,
) -> ChartDrawingSchema:
    """Create a new drawing annotation."""
    repo = _get_repo(request)
    return repo.create_drawing(payload)


@router.post("/batch", response_model=DrawingBatchResponse)
async def batch_mutate_drawings(
    request: Request,
    payload: DrawingBatchRequest,
) -> DrawingBatchResponse:
    """Atomically upsert/update/delete/reorder drawings for one symbol+scope."""
    repo = _get_repo(request)
    drawings, deleted_ids = repo.batch_mutate(payload)
    return DrawingBatchResponse(drawings=drawings, deleted_ids=deleted_ids)


@router.get("/defaults", response_model=DrawingToolDefaultsResponse)
async def get_drawing_tool_defaults(request: Request) -> DrawingToolDefaultsResponse:
    """Fetch saved per-tool default drawing styles."""
    repo = _get_repo(request)
    return DrawingToolDefaultsResponse(defaults=repo.get_tool_defaults())


@router.put("/defaults/{tool_type}", response_model=DrawingToolDefaultSchema)
async def update_drawing_tool_default(
    request: Request,
    tool_type: DrawingToolType,
    payload: UpdateDrawingToolDefaultRequest,
) -> DrawingToolDefaultSchema:
    """Save default style props for a drawing tool type ('Save as default')."""
    repo = _get_repo(request)
    return repo.upsert_tool_default(tool_type, payload.props)


@router.patch("/{drawing_id}", response_model=ChartDrawingSchema)
async def update_drawing(
    request: Request,
    drawing_id: str,
    payload: DrawingUpdateRequest,
) -> ChartDrawingSchema:
    """Patch drawing anchors, style props, visibility, lock state, name, or z-order."""
    repo = _get_repo(request)
    return repo.update_drawing(drawing_id, payload)


@router.delete("/{drawing_id}", response_model=DrawingDeleteResponse)
async def delete_drawing(request: Request, drawing_id: str) -> DrawingDeleteResponse:
    """Delete a drawing by ID."""
    repo = _get_repo(request)
    deleted = repo.delete_drawing(drawing_id)
    return DrawingDeleteResponse(id=drawing_id, deleted=deleted)


@router.delete("", response_model=DrawingClearScopeResponse)
async def clear_drawings_scope(
    request: Request,
    scope_type: Annotated[DrawingScopeType, Query()],
    symbol: Annotated[str, Query(min_length=1)],
    session_id: Annotated[str | None, Query()] = None,
    include_locked: Annotated[bool, Query()] = True,
) -> DrawingClearScopeResponse:
    """Delete all drawings matching a symbol inside a session or Explorer scope."""
    repo = _get_repo(request)
    deleted_count = repo.clear_scope(
        scope_type=scope_type,
        symbol=symbol,
        session_id=session_id,
        include_locked=include_locked,
    )
    return DrawingClearScopeResponse(deleted_count=deleted_count)
