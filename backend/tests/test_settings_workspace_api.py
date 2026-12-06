"""Backend API tests for Phase 11 unified workspace settings & section resets."""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_workspace_settings_persist_validate_and_reset_sections(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    initial = client.get("/api/v1/settings", headers=auth_headers)
    assert initial.status_code == 200
    body = initial.json()
    ws = body["workspace"]
    assert ws["watchlist_open"] is True
    assert ws["replay_default_speed"] == 1.0
    assert ws["candle_cache_mb_limit"] == 512
    assert ws["local_storage_migrated"] is False

    # Update workspace preferences across sections
    upd = client.put(
        "/api/v1/settings/workspace",
        headers=auth_headers,
        json={
            "replay_default_speed": 25.0,
            "drawing_default_magnet": True,
            "favorite_tools": ["rectangle", "trendline"],
            "auto_capture_on_close": True,
            "data_default_import_timezone": "America/New_York",
            "candle_cache_mb_limit": 1024,
            "local_storage_migrated": True,
        },
    )
    assert upd.status_code == 200
    u_ws = upd.json()["workspace"]
    assert u_ws["replay_default_speed"] == 25.0
    assert u_ws["drawing_default_magnet"] is True
    assert u_ws["favorite_tools"] == ["rectangle", "trendline"]
    assert u_ws["auto_capture_on_close"] is True
    assert u_ws["data_default_import_timezone"] == "America/New_York"
    assert u_ws["candle_cache_mb_limit"] == 1024
    assert u_ws["local_storage_migrated"] is True

    # Invalid timezone rejected cleanly
    bad_tz = client.put(
        "/api/v1/settings/workspace",
        headers=auth_headers,
        json={"data_default_import_timezone": "Invalid/Zone"},
    )
    assert bad_tz.status_code == 400

    # Reset ONLY Replay section -> Replay resets, Advanced stays 1024
    reset_replay = client.post(
        "/api/v1/settings/reset-section",
        headers=auth_headers,
        json={"section": "replay"},
    )
    assert reset_replay.status_code == 200
    r_ws = reset_replay.json()["workspace"]
    assert r_ws["replay_default_speed"] == 1.0
    assert r_ws["candle_cache_mb_limit"] == 1024
    assert r_ws["drawing_default_magnet"] is True

    # Reset journal_analytics resets both analytics windows & auto_capture_on_close
    client.put(
        "/api/v1/analytics/settings",
        headers=auth_headers,
        json={"mistakes_checklist": ["Only One Item"], "risk_free_rate_annual": "0.05"},
    )
    reset_ja = client.post(
        "/api/v1/settings/reset-section",
        headers=auth_headers,
        json={"section": "journal_analytics"},
    )
    assert reset_ja.status_code == 200
    ja_body = reset_ja.json()
    assert ja_body["workspace"]["auto_capture_on_close"] is False
    assert ja_body["analytics"]["risk_free_rate_annual"] == "0"
    assert len(ja_body["analytics"]["mistakes_checklist"]) >= 3

    # Reset General section -> restores default timezone & theme
    client.put(
        "/api/v1/settings/theme",
        headers=auth_headers,
        json={"ui_theme": "light"},
    )
    reset_gen = client.post(
        "/api/v1/settings/reset-section",
        headers=auth_headers,
        json={"section": "general"},
    )
    assert reset_gen.status_code == 200
    assert reset_gen.json()["ui_theme"] == "dark"
    assert reset_gen.json()["display_timezone"] == "Asia/Kolkata"
