"""Step 4 API, WebSocket, crash/restart recovery & latency tests for Phase 5 Sessions."""

from __future__ import annotations

import shutil
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.timeframes import Timeframe
from app.main import create_app


def _write_csv(path: Path, start: datetime, minutes: int) -> None:
    lines = ["time,open,high,low,close,volume"]
    for i in range(minutes):
        ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        op = 2000.0 + i * 0.2
        hi = op + 1.2
        lo = op - 0.8
        cl = op + 0.4
        lines.append(f"{ts},{op:.2f},{hi:.2f},{lo:.2f},{cl:.2f},25")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _import_xauusd_sync(client: TestClient, headers: dict[str, str], csv_path: Path) -> None:
    start = client.post(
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
    assert start.status_code == 202, start.text
    job_id = start.json()["job_id"]
    deadline = time.monotonic() + 20.0
    while time.monotonic() < deadline:
        j = client.get(f"/api/v1/data/imports/{job_id}", headers=headers).json()
        if j.get("status") == "completed":
            return
        if j.get("status") == "failed":
            raise AssertionError(j.get("error_message"))
        time.sleep(0.05)
    raise AssertionError("Timed out importing synthetic CSV")


def test_sessions_api_requires_auth_and_validation_field_errors(tmp_path: Path) -> None:
    token = "phase5-secret"
    headers = {"X-Kandela-Token": token}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau_june.csv"
    t0 = datetime(2024, 6, 3, 0, 0, tzinfo=UTC)
    _write_csv(csv_path, t0, 180)

    app = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app) as client:
        assert client.get("/api/v1/sessions").status_code == 401
        assert client.get("/api/v1/session-templates").status_code == 401
        _import_xauusd_sync(client, headers, csv_path)

        # Bad create -> 422 VALIDATION_ERROR with exact field_errors
        bad = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Bad Session",
                "strategy_name": " ",
                "symbol": "XAUUSD",
                "date_range_start_utc": t0.isoformat().replace("+00:00", "Z"),
                "date_range_end_utc": (t0 + timedelta(minutes=100))
                .isoformat()
                .replace("+00:00", "Z"),
                "starting_balance": "10000",
                "currency": "EUR",
                "leverage": 9999,
            },
        )
        assert bad.status_code == 422
        body = bad.json()
        assert body["error"]["code"] == "VALIDATION_ERROR"
        fe = body["error"]["details"]["field_errors"]
        assert fe["strategy_name"]["code"] == "SESSION_STRATEGY_REQUIRED"
        assert fe["leverage"]["code"] == "SESSION_INVALID_LEVERAGE"
        assert fe["conversion_rates"]["code"] == "SESSION_CONVERSION_RATE_REQUIRED"

        # Valid range-check preview
        rc = client.post(
            "/api/v1/sessions/range-check",
            headers=headers,
            json={
                "symbol": "XAUUSD",
                "date_range_start_utc": (t0 + timedelta(minutes=10))
                .isoformat()
                .replace("+00:00", "Z"),
                "date_range_end_utc": (t0 + timedelta(minutes=120))
                .isoformat()
                .replace("+00:00", "Z"),
                "currency": "USD",
                "leverage": 100,
            },
        )
        assert rc.status_code == 200, rc.text
        rc_json = rc.json()
        assert rc_json["has_bars_in_range"] is True
        assert rc_json["quote_preview"]["margin_1_lot"] is not None
        assert rc_json["quote_preview"]["pip_value_1_lot"] == "10.00"


