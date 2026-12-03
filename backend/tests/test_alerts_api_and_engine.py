"""Phase 9 tests: migration 0010, AlertEvaluatorEngine, REST CRUD, Replay/WS & Rewind."""

from __future__ import annotations

import shutil
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.alerts.engine import AlertEvaluatorEngine, DefaultAlertEvaluator
from app.alerts.schemas import (
    AlertConditionType,
    AlertPriceField,
    AlertRuleSchema,
    AlertScopeType,
    AlertSourceKind,
    AlertTargetKind,
    AlertTriggerMode,
)
from app.core.config import Settings
from app.core.contracts import AlertRule
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import DEFAULT_MIGRATIONS_DIR, get_applied_versions, run_migrations
from app.main import create_app


def _write_trend_csv(path: Path, start: datetime, minutes: int) -> None:
    lines = ["time,open,high,low,close,volume"]
    for i in range(minutes):
        ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        # Ramp smoothly from 2300 upward so bars 0..35 climb steadily past thresholds cleanly
        op = 2300.0 + i * 1.0
        cl = op + 0.8
        hi = cl + 0.4
        lo = op - 0.3
        lines.append(f"{ts},{op:.3f},{hi:.3f},{lo:.3f},{cl:.3f},{100 + i * 5}")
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


def _make_session(
    client: TestClient, headers: dict[str, str], *, name: str, start: datetime, minutes: int
) -> dict[str, Any]:
    end = start + timedelta(minutes=minutes - 1)
    resp = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={
            "name": name,
            "strategy_name": "AlertsTest",
            "symbol": "XAUUSD",
            "date_range_start_utc": start.isoformat().replace("+00:00", "Z"),
            "date_range_end_utc": end.isoformat().replace("+00:00", "Z"),
            "replay_start_utc": (start + timedelta(minutes=25)).isoformat().replace("+00:00", "Z"),
            "timeframe": "1m",
            "starting_balance": "10000.00",
            "currency": "USD",
            "leverage": 100,
        },
    )
    assert resp.status_code == 200, resp.text
    return dict(resp.json()["session"])


def test_migration_0010_upgrade_from_0009_and_constraints(tmp_path: Path) -> None:
    pre_dir = tmp_path / "m_0009"
    pre_dir.mkdir()
    for path in sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql")):
        if not path.name.startswith(("0010_", "0011_")):
            shutil.copy2(path, pre_dir / path.name)

    mgr = SQLiteConnectionManager(tmp_path / "alerts_upgrade.db")
    assert run_migrations(mgr, migrations_dir=pre_dir) == 9
    assert run_migrations(mgr) == 11
    assert get_applied_versions(mgr) == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    assert run_migrations(mgr) == 11

    with mgr.connect() as conn:
        tables = {
            row["name"]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table';"
            ).fetchall()
        }
        assert {"alert_rules", "alert_events"} <= tables


