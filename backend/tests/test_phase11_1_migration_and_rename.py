"""Phase 11.1 tests: copy+verify migration, session resume parity, path repair & header fallback."""

from __future__ import annotations

import gzip
import hashlib
import json
import shutil
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.migration_verify import verify_migrated_data
from app.main import create_app


def _write_csv(path: Path, start: datetime, minutes: int) -> None:
    lines = ["time,open,high,low,close,volume"]
    for i in range(minutes):
        ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        op = 2400.0 + i * 0.4
        lines.append(f"{ts},{op:.2f},{op + 1.2:.2f},{op - 0.8:.2f},{op + 0.3:.2f},25")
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
                    "source_name": "p111-fixture",
                    "source_timezone": "UTC",
                    "bar_timestamp_convention": "open",
                    "priority": 200,
                }
            ]
        },
    )
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    for _ in range(100):
        status = client.get(f"/api/v1/data/imports/{job_id}", headers=headers).json()
        if status["status"] == "completed":
            return
    raise AssertionError("Timed out waiting for synthetic import completion.")


def _sha256_tree(root: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            out[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def test_migration_copy_verify_session_resume_parity_and_path_repair(tmp_path: Path) -> None:
    """Realistic TradingAstra -> KandelaDesk data copy verifies hashes and resumes identically."""
    old_data = tmp_path / "TradingAstra"
    new_data = tmp_path / "KandelaDesk"
    token = "p111-mig-token"
    headers = {"X-Kandela-Token": token}
    t0 = datetime(2025, 3, 3, 8, 0, tzinfo=UTC)
    csv_path = tmp_path / "xau_mig.csv"
    _write_csv(csv_path, t0, 240)

    r_start = (t0 + timedelta(minutes=10)).isoformat().replace("+00:00", "Z")
    r_end = (t0 + timedelta(minutes=200)).isoformat().replace("+00:00", "Z")
    replay_start = (t0 + timedelta(minutes=20)).isoformat().replace("+00:00", "Z")

    app_old = create_app(Settings(data_dir=old_data, auth_token=token), console_logging=False)
    sess1_expected: dict[str, object] = {}
    sess2_expected: dict[str, object] = {}

    with TestClient(app_old) as client:
        _import_xauusd_sync(client, headers, csv_path)

        # Create template 1 (session template) and template 2 (chart appearance template)
        st_res = client.post(
            "/api/v1/session-templates",
            headers=headers,
            json={
                "name": "Gold Breakout Preset",
                "config": {"timeframe": "1m", "starting_balance": "25000.00", "leverage": 100},
            },
        )
        assert st_res.status_code in (200, 201), st_res.text

        ct_res = client.post(
            "/api/v1/chart-templates",
            headers=headers,
            json={
                "name": "Clean Desk",
                "config": {
                    "scale_mode": "normal",
                    "auto_scale": True,
                    "invert_scale": False,
                    "indicators": [],
                    "legend": {
                        "show_ohlc_legend": True,
                        "show_indicator_legend": True,
                        "chart_show_trade_lines": True,
                    },
                },
            },
        )
        assert ct_res.status_code == 200, ct_res.text

        # Force external .json.gz blob generation to test compressed blob SHA verification cleanly
        app_old.state.session_repo._blob_threshold_bytes = 64

        # Session 1: trade -> step -> close 1 / keep 1 open -> journal -> drawing
        s1_resp = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Migration Session A",
                "strategy_name": "NY Open",
                "symbol": "XAUUSD",
                "timeframe": "1m",
                "date_range_start_utc": r_start,
                "date_range_end_utc": r_end,
                "replay_start_utc": replay_start,
                "starting_balance": "10000.00",
                "currency": "USD",
                "leverage": 100,
            },
        )
        assert s1_resp.status_code == 200, s1_resp.text
        s1 = s1_resp.json()["session"]
        s1_id = s1["id"]
        o1 = client.post(f"/api/v1/sessions/{s1_id}/open", headers=headers).json()
        rid1 = o1["replay_state"]["state"]["replay_id"]

        # Place closed trade + second still-open trade + pending limit order
        buy1 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid1,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.20",
            },
        )
        assert buy1.status_code == 200, buy1.text
        pos1_id = buy1.json()["state"]["open_positions"][0]["id"]

        step1 = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid1, "direction": "forward", "steps": 5},
        )
        assert step1.status_code == 200
        close1 = client.post(
            f"/api/v1/trading/positions/{pos1_id}/close",
            headers=headers,
            json={"replay_id": rid1},
        )
        assert close1.status_code == 200

        buy2 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid1,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.10",
            },
        )
        assert buy2.status_code == 200, buy2.text

        lim1 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid1,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "limit",
                "volume": "0.15",
                "price": "2380.00",
            },
        )
        assert lim1.status_code == 200, lim1.text

        step2 = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid1, "direction": "forward", "steps": 6},
        )
        assert step2.status_code == 200

        # Journal entry on closed position
        j_res = client.put(
            f"/api/v1/journal/sessions/{s1_id}/positions/{pos1_id}",
            headers=headers,
            json={
                "note": "Clean NY continuation entry",
                "tags": ["trend", "a-plus"],
                "emotion": "calm",
                "confidence_rating": 5,
                "setup_label": "Breakout",
            },
        )
        assert j_res.status_code == 200, j_res.text

        # Drawing on Session 1
        d_res = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s1_id,
                "symbol": "XAUUSD",
                "tool_type": "horizontal_line",
                "name": "Key Level",
                "anchors": [{"time_utc": replay_start, "price": "2412.50"}],
            },
        )
        assert d_res.status_code == 200, d_res.text

        save1 = client.post(f"/api/v1/sessions/{s1_id}/save", headers=headers)
        assert save1.status_code == 200

        re_t = client.get(
            "/api/v1/trading/state", params={"replay_id": rid1}, headers=headers
        ).json()
        re_h = client.get(
            "/api/v1/trading/history", params={"replay_id": rid1}, headers=headers
        ).json()
        sess1_expected = {
            "id": s1_id,
            "cursor_utc": step2.json()["state"]["cursor_utc"],
            "balance": re_t["account"]["balance"],
            "open_positions": len(re_t["open_positions"]),
            "pending_orders": len(re_t["pending_orders"]),
            "closed_trades": re_h["total_closed_positions"],
        }

        # Session 2: second independent session with drawing
        s2_resp = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Migration Session B",
                "strategy_name": "London Sweep",
                "symbol": "XAUUSD",
                "timeframe": "1m",
                "date_range_start_utc": r_start,
                "date_range_end_utc": r_end,
                "replay_start_utc": (t0 + timedelta(minutes=40)).isoformat().replace("+00:00", "Z"),
                "starting_balance": "50000.00",
                "currency": "USD",
                "leverage": 50,
            },
        )
        assert s2_resp.status_code == 200, s2_resp.text
        s2 = s2_resp.json()["session"]
        s2_id = s2["id"]
        o2 = client.post(f"/api/v1/sessions/{s2_id}/open", headers=headers).json()
        rid2 = o2["replay_state"]["state"]["replay_id"]
        step2_b = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid2, "direction": "forward", "steps": 4},
        )
        assert step2_b.status_code == 200
        client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s2_id,
                "symbol": "XAUUSD",
                "tool_type": "trendline",
                "name": "London TL",
                "anchors": [
                    {"time_utc": replay_start, "price": "2405.00"},
                    {"time_utc": r_end, "price": "2450.00"},
                ],
            },
        )
        client.post(f"/api/v1/sessions/{s2_id}/save", headers=headers)
        sess2_expected = {
            "id": s2_id,
            "cursor_utc": step2_b.json()["state"]["cursor_utc"],
        }
        client.post("/api/v1/sessions/close-active", headers=headers)

    # Inject a simulated internal old-AppData path reference in settings to verify path repair
    conn = sqlite3.connect(old_data / "db" / "trading_astra.db")
    try:
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value, updated_at_utc) "
            "VALUES ('custom_export_dir', ?, '2026-01-01T00:00:00Z');",
            (str(old_data / "exports" / "custom"),),
        )
        conn.commit()
    finally:
        conn.close()

    pre_copy_hashes = _sha256_tree(old_data)

    # Copy old_data -> new_data (never move!)
    shutil.copytree(old_data, new_data)

    # Verify old_data remains completely untouched
    assert _sha256_tree(old_data) == pre_copy_hashes

    # Verify via production verifier module
    res = verify_migrated_data(target_data_dir=new_data, source_data_dir=old_data)
    assert res.ok is True, res.error
    assert len(res.sqlite_files_verified) >= 1
    assert len(res.session_state_files_verified) >= 2
    assert res.sessions_checked == 2
    assert res.sessions_openable == 2
    assert res.journal_entries_count == 1
    assert res.drawings_count == 2
    assert res.templates_count == 2
    assert any(
        rw["new"].startswith(str(new_data.resolve())) for rw in res.path_rewrites
    )

    # Launch new KandelaDesk backend against migrated new_data & confirm identical resume state
    app_new = create_app(Settings(data_dir=new_data, auth_token=token), console_logging=False)
    with TestClient(app_new) as new_client:
        # Verify legacy X-Astra-Token fallback ALSO still authenticates cleanly
        assert (
            new_client.get("/api/v1/health", headers={"X-Astra-Token": token}).status_code == 200
        )

        # Open Session 1 and check cursor, balance, positions, orders, history, journal & drawings
        reopened1 = new_client.post(
            f"/api/v1/sessions/{sess1_expected['id']}/open", headers=headers
        ).json()
        assert reopened1["replay_state"]["state"]["cursor_utc"] == sess1_expected["cursor_utc"]
        assert reopened1["trading_state"]["account"]["balance"] == sess1_expected["balance"]
        assert (
            len(reopened1["trading_state"]["open_positions"])
            == sess1_expected["open_positions"]
        )
        assert (
            len(reopened1["trading_state"]["pending_orders"])
            == sess1_expected["pending_orders"]
        )
        rid_new_1 = reopened1["replay_state"]["state"]["replay_id"]
        new_hist = new_client.get(
            "/api/v1/trading/history", params={"replay_id": rid_new_1}, headers=headers
        ).json()
        assert new_hist["total_closed_positions"] == sess1_expected["closed_trades"]

        j_loaded = new_client.get(
            f"/api/v1/journal/sessions/{sess1_expected['id']}", headers=headers
        ).json()
        assert len(j_loaded["entries"]) == 1
        assert j_loaded["entries"][0]["note"] == "Clean NY continuation entry"

        d_loaded = new_client.get(
            "/api/v1/drawings",
            params={
                "scope_type": "session",
                "session_id": sess1_expected["id"],
                "symbol": "XAUUSD",
            },
            headers=headers,
        ).json()
        assert len(d_loaded["drawings"]) == 1
        assert d_loaded["drawings"][0]["name"] == "Key Level"

        # Templates intact
        st_loaded = new_client.get("/api/v1/session-templates", headers=headers).json()
        assert any(t["name"] == "Gold Breakout Preset" for t in st_loaded["templates"])
        ct_loaded = new_client.get("/api/v1/chart-templates", headers=headers).json()
        assert any(t["name"] == "Clean Desk" for t in ct_loaded["templates"])

        # Open Session 2 and confirm exact cursor parity
        reopened2 = new_client.post(
            f"/api/v1/sessions/{sess2_expected['id']}/open", headers=headers
        ).json()
        assert reopened2["replay_state"]["state"]["cursor_utc"] == sess2_expected["cursor_utc"]

        # Confirm rewritten internal path points cleanly to new_data
        conn2 = sqlite3.connect(new_data / "db" / "trading_astra.db")
        try:
            row_val = conn2.execute(
                "SELECT value FROM settings WHERE key = 'custom_export_dir';"
            ).fetchone()
            assert row_val is not None
            assert str(new_data.resolve()) in str(row_val[0])
            # Raw external source_dir CSV path (outside old_data) stayed untouched
            src_row = conn2.execute("SELECT file_path FROM data_sources LIMIT 1;").fetchone()
            assert src_row is not None
            assert str(src_row[0]) == str(csv_path)
        finally:
            conn2.close()