def test_full_session_api_ws_restart_range_readonly_and_explorer(tmp_path: Path) -> None:
    token = "phase5-api-token"
    headers = {"X-Kandela-Token": token}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau_180m.csv"
    t0 = datetime(2024, 6, 3, 0, 0, tzinfo=UTC)
    _write_csv(csv_path, t0, 180)

    range_start = t0 + timedelta(minutes=20)
    range_end = t0 + timedelta(minutes=120)
    replay_start = t0 + timedelta(minutes=30)

    app1 = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app1) as client:
        _import_xauusd_sync(client, headers, csv_path)

        # Explorer mode works normally before any session opens
        exp_start = client.post(
            "/api/v1/replay/start",
            headers=headers,
            json={"symbol": "XAUUSD", "start_utc": t0.isoformat().replace("+00:00", "Z")},
        )
        assert exp_start.status_code == 200
        exp_rid = exp_start.json()["state"]["replay_id"]

        # Create session -> automatically closes Explorer when opened!
        create_res = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Morning Breakout",
                "strategy_name": "ORB",
                "tags": ["london"],
                "symbol": "XAUUSD",
                "date_range_start_utc": range_start.isoformat().replace("+00:00", "Z"),
                "date_range_end_utc": range_end.isoformat().replace("+00:00", "Z"),
                "replay_start_utc": replay_start.isoformat().replace("+00:00", "Z"),
                "timeframe": Timeframe.M1.value,
                "starting_balance": "10000.00",
                "currency": "USD",
                "leverage": 100,
            },
        )
        assert create_res.status_code == 200, create_res.text
        sid = create_res.json()["session"]["id"]
        assert create_res.json()["session"]["account_config"]["margin_price_basis"] == "open_price"

        opened = client.post(f"/api/v1/sessions/{sid}/open", headers=headers)
        assert opened.status_code == 200, opened.text
        rid = opened.json()["replay_state"]["state"]["replay_id"]

        # Stale Explorer replay_id is rejected while session is open
        stale_step = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": exp_rid, "direction": "forward", "steps": 1},
        )
        assert stale_step.status_code == 409
        assert stale_step.json()["error"]["code"] == "STALE_SESSION_REPLAY_ID"

        # Bounded chart/range/coverage endpoints never expose bars < range_start or > cursor
        candles = client.get(
            f"/api/v1/chart/candles?symbol=XAUUSD&timeframe=1m&replay_id={rid}&limit=100",
            headers=headers,
        ).json()
        assert candles["count"] > 0
        assert all(
            int(range_start.timestamp()) <= ts <= int(replay_start.timestamp())
            for ts in candles["time"]
        )

        # Normal Main Chart queries without replay_id remain unclipped while session is open,
        # and Explorer replay/state ignores the active Dashboard session's replay_id.
        main_candles = client.get(
            "/api/v1/chart/candles?symbol=XAUUSD&timeframe=1m&limit=500",
            headers=headers,
        ).json()
        assert max(main_candles["time"]) > int(replay_start.timestamp())
        exp_state = client.get("/api/v1/replay/state?symbol=XAUUSD", headers=headers).json()
        assert exp_state["active"] is False

        # Open a market BUY and limit BUY, step forward, Option A rewind, measure step latency
        o1 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "1.00",
                "sl": "1990.00",
            },
        )
        assert o1.status_code == 200, o1.text
        o2 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "limit",
                "volume": "0.50",
                "price": "1995.00",
            },
        )
        assert o2.status_code == 200, o2.text

        step_latencies_ms: list[float] = []
        for _ in range(10):
            s0 = time.perf_counter()
            sr = client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": rid, "direction": "forward", "steps": 1},
            )
            step_latencies_ms.append((time.perf_counter() - s0) * 1000.0)
            assert sr.status_code == 200
        assert max(step_latencies_ms) < 50.0, f"Step exceeded 50ms: {step_latencies_ms}"

        # Rewind backward 3 bars (Option A) and close nothing yet, verify cursor
        bw = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid, "direction": "backward", "steps": 3},
        )
        assert bw.status_code == 200
        saved_cursor = bw.json()["state"]["cursor_utc"]

        # Cannot step/seek before range_start
        bad_seek = client.post(
            "/api/v1/replay/seek",
            headers=headers,
            json={"replay_id": rid, "target_utc": t0.isoformat().replace("+00:00", "Z")},
        )
        assert bad_seek.status_code == 409
        assert bad_seek.json()["error"]["code"] == "session_range_bounded"

        # Save explicitly via shutdown endpoint (verifying before-quit flush!)
        snap_before_quit = client.get("/api/v1/trading/state", headers=headers).json()
        assert len(snap_before_quit["open_positions"]) == 1
        assert len(snap_before_quit["pending_orders"]) == 1
        sd = client.post("/api/v1/system/shutdown", headers=headers)
        assert sd.status_code == 200

    # Brand new app instance ("restart"): open resumes exact cursor + trades + rewind
    app2 = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app2) as client2:
        reopened = client2.post(f"/api/v1/sessions/{sid}/open", headers=headers)
        assert reopened.status_code == 200, reopened.text
        ro_body = reopened.json()
        assert ro_body["replay_state"]["state"]["cursor_utc"] == saved_cursor
        assert len(ro_body["trading_state"]["open_positions"]) == 1
        assert len(ro_body["trading_state"]["pending_orders"]) == 1
        new_rid = ro_body["replay_state"]["state"]["replay_id"]

        # Listen on WS for end_of_range + session.finished
        ws_msgs: list[dict[str, Any]] = []
        with client2.websocket_connect(f"/ws?token={token}") as ws:
            # Step to range_end -> seeks past end hits end & emits session.end_of_range
            seek_end = client2.post(
                "/api/v1/replay/seek",
                headers=headers,
                json={
                    "replay_id": new_rid,
                    "target_utc": (t0 + timedelta(minutes=160)).isoformat().replace("+00:00", "Z"),
                },
            )
            assert seek_end.status_code == 200
            assert seek_end.json()["state"]["status"] == "ended"
            assert seek_end.json()["state"]["cursor_utc"] == range_end.isoformat().replace(
                "+00:00", "Z"
            )
            for _ in range(10):
                msg = ws.receive_json()
                ws_msgs.append(msg)
                if msg.get("channel") == "session.end_of_range":
                    break
            assert any(m.get("channel") == "session.end_of_range" for m in ws_msgs)

            # Step back from range_end works before finishing ("step back and keep trading")
            step_bk = client2.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": new_rid, "direction": "backward", "steps": 2},
            )
            assert step_bk.status_code == 200

            # Now finish session closing open positions -> becomes ENDED & READ-ONLY
            end_res = client2.post(
                f"/api/v1/sessions/{sid}/end",
                headers=headers,
                json={"close_open_positions": True, "cancel_pending_orders": True},
            )
            assert end_res.status_code == 200, end_res.text
            end_body = end_res.json()
            assert end_body["session"]["status"] == "ended"
            assert end_body["summary"]["total_trades"] == 1
            assert end_body["summary"]["closed_at_end_count"] == 1

            # Subsequent mutating calls all return HTTP 409 session_read_only
            for method, url, json_body in [
                ("POST", f"/api/v1/sessions/{sid}/save", None),
                ("POST", f"/api/v1/sessions/{sid}/pause", None),
                ("POST", f"/api/v1/sessions/{sid}/end", {}),
                (
                    "POST",
                    "/api/v1/trading/orders",
                    {
                        "replay_id": new_rid,
                        "symbol": "XAUUSD",
                        "side": "buy",
                        "order_type": "market",
                        "volume": "0.10",
                    },
                ),
                ("POST", "/api/v1/trading/reset", {"replay_id": new_rid}),
                ("POST", "/api/v1/replay/play", {"replay_id": new_rid}),
                (
                    "POST",
                    "/api/v1/replay/step",
                    {"replay_id": new_rid, "direction": "forward", "steps": 1},
                ),
            ]:
                resp = client2.request(method, url, headers=headers, json=json_body)
                assert (
                    resp.status_code == 409
                ), f"{method} {url} got {resp.status_code}: {resp.text}"
                assert resp.json()["error"]["code"] == "session_read_only"

            # Scrubbing (`replay/seek`) still works on ended read-only session!
            scrub = client2.post(
                "/api/v1/replay/seek",
                headers=headers,
                json={
                    "replay_id": new_rid,
                    "target_utc": (range_start + timedelta(minutes=25))
                    .isoformat()
                    .replace("+00:00", "Z"),
                },
            )
            assert scrub.status_code == 200
            assert scrub.json()["state"]["cursor_utc"] == (
                range_start + timedelta(minutes=25)
            ).isoformat().replace("+00:00", "Z")

        # Close active session -> Explorer mode still works freely afterward!
        closed = client2.post("/api/v1/sessions/close-active", headers=headers)
        assert closed.status_code == 200
        assert closed.json()["active"] is False
        exp_after = client2.post(
            "/api/v1/replay/start",
            headers=headers,
            json={"symbol": "XAUUSD"},
        )
        assert exp_after.status_code == 200

        # Templates CRUD & Duplicate & Delete cleanup
        tpl = client2.post(
            "/api/v1/session-templates",
            headers=headers,
            json={
                "name": "My Standard Risk",
                "config": {"leverage": 50, "symbol": "SHOULD_STRIP"},
                "is_default": True,
            },
        )
        assert tpl.status_code == 200
        assert "symbol" not in tpl.json()["config"]
        tpl_id = tpl.json()["id"]
        assert client2.get("/api/v1/session-templates", headers=headers).status_code == 200

        dup = client2.post(f"/api/v1/sessions/{sid}/duplicate", headers=headers)
        assert dup.status_code == 200
        dup_id = dup.json()["session"]["id"]

        # Remove blob directory verification after delete
        del_res = client2.delete(f"/api/v1/sessions/{dup_id}", headers=headers)
        assert del_res.json()["deleted"] is True
        assert not (data_dir / "sessions" / dup_id).exists()
        assert client2.delete(
            f"/api/v1/session-templates/{tpl_id}", headers=headers
        ).json()["deleted"] is True
        shutil.rmtree(data_dir / "sessions" / sid, ignore_errors=True)
