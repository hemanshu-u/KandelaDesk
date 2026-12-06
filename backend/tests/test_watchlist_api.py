"""Backend API tests for Phase 11 Explorer Watchlist and last_stored_price lookup."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient


def _import_csv(
    client: TestClient,
    auth_headers: dict[str, str],
    csv_path: Path,
    symbol: str,
) -> None:
    job = client.post(
        "/api/v1/data/imports",
        headers=auth_headers,
        json={
            "files": [
                {
                    "file_path": str(csv_path),
                    "symbol": symbol,
                    "source_timezone": "UTC",
                }
            ]
        },
    )
    assert job.status_code == 202
    job_id = job.json()["job_id"]
    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        st = client.get(f"/api/v1/data/imports/{job_id}", headers=auth_headers).json()
        if st["status"] in ("completed", "failed"):
            assert st["status"] == "completed", st
            return
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for import job {job_id}")


def test_watchlist_stored_prices_quality_and_favorites_persistence(
    client: TestClient,
    auth_headers: dict[str, str],
    tmp_path: Path,
) -> None:
    xau_csv = tmp_path / "XAUUSD_1m.csv"
    xau_csv.write_text(
        "time,open,high,low,close,volume\n"
        "2026-06-01 00:00:00,3300.00,3305.00,3298.00,3302.50,10\n"
        "2026-06-01 00:01:00,3302.50,3312.00,3301.00,3310.75,15\n",
        encoding="utf-8",
    )
    eur_csv = tmp_path / "EURUSD_1H.csv"
    eur_csv.write_text(
        "time,open,high,low,close,volume\n"
        "2026-06-01 00:00:00,1.08000,1.08500,1.07900,1.08420,100\n"
        "2026-06-01 01:00:00,1.08420,1.08800,1.08300,1.08650,120\n",
        encoding="utf-8",
    )
    _import_csv(client, auth_headers, xau_csv, "XAUUSD")
    _import_csv(client, auth_headers, eur_csv, "EURUSD")

    lib = client.get("/api/v1/data/library", headers=auth_headers)
    assert lib.status_code == 200
    lib_by_sym = {row["symbol"]: row for row in lib.json()["symbols"]}
    assert lib_by_sym["XAUUSD"]["last_stored_price"] == 3310.75
    assert lib_by_sym["XAUUSD"]["native_resolution"] == "1m"
    assert lib_by_sym["EURUSD"]["last_stored_price"] == 1.0865

    wl = client.get("/api/v1/data/watchlist", headers=auth_headers)
    assert wl.status_code == 200
    body = wl.json()
    assert body["price_source"] == "stored_history"
    assert body["live_feed_extension_point"] == "phase_13_live_quote_provider"
    assert [item["symbol"] for item in body["items"]] == ["EURUSD", "XAUUSD"]
    assert body["items"][1]["last_stored_price"] == 3310.75

    # Pin XAUUSD as favorite -> moves first and persists
    fav_res = client.put(
        "/api/v1/data/watchlist/favorites",
        headers=auth_headers,
        json={"favorites": ["xauusd"]},
    )
    assert fav_res.status_code == 200
    fav_body = fav_res.json()
    assert fav_body["favorites"] == ["XAUUSD"]
    assert [item["symbol"] for item in fav_body["items"]] == ["XAUUSD", "EURUSD"]
    assert fav_body["items"][0]["is_favorite"] is True

    wl2 = client.get("/api/v1/data/watchlist", headers=auth_headers)
    assert wl2.status_code == 200
    assert wl2.json()["favorites"] == ["XAUUSD"]
    assert wl2.json()["items"][0]["symbol"] == "XAUUSD"
