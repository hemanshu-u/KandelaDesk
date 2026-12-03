"""Phase 8 tests: migration 0009, indicator math parity, REST CRUD, compute & replay streaming."""

from __future__ import annotations

import math
import shutil
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import DEFAULT_MIGRATIONS_DIR, get_applied_versions, run_migrations
from app.indicators.calculators import EmaIndicator, RsiIndicator, VolumeIndicator
from app.main import create_app


def _write_csv(path: Path, start: datetime, minutes: int) -> None:
    lines = ["time,open,high,low,close,volume"]
    for i in range(minutes):
        ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        op = 2300.0 + i * 0.4 + math.sin(i * 0.35) * 2.0
        cl = op + (0.6 if i % 2 == 0 else -0.35)
        hi = max(op, cl) + 0.8
        lo = min(op, cl) - 0.7
        vol = 100 + (i % 7) * 25
        lines.append(f"{ts},{op:.3f},{hi:.3f},{lo:.3f},{cl:.3f},{vol}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _import_symbol_sync(
    client: TestClient, headers: dict[str, str], csv_path: Path, symbol: str = "XAUUSD"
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
    raise AssertionError("Timed out importing CSV")


def _create_session(
    client: TestClient,
    headers: dict[str, str],
    *,
    name: str,
    start: datetime,
    minutes: int,
    symbol: str = "XAUUSD",
) -> dict[str, Any]:
    end = start + timedelta(minutes=minutes - 1)
    resp = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={
            "name": name,
            "strategy_name": "Trend",
            "symbol": symbol,
            "date_range_start_utc": start.isoformat().replace("+00:00", "Z"),
            "date_range_end_utc": end.isoformat().replace("+00:00", "Z"),
            "replay_start_utc": (start + timedelta(minutes=30)).isoformat().replace("+00:00", "Z"),
            "timeframe": "1m",
            "starting_balance": "10000.00",
            "currency": "USD",
            "leverage": 100,
        },
    )
    assert resp.status_code == 200, resp.text
    return dict(resp.json()["session"])


def test_migration_0009_upgrade_from_0008_and_extensibility(tmp_path: Path) -> None:
    pre_dir = tmp_path / "m_0008"
    pre_dir.mkdir()
    for path in sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql")):
        if not path.name.startswith(("0009_", "0010_", "0011_")):
            shutil.copy2(path, pre_dir / path.name)

    mgr = SQLiteConnectionManager(tmp_path / "indicators_upgrade.db")
    assert run_migrations(mgr, migrations_dir=pre_dir) == 8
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
        assert {"chart_indicators", "indicator_scope_init"} <= tables


