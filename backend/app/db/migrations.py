"""Versioned, idempotent SQL migration runner for SQLite."""

from __future__ import annotations

import logging
import re
import sys
from pathlib import Path

from app.core.errors import StorageError
from app.core.timeframes import format_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager

logger = logging.getLogger("kandeladesk.db.migrations")


def _resolve_default_migrations_dir() -> Path:
    local = Path(__file__).resolve().parent / "migrations"
    if local.is_dir():
        return local
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        bundled = Path(meipass) / "app" / "db" / "migrations"
        if bundled.is_dir():
            return bundled
    return local


DEFAULT_MIGRATIONS_DIR = _resolve_default_migrations_dir()
_MIGRATION_FILENAME_RE = re.compile(r"^(\d{4})_([a-z0-9_]+)\.sql$")


def _discover_migrations(migrations_dir: Path) -> list[tuple[int, str, Path]]:
    if not migrations_dir.exists():
        raise StorageError(
            "SQLite migrations directory does not exist.",
            details={"migrations_dir": str(migrations_dir)},
        )
    migrations: list[tuple[int, str, Path]] = []
    for path in sorted(migrations_dir.glob("*.sql")):
        match = _MIGRATION_FILENAME_RE.match(path.name)
        if not match:
            raise StorageError(
                f"Invalid migration filename {path.name!r}; expected NNNN_name.sql.",
                details={"file": str(path)},
            )
        version = int(match.group(1))
        migrations.append((version, path.name, path))
    migrations.sort(key=lambda item: item[0])
    return migrations


def get_applied_versions(conn_mgr: SQLiteConnectionManager) -> list[int]:
    """Return all migration version integers already recorded in `schema_migrations`."""
    with conn_mgr.connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations';"
        ).fetchone()
        if not row:
            return []
        rows = conn.execute(
            "SELECT version FROM schema_migrations ORDER BY version ASC;"
        ).fetchall()
        return [int(r["version"]) for r in rows]


def has_pending_migrations(
    conn_mgr: SQLiteConnectionManager,
    migrations_dir: Path | None = None,
) -> bool:
    """Return True if the database exists and has unapplied SQLite migrations."""
    if not conn_mgr.db_path.is_file():
        return False
    directory = migrations_dir or DEFAULT_MIGRATIONS_DIR
    migrations = _discover_migrations(directory)
    applied = set(get_applied_versions(conn_mgr))
    return any(version not in applied for version, _, _ in migrations)


def run_migrations(
    conn_mgr: SQLiteConnectionManager,
    migrations_dir: Path | None = None,
) -> int:
    """Apply pending SQL migrations inside atomic transactions and return latest version."""
    directory = migrations_dir or DEFAULT_MIGRATIONS_DIR
    migrations = _discover_migrations(directory)

    with conn_mgr.transaction() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at_utc TEXT NOT NULL
            );
            """
        )

    applied = set(get_applied_versions(conn_mgr))
    latest_version = max(applied, default=0)

    for version, name, sql_path in migrations:
        if version in applied:
            continue

        sql_script = sql_path.read_text(encoding="utf-8")
        applied_at = format_iso_utc(utc_now())
        logger.info("Applying SQLite migration %04d (%s)", version, name)

        with conn_mgr.transaction() as conn:
            # Strip transaction statements if a script were to include them, and run statements.
            # executescript() auto-commits before running, so execute individual statements instead.
            for statement in _split_sql_statements(sql_script):
                conn.execute(statement)

            conn.execute(
                """
                INSERT INTO schema_migrations (version, name, applied_at_utc)
                VALUES (?, ?, ?);
                """,
                (version, name, applied_at),
            )
            conn.execute(
                """
                INSERT INTO app_meta (key, value, updated_at_utc)
                VALUES ('schema_version', ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (str(version), applied_at),
            )

        latest_version = max(latest_version, version)

    return latest_version


def _split_sql_statements(sql_script: str) -> list[str]:
    """Split a SQL file into non-empty statements while preserving comments safely."""
    lines = [
        line for line in sql_script.splitlines() if not line.lstrip().startswith("--")
    ]
    cleaned = "\n".join(lines)
    return [stmt.strip() for stmt in cleaned.split(";") if stmt.strip()]
