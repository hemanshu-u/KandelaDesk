"""Tests for Phase 10 SQLite migration 0011, rewind-safe journal, screenshots & rewind oracle."""

from __future__ import annotations

import base64
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.analytics.settings_repo import AnalyticsSettingsRepository
from app.core.config import Settings
from app.core.errors import BadRequestError
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import get_applied_versions, run_migrations
from app.journal import MAX_SCREENSHOT_BYTES, JournalRepository
from app.main import create_app

# Valid minimal 1x1 transparent PNG bytes
VALID_PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)
VALID_PNG_B64 = base64.b64encode(VALID_PNG_BYTES).decode("ascii")
VALID_WEBP_BYTES = b"RIFF\x18\x00\x00\x00WEBP" + b"\x00" * 20
VALID_WEBP_B64 = base64.b64encode(VALID_WEBP_BYTES).decode("ascii")


def _seed_session(conn_mgr: SQLiteConnectionManager, sid: str = "sess_test_1") -> None:
    now = "2026-01-01T00:00:00Z"
    with conn_mgr.transaction() as conn:
        conn.execute(
            """
            INSERT INTO sessions (
                id, name, strategy_name, notes, tags_json, symbol, timeframe_last_used,
                date_range_start_utc, date_range_end_utc, replay_start_utc, status,
                created_at_utc, updated_at_utc, account_config_json, cost_config_json,
                risk_config_json, challenge_config_json, conversion_rates_json,
                schema_version, data_version, summary_json
            )
            VALUES (
                ?, ?, ?, '', '[]', 'XAUUSD', '1H', ?, ?, ?, 'active',
                ?, ?, '{}', '{}', '{}', '{}', '{}', 1, 1, '{}'
            );
            """,
            (sid, "Session 1", "Breakout", now, now, now, now, now),
        )


def test_journal_rewind_hide_restore_purge_and_screenshots(tmp_path: Path) -> None:
    db = SQLiteConnectionManager(tmp_path / "db" / "app.db")
    assert run_migrations(db) == 11
    assert get_applied_versions(db)[-1] == 11
    sessions_dir = tmp_path / "sessions"
    _seed_session(db, "sess_a")

    jrepo = JournalRepository(db, sessions_dir)

    # 1. Create entries & compressed screenshots
    e1 = jrepo.upsert_entry(
        "sess_a",
        "pos_0001",
        note="**Clean London breakout**\nHeld target.",
        tags=["breakout", "A+", "Breakout"],
        emotion="calm",
        confidence_rating=5,
        setup_label="OB + FVG",
        mistakes=["Early Exit"],
    )
    assert e1.tags == ["breakout", "A+"]
    assert e1.hidden is False

    e1_shot, shot_png = jrepo.add_screenshot(
        "sess_a",
        "pos_0001",
        image_base64=f"data:image/png;base64,{VALID_PNG_B64}",
        mime="image/png",
        width=800,
        height=450,
        caption="Entry fill",
    )
    assert len(e1_shot.screenshots) == 1
    shot_path, mime = jrepo.get_screenshot_file("sess_a", "pos_0001", shot_png.id)
    assert shot_path.is_file() and mime == "image/png"

    jrepo.upsert_entry("sess_a", "pos_0002", note="Second trade", tags=["retest"])
    _, shot_webp = jrepo.add_screenshot(
        "sess_a", "pos_0002", image_base64=VALID_WEBP_B64, mime="image/webp"
    )
    shot2_path, _ = jrepo.get_screenshot_file("sess_a", "pos_0002", shot_webp.id)
    assert shot2_path.is_file()

    # Reject invalid magic header & size cap exceeded
    with pytest.raises(BadRequestError):
        jrepo.add_screenshot(
            "sess_a",
            "pos_0001",
            image_base64=base64.b64encode(b"not-a-png").decode("ascii"),
            mime="image/png",
        )
    oversized = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * MAX_SCREENSHOT_BYTES).decode("ascii")
    with pytest.raises(BadRequestError):
        jrepo.add_screenshot("sess_a", "pos_0001", image_base64=oversized, mime="image/png")

    # 2. Simulate REWIND undoing both pos_0001 and pos_0002 -> BOTH hidden, NOT deleted!
    hidden_cnt, restored_cnt = jrepo.sync_active_positions("sess_a", set())
    assert hidden_cnt == 2 and restored_cnt == 0
    listed = jrepo.list_entries("sess_a")
    assert listed.entries == [] and listed.hidden_count == 2
    assert shot_path.is_file() and shot2_path.is_file()  # files still preserved!

    # 3. Replay forward recreates pos_0001 -> restored automatically!
    hidden2, restored2 = jrepo.sync_active_positions("sess_a", {"pos_0001"})
    assert hidden2 == 0 and restored2 == 1
    listed2 = jrepo.list_entries("sess_a")
    assert [e.position_id for e in listed2.entries] == ["pos_0001"]
    assert listed2.entries[0].note.startswith("**Clean London breakout**")
    assert listed2.hidden_count == 1

    # 4. End session purges ONLY remaining hidden entries (pos_0002) and deletes shot2 file
    purged = jrepo.purge_hidden_entries("sess_a")
    assert purged == 1
    assert not shot2_path.exists()
    assert shot_path.is_file()

    # 5. Session review + autocomplete suggestions
    rev = jrepo.upsert_review("sess_a", note="Good discipline.", rating=4, tags=["review"])
    assert rev.rating == 4
    sugg = jrepo.list_tag_suggestions("sess_a")
    assert "breakout" in sugg.tags and "review" in sugg.tags
    assert "OB + FVG" in sugg.setups and "calm" in sugg.emotions

    # 6. Delete screenshot explicitly unlinks file
    updated_e1 = jrepo.delete_screenshot("sess_a", "pos_0001", shot_png.id)
    assert updated_e1.screenshots == []
    assert not shot_path.exists()


