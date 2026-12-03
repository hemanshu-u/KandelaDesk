"""Phase 7 tests: migration 0008, Drawings REST API, validation, isolation, duplicate & cascade."""

from __future__ import annotations

import shutil
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import DEFAULT_MIGRATIONS_DIR, get_applied_versions, run_migrations
from app.main import create_app


def _write_csv(path: Path, start: datetime, minutes: int) -> None:
    lines = ["time,open,high,low,close,volume"]
    for i in range(minutes):
        ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        op = 2300.0 + i * 0.25
        lines.append(f"{ts},{op:.2f},{op + 1.0:.2f},{op - 1.0:.2f},{op + 0.5:.2f},10")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _import_xauusd_sync(client: TestClient, headers: dict[str, str], csv_path: Path) -> None:
    resp = client.post(
        "/api/v1/data/imports",
        headers=headers,
        json={
            "files": [
                {
                    "file_path": str(csv_path),
                    "symbol": "XAUUSD",
                    "source_timezone": "UTC",
                    "bar_timestamp_convention": "open",
                    "priority": 200,
                }
            ]
        },
    )
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    deadline = time.monotonic() + 20.0
    while time.monotonic() < deadline:
        j = client.get(f"/api/v1/data/imports/{job_id}", headers=headers).json()
        if j.get("status") == "completed":
            return
        if j.get("status") == "failed":
            raise AssertionError(j.get("error_message"))
        time.sleep(0.05)
    raise AssertionError("Timed out importing synthetic CSV")


def _create_session(
    client: TestClient,
    headers: dict[str, str],
    *,
    name: str,
    start: datetime,
    minutes: int,
) -> dict[str, Any]:
    end = start + timedelta(minutes=minutes - 1)
    resp = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={
            "name": name,
            "strategy_name": "Trend",
            "symbol": "XAUUSD",
            "date_range_start_utc": start.isoformat().replace("+00:00", "Z"),
            "date_range_end_utc": end.isoformat().replace("+00:00", "Z"),
            "replay_start_utc": start.isoformat().replace("+00:00", "Z"),
            "timeframe_last_used": "15m",
            "starting_balance": "10000.00",
            "currency": "USD",
            "leverage": 100,
        },
    )
    assert resp.status_code == 200, resp.text
    return dict(resp.json()["session"])


def test_migration_0008_upgrade_from_0007_and_constraints(tmp_path: Path) -> None:
    pre_dir = tmp_path / "m_0007"
    pre_dir.mkdir()
    for path in sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql")):
        if not path.name.startswith(("0008_", "0009_", "0010_", "0011_")):
            shutil.copy2(path, pre_dir / path.name)

    mgr = SQLiteConnectionManager(tmp_path / "drawings_upgrade.db")
    assert run_migrations(mgr, migrations_dir=pre_dir) == 7
    assert run_migrations(mgr) == 11
    assert get_applied_versions(mgr) == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    assert run_migrations(mgr) == 11