def test_alert_evaluator_decimal_crossing_once_per_bar_close_expiry_and_indicator() -> None:
    t0 = datetime(2025, 6, 2, 10, 0, tzinfo=UTC)

    # 1. Core contract AlertEvaluator protocol parity
    legacy_eval = DefaultAlertEvaluator()
    legacy_rule = AlertRule(
        rule_id="r-legacy",
        symbol="XAUUSD",
        condition=AlertConditionType.CROSS_ABOVE,
        threshold=2325.5,
        once_per_bar=True,
    )
    assert legacy_eval.evaluate(legacy_rule, 2325.0, t0) is False
    assert legacy_eval.evaluate(legacy_rule, 2325.5, t0 + timedelta(minutes=1)) is True
    assert legacy_eval.evaluate(legacy_rule, 2326.0, t0 + timedelta(minutes=1)) is False

    # 2. Multi-rule engine: wick touch vs once_per_bar_close, Decimal exactness, expiry & indicator
    eng = AlertEvaluatorEngine()
    now_dt = t0
    rule_wick = AlertRuleSchema(
        id="r-wick",
        scope_type=AlertScopeType.EXPLORER,
        symbol="XAUUSD",
        name="Cross Up 2325.55",
        source_kind=AlertSourceKind.PRICE,
        source_field=AlertPriceField.CLOSE,
        condition=AlertConditionType.CROSS_ABOVE,
        target_kind=AlertTargetKind.VALUE,
        threshold="2325.55",
        trigger_mode=AlertTriggerMode.ONCE_PER_BAR,
        created_at_utc=now_dt,
        updated_at_utc=now_dt,
    )
    rule_close_only = AlertRuleSchema(
        id="r-close",
        scope_type=AlertScopeType.EXPLORER,
        symbol="XAUUSD",
        name="Close Cross Up 2325.55",
        source_kind=AlertSourceKind.PRICE,
        source_field=AlertPriceField.CLOSE,
        condition=AlertConditionType.CROSS_ABOVE,
        target_kind=AlertTargetKind.VALUE,
        threshold="2325.55",
        trigger_mode=AlertTriggerMode.ONCE_PER_BAR_CLOSE,
        created_at_utc=now_dt,
        updated_at_utc=now_dt,
    )
    rule_rsi = AlertRuleSchema(
        id="r-rsi",
        scope_type=AlertScopeType.EXPLORER,
        symbol="XAUUSD",
        name="RSI > 70",
        source_kind=AlertSourceKind.INDICATOR,
        source_indicator_id="ind-rsi-1",
        source_output_key="rsi",
        condition=AlertConditionType.GREATER_THAN,
        target_kind=AlertTargetKind.VALUE,
        threshold="70",
        trigger_mode=AlertTriggerMode.ONCE_ONLY,
        created_at_utc=now_dt,
        updated_at_utc=now_dt,
    )
    rule_exp = AlertRuleSchema(
        id="r-exp",
        scope_type=AlertScopeType.EXPLORER,
        symbol="XAUUSD",
        name="Expired",
        condition=AlertConditionType.GREATER_THAN,
        threshold="3000",
        expires_at_utc=t0 + timedelta(minutes=2),
        created_at_utc=now_dt,
        updated_at_utc=now_dt,
    )

    eng.seed_rule(rule_wick, source_value=Decimal("2324.00"), bar_time_utc=t0)
    eng.seed_rule(rule_close_only, source_value=Decimal("2324.00"), bar_time_utc=t0)

    # Forming bar wicks above 2325.55 then settles below: wick triggers, close_only waits
    m1, exp1 = eng.evaluate_bar(
        [rule_wick, rule_close_only, rule_rsi, rule_exp],
        bar_time_utc=t0 + timedelta(minutes=1),
        open_px=2324.00,
        high_px=2326.00,
        low_px=2323.50,
        close_px=2324.90,
        forming=True,
        indicator_values={"ind-rsi-1": {"rsi": 68.5}},
    )
    assert exp1 == []
    assert [m.rule.id for m in m1] == ["r-wick"]
    assert m1[0].trigger_price == Decimal("2325.55")

    # Closed bar at same timestamp closes above 2325.55 & RSI=71.2; r-wick already fired on this bar
    m2, exp2 = eng.evaluate_bar(
        [rule_wick, rule_close_only, rule_rsi, rule_exp],
        bar_time_utc=t0 + timedelta(minutes=1),
        open_px=2324.00,
        high_px=2326.50,
        low_px=2323.50,
        close_px=2326.10,
        forming=False,
        indicator_values={"ind-rsi-1": {"rsi": 71.2}},
    )
    assert exp2 == []
    assert [m.rule.id for m in m2] == ["r-close", "r-rsi"]

    # Expiration kicks in at t0 + 2m
    m3, exp3 = eng.evaluate_bar(
        [rule_exp],
        bar_time_utc=t0 + timedelta(minutes=2),
        open_px=2326.0,
        high_px=2327.0,
        low_px=2325.0,
        close_px=2326.5,
        forming=False,
    )
    assert m3 == []
    assert exp3 == ["r-exp"]


