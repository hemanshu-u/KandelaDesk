"""Atomic backup creation, verification, retention pruning, export/import, and restore."""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import tempfile
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

from app.backups.models import (
    BackupFileEntry,
    BackupManifest,
    BackupReason,
    BackupRecord,
    BackupRestoreResponse,
    BackupVerifyResponse,
)
from app.core.constants import APP_VERSION, SQLITE_DB_FILENAME
from app.core.errors import BadRequestError, NotFoundError, StorageError
from app.core.paths import KandelaPaths
from app.core.timeframes import format_iso_utc, utc_now

logger = logging.getLogger("kandeladesk.backups")

MANIFEST_FILENAME = "manifest.json"
DEFAULT_RETENTION_COUNT = 7


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _fsync_file(path: Path) -> None:
    try:
        with path.open("rb") as fh:
            os.fsync(fh.fileno())
    except OSError:
        # Windows directories/read-only handles may decline fsync; best effort.
        pass


def _validate_archive_relpath(raw_name: str) -> PurePosixPath:
    if not raw_name or "\\" in raw_name or raw_name.startswith("/"):
        raise BadRequestError(
            f"Unsafe backup archive entry path: {raw_name!r}.",
            details={"entry": raw_name},
        )
    rel = PurePosixPath(raw_name)
    if rel.is_absolute() or any(part in ("", ".", "..") for part in rel.parts):
        raise BadRequestError(
            f"Unsafe backup archive entry path: {raw_name!r}.",
            details={"entry": raw_name},
        )
    return rel


def _sqlite_schema_version(db_path: Path) -> int:
    if not db_path.is_file():
        return 0
    conn = sqlite3.connect(str(db_path), timeout=5.0)
    try:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta';"
        ).fetchone()
        if not row:
            return 0
        ver_row = conn.execute(
            "SELECT value FROM app_meta WHERE key = 'schema_version';"
        ).fetchone()
        return int(ver_row[0]) if ver_row else 0
    except Exception:
        return 0
    finally:
        conn.close()


def _copy_sqlite_online(src_db: Path, dst_db: Path) -> None:
    dst_db.parent.mkdir(parents=True, exist_ok=True)
    src_conn = sqlite3.connect(str(src_db), timeout=10.0)
    dst_conn = sqlite3.connect(str(dst_db))
    try:
        src_conn.backup(dst_conn)
        dst_conn.commit()
    finally:
        dst_conn.close()
        src_conn.close()


def _check_sqlite_integrity(db_path: Path) -> tuple[bool, str | None]:
    conn = sqlite3.connect(str(db_path), timeout=5.0)
    try:
        rows = conn.execute("PRAGMA integrity_check;").fetchall()
        messages = [str(r[0]) for r in rows]
        if messages != ["ok"]:
            return False, f"SQLite integrity check failed: {'; '.join(messages)}"
        return True, None
    except Exception as exc:
        return False, f"SQLite integrity check failed: {exc}"
    finally:
        conn.close()


