"""Property-style and adversarial tests enforcing server-side zero look-ahead."""

from __future__ import annotations

import asyncio
import random
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from app.candles import CandleCache, CandleService
from app.candles.alignment import can_resample, get_bucket_bounds
from app.candles.models import ColumnarCandles
from app.candles.planner import native_step_seconds
from app.candles.resampler import aggregate_bars_python
from app.core.anchors import DailyCandleAnchor
from app.core.config import Settings
from app.core.timeframes import Timeframe, format_iso_utc
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.instruments.registry import SqliteInstrumentRegistry
from app.main import create_app
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.base import BarCallback, DataProvider
from app.providers.file_provider import FileProvider
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)
from app.replay import ReplayManager, ReplayPositionRepository


def _seed_parquet_bars(
    *,
    store: DuckDBMarketStore,
    catalog: DataCatalogRepository,
    symbol: str,
    resolution: Timeframe,
    source_id: str,
    priority: int,
    bars: list[Bar],
) -> None:
    ordered = sorted(bars, key=lambda b: b.time_utc)
    by_ym: dict[tuple[int, int], list[Bar]] = {}
    for b in ordered:
        by_ym.setdefault((b.time_utc.year, b.time_utc.month), []).append(b)

    res_dir = store.resolution_dir(symbol, resolution)
    for (year, month), chunk in by_ym.items():
        part_dir = res_dir / f"year={year:04d}" / f"month={month:02d}"
        part_dir.mkdir(parents=True, exist_ok=True)
        tbl = pa.table(
            {
                "time_utc": [b.time_utc for b in chunk],
                "open": [b.open for b in chunk],
                "high": [b.high for b in chunk],
                "low": [b.low for b in chunk],
                "close": [b.close for b in chunk],
                "volume": [b.volume for b in chunk],
                "spread": [b.spread for b in chunk],
                "bid_open": [None] * len(chunk),
                "bid_high": [None] * len(chunk),
                "bid_low": [None] * len(chunk),
                "bid_close": [None] * len(chunk),
                "ask_open": [None] * len(chunk),
                "ask_high": [None] * len(chunk),
                "ask_low": [None] * len(chunk),
                "ask_close": [None] * len(chunk),
                "source_id": [source_id] * len(chunk),
                "is_active": [True] * len(chunk),
            },
            schema=PARQUET_ARROW_SCHEMA,
        )
        pq.write_table(tbl, part_dir / f"part-{source_id}.parquet", compression="zstd")

    catalog.insert_source(
        source_id=source_id,
        name=source_id,
        file_path=f"/synthetic/{source_id}.csv",
        file_hash=f"hash-{source_id}",
        imported_at=format_iso_utc(datetime(2026, 1, 1, tzinfo=UTC)),
        importer_version="1.0.0",
        original_timezone="UTC",
        priority=priority,
        row_count=len(ordered),
        status="completed",
    )
    catalog.insert_segment(
        segment_id=f"seg-{source_id}",
        symbol=symbol,
        native_resolution=resolution,
        start_utc=ordered[0].time_utc,
        end_utc=ordered[-1].time_utc,
        row_count=len(ordered),
        source_id=source_id,
        quality_breakdown=QualityBreakdown(
            integrity_score=35.0,
            completeness_score=30.0,
            consistency_score=20.0,
            richness_score=15.0,
            total_score=100.0,
            deductions=[],
        ),
        has_spread=True,
        spread_from_utc=ordered[0].time_utc,
        has_volume=True,
        is_active=True,
    )


