"""REST router for automatic/manual backups, verification, export/import, and restore."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import cast

from fastapi import APIRouter, Depends, Request

from app.api.deps import require_auth
from app.backups.models import (
    BackupCreateRequest,
    BackupExportRequest,
    BackupExportResponse,
    BackupImportRequest,
    BackupListResponse,
    BackupReason,
    BackupRecord,
    BackupRestoreResponse,
    BackupVerifyResponse,
)
from app.backups.service import DEFAULT_RETENTION_COUNT, BackupManager
from app.db.repositories import SettingsRepository

logger = logging.getLogger("kandeladesk.api.backups")

router = APIRouter(prefix="/backups", tags=["backups"], dependencies=[Depends(require_auth)])


def _read_backup_prefs(request: Request) -> tuple[int, bool]:
    settings_repo = cast(
        SettingsRepository | None,
        getattr(request.app.state, "settings_repo", None),
    )
    if settings_repo is None:
        return DEFAULT_RETENTION_COUNT, True
    ws = settings_repo.get_workspace_preferences()
    raw_ret = ws.get("backup_retention_count", DEFAULT_RETENTION_COUNT)
    try:
        retention = max(1, min(90, int(raw_ret)))
    except (TypeError, ValueError):
        retention = DEFAULT_RETENTION_COUNT
    auto_daily = bool(ws.get("backup_auto_daily", True))
    return retention, auto_daily


@router.get("", response_model=BackupListResponse)
def list_backups(request: Request) -> BackupListResponse:
    """List stored backups sorted newest-first with size, timestamp, and retention settings."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    retention, auto_daily = _read_backup_prefs(request)
    return BackupListResponse(
        backups=mgr.list_backups(verify_deep=False),
        retention_count=retention,
        auto_daily_enabled=auto_daily,
    )


@router.post("", response_model=BackupRecord)
def create_backup(
    request: Request,
    payload: BackupCreateRequest | None = None,
) -> BackupRecord:
    """Create a verified manual backup now (sessions, journal, drawings, templates, alerts, DB)."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    retention, _ = _read_backup_prefs(request)
    reason = payload.reason if payload is not None else BackupReason.MANUAL
    return mgr.create_backup(reason=reason, retention_count=retention, prune=True)


@router.get("/{backup_id}/verify", response_model=BackupVerifyResponse)
def verify_backup(backup_id: str, request: Request) -> BackupVerifyResponse:
    """Deep-verify backup ZIP CRCs, manifest SHA-256 hashes, and SQLite integrity."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    return mgr.verify_backup(backup_id)


@router.post("/{backup_id}/restore", response_model=BackupRestoreResponse)
async def restore_backup(backup_id: str, request: Request) -> BackupRestoreResponse:
    """Verify archive, create safety backup of current state, and restore atomically."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    retention, _ = _read_backup_prefs(request)

    session_mgr = getattr(request.app.state, "session_manager", None)
    if session_mgr is not None:
        try:
            await session_mgr.shutdown()
        except Exception as exc:
            logger.warning("Session shutdown before restore reported: %s", exc)

    trading_mgr = getattr(request.app.state, "trading_manager", None)
    if trading_mgr is not None:
        try:
            await trading_mgr.shutdown()
        except Exception as exc:
            logger.warning("Trading shutdown before restore reported: %s", exc)

    replay_mgr = getattr(request.app.state, "replay_manager", None)
    if replay_mgr is not None:
        try:
            await replay_mgr.shutdown()
        except Exception as exc:
            logger.warning("Replay shutdown before restore reported: %s", exc)

    duckdb_store = getattr(request.app.state, "duckdb", None)

    def _pre_swap() -> None:
        if duckdb_store is not None:
            duckdb_store.close_all()

    return mgr.restore_backup(
        backup_id,
        pre_swap_callback=_pre_swap,
        retention_count=retention,
    )


@router.post("/{backup_id}/export", response_model=BackupExportResponse)
def export_backup(
    backup_id: str,
    payload: BackupExportRequest,
    request: Request,
) -> BackupExportResponse:
    """Verify and copy a backup archive to a user-selected file path."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    exported = mgr.export_backup(backup_id, Path(payload.target_path))
    return BackupExportResponse(
        backup_id=backup_id,
        exported_path=str(exported),
        size_bytes=exported.stat().st_size,
    )


@router.post("/import", response_model=BackupRecord)
def import_backup(
    payload: BackupImportRequest,
    request: Request,
) -> BackupRecord:
    """Verify an external backup `.zip` file and import it into `backups/`."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    return mgr.import_backup(Path(payload.file_path))


@router.delete("/{backup_id}")
def delete_backup(backup_id: str, request: Request) -> dict[str, object]:
    """Delete one stored backup archive."""
    mgr = cast(BackupManager, request.app.state.backup_manager)
    deleted = mgr.delete_backup(backup_id)
    return {"backup_id": backup_id, "deleted": deleted}
