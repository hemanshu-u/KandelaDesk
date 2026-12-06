"""Phase 11 tests: migration 0012, Chart Templates CRUD/apply, restore, duplicate & cascade."""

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


def _import_symbol_sync(
    client: TestClient, headers: dict[str, str], csv_path: Path, symbol: str
) -> None:
    resp = client.post(
        "/api/v1/data/imports",
        headers=headers,
        json={
            "files": [
                {
                    "file_path": str(csv_path),
                    "symbol": symbol,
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
    symbol: str = "XAUUSD",
    start: datetime,
) -> dict[str, Any]:
    res = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={
            "name": name,
            "strategy_name": "TemplateStrat",
            "symbol": symbol,
            "date_range_start_utc": start.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "date_range_end_utc": (start + timedelta(minutes=90)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "replay_start_utc": (start + timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "timeframe": "1m",
            "starting_balance": "10000.00",
        },
    )
    assert res.status_code == 200, res.text
    out: dict[str, Any] = res.json()["session"]
    return out


def test_migration_0012_upgrade_from_0011(tmp_path: Path) -> None:
    db_path = tmp_path / "db" / "upgrade.db"
    mig_0011_dir = tmp_path / "mig_0011"
    mig_0011_dir.mkdir()
    for p in sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql")):
        if not p.name.startswith("0012_"):
            shutil.copy2(p, mig_0011_dir / p.name)

    mgr = SQLiteConnectionManager(db_path)
    assert run_migrations(mgr, migrations_dir=mig_0011_dir) == 11
    assert run_migrations(mgr) == 12
    assert get_applied_versions(mgr) == list(range(1, 13))

    with mgr.connect() as conn:
        tbls = {
            r["name"]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table';"
            ).fetchall()
        }
        assert "chart_templates" in tbls
        sess_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(sessions);").fetchall()
        }
        assert "chart_appearance_json" in sess_cols
        prefs_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(chart_symbol_prefs);").fetchall()
        }
        assert {"auto_scale", "appearance_json"} <= prefs_cols


def test_chart_templates_crud_validation_apply_restore_duplicate_and_cascade(
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "kandela_data"
    token = "tpl-test-token"
    headers = {"Authorization": f"Bearer {token}"}
    start = datetime(2025, 1, 2, 10, 0, tzinfo=UTC)
    csv_xau = tmp_path / "xau.csv"
    csv_eur = tmp_path / "eur.csv"
    _write_csv(csv_xau, start, 120)
    _write_csv(csv_eur, start, 120)

    def make_app() -> Any:
        return create_app(
            Settings(data_dir=data_dir, auth_token=token, dev_mode=False, log_level="WARNING"),
            console_logging=False,
        )

    app1 = make_app()
    with TestClient(app1) as client:
        _import_symbol_sync(client, headers, csv_xau, "XAUUSD")
        _import_symbol_sync(client, headers, csv_eur, "EURUSD")

        # 1. Appearance-only validation rejects forbidden drawings/trades fields
        bad = client.post(
            "/api/v1/chart-templates",
            headers=headers,
            json={
                "name": "Bad",
                "config": {
                    "scale_mode": "normal",
                    "drawings": [{"id": "d1"}],
                    "trades": [{"id": "t1"}],
                },
            },
        )
        assert bad.status_code == 422

        # 2. Create two templates, switch default, test case-insensitive duplicate guard
        create_a = client.post(
            "/api/v1/chart-templates",
            headers=headers,
            json={
                "name": "Trend EMA Stack",
                "is_default": True,
                "config": {
                    "scale_mode": "log",
                    "auto_scale": False,
                    "invert_scale": True,
                    "indicators": [
                        {
                            "indicator_type": "ema",
                            "name": "EMA 21",
                            "params": {"period": 21, "source": "close"},
                            "styles": {"main": {"color": "#38bdf8", "width": 2}},
                            "visible": True,
                            "z_order": 0,
                        },
                        {
                            "indicator_type": "rsi",
                            "name": "RSI 14",
                            "params": {"period": 14, "source": "close"},
                            "styles": {},
                            "visible": True,
                            "z_order": 1,
                        },
                    ],
                    "colors": {
                        "up_color": "#10b981",
                        "down_color": "#ef4444",
                    },
                    "legend": {
                        "show_ohlc_legend": True,
                        "show_indicator_legend": False,
                        "chart_show_trade_lines": True,
                        "chart_trade_label_mode": "pips",
                        "chart_show_trade_markers": True,
                        "chart_show_pending_markers": True,
                        "chart_show_total_pnl_chip": True,
                    },
                },
            },
        )
        assert create_a.status_code == 200, create_a.text
        tpl_a = create_a.json()
        assert tpl_a["is_default"] is True
        assert tpl_a["config"]["scale_mode"] == "log"
        assert tpl_a["config"]["invert_scale"] is True

        dup_err = client.post(
            "/api/v1/chart-templates",
            headers=headers,
            json={"name": "trend ema stack", "config": {"scale_mode": "normal"}},
        )
        assert dup_err.status_code == 409

        create_b = client.post(
            "/api/v1/chart-templates",
            headers=headers,
            json={
                "name": "Clean Price Action",
                "is_default": False,
                "config": {
                    "scale_mode": "percent",
                    "auto_scale": True,
                    "invert_scale": False,
                    "indicators": [
                        {
                            "indicator_type": "volume",
                            "name": "Volume",
                            "params": {},
                            "styles": {},
                            "visible": True,
                            "z_order": 0,
                        }
                    ],
                    "legend": {
                        "show_ohlc_legend": True,
                        "show_indicator_legend": True,
                        "chart_show_trade_lines": False,
                        "chart_trade_label_mode": "money",
                    },
                },
            },
        )
        assert create_b.status_code == 200, create_b.text
        tpl_b = create_b.json()

        # Rename & make Clean Price Action default -> clears previous default automatically
        patch_b = client.patch(
            f"/api/v1/chart-templates/{tpl_b['id']}",
            headers=headers,
            json={"name": "Clean Price v2"},
        )
        assert patch_b.status_code == 200
        assert patch_b.json()["name"] == "Clean Price v2"

        set_def = client.post(
            f"/api/v1/chart-templates/{tpl_b['id']}/default", headers=headers
        )
        assert set_def.status_code == 200
        assert set_def.json()["is_default"] is True
        all_list = client.get("/api/v1/chart-templates", headers=headers).json()["templates"]
        assert [t["name"] for t in all_list] == ["Clean Price v2", "Trend EMA Stack"]
        assert all_list[0]["is_default"] is True
        assert all_list[1]["is_default"] is False

        # 3. Default template seeds new Explorer symbol & new Session cleanly
        eur_ind = client.get(
            "/api/v1/indicators?scope_type=explorer&symbol=EURUSD", headers=headers
        ).json()["instances"]
        assert [x["indicator_type"] for x in eur_ind] == ["volume"]

        sess = _create_session(client, headers, name="Tpl Restore Session", start=start)
        sid = sess["id"]
        assert sess["chart_appearance"]["chart_template_id"] == tpl_b["id"]
        opened = client.post(f"/api/v1/sessions/{sid}/open", headers=headers).json()
        rid = opened["replay_state"]["state"]["replay_id"]
        assert opened["chart_state"]["scale_mode"] == "percent"

        # Seed drawing + open trade to verify Apply NEVER modifies drawings or trades
        draw_res = client.post(
            "/api/v1/drawings",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": sid,
                "symbol": "XAUUSD",
                "tool_type": "horizontal_line",
                "anchors": [{"time_utc": "2025-01-02T10:15:00Z", "price": "2305.00"}],
            },
        )
        assert draw_res.status_code == 200
        trade_res = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.01",
            },
        )
        assert trade_res.status_code == 200

        # 4. Apply Trend EMA Stack onto XAUUSD session AND EURUSD Explorer
        apply_sess = client.post(
            f"/api/v1/chart-templates/{tpl_a['id']}/apply",
            headers=headers,
            json={"scope_type": "session", "session_id": sid, "symbol": "XAUUSD"},
        )
        assert apply_sess.status_code == 200, apply_sess.text
        ap = apply_sess.json()
        assert [i["indicator_type"] for i in ap["indicators"]] == ["ema", "rsi"]
        assert ap["scale_mode"] == "log"
        assert ap["auto_scale"] is False
        assert ap["invert_scale"] is True
        assert ap["colors"]["up_color"] == "#10b981"

        # Verify drawings and open trade were completely untouched
        draw_after = client.get(
            f"/api/v1/drawings?scope_type=session&session_id={sid}&symbol=XAUUSD",
            headers=headers,
        ).json()["drawings"]
        assert len(draw_after) == 1
        tstate_after = client.get(
            f"/api/v1/trading/state?replay_id={rid}", headers=headers
        ).json()
        assert len(tstate_after["open_positions"]) == 1

        # Apply same template onto EURUSD Explorer cleanly
        apply_exp = client.post(
            f"/api/v1/chart-templates/{tpl_a['id']}/apply",
            headers=headers,
            json={"scope_type": "explorer", "symbol": "EURUSD"},
        )
        assert apply_exp.status_code == 200
        exp_prefs = client.get("/api/v1/settings/chart-prefs/EURUSD", headers=headers).json()
        assert exp_prefs["scale_mode"] == "log"
        assert exp_prefs["auto_scale"] is False
        assert exp_prefs["invert_scale"] is True
        assert exp_prefs["appearance"]["colors"]["up_color"] == "#10b981"

        # Save session cleanly and duplicate it (keeps appearance + indicators, zero trades)
        assert client.post(f"/api/v1/sessions/{sid}/save", headers=headers).status_code == 200

    # 5. Restart app and verify restored session retains template appearance cleanly
    app2 = make_app()
    with TestClient(app2) as client2:
        reopened = client2.post(f"/api/v1/sessions/{sid}/open", headers=headers).json()
        assert reopened["chart_state"]["chart_template_id"] == tpl_a["id"]
        assert reopened["chart_state"]["scale_mode"] == "log"
        assert reopened["chart_state"]["auto_scale"] is False
        assert reopened["chart_state"]["invert_scale"] is True
        assert reopened["chart_state"]["colors"]["up_color"] == "#10b981"
        assert reopened["chart_state"]["legend"]["chart_trade_label_mode"] == "pips"
        sess_inds = client2.get(
            f"/api/v1/indicators?scope_type=session&session_id={sid}&symbol=XAUUSD",
            headers=headers,
        ).json()["instances"]
        assert [i["indicator_type"] for i in sess_inds] == ["ema", "rsi"]

        # Duplicate with copy_chart_template=True (default) preserves chart appearance & indicators
        dup_ok = client2.post(
            f"/api/v1/sessions/{sid}/duplicate",
            headers=headers,
            json={"name": "Dup With Template"},
        )
        assert dup_ok.status_code == 200, dup_ok.text
        dup_id = dup_ok.json()["session"]["id"]
        dup_open = client2.post(f"/api/v1/sessions/{dup_id}/open", headers=headers).json()
        assert dup_open["chart_state"]["scale_mode"] == "log"
        assert dup_open["chart_state"]["invert_scale"] is True
        assert dup_open["chart_state"]["colors"]["up_color"] == "#10b981"
        assert len(dup_open["trading_state"]["open_positions"]) == 0
        dup_inds = client2.get(
            f"/api/v1/indicators?scope_type=session&session_id={dup_id}&symbol=XAUUSD",
            headers=headers,
        ).json()["instances"]
        assert [i["indicator_type"] for i in dup_inds] == ["ema", "rsi"]

        # Duplicate with copy_chart_template=False & copy_indicators=False resets to clean defaults
        dup_plain = client2.post(
            f"/api/v1/sessions/{sid}/duplicate",
            headers=headers,
            json={
                "name": "Dup Plain",
                "copy_indicators": False,
                "copy_chart_template": False,
            },
        )
        assert dup_plain.status_code == 200
        plain_id = dup_plain.json()["session"]["id"]
        plain_open = client2.post(f"/api/v1/sessions/{plain_id}/open", headers=headers).json()
        assert plain_open["chart_state"]["scale_mode"] == "normal"

        # Deleting template leaves existing sessions intact cleanly
        del_tpl = client2.delete(
            f"/api/v1/chart-templates/{tpl_a['id']}", headers=headers
        )
        assert del_tpl.status_code == 200 and del_tpl.json()["deleted"] is True
        still_open = client2.post(f"/api/v1/sessions/{dup_id}/open", headers=headers).json()
        assert still_open["chart_state"]["scale_mode"] == "log"

        # Ended session blocks applying chart template (409 session_read_only)
        assert client2.post(f"/api/v1/sessions/{sid}/end", headers=headers).status_code == 200
        ro_apply = client2.post(
            f"/api/v1/chart-templates/{tpl_b['id']}/apply",
            headers=headers,
            json={"scope_type": "session", "session_id": sid, "symbol": "XAUUSD"},
        )
        assert ro_apply.status_code == 409

        # Deleting session cascades cleanly while keeping remaining template intact
        assert client2.delete(f"/api/v1/sessions/{sid}", headers=headers).status_code == 200
        remaining_tpls = client2.get("/api/v1/chart-templates", headers=headers).json()["templates"]
        assert [t["id"] for t in remaining_tpls] == [tpl_b["id"]]