def _brute_force_oracle(
    *,
    bars_with_res: list[tuple[Bar, Timeframe]],
    target: Timeframe,
    anchor: DailyCandleAnchor,
    as_of_utc: datetime,
    from_utc: datetime | None = None,
    to_utc: datetime | None = None,
    limit: int = 2000,
) -> list[dict[str, Any]]:
    """Naive oracle: drop every native bar closing after `as_of_utc`, then resample."""
    revealed: list[tuple[Bar, Timeframe]] = []
    for bar, res in bars_with_res:
        step = timedelta(seconds=native_step_seconds(res))
        if bar.time_utc + step <= as_of_utc and can_resample(res, target):
            revealed.append((bar, res))
    if not revealed:
        return []
    revealed.sort(key=lambda x: x[0].time_utc)
    avail_start = revealed[0][0].time_utc
    last_b, last_r = revealed[-1]
    avail_end_excl = last_b.time_utc + timedelta(seconds=native_step_seconds(last_r))
    candles = aggregate_bars_python(
        bars_with_resolution=revealed,
        target_timeframe=target,
        anchor=anchor,
        avail_start=avail_start,
        avail_end_excl=avail_end_excl,
    )
    filtered = [
        c
        for c in candles
        if (from_utc is None or c.time_utc >= from_utc)
        and (to_utc is None or c.time_utc <= to_utc)
    ]
    selected = filtered[-limit:] if from_utc is None else filtered[:limit]
    out: list[dict[str, Any]] = []
    for c in selected:
        _, b_close = get_bucket_bounds(c.time_utc, target, anchor)
        out.append(
            {
                "time": int(c.time_utc.timestamp()),
                "open": c.open,
                "high": c.high,
                "low": c.low,
                "close": c.close,
                "volume": c.volume,
                "spread": c.spread,
                "spread_max": c.spread_max,
                "partial": c.partial,
                "anchor_mismatch": c.anchor_mismatch,
                "forming": b_close > as_of_utc,
                "native_resolution": c.native_resolution.value,
            }
        )
    return out


def _columnar_to_rows(col: ColumnarCandles) -> list[dict[str, Any]]:
    return [
        {
            "time": col.time[i],
            "open": col.open[i],
            "high": col.high[i],
            "low": col.low[i],
            "close": col.close[i],
            "volume": col.volume[i],
            "spread": col.spread[i],
            "spread_max": col.spread_max[i],
            "partial": col.partial[i],
            "anchor_mismatch": col.anchor_mismatch[i],
            "forming": col.forming[i],
            "native_resolution": col.native_resolution[i],
        }
        for i in range(col.count)
    ]


def _assert_rows_equal(actual: list[dict[str, Any]], expected: list[dict[str, Any]]) -> None:
    assert len(actual) == len(expected)
    for act, exp in zip(actual, expected, strict=True):
        assert act["time"] == exp["time"]
        assert act["open"] == pytest.approx(exp["open"])
        assert act["high"] == pytest.approx(exp["high"])
        assert act["low"] == pytest.approx(exp["low"])
        assert act["close"] == pytest.approx(exp["close"])
        assert act["volume"] == pytest.approx(exp["volume"])
        assert act["spread"] == pytest.approx(exp["spread"])
        assert act["spread_max"] == pytest.approx(exp["spread_max"])
        assert act["partial"] == exp["partial"]
        assert act["anchor_mismatch"] == exp["anchor_mismatch"]
        assert act["forming"] == exp["forming"]
        assert act["native_resolution"] == exp["native_resolution"]