def test_drawings_crud_validation_isolation_and_restart_persistence(tmp_path: Path) -> None:
    token = "phase7-token"
    headers = {"Authorization": f"Bearer {token}"}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau.csv"
    t0 = datetime(2025, 6, 2, 0, 0, tzinfo=UTC)
    _write_csv(csv_path, t0, 120)

    app = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app) as client:
        # Token auth required on all routes
        assert (
            client.get(
                "/api/v1/drawings",
                params={"scope_type": "explorer", "symbol": "XAUUSD"},
            ).status_code
            == 401
        )

        _import_xauusd_sync(client, headers, csv_path)
        sess_a = _create_session(client, headers, name="Session A", start=t0, minutes=120)
        sess_b = _create_session(client, headers, name="Session B", start=t0, minutes=120)

        # Validation rejects float price, naive UTC, wrong anchor counts, and invalid scopes
        assert (
            client.post(
                "/api/v1/drawings",
                headers=headers,
                json={
                    "scope_type": "explorer",
                    "symbol": "XAUUSD",
                    "tool_type": "trendline",
                    "anchors": [
                        {"time_utc": "2025-06-02T00:05:00Z", "price": 2305.5},  # float rejected
                        {"time_utc": "2025-06-02T00:25:00Z", "price": "2312.25"},
                    ],
                },
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/api/v1/drawings",
                headers=headers,
                json={
                    "scope_type": "explorer",
                    "symbol": "XAUUSD",
                    "tool_type": "trendline",
                    "anchors": [
                        {"time_utc": "2025-06-02T00:05:00", "price": "2305.50"},  # naive
                        {"time_utc": "2025-06-02T00:25:00Z", "price": "2312.25"},
                    ],
                },
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/api/v1/drawings",
                headers=headers,
                json={
                    "scope_type": "explorer",
                    "symbol": "XAUUSD",
                    "tool_type": "fib_extension",
                    "anchors": [  # needs 3 anchors
                        {"time_utc": "2025-06-02T00:05:00Z", "price": "2305.50"},
                        {"time_utc": "2025-06-02T00:25:00Z", "price": "2312.25"},
                    ],
                },
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/api/v1/drawings",
                headers=headers,
                json={
                    "scope_type": "explorer",
                    "session_id": sess_a["id"],
                    "symbol": "XAUUSD",
                    "tool_type": "horizontal_line",
                    "anchors": [{"time_utc": "2025-06-02T00:05:00Z", "price": "2310.00"}],
                },
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/api/v1/drawings",
                headers=headers,
                json={
                    "scope_type": "explorer",
                    "symbol": "XAUUSD",
                    "tool_type": "text",
                    "anchors": [{"time_utc": "2025-06-02T00:05:00Z", "price": "2310.00"}],
                    "props": {"text": "x" * 70_000},
                },
            ).status_code
            == 422
        )

        # Create Explorer drawing on XAUUSD + EURUSD (isolation check)
        r_exp = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "explorer",
                "symbol": "xauusd",
                "tool_type": "trendline",
                "name": "Exp Trend",
                "anchors": [
                    {"time_utc": "2025-06-02T00:05:00Z", "price": "2305.50"},
                    {"time_utc": "2025-06-02T00:35:00Z", "price": "2320.75"},
                ],
                "props": {"color": "#3b82f6", "width": 2},
                "visible_timeframes": ["15m", "1H"],
            },
        )
        assert r_exp.status_code == 200, r_exp.text
        exp_drawing = r_exp.json()
        assert exp_drawing["symbol"] == "XAUUSD"
        assert exp_drawing["anchors"][0]["price"] == "2305.50"

        r_eur = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "explorer",
                "symbol": "EURUSD",
                "tool_type": "horizontal_line",
                "anchors": [{"time_utc": "2025-06-02T00:05:00Z", "price": "1.08500"}],
            },
        )
        assert r_eur.status_code == 200

        # Create two Session A drawings and verify lock + reorder + defaults + Session B isolation
        r_s1 = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sess_a["id"],
                "symbol": "XAUUSD",
                "tool_type": "fib_retracement",
                "name": "Morning Fib",
                "anchors": [
                    {"time_utc": "2025-06-02T00:00:00Z", "price": "2300.00"},
                    {"time_utc": "2025-06-02T00:45:00Z", "price": "2330.00"},
                ],
                "props": {"extendLeft": True, "extendRight": False},
            },
        )
        assert r_s1.status_code == 200
        s1_id = r_s1.json()["id"]

        r_s2 = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sess_a["id"],
                "symbol": "XAUUSD",
                "tool_type": "rectangle",
                "anchors": [
                    {"time_utc": "2025-06-02T00:10:00Z", "price": "2305.00"},
                    {"time_utc": "2025-06-02T00:20:00Z", "price": "2315.00"},
                ],
            },
        )
        assert r_s2.status_code == 200
        s2_id = r_s2.json()["id"]

        # Lock s1 -> reject anchor edits until unlocked
        lock_res = client.patch(
            f"/api/v1/drawings/{s1_id}",
            headers=headers,
            json={"locked": True, "name": "Locked Fib"},
        )
        assert lock_res.status_code == 200
        assert lock_res.json()["locked"] is True

        blocked = client.patch(
            f"/api/v1/drawings/{s1_id}",
            headers=headers,
            json={"name": "Should Fail"},
        )
        assert blocked.status_code == 409
        assert blocked.json()["error"]["code"] == "drawing_locked"

        # Save tool defaults
        def_res = client.put(
            "/api/v1/drawings/defaults/rectangle",
            headers=headers,
            json={"props": {"color": "#f59e0b", "fillOpacity": 0.25}},
        )
        assert def_res.status_code == 200

        # Batch reorder Session A
        batch_res = client.post(
            "/api/v1/drawings/batch",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sess_a["id"],
                "symbol": "XAUUSD",
                "ordered_ids": [s2_id, s1_id],
            },
        )
        assert batch_res.status_code == 200
        ordered = batch_res.json()["drawings"]
        assert [d["id"] for d in ordered] == [s2_id, s1_id]
        assert [d["z_order"] for d in ordered] == [0, 1]

        # Scope isolation checks
        sess_a_list = client.get(
            "/api/v1/drawings",
            headers=headers,
            params={"scope_type": "session", "session_id": sess_a["id"], "symbol": "XAUUSD"},
        ).json()
        assert len(sess_a_list["drawings"]) == 2
        assert sess_a_list["tool_defaults"]["rectangle"]["color"] == "#f59e0b"

        sess_b_list = client.get(
            "/api/v1/drawings",
            headers=headers,
            params={"scope_type": "session", "session_id": sess_b["id"], "symbol": "XAUUSD"},
        ).json()
        assert sess_b_list["drawings"] == []

        exp_xau_list = client.get(
            "/api/v1/drawings",
            headers=headers,
            params={"scope_type": "explorer", "symbol": "XAUUSD"},
        ).json()
        assert [d["id"] for d in exp_xau_list["drawings"]] == [exp_drawing["id"]]

    # Simulate backend restart and verify identical persistence
    app2 = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app2) as client2:
        restored = client2.get(
            "/api/v1/drawings",
            headers=headers,
            params={"scope_type": "session", "session_id": sess_a["id"], "symbol": "XAUUSD"},
        ).json()
        assert [d["id"] for d in restored["drawings"]] == [s2_id, s1_id]
        assert restored["drawings"][1]["name"] == "Locked Fib"


