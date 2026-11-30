"""Pydantic response schemas for Phase 0 REST endpoints."""

from __future__ import annotations

from pydantic import BaseModel


class DbStatus(BaseModel):
    """Health status for embedded SQLite and DuckDB stores."""

    sqlite: str
    duckdb: str
    sqlite_schema_version: int


class HealthResponse(BaseModel):
    """Payload returned by `GET /api/v1/health`."""

    status: str
    app_version: str
    backend_version: str
    uptime_seconds: float
    db_status: DbStatus
    data_dir: str


class SystemInfoResponse(BaseModel):
    """Payload returned by `GET /api/v1/system/info`."""

    os: str
    os_version: str
    architecture: str
    python_version: str
    data_dir: str
    db_dir: str
    market_dir: str
    logs_dir: str
    pid: int


class ShutdownResponse(BaseModel):
    """Payload returned by `POST /api/v1/system/shutdown`."""

    status: str
