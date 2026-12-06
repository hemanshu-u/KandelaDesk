"""DuckDB Parquet market layout tests and DataProvider contract tests."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app.core.errors import BadRequestError, UnsupportedOperationError
from app.core.timeframes import Timeframe
from app.market.duckdb_store import DuckDBMarketStore
from app.providers import DataProvider, FileProvider


def _write_sample_parquet(market_dir: Path, symbol: str = "TESTUSD") -> Path:
    target_dir = (
        market_dir / symbol / "timeframe_base=1m" / "year=2026" / "month=01"
    )
    target_dir.mkdir(parents=True, exist_ok=True)
    parquet_path = target_dir / "part-000.parquet"

    t0 = datetime(2026, 1, 5, 10, 0, tzinfo=UTC)
    table = pa.table(
        {
            "time_utc": pa.array(
                [t0 + timedelta(minutes=i) for i in range(3)],
                type=pa.timestamp("us", tz="UTC"),
            ),
            "open": pa.array([100.0, 101.0, 102.0], type=pa.float64()),
            "high": pa.array([101.5, 102.5, 103.0], type=pa.float64()),
            "low": pa.array([99.5, 100.5, 101.5], type=pa.float64()),
            "close": pa.array([101.0, 102.0, 102.5], type=pa.float64()),
            "volume": pa.array([10.0, 20.0, 15.0], type=pa.float64()),
            "spread": pa.array([0.2, None, 0.3], type=pa.float64()),
            "source": pa.array(["test", "test", "test"], type=pa.string()),
        }
    )
    pq.write_table(table, parquet_path)
    return parquet_path


def test_duckdb_reads_generated_parquet_layout(tmp_path: Path) -> None:
    market_dir = tmp_path / "market"
    _write_sample_parquet(market_dir, "EURUSD")

    store = DuckDBMarketStore(market_dir)
    assert store.health_check() is True

    rows = store.query_parquet_glob(
        store.symbol_1m_glob("EURUSD"),
        columns="time_utc, open, close, spread, source",
        order_by="time_utc ASC",
    )
    assert len(rows) == 3
    assert rows[0]["open"] == 100.0
    assert rows[1]["spread"] is None
    assert rows[2]["source"] == "test"


async def assert_provider_contract_empty(provider: DataProvider) -> None:
    """Reusable contract assertions for an empty DataProvider."""
    caps = provider.capabilities()
    assert isinstance(caps.supports_live, bool)
    assert isinstance(caps.supports_ticks, bool)
    assert isinstance(caps.supports_spread, bool)
    assert Timeframe.M1 in caps.supported_timeframes

    symbols = await provider.get_symbols()
    assert symbols == []

    start = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
    end = datetime(2026, 1, 2, 0, 0, tzinfo=UTC)
    assert await provider.get_history("MISSING", start, end) == []
    assert await provider.get_range("MISSING") is None
    assert await provider.get_resolution_coverage("MISSING") == []


async def assert_provider_contract_populated(
    provider: DataProvider,
    symbol: str,
) -> None:
    """Reusable contract assertions for a DataProvider containing 1m data."""
    symbols = await provider.get_symbols()
    assert symbol in symbols

    bounds = await provider.get_range(symbol)
    assert bounds is not None
    first_utc, last_utc = bounds
    assert first_utc.tzinfo == UTC
    assert last_utc.tzinfo == UTC
    assert first_utc <= last_utc

    bars = await provider.get_history(symbol, first_utc, last_utc, Timeframe.M1)
    assert len(bars) >= 1
    for i, bar in enumerate(bars):
        assert bar.time_utc.tzinfo == UTC
        assert first_utc <= bar.time_utc <= last_utc
        if i > 0:
            assert bars[i - 1].time_utc <= bar.time_utc

    coverage = await provider.get_resolution_coverage(symbol)
    assert len(coverage) >= 1

    # Reversed range must fail clearly
    with pytest.raises(BadRequestError):
        await provider.get_history(symbol, last_utc + timedelta(minutes=1), first_utc)


def _write_native_5m_parquet(market_dir: Path, symbol: str = "TESTUSD") -> Path:
    target_dir = (
        market_dir / symbol / "resolution=5m" / "year=2026" / "month=02"
    )
    target_dir.mkdir(parents=True, exist_ok=True)
    parquet_path = target_dir / "part-src1.parquet"

    t0 = datetime(2026, 2, 1, 0, 0, tzinfo=UTC)
    table = pa.table(
        {
            "time_utc": pa.array(
                [t0 + timedelta(minutes=5 * i) for i in range(2)],
                type=pa.timestamp("us", tz="UTC"),
            ),
            "open": pa.array([200.0, 201.0], type=pa.float64()),
            "high": pa.array([202.0, 203.0], type=pa.float64()),
            "low": pa.array([199.0, 200.5], type=pa.float64()),
            "close": pa.array([201.0, 202.5], type=pa.float64()),
            "volume": pa.array([50.0, 60.0], type=pa.float64()),
            "spread": pa.array([0.4, 0.5], type=pa.float64()),
            "source_id": pa.array(["src1", "src1"], type=pa.string()),
            "is_active": pa.array([True, False], type=pa.bool_()),
        }
    )
    pq.write_table(table, parquet_path)
    return parquet_path


def test_file_provider_contract_empty_and_populated(tmp_path: Path) -> None:
    async def _run() -> None:
        market_dir = tmp_path / "market"
        market_dir.mkdir(parents=True, exist_ok=True)
        provider = FileProvider(DuckDBMarketStore(market_dir))

        await assert_provider_contract_empty(provider)

        _write_sample_parquet(market_dir, "TESTUSD")
        await assert_provider_contract_populated(provider, "TESTUSD")

        # Coarser resolution with no files returns empty without fabricating or resampling
        empty_h1 = await provider.get_history(
            "TESTUSD",
            datetime(2026, 1, 5, 0, 0, tzinfo=UTC),
            datetime(2026, 1, 6, 0, 0, tzinfo=UTC),
            resolution=Timeframe.H1,
        )
        assert empty_h1 == []

        # Native 5m file served cleanly and filters out inactive overlap rows
        _write_native_5m_parquet(market_dir, "TESTUSD")
        bars_5m = await provider.get_history(
            "TESTUSD",
            datetime(2026, 2, 1, 0, 0, tzinfo=UTC),
            datetime(2026, 2, 1, 1, 0, tzinfo=UTC),
            resolution=Timeframe.M5,
        )
        assert len(bars_5m) == 1
        assert bars_5m[0].open == 200.0
        assert bars_5m[0].source_id == "src1"

        cov = await provider.get_resolution_coverage("TESTUSD")
        assert {seg.native_resolution for seg in cov} == {Timeframe.M1, Timeframe.M5}

        # Unsupported live subscription
        with pytest.raises(UnsupportedOperationError):
            await provider.subscribe_live("TESTUSD", lambda _bar: None)

    asyncio.run(_run())


def test_duckdb_store_isolates_cursors_and_utc_timezone_across_reuses(tmp_path: Path) -> None:
    store = DuckDBMarketStore(tmp_path / "market")
    try:
        # Leave an unfinished result stream via fetchone() without draining EOF
        with store.connect() as conn1:
            row = conn1.execute("SELECT MIN(1)").fetchone()
            assert row == (1,)

        # Subsequent sql().to_arrow_table(), UTC timezone check, and nested connect() stay clean
        with store.connect() as conn2:
            tz_rows = conn2.execute("SELECT current_setting('TimeZone')").fetchall()
            assert tz_rows == [("UTC",)]
            tbl = conn2.sql("SELECT 42 AS val").to_arrow_table()
            assert tbl.num_rows == 1
            with store.connect() as nested_conn:
                assert nested_conn.execute("SELECT 7").fetchall() == [(7,)]
    finally:
        store.close_all()