def test_warm_cache_and_all_timeframes_match_brute_force_oracle(tmp_path: Path) -> None:
    async def scenario() -> None:
        settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
        paths = settings.resolve_paths()
        paths.ensure_exists()

        mgr = SQLiteConnectionManager(paths.sqlite_path)
        run_migrations(mgr)
        settings_repo = SettingsRepository(mgr)
        catalog = DataCatalogRepository(mgr)
        registry = SqliteInstrumentRegistry(mgr)
        registry.seed_presets()

        store = DuckDBMarketStore(paths.market_dir)
        provider = FileProvider(store, catalog=catalog)
        cache = CandleCache(paths.candle_cache_dir)
        service = CandleService(
            provider=provider,
            catalog=catalog,
            settings_repo=settings_repo,
            registry=registry,
            cache=cache,
        )

        # Build 2.5 days of 1m spanning leap-month rollover (2024-02-29 .. 2024-03-02 12:00)
        # followed by 12h of native 5m only (2024-03-02 12:00 .. 2024-03-03 00:00).
        start_1m = datetime(2024, 2, 29, 0, 0, tzinfo=UTC)
        bars_1m: list[Bar] = []
        for idx in range(60 * 60):
            t = start_1m + timedelta(minutes=idx)
            # Deterministic non-trivial price spikes so any leaked future bar shows in high/low!
            base = 2000.0 + (idx % 97) * 0.5 + (50.0 if idx % 17 == 0 else 0.0)
            bars_1m.append(
                Bar(
                    time_utc=t,
                    open=base,
                    high=base + 2.5 + (idx % 13),
                    low=base - 1.5 - (idx % 7),
                    close=base + 0.3,
                    volume=float(10 + (idx % 19)),
                    spread=float(15 + (idx % 5)),
                )
            )

        start_5m = start_1m + timedelta(hours=60)
        bars_5m: list[Bar] = []
        for idx in range(12 * 12):
            t = start_5m + timedelta(minutes=5 * idx)
            base = 2200.0 + (idx % 53) * 0.75
            bars_5m.append(
                Bar(
                    time_utc=t,
                    open=base,
                    high=base + 4.0,
                    low=base - 2.0,
                    close=base + 0.5,
                    volume=float(25 + (idx % 11)),
                    spread=float(20 + (idx % 4)),
                )
            )

        _seed_parquet_bars(
            store=store,
            catalog=catalog,
            symbol="XAUUSD",
            resolution=Timeframe.M1,
            source_id="src-1m",
            priority=200,
            bars=bars_1m,
        )
        _seed_parquet_bars(
            store=store,
            catalog=catalog,
            symbol="XAUUSD",
            resolution=Timeframe.M5,
            source_id="src-5m",
            priority=150,
            bars=bars_5m,
        )
        all_bars_with_res = [(b, Timeframe.M1) for b in bars_1m] + [
            (b, Timeframe.M5) for b in bars_5m
        ]

        # Pre-warm Parquet cache across tested anchors BEFORE any replay query!
        anchors = [
            DailyCandleAnchor(tz="America/New_York", time="17:00"),
            DailyCandleAnchor(tz="UTC", time="00:00"),
            DailyCandleAnchor(tz="Asia/Kolkata", time="00:00"),
            DailyCandleAnchor(tz="Asia/Tokyo", time="09:00"),
        ]
        tested_tfs = (
            Timeframe.M1,
            Timeframe.M5,
            Timeframe.H1,
            Timeframe.D1,
            Timeframe.W1,
            Timeframe.MN1,
        )
        for anchor in anchors[:2]:
            for tf in tested_tfs:
                await service.get_candles(
                    symbol="XAUUSD",
                    timeframe=tf,
                    anchor_override=anchor,
                )

        # Property check over seeded random replay timestamps (including boundary transitions)
        rng = random.Random(20261130)
        cursor_samples = [
            datetime(2024, 2, 29, 0, 1, tzinfo=UTC),
            datetime(2024, 2, 29, 23, 59, tzinfo=UTC),
            datetime(2024, 3, 1, 13, 27, tzinfo=UTC),
            datetime(2024, 3, 2, 12, 0, tzinfo=UTC),  # exact 1m -> 5m seam
            datetime(2024, 3, 2, 14, 15, tzinfo=UTC),  # in 5m segment
        ]
        for _ in range(2):
            offset_min = rng.randint(2, (71 * 60))
            cursor_samples.append(start_1m + timedelta(minutes=offset_min))

        for anchor in anchors[:2]:
            for as_of in cursor_samples:
                for tf in tested_tfs:
                    actual_trail = await service.get_candles(
                        symbol="XAUUSD",
                        timeframe=tf,
                        to_utc=datetime(2024, 4, 1, tzinfo=UTC),
                        from_utc=datetime(2024, 2, 29, 0, 0, tzinfo=UTC),
                        anchor_override=anchor,
                        as_of_utc=as_of,
                        limit=5000,
                    )
                    expected = _brute_force_oracle(
                        bars_with_res=all_bars_with_res,
                        target=tf,
                        anchor=anchor,
                        as_of_utc=as_of,
                        from_utc=datetime(2024, 2, 29, 0, 0, tzinfo=UTC),
                        to_utc=datetime(2024, 4, 1, tzinfo=UTC),
                        limit=5000,
                    )
                    _assert_rows_equal(_columnar_to_rows(actual_trail), expected)

        # Test trailing default window & mid-replay anchor switches across all 4 anchors
        test_as_of = datetime(2024, 3, 1, 16, 42, tzinfo=UTC)
        for anchor in anchors:
            for tf in (Timeframe.H4, Timeframe.D1, Timeframe.MN1):
                await service.get_candles(symbol="XAUUSD", timeframe=tf, anchor_override=anchor)
                col = await service.get_candles(
                    symbol="XAUUSD",
                    timeframe=tf,
                    anchor_override=anchor,
                    as_of_utc=test_as_of,
                    limit=20,
                )
                exp = _brute_force_oracle(
                    bars_with_res=all_bars_with_res,
                    target=tf,
                    anchor=anchor,
                    as_of_utc=test_as_of,
                    limit=20,
                )
                _assert_rows_equal(_columnar_to_rows(col), exp)

    asyncio.run(scenario())


