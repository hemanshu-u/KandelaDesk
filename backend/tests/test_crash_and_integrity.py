"""Tests for local crash reports, startup integrity checks, and safe non-destructive repairs."""

from __future__ import annotations

import gzip
import hashlib
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.constants import APP_VERSION
from app.core.crash_reports import write_crash_report
from app.health import IntegrityService


def test_local_crash_report_includes_stack_versions_and_recent_logs(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data", auth_token="tok-crash")
    paths = settings.resolve_paths()
    paths.ensure_exists()

    paths.backend_log_path.write_text("line-b1\nline-b2\n", encoding="utf-8")
    (paths.logs_dir / "electron.log").write_text("line-e1\nline-e2\n", encoding="utf-8")

    try:
        raise RuntimeError("Simulated sidecar crash")
    except RuntimeError as exc:
        report_path = write_crash_report(
            paths,
            source="sidecar-http",
            exc_type=type(exc),
            exc_value=exc,
            exc_tb=exc.__traceback__,
        )

    assert report_path is not None and report_path.is_file()
    payload = json.loads(report_path.read_text(encoding="utf-8"))
    assert payload["app_version"] == APP_VERSION
    assert "python_version" in payload
    assert "Simulated sidecar crash" in payload["message"]
    assert "RuntimeError" in payload["stack"]
    assert payload["recent_backend_logs"][-2:] == ["line-b1", "line-b2"]
    assert payload["recent_electron_logs"][-2:] == ["line-e1", "line-e2"]


def test_integrity_checks_and_safe_repairs_never_delete_user_data(
    client: TestClient,
    auth_headers: dict[str, str],
    test_settings: Settings,
) -> None:
    paths = test_settings.resolve_paths()

    # Load synthetic sample so valid Parquet files exist
    sample_res = client.post("/api/v1/data/sample", headers=auth_headers)
    assert sample_res.status_code == 200

    # Healthy baseline
    healthy = client.get("/api/v1/health/integrity", headers=auth_headers)
    assert healthy.status_code == 200
    body = healthy.json()
    assert body["status"] == "ok"
    assert len(body["checks"]) == 4

    # Create a session with primary + backup compressed state blobs
    session_repo = client.app.state.session_repo  # type: ignore[attr-defined]
    from app.core.timeframes import Timeframe
    from app.sessions.models import SessionRecord, SessionStatus, SessionSummary

    now = datetime(2025, 2, 1, tzinfo=UTC)
    sess = session_repo.create_session(
        SessionRecord(
            id="sess_recover_1",
            name="Recoverable Session",
            strategy_name="SMC",
            symbol="SAMPLE_XAUUSD",
            timeframe_last_used=Timeframe.H1,
            date_range_start_utc=datetime(2025, 1, 1, tzinfo=UTC),
            date_range_end_utc=datetime(2025, 2, 1, tzinfo=UTC),
            replay_start_utc=datetime(2025, 1, 15, tzinfo=UTC),
            status=SessionStatus.ACTIVE,
            created_at_utc=now,
            updated_at_utc=now,
            last_opened_at_utc=now,
            account_config={"starting_balance": "10000", "currency": "USD"},
            cost_config={},
            risk_config={},
            challenge_config={},
            conversion_rates={},
            summary=SessionSummary(),
        )
    )
    sess_dir = paths.sessions_dir / sess.id
    sess_dir.mkdir(parents=True, exist_ok=True)
    good_gz = gzip.compress(b'{"replay_state":{},"runtime_state":{},"chart_state":{}}')
    good_sha = hashlib.sha256(good_gz).hexdigest()
    (sess_dir / "state_v1.json.gz").write_bytes(good_gz)
    (sess_dir / "state_v2.json.gz").write_bytes(b"CORRUPTED_PRIMARY_BYTES")

    conn = sqlite3.connect(str(paths.sqlite_path))
    try:
        conn.execute(
            """
            INSERT INTO session_state (
                session_id, replay_state_json, runtime_state_json, chart_state_json,
                storage_mode, blob_path, blob_sha256, backup_blob_path, backup_sha256,
                saved_at_utc, state_version
            ) VALUES (?, '{}', '{}', '{}', 'compressed_blob', 'state_v2.json.gz', ?,
                      'state_v1.json.gz', ?, ?, 2);
            """,
            (sess.id, good_sha, good_sha, "2025-02-01T00:00:00Z"),
        )
        conn.commit()
    finally:
        conn.close()

    # Integrity check detects primary checksum mismatch without deleting session row
    bad_res = client.post("/api/v1/health/integrity/run", headers=auth_headers)
    assert bad_res.status_code == 200
    bad_json = bad_res.json()
    assert bad_json["status"] == "error"
    assert any(i["code"] == "session_blob_checksum_mismatch" for i in bad_json["issues"])

    # Create a dummy candle cache file and test rebuild_candle_cache repair
    dummy_cache = paths.candle_cache_dir / "SAMPLE_XAUUSD" / "h1_ny1700_v1.parquet"
    dummy_cache.parent.mkdir(parents=True, exist_ok=True)
    dummy_cache.write_bytes(b"TEMP_CACHE")
    cache_rep = client.post(
        "/api/v1/health/repair",
        headers=auth_headers,
        json={"action": "rebuild_candle_cache"},
    )
    assert cache_rep.status_code == 200
    assert not dummy_cache.exists()

    # Safe reindex_and_recover promotes backup_blob_path -> restores healthy session state
    recover_rep = client.post(
        "/api/v1/health/repair",
        headers=auth_headers,
        json={"action": "reindex_and_recover"},
    )
    assert recover_rep.status_code == 200
    recover_json = recover_rep.json()
    assert recover_json["ok"] is True
    assert recover_json["details"]["recovered_blobs"] == 1
    assert recover_json["report"]["status"] == "ok"

    # Corrupt Parquet footer check
    sample_pq = next(paths.market_dir.rglob("*.parquet"))
    original_bytes = sample_pq.read_bytes()
    try:
        sample_pq.write_bytes(b"NOT_PARQUET")
        svc: IntegrityService = client.app.state.integrity_service  # type: ignore[attr-defined]
        pq_rep = svc.run_checks()
        assert pq_rep.status == "error"
        assert any(i.code == "parquet_corrupt" for i in pq_rep.issues)
    finally:
        sample_pq.write_bytes(original_bytes)
