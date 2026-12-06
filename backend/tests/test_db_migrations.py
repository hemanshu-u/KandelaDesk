"""Tests for SQLite connection pragmas and idempotent SQL migrations."""

from __future__ import annotations

from pathlib import Path

from app.db.connection import SQLiteConnectionManager
from app.db.migrations import get_applied_versions, run_migrations


def test_migrations_create_expected_tables_and_are_idempotent(tmp_path: Path) -> None:
    db_path = tmp_path / "db" / "test.db"
    mgr = SQLiteConnectionManager(db_path)

    version_first = run_migrations(mgr)
    assert version_first == 12
    assert get_applied_versions(mgr) == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

    version_second = run_migrations(mgr)
    assert version_second == 12
    assert get_applied_versions(mgr) == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

    healthy, schema_version = mgr.health_check()
    assert healthy is True
    assert schema_version == 12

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
            "data_sources",
            "data_segments",
            "import_jobs",
            "validation_issues",
            "quarantined_rows",
            "source_seams",
            "symbol_data_versions",
            "chart_symbol_prefs",
            "replay_last_positions",
            "sessions",
            "session_state",
            "session_trades",
            "session_equity",
            "session_templates",
            "chart_templates",
            "chart_drawings",
            "drawing_tool_defaults",
            "chart_indicators",
            "indicator_scope_init",
            "alert_rules",
            "alert_events",
            "trade_journal",
            "session_review",
            "analytics_settings",
        }
        assert expected_tables <= tables

        tz_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'display_timezone';"
        ).fetchone()
        assert tz_row is not None and str(tz_row["value"]) == "Asia/Kolkata"
        anchor_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'daily_candle_anchor';"
        ).fetchone()
        assert anchor_row is not None
        assert str(anchor_row["value"]) == '{"tz":"America/New_York","time":"17:00"}'
        theme_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'ui_theme';"
        ).fetchone()
        assert theme_row is not None and str(theme_row["value"]) == "dark"

        assert "sessions" in tables
        assert "session_trades" in tables

        jm = conn.execute("PRAGMA journal_mode;").fetchone()
        fk = conn.execute("PRAGMA foreign_keys;").fetchone()
        assert jm is not None and str(jm[0]).lower() == "wal"
        assert fk is not None and int(fk[0]) == 1


def test_migration_0004_preserves_customized_legacy_anchor(tmp_path: Path) -> None:
    db_path = tmp_path / "db" / "legacy.db"
    mgr = SQLiteConnectionManager(db_path)

    # Simulate Phase 1 DB stopped at version 3 with a customized plain HH:MM string
    migrations_dir = Path(run_migrations.__code__.co_filename).resolve().parent / "migrations"
    with mgr.connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at_utc TEXT NOT NULL
            );
            """
        )
        for ver, fname in (
            (1, "0001_initial.sql"),
            (2, "0002_instruments.sql"),
            (3, "0003_data_manager.sql"),
        ):
            conn.executescript((migrations_dir / fname).read_text(encoding="utf-8"))
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at_utc) VALUES (?, ?, ?);",
                (ver, fname, "2026-01-01T00:00:00Z"),
            )
            conn.commit()
    with mgr.transaction() as conn:
        conn.execute(
            "UPDATE settings SET value = '05:30', updated_at_utc = '2026-06-01T00:00:00Z' "
            "WHERE key = 'daily_candle_anchor';"
        )

    assert run_migrations(mgr) == 12
    with mgr.connect() as conn:
        row = conn.execute(
            "SELECT value FROM settings WHERE key = 'daily_candle_anchor';"
        ).fetchone()
        assert row is not None
        assert str(row["value"]) == '{"tz":"UTC","time":"05:30"}'