def test_session_duplicate_cascade_delete_and_read_only_guards(tmp_path: Path) -> None:
    token = "phase7-dups"
    headers = {"Authorization": f"Bearer {token}"}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau.csv"
    t0 = datetime(2025, 6, 3, 0, 0, tzinfo=UTC)
    _write_csv(csv_path, t0, 120)

    app = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app) as client:
        _import_xauusd_sync(client, headers, csv_path)
        src = _create_session(client, headers, name="Source", start=t0, minutes=120)

        # Create drawing inside Source and Explorer
        r_src_d = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": src["id"],
                "symbol": "XAUUSD",
                "tool_type": "arrow",
                "anchors": [
                    {"time_utc": "2025-06-03T00:05:00Z", "price": "2305.00"},
                    {"time_utc": "2025-06-03T00:15:00Z", "price": "2310.00"},
                ],
            },
        )
        assert r_src_d.status_code == 200
        src_drawing_id = r_src_d.json()["id"]

        client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "explorer",
                "symbol": "XAUUSD",
                "tool_type": "vertical_line",
                "anchors": [{"time_utc": "2025-06-03T00:10:00Z", "price": "2300.00"}],
            },
        )

        # Duplicate with copy_drawings=True
        dup_with = client.post(
            f"/api/v1/sessions/{src['id']}/duplicate",
            headers=headers,
            json={"name": "With Drawings", "copy_period": True, "copy_drawings": True},
        )
        assert dup_with.status_code == 200
        dup_with_id = dup_with.json()["session"]["id"]

        with_drawings = client.get(
            "/api/v1/drawings",
            headers=headers,
            params={"scope_type": "session", "session_id": dup_with_id, "symbol": "XAUUSD"},
        ).json()["drawings"]
        assert len(with_drawings) == 1
        assert with_drawings[0]["id"] != src_drawing_id
        assert with_drawings[0]["tool_type"] == "arrow"

        # Duplicate with copy_drawings=False
        dup_without = client.post(
            f"/api/v1/sessions/{src['id']}/duplicate",
            headers=headers,
            json={"name": "No Drawings", "copy_period": True, "copy_drawings": False},
        )
        assert dup_without.status_code == 200
        dup_without_id = dup_without.json()["session"]["id"]
        assert (
            client.get(
                "/api/v1/drawings",
                headers=headers,
                params={"scope_type": "session", "session_id": dup_without_id, "symbol": "XAUUSD"},
            ).json()["drawings"]
            == []
        )

        # Open Source and end it -> drawings visible but edits return 409 session_read_only
        assert client.post(f"/api/v1/sessions/{src['id']}/open", headers=headers).status_code == 200
        assert (
            client.post(
                f"/api/v1/sessions/{src['id']}/end",
                headers=headers,
                json={"close_open_positions": True},
            ).status_code
            == 200
        )

        ro_create = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": src["id"],
                "symbol": "XAUUSD",
                "tool_type": "horizontal_line",
                "anchors": [{"time_utc": "2025-06-03T00:05:00Z", "price": "2301.00"}],
            },
        )
        assert ro_create.status_code == 409
        assert ro_create.json()["error"]["code"] == "session_read_only"

        assert (
            client.patch(
                f"/api/v1/drawings/{src_drawing_id}",
                headers=headers,
                json={"hidden": True},
            ).status_code
            == 409
        )
        assert (
            client.delete(
                f"/api/v1/drawings/{src_drawing_id}",
                headers=headers,
            ).status_code
            == 409
        )

        # GET still works on ended session
        ended_list = client.get(
            "/api/v1/drawings",
            headers=headers,
            params={"scope_type": "session", "session_id": src["id"], "symbol": "XAUUSD"},
        )
        assert ended_list.status_code == 200
        assert len(ended_list.json()["drawings"]) == 1

        # Deleting session cascade-deletes its SQLite chart_drawings rows while preserving Explorer
        assert (
            client.delete(f"/api/v1/sessions/{dup_with_id}", headers=headers).status_code == 200
        )
        assert (
            client.delete(f"/api/v1/sessions/{src['id']}", headers=headers).status_code == 200
        )

        # Check SQLite table directly: 0 session rows left, 1 explorer row still intact
        sqlite_mgr = app.state.sqlite
        with sqlite_mgr.connect() as conn:
            sess_count = conn.execute(
                "SELECT COUNT(*) AS cnt FROM chart_drawings WHERE scope_type = 'session';"
            ).fetchone()["cnt"]
            exp_count = conn.execute(
                "SELECT COUNT(*) AS cnt FROM chart_drawings WHERE scope_type = 'explorer';"
            ).fetchone()["cnt"]
        assert int(sess_count) == 0
        assert int(exp_count) == 1