def test_migration_verify_catches_corrupted_gz_and_corrupted_sqlite(tmp_path: Path) -> None:
    """Verification fails cleanly when either a copied SQLite DB or `.json.gz` is corrupted."""
    src = tmp_path / "src_data"
    dst = tmp_path / "dst_data"
    t0 = datetime(2025, 4, 1, 10, 0, tzinfo=UTC)
    csv_path = tmp_path / "xau_c.csv"
    _write_csv(csv_path, t0, 60)

    token = "corrupt-check"
    headers = {"X-Kandela-Token": token}
    app = create_app(Settings(data_dir=src, auth_token=token), console_logging=False)
    with TestClient(app) as client:
        _import_xauusd_sync(client, headers, csv_path)
        app.state.session_repo._blob_threshold_bytes = 32
        s = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Corrupt Check",
                "strategy_name": "Strat",
                "symbol": "XAUUSD",
                "date_range_start_utc": t0.isoformat().replace("+00:00", "Z"),
                "date_range_end_utc": (
                    (t0 + timedelta(minutes=50)).isoformat().replace("+00:00", "Z")
                ),
                "replay_start_utc": (t0 + timedelta(minutes=10)).isoformat().replace("+00:00", "Z"),
            },
        ).json()["session"]
        client.post(f"/api/v1/sessions/{s['id']}/open", headers=headers)
        client.post(f"/api/v1/sessions/{s['id']}/save", headers=headers)
        client.post("/api/v1/sessions/close-active", headers=headers)

    shutil.copytree(src, dst)
    gz_files = list((dst / "sessions").rglob("*.json.gz"))
    assert gz_files
    # Corrupt gzip bytes without changing length
    orig = gz_files[0].read_bytes()
    gz_files[0].write_bytes(gzip.compress(b'{"corrupt":true}'))
    bad_gz = verify_migrated_data(target_data_dir=dst, source_data_dir=src)
    assert bad_gz.ok is False
    assert "SHA-256 mismatch" in (bad_gz.error or "")

    # Restore valid gz, then corrupt SQLite DB bytes -> caught
    gz_files[0].write_bytes(orig)
    db_file = dst / "db" / "trading_astra.db"
    db_file.write_bytes(b"not a valid sqlite database" * 20)
    bad_db = verify_migrated_data(target_data_dir=dst, source_data_dir=src)
    assert bad_db.ok is False


