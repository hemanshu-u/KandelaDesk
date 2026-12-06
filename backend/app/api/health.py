"""Health endpoint router."""

from __future__ import annotations

import time
from typing import cast

from fastapi import APIRouter, Depends, Request

from app.api.deps import require_auth
from app.api.schemas import DbStatus, HealthResponse
from app.core.config import Settings
from app.core.paths import KandelaPaths
from app.db.connection import SQLiteConnectionManager
from app.health import (
    IntegrityRepairRequest,
    IntegrityRepairResponse,
    IntegrityReport,
    IntegrityService,
)
from app.market.duckdb_store import DuckDBMarketStore

router = APIRouter(tags=["health"], dependencies=[Depends(require_auth)])


@router.get("/health", response_model=HealthResponse)
def get_health(request: Request) -> HealthResponse:
    """Return service health, component versions, uptime, and database checks."""
    settings = cast(Settings, request.app.state.settings)
    paths = cast(KandelaPaths, request.app.state.paths)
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


@router.get("/health/integrity", response_model=IntegrityReport)
async def get_integrity_report(request: Request) -> IntegrityReport:
    """Return startup integrity report (triggering one if not yet executed)."""
    svc = cast(IntegrityService, request.app.state.integrity_service)
    report = svc.get_report()
    if report.last_checked_at_utc is None and not report.running:
        return await svc.run_checks_async()
    return report


@router.post("/health/integrity/run", response_model=IntegrityReport)
async def run_integrity_checks(request: Request) -> IntegrityReport:
    """Re-run all SQLite, session checksum, Parquet readability, and file checks."""
    svc = cast(IntegrityService, request.app.state.integrity_service)
    return await svc.run_checks_async()


@router.post("/health/repair", response_model=IntegrityRepairResponse)
def run_integrity_repair(
    payload: IntegrityRepairRequest,
    request: Request,
) -> IntegrityRepairResponse:
    """Execute one safe non-destructive integrity repair operation."""
    svc = cast(IntegrityService, request.app.state.integrity_service)
    return svc.run_repair(payload.action)