def test_alerts_rest_replay_ws_rewind_duplicate_cascade_and_readonly(tmp_path: Path) -> None:
    token = "phase9-token"
    headers = {"Authorization": f"Bearer {token}"}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau_trend.csv"
    t0 = datetime(2025, 6, 2, 0, 0, tzinfo=UTC)
    _write_trend_csv(csv_path, t0, 80)

    settings = Settings(data_dir=data_dir, auth_token=token, dev_mode=False)
    app = create_app(settings, console_logging=False)

    with TestClient(app) as client:
        _import_symbol(client, headers, csv_path)
        sess = _make_session(client, headers, name="Alerts Session", start=t0, minutes=70)
        sid = str(sess["id"])

        opened = client.post(f"/api/v1/sessions/{sid}/open", headers=headers)
        assert opened.status_code == 200, opened.text
        replay_id = str(opened.json()["replay_state"]["state"]["replay_id"])
        # Cursor at t0+25m: bar[25] close=2325.8, bar[26] close=2326.8

        # Create RSI indicator in session to verify indicator alerts + duplicate remapping
        rsi_ind = client.post(
            "/api/v1/indicators",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sid,
                "symbol": "XAUUSD",
                "indicator_type": "rsi",
                "params": {"length": 14, "source": "close"},
            },
        )
        assert rsi_ind.status_code == 200, rsi_ind.text
        rsi_id = str(rsi_ind.json()["id"])

        # Seed indicator cache at cursor
        comp = client.post(
            "/api/v1/indicators/compute",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sid,
                "symbol": "XAUUSD",
                "timeframe": "1m",
                "replay_id": replay_id,
                "limit": 30,
            },
        )
        assert comp.status_code == 200, comp.text

        # Create Price Cross Above 2326.50 alert, RSI > 60 alert, and Explorer alert (isolated)
        p_alert = client.post(
            "/api/v1/alerts",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sid,
                "symbol": "XAUUSD",
                "condition": "cross_above",
                "threshold": "2326.50",
                "trigger_mode": "once_only",
                "seed_price": "2325.80",
            },
        )
        assert p_alert.status_code == 200, p_alert.text
        p_id = str(p_alert.json()["id"])

        ind_alert = client.post(
            "/api/v1/alerts",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sid,
                "symbol": "XAUUSD",
                "source_kind": "indicator",
                "source_indicator_id": rsi_id,
                "source_output_key": "rsi",
                "condition": "greater_than",
                "threshold": "60",
                "trigger_mode": "once_only",
            },
        )
        assert ind_alert.status_code == 200, ind_alert.text
        ind_alert_id = str(ind_alert.json()["id"])

        exp_alert = client.post(
            "/api/v1/alerts",
            headers=headers,
            json={
                "scope_type": "explorer",
                "symbol": "XAUUSD",
                "condition": "cross_below",
                "threshold": "2300.00",
            },
        )
        assert exp_alert.status_code == 200, exp_alert.text

        # Scope isolation check
        sess_list = client.get(
            f"/api/v1/alerts?scope_type=session&session_id={sid}&symbol=XAUUSD",
            headers=headers,
        ).json()
        exp_list = client.get(
            "/api/v1/alerts?scope_type=explorer&symbol=XAUUSD",
            headers=headers,
        ).json()
        assert len(sess_list["rules"]) == 2
        assert len(exp_list["rules"]) == 1

        # Connect WebSocket, step forward 1 bar -> triggers both Price Cross Above & RSI > 60
        with client.websocket_connect(f"/ws?token={token}") as ws:
            _ = ws.receive_json()
            step = client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": replay_id, "direction": "forward", "steps": 1, "unit": "native"},
            )
            assert step.status_code == 200, step.text
            step_alerts = step.json()["alert_events"]
            assert len(step_alerts) == 2

            ws_msgs: list[dict[str, Any]] = []
            for _ in range(8):
                msg = ws.receive_json()
                ws_msgs.append(msg)
                if sum(1 for m in ws_msgs if m.get("channel") == "alert.triggered") >= 2:
                    break
            trig_channels = [m for m in ws_msgs if m.get("channel") == "alert.triggered"]
            assert len(trig_channels) == 2

        # Verify rules became disabled (`once_only`) & trigger log populated
        after_trig = client.get(
            f"/api/v1/alerts?scope_type=session&session_id={sid}&symbol=XAUUSD",
            headers=headers,
        ).json()
        assert after_trig["unacknowledged_count"] == 2
        assert all(r["enabled"] is False and r["triggered_count"] == 1 for r in after_trig["rules"])

        # Rewind 1 bar backward -> prunes undone alert events & re-arms once_only rules
        rew = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": replay_id, "direction": "backward", "steps": 1, "unit": "native"},
        )
        assert rew.status_code == 200
        after_rewind = client.get(
            f"/api/v1/alerts?scope_type=session&session_id={sid}&symbol=XAUUSD",
            headers=headers,
        ).json()
        assert after_rewind["events"] == []
        assert after_rewind["unacknowledged_count"] == 0
        assert all(
            r["enabled"] is True and r["triggered_count"] == 0 for r in after_rewind["rules"]
        )

        # Patch threshold & re-step -> triggers cleanly again + Ack test
        patched = client.patch(
            f"/api/v1/alerts/{p_id}",
            headers=headers,
            json={"threshold": "2326.40", "seed_price": "2325.80"},
        )
        assert patched.status_code == 200
        assert patched.json()["threshold"] == "2326.4"

        step2 = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": replay_id, "direction": "forward", "steps": 1, "unit": "native"},
        )
        assert step2.status_code == 200
        assert len(step2.json()["alert_events"]) == 2

        ack = client.post(
            "/api/v1/alerts/events/ack",
            headers=headers,
            json={"scope_type": "session", "session_id": sid, "symbol": "XAUUSD"},
        )
        assert ack.status_code == 200
        assert ack.json()["unacknowledged_count"] == 0

        # Duplicate session copies alerts + remaps indicator IDs cleanly
        dup_yes = client.post(
            f"/api/v1/sessions/{sid}/duplicate",
            headers=headers,
            json={"name": "Dup Alerts", "copy_indicators": True, "copy_alerts": True},
        )
        assert dup_yes.status_code == 200, dup_yes.text
        dup_sid = str(dup_yes.json()["session"]["id"])
        dup_alerts = client.get(
            f"/api/v1/alerts?scope_type=session&session_id={dup_sid}&symbol=XAUUSD",
            headers=headers,
        ).json()
        assert len(dup_alerts["rules"]) == 2
        assert all(r["triggered_count"] == 0 and r["enabled"] is True for r in dup_alerts["rules"])
        dup_ind_rule = next(r for r in dup_alerts["rules"] if r["source_kind"] == "indicator")
        assert dup_ind_rule["source_indicator_id"] != rsi_id

        dup_no = client.post(
            f"/api/v1/sessions/{sid}/duplicate",
            headers=headers,
            json={"name": "Dup No Alerts", "copy_alerts": False},
        )
        assert dup_no.status_code == 200
        dup_no_sid = str(dup_no.json()["session"]["id"])
        assert (
            client.get(
                f"/api/v1/alerts?scope_type=session&session_id={dup_no_sid}&symbol=XAUUSD",
                headers=headers,
            ).json()["rules"]
            == []
        )

        # Cascade delete when referenced indicator deleted
        del_ind = client.delete(f"/api/v1/indicators/{rsi_id}", headers=headers)
        assert del_ind.status_code == 200
        after_ind_del = client.get(
            f"/api/v1/alerts?scope_type=session&session_id={sid}&symbol=XAUUSD",
            headers=headers,
        ).json()
        assert [r["id"] for r in after_ind_del["rules"]] == [p_id]
        assert ind_alert_id not in [r["id"] for r in after_ind_del["rules"]]

        # End session -> 409 session_read_only on alert mutations
        end_resp = client.post(
            f"/api/v1/sessions/{sid}/end",
            headers=headers,
            json={"close_open_positions": True},
        )
        assert end_resp.status_code == 200
        ro_create = client.post(
            "/api/v1/alerts",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sid,
                "symbol": "XAUUSD",
                "threshold": "2350",
            },
        )
        assert ro_create.status_code == 409
        assert ro_create.json()["error"]["code"] == "session_read_only"

        # Cascade delete duplicated session cleans alert_rules rows
        del_dup = client.delete(f"/api/v1/sessions/{dup_sid}", headers=headers)
        assert del_dup.status_code == 200
        mgr = SQLiteConnectionManager(settings.resolve_paths().sqlite_path)
        with mgr.connect() as conn:
            left = conn.execute(
                "SELECT COUNT(*) AS c FROM alert_rules WHERE session_id = ?;", (dup_sid,)
            ).fetchone()
            assert left is not None and int(left["c"]) == 0
