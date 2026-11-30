"""Health endpoint router."""

from __future__ import annotations

import time
from typing import cast

from fastapi import APIRouter, Depends, Request

from app.api.deps import require_auth
from app.api.schemas import DbStatus, HealthResponse
from app.core.config import Settings
from app.core.paths import AstraPaths
from app.db.connection import SQLiteConnectionManager
from app.market.duckdb_store import DuckDBMarketStore

router = APIRouter(tags=["health"], dependencies=[Depends(require_auth)])


@router.get("/health", response_model=HealthResponse)
async def get_health(request: Request) -> HealthResponse:
    """Return service health, component versions, uptime, and database checks."""
    settings = cast(Settings, request.app.state.settings)
    paths = cast(AstraPaths, request.app.state.paths)
    sqlite_mgr = cast(SQLiteConnectionManager, request.app.state.sqlite)
    duckdb_store = cast(DuckDBMarketStore, request.app.state.duckdb)
    started_monotonic = cast(float, request.app.state.started_monotonic)

    sqlite_ok, schema_version = sqlite_mgr.health_check()
    duckdb_ok = duckdb_store.health_check()
    overall = "ok" if (sqlite_ok and duckdb_ok) else "degraded"

    return HealthResponse(
        status=overall,
        app_version=settings.app_version,
        backend_version=settings.backend_version,
        uptime_seconds=round(max(0.0, time.monotonic() - started_monotonic), 3),
        db_status=DbStatus(
            sqlite="ok" if sqlite_ok else "error",
            duckdb="ok" if duckdb_ok else "error",
            sqlite_schema_version=schema_version,
        ),
        data_dir=str(paths.data_dir),
    )