class BackupManager:
    """Manages atomic ZIP backups of SQLite DBs & `sessions/` (excluding `market/` Parquet)."""

    def __init__(self, paths: KandelaPaths) -> None:
        self._paths = paths
        self._paths.backups_dir.mkdir(parents=True, exist_ok=True)

    @property
    def backups_dir(self) -> Path:
        """Directory where backup archives are persisted."""
        return self._paths.backups_dir

    def _resolve_backup_path(self, backup_id: str) -> Path:
        cleaned = backup_id.strip()
        if (
            not cleaned
            or "/" in cleaned
            or "\\" in cleaned
            or ".." in cleaned
            or cleaned.startswith(".")
        ):
            raise BadRequestError(
                f"Invalid backup identifier: {backup_id!r}.",
                details={"backup_id": backup_id},
            )
        fname = cleaned if cleaned.endswith(".zip") else f"{cleaned}.zip"
        target = (self._paths.backups_dir / fname).resolve()
        root = self._paths.backups_dir.resolve()
        if target.parent != root:
            raise BadRequestError(
                f"Invalid backup identifier: {backup_id!r}.",
                details={"backup_id": backup_id},
            )
        if not target.is_file():
            raise NotFoundError(
                f"Backup {backup_id!r} not found.",
                details={"backup_id": backup_id},
            )
        return target

    @staticmethod
    def read_manifest(archive_path: Path) -> BackupManifest:
        """Read and validate `manifest.json` from a backup archive."""
        try:
            with zipfile.ZipFile(archive_path, "r") as zf:
                raw = zf.read(MANIFEST_FILENAME)
        except Exception as exc:
            raise StorageError(
                f"Unable to read backup manifest from {archive_path.name}: {exc}",
                details={"file": archive_path.name},
            ) from exc
        try:
            return BackupManifest.model_validate_json(raw.decode("utf-8"))
        except Exception as exc:
            raise StorageError(
                f"Invalid backup manifest in {archive_path.name}: {exc}",
                details={"file": archive_path.name},
            ) from exc

    def verify_archive(
        self,
        archive_path: Path,
        *,
        backup_id: str | None = None,
    ) -> BackupVerifyResponse:
        """Verify ZIP CRCs, manifest SHA-256 hashes, SQLite integrity, and `.json.gz` blobs."""
        bid = backup_id or archive_path.stem
        if not archive_path.is_file():
            return BackupVerifyResponse(backup_id=bid, valid=False, error="Backup file not found.")

        try:
            with zipfile.ZipFile(archive_path, "r") as zf:
                bad_member = zf.testzip()
                if bad_member is not None:
                    return BackupVerifyResponse(
                        backup_id=bid,
                        valid=False,
                        error=f"Corrupt ZIP entry detected: {bad_member}",
                    )
                names = zf.namelist()
                if MANIFEST_FILENAME not in names:
                    return BackupVerifyResponse(
                        backup_id=bid,
                        valid=False,
                        error="Backup archive is missing manifest.json.",
                    )
                for name in names:
                    _validate_archive_relpath(name)
                manifest = BackupManifest.model_validate_json(
                    zf.read(MANIFEST_FILENAME).decode("utf-8")
                )
                if manifest.format_version != 1:
                    return BackupVerifyResponse(
                        backup_id=bid,
                        valid=False,
                        error=f"Unsupported backup format version: {manifest.format_version}",
                    )

                missing_entries = [rel for rel in manifest.files if rel not in names]
                if missing_entries:
                    return BackupVerifyResponse(
                        backup_id=bid,
                        valid=False,
                        manifest=manifest,
                        error=f"Archive missing declared file(s): {', '.join(missing_entries[:5])}",
                    )

                with tempfile.TemporaryDirectory(prefix="kandela-verify-") as tmp:
                    tmp_root = Path(tmp)
                    for rel_str, entry_meta in manifest.files.items():
                        rel = _validate_archive_relpath(rel_str)
                        if rel.parts[0] not in ("db", "sessions"):
                            return BackupVerifyResponse(
                                backup_id=bid,
                                valid=False,
                                manifest=manifest,
                                error=f"Unexpected archive directory prefix: {rel_str}",
                            )
                        out_file = tmp_root.joinpath(*rel.parts)
                        out_file.parent.mkdir(parents=True, exist_ok=True)
                        with zf.open(rel_str, "r") as src, out_file.open("wb") as dst:
                            shutil.copyfileobj(src, dst)
                        actual_size = out_file.stat().st_size
                        if actual_size != entry_meta.size_bytes:
                            return BackupVerifyResponse(
                                backup_id=bid,
                                valid=False,
                                manifest=manifest,
                                error=(
                                    f"Size mismatch for {rel_str}: "
                                    f"expected {entry_meta.size_bytes}, got {actual_size}"
                                ),
                            )
                        actual_hash = _sha256_file(out_file)
                        if actual_hash != entry_meta.sha256:
                            return BackupVerifyResponse(
                                backup_id=bid,
                                valid=False,
                                manifest=manifest,
                                error=f"SHA-256 checksum mismatch for {rel_str}",
                            )

                        if rel_str.endswith(".json.gz"):
                            with gzip.open(out_file, "rb") as gz:
                                json.loads(gz.read().decode("utf-8"))

                    db_files = [
                        tmp_root.joinpath(*_validate_archive_relpath(k).parts)
                        for k in manifest.files
                        if k.startswith("db/") and k.endswith(".db")
                    ]
                    if not db_files:
                        return BackupVerifyResponse(
                            backup_id=bid,
                            valid=False,
                            manifest=manifest,
                            error="Backup contains no SQLite database.",
                        )
                    for db_file in db_files:
                        ok, err = _check_sqlite_integrity(db_file)
                        if not ok:
                            return BackupVerifyResponse(
                                backup_id=bid,
                                valid=False,
                                manifest=manifest,
                                error=err,
                            )

                return BackupVerifyResponse(backup_id=bid, valid=True, manifest=manifest)
        except Exception as exc:
            return BackupVerifyResponse(backup_id=bid, valid=False, error=str(exc))

    def _record_from_archive(self, archive_path: Path, *, quick: bool = True) -> BackupRecord:
        size_bytes = archive_path.stat().st_size
        bid = archive_path.stem
        try:
            manifest = self.read_manifest(archive_path)
            if not quick:
                ver = self.verify_archive(archive_path, backup_id=bid)
                return BackupRecord(
                    backup_id=bid,
                    file_name=archive_path.name,
                    file_path=str(archive_path),
                    size_bytes=size_bytes,
                    created_at_utc=manifest.created_at_utc,
                    reason=manifest.reason,
                    app_version=manifest.app_version,
                    schema_version=manifest.schema_version,
                    file_count=len(manifest.files),
                    verified=ver.valid,
                    error=ver.error,
                )
            return BackupRecord(
                backup_id=bid,
                file_name=archive_path.name,
                file_path=str(archive_path),
                size_bytes=size_bytes,
                created_at_utc=manifest.created_at_utc,
                reason=manifest.reason,
                app_version=manifest.app_version,
                schema_version=manifest.schema_version,
                file_count=len(manifest.files),
                verified=True,
                error=None,
            )
        except Exception as exc:
            stat = archive_path.stat()
            fallback_dt = datetime.fromtimestamp(stat.st_mtime, tz=UTC)
            return BackupRecord(
                backup_id=bid,
                file_name=archive_path.name,
                file_path=str(archive_path),
                size_bytes=size_bytes,
                created_at_utc=format_iso_utc(fallback_dt),
                reason=BackupReason.MANUAL,
                app_version="unknown",
                schema_version=0,
                file_count=0,
                verified=False,
                error=str(exc),
            )

    def list_backups(self, *, verify_deep: bool = False) -> list[BackupRecord]:
        """List stored backups sorted newest-first."""
        if not self._paths.backups_dir.is_dir():
            return []
        archives = [
            p
            for p in self._paths.backups_dir.iterdir()
            if p.is_file() and p.suffix.lower() == ".zip" and not p.name.startswith(".")
        ]
        records = [self._record_from_archive(p, quick=not verify_deep) for p in archives]
        records.sort(key=lambda r: (r.created_at_utc, r.file_name), reverse=True)
        return records

    def verify_backup(self, backup_id: str) -> BackupVerifyResponse:
        """Deep-verify a stored backup by ID."""
        archive_path = self._resolve_backup_path(backup_id)
        return self.verify_archive(archive_path, backup_id=backup_id)

    def create_backup(
        self,
        *,
        reason: BackupReason = BackupReason.MANUAL,
        retention_count: int = DEFAULT_RETENTION_COUNT,
        prune: bool = True,
    ) -> BackupRecord:
        """Atomically create a verified ZIP backup of SQLite DBs and `sessions/`."""
        self._paths.backups_dir.mkdir(parents=True, exist_ok=True)
        now = utc_now()
        stamp = now.strftime("%Y%m%dT%H%M%SZ")
        short_id = uuid.uuid4().hex[:6]
        backup_id = f"kandeladesk-backup-{stamp}-{reason.value}-{short_id}"
        final_zip = self._paths.backups_dir / f"{backup_id}.zip"
        tmp_zip = self._paths.backups_dir / f".{backup_id}.{os.getpid()}.tmp.zip"

        with tempfile.TemporaryDirectory(prefix="kandela-bk-stage-") as stage_dir_str:
            stage_dir = Path(stage_dir_str)
            stage_db_dir = stage_dir / "db"
            stage_db_dir.mkdir(parents=True, exist_ok=True)

            files_meta: dict[str, BackupFileEntry] = {}
            stage_files: list[tuple[str, Path]] = []

            # 1. Online backup of every SQLite DB in db_dir
            if self._paths.db_dir.is_dir():
                for db_file in sorted(self._paths.db_dir.glob("*.db")):
                    if not db_file.is_file():
                        continue
                    staged_db = stage_db_dir / db_file.name
                    _copy_sqlite_online(db_file, staged_db)
                    rel = f"db/{db_file.name}"
                    files_meta[rel] = BackupFileEntry(
                        size_bytes=staged_db.stat().st_size,
                        sha256=_sha256_file(staged_db),
                    )
                    stage_files.append((rel, staged_db))

            if f"db/{SQLITE_DB_FILENAME}" not in files_meta:
                raise StorageError(
                    "Cannot create backup because the primary SQLite database does not exist.",
                    details={"sqlite_path": str(self._paths.sqlite_path)},
                )

            # 2. Sessions directory (blobs + screenshots, skipping transient *.tmp files)
            if self._paths.sessions_dir.is_dir():
                for item in sorted(self._paths.sessions_dir.rglob("*")):
                    if not item.is_file() or item.name.endswith(".tmp"):
                        continue
                    rel_part = item.relative_to(self._paths.sessions_dir).as_posix()
                    rel = f"sessions/{rel_part}"
                    files_meta[rel] = BackupFileEntry(
                        size_bytes=item.stat().st_size,
                        sha256=_sha256_file(item),
                    )
                    stage_files.append((rel, item))

            schema_ver = _sqlite_schema_version(stage_db_dir / SQLITE_DB_FILENAME)
            manifest = BackupManifest(
                format_version=1,
                app_version=APP_VERSION,
                schema_version=schema_ver,
                created_at_utc=format_iso_utc(now),
                reason=reason,
                includes=[
                    "sessions",
                    "journal",
                    "drawings",
                    "templates",
                    "alerts",
                    "settings",
                    "sqlite_db",
                ],
                excludes=["market_parquet", "cache"],
                files=files_meta,
            )

            try:
                with zipfile.ZipFile(
                    tmp_zip,
                    mode="w",
                    compression=zipfile.ZIP_DEFLATED,
                    compresslevel=6,
                ) as zf:
                    zf.writestr(
                        MANIFEST_FILENAME,
                        manifest.model_dump_json(indent=2),
                    )
                    for rel, src_path in stage_files:
                        zf.write(src_path, arcname=rel)

                _fsync_file(tmp_zip)
                verify = self.verify_archive(tmp_zip, backup_id=backup_id)
                if not verify.valid:
                    raise StorageError(
                        f"Newly created backup failed verification: {verify.error}",
                        details={"backup_id": backup_id},
                    )
                os.replace(tmp_zip, final_zip)
            except Exception:
                tmp_zip.unlink(missing_ok=True)
                raise

        if prune:
            self.prune_backups(
                keep_count=retention_count,
                protected_ids={backup_id},
            )
        return self._record_from_archive(final_zip)

    def prune_backups(
        self,
        *,
        keep_count: int = DEFAULT_RETENTION_COUNT,
        protected_ids: set[str] | None = None,
    ) -> list[str]:
        """Keep the newest `keep_count` backups (never deleting failed/protected slots)."""
        limit = max(1, int(keep_count))
        protected = protected_ids or set()
        records = self.list_backups(verify_deep=False)
        valid_records = [r for r in records if r.verified]
        if len(valid_records) <= limit:
            return []

        removed: list[str] = []
        for rec in valid_records[limit:]:
            if rec.backup_id in protected:
                continue
            p = Path(rec.file_path)
            if p.is_file():
                p.unlink(missing_ok=True)
                removed.append(rec.backup_id)
        return removed

    def maybe_create_pre_migration_backup(
        self,
        *,
        retention_count: int = DEFAULT_RETENTION_COUNT,
    ) -> BackupRecord | None:
        """Create a pre-migration backup when `trading_astra.db` already exists."""
        if not self._paths.sqlite_path.is_file():
            return None
        return self.create_backup(
            reason=BackupReason.PRE_MIGRATION,
            retention_count=retention_count,
            prune=True,
        )

    def maybe_create_daily_backup(
        self,
        *,
        retention_count: int = DEFAULT_RETENTION_COUNT,
        today_utc_date: str | None = None,
    ) -> BackupRecord | None:
        """Create at most one daily automatic backup per UTC calendar date."""
        if not self._paths.sqlite_path.is_file():
            return None
        today = today_utc_date or format_iso_utc(utc_now())[:10]
        for rec in self.list_backups(verify_deep=False):
            if (
                rec.verified
                and rec.reason == BackupReason.DAILY
                and rec.created_at_utc[:10] == today
            ):
                return None
        return self.create_backup(
            reason=BackupReason.DAILY,
            retention_count=retention_count,
            prune=True,
        )

    def export_backup(self, backup_id: str, target_path: Path) -> Path:
        """Verify and atomically export a backup `.zip` file to `target_path`."""
        src = self._resolve_backup_path(backup_id)
        verify = self.verify_archive(src, backup_id=backup_id)
        if not verify.valid:
            raise BadRequestError(
                f"Cannot export invalid backup {backup_id!r}: {verify.error}",
                details={"backup_id": backup_id},
            )
        resolved_target = target_path.expanduser().resolve()
        resolved_target.parent.mkdir(parents=True, exist_ok=True)
        tmp_out = resolved_target.with_name(f".{resolved_target.name}.{os.getpid()}.tmp")
        try:
            shutil.copy2(src, tmp_out)
            _fsync_file(tmp_out)
            os.replace(tmp_out, resolved_target)
        except Exception:
            tmp_out.unlink(missing_ok=True)
            raise
        return resolved_target

    def import_backup(self, file_path: Path) -> BackupRecord:
        """Verify an external backup `.zip` file and atomically store it in `backups/`."""
        src = file_path.expanduser().resolve()
        if not src.is_file():
            raise NotFoundError(
                f"Backup file not found: {file_path}",
                details={"file_path": str(file_path)},
            )
        verify = self.verify_archive(src, backup_id=src.stem)
        if not verify.valid or verify.manifest is None:
            raise BadRequestError(
                f"Backup file verification failed: {verify.error}",
                details={"file_path": str(src)},
            )

        now = utc_now()
        stamp = now.strftime("%Y%m%dT%H%M%SZ")
        short_id = uuid.uuid4().hex[:6]
        backup_id = f"kandeladesk-backup-{stamp}-imported-{short_id}"
        final_zip = self._paths.backups_dir / f"{backup_id}.zip"
        tmp_zip = self._paths.backups_dir / f".{backup_id}.{os.getpid()}.tmp.zip"

        # Rewrite manifest reason cleanly as imported while preserving original created_at/hashes
        with tempfile.TemporaryDirectory(prefix="kandela-bk-imp-") as tmp_dir:
            tmp_root = Path(tmp_dir)
            with zipfile.ZipFile(src, "r") as zf:
                for rel_str in verify.manifest.files:
                    rel = _validate_archive_relpath(rel_str)
                    out_file = tmp_root.joinpath(*rel.parts)
                    out_file.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(rel_str, "r") as zsrc, out_file.open("wb") as zdst:
                        shutil.copyfileobj(zsrc, zdst)

            imported_manifest = verify.manifest.model_copy(
                update={"reason": BackupReason.IMPORTED}
            )
            try:
                with zipfile.ZipFile(
                    tmp_zip,
                    mode="w",
                    compression=zipfile.ZIP_DEFLATED,
                    compresslevel=6,
                ) as out_zf:
                    out_zf.writestr(
                        MANIFEST_FILENAME,
                        imported_manifest.model_dump_json(indent=2),
                    )
                    for rel_str in imported_manifest.files:
                        rel = _validate_archive_relpath(rel_str)
                        out_zf.write(tmp_root.joinpath(*rel.parts), arcname=rel_str)
                _fsync_file(tmp_zip)
                os.replace(tmp_zip, final_zip)
            except Exception:
                tmp_zip.unlink(missing_ok=True)
                raise

        return self._record_from_archive(final_zip)

    def delete_backup(self, backup_id: str) -> bool:
        """Delete one stored backup archive by ID."""
        archive_path = self._resolve_backup_path(backup_id)
        archive_path.unlink()
        return True

    def restore_backup(
        self,
        backup_id: str,
        *,
        pre_swap_callback: Any | None = None,
        retention_count: int = DEFAULT_RETENTION_COUNT,
    ) -> BackupRestoreResponse:
        """Verify backup, create safety backup of current state, and restore atomically."""
        archive_path = self._resolve_backup_path(backup_id)
        verify = self.verify_archive(archive_path, backup_id=backup_id)
        if not verify.valid or verify.manifest is None:
            raise BadRequestError(
                f"Cannot restore backup {backup_id!r}: {verify.error}",
                details={"backup_id": backup_id},
            )

        # Extract verified archive before taking safety backup / mutating live dirs
        with tempfile.TemporaryDirectory(prefix="kandela-restore-") as tmp_dir:
            tmp_root = Path(tmp_dir)
            with zipfile.ZipFile(archive_path, "r") as zf:
                for rel_str in verify.manifest.files:
                    rel = _validate_archive_relpath(rel_str)
                    out_file = tmp_root.joinpath(*rel.parts)
                    out_file.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(rel_str, "r") as src_fh, out_file.open("wb") as dst_fh:
                        shutil.copyfileobj(src_fh, dst_fh)

            # Flush & close any active in-memory session/DB locks before safety backup
            if callable(pre_swap_callback):
                pre_swap_callback()

            # Create verified safety backup of the current live state FIRST
            safety_record = self.create_backup(
                reason=BackupReason.SAFETY,
                retention_count=retention_count,
                prune=False,
            )

            rollback_dir = self._paths.backups_dir / f".restore-rollback-{uuid.uuid4().hex[:8]}"
            rollback_db_dir = rollback_dir / "db"
            rollback_sessions_dir = rollback_dir / "sessions"
            rollback_db_dir.mkdir(parents=True, exist_ok=True)

            replaced_dbs: list[Path] = []
            sessions_swapped = False
            try:
                # 1. Swap SQLite DB files atomically
                if self._paths.db_dir.is_dir():
                    for existing_db in self._paths.db_dir.glob("*.db"):
                        shutil.copy2(existing_db, rollback_db_dir / existing_db.name)
                # Checkpoint primary DB if present so stale WAL/SHM can be removed cleanly
                if self._paths.sqlite_path.is_file():
                    conn = sqlite3.connect(str(self._paths.sqlite_path), timeout=5.0)
                    try:
                        conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
                    finally:
                        conn.close()

                self._paths.db_dir.mkdir(parents=True, exist_ok=True)
                restored_db_src_dir = tmp_root / "db"
                restored_db_names = {p.name for p in restored_db_src_dir.glob("*.db")}
                for existing_db in list(self._paths.db_dir.glob("*.db")):
                    for suffix in ("-wal", "-shm"):
                        side = Path(f"{existing_db}{suffix}")
                        if side.exists():
                            side.unlink(missing_ok=True)
                    if existing_db.name not in restored_db_names:
                        existing_db.unlink(missing_ok=True)

                for src_db in restored_db_src_dir.glob("*.db"):
                    dst_db = self._paths.db_dir / src_db.name
                    tmp_db = self._paths.db_dir / f".{src_db.name}.{os.getpid()}.tmp"
                    shutil.copy2(src_db, tmp_db)
                    _fsync_file(tmp_db)
                    os.replace(tmp_db, dst_db)
                    replaced_dbs.append(dst_db)
                    wal_conn = sqlite3.connect(str(dst_db), timeout=5.0)
                    try:
                        wal_conn.execute("PRAGMA journal_mode = WAL;")
                        wal_conn.commit()
                    finally:
                        wal_conn.close()

                # 2. Swap sessions directory cleanly
                if self._paths.sessions_dir.exists():
                    shutil.move(str(self._paths.sessions_dir), str(rollback_sessions_dir))
                    sessions_swapped = True
                restored_sessions_src = tmp_root / "sessions"
                if restored_sessions_src.is_dir():
                    shutil.copytree(restored_sessions_src, self._paths.sessions_dir)
                else:
                    self._paths.sessions_dir.mkdir(parents=True, exist_ok=True)
            except Exception:
                # Roll back live DBs and sessions directory cleanly on any failure
                if sessions_swapped and rollback_sessions_dir.exists():
                    shutil.rmtree(self._paths.sessions_dir, ignore_errors=True)
                    shutil.move(str(rollback_sessions_dir), str(self._paths.sessions_dir))
                for rb_db in rollback_db_dir.glob("*.db"):
                    shutil.copy2(rb_db, self._paths.db_dir / rb_db.name)
                shutil.rmtree(rollback_dir, ignore_errors=True)
                raise

            shutil.rmtree(rollback_dir, ignore_errors=True)

        self.prune_backups(
            keep_count=retention_count,
            protected_ids={safety_record.backup_id, backup_id},
        )
        return BackupRestoreResponse(
            restored_backup_id=backup_id,
            safety_backup=safety_record,
            restart_required=True,
        )
