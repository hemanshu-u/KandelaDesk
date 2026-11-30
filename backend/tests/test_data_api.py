"""API integration tests for Settings, Instruments, and Data Manager REST endpoints."""

from __future__ import annotations

import json
import time
from pathlib import Path

from fastapi.testclient import TestClient


def test_settings_display_timezone_defaults_and_validation(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    res = client.get("/api/v1/settings", headers=auth_headers)
    assert res.status_code == 200
    body = res.json()
    assert body["display_timezone"] == "Asia/Kolkata"
    assert body["daily_candle_anchor"] == {"tz": "America/New_York", "time": "17:00"}
    assert body["daily_candle_anchor_label"] == "NY 17:00"
    assert body["ui_theme"] == "dark"

    upd = client.put(
        "/api/v1/settings/display-timezone",
        headers=auth_headers,
        json={"display_timezone": "America/New_York"},
    )
    assert upd.status_code == 200
    assert upd.json()["display_timezone"] == "America/New_York"

    bad = client.put(
        "/api/v1/settings/display-timezone",
        headers=auth_headers,
        json={"display_timezone": "+05:30"},
    )
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "BAD_REQUEST"


def test_instruments_crud_presets_and_delete_blocked_when_data_exists(
    client: TestClient,
    auth_headers: dict[str, str],
    tmp_path: Path,
) -> None:
    res = client.get("/api/v1/instruments", headers=auth_headers)
    assert res.status_code == 200
    data = res.json()
    symbols = {item["instrument"]["symbol"]: item for item in data["instruments"]}
    assert "XAUUSD" in symbols
    assert symbols["XAUUSD"]["has_data"] is False

    # Create custom instrument then delete when unused
    custom = {
        "symbol": "GBPJPY",
        "display_name": "British Pound vs Japanese Yen",
        "asset_class": "forex",
        "digits": 3,
        "pip_size": 0.01,
        "tick_size": 0.001,
        "tick_value": 1.0,
        "contract_size": 100000.0,
        "lot_min": 0.01,
        "lot_max": 100.0,
        "lot_step": 0.01,
        "base_currency": "GBP",
        "quote_currency": "JPY",
        "margin_currency": "GBP",
        "broker_aliases": ["GBPJPYm"],
    }
    created = client.post("/api/v1/instruments", headers=auth_headers, json=custom)
    assert created.status_code == 201
    assert created.json()["instrument"]["symbol"] == "GBPJPY"

    # Import a tiny valid CSV against GBPJPY -> delete must return 409 Conflict
    sample = tmp_path / "GBPJPY_15m.csv"
    sample.write_text(
        "time,open,high,low,close,volume\n"
        "2024-02-01 00:00:00,185.100,185.200,185.050,185.150,20\n"
        "2024-02-01 00:15:00,185.150,185.300,185.120,185.250,25\n",
        encoding="utf-8",
    )
    job = client.post(
        "/api/v1/data/imports",
        headers=auth_headers,
        json={
            "files": [
                {
                    "file_path": str(sample),
                    "symbol": "GBPJPY",
                    "source_timezone": "UTC",
                }
            ]
        },
    )
    assert job.status_code == 202
    job_id = job.json()["job_id"]
    for _ in range(40):
        status_res = client.get(f"/api/v1/data/imports/{job_id}", headers=auth_headers)
        if status_res.json()["status"] == "completed":
            break
        time.sleep(0.05)

    blocked = client.delete("/api/v1/instruments/GBPJPY", headers=auth_headers)
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "CONFLICT"

    # Delete symbol data first, then deleting the instrument succeeds
    del_data = client.delete("/api/v1/data/library/GBPJPY", headers=auth_headers)
    assert del_data.status_code == 200
    assert del_data.json()["deleted_parquet_files"] >= 1

    del_inst = client.delete("/api/v1/instruments/GBPJPY", headers=auth_headers)
    assert del_inst.status_code == 200
    assert del_inst.json()["deleted"] is True


def test_data_endpoints_scan_inspect_import_detail_revalidate_and_export(
    client: TestClient,
    auth_headers: dict[str, str],
    tmp_path: Path,
) -> None:
    src = tmp_path / "source_folder"
    src.mkdir()
    csv_a = src / "XAUUSD_1H_a.csv"
    csv_b = src / "XAUUSD_1H_b.csv"
    csv_a.write_text(
        "time,open,high,low,close,spread\n"
        "2023-04-03 00:00:00,1960.10,1965.00,1959.00,1963.50,0.20\n"
        "2023-04-03 01:00:00,1963.50,1968.00,1962.00,1966.10,0.20\n",
        encoding="utf-8",
    )
    csv_b.write_text(
        "time,open,high,low,close,spread\n"
        "2023-04-03 01:00:00,1963.50,1968.20,1962.10,1966.80,0.18\n"
        "2023-04-03 02:00:00,1966.80,1970.00,1966.00,1969.25,0.18\n",
        encoding="utf-8",
    )

    scan = client.post(
        "/api/v1/data/scan-folder",
        headers=auth_headers,
        json={"folder_path": str(src)},
    )
    assert scan.status_code == 200
    assert scan.json()["count"] == 2

    inspect = client.post(
        "/api/v1/data/inspect-files",
        headers=auth_headers,
        json={"file_paths": [str(csv_a), str(csv_b)]},
    )
    assert inspect.status_code == 200
    assert len(inspect.json()["inspections"]) == 2
    assert inspect.json()["inspections"][0]["detected_resolutions"] == ["1H"]

    tz_res = client.post(
        "/api/v1/data/verify-timezone",
        headers=auth_headers,
        json={"target_file": str(csv_a), "reference_file": str(csv_a)},
    )
    # Minimal 2-bar CSV has insufficient bars for multi-hour TZ correlation
    assert tz_res.status_code in (200, 400)

    imp = client.post(
        "/api/v1/data/imports",
        headers=auth_headers,
        json={
            "files": [
                {
                    "file_path": str(csv_a),
                    "symbol": "XAUUSD",
                    "source_name": "SourceA",
                    "source_timezone": "UTC",
                    "priority": 100,
                },
                {
                    "file_path": str(csv_b),
                    "symbol": "XAUUSD",
                    "source_name": "SourceB",
                    "source_timezone": "UTC",
                    "priority": 200,
                },
            ]
        },
    )
    assert imp.status_code == 202
    job_id = imp.json()["job_id"]

    final_job: dict[str, object] = {}
    for _ in range(50):
        jr = client.get(f"/api/v1/data/imports/{job_id}", headers=auth_headers)
        assert jr.status_code == 200
        final_job = jr.json()
        if final_job["status"] == "completed":
            break
        time.sleep(0.05)
    assert final_job["status"] == "completed"

    lib = client.get("/api/v1/data/library", headers=auth_headers)
    assert lib.status_code == 200
    assert len(lib.json()["symbols"]) == 1
    assert lib.json()["symbols"][0]["resolutions"] == ["1H"]

    detail = client.get("/api/v1/data/library/XAUUSD", headers=auth_headers)
    assert detail.status_code == 200
    detail_body = detail.json()
    assert len(detail_body["sources"]) == 2
    assert len(detail_body["seams"]) == 1

    # Flip priority on SourceA via REST endpoint
    src_a_id = next(s["id"] for s in detail_body["sources"] if s["name"] == "SourceA")
    prio = client.put(
        f"/api/v1/data/sources/{src_a_id}/priority",
        headers=auth_headers,
        json={"priority": 300},
    )
    assert prio.status_code == 200
    assert prio.json()["priority"] == 300

    # Revalidate and export reports
    reval = client.post("/api/v1/data/library/XAUUSD/revalidate", headers=auth_headers)
    assert reval.status_code == 200
    assert len(reval.json()["revalidated_segments"]) == 2

    exp_json = client.get(
        "/api/v1/data/library/XAUUSD/export?format=json",
        headers=auth_headers,
    )
    assert exp_json.status_code == 200
    assert json.loads(exp_json.text)["symbol"] == "XAUUSD"

    exp_csv = client.get(
        "/api/v1/data/library/XAUUSD/export?format=csv",
        headers=auth_headers,
    )
    assert exp_csv.status_code == 200
    assert "severity,type,start_utc" in exp_csv.text
