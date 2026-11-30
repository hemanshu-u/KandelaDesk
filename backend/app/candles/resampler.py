"""Vectorized DuckDB SQL and generic DataProvider candle aggregation."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import duckdb
import pyarrow as pa

from app.candles.alignment import (
    RESOLUTION_RANK,
    generate_anchor_days_table,
    generate_coarse_buckets_table,
    get_bucket_bounds,
)
from app.candles.models import Candle, ColumnarCandles, CoverageSpan, UnavailableRange
from app.candles.planner import PlannedSourceSlice, native_step_seconds
from app.core.anchors import DailyCandleAnchor
from app.core.errors import StorageError
from app.core.timeframes import Timeframe, ensure_utc
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.models import Bar


def _is_bucket_partial(
    *,
    target: Timeframe,
    bucket_start: datetime,
    bucket_end: datetime,
    covered_seconds: int,
    native_step_s: int,
    avail_start: datetime,
    avail_end_excl: datetime,
) -> bool:
    """Compute consistent `partial` flag across intraday, daily, weekly, and monthly candles."""
    bucket_len_s = max(1, int((bucket_end - bucket_start).total_seconds()))

    if target in (
        Timeframe.M1,
        Timeframe.M5,
        Timeframe.M15,
        Timeframe.M30,
        Timeframe.H1,
        Timeframe.H2,
        Timeframe.H4,
    ):
        nominal_s = native_step_seconds(target)
        # Clipped DST tail bucket OR missing sub-bars inside bucket -> partial
        return covered_seconds < nominal_s or bucket_len_s < nominal_s

    # Dataset-edge truncation detection shared across D1/W1/MN1
    if target == Timeframe.D1:
        edge_clipped = (
            avail_start > bucket_start + timedelta(hours=2)
            and avail_start < bucket_end
        ) or (
            avail_end_excl < bucket_end - timedelta(hours=2)
            and avail_end_excl > bucket_start
        )
        if native_step_s >= 86_400:
            return edge_clipped
        return edge_clipped or covered_seconds < int(0.70 * bucket_len_s)

    if target == Timeframe.W1:
        edge_clipped = (
            avail_start > bucket_start + timedelta(hours=36)
            and avail_start < bucket_end
        ) or (
            # Weekend closure lasts ~48h before Sunday reopen; < 54h tolerates normal Fri close
            avail_end_excl < bucket_end - timedelta(hours=54)
            and avail_end_excl > bucket_start
        )
        return edge_clipped or covered_seconds < int(0.48 * bucket_len_s)

    # MN1
    edge_clipped = (
        avail_start > bucket_start + timedelta(days=3)
        and avail_start < bucket_end
    ) or (
        avail_end_excl < bucket_end - timedelta(days=4)
        and avail_end_excl > bucket_start
    )
    return edge_clipped or covered_seconds < int(0.45 * bucket_len_s)


def _rank_to_timeframe(rank: int) -> Timeframe:
    for tf, r in RESOLUTION_RANK.items():
        if r == rank:
            return tf
    return Timeframe.M1


def _partial_sql_expression(
    *,
    target: Timeframe,
    avail_start: datetime,
    avail_end_excl: datetime,
) -> str:
    """Return a SQL boolean expression matching `_is_bucket_partial` inside DuckDB."""
    start_iso = ensure_utc(avail_start).isoformat()
    end_iso = ensure_utc(avail_end_excl).isoformat()

    if target in (
        Timeframe.M1,
        Timeframe.M5,
        Timeframe.M15,
        Timeframe.M30,
        Timeframe.H1,
        Timeframe.H2,
        Timeframe.H4,
    ):
        nominal_s = native_step_seconds(target)
        return (
            f"(covered_seconds < {nominal_s} OR "
            f"CAST(epoch(bucket_end - bucket_open_utc) AS BIGINT) < {nominal_s})"
        )

    if target == Timeframe.D1:
        edge = (
            f"((TIMESTAMPTZ '{start_iso}' > bucket_open_utc + INTERVAL '2 HOURS' "
            f"AND TIMESTAMPTZ '{start_iso}' < bucket_end) OR "
            f"(TIMESTAMPTZ '{end_iso}' < bucket_end - INTERVAL '2 HOURS' "
            f"AND TIMESTAMPTZ '{end_iso}' > bucket_open_utc))"
        )
        return (
            f"({edge} OR (finest_native_step_s < 86400 AND "
            f"covered_seconds < 0.70 * epoch(bucket_end - bucket_open_utc)))"
        )

    if target == Timeframe.W1:
        edge = (
            f"((TIMESTAMPTZ '{start_iso}' > bucket_open_utc + INTERVAL '36 HOURS' "
            f"AND TIMESTAMPTZ '{start_iso}' < bucket_end) OR "
            f"(TIMESTAMPTZ '{end_iso}' < bucket_end - INTERVAL '54 HOURS' "
            f"AND TIMESTAMPTZ '{end_iso}' > bucket_open_utc))"
        )
        return f"({edge} OR covered_seconds < 0.48 * epoch(bucket_end - bucket_open_utc))"

    # MN1
    edge = (
        f"((TIMESTAMPTZ '{start_iso}' > bucket_open_utc + INTERVAL '3 DAYS' "
        f"AND TIMESTAMPTZ '{start_iso}' < bucket_end) OR "
        f"(TIMESTAMPTZ '{end_iso}' < bucket_end - INTERVAL '4 DAYS' "
        f"AND TIMESTAMPTZ '{end_iso}' > bucket_open_utc))"
    )
    return f"({edge} OR covered_seconds < 0.45 * epoch(bucket_end - bucket_open_utc))"


def build_parquet_cache_duckdb(
    *,
    store: DuckDBMarketStore,
    symbol: str,
    target_timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    slices: list[PlannedSourceSlice],
    output_parquet: Path,
    tmp_parquet: Path,
) -> None:
    """Aggregate active disjoint source Parquet slices into one sorted cache Parquet file."""
    if not slices:
        return

    slice_queries: list[str] = []
    bind_params: list[Any] = []

    files_by_res: dict[Timeframe, list[str]] = {}
    cols_by_res: dict[Timeframe, set[str]] = {}
    for slc in slices:
        if slc.native_resolution not in files_by_res:
            files = store.resolve_glob_files(
                store.symbol_resolution_glob(symbol, slc.native_resolution)
            )
            files_by_res[slc.native_resolution] = files
            cols_by_res[slc.native_resolution] = (
                store.describe_parquet_columns(files) if files else set()
            )
        files = files_by_res[slc.native_resolution]
        if not files:
            continue

        cols = cols_by_res[slc.native_resolution]
        vol_expr = "volume" if "volume" in cols else "NULL::DOUBLE AS volume"
        spr_expr = "spread" if "spread" in cols else "NULL::DOUBLE AS spread"
        active_filter = (
            " AND COALESCE(is_active, TRUE) = TRUE" if "is_active" in cols else ""
        )
        rank = RESOLUTION_RANK[slc.native_resolution]
        step_s = native_step_seconds(slc.native_resolution)

        slice_queries.append(
            f"""
            SELECT
                time_utc,
                open,
                high,
                low,
                close,
                {vol_expr},
                {spr_expr},
                '{slc.native_resolution.value}'::VARCHAR AS native_res,
                {rank}::INTEGER AS native_rank,
                {step_s}::BIGINT AS native_step_s
            FROM read_parquet(?, hive_partitioning = true, union_by_name = true)
            WHERE time_utc >= ? AND time_utc < ?{active_filter}
            """
        )
        bind_params.extend([files, slc.start_utc, slc.end_utc_excl])

    if not slice_queries:
        return

    avail_start = min(s.start_utc for s in slices)
    avail_end_excl = max(s.end_utc_excl for s in slices)
    union_sql = " UNION ALL ".join(slice_queries)

    with store.connect() as conn:
        if target_timeframe in (Timeframe.D1, Timeframe.W1, Timeframe.MN1):
            buckets_pa = generate_coarse_buckets_table(
                avail_start, avail_end_excl, target_timeframe, anchor
            )
            conn.register("anchor_buckets", buckets_pa)
            bucketed_cte = """
                bucketed AS (
                    SELECT
                        ab.bucket_start,
                        ab.bucket_end,
                        raw.*
                    FROM raw_bars AS raw
                    ASOF JOIN anchor_buckets AS ab
                        ON raw.time_utc >= ab.bucket_start
                    WHERE raw.time_utc < ab.bucket_end
                )
            """
        else:
            step_s = native_step_seconds(target_timeframe)
            days_pa = generate_anchor_days_table(avail_start, avail_end_excl, anchor)
            conn.register("anchor_days", days_pa)
            bucketed_cte = f"""
                bucketed AS (
                    SELECT
                        ad.day_start
                            + ((CAST(epoch(raw.time_utc - ad.day_start) AS BIGINT) // {step_s})
                                * {step_s}) * INTERVAL '1 SECOND' AS bucket_start,
                        LEAST(
                            ad.day_end,
                            ad.day_start
                                + (((CAST(epoch(raw.time_utc - ad.day_start) AS BIGINT)
                                    // {step_s}) + 1) * {step_s}) * INTERVAL '1 SECOND'
                        ) AS bucket_end,
                        raw.*
                    FROM raw_bars AS raw
                    ASOF JOIN anchor_days AS ad
                        ON raw.time_utc >= ad.day_start
                    WHERE raw.time_utc < ad.day_end
                )
            """

        partial_sql = _partial_sql_expression(
            target=target_timeframe,
            avail_start=avail_start,
            avail_end_excl=avail_end_excl,
        )
        out_sql_path = tmp_parquet.as_posix().replace("'", "''")

        sql = f"""
        COPY (
            WITH raw_bars AS (
                {union_sql}
            ),
            {bucketed_cte},
            grouped AS (
                SELECT
                    bucket_start AS bucket_open_utc,
                    bucket_end,
                    arg_min(open, bucketed.time_utc) AS open,
                    max(high) AS high,
                    min(low) AS low,
                    arg_max(close, bucketed.time_utc) AS close,
                    CASE WHEN count(volume) = 0 THEN NULL ELSE sum(volume) END AS volume,
                    arg_max(spread, bucketed.time_utc) AS spread,
                    max(spread) AS spread_max,
                    arg_min(native_res, native_rank) AS native_resolution,
                    min(native_step_s) AS finest_native_step_s,
                    sum(native_step_s) AS covered_seconds,
                    bool_or(
                        native_rank >= 4
                        AND (
                            ABS(
                                CAST(epoch(bucketed.time_utc) AS BIGINT)
                                - CAST(epoch(bucket_start) AS BIGINT)
                            )
                            % native_step_s
                        ) != 0
                    ) AS anchor_mismatch
                FROM bucketed
                GROUP BY bucket_start, bucket_end
            )
            SELECT
                bucket_open_utc AS time_utc,
                open,
                high,
                low,
                close,
                volume,
                spread,
                spread_max,
                native_resolution,
                ({partial_sql}) AS partial,
                anchor_mismatch
            FROM grouped
            ORDER BY time_utc ASC
        ) TO '{out_sql_path}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
        try:
            conn.execute(sql, bind_params)
        except duckdb.Error as exc:
            if tmp_parquet.exists():
                tmp_parquet.unlink(missing_ok=True)
            raise StorageError(
                f"Failed to build candle Parquet cache: {exc}",
                details={"symbol": symbol, "timeframe": target_timeframe.value},
            ) from exc

    if not tmp_parquet.exists():
        raise StorageError(
            "Candle cache write produced no Parquet file.",
            details={"output_parquet": str(output_parquet)},
        )


def read_columnar_from_parquet_cache(
    *,
    cache_path: Path,
    symbol: str,
    timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    data_version: int,
    spans: list[CoverageSpan],
    unavailable_ranges: list[UnavailableRange],
    from_utc: datetime | None = None,
    to_utc: datetime | None = None,
    before_utc: datetime | None = None,
    limit: int = 2000,
) -> ColumnarCandles:
    """Read a requested slice/cursor window cleanly from a cached candle Parquet file."""
    where_parts: list[str] = []
    params: list[Any] = [cache_path.as_posix()]
    if from_utc is not None:
        where_parts.append("time_utc >= ?")
        params.append(ensure_utc(from_utc))
    if to_utc is not None:
        where_parts.append("time_utc <= ?")
        params.append(ensure_utc(to_utc))
    if before_utc is not None:
        where_parts.append("time_utc < ?")
        params.append(ensure_utc(before_utc))

    where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
    order_desc = before_utc is not None or from_utc is None
    fetch_limit = limit + 1

    sql = f"""
    SELECT
        CAST(epoch(time_utc) AS BIGINT) AS ts_sec,
        open,
        high,
        low,
        close,
        volume,
        spread,
        spread_max,
        partial,
        anchor_mismatch,
        native_resolution
    FROM read_parquet(?)
    {where_sql}
    ORDER BY time_utc {'DESC' if order_desc else 'ASC'}
    LIMIT {fetch_limit}
    """

    conn = duckdb.connect(database=":memory:")
    try:
        conn.execute("SET TimeZone = 'UTC';")
        arrow_tbl = conn.sql(sql, params=params).to_arrow_table()
    except duckdb.Error as exc:
        raise StorageError(f"Failed reading candle cache {cache_path}: {exc}") from exc
    finally:
        conn.close()

    total_fetched = arrow_tbl.num_rows
    has_more_left = False
    if order_desc:
        has_more_left = total_fetched > limit
        if total_fetched > limit:
            arrow_tbl = arrow_tbl.slice(0, limit)
        # Reverse DESC rows back to strictly ascending chronological order
        indices = pa.array(list(range(arrow_tbl.num_rows - 1, -1, -1)), type=pa.int64())
        arrow_tbl = arrow_tbl.take(indices)
    else:
        if total_fetched > limit:
            arrow_tbl = arrow_tbl.slice(0, limit)
        # For forward range queries, check if anything exists earlier than earliest returned row
        if arrow_tbl.num_rows > 0 and from_utc is not None:
            conn2 = duckdb.connect(database=":memory:")
            try:
                conn2.execute("SET TimeZone = 'UTC';")
                earlier = conn2.execute(
                    "SELECT 1 FROM read_parquet(?) WHERE time_utc < ? LIMIT 1;",
                    [cache_path.as_posix(), ensure_utc(from_utc)],
                ).fetchone()
                has_more_left = earlier is not None
            finally:
                conn2.close()

    cols = arrow_tbl.to_pydict()
    times = [int(v) for v in cols.get("ts_sec", [])]
    return ColumnarCandles(
        symbol=symbol,
        timeframe=timeframe,
        anchor=anchor,
        data_version=data_version,
        count=len(times),
        has_more_left=has_more_left,
        time=times,
        open=[float(v) for v in cols.get("open", [])],
        high=[float(v) for v in cols.get("high", [])],
        low=[float(v) for v in cols.get("low", [])],
        close=[float(v) for v in cols.get("close", [])],
        volume=[float(v) if v is not None else None for v in cols.get("volume", [])],
        spread=[float(v) if v is not None else None for v in cols.get("spread", [])],
        spread_max=[float(v) if v is not None else None for v in cols.get("spread_max", [])],
        partial=[bool(v) for v in cols.get("partial", [])],
        anchor_mismatch=[bool(v) for v in cols.get("anchor_mismatch", [])],
        native_resolution=[str(v) for v in cols.get("native_resolution", [])],
        native_resolution_by_range=spans,
        unavailable_ranges=unavailable_ranges,
    )


def aggregate_bars_python(
    *,
    bars_with_resolution: Sequence[tuple[Bar, Timeframe]],
    target_timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    avail_start: datetime | None = None,
    avail_end_excl: datetime | None = None,
) -> list[Candle]:
    """Generic DataProvider-agnostic pure-Python OHLCV resampler (exact parity with DuckDB path)."""
    if not bars_with_resolution:
        return []

    sorted_items = sorted(bars_with_resolution, key=lambda item: item[0].time_utc)
    if avail_start is None:
        avail_start = sorted_items[0][0].time_utc
    if avail_end_excl is None:
        last_bar, last_res = sorted_items[-1]
        avail_end_excl = last_bar.time_utc + timedelta(seconds=native_step_seconds(last_res))

    grouped: dict[tuple[datetime, datetime], list[tuple[Bar, Timeframe]]] = defaultdict(list)
    for bar, native_res in sorted_items:
        b_open, b_close = get_bucket_bounds(bar.time_utc, target_timeframe, anchor)
        grouped[(b_open, b_close)].append((bar, native_res))

    candles: list[Candle] = []
    for (b_open, b_close), items in sorted(grouped.items(), key=lambda kv: kv[0][0]):
        first_bar = items[0][0]
        last_bar = items[-1][0]
        high_val = max(item[0].high for item in items)
        low_val = min(item[0].low for item in items)

        vol_vals = [item[0].volume for item in items if item[0].volume is not None]
        vol_sum = float(sum(vol_vals)) if vol_vals else None

        spr_vals = [item[0].spread for item in items if item[0].spread is not None]
        spr_last = float(spr_vals[-1]) if spr_vals else None
        spr_max = float(max(spr_vals)) if spr_vals else None

        finest_rank = min(RESOLUTION_RANK[item[1]] for item in items)
        finest_res = _rank_to_timeframe(finest_rank)
        finest_step_s = native_step_seconds(finest_res)
        covered_seconds = sum(native_step_seconds(item[1]) for item in items)

        anchor_mismatch = any(
            RESOLUTION_RANK[res] >= 4
            and (
                abs(int(bar.time_utc.timestamp()) - int(b_open.timestamp()))
                % native_step_seconds(res)
            )
            != 0
            for bar, res in items
        )
        partial = _is_bucket_partial(
            target=target_timeframe,
            bucket_start=b_open,
            bucket_end=b_close,
            covered_seconds=covered_seconds,
            native_step_s=finest_step_s,
            avail_start=avail_start,
            avail_end_excl=avail_end_excl,
        )

        candles.append(
            Candle(
                time_utc=b_open,
                open=float(first_bar.open),
                high=float(high_val),
                low=float(low_val),
                close=float(last_bar.close),
                volume=vol_sum,
                spread=spr_last,
                spread_max=spr_max,
                native_resolution=finest_res,
                partial=partial,
                anchor_mismatch=anchor_mismatch,
            )
        )
    return candles