def test_source_hash_baseline_and_data_folder_are_parent_folder_independent(
    tmp_path: Path,
) -> None:
    """Source hash baseline uses relative `data` path and works under any renamed folder."""
    repo_root = Path(__file__).resolve().parents[2]
    baseline = json.loads((repo_root / "docs" / "source_hashes_baseline.json").read_text("utf-8"))
    assert baseline["source_dir"] == "data"
    assert not any(k in json.dumps(baseline) for k in ("C:\\Users\\", "/Users/"))

    renamed_project = tmp_path / "MyRenamedDesktopFolder"
    custom_data_src = renamed_project / "data"
    custom_data_src.mkdir(parents=True)
    sample = custom_data_src / "SAMPLE_XAUUSD.csv"
    _write_csv(sample, datetime(2025, 5, 1, 9, 0, tzinfo=UTC), 30)

    # Run backend resolve_paths + import strictly from arbitrary renamed parent folder
    app_dir = renamed_project / "app_runtime"
    app = create_app(Settings(data_dir=app_dir, auth_token="rel-tok"), console_logging=False)
    with TestClient(app) as client:
        _import_xauusd_sync(client, {"X-Kandela-Token": "rel-tok"}, sample)
        health = client.get("/api/v1/health", headers={"X-Kandela-Token": "rel-tok"}).json()
        assert health["status"] == "ok"
        assert Path(health["data_dir"]) == app_dir.resolve()