def test_forming_candle_never_pollutes_parquet_cache_and_finalizes_cleanly(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
        paths = settings.resolve_paths()
        paths.ensure_exists()

        mgr = SQLiteConnectionManager(paths.sqlite_path)
        run_migrations(mgr)
        settings_repo = SettingsRepository(mgr)
        catalog = DataCatalogRepository(mgr)
        registry = SqliteInstrumentRegistry(mgr)
        registry.seed_presets()
        store = DuckDBMarketStore(paths.market_dir)
        provider = FileProvider(store, catalog=catalog)
        cache = CandleCache(paths.candle_cache_dir)
        service = CandleService(
            provider=provider,
            catalog=catalog,
            settings_repo=settings_repo,
            registry=registry,
            cache=cache,
        )

        # Hour 12:00..12:59 with huge 500-point spike strictly in minute 12:59
        start = datetime(2025, 4, 2, 11, 0, tzinfo=UTC)
        bars: list[Bar] = []
        for i in range(120):
            t = start + timedelta(minutes=i)
            is_last_min_of_12 = t == datetime(2025, 4, 2, 12, 59, tzinfo=UTC)
            bars.append(
                Bar(
                    time_utc=t,
                    open=2000.0,
                    high=2500.0 if is_last_min_of_12 else 2002.0,
                    low=1998.0,
                    close=2490.0 if is_last_min_of_12 else 2001.0,
                    volume=10.0,
                    spread=12.0,
                )
            )
        _seed_parquet_bars(
            store=store,
            catalog=catalog,
            symbol="XAUUSD",
            resolution=Timeframe.M1,
            source_id="src-spike",
            priority=200,
            bars=bars,
        )

        # Query BEFORE 12:59 spike (as_of = 12:59:00Z -> 12:58 closed, 12:59 NOT revealed)
        mid = await service.get_candles(
            symbol="XAUUSD",
            timeframe=Timeframe.H1,
            as_of_utc=datetime(2025, 4, 2, 12, 59, tzinfo=UTC),
        )
        assert mid.count == 2
        assert mid.forming == [False, True]
        assert mid.high[1] == 2002.0
        assert mid.close[1] == 2001.0

        # Query AFTER 12:59 closed (as_of = 13:00:00Z -> 12:00 H1 bucket CLOSED)
        closed = await service.get_candles(
            symbol="XAUUSD",
            timeframe=Timeframe.H1,
            as_of_utc=datetime(2025, 4, 2, 13, 0, tzinfo=UTC),
        )
        assert closed.count == 2
        assert closed.forming == [False, False]
        assert closed.high[1] == 2500.0
        assert closed.close[1] == 2490.0

        # Query live full history (after forming calls) -> Parquet cache completely unpolluted
        full = await service.get_candles(symbol="XAUUSD", timeframe=Timeframe.H1)
        assert full.count == 2
        assert full.forming == [False, False]
        assert full.high[1] == 2500.0

    asyncio.run(scenario())


def test_http_chart_endpoints_enforce_replay_id_and_hide_future_metadata(
    tmp_path: Path,
) -> None:
    app_data = tmp_path / "app_data"
    settings = Settings(data_dir=app_data, dev_mode=False)
    app = create_app(settings)

    with TestClient(app) as client:
        store: DuckDBMarketStore = client.app.state.duckdb  # type: ignore[attr-defined]
        catalog: DataCatalogRepository = client.app.state.catalog_repo  # type: ignore[attr-defined]
        provider: DataProvider = client.app.state.file_provider  # type: ignore[attr-defined]

        # 2 hours of 1m (2023-06-15 10:00..11:59), then future 5m segment on 2026-11-13
        start_1m = datetime(2023, 6, 15, 10, 0, tzinfo=UTC)
        bars_1m = [
            Bar(
                time_utc=start_1m + timedelta(minutes=i),
                open=1950.0 + i * 0.1,
                high=1951.0 + i * 0.1,
                low=1949.0 + i * 0.1,
                close=1950.5 + i * 0.1,
                volume=10.0,
                spread=15.0,
            )
            for i in range(120)
        ]
        future_5m_start = datetime(2026, 11, 13, 22, 0, tzinfo=UTC)
        bars_5m = [
            Bar(
                time_utc=future_5m_start + timedelta(minutes=5 * i),
                open=2600.0 + i,
                high=2602.0 + i,
                low=2599.0 + i,
                close=2601.0 + i,
                volume=50.0,
                spread=20.0,
            )
            for i in range(24)
        ]
        _seed_parquet_bars(
            store=store,
            catalog=catalog,
            symbol="XAUUSD",
            resolution=Timeframe.M1,
            source_id="hist-1m",
            priority=200,
            bars=bars_1m,
        )
        _seed_parquet_bars(
            store=store,
            catalog=catalog,
            symbol="XAUUSD",
            resolution=Timeframe.M5,
            source_id="future-5m",
            priority=150,
            bars=bars_5m,
        )

        # Attach ReplayManager in app.state (simulating Step 3 runtime) and start replay at 10:25Z
        pos_repo = ReplayPositionRepository(client.app.state.sqlite)  # type: ignore[attr-defined]
        replay_mgr = ReplayManager(provider, pos_repo)
        client.app.state.replay_manager = replay_mgr  # type: ignore[attr-defined]
        engine = asyncio.run(
            replay_mgr.start_session(
                "XAUUSD",
                start_utc=datetime(2023, 6, 15, 10, 24, tzinfo=UTC),
            )
        )
        replay_id = engine.snapshot().replay_id
        headers = {"X-Kandela-Token": settings.auth_token}

        # Direct API query passing future `as_of=2026-11-20` + `replay_id` stays clamped to 10:25Z
        res_candles = client.get(
            "/api/v1/chart/candles",
            params={
                "symbol": "XAUUSD",
                "timeframe": "1H",
                "replay_id": replay_id,
                "as_of": "2026-11-20T00:00:00Z",
            },
            headers=headers,
        )
        assert res_candles.status_code == 200
        body = res_candles.json()
        assert body["count"] == 1
        assert body["forming"] == [True]
        assert all(
            datetime.fromtimestamp(ts, tz=UTC) < datetime(2023, 6, 15, 10, 25, tzinfo=UTC)
            for ts in body["time"]
        )
        assert all("2026-" not in sp["end_utc"] for sp in body["native_resolution_by_range"])

        # Range endpoint hides 2026 segment completely
        res_range = client.get(
            "/api/v1/chart/range",
            params={"symbol": "XAUUSD", "replay_id": replay_id},
            headers=headers,
        )
        assert res_range.status_code == 200
        rng_body = res_range.json()
        assert rng_body["last_bar_utc"] == "2023-06-15T10:24:00Z"
        assert "5m" not in rng_body["available_resolutions"]

        # Coverage endpoint hides future 5m unavailable notice cleanly
        res_cov = client.get(
            "/api/v1/chart/coverage",
            params={"symbol": "XAUUSD", "replay_id": replay_id},
            headers=headers,
        )
        assert res_cov.status_code == 200
        m1_cov = next(item for item in res_cov.json()["timeframes"] if item["timeframe"] == "1m")
        assert m1_cov["status"] == "available"
        assert m1_cov["unavailable_ranges"] == []

        # Unknown replay_id -> 404, mismatched symbol -> 400
        res_missing = client.get(
            "/api/v1/chart/range",
            params={"symbol": "XAUUSD", "replay_id": "rpl_does_not_exist"},
            headers=headers,
        )
        assert res_missing.status_code == 404
        res_mismatch = client.get(
            "/api/v1/chart/range",
            params={"symbol": "EURUSD", "replay_id": replay_id},
            headers=headers,
        )
        assert res_mismatch.status_code == 400

        asyncio.run(replay_mgr.shutdown())


class UnusedProviderCheck(DataProvider):
    """Sanity stub confirming generic provider fallback path respects as_of_utc."""

    def __init__(self, bars: list[Bar]) -> None:
        self._bars = bars

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(supported_timeframes=list(Timeframe))

    async def get_symbols(self) -> list[str]:
        return ["EURUSD"]

    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
        *,
        resolution: Timeframe | None = None,
    ) -> list[Bar]:
        _ = (symbol, start_utc, end_utc, timeframe, resolution)
        # Deliberately return ALL bars including future bars to verify service filtering!
        return list(self._bars)

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        _ = symbol
        return (self._bars[0].time_utc, self._bars[-1].time_utc)

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        return [
            ResolutionCoverageSegment(
                segment_id="mem-eur",
                symbol=symbol,
                native_resolution=Timeframe.M1,
                start_utc=self._bars[0].time_utc,
                end_utc=self._bars[-1].time_utc,
                row_count=len(self._bars),
                source_id="mem",
                source_name="Mem",
                priority=100,
                quality_score=100.0,
                is_active=True,
            )
        ]

    async def subscribe_live(self, symbol: str, callback: BarCallback) -> None:
        _ = (symbol, callback)

    async def unsubscribe_live(self, symbol: str) -> None:
        _ = symbol


