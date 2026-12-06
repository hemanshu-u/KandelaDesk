"""Pydantic models for startup integrity verification and Health diagnostics."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

IntegrityStatus = Literal["ok", "warning", "error"]
IntegrityRepairAction = Literal["rebuild_candle_cache", "reindex_and_recover"]


class IntegrityIssueItem(BaseModel):
    """Concrete anomaly discovered during startup or manual integrity verification."""

    check_id: str
    severity: IntegrityStatus
    code: str
    message: str
    target: str = ""
    repair_hint: str = ""


class IntegrityCheckItem(BaseModel):
    """Summary of one verification domain (SQLite, session checksums, Parquet, files)."""

    id: str
    label: str
    status: IntegrityStatus
    checked_count: int = 0
    issue_count: int = 0
    summary: str


class IntegrityReport(BaseModel):
    """Full startup / on-demand health & data integrity report."""

    status: IntegrityStatus = "ok"
    running: bool = False
    last_checked_at_utc: str | None = None
    duration_ms: int = 0
    checks: list[IntegrityCheckItem] = Field(default_factory=list)
    issues: list[IntegrityIssueItem] = Field(default_factory=list)
    recommended_actions: list[str] = Field(default_factory=list)


class IntegrityRepairRequest(BaseModel):
    """Requested safe repair operation from Settings > Advanced > Health."""

    action: IntegrityRepairAction


class IntegrityRepairResponse(BaseModel):
    """Result after executing one safe non-destructive repair operation."""

    action: IntegrityRepairAction
    ok: bool
    summary: str
    details: dict[str, int | str | bool] = Field(default_factory=dict)
    report: IntegrityReport
