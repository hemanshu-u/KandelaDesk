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

    # Reversed range must fail clearly
    with pytest.raises(BadRequestError):
        await provider.get_history(symbol, last_utc + timedelta(minutes=1), first_utc)


def test_file_provider_contract_empty_and_populated(tmp_path: Path) -> None:
    async def _run() -> None:
        market_dir = tmp_path / "market"
        market_dir.mkdir(parents=True, exist_ok=True)
        provider = FileProvider(DuckDBMarketStore(market_dir))

        await assert_provider_contract_empty(provider)

        _write_sample_parquet(market_dir, "TESTUSD")
        await assert_provider_contract_populated(provider, "TESTUSD")

        # Unsupported live subscription and unsupported timeframe in Phase 0
        with pytest.raises(UnsupportedOperationError):
            await provider.subscribe_live("TESTUSD", lambda _bar: None)

        with pytest.raises(UnsupportedOperationError):
            await provider.get_history(
                "TESTUSD",
                datetime(2026, 1, 5, 0, 0, tzinfo=UTC),
                datetime(2026, 1, 6, 0, 0, tzinfo=UTC),
                Timeframe.H1,
            )

    asyncio.run(_run())
