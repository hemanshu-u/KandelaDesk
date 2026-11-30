"""Tests for SQLite connection pragmas and idempotent SQL migrations."""

from __future__ import annotations

from pathlib import Path

from app.db.connection import SQLiteConnectionManager
from app.db.migrations import get_applied_versions, run_migrations


def test_migrations_create_expected_tables_and_are_idempotent(tmp_path: Path) -> None:
    db_path = tmp_path / "db" / "test.db"
    mgr = SQLiteConnectionManager(db_path)

    version_first = run_migrations(mgr)
    assert version_first == 2
    assert get_applied_versions(mgr) == [1, 2]

    version_second = run_migrations(mgr)
    assert version_second == 2
    assert get_applied_versions(mgr) == [1, 2]

    healthy, schema_version = mgr.health_check()
    assert healthy is True
    assert schema_version == 2

    with mgr.connect() as conn:
        tables = {
            row["name"]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table';"
            ).fetchall()
        }
        expected_tables = {
            "app_meta",
            "settings",
            "schema_migrations",
            "instruments",
            "instrument_aliases",
        }
        assert expected_tables <= tables
        # Verify Phase 0 intentionally has no session or trade tables yet
        assert "sessions" not in tables
        assert "trades" not in tables

        jm = conn.execute("PRAGMA journal_mode;").fetchone()
        fk = conn.execute("PRAGMA foreign_keys;").fetchone()
        assert jm is not None and str(jm[0]).lower() == "wal"
        assert fk is not None and int(fk[0]) == 1
