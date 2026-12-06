"""Tests for deterministic synthetic SAMPLE_XAUUSD generator, APIs, and empty-data app flow."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.ingestion.sample_data import (
    SAMPLE_NOTICE,
    SAMPLE_SYMBOL,
    generate_synthetic_sample_bars,
)


def test_synthetic_sample_generator_is_deterministic_and_valid() -> None:
    bars_a = generate_synthetic_sample_bars()
    bars_b = generate_synthetic_sample_bars()

    assert len(bars_a) > 80_000
    assert bars_a == bars_b
    assert bars_a[0].time_utc.year == 2025 and bars_a[0].time_utc.month == 1
    assert bars_a[-1].time_utc.year == 2025 and bars_a[-1].time_utc.month == 3

    for i, bar in enumerate(bars_a):
        assert bar.high >= max(bar.open, bar.close)
        assert bar.low <= min(bar.open, bar.close)
        assert bar.volume is not None and bar.volume > 0
        assert bar.spread is None
        if i > 0:
            assert bar.time_utc > bars_a[i - 1].time_utc


def test_app_works_with_no_data_and_loads_removes_sample_dataset(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    # 1. Empty state works normally with zero market data
    assert client.get("/api/v1/health", headers=auth_headers).status_code == 200
    lib_empty = client.get("/api/v1/data/library", headers=auth_headers)
    assert lib_empty.status_code == 200
    assert lib_empty.json()["symbols"] == []

    wl_empty = client.get("/api/v1/data/watchlist", headers=auth_headers)
    assert wl_empty.status_code == 200
    assert wl_empty.json()["items"] == []

    sess_empty = client.get("/api/v1/sessions", headers=auth_headers)
    assert sess_empty.status_code == 200
    assert sess_empty.json()["items"] == []

    status_before = client.get("/api/v1/data/sample", headers=auth_headers).json()
    assert status_before["loaded"] is False
    assert status_before["symbol"] == SAMPLE_SYMBOL

    # 2. One-click load creates synthetic SAMPLE_XAUUSD labeled clearly everywhere
    loaded_res = client.post("/api/v1/data/sample", headers=auth_headers)
    assert loaded_res.status_code == 200
    loaded = loaded_res.json()
    assert loaded["status"]["loaded"] is True
    assert loaded["status"]["symbol"] == SAMPLE_SYMBOL
    assert loaded["status"]["row_count"] > 80_000
    assert SAMPLE_NOTICE.lower() in loaded["status"]["label"].lower()
    assert loaded["summary"]["is_synthetic"] is True
    assert loaded["summary"]["synthetic_notice"] == SAMPLE_NOTICE
    assert SAMPLE_NOTICE.lower() in loaded["summary"]["instrument"]["display_name"].lower()

    # Idempotent repeat load
    repeat_res = client.post("/api/v1/data/sample", headers=auth_headers)
    assert repeat_res.status_code == 200
    assert repeat_res.json()["status"]["row_count"] == loaded["status"]["row_count"]

    # Watchlist & Candle endpoints work normally on SAMPLE_XAUUSD
    wl = client.get("/api/v1/data/watchlist", headers=auth_headers).json()
    assert len(wl["items"]) == 1
    assert wl["items"][0]["symbol"] == SAMPLE_SYMBOL
    assert wl["items"][0]["is_synthetic"] is True
    assert wl["items"][0]["synthetic_notice"] == SAMPLE_NOTICE

    candles = client.get(
        f"/api/v1/chart/candles?symbol={SAMPLE_SYMBOL}&timeframe=1H&limit=20",
        headers=auth_headers,
    )
    assert candles.status_code == 200
    assert len(candles.json()["time"]) == 20

    # 3. Backtest session + trade + replay behave like any other dataset
    created = client.post(
        "/api/v1/sessions",
        headers=auth_headers,
        json={
            "name": "Sample Smoke Run",
            "strategy_name": "Sample Breakout",
            "symbol": SAMPLE_SYMBOL,
            "date_range_start_utc": "2025-01-06T00:00:00Z",
            "date_range_end_utc": "2025-01-08T00:00:00Z",
            "replay_start_utc": "2025-01-06T01:00:00Z",
            "timeframe": "15m",
            "starting_balance": "10000.00",
            "currency": "USD",
            "leverage": 100,
            "mode": "hedging",
        },
    )
    assert created.status_code == 200, created.text
    session_id = created.json()["session"]["id"]

    opened = client.post(f"/api/v1/sessions/{session_id}/open", headers=auth_headers)
    assert opened.status_code == 200
    replay_id = opened.json()["replay_state"]["state"]["replay_id"]

    order = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": SAMPLE_SYMBOL,
            "side": "buy",
            "order_type": "market",
            "volume": "0.10",
        },
    )
    assert order.status_code in (200, 201), order.text

    stepped = client.post(
        "/api/v1/replay/step",
        headers=auth_headers,
        json={"replay_id": replay_id, "direction": "forward", "steps": 3},
    )
    assert stepped.status_code == 200

    # 4. Clean removal returns library to empty state
    removed_res = client.delete("/api/v1/data/sample", headers=auth_headers)
    assert removed_res.status_code == 200
    assert removed_res.json()["removed"] is True

    lib_after = client.get("/api/v1/data/library", headers=auth_headers).json()
    assert lib_after["symbols"] == []
    status_after = client.get("/api/v1/data/sample", headers=auth_headers).json()
    assert status_after["loaded"] is False
