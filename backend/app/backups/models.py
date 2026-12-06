"""Pydantic models for backup archives, manifests, and API responses."""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, Field


class BackupReason(StrEnum):
    """Trigger origin for a backup archive."""

    DAILY = "daily"
    PRE_MIGRATION = "pre_migration"
    MANUAL = "manual"
    SAFETY = "safety"
    IMPORTED = "imported"


class BackupFileEntry(BaseModel):
    """Per-file integrity metadata stored in `manifest.json`."""

    size_bytes: int
    sha256: str


class BackupManifest(BaseModel):
    """Structured manifest embedded inside every backup `.zip` archive."""

    format_version: int = 1
    app_version: str
    schema_version: int = 0
    created_at_utc: str
    reason: BackupReason
    includes: list[str] = Field(default_factory=list)
    excludes: list[str] = Field(default_factory=list)
    files: dict[str, BackupFileEntry] = Field(default_factory=dict)


class BackupRecord(BaseModel):
    """Summary metadata for a stored backup archive."""

    backup_id: str
    file_name: str
    file_path: str
    size_bytes: int
    created_at_utc: str
    reason: BackupReason
    app_version: str
    schema_version: int
    file_count: int
    verified: bool = True
    error: str | None = None


class BackupListResponse(BaseModel):
    """List of available backups and current retention settings."""

    backups: list[BackupRecord]
    retention_count: int
    auto_daily_enabled: bool


class BackupCreateRequest(BaseModel):
    """Optional request payload when triggering a manual backup."""

    reason: BackupReason = BackupReason.MANUAL


class BackupVerifyResponse(BaseModel):
    """Integrity verification result for one backup archive."""

    backup_id: str
    valid: bool
    manifest: BackupManifest | None = None
    error: str | None = None


class BackupRestoreResponse(BaseModel):
    """Result after verifying, creating a safety backup, and restoring a backup."""

    restored_backup_id: str
    safety_backup: BackupRecord
    restart_required: bool = True


class BackupExportRequest(BaseModel):
    """Target destination path for exporting a backup `.zip` file."""

    target_path: str = Field(min_length=1)


class BackupExportResponse(BaseModel):
    """Confirmation after exporting a verified backup archive."""

    backup_id: str
    exported_path: str
    size_bytes: int


class BackupImportRequest(BaseModel):
    """Source `.zip` path for importing an external backup file."""

    file_path: str = Field(min_length=1)
