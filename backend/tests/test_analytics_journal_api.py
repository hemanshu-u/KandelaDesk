"""Phase 10 REST API tests: analytics, journal, ended edits, dup, exports & restart."""

from __future__ import annotations

import base64
import csv
import io
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

VALID_PNG_B64 = base64.b64encode(
    base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
    )
).decode("ascii")


def _write_csv(path: Path, start: datetime, minutes: int = 120) -> None:
    lines = ["time,open,high,low,close,volume"]
    px = 2600.0
    for i in range(minutes):
        ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        # Alternate upward/downward moves so both winning and losing trades happen easily
        delta = 2.0 if (i % 4 in (0, 1)) else -1.5
        op = px
        cl = op + delta
        hi = max(op, cl) + 0.5
        lo = min(op, cl) - 0.5
        lines.append(f"{ts},{op:.2f},{hi:.2f},{lo:.2f},{cl:.2f},25")
        px = cl
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _import_symbol(client: TestClient, headers: dict[str, str], csv_path: Path) -> None:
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
    raise AssertionError("Timed out importing CSV")


def test_analytics_and_journal_rest_lifecycle_exports_duplicate_cascade_and_restart(
    tmp_path: Path,
) -> None:
    token = "p10-api-secret"
    headers = {"Authorization": f"Bearer {token}"}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau_api.csv"
    t0 = datetime(2025, 3, 3, 8, 0, tzinfo=UTC)
    _write_csv(csv_path, t0, 150)

    app1 = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app1) as client:
        # 1. Auth required
        assert client.get("/api/v1/analytics/strategies").status_code == 401
        assert client.get("/api/v1/journal/tags/suggestions").status_code == 401

        _import_symbol(client, headers, csv_path)

        # Verify GET /settings exposes analytics config & settings update works
        s_resp = client.get("/api/v1/settings", headers=headers)
        assert s_resp.status_code == 200
        assert len(s_resp.json()["analytics"]["session_windows"]) == 3

        upd_aset = client.put(
            "/api/v1/analytics/settings",
            headers=headers,
            json={
                "mistakes_checklist": ["FOMO Entry", "Cut Winner Early"],
                "session_windows": [
                    {"name": "Asia", "start_utc": "00:00", "end_utc": "07:00"},
                    {"name": "London", "start_utc": "07:00", "end_utc": "13:00"},
                    {"name": "New York", "start_utc": "13:00", "end_utc": "21:00"},
                ],
            },
        )
        assert upd_aset.status_code == 200
        assert upd_aset.json()["mistakes_checklist"] == ["FOMO Entry", "Cut Winner Early"]

        # Create 2 sessions under Strategy "Momentum"
        start_iso = t0.isoformat()
        end_iso = (t0 + timedelta(minutes=140)).isoformat()
        create1 = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Momentum Run A",
                "strategy_name": "Momentum",
                "symbol": "XAUUSD",
                "date_range_start_utc": start_iso,
                "date_range_end_utc": end_iso,
                "replay_start_utc": start_iso,
                "timeframe": "1m",
                "starting_balance": "10000.00",
            },
        )
        assert create1.status_code in (200, 201), create1.text
        sid_a = create1.json()["session"]["id"]

        create2 = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Momentum Run B",
                "strategy_name": "Momentum",
                "symbol": "XAUUSD",
                "date_range_start_utc": start_iso,
                "date_range_end_utc": end_iso,
                "replay_start_utc": start_iso,
                "timeframe": "1m",
                "starting_balance": "10000.00",
            },
        )
        assert create2.status_code in (200, 201), create2.text
        sid_b = create2.json()["session"]["id"]

        # Open Run A and execute 3 trades (mix of win & loss)
        o_a = client.post(f"/api/v1/sessions/{sid_a}/open", headers=headers)
        assert o_a.status_code == 200
        rid_a = o_a.json()["replay_state"]["state"]["replay_id"]

        pos_ids_a: list[str] = []
        for idx, side in enumerate(["buy", "sell", "buy"]):
            assert (
                client.post(
                    "/api/v1/replay/step",
                    headers=headers,
                    json={"replay_id": rid_a, "direction": "forward", "steps": 2},
                ).status_code
                == 200
            )
            ord_res = client.post(
                "/api/v1/trading/orders",
                headers=headers,
                json={
                    "replay_id": rid_a,
                    "symbol": "XAUUSD",
                    "side": side,
                    "order_type": "market",
                    "volume": "0.10",
                },
            )
            assert ord_res.status_code == 200
            pid = ord_res.json()["state"]["open_positions"][-1]["id"]
            pos_ids_a.append(pid)
            assert (
                client.post(
                    "/api/v1/replay/step",
                    headers=headers,
                    json={"replay_id": rid_a, "direction": "forward", "steps": 2 + idx},
                ).status_code
                == 200
            )
            assert (
                client.post(
                    f"/api/v1/trading/positions/{pid}/close",
                    headers=headers,
                    json={"replay_id": rid_a},
                ).status_code
                == 200
            )

        # Verify Analytics matches GET /trading/history & /trading/state exact Decimals
        hist = client.get(
            "/api/v1/trading/history", headers=headers, params={"replay_id": rid_a}
        ).json()
        ana1 = client.get(f"/api/v1/analytics/sessions/{sid_a}", headers=headers)
        assert ana1.status_code == 200
        d1 = ana1.json()
        assert d1["cache_hit"] is False
        assert d1["summary"]["total_trades"] == hist["total_closed_positions"] == 3
        assert d1["summary"]["net_pnl"] == hist["totals"]["net_realized_pnl"]
        assert d1["summary"]["gross_pnl"] == hist["totals"]["gross_realized_pnl"]

        # Second identical call hits analytics cache
        ana2 = client.get(f"/api/v1/analytics/sessions/{sid_a}", headers=headers).json()
        assert ana2["cache_hit"] is True

        # Annotate first trade & upload PNG screenshot
        j_put = client.put(
            f"/api/v1/journal/sessions/{sid_a}/positions/{pos_ids_a[0]}",
            headers=headers,
            json={
                "note": "Entered with trend",
                "tags": ["trend", "london"],
                "emotion": "focused",
                "confidence_rating": 4,
                "setup_label": "Pullback",
                "mistakes": [],
            },
        )
        assert j_put.status_code == 200

        shot_up = client.post(
            f"/api/v1/journal/sessions/{sid_a}/positions/{pos_ids_a[0]}/screenshots",
            headers=headers,
            json={"image_base64": VALID_PNG_B64, "mime": "image/png", "caption": "Setup chart"},
        )
        assert shot_up.status_code == 200
        shot_id_a = shot_up.json()["screenshots"][0]["id"]
        shot_get = client.get(
            f"/api/v1/journal/sessions/{sid_a}/positions/{pos_ids_a[0]}/screenshots/{shot_id_a}",
            headers=headers,
        )
        assert shot_get.status_code == 200 and shot_get.headers["content-type"] == "image/png"

        rev_put = client.put(
            f"/api/v1/journal/sessions/{sid_a}/review",
            headers=headers,
            json={"note": "Followed rules", "rating": 5, "tags": ["disciplined"]},
        )
        assert rev_put.status_code == 200

        # End Session A -> read-only 409 on replay/trading mutations EXCEPT journal stays editable!
        end_res = client.post(f"/api/v1/sessions/{sid_a}/end", headers=headers, json={})
        assert end_res.status_code == 200
        ro_err = client.post(f"/api/v1/sessions/{sid_a}/save", headers=headers)
        assert ro_err.status_code == 409

        ended_j_edit = client.put(
            f"/api/v1/journal/sessions/{sid_a}/positions/{pos_ids_a[1]}",
            headers=headers,
            json={"note": "Added post-session note on ended session", "mistakes": ["FOMO Entry"]},
        )
        assert ended_j_edit.status_code == 200
        assert ended_j_edit.json()["note"] == "Added post-session note on ended session"
        ended_rev_edit = client.put(
            f"/api/v1/journal/sessions/{sid_a}/review",
            headers=headers,
            json={"note": "Updated post-close review", "rating": 4},
        )
        assert ended_rev_edit.status_code == 200

        # Open Run B and execute 1 trade so Strategy aggregate & Compare have 2+ populated sessions
        o_b = client.post(f"/api/v1/sessions/{sid_b}/open", headers=headers)
        assert o_b.status_code == 200
        rid_b = o_b.json()["replay_state"]["state"]["replay_id"]
        client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid_b, "direction": "forward", "steps": 3},
        )
        ob = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid_b,
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "market",
                "volume": "0.20",
            },
        ).json()
        pb = ob["state"]["open_positions"][-1]["id"]
        client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid_b, "direction": "forward", "steps": 3},
        )
        client.post(
            f"/api/v1/trading/positions/{pb}/close",
            headers=headers,
            json={"replay_id": rid_b},
        )

        # Strategy aggregate + Compare endpoints
        strats = client.get("/api/v1/analytics/strategies", headers=headers)
        assert strats.status_code == 200
        mom = next(r for r in strats.json()["strategies"] if r["strategy_name"] == "Momentum")
        assert mom["sessions_count"] == 2 and mom["total_trades"] == 4

        cmp_res = client.post(
            "/api/v1/analytics/compare",
            headers=headers,
            json={"session_ids": [sid_a, sid_b]},
        )
        assert cmp_res.status_code == 200
        assert len(cmp_res.json()["sessions"]) == 2
        assert len(cmp_res.json()["comparison_rows"]) >= 10
        assert client.post(
            "/api/v1/analytics/compare", headers=headers, json={"session_ids": [sid_a]}
        ).status_code == 400

        # Streamed CSV + JSON export & verify exact Decimal sums + exports folder copy
        csv_trades_res = client.get(
            f"/api/v1/analytics/sessions/{sid_a}/export/trades.csv", headers=headers
        )
        assert csv_trades_res.status_code == 200
        rows = list(csv.DictReader(io.StringIO(csv_trades_res.text)))
        assert len(rows) == 3
        csv_net_sum = sum((Decimal(r["net_pnl"]) for r in rows), Decimal("0"))
        assert f"{csv_net_sum:.2f}" == d1["summary"]["net_pnl"]
        assert rows[0]["journal_note"] == "Entered with trend"
        assert rows[1]["journal_note"] == "Added post-session note on ended session"

        csv_eq_res = client.get(
            f"/api/v1/analytics/sessions/{sid_a}/export/equity.csv", headers=headers
        )
        assert csv_eq_res.status_code == 200
        eq_rows = list(csv.DictReader(io.StringIO(csv_eq_res.text)))
        assert len(eq_rows) >= 2

        json_res = client.get(
            f"/api/v1/analytics/sessions/{sid_a}/export/results.json", headers=headers
        )
        assert json_res.status_code == 200
        jdoc = json_res.json()
        assert len(jdoc["trades"]) == 3
        assert jdoc["journal"]["review"]["note"] == "Updated post-close review"

        copy_res = client.post(
            "/api/v1/analytics/exports/copy",
            headers=headers,
            json={"filename": "momentum_a_trades.csv", "content_text": csv_trades_res.text},
        )
        assert copy_res.status_code == 200
        copied_path = Path(copy_res.json()["path"])
        assert copied_path.is_file() and copied_path.parent == (data_dir / "exports").resolve()

        # Duplicate with notes yes, screenshots optional
        dup1 = client.post(
            f"/api/v1/sessions/{sid_a}/duplicate",
            headers=headers,
            json={
                "name": "Dup Notes Only",
                "copy_journal": True,
                "copy_journal_screenshots": False,
            },
        )
        assert dup1.status_code == 200
        dup1_id = dup1.json()["session"]["id"]
        dup1_rev = client.get(f"/api/v1/journal/sessions/{dup1_id}/review", headers=headers).json()
        assert dup1_rev["review"]["note"] == "Updated post-close review"
        dup1_all = client.get(
            f"/api/v1/journal/sessions/{dup1_id}",
            headers=headers,
            params={"include_hidden": True},
        ).json()
        assert len(dup1_all["entries"]) == 2
        assert all(len(e["screenshots"]) == 0 for e in dup1_all["entries"])

        dup2 = client.post(
            f"/api/v1/sessions/{sid_a}/duplicate",
            headers=headers,
            json={"name": "Dup With Shots", "copy_journal": True, "copy_journal_screenshots": True},
        )
        assert dup2.status_code == 200
        dup2_id = dup2.json()["session"]["id"]
        dup2_all = client.get(
            f"/api/v1/journal/sessions/{dup2_id}",
            headers=headers,
            params={"include_hidden": True},
        ).json()
        p0_dup2 = next(e for e in dup2_all["entries"] if e["position_id"] == pos_ids_a[0])
        assert len(p0_dup2["screenshots"]) == 1
        shot_name = p0_dup2["screenshots"][0]["filename"]
        assert (data_dir / "sessions" / dup2_id / "screenshots" / shot_name).is_file()

        # Cascade delete removes SQLite rows and screenshot files cleanly
        assert (data_dir / "sessions" / dup2_id / "screenshots").exists()
        assert client.delete(f"/api/v1/sessions/{dup2_id}", headers=headers).status_code == 200
        assert not (data_dir / "sessions" / dup2_id).exists()

    # Simulated full restart on same data_dir preserves ended session analytics, journal & settings
    app2 = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app2) as client2:
        ana_restarted = client2.get(
            f"/api/v1/analytics/sessions/{sid_a}", headers=headers
        ).json()
        assert ana_restarted["summary"]["total_trades"] == 3
        assert ana_restarted["summary"]["net_pnl"] == d1["summary"]["net_pnl"]
        j_restarted = client2.get(
            f"/api/v1/journal/sessions/{sid_a}", headers=headers
        ).json()
        assert j_restarted["review"]["note"] == "Updated post-close review"
        assert len(j_restarted["entries"]) == 2
