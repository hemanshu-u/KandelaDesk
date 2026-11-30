"""Instrument Registry CRUD and preset management router (`/api/v1/instruments`)."""

from __future__ import annotations

from typing import cast

from fastapi import APIRouter, Depends, Request, status

from app.api.deps import require_auth
from app.api.schemas import (
    AddPresetRequest,
    DeleteInstrumentResponse,
    InstrumentItemResponse,
    InstrumentListResponse,
)
from app.core.errors import ConflictError, NotFoundError
from app.db.repositories import DataCatalogRepository
from app.instruments.models import Instrument
from app.instruments.registry import SqliteInstrumentRegistry, load_instrument_presets

router = APIRouter(
    prefix="/instruments",
    tags=["instruments"],
    dependencies=[Depends(require_auth)],
)


@router.get("", response_model=InstrumentListResponse)
async def list_instruments(request: Request) -> InstrumentListResponse:
    """List registered instruments (with data-presence flag) and built-in presets."""
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    symbols_with_data = set(catalog.list_symbols_with_data())

    items = [
        InstrumentItemResponse(
            instrument=inst,
            has_data=inst.symbol in symbols_with_data,
        )
        for inst in registry.list()
    ]
    presets = load_instrument_presets()
    return InstrumentListResponse(instruments=items, presets=presets)


@router.post("", response_model=InstrumentItemResponse, status_code=status.HTTP_201_CREATED)
async def create_instrument(
    payload: Instrument,
    request: Request,
) -> InstrumentItemResponse:
    """Create a new instrument definition in SQLite."""
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    if registry.get(payload.symbol) is not None:
        raise ConflictError(
            f"Instrument {payload.symbol!r} already exists.",
            details={"symbol": payload.symbol},
        )
    saved = registry.upsert(payload)
    return InstrumentItemResponse(
        instrument=saved,
        has_data=catalog.has_data_for_symbol(saved.symbol),
    )


@router.put("/{symbol}", response_model=InstrumentItemResponse)
async def update_instrument(
    symbol: str,
    payload: Instrument,
    request: Request,
) -> InstrumentItemResponse:
    """Create or update an existing instrument definition."""
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    if symbol.strip().upper() != payload.symbol:
        raise ConflictError(
            "URL symbol must match payload symbol.",
            details={"path_symbol": symbol, "payload_symbol": payload.symbol},
        )
    saved = registry.upsert(payload)
    return InstrumentItemResponse(
        instrument=saved,
        has_data=catalog.has_data_for_symbol(saved.symbol),
    )


@router.post(
    "/presets",
    response_model=InstrumentItemResponse,
    status_code=status.HTTP_201_CREATED,
)
async def add_instrument_from_preset(
    payload: AddPresetRequest,
    request: Request,
) -> InstrumentItemResponse:
    """Register an instrument from the built-in JSON presets file."""
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    target = payload.symbol.strip().upper()

    presets = load_instrument_presets()
    match = next((p for p in presets if p.symbol == target), None)
    if match is None:
        raise NotFoundError(
            f"Instrument preset {target!r} not found.",
            details={"symbol": target},
        )
    saved = registry.upsert(match)
    return InstrumentItemResponse(
        instrument=saved,
        has_data=catalog.has_data_for_symbol(saved.symbol),
    )


@router.delete("/{symbol}", response_model=DeleteInstrumentResponse)
async def delete_instrument(symbol: str, request: Request) -> DeleteInstrumentResponse:
    """Delete an instrument unless historical market data exists for it (409)."""
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    deleted = registry.delete(symbol)
    if not deleted:
        raise NotFoundError(
            f"Instrument {symbol!r} not found.",
            details={"symbol": symbol},
        )
    return DeleteInstrumentResponse(symbol=symbol.strip().upper(), deleted=True)
