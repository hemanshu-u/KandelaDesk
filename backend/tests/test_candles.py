"""Headless Candle Engine tests: parity vs reference, DST anchors, honesty, flags, cache."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app.candles import (
    ALL_CHART_TIMEFRAMES,
    Candle,
    CandleCache,
    CandleService,
)
from app.candles.resampler import read_columnar_from_parquet_cache
from app.core.anchors import DAILY_ANCHOR_PRESETS, DailyCandleAnchor
from app.core.config import Settings
from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.base import BarCallback, DataProvider
from app.providers.file_provider import FileProvider
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)


def _reference_resample(
    bars: list[Bar],
    *,
    target: Timeframe,
    anchor: DailyCandleAnchor,
) -> list[dict[str, Any]]:
    """Straightforward pure-Python reference resampler independent of DuckDB."""
    from zoneinfo import ZoneInfo

    tz = ZoneInfo(anchor.tz)

    def day_start_utc(d: datetime) -> datetime:
        local = ensure_utc(d).astimezone(tz)
        anchor_today = datetime(
            local.year, local.month, local.day, anchor.hour, anchor.minute, tzinfo=tz
        ).astimezone(UTC)
        if ensure_utc(d) < anchor_today:
            prev_day = local.date() - timedelta(days=1)
            return datetime(
                prev_day.year, prev_day.month, prev_day.day, anchor.hour, anchor.minute, tzinfo=tz
            ).astimezone(UTC)
        return anchor_today

    def bucket_open(t: datetime) -> datetime:
        d_open = day_start_utc(t)
        if target == Timeframe.D1:
            return d_open
        local_td = d_open.astimezone(tz).date()
        if target == Timeframe.W1:
            back = (local_td.weekday() + 1) % 7 if anchor.hour >= 12 else local_td.weekday()
            ws = local_td - timedelta(days=back)
            return datetime(
                ws.year, ws.month, ws.day, anchor.hour, anchor.minute, tzinfo=tz
            ).astimezone(UTC)
        if target == Timeframe.MN1:
            return datetime(
                local_td.year, local_td.month, 1, anchor.hour, anchor.minute, tzinfo=tz
            ).astimezone(UTC)
        step = target.duration_seconds
        assert step is not None
        idx = int((t - d_open).total_seconds()) // step
        return d_open + timedelta(seconds=idx * step)

    buckets: dict[int, list[Bar]] = {}
    for b in sorted(bars, key=lambda x: x.time_utc):
        k = int(bucket_open(b.time_utc).timestamp())
        buckets.setdefault(k, []).append(b)

    out: list[dict[str, Any]] = []
    for k in sorted(buckets):
        grp = buckets[k]
        vols = [x.volume for x in grp if x.volume is not None]
        sprs = [x.spread for x in grp if x.spread is not None]
        out.append(
            {
                "time": k,
                "open": grp[0].open,
                "high": max(x.high for x in grp),
                "low": min(x.low for x in grp),
                "close": grp[-1].close,
                "volume": float(sum(vols)) if vols else None,
                "spread": sprs[-1] if sprs else None,
            }
        )
    return out


def _build_env(tmp_path: Path) -> tuple[
    DuckDBMarketStore,
    DataCatalogRepository,
    SettingsRepository,
    SqliteInstrumentRegistry,
    CandleCache,
    CandleService,
]:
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
    return store, catalog, settings_repo, registry, cache, service


def _seed_parquet_bars(
    *,
    store: DuckDBMarketStore,
    catalog: DataCatalogRepository,
    symbol: str,
    resolution: Timeframe,
    source_id: str,
    priority: int,
    bars: list[Bar],
    is_active: bool = True,
) -> None:
    if not bars:
        return
    ordered = sorted(bars, key=lambda b: b.time_utc)
    by_ym: dict[tuple[int, int], list[Bar]] = {}
    for b in ordered:
        by_ym.setdefault((b.time_utc.year, b.time_utc.month), []).append(b)

    res_dir = store.resolution_dir(symbol, resolution)
    for (year, month), chunk in by_ym.items():
        part_dir = res_dir / f"year={year:04d}" / f"month={month:02d}"
        part_dir.mkdir(parents=True, exist_ok=True)
        part_path = part_dir / f"part-{source_id}.parquet"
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
                "is_active": [is_active] * len(chunk),
            },
            schema=PARQUET_ARROW_SCHEMA,
        )
        pq.write_table(tbl, part_path, compression="zstd")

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
        has_spread=any(b.spread is not None for b in ordered),
        spread_from_utc=ordered[0].time_utc if any(b.spread is not None for b in ordered) else None,
        has_volume=any(b.volume is not None for b in ordered),
        is_active=is_active,
    )


def _generate_synthetic_1m_bars(
    start_utc: datetime,
    hours: int,
    *,
    with_volume: bool = True,
    with_spread: bool = True,
    skip_weekends: bool = True,
) -> list[Bar]:
    bars: list[Bar] = []
    price = 2000.0
    total_mins = hours * 60
    for idx in range(total_mins):
        t = start_utc + timedelta(minutes=idx)
        # Forex-style weekend closure: Friday 22:00 UTC .. Sunday 22:00 UTC
        if skip_weekends and (
            (t.weekday() == 4 and t.hour >= 22)
            or t.weekday() == 5
            or (t.weekday() == 6 and t.hour < 22)
        ):
            continue
        delta = ((idx % 17) - 8) * 0.1
        op = round(price, 2)
        cl = round(price + delta, 2)
        hi = round(max(op, cl) + 0.35, 2)
        lo = round(min(op, cl) - 0.25, 2)
        price = cl
        bars.append(
            Bar(
                time_utc=t,
                open=op,
                high=hi,
                low=lo,
                close=cl,
                volume=float((idx % 10) + 1) if with_volume else None,
                spread=float(12 + (idx % 5)) if with_spread else None,
                source_id="src-1m",
            )
        )
    return bars


def test_parity_against_reference_across_all_timeframes_and_null_volume(tmp_path: Path) -> None:
    store, catalog, settings_repo, _, _, service = _build_env(tmp_path)

    # 35 days across Jan-Feb 2024 with NY 17:00 anchor + weekends skipped
    start = datetime(2024, 1, 2, 22, 0, tzinfo=UTC)
    bars_vol = _generate_synthetic_1m_bars(start, hours=34 * 24, with_volume=True, with_spread=True)
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="XAUUSD",
        resolution=Timeframe.M1,
        source_id="src-xau-1m",
        priority=200,
        bars=bars_vol,
    )

    # Also seed EURUSD with NULL volume to prove volume stays NULL
    bars_null = _generate_synthetic_1m_bars(
        datetime(2024, 1, 8, 22, 0, tzinfo=UTC),
        hours=48,
        with_volume=False,
        with_spread=False,
    )
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="EURUSD",
        resolution=Timeframe.M1,
        source_id="src-eur-1m",
        priority=200,
        bars=bars_null,
    )

    anchor = DAILY_ANCHOR_PRESETS["NY 17:00"]
    settings_repo.set_daily_candle_anchor(anchor)

    for tf in ALL_CHART_TIMEFRAMES:
        ref = _reference_resample(bars_vol, target=tf, anchor=anchor)
        # Assemble entire series via cursor pagination (tests both `before` and `limit`)
        pages_time: list[int] = []
        pages_open: list[float] = []
        pages_high: list[float] = []
        pages_low: list[float] = []
        pages_close: list[float] = []
        pages_vol: list[float | None] = []
        pages_spr: list[float | None] = []
        cursor: datetime | None = None
        while True:
            chunk = asyncio.run(
                service.get_candles(
                    symbol="XAUUSD",
                    timeframe=tf,
                    before_utc=cursor,
                    limit=10_000,
                )
            )
            assert chunk.count == len(chunk.time)
            pages_time = chunk.time + pages_time
            pages_open = chunk.open + pages_open
            pages_high = chunk.high + pages_high
            pages_low = chunk.low + pages_low
            pages_close = chunk.close + pages_close
            pages_vol = chunk.volume + pages_vol
            pages_spr = chunk.spread + pages_spr
            if not chunk.has_more_left or chunk.count == 0:
                break
            cursor = datetime.fromtimestamp(chunk.time[0], tz=UTC)

        assert len(pages_time) == len(ref), f"Count mismatch for {tf.value}"
        assert pages_time == [r["time"] for r in ref]
        assert pages_open == pytest.approx([r["open"] for r in ref])
        assert pages_high == pytest.approx([r["high"] for r in ref])
        assert pages_low == pytest.approx([r["low"] for r in ref])
        assert pages_close == pytest.approx([r["close"] for r in ref])
        assert pages_vol == pytest.approx([r["volume"] for r in ref])
        assert pages_spr == pytest.approx([r["spread"] for r in ref])
        # Weekend closures must produce zero candles on Saturday
        intraday_tfs = (
            Timeframe.M1,
            Timeframe.M5,
            Timeframe.M15,
            Timeframe.M30,
            Timeframe.H1,
            Timeframe.H2,
            Timeframe.H4,
        )
        for ts in pages_time:
            dt_utc = datetime.fromtimestamp(ts, tz=UTC)
            if tf in intraday_tfs:
                assert dt_utc.weekday() != 5

    # Null volume must remain null rather than turning into 0
    eur_1h = asyncio.run(service.get_candles(symbol="EURUSD", timeframe=Timeframe.H1, limit=500))
    assert eur_1h.count > 0
    assert all(v is None for v in eur_1h.volume)
    assert all(s is None for s in eur_1h.spread)


def test_dst_transitions_ny_spring_23h_fall_25h_and_anchors(tmp_path: Path) -> None:
    store, catalog, _, _, _, service = _build_env(tmp_path)

    # Spring Forward 2024 in America/New_York: Sun Mar 10 02:00 EST -> 03:00 EDT
    # Continuous 1m bars across Fri Mar 08 .. Mon Mar 11 AND Fall Back Nov 01 .. Nov 05
    spring_bars = _generate_synthetic_1m_bars(
        datetime(2024, 3, 8, 22, 0, tzinfo=UTC),
        hours=72,
        skip_weekends=False,
    )
    fall_bars = _generate_synthetic_1m_bars(
        datetime(2024, 11, 1, 21, 0, tzinfo=UTC),
        hours=76,
        skip_weekends=False,
    )
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="BTCUSD",
        resolution=Timeframe.M1,
        source_id="src-btc-dst",
        priority=200,
        bars=spring_bars + fall_bars,
    )

    ny_anchor = DAILY_ANCHOR_PRESETS["NY 17:00"]
    daily = asyncio.run(
        service.get_candles(
            symbol="BTCUSD",
            timeframe=Timeframe.D1,
            anchor_override=ny_anchor,
            limit=20,
        )
    )
    times_iso = [datetime.fromtimestamp(t, tz=UTC).isoformat() for t in daily.time]
    # Spring transition daily candle opens Mar 09 22:00Z, next Mar 10 21:00Z -> 23h spacing!
    spring_open = int(datetime(2024, 3, 9, 22, 0, tzinfo=UTC).timestamp())
    spring_next = int(datetime(2024, 3, 10, 21, 0, tzinfo=UTC).timestamp())
    assert spring_open in daily.time, f"Missing spring anchor in {times_iso}"
    assert spring_next in daily.time, f"Missing spring-next anchor in {times_iso}"
    assert (spring_next - spring_open) == 23 * 3600

    # Fall transition daily candle opens Nov 02 21:00Z and next opens Nov 03 22:00Z -> 25h spacing!
    fall_open = int(datetime(2024, 11, 2, 21, 0, tzinfo=UTC).timestamp())
    fall_next = int(datetime(2024, 11, 3, 22, 0, tzinfo=UTC).timestamp())
    assert fall_open in daily.time
    assert fall_next in daily.time
    assert (fall_next - fall_open) == 25 * 3600

    # 4H clipped 3h tail on spring transition must flag partial=True
    h4 = asyncio.run(
        service.get_candles(
            symbol="BTCUSD",
            timeframe=Timeframe.H4,
            from_utc=datetime(2024, 3, 9, 22, 0, tzinfo=UTC),
            to_utc=datetime(2024, 3, 10, 21, 0, tzinfo=UTC),
            anchor_override=ny_anchor,
        )
    )
    tail_idx = h4.time.index(int(datetime(2024, 3, 10, 18, 0, tzinfo=UTC).timestamp()))
    assert h4.partial[tail_idx] is True

    # W1 opens Sunday 17:00 NY (Mar 03 22:00Z for Mar 8 week, Mar 10 21:00Z for next week)
    weekly = asyncio.run(
        service.get_candles(symbol="BTCUSD", timeframe=Timeframe.W1, anchor_override=ny_anchor)
    )
    assert int(datetime(2024, 3, 3, 22, 0, tzinfo=UTC).timestamp()) in weekly.time
    assert int(datetime(2024, 3, 10, 21, 0, tzinfo=UTC).timestamp()) in weekly.time

    # IST 00:00 anchor produces 18:30Z daily boundaries; UTC 00:00 produces 00:00Z
    ist_daily = asyncio.run(
        service.get_candles(
            symbol="BTCUSD",
            timeframe=Timeframe.D1,
            anchor_override=DAILY_ANCHOR_PRESETS["IST 00:00"],
        )
    )
    assert int(datetime(2024, 3, 8, 18, 30, tzinfo=UTC).timestamp()) in ist_daily.time
    custom_tokyo = DailyCandleAnchor(tz="Asia/Tokyo", time="09:00")
    tokyo_daily = asyncio.run(
        service.get_candles(symbol="BTCUSD", timeframe=Timeframe.D1, anchor_override=custom_tokyo)
    )
    assert int(datetime(2024, 3, 9, 0, 0, tzinfo=UTC).timestamp()) in tokyo_daily.time


def test_mixed_resolutions_honesty_partial_and_anchor_mismatch_flags(tmp_path: Path) -> None:
    store, catalog, settings_repo, _, _, service = _build_env(tmp_path)
    settings_repo.set_daily_candle_anchor(DAILY_ANCHOR_PRESETS["NY 17:00"])

    # Period A: Jan 08-10 native 1m; Period B: Jan 11-12 native 15m (final 1H has 2/4 -> partial)
    bars_1m = _generate_synthetic_1m_bars(
        datetime(2024, 1, 8, 22, 0, tzinfo=UTC), hours=48, skip_weekends=False
    )
    bars_15m = [
        Bar(
            time_utc=datetime(2024, 1, 10, 22, 0, tzinfo=UTC) + timedelta(minutes=15 * i),
            open=2050.0 + i,
            high=2051.0 + i,
            low=2049.0 + i,
            close=2050.5 + i,
            volume=10.0,
            spread=20.0,
        )
        # 24h (96 bars) + 2 bars of next hour = 98 bars -> last 1H has 2/4 bars -> partial!
        for i in range(98)
    ]
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="XAUUSD",
        resolution=Timeframe.M1,
        source_id="src-1m-a",
        priority=200,
        bars=bars_1m,
    )
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="XAUUSD",
        resolution=Timeframe.M15,
        source_id="src-15m-b",
        priority=150,
        bars=bars_15m,
    )

    # 1m coverage must honestly expose Jan 10-12 as unavailable (finest=15m)
    cov = asyncio.run(service.get_coverage("XAUUSD"))
    cov_by_tf = {c.timeframe: c for c in cov}
    assert cov_by_tf[Timeframe.M1].status == "partial"
    unavail_1m = cov_by_tf[Timeframe.M1].unavailable_ranges
    assert len(unavail_1m) == 1
    assert unavail_1m[0].finest_available_resolution == Timeframe.M15
    assert cov_by_tf[Timeframe.M15].status == "available"
    assert cov_by_tf[Timeframe.H1].status == "available"

    # 1m candles never include any fabricated bars in Period B
    c_1m = asyncio.run(service.get_candles(symbol="XAUUSD", timeframe=Timeframe.M1, limit=5000))
    assert c_1m.count == len(bars_1m)
    assert len(c_1m.unavailable_ranges) == 1

    # 1H candles combine both resolutions; final 1H (2 of 4 15m bars) is flagged partial=True
    c_1h = asyncio.run(service.get_candles(symbol="XAUUSD", timeframe=Timeframe.H1, limit=5000))
    assert c_1h.partial[-1] is True
    assert c_1h.native_resolution[-1] == "15m"
    assert c_1h.native_resolution[0] == "1m"
    assert len(c_1h.time) == len(set(c_1h.time))

    # Native 1D anchored at UTC 00:00 ONLY -> anchor_mismatch under NY 17:00, clean under UTC 00:00
    d1_only_bars = [
        Bar(
            time_utc=datetime(2024, 5, d, 0, 0, tzinfo=UTC),
            open=1.10,
            high=1.12,
            low=1.09,
            close=1.11,
            volume=100.0,
        )
        for d in range(1, 6)
    ]
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="GBPUSD",
        resolution=Timeframe.D1,
        source_id="src-gbp-d1",
        priority=80,
        bars=d1_only_bars,
    )
    gbp_ny = asyncio.run(service.get_candles(symbol="GBPUSD", timeframe=Timeframe.D1))
    assert gbp_ny.count == 5
    assert all(gbp_ny.anchor_mismatch)

    gbp_utc = asyncio.run(
        service.get_candles(
            symbol="GBPUSD",
            timeframe=Timeframe.D1,
            anchor_override=DAILY_ANCHOR_PRESETS["UTC 00:00"],
        )
    )
    assert all(not flag for flag in gbp_utc.anchor_mismatch)


def test_parquet_cache_hit_and_invalidation_on_version_and_anchor(tmp_path: Path) -> None:
    store, catalog, settings_repo, _, cache, service = _build_env(tmp_path)

    bars = _generate_synthetic_1m_bars(
        datetime(2024, 2, 1, 0, 0, tzinfo=UTC), hours=30, skip_weekends=False
    )
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="USDJPY",
        resolution=Timeframe.M1,
        source_id="src-jpy-1",
        priority=200,
        bars=bars,
    )

    anchor_ny = DAILY_ANCHOR_PRESETS["NY 17:00"]
    settings_repo.set_daily_candle_anchor(anchor_ny)
    first = asyncio.run(service.get_candles(symbol="USDJPY", timeframe=Timeframe.H1, limit=100))
    cache_file = cache.cache_path("USDJPY", Timeframe.H1, anchor_ny, 1)
    assert cache_file.exists()
    mtime_1 = cache_file.stat().st_mtime_ns

    # Second read uses cache hit (mtime unchanged)
    second = asyncio.run(service.get_candles(symbol="USDJPY", timeframe=Timeframe.H1, limit=100))
    assert second.time == first.time
    assert cache_file.stat().st_mtime_ns == mtime_1

    # Bump data version -> next query produces v2 cache and cleans stale v1
    new_ver = catalog.bump_symbol_data_version("USDJPY")
    assert new_ver == 2
    third = asyncio.run(service.get_candles(symbol="USDJPY", timeframe=Timeframe.H1, limit=100))
    assert third.data_version == 2
    v2_file = cache.cache_path("USDJPY", Timeframe.H1, anchor_ny, 2)
    assert v2_file.exists()
    assert not cache_file.exists()

    # Switching anchor invalidates stale anchor caches for D/W/M and anchor-aligned TFs
    new_anchor = DAILY_ANCHOR_PRESETS["UTC 00:00"]
    settings_repo.set_daily_candle_anchor(new_anchor)
    service.invalidate_for_anchor_change(new_anchor)
    assert not v2_file.exists()
    fourth = asyncio.run(service.get_candles(symbol="USDJPY", timeframe=Timeframe.H1, limit=100))
    assert fourth.anchor == new_anchor


class _FakeMemoryDataProvider(DataProvider):
    """Non-file DataProvider exercising generic DataProvider path through CandleService."""

    def __init__(self, symbol: str, bars: list[Bar]) -> None:
        self._symbol = symbol
        self._bars = sorted(bars, key=lambda b: b.time_utc)

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            supports_live=True,
            supports_ticks=False,
            supports_spread=True,
            supported_timeframes=[Timeframe.M15, Timeframe.H1],
        )

    async def get_symbols(self) -> list[str]:
        return [self._symbol]

    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
        *,
        resolution: Timeframe | None = None,
    ) -> list[Bar]:
        if symbol != self._symbol:
            return []
        return [b for b in self._bars if start_utc <= b.time_utc <= end_utc]

    async def get_range(
        self,
        symbol: str,
    ) -> tuple[datetime, datetime] | None:
        if symbol != self._symbol or not self._bars:
            return None
        return self._bars[0].time_utc, self._bars[-1].time_utc

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        if symbol != self._symbol or not self._bars:
            return []
        return [
            ResolutionCoverageSegment(
                segment_id="mem-seg-1",
                symbol=symbol,
                native_resolution=Timeframe.M15,
                start_utc=self._bars[0].time_utc,
                end_utc=self._bars[-1].time_utc,
                row_count=len(self._bars),
                source_id="mem-src",
                source_name="Simulated Live Provider",
                priority=100,
                quality_score=100.0,
                has_spread=True,
                has_volume=True,
                is_active=True,
            )
        ]

    async def subscribe_live(self, symbol: str, callback: BarCallback) -> None:
        return None

    async def unsubscribe_live(self, symbol: str) -> None:
        return None


def test_candle_service_works_unchanged_with_generic_data_provider(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "generic_data", dev_mode=False)
    paths = settings.resolve_paths()
    paths.ensure_exists()
    mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(mgr)
    settings_repo = SettingsRepository(mgr)
    catalog = DataCatalogRepository(mgr)
    registry = SqliteInstrumentRegistry(mgr)
    registry.seed_presets()
    cache = CandleCache(paths.candle_cache_dir)

    m15_bars = [
        Bar(
            time_utc=datetime(2025, 1, 6, 0, 0, tzinfo=UTC) + timedelta(minutes=15 * i),
            open=1.05 + i * 0.001,
            high=1.06 + i * 0.001,
            low=1.04 + i * 0.001,
            close=1.055 + i * 0.001,
            volume=5.0,
            spread=10.0,
        )
        for i in range(16)
    ]
    fake_provider = _FakeMemoryDataProvider("EURUSD", m15_bars)
    service = CandleService(
        provider=fake_provider,
        catalog=catalog,
        settings_repo=settings_repo,
        registry=registry,
        cache=cache,
    )

    h1 = asyncio.run(service.get_candles(symbol="EURUSD", timeframe=Timeframe.H1, limit=100))
    assert h1.count == 4
    assert h1.native_resolution == ["15m", "15m", "15m", "15m"]
    assert all(not p for p in h1.partial)
    rng = asyncio.run(service.get_range("EURUSD"))
    assert rng.first_bar_utc == m15_bars[0].time_utc
    assert rng.last_bar_utc == m15_bars[-1].time_utc
    _ = Candle  # Verify public model re-export


def test_constant_phase_ist_anchor_and_sorted_row_group_reader(tmp_path: Path) -> None:
    store, catalog, settings_repo, _, _, service = _build_env(tmp_path)
    bars = _generate_synthetic_1m_bars(
        datetime(2024, 1, 2, 0, 0, tzinfo=UTC),
        hours=24 * 8,
        skip_weekends=True,
    )
    _seed_parquet_bars(
        store=store,
        catalog=catalog,
        symbol="XAUUSD",
        resolution=Timeframe.M1,
        source_id="src-ist-test",
        priority=200,
        bars=bars,
    )

    ist_anchor = DAILY_ANCHOR_PRESETS["IST 00:00"]
    settings_repo.set_daily_candle_anchor(ist_anchor)

    for tf in ALL_CHART_TIMEFRAMES:
        ref = _reference_resample(bars, target=tf, anchor=ist_anchor)
        got = asyncio.run(service.get_candles(symbol="XAUUSD", timeframe=tf, limit=10_000))
        assert got.time == [r["time"] for r in ref], f"Time mismatch on {tf.value} IST 00:00"
        assert got.open == pytest.approx([r["open"] for r in ref])
        assert got.high == pytest.approx([r["high"] for r in ref])
        assert got.low == pytest.approx([r["low"] for r in ref])
        assert got.close == pytest.approx([r["close"] for r in ref])
        assert got.volume == pytest.approx([r["volume"] for r in ref])
        assert got.spread == pytest.approx([r["spread"] for r in ref])

    # Exercise PyArrow multi-row-group window/cursor slicing directly
    start_dt = datetime(2024, 1, 1, 0, 0, tzinfo=UTC)
    times = [start_dt + timedelta(minutes=i) for i in range(320)]
    pq_path = tmp_path / "multi_rg.parquet"
    tbl = pa.table(
        {
            "time_utc": pa.array(times, type=pa.timestamp("us", tz="UTC")),
            "open": pa.array([float(i) for i in range(320)], type=pa.float64()),
            "high": pa.array([float(i + 1) for i in range(320)], type=pa.float64()),
            "low": pa.array([float(i - 1) for i in range(320)], type=pa.float64()),
            "close": pa.array([float(i + 0.5) for i in range(320)], type=pa.float64()),
            "volume": pa.array([1.0] * 320, type=pa.float64()),
            "spread": pa.array([None] * 320, type=pa.float64()),
            "spread_max": pa.array([None] * 320, type=pa.float64()),
            "partial": pa.array([False] * 320, type=pa.bool_()),
            "anchor_mismatch": pa.array([False] * 320, type=pa.bool_()),
            "native_resolution": pa.array(["1m"] * 320, type=pa.string()),
        }
    )
    pq.write_table(tbl, pq_path, row_group_size=100, compression="snappy")

    # Straddle row groups 0..2 with before_utc + from_utc
    window = read_columnar_from_parquet_cache(
        cache_path=pq_path,
        symbol="XAUUSD",
        timeframe=Timeframe.M1,
        anchor=ist_anchor,
        data_version=1,
        spans=[],
        unavailable_ranges=[],
        from_utc=times[50],
        before_utc=times[220],
        limit=100,
    )
    assert window.count == 100
    assert window.has_more_left is True
    assert window.time[0] == int(times[120].timestamp())
    assert window.time[-1] == int(times[219].timestamp())

    # Forward range starting at global min -> has_more_left is False
    fwd_start = read_columnar_from_parquet_cache(
        cache_path=pq_path,
        symbol="XAUUSD",
        timeframe=Timeframe.M1,
        anchor=ist_anchor,
        data_version=1,
        spans=[],
        unavailable_ranges=[],
        from_utc=times[0],
        to_utc=times[149],
        limit=500,
    )
    assert fwd_start.count == 150
    assert fwd_start.has_more_left is False

    # Forward range starting after global min -> has_more_left is True
    fwd_mid = read_columnar_from_parquet_cache(
        cache_path=pq_path,
        symbol="XAUUSD",
        timeframe=Timeframe.M1,
        anchor=ist_anchor,
        data_version=1,
        spans=[],
        unavailable_ranges=[],
        from_utc=times[10],
        to_utc=times[120],
        limit=50,
    )
    assert fwd_mid.count == 50
    assert fwd_mid.has_more_left is True
    assert fwd_mid.time[-1] == int(times[59].timestamp())