def test_indicator_math_volume_ema_rsi_and_incremental_forming_parity() -> None:
    times = [1_700_000_000 + i * 60 for i in range(12)]
    opens = [100.0, 101.0, 102.0, 104.0, 103.0, 105.0, 106.0, 104.0, 105.0, 108.0, 109.0, 111.0]
    highs = [x + 1.5 for x in opens]
    lows = [x - 1.0 for x in opens]
    closes = [101.0, 102.0, 104.0, 103.0, 105.0, 106.0, 104.0, 105.0, 108.0, 109.0, 111.0, 110.0]
    volumes: list[float | None] = [
        10.0, 20.0, None, 30.0, 40.0, 50.0, 60.0, 20.0, 10.0, 80.0, 90.0, 70.0
    ]

    # 1. EMA length=3 SMA seed + recursive smoothing
    ema_calc = EmaIndicator()
    ema_res, _ = ema_calc.init_and_compute(
        indicator_id="ema1",
        times=times,
        opens=opens,
        highs=highs,
        lows=lows,
        closes=closes,
        volumes=volumes,
        forming_last=False,
        params={"length": 3, "source": "close"},
        styles={"color": "#38bdf8", "line_width": 2},
    )
    ema_vals = ema_res.values["ema"]
    assert ema_vals[0] is None and ema_vals[1] is None
    expected_seed = (101.0 + 102.0 + 104.0) / 3.0
    assert ema_vals[2] is not None and abs(ema_vals[2] - expected_seed) < 1e-12
    k = 2.0 / (3 + 1)
    expected_bar3 = closes[3] * k + expected_seed * (1.0 - k)
    assert ema_vals[3] is not None and abs(ema_vals[3] - expected_bar3) < 1e-12

    # Verify incremental forming update + commit equals batch EMA
    batch_until_9, inc_ema = ema_calc.init_and_compute(
        indicator_id="ema1",
        times=times[:10],
        opens=opens[:10],
        highs=highs[:10],
        lows=lows[:10],
        closes=closes[:10],
        volumes=volumes[:10],
        forming_last=False,
        params={"length": 3, "source": "close"},
        styles={"color": "#38bdf8", "line_width": 2},
    )
    assert len(batch_until_9.values["ema"]) == 10
    # Forming updates at bar 10 before final bar 10 close
    v_form, _ = ema_calc.step_bar(
        inc_ema,
        time_sec=times[10],
        open_px=opens[10],
        high_px=highs[10],
        low_px=lows[10],
        close_px=125.0,
        volume=volumes[10],
        forming=True,
    )
    assert v_form["ema"] is not None
    assert abs(v_form["ema"] - ema_vals[10]) > 1.0  # transient forming delta
    v10, _ = ema_calc.step_bar(
        inc_ema,
        time_sec=times[10],
        open_px=opens[10],
        high_px=highs[10],
        low_px=lows[10],
        close_px=closes[10],
        volume=volumes[10],
        forming=True,
    )
    assert v10["ema"] is not None and abs(v10["ema"] - float(ema_vals[10])) < 1e-12
    v11, _ = ema_calc.step_bar(
        inc_ema,
        time_sec=times[11],
        open_px=opens[11],
        high_px=highs[11],
        low_px=lows[11],
        close_px=closes[11],
        volume=volumes[11],
        forming=False,
    )
    assert v11["ema"] is not None and abs(v11["ema"] - float(ema_vals[11])) < 1e-12

    # 2. RSI Wilder length=3 exact check + parity with forming updates
    rsi_calc = RsiIndicator()
    rsi_res, _ = rsi_calc.init_and_compute(
        indicator_id="rsi1",
        times=times,
        opens=opens,
        highs=highs,
        lows=lows,
        closes=closes,
        volumes=volumes,
        forming_last=False,
        params={"length": 3, "source": "close", "show_ma": True, "ma_length": 3},
        styles={"color": "#a855f7", "ma_color": "#f59e0b", "line_width": 2},
    )
    rsi_vals = rsi_res.values["rsi"]
    assert rsi_vals[0] is None and rsi_vals[1] is None and rsi_vals[2] is None
    # Deltas from closes[0..3]: +1, +2, -1 -> avg_gain = 3/3=1.0, avg_loss=1/3 -> RS=3 -> RSI=75
    assert rsi_vals[3] is not None and abs(rsi_vals[3] - 75.0) < 1e-12
    assert rsi_res.values["rsi_ma"][4] is None
    assert rsi_res.values["rsi_ma"][5] is not None

    _, inc_rsi = rsi_calc.init_and_compute(
        indicator_id="rsi1",
        times=times[:9],
        opens=opens[:9],
        highs=highs[:9],
        lows=lows[:9],
        closes=closes[:9],
        volumes=volumes[:9],
        forming_last=False,
        params={"length": 3, "source": "close", "show_ma": True, "ma_length": 3},
        styles={},
    )
    for idx in (9, 10, 11):
        # Simulate intra-bar noise first, then real bar close
        rsi_calc.step_bar(
            inc_rsi,
            time_sec=times[idx],
            open_px=opens[idx],
            high_px=highs[idx],
            low_px=lows[idx],
            close_px=closes[idx] + 5.0,
            volume=volumes[idx],
            forming=True,
        )
        step_vals, _ = rsi_calc.step_bar(
            inc_rsi,
            time_sec=times[idx],
            open_px=opens[idx],
            high_px=highs[idx],
            low_px=lows[idx],
            close_px=closes[idx],
            volume=volumes[idx],
            forming=(idx < 11),
        )
        assert step_vals["rsi"] is not None
        assert abs(step_vals["rsi"] - float(rsi_vals[idx])) < 1e-12
        assert step_vals["rsi_ma"] is not None
        assert abs(step_vals["rsi_ma"] - float(rsi_res.values["rsi_ma"][idx])) < 1e-12

    # 3. Volume handles None and MA calculation cleanly
    vol_calc = VolumeIndicator()
    vol_res, inc_vol = vol_calc.init_and_compute(
        indicator_id="vol1",
        times=times[:6],
        opens=opens[:6],
        highs=highs[:6],
        lows=lows[:6],
        closes=closes[:6],
        volumes=volumes[:6],
        forming_last=False,
        params={"show_ma": True, "ma_length": 3},
        styles={},
    )
    assert vol_res.values["volume"][2] is None
    assert vol_res.colors["volume"][2] is None
    assert vol_res.values["volume_ma"][3] is not None
    # Non-null volumes up to idx 3 are [10, 20, 30] -> SMA = 20.0
    assert abs(float(vol_res.values["volume_ma"][3]) - 20.0) < 1e-12
    # Incremental volume step
    v6, _ = vol_calc.step_bar(
        inc_vol,
        time_sec=times[6],
        open_px=opens[6],
        high_px=highs[6],
        low_px=lows[6],
        close_px=closes[6],
        volume=volumes[6],
        forming=False,
    )
    # Last 3 valid closed volumes: 40, 50, 60 -> 50.0
    assert v6["volume_ma"] is not None and abs(v6["volume_ma"] - 50.0) < 1e-12


