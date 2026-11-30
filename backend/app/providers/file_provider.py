"""Phase 0 FileProvider stub backed by DuckDB over the Parquet `market/` layout."""

from __future__ import annotations

from datetime import datetime

from app.core.errors import BadRequestError, UnsupportedOperationError
from app.core.timeframes import Timeframe, ensure_utc
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.base import BarCallback, DataProvider
from app.providers.models import Bar, ProviderCapabilities


class FileProvider(DataProvider):
    """Parquet-backed DataProvider reading canonical 1-minute market files via DuckDB."""

    def __init__(self, store: DuckDBMarketStore) -> None:
        self._store = store

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            supports_live=False,
            supports_ticks=False,
            supports_spread=True,
            supported_timeframes=[Timeframe.M1],
        )

    async def get_symbols(self) -> list[str]:
        market_dir = self._store.market_dir
        if not market_dir.exists():
            return []
        symbols: list[str] = []
        for entry in sorted(market_dir.iterdir(), key=lambda p: p.name):
            if not entry.is_dir():
                continue
            pattern = self._store.symbol_1m_glob(entry.name)
            if self._store.resolve_glob_files(pattern):
                symbols.append(entry.name)
        return symbols

    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
    ) -> list[Bar]:
        start = ensure_utc(start_utc, assume_utc_if_naive=False)
        end = ensure_utc(end_utc, assume_utc_if_naive=False)
        if start > end:
            raise BadRequestError(
                "start_utc must be less than or equal to end_utc.",
                details={"start_utc": start.isoformat(), "end_utc": end.isoformat()},
            )

        caps = self.capabilities()
        if timeframe not in caps.supported_timeframes:
            raise UnsupportedOperationError(
                f"Timeframe {timeframe.value!r} is not supported by FileProvider in Phase 0 "
                "(1m base data only; resampling arrives in Phase 2).",
                details={"timeframe": timeframe.value},
            )

        glob_pattern = self._store.symbol_1m_glob(symbol)
        rows = self._store.query_parquet_glob(
            glob_pattern,
            columns="time_utc, open, high, low, close, volume, spread, source",
            where_sql="time_utc >= ? AND time_utc <= ?",
            params=[start, end],
            order_by="time_utc ASC",
        )

        bars: list[Bar] = []
        for row in rows:
            raw_ts = row["time_utc"]
            if not isinstance(raw_ts, datetime):
                raise TypeError(f"Expected datetime for time_utc, got {type(raw_ts)!r}")
            bars.append(
                Bar(
                    time_utc=ensure_utc(raw_ts, assume_utc_if_naive=True),
                    open=float(row["open"]),
                    high=float(row["high"]),
                    low=float(row["low"]),
                    close=float(row["close"]),
                    volume=float(row["volume"]),
                    spread=float(row["spread"]) if row["spread"] is not None else None,
                    source=str(row["source"]) if row["source"] is not None else None,
                )
            )
        return bars

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        glob_pattern = self._store.symbol_1m_glob(symbol)
        rows = self._store.query_parquet_glob(
            glob_pattern,
            columns="MIN(time_utc) AS first_utc, MAX(time_utc) AS last_utc",
        )
        if not rows:
            return None
        first_raw = rows[0].get("first_utc")
        last_raw = rows[0].get("last_utc")
        if first_raw is None or last_raw is None:
            return None
        if not isinstance(first_raw, datetime) or not isinstance(last_raw, datetime):
            raise TypeError("Expected datetime bounds from DuckDB Parquet range query.")
        return (
            ensure_utc(first_raw, assume_utc_if_naive=True),
            ensure_utc(last_raw, assume_utc_if_naive=True),
        )

    async def subscribe_live(self, symbol: str, callback: BarCallback) -> None:
        raise UnsupportedOperationError(
            "FileProvider does not support live market subscriptions.",
            details={"symbol": symbol},
        )

    async def unsubscribe_live(self, symbol: str) -> None:
        raise UnsupportedOperationError(
            "FileProvider does not support live market subscriptions.",
            details={"symbol": symbol},
        )