def test_analytics_settings_repo_and_validation(tmp_path: Path) -> None:
    db = SQLiteConnectionManager(tmp_path / "s.db")
    run_migrations(db)
    repo = AnalyticsSettingsRepository(db)

    defaults = repo.get_settings()
    assert [w.name for w in defaults.session_windows] == ["Asia", "London", "New York"]
    assert len(defaults.mistakes_checklist) >= 5

    updated = repo.update_settings(
        mistakes_checklist=["Chased", "chased", "Moved Stop"],
        risk_free_rate_annual="0.04",
    )
    assert updated.mistakes_checklist == ["Chased", "Moved Stop"]
    assert updated.risk_free_rate_annual == "0.04"

    with pytest.raises(BadRequestError):
        repo.update_settings(risk_free_rate_annual="1.5")


def _write_bar_csv(csv_path: Path, count: int = 90) -> None:
    start = datetime(2025, 1, 6, 8, 0, tzinfo=UTC)
    lines = ["time,open,high,low,close,volume"]
    price = 2650.0
    for i in range(count):
        t = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
        o = price
        c = price + (1.5 if i % 2 == 0 else -0.8)
        h = max(o, c) + 0.6
        low = min(o, c) - 0.6
        lines.append(f"{t},{o:.2f},{h:.2f},{low:.2f},{c:.2f},100")
        price = c
    csv_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def test_session_rewind_adjusts_live_analytics_and_journal_to_straight_line_oracle(
    tmp_path: Path,
) -> None:
    token = "p10-oracle-token"
    headers = {"Authorization": f"Bearer {token}"}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau.csv"
    _write_bar_csv(csv_path, 90)

    app = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app) as client:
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
                break
            time.sleep(0.05)

        journal_repo = app.state.journal_repo
        analytics_svc = app.state.analytics_service

        start_utc = datetime(2025, 1, 6, 8, 0, tzinfo=UTC)
        end_utc = datetime(2025, 1, 6, 9, 25, tzinfo=UTC)
        s_payload = {
            "name": "Rewind Oracle",
            "strategy_name": "RewindStrat",
            "symbol": "XAUUSD",
            "date_range_start_utc": start_utc.isoformat(),
            "date_range_end_utc": end_utc.isoformat(),
            "replay_start_utc": start_utc.isoformat(),
            "timeframe": "1m",
            "starting_balance": "10000.00",
        }
        r1 = client.post("/api/v1/sessions", headers=headers, json=s_payload)
        assert r1.status_code in (200, 201), r1.text
        rec_id = r1.json()["session"]["id"]

        r2 = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={**s_payload, "name": "Oracle Straight Line"},
        )
        assert r2.status_code in (200, 201), r2.text
        oracle_id = r2.json()["session"]["id"]

        open1 = client.post(f"/api/v1/sessions/{rec_id}/open", headers=headers)
        assert open1.status_code == 200, open1.text
        rid1 = open1.json()["replay_state"]["state"]["replay_id"]
        assert (
            client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": rid1, "direction": "forward", "steps": 5},
            ).status_code
            == 200
        )
        o1 = client.post(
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
        assert o1.status_code == 200, o1.text
        p1_id = o1.json()["state"]["open_positions"][-1]["id"]
        step_t1 = client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": rid1, "direction": "forward", "steps": 5},
        )
        assert step_t1.status_code == 200, step_t1.text
        assert (
            client.post(
                f"/api/v1/trading/positions/{p1_id}/close",
                headers=headers,
                json={"replay_id": rid1},
            ).status_code
            == 200
        )
        checkpoint_after_t1 = step_t1.json()["state"]["cursor_utc"]

        assert (
            client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": rid1, "direction": "forward", "steps": 5},
            ).status_code
            == 200
        )
        o2 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid1,
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "market",
                "volume": "0.10",
            },
        )
        assert o2.status_code == 200, o2.text
        p2_id = o2.json()["state"]["open_positions"][-1]["id"]
        assert (
            client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": rid1, "direction": "forward", "steps": 5},
            ).status_code
            == 200
        )
        assert (
            client.post(
                f"/api/v1/trading/positions/{p2_id}/close",
                headers=headers,
                json={"replay_id": rid1},
            ).status_code
            == 200
        )

        journal_repo.upsert_entry(rec_id, p1_id, note="Keep me")
        journal_repo.upsert_entry(rec_id, p2_id, note="Will hide on rewind")

        rep_two = analytics_svc.get_session_analytics(rec_id)
        assert rep_two.summary.total_trades == 2

        seek_res = client.post(
            "/api/v1/replay/seek",
            headers=headers,
            json={"replay_id": rid1, "target_utc": checkpoint_after_t1},
        )
        assert seek_res.status_code == 200, seek_res.text

        rep_rewound = analytics_svc.get_session_analytics(rec_id)
        assert rep_rewound.summary.total_trades == 1
        assert rep_rewound.summary.net_pnl != rep_two.summary.net_pnl
        j_after = journal_repo.list_entries(rec_id)
        assert [e.position_id for e in j_after.entries] == [p1_id]
        assert j_after.hidden_count == 1

        # Open straight-line Oracle session and execute ONLY Trade 1 identically!
        open2 = client.post(f"/api/v1/sessions/{oracle_id}/open", headers=headers)
        assert open2.status_code == 200, open2.text
        rid2 = open2.json()["replay_state"]["state"]["replay_id"]
        assert (
            client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": rid2, "direction": "forward", "steps": 5},
            ).status_code
            == 200
        )
        oo1 = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid2,
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.10",
            },
        )
        op1_id = oo1.json()["state"]["open_positions"][-1]["id"]
        assert (
            client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": rid2, "direction": "forward", "steps": 5},
            ).status_code
            == 200
        )
        assert (
            client.post(
                f"/api/v1/trading/positions/{op1_id}/close",
                headers=headers,
                json={"replay_id": rid2},
            ).status_code
            == 200
        )

        rep_oracle = analytics_svc.get_session_analytics(oracle_id)
        assert rep_rewound.summary.net_pnl == rep_oracle.summary.net_pnl
        assert rep_rewound.summary.gross_pnl == rep_oracle.summary.gross_pnl
        assert rep_rewound.summary.win_rate_percent == rep_oracle.summary.win_rate_percent
        assert rep_rewound.risk.max_drawdown_money == rep_oracle.risk.max_drawdown_money
        assert rep_rewound.summary.costs.total_costs == rep_oracle.summary.costs.total_costs
