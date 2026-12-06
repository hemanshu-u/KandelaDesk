"""Tests for daily, pre-migration, manual, verified restore, and export/import backups."""

from __future__ import annotations

import gzip
import json
import shutil
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.backups import BackupManager, BackupReason
from app.core.config import Settings
from app.core.errors import BadRequestError
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import DEFAULT_MIGRATIONS_DIR, run_migrations
from app.main import create_app


def _make_paths(tmp_path: Path):
    settings = Settings(data_dir=tmp_path / "data", auth_token="tok-backups")
    paths = settings.resolve_paths()
    paths.ensure_exists()
    return settings, paths


def test_backup_contents_exclude_parquet_and_daily_deduplicates(tmp_path: Path) -> None:
    settings, paths = _make_paths(tmp_path)
    # Seed fake market Parquet (must NOT be copied) & cache file (must NOT be copied)
    parquet_file = paths.market_dir / "EURUSD_1m_2025.parquet"
    parquet_file.write_bytes(b"PAR1_FAKE_MARKET_DATA")
    (paths.candle_cache_dir / "cached.bin").write_bytes(b"CACHE_BYTES")

    # Seed session blob & journal attachment under sessions/
    sess_dir = paths.sessions_dir / "sess_1"
    sess_dir.mkdir(parents=True, exist_ok=True)
    blob_path = sess_dir / "state.json.gz"
    with gzip.open(blob_path, "wb") as gz:
        gz.write(json.dumps({"session_id": "sess_1", "equity": "10500.00"}).encode("utf-8"))
    shot_path = sess_dir / "journal" / "shot.png"
    shot_path.parent.mkdir(parents=True, exist_ok=True)
    shot_path.write_bytes(b"\x89PNG\r\n\x1a\n")

    # Create DB via app launch (which also triggers automatic daily backup)
    app = create_app(settings, console_logging=False)
    mgr = BackupManager(paths)
    listed = mgr.list_backups(verify_deep=True)
    assert len(listed) == 1
    assert listed[0].reason == BackupReason.DAILY
    assert listed[0].verified is True

    # Inspect manifest and ZIP members: sessions & DB included, Parquet & cache excluded
    with zipfile.ZipFile(listed[0].file_path, "r") as zf:
        names = set(zf.namelist())
        assert "manifest.json" in names
        assert "db/trading_astra.db" in names
        assert "sessions/sess_1/state.json.gz" in names
        assert "sessions/sess_1/journal/shot.png" in names
        assert not any("parquet" in n.lower() for n in names)
        assert not any("cache" in n.lower() for n in names)

    # Same UTC day launch does NOT create another daily backup
    assert app.state.backup_manager.maybe_create_daily_backup() is None
    # Next UTC day DOES create another daily backup
    next_day = mgr.maybe_create_daily_backup(today_utc_date="2099-01-02")
    assert next_day is not None
    assert next_day.reason == BackupReason.DAILY


def test_pre_migration_backup_created_before_applying_pending_migration(tmp_path: Path) -> None:
    settings, paths = _make_paths(tmp_path)
    # Apply only earlier migrations (all except the latest migration)
    migs = sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql"))
    assert len(migs) >= 2
    old_migs_dir = tmp_path / "old_migrations"
    old_migs_dir.mkdir(parents=True, exist_ok=True)
    for m in migs[:-1]:
        shutil.copy2(m, old_migs_dir / m.name)

    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr, migrations_dir=old_migs_dir)

    # First create_app sees the latest migration pending -> creates PRE_MIGRATION backup first
    create_app(settings, console_logging=False)
    mgr = BackupManager(paths)
    reasons = [b.reason for b in mgr.list_backups()]
    assert BackupReason.PRE_MIGRATION in reasons


def test_retention_pruning_keeps_latest_n_and_ignores_corrupt_restore(tmp_path: Path) -> None:
    _, paths = _make_paths(tmp_path)
    conn = sqlite3.connect(str(paths.sqlite_path))
    conn.execute("CREATE TABLE t1 (id INTEGER PRIMARY KEY, val TEXT);")
    conn.execute("INSERT INTO t1 (val) VALUES ('initial');")
    conn.commit()
    conn.close()

    mgr = BackupManager(paths)
    for _ in range(5):
        mgr.create_backup(reason=BackupReason.MANUAL, retention_count=3, prune=True)
    listed = mgr.list_backups()
    assert len(listed) == 3

    # Tamper a copy and verify restore refuses it without touching live DB
    bad_zip = paths.backups_dir / "corrupt-test.zip"
    bad_zip.write_bytes(b"NOT_A_VALID_ZIP_ARCHIVE")
    with pytest.raises(BadRequestError):
        mgr.restore_backup("corrupt-test")

    conn = sqlite3.connect(str(paths.sqlite_path))
    try:
        row = conn.execute("SELECT val FROM t1 WHERE id = 1;").fetchone()
        assert row is not None and row[0] == "initial"
    finally:
        conn.close()


def test_atomic_restore_creates_safety_backup_and_preserves_parquet(
    client: TestClient,
    auth_headers: dict[str, str],
    test_settings: Settings,
) -> None:
    paths = test_settings.resolve_paths()
    parquet_path = paths.market_dir / "TEST_1m.parquet"
    parquet_path.write_bytes(b"PARQUET_MUST_SURVIVE")

    # Set recognizable state v1 and take manual backup
    res = client.put(
        "/api/v1/settings/workspace",
        headers=auth_headers,
        json={"replay_default_speed": 4.0},
    )
    assert res.status_code == 200
    snap1 = client.post("/api/v1/backups", headers=auth_headers, json={"reason": "manual"})
    assert snap1.status_code == 200
    snap1_id = snap1.json()["backup_id"]

    # Mutate live setting to v2
    res2 = client.put(
        "/api/v1/settings/workspace",
        headers=auth_headers,
        json={"replay_default_speed": 25.0},
    )
    assert res2.status_code == 200

    # Export snap1, verify externally, re-import
    export_dest = paths.exports_dir / "exported_snap1.zip"
    exp_res = client.post(
        f"/api/v1/backups/{snap1_id}/export",
        headers=auth_headers,
        json={"target_path": str(export_dest)},
    )
    assert exp_res.status_code == 200
    assert export_dest.is_file()

    imp_res = client.post(
        "/api/v1/backups/import",
        headers=auth_headers,
        json={"file_path": str(export_dest)},
    )
    assert imp_res.status_code == 200
    assert imp_res.json()["reason"] == "imported"

    # Restore snap1 -> creates safety backup with v2, restores v1, preserves parquet
    rest_res = client.post(f"/api/v1/backups/{snap1_id}/restore", headers=auth_headers)
    assert rest_res.status_code == 200
    rest_json = rest_res.json()
    assert rest_json["restart_required"] is True
    assert rest_json["safety_backup"]["reason"] == "safety"

    # Live settings reflect v1 again
    after = client.get("/api/v1/settings", headers=auth_headers).json()
    assert after["workspace"]["replay_default_speed"] == 4.0
    assert parquet_path.read_bytes() == b"PARQUET_MUST_SURVIVE"
