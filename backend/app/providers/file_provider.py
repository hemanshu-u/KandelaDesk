"""Resolution-aware FileProvider backed by DuckDB over the Parquet `market/` layout."""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import TYPE_CHECKING

from app.core.errors import BadRequestError, UnsupportedOperationError
from app.core.timeframes import Timeframe, ensure_utc
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.base import BarCallback, DataProvider
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)

if TYPE_CHECKING:
    from app.db.repositories import DataCatalogRepository


class FileProvider(DataProvider):
    """Parquet-backed DataProvider reading canonical 1m and native coarser-resolution bars."""

    def __init__(
        self,
        store: DuckDBMarketStore,
        catalog: DataCatalogRepository | None = None,
    ) -> None:
        self._store = store
        self._catalog = catalog

    @property
    def store(self) -> DuckDBMarketStore:
        """Expose underlying DuckDB/Parquet store for vectorized aggregation adapters."""
        return self._store

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            supports_live=False,
            supports_ticks=False,
            supports_spread=True,
            supported_timeframes=[
                Timeframe.M1,
                Timeframe.M5,
                Timeframe.M15,
                Timeframe.M30,
                Timeframe.H1,
                Timeframe.H2,
                Timeframe.H4,
                Timeframe.D1,
                Timeframe.W1,
                Timeframe.MN1,
            ],
        )

    def _get_symbols_sync(self) -> list[str]:
        market_dir = self._store.market_dir
        if not market_dir.exists():
            return []
        symbols: list[str] = []
        for entry in sorted(market_dir.iterdir(), key=lambda p: p.name):
            if not entry.is_dir():
                continue
            if self._store.list_symbol_resolutions(entry.name):
                symbols.append(entry.name)
        return symbols

    async def get_symbols(self) -> list[str]:
        return await asyncio.to_thread(self._get_symbols_sync)

    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
        *,
        resolution: Timeframe | None = None,
    ) -> list[Bar]:
        start = ensure_utc(start_utc, assume_utc_if_naive=False)
        end = ensure_utc(end_utc, assume_utc_if_naive=False)
        if start > end:
            raise BadRequestError(
                "start_utc must be less than or equal to end_utc.",
                details={"start_utc": start.isoformat(), "end_utc": end.isoformat()},
            )

        effective_res = resolution or timeframe
        caps = self.capabilities()
        if effective_res not in caps.supported_timeframes:
            raise UnsupportedOperationError(
                f"Resolution {effective_res.value!r} is not supported by FileProvider.",
                details={"resolution": effective_res.value},
            )

        return await asyncio.to_thread(
            self._get_history_sync, symbol, start, end, effective_res
        )

    def _get_history_sync(
        self,
        symbol: str,
        start: datetime,
        end: datetime,
        effective_res: Timeframe,
    ) -> list[Bar]:
        files = self._store.resolve_window_files(symbol, effective_res, start, end)
        if not files:
            return []

        available_cols = self._store.describe_parquet_columns(files)
        select_cols = [
            "time_utc",
            "open",
            "high",
            "low",
            "close",
            "volume" if "volume" in available_cols else "NULL::DOUBLE AS volume",
            "spread" if "spread" in available_cols else "NULL::DOUBLE AS spread",
            "bid_open" if "bid_open" in available_cols else "NULL::DOUBLE AS bid_open",
            "bid_high" if "bid_high" in available_cols else "NULL::DOUBLE AS bid_high",
            "bid_low" if "bid_low" in available_cols else "NULL::DOUBLE AS bid_low",
            "bid_close" if "bid_close" in available_cols else "NULL::DOUBLE AS bid_close",
            "ask_open" if "ask_open" in available_cols else "NULL::DOUBLE AS ask_open",
            "ask_high" if "ask_high" in available_cols else "NULL::DOUBLE AS ask_high",
            "ask_low" if "ask_low" in available_cols else "NULL::DOUBLE AS ask_low",
            "ask_close" if "ask_close" in available_cols else "NULL::DOUBLE AS ask_close",
            "source_id" if "source_id" in available_cols else "NULL::VARCHAR AS source_id",
            "source" if "source" in available_cols else "NULL::VARCHAR AS source",
        ]
        where_clauses = ["time_utc >= ?", "time_utc <= ?"]
        if "is_active" in available_cols:
            where_clauses.append("COALESCE(is_active, TRUE) = TRUE")

        sql = (
            f"SELECT {', '.join(select_cols)} "
            "FROM read_parquet(?, hive_partitioning = true, union_by_name = true) "
            f"WHERE {' AND '.join(where_clauses)} "
            "ORDER BY time_utc ASC"
        )
        with self._store.connect() as conn:
            rows = conn.execute(sql, [files, start, end]).fetchall()

        bars: list[Bar] = []
        for (
            raw_ts,
            open_v,
            high_v,
            low_v,
            close_v,
            vol_v,
            spread_v,
            bo_v,
            bh_v,
            bl_v,
            bc_v,
            ao_v,
            ah_v,
            al_v,
            ac_v,
            sid_v,
            src_v,
        ) in rows:
            if not isinstance(raw_ts, datetime):
                raise TypeError(f"Expected datetime for time_utc, got {type(raw_ts)!r}")
            bars.append(
                Bar(
                    time_utc=ensure_utc(raw_ts, assume_utc_if_naive=True),
                    open=float(open_v),
                    high=float(high_v),
                    low=float(low_v),
                    close=float(close_v),
                    volume=float(vol_v) if vol_v is not None else None,
                    spread=float(spread_v) if spread_v is not None else None,
                    bid_open=float(bo_v) if bo_v is not None else None,
                    bid_high=float(bh_v) if bh_v is not None else None,
                    bid_low=float(bl_v) if bl_v is not None else None,
                    bid_close=float(bc_v) if bc_v is not None else None,
                    ask_open=float(ao_v) if ao_v is not None else None,
                    ask_high=float(ah_v) if ah_v is not None else None,
                    ask_low=float(al_v) if al_v is not None else None,
                    ask_close=float(ac_v) if ac_v is not None else None,
                    source_id=str(sid_v) if sid_v is not None else None,
                    source=str(src_v) if src_v is not None else None,
                )
            )
        return bars

    def _get_edge_bar_time_sync(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        effective_res: Timeframe,
        *,
        find_latest: bool,
    ) -> datetime | None:
        start = ensure_utc(start_utc, assume_utc_if_naive=False)
        end = ensure_utc(end_utc, assume_utc_if_naive=False)
        if end < start:
            return None
        files = self._store.resolve_window_files(symbol, effective_res, start, end)
        if not files:
            return None
        ordered_files = list(reversed(files)) if find_latest else files
        agg = "MAX(time_utc)" if find_latest else "MIN(time_utc)"
        for file_path in ordered_files:
            cols = self._store.describe_parquet_columns([file_path])
            where_clauses = ["time_utc >= ?", "time_utc <= ?"]
            if "is_active" in cols:
                where_clauses.append("COALESCE(is_active, TRUE) = TRUE")
            sql = (
                f"SELECT {agg} FROM read_parquet(?, hive_partitioning = true, "
                f"union_by_name = true) WHERE {' AND '.join(where_clauses)}"
            )
            with self._store.connect() as conn:
                row = conn.execute(sql, [[file_path], start, end]).fetchone()
            if row and isinstance(row[0], datetime):
                return ensure_utc(row[0], assume_utc_if_naive=True)
        return None

    async def get_edge_bar_time(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        *,
        resolution: Timeframe,
        find_latest: bool = False,
    ) -> datetime | None:
        """Return earliest or latest active bar open timestamp in `[start_utc, end_utc]`."""
        return await asyncio.to_thread(
            self._get_edge_bar_time_sync,
            symbol,
            start_utc,
            end_utc,
            resolution,
            find_latest=find_latest,
        )

    def _get_range_sync(self, symbol: str) -> tuple[datetime, datetime] | None:
        resolutions = self._store.list_symbol_resolutions(symbol)
        if not resolutions:
            return None

        bounds_first: list[datetime] = []
        bounds_last: list[datetime] = []
        for tf in resolutions:
            files = self._store.resolve_glob_files(self._store.symbol_resolution_glob(symbol, tf))
            if not files:
                continue
            for file_path in files:
                cols = self._store.describe_parquet_columns([file_path])
                where_sql = "COALESCE(is_active, TRUE) = TRUE" if "is_active" in cols else ""
                rows = self._store.query_parquet_files(
                    [file_path],
                    columns="MIN(time_utc) AS first_utc",
                    where_sql=where_sql,
                )
                first_raw = rows[0].get("first_utc") if rows else None
                if isinstance(first_raw, datetime):
                    bounds_first.append(ensure_utc(first_raw, assume_utc_if_naive=True))
                    break
            for file_path in reversed(files):
                cols = self._store.describe_parquet_columns([file_path])
                where_sql = "COALESCE(is_active, TRUE) = TRUE" if "is_active" in cols else ""
                rows = self._store.query_parquet_files(
                    [file_path],
                    columns="MAX(time_utc) AS last_utc",
                    where_sql=where_sql,
                )
                last_raw = rows[0].get("last_utc") if rows else None
                if isinstance(last_raw, datetime):
                    bounds_last.append(ensure_utc(last_raw, assume_utc_if_naive=True))
                    break

        if not bounds_first or not bounds_last:
            return None
        return min(bounds_first), max(bounds_last)

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        return await asyncio.to_thread(self._get_range_sync, symbol)

    def _get_resolution_coverage_sync(
        self, symbol: str
    ) -> list[ResolutionCoverageSegment]:
        """Return resolution coverage from SQLite catalog, or scan Parquet directories."""
        if self._catalog is not None:
            catalog_segments = self._catalog.get_segments_for_symbol(symbol)
            if catalog_segments:
                return catalog_segments

        segments: list[ResolutionCoverageSegment] = []
        for tf in self._store.list_symbol_resolutions(symbol):
            files = self._store.resolve_glob_files(self._store.symbol_resolution_glob(symbol, tf))
            if not files:
                continue
            cols = self._store.describe_parquet_columns(files)
            where_sql = "COALESCE(is_active, TRUE) = TRUE" if "is_active" in cols else ""
            spread_col = (
                "MIN(CASE WHEN spread IS NOT NULL AND spread > 0 THEN time_utc END) AS spread_from"
                if "spread" in cols
                else "NULL AS spread_from"
            )
            vol_col = (
                "SUM(CASE WHEN volume IS NOT NULL AND volume > 0 THEN 1 ELSE 0 END) AS pos_vol"
                if "volume" in cols
                else "0 AS pos_vol"
            )
            rows = self._store.query_parquet_files(
                files,
                columns=(
                    f"MIN(time_utc) AS first_utc, MAX(time_utc) AS last_utc, "
                    f"COUNT(*) AS cnt, {spread_col}, {vol_col}"
                ),
                where_sql=where_sql,
            )
            if not rows or rows[0]["first_utc"] is None or rows[0]["last_utc"] is None:
                continue
            row = rows[0]
            first_raw = row["first_utc"]
            last_raw = row["last_utc"]
            if not isinstance(first_raw, datetime) or not isinstance(last_raw, datetime):
                continue
            first_utc = ensure_utc(first_raw, assume_utc_if_naive=True)
            last_utc = ensure_utc(last_raw, assume_utc_if_naive=True)
            spread_from_raw = row.get("spread_from")
            has_spread = spread_from_raw is not None
            has_volume = int(row.get("pos_vol") or 0) > 0
            richness = (
                (8.0 if has_spread else 0.0)
                + (4.0 if has_volume else 0.0)
                + (3.0 if tf == Timeframe.M1 else 0.0)
            )
            total = 85.0 + richness
            segments.append(
                ResolutionCoverageSegment(
                    segment_id=f"fs-{symbol}-{tf.value}",
                    symbol=symbol,
                    native_resolution=tf,
                    start_utc=first_utc,
                    end_utc=last_utc,
                    row_count=int(row["cnt"]),
                    source_id="filesystem",
                    source_name="Parquet Store",
                    priority=100,
                    quality_score=total,
                    quality_breakdown=QualityBreakdown(
                        integrity_score=35.0,
                        completeness_score=30.0,
                        consistency_score=20.0,
                        richness_score=richness,
                        total_score=total,
                    ),
                    has_spread=has_spread,
                    spread_from_utc=(
                        ensure_utc(spread_from_raw, assume_utc_if_naive=True)
                        if isinstance(spread_from_raw, datetime)
                        else None
                    ),
                    has_volume=has_volume,
                    is_active=True,
                )
            )
        return sorted(segments, key=lambda s: s.start_utc)

    async def get_resolution_coverage(
        self, symbol: str
    ) -> list[ResolutionCoverageSegment]:
        return await asyncio.to_thread(self._get_resolution_coverage_sync, symbol)

    def coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        """Synchronous convenience wrapper around `get_resolution_coverage`."""
        return self._get_resolution_coverage_sync(symbol)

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
