"""REST API integration tests for `/api/v1/chart/*` and Phase 2 `/api/v1/settings/*`."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
from fastapi.testclient import TestClient

from app.core.timeframes import Timeframe, format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.models import Bar, QualityBreakdown


def _seed_symbol_for_api(client: TestClient, *, symbol: str = "XAUUSD") -> None:
    store: DuckDBMarketStore = client.app.state.duckdb  # type: ignore[attr-defined]
    catalog: DataCatalogRepository = client.app.state.catalog_repo  # type: ignore[attr-defined]

    # Segment 1: 30 hours of 1m bars (1,800 bars)
    start_1m = datetime(2024, 3, 4, 22, 0, tzinfo=UTC)
    bars_1m = [
        Bar(
            time_utc=start_1m + timedelta(minutes=i),
            open=2100.0 + i * 0.01,
            high=2100.5 + i * 0.01,
            low=2099.5 + i * 0.01,
            close=2100.2 + i * 0.01,
            volume=10.0,
            spread=18.0,
        )
        for i in range(30 * 60)
    ]
    # Segment 2: 24 hours of 15m bars right after Segment 1 (96 bars)
    start_15m = start_1m + timedelta(hours=30)
    bars_15m = [
        Bar(
            time_utc=start_15m + timedelta(minutes=15 * i),
            open=2120.0 + i * 0.1,
            high=2120.5 + i * 0.1,
            low=2119.5 + i * 0.1,
            close=2120.2 + i * 0.1,
            volume=40.0,
            spread=22.0,
        )
        for i in range(96)
    ]

    for res, src_id, prio, bars in (
        (Timeframe.M1, "api-src-1m", 200, bars_1m),
        (Timeframe.M15, "api-src-15m", 150, bars_15m),
    ):
        part_dir = store.resolution_dir(symbol, res) / "year=2024" / "month=03"
        part_dir.mkdir(parents=True, exist_ok=True)
        pq.write_table(
            pa.table(
                {
                    "time_utc": [b.time_utc for b in bars],
                    "open": [b.open for b in bars],
                    "high": [b.high for b in bars],
                    "low": [b.low for b in bars],
                    "close": [b.close for b in bars],
                    "volume": [b.volume for b in bars],
                    "spread": [b.spread for b in bars],
                    "bid_open": [None] * len(bars),
                    "bid_high": [None] * len(bars),
                    "bid_low": [None] * len(bars),
                    "bid_close": [None] * len(bars),
                    "ask_open": [None] * len(bars),
                    "ask_high": [None] * len(bars),
                    "ask_low": [None] * len(bars),
                    "ask_close": [None] * len(bars),
                    "source_id": [src_id] * len(bars),
                    "is_active": [True] * len(bars),
                },
                schema=PARQUET_ARROW_SCHEMA,
            ),
            part_dir / f"part-{src_id}.parquet",
        )
        catalog.insert_source(
            source_id=src_id,
            name=src_id,
            file_path=f"/test/{src_id}.csv",
            file_hash=f"hash-{src_id}",
            imported_at=format_iso_utc(datetime(2026, 1, 1, tzinfo=UTC)),
            importer_version="1.0.0",
            original_timezone="UTC",
            priority=prio,
            row_count=len(bars),
            status="completed",
        )
        catalog.insert_segment(
            segment_id=f"seg-{src_id}",
            symbol=symbol,
            native_resolution=res,
            start_utc=bars[0].time_utc,
            end_utc=bars[-1].time_utc,
            row_count=len(bars),
            source_id=src_id,
            quality_breakdown=QualityBreakdown(
                integrity_score=35.0,
                completeness_score=30.0,
                consistency_score=20.0,
                richness_score=15.0,
                total_score=100.0,
                deductions=[],
            ),
            has_spread=True,
            spread_from_utc=bars[0].time_utc,
            has_volume=True,
            is_active=True,
        )


def test_chart_endpoints_require_auth_and_reject_bad_inputs(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    assert client.get("/api/v1/chart/candles?symbol=XAUUSD").status_code == 401
    assert client.get("/api/v1/chart/coverage?symbol=XAUUSD").status_code == 401
    assert client.get("/api/v1/chart/range?symbol=XAUUSD").status_code == 401

    missing = client.get("/api/v1/chart/candles?symbol=NOPEUSD", headers=auth_headers)
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "NOT_FOUND"

    bad_ts = client.get(
        "/api/v1/chart/candles?symbol=XAUUSD&timeframe=1H&before=not-a-date",
        headers=auth_headers,
    )
    assert bad_ts.status_code == 400
    assert bad_ts.json()["error"]["code"] == "BAD_REQUEST"


def test_chart_candles_paging_coverage_and_range_honesty(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    _seed_symbol_for_api(client, symbol="XAUUSD")

    rng_res = client.get("/api/v1/chart/range?symbol=XAUUSD", headers=auth_headers)
    assert rng_res.status_code == 200
    rng = rng_res.json()
    assert rng["symbol"] == "XAUUSD"
    assert rng["first_bar_utc"] is not None
    assert rng["last_bar_utc"] is not None
    assert set(rng["available_resolutions"]) == {"1m", "15m"}

    cov_res = client.get("/api/v1/chart/coverage?symbol=XAUUSD", headers=auth_headers)
    assert cov_res.status_code == 200
    cov = cov_res.json()
    by_tf = {item["timeframe"]: item for item in cov["timeframes"]}
    assert by_tf["1m"]["status"] == "partial"
    assert by_tf["1m"]["unavailable_ranges"][0]["finest_available_resolution"] == "15m"
    assert by_tf["1H"]["status"] == "available"
    assert by_tf["2H"]["status"] == "available"

    # Page backward across 1H bars cleanly (54 total hours) with limit=20
    all_times: list[int] = []
    cursor: int | None = None
    while True:
        qs = "/api/v1/chart/candles?symbol=XAUUSD&timeframe=1H&limit=20"
        if cursor is not None:
            qs += f"&before={cursor}"
        page_res = client.get(qs, headers=auth_headers)
        assert page_res.status_code == 200
        page = page_res.json()
        assert page["count"] == len(page["time"]) == len(page["open"])
        all_times = page["time"] + all_times
        if not page["has_more_left"] or page["count"] == 0:
            break
        cursor = page["time"][0]

    assert len(all_times) == 54
    assert all_times == sorted(set(all_times))


def test_settings_anchor_theme_and_chart_prefs_roundtrip_and_cache_invalidation(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    _seed_symbol_for_api(client, symbol="XAUUSD")
    cache_dir: Path = client.app.state.candle_cache.cache_root  # type: ignore[attr-defined]

    # Build a cached 1D file under default NY 17:00 anchor
    r1 = client.get("/api/v1/chart/candles?symbol=XAUUSD&timeframe=1D", headers=auth_headers)
    assert r1.status_code == 200
    cached_before = list((cache_dir / "XAUUSD").glob("*.parquet"))
    assert len(cached_before) == 1

    # Switch to UTC 00:00 preset -> invalidates D1 cache file
    upd_anchor = client.put(
        "/api/v1/settings/daily-candle-anchor",
        headers=auth_headers,
        json={"preset": "UTC 00:00"},
    )
    assert upd_anchor.status_code == 200
    assert upd_anchor.json()["daily_candle_anchor"] == {"tz": "UTC", "time": "00:00"}
    assert upd_anchor.json()["daily_candle_anchor_label"] == "UTC 00:00"
    assert not cached_before[0].exists()

    # Reject bare numeric offsets cleanly
    bad_anchor = client.put(
        "/api/v1/settings/daily-candle-anchor",
        headers=auth_headers,
        json={"tz": "+05:30", "time": "00:00"},
    )
    assert bad_anchor.status_code == 400
    assert bad_anchor.json()["error"]["code"] == "BAD_REQUEST"

    # Toggle UI theme dark <-> light
    theme_res = client.put(
        "/api/v1/settings/theme",
        headers=auth_headers,
        json={"ui_theme": "light"},
    )
    assert theme_res.status_code == 200
    assert theme_res.json()["ui_theme"] == "light"

    # Per-symbol chart preferences roundtrip
    put_prefs = client.put(
        "/api/v1/settings/chart-prefs/XAUUSD",
        headers=auth_headers,
        json={
            "timeframe": "15m",
            "visible_from_utc": "2024-03-04T22:00:00Z",
            "visible_to_utc": "2024-03-05T22:00:00Z",
            "scale_mode": "log",
            "invert_scale": True,
        },
    )
    assert put_prefs.status_code == 200
    get_prefs = client.get("/api/v1/settings/chart-prefs/XAUUSD", headers=auth_headers)
    assert get_prefs.status_code == 200
    assert get_prefs.json()["timeframe"] == "15m"
    assert get_prefs.json()["scale_mode"] == "log"
    assert get_prefs.json()["invert_scale"] is True