def test_indicators_crud_autoseed_stay_deleted_duplicate_cascade_and_readonly(
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "data"
    csv_path = tmp_path / "xauusd.csv"
    start = datetime(2025, 6, 2, 0, 0, tzinfo=UTC)
    _write_csv(csv_path, start, minutes=120)

    settings = Settings(data_dir=data_dir, auth_token="test-tok", dev_mode=False)
    app = create_app(settings=settings, console_logging=False)
    headers = {"Authorization": "Bearer test-tok"}

    with TestClient(app) as client:
        _import_symbol_sync(client, headers, csv_path, symbol="XAUUSD")

        # 1. Catalog exposes exactly Volume, EMA, RSI
        cat = client.get("/api/v1/indicators/catalog", headers=headers)
        assert cat.status_code == 200
        types = [d["indicator_type"] for d in cat.json()["indicators"]]
        assert types == ["volume", "ema", "rsi"]

        # 2. Explorer scope auto-seeds Volume once, stays deleted if removed
        exp_list_1 = client.get(
            "/api/v1/indicators",
            params={"scope_type": "explorer", "symbol": "XAUUSD"},
            headers=headers,
        ).json()["instances"]
        assert len(exp_list_1) == 1
        assert exp_list_1[0]["indicator_type"] == "volume"
        vol_id = exp_list_1[0]["id"]

        del_res = client.delete(f"/api/v1/indicators/{vol_id}", headers=headers)
        assert del_res.status_code == 200 and del_res.json()["deleted"] is True

        # Must NOT re-seed Volume on subsequent list
        exp_list_2 = client.get(
            "/api/v1/indicators",
            params={"scope_type": "explorer", "symbol": "XAUUSD"},
            headers=headers,
        ).json()["instances"]
        assert exp_list_2 == []

        # Validation checks
        bad_type = client.post(
            "/api/v1/indicators",
            headers=headers,
            json={"scope_type": "explorer", "symbol": "XAUUSD", "indicator_type": "macd"},
        )
        assert bad_type.status_code == 422

        bad_color = client.post(
            "/api/v1/indicators",
            headers=headers,
            json={
                "scope_type": "explorer",
                "symbol": "XAUUSD",
                "indicator_type": "ema",
                "styles": {"color": "not-hex"},
            },
        )
        assert bad_color.status_code == 422

        # 3. Create Session 1 with multiple EMAs + RSI
        s1 = _create_session(client, headers, name="Ind Test 1", start=start, minutes=120)
        s1_id = str(s1["id"])
        # Auto-seed gives Volume in s1
        s1_init = client.get(
            "/api/v1/indicators",
            params={"scope_type": "session", "session_id": s1_id, "symbol": "XAUUSD"},
            headers=headers,
        ).json()["instances"]
        assert len(s1_init) == 1 and s1_init[0]["indicator_type"] == "volume"

        ema20 = client.post(
            "/api/v1/indicators",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s1_id,
                "symbol": "XAUUSD",
                "indicator_type": "ema",
                "params": {"length": 20},
                "styles": {"color": "#f59e0b"},
            },
        ).json()
        rsi14 = client.post(
            "/api/v1/indicators",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s1_id,
                "symbol": "XAUUSD",
                "indicator_type": "rsi",
                "params": {"length": 14, "show_ma": True, "ma_length": 7},
            },
        ).json()
        assert ema20["name"] == "EMA 20 close"
        assert rsi14["name"] == "RSI 14 close"

        # Patch visibility and params -> name auto-updates
        patched = client.patch(
            f"/api/v1/indicators/{ema20['id']}",
            headers=headers,
            json={"params": {"length": 50}, "visible": False},
        ).json()
        assert patched["name"] == "EMA 50 close"
        assert patched["visible"] is False

        # Explorer stays isolated from session indicators
        assert (
            client.get(
                "/api/v1/indicators",
                params={"scope_type": "explorer", "symbol": "XAUUSD"},
                headers=headers,
            ).json()["instances"]
            == []
        )

        # 4. Compute zero look-ahead across open session replay
        open_res = client.post(f"/api/v1/sessions/{s1_id}/open", headers=headers)
        assert open_res.status_code == 200, open_res.text
        replay_id = open_res.json()["replay_state"]["state"]["replay_id"]

        # Re-enable ema50 so all 3 compute
        client.patch(
            f"/api/v1/indicators/{ema20['id']}",
            headers=headers,
            json={"visible": True},
        )
        comp = client.post(
            "/api/v1/indicators/compute",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s1_id,
                "symbol": "XAUUSD",
                "timeframe": "1m",
                "replay_id": replay_id,
                "limit": 15,
            },
        )
        assert comp.status_code == 200, comp.text
        comp_body = comp.json()
        replay_start_epoch = int((start + timedelta(minutes=30)).timestamp())
        # Must return latest 15 bars ending at replay_start_epoch, not oldest 15 from start.
        assert len(comp_body["time"]) == 15
        assert max(comp_body["time"]) == replay_start_epoch
        assert min(comp_body["time"]) == replay_start_epoch - 14 * 60
        assert (replay_start_epoch + 60) not in comp_body["time"]
        assert len(comp_body["items"]) == 3

        # Step forward + verify O(1) incremental tick output arrives on WS or REST
        step_fwd = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": replay_id, "direction": "forward", "steps": 3, "unit": "native"},
        )
        assert step_fwd.status_code == 200, step_fwd.text
        updates = step_fwd.json()["indicator_updates"]
        assert len(updates) >= 3

        # Step backward invalidates cache and shrinks visible compute timestamps cleanly
        step_back = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": replay_id, "direction": "backward", "steps": 2, "unit": "native"},
        )
        assert step_back.status_code == 200
        comp_after_rewind = client.post(
            "/api/v1/indicators/compute",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s1_id,
                "symbol": "XAUUSD",
                "timeframe": "1m",
                "replay_id": replay_id,
                "limit": 500,
            },
        ).json()
        assert len(comp_after_rewind["time"]) == 32
        assert comp_after_rewind["time"][-1] == replay_start_epoch + 60

        # 5. Duplicate session with copy_indicators=True vs False
        dup_copy = client.post(
            f"/api/v1/sessions/{s1_id}/duplicate",
            headers=headers,
            json={"name": "Dup Copy Ind", "copy_indicators": True},
        ).json()["session"]
        dup_copy_list = client.get(
            "/api/v1/indicators",
            params={"scope_type": "session", "session_id": dup_copy["id"], "symbol": "XAUUSD"},
            headers=headers,
        ).json()["instances"]
        assert len(dup_copy_list) == 3

        dup_skip = client.post(
            f"/api/v1/sessions/{s1_id}/duplicate",
            headers=headers,
            json={"name": "Dup No Ind", "copy_indicators": False},
        ).json()["session"]
        dup_skip_list = client.get(
            "/api/v1/indicators",
            params={
                "scope_type": "session",
                "session_id": dup_skip["id"],
                "symbol": "XAUUSD",
                "seed_defaults": False,
            },
            headers=headers,
        ).json()["instances"]
        assert dup_skip_list == []

        # 6. End session -> read-only mutations return 409 session_read_only
        end_res = client.post(f"/api/v1/sessions/{s1_id}/end", headers=headers, json={})
        assert end_res.status_code == 200
        ro_create = client.post(
            "/api/v1/indicators",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": s1_id,
                "symbol": "XAUUSD",
                "indicator_type": "ema",
            },
        )
        assert ro_create.status_code == 409
        assert ro_create.json()["error"]["code"] == "session_read_only"
        ro_patch = client.patch(
            f"/api/v1/indicators/{ema20['id']}",
            headers=headers,
            json={"visible": False},
        )
        assert ro_patch.status_code == 409
        ro_del = client.delete(f"/api/v1/indicators/{ema20['id']}", headers=headers)
        assert ro_del.status_code == 409

        # Cascade delete removes indicators of deleted duplicated session
        del_sess = client.delete(f"/api/v1/sessions/{dup_copy['id']}", headers=headers)
        assert del_sess.status_code == 200

    # 7. Restart persistence check (re-create app on same SQLite DB)
    app2 = create_app(settings=settings, console_logging=False)
    with TestClient(app2) as client2:
        persisted = client2.get(
            "/api/v1/indicators",
            params={"scope_type": "session", "session_id": s1_id, "symbol": "XAUUSD"},
            headers=headers,
        ).json()["instances"]
        assert [item["name"] for item in persisted] == ["Volume", "EMA 50 close", "RSI 14 close"]
        with app2.state.sqlite.connect() as conn:
            leftover = conn.execute(
                "SELECT COUNT(*) AS cnt FROM chart_indicators WHERE session_id = ?;",
                (dup_copy["id"],),
            ).fetchone()
            assert leftover is not None and int(leftover["cnt"]) == 0