def test_generic_provider_fallback_enforces_as_of_even_if_provider_overreturns(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
        paths = settings.resolve_paths()
        paths.ensure_exists()
        mgr = SQLiteConnectionManager(paths.sqlite_path)
        run_migrations(mgr)
        registry = SqliteInstrumentRegistry(mgr)
        registry.seed_presets()

        start = datetime(2025, 1, 5, 10, 0, tzinfo=UTC)
        bars = [
            Bar(
                time_utc=start + timedelta(minutes=i),
                open=1.1 + i * 0.001,
                high=1.102 + i * 0.001,
                low=1.099 + i * 0.001,
                close=1.101 + i * 0.001,
                volume=5.0,
            )
            for i in range(60)
        ]
        provider = UnusedProviderCheck(bars)
        service = CandleService(
            provider=provider,
            catalog=DataCatalogRepository(mgr),
            settings_repo=SettingsRepository(mgr),
            registry=registry,
            cache=CandleCache(paths.candle_cache_dir),
        )
        col = await service.get_candles(
            symbol="EURUSD",
            timeframe=Timeframe.M15,
            as_of_utc=datetime(2025, 1, 5, 10, 10, tzinfo=UTC),
        )
        assert col.count == 1
        assert col.forming == [True]
        assert col.close[0] == pytest.approx(bars[9].close)

    asyncio.run(scenario())
