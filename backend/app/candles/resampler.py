"""Vectorized DuckDB SQL, fast partition-pruned 1m reads, and generic DataProvider resampling."""

from __future__ import annotations

import contextlib
import re
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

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

_YEAR_MONTH_RE = re.compile(r"year=(\d{4})/month=(\d{2})/")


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
        return covered_seconds < nominal_s or bucket_len_s < nominal_s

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
            avail_end_excl < bucket_end - timedelta(hours=54)
            and avail_end_excl > bucket_start
        )
        return edge_clipped or covered_seconds < int(0.48 * bucket_len_s)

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

    edge = (
        f"((TIMESTAMPTZ '{start_iso}' > bucket_open_utc + INTERVAL '3 DAYS' "
        f"AND TIMESTAMPTZ '{start_iso}' < bucket_end) OR "
        f"(TIMESTAMPTZ '{end_iso}' < bucket_end - INTERVAL '4 DAYS' "
        f"AND TIMESTAMPTZ '{end_iso}' > bucket_open_utc))"
    )
    return f"({edge} OR covered_seconds < 0.45 * epoch(bucket_end - bucket_open_utc))"


def _prune_files_for_window(
    files: list[str],
    start_utc: datetime | None,
    end_utc_excl: datetime | None,
) -> list[str]:
    """Filter `year=YYYY/month=MM/` Parquet files whose month may overlap `[start, end)`."""
    if not files or (start_utc is None and end_utc_excl is None):
        return files
    lo_ym = (start_utc.year, start_utc.month) if start_utc is not None else None
    hi_ym = None
    if end_utc_excl is not None:
        end_incl = end_utc_excl - timedelta(microseconds=1)
        hi_ym = (end_incl.year, end_incl.month)

    kept: list[str] = []
    for f in files:
        m = _YEAR_MONTH_RE.search(f)
        if m is None:
            kept.append(f)
            continue
        ym = (int(m.group(1)), int(m.group(2)))
        if lo_ym is not None and ym < lo_ym:
            continue
        if hi_ym is not None and ym > hi_ym:
            continue
        kept.append(f)
    return kept


def _inspect_parquet_columns_fast(files: list[str]) -> set[str]:
    """Read Parquet schema column names in sub-millisecond C++ without a DuckDB DESCRIBE pass."""
    names: set[str] = set()
    # Usually all partitions for a resolution share PARQUET_ARROW_SCHEMA; union first & last
    sample = [files[0]] if len(files) == 1 else [files[0], files[-1]]
    for path in sample:
        with contextlib.suppress(Exception):
            names.update(pq.read_schema(path).names)
    return names


def _build_slices_union_sql(
    *,
    store: DuckDBMarketStore,
    symbol: str,
    slices: list[PlannedSourceSlice],
    include_volume: bool = True,
    include_spread: bool = True,
) -> tuple[str, list[Any], Timeframe | None]:
    """Build coalesced per-resolution `UNION ALL` SQL across overlapping Parquet partitions."""
    slices_by_res: dict[Timeframe, list[PlannedSourceSlice]] = defaultdict(list)
    for slc in slices:
        slices_by_res[slc.native_resolution].append(slc)

    ordered_resolutions = sorted(slices_by_res, key=lambda tf: RESOLUTION_RANK[tf])
    single_res: Timeframe | None = (
        ordered_resolutions[0] if len(ordered_resolutions) == 1 else None
    )
    slice_queries: list[str] = []
    bind_params: list[Any] = []

    for res in ordered_resolutions:
        all_files = store.resolve_glob_files(store.symbol_resolution_glob(symbol, res))
        if not all_files:
            continue
        cols = _inspect_parquet_columns_fast(all_files)
        res_slices = slices_by_res[res]

        pruned_files_set: set[str] = set()
        non_empty_intervals: list[tuple[datetime, datetime]] = []
        for slc in res_slices:
            matched = _prune_files_for_window(all_files, slc.start_utc, slc.end_utc_excl)
            if not matched:
                continue
            pruned_files_set.update(matched)
            non_empty_intervals.append((slc.start_utc, slc.end_utc_excl))

        if not pruned_files_set or not non_empty_intervals:
            continue

        res_files = sorted(pruned_files_set)
        vol_expr = (
            "volume"
            if (include_volume and "volume" in cols)
            else "NULL::DOUBLE AS volume"
        )
        spr_expr = (
            "spread"
            if (include_spread and "spread" in cols)
            else "NULL::DOUBLE AS spread"
        )
        active_filter = " AND is_active = TRUE" if "is_active" in cols else ""
        rank = RESOLUTION_RANK[res]
        step_s = native_step_seconds(res)

        has_finer = any(RESOLUTION_RANK[other] < rank for other in ordered_resolutions)
        if not has_finer:
            # Finest resolution (e.g. all 1m slices) is never clipped by finer sources;
            # emit a single continuous Parquet scan across [min_start, max_end_excl).
            min_s = min(s for s, _ in non_empty_intervals)
            max_e = max(e for _, e in non_empty_intervals)
            range_pred = "time_utc >= ? AND time_utc < ?"
            range_params: list[Any] = [min_s, max_e]
        elif len(non_empty_intervals) == 1:
            range_pred = "time_utc >= ? AND time_utc < ?"
            range_params = [non_empty_intervals[0][0], non_empty_intervals[0][1]]
        else:
            preds = " OR ".join(
                "(time_utc >= ? AND time_utc < ?)" for _ in non_empty_intervals
            )
            range_pred = f"({preds})"
            range_params = [val for pair in non_empty_intervals for val in pair]

        extra_cols_sql = ""
        if single_res is None:
            extra_cols_sql = (
                f",\n                '{res.value}'::VARCHAR AS native_res,\n"
                f"                {rank}::INTEGER AS native_rank,\n"
                f"                {step_s}::BIGINT AS native_step_s"
            )

        vol_col_sql = f",\n                {vol_expr}" if include_volume else ""
        spr_col_sql = f",\n                {spr_expr}" if include_spread else ""

        slice_queries.append(
            f"""
            SELECT
                time_utc,
                open,
                high,
                low,
                close{vol_col_sql}{spr_col_sql}{extra_cols_sql}
            FROM read_parquet(?)
            WHERE {range_pred}{active_filter}
            """
        )
        bind_params.append(res_files)
        bind_params.extend(range_params)

    return " UNION ALL ".join(slice_queries), bind_params, single_res


def _pick_pre_agg_grid(epochs: list[int]) -> tuple[int, int] | None:
    """Pick `(pre_step_s, phase_s)` if all boundaries fall on a constant-phase sub-hourly grid."""
    if not epochs:
        return None
    for cand in (3600, 1800, 900, 300):
        phases = {ep % cand for ep in epochs}
        if len(phases) == 1:
            return cand, next(iter(phases))
    return None


def _pick_direct_phase(epochs: list[int], step_s: int) -> int | None:
    """Return constant `epoch % step_s` phase when all day boundaries share one offset."""
    if not epochs or step_s > 3600:
        return None
    phases = {ep % step_s for ep in epochs}
    if len(phases) == 1:
        return next(iter(phases))
    return None


def _resolution_rank_case_sql(rank_expr: str) -> str:
    """Map integer `min(native_rank)` back to canonical Timeframe string without VARCHAR arg_min."""
    whens = " ".join(
        f"WHEN {rank} THEN '{tf.value}'"
        for tf, rank in sorted(RESOLUTION_RANK.items(), key=lambda item: item[1])
    )
    return f"CASE {rank_expr} {whens} ELSE '1m' END"


def build_parquet_cache_duckdb(
    *,
    store: DuckDBMarketStore,
    symbol: str,
    target_timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    slices: list[PlannedSourceSlice],
    output_parquet: Path,
    tmp_parquet: Path,
    include_volume: bool = True,
    include_spread: bool = True,
) -> None:
    """Aggregate active disjoint source Parquet slices into one sorted cache Parquet file."""
    if not slices:
        return

    union_sql, bind_params, single_res = _build_slices_union_sql(
        store=store,
        symbol=symbol,
        slices=slices,
        include_volume=include_volume,
        include_spread=include_spread,
    )
    if not union_sql:
        return

    avail_start = min(s.start_utc for s in slices)
    avail_end_excl = max(s.end_utc_excl for s in slices)
    days_pa = generate_anchor_days_table(avail_start, avail_end_excl, anchor)
    day_start_epochs = [int(v.timestamp()) for v in days_pa.column("day_start").to_pylist()]

    partial_sql = _partial_sql_expression(
        target=target_timeframe,
        avail_start=avail_start,
        avail_end_excl=avail_end_excl,
    )
    out_sql_path = tmp_parquet.as_posix().replace("'", "''")
    has_coarse_slices = any(RESOLUTION_RANK[s.native_resolution] >= 4 for s in slices)
    single_rank = RESOLUTION_RANK[single_res] if single_res is not None else None
    single_step_s = native_step_seconds(single_res) if single_res is not None else None

    with store.connect() as conn:
        conn.execute("SET preserve_insertion_order = false;")
        rank_case_sql = _resolution_rank_case_sql("min_native_rank")
        if target_timeframe in (
            Timeframe.H2,
            Timeframe.H4,
            Timeframe.D1,
            Timeframe.W1,
            Timeframe.MN1,
        ):
            pre_grid = _pick_pre_agg_grid(day_start_epochs)
            if target_timeframe in (Timeframe.D1, Timeframe.W1, Timeframe.MN1):
                buckets_pa = generate_coarse_buckets_table(
                    avail_start, avail_end_excl, target_timeframe, anchor
                )
                b_epochs = [
                    int(v.timestamp()) for v in buckets_pa.column("bucket_start").to_pylist()
                ]
                pre_grid = _pick_pre_agg_grid(b_epochs)
                conn.register("anchor_buckets", buckets_pa)
                bucket_join_cte = """
                    bucketed AS (
                        SELECT
                            ab.bucket_start,
                            ab.bucket_end,
                            p.*
                        FROM pre_agg AS p
                        ASOF JOIN anchor_buckets AS ab
                            ON p.h_utc >= ab.bucket_start
                        WHERE p.h_utc < ab.bucket_end
                    )
                """
                raw_join_cte = """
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
                conn.register("anchor_days", days_pa)
                bucket_join_cte = f"""
                    bucketed AS (
                        SELECT
                            ad.day_start
                                + ((CAST(epoch(p.h_utc - ad.day_start) AS BIGINT) // {step_s})
                                    * {step_s}) * INTERVAL '1 SECOND' AS bucket_start,
                            LEAST(
                                ad.day_end,
                                ad.day_start
                                    + (((CAST(epoch(p.h_utc - ad.day_start) AS BIGINT)
                                        // {step_s}) + 1) * {step_s}) * INTERVAL '1 SECOND'
                            ) AS bucket_end,
                            p.*
                        FROM pre_agg AS p
                        ASOF JOIN anchor_days AS ad
                            ON p.h_utc >= ad.day_start
                        WHERE p.h_utc < ad.day_end
                    )
                """
                raw_join_cte = f"""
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

            if pre_grid is not None:
                pre_step_s, pre_phase = pre_grid
                # Two-stage constant-phase hash pre-aggregation collapses sub-hourly bars
                # (~3.8M -> ~65k bins for ANY fixed or whole-hour DST anchor) while leaving
                # native >= 1H coarse rows unbinned so ASOF JOIN & anchor_mismatch stay exact.
                pre_bin_expr = (
                    f"((CAST(epoch(time_utc) AS BIGINT) - {pre_phase}) // {pre_step_s}) "
                    f"* {pre_step_s} + {pre_phase}"
                )
                pre_vol_select = (
                    "sum(volume) AS vol_sum, count(volume) AS vol_cnt"
                    if include_volume
                    else "0.0::DOUBLE AS vol_sum, 0::BIGINT AS vol_cnt"
                )
                pre_spr_select = (
                    "arg_max(spread, time_utc) AS spread, "
                    "max(CASE WHEN spread IS NOT NULL THEN time_utc END) AS spread_t, "
                    "max(spread) AS spread_max"
                    if include_spread
                    else (
                        "NULL::DOUBLE AS spread, NULL::TIMESTAMPTZ AS spread_t, "
                        "NULL::DOUBLE AS spread_max"
                    )
                )
                out_vol_select = (
                    "CASE WHEN COALESCE(sum(vol_cnt), 0) = 0 "
                    "THEN NULL ELSE sum(vol_sum) END AS volume"
                    if include_volume
                    else "NULL::DOUBLE AS volume"
                )
                out_spr_select = (
                    "arg_max(spread, spread_t) AS spread, max(spread_max) AS spread_max"
                    if include_spread
                    else "NULL::DOUBLE AS spread, NULL::DOUBLE AS spread_max"
                )
                if single_res is not None and single_rank is not None and single_step_s is not None:
                    is_coarse_expr = f"{single_rank >= 4 or single_step_s > pre_step_s}::BOOLEAN"
                    pre_key_expr = (
                        pre_bin_expr
                        if (single_rank < 4 and single_step_s <= pre_step_s)
                        else "CAST(epoch(time_utc) AS BIGINT)"
                    )
                    pre_res_select = (
                        f"{single_rank}::INTEGER AS min_native_rank, "
                        f"{single_step_s}::BIGINT AS native_step_s, "
                        f"count(*)::BIGINT * {single_step_s} AS covered_seconds"
                    )
                    group_by_sql = (
                        "GROUP BY 1"
                        if (single_rank < 4 and single_step_s <= pre_step_s)
                        else "GROUP BY 1, 2"
                    )
                    pre_group_cols = f"{pre_key_expr} AS pre_ep, {is_coarse_expr} AS is_coarse"
                    rank_select_out = f"'{single_res.value}'::VARCHAR AS native_resolution"
                    min_rank_agg = f"{single_rank}::INTEGER AS min_native_rank"
                    finest_step_agg = f"{single_step_s}::BIGINT AS finest_native_step_s"
                else:
                    pre_group_cols = (
                        f"CASE WHEN native_rank < 4 AND native_step_s <= {pre_step_s} "
                        f"THEN {pre_bin_expr} ELSE CAST(epoch(time_utc) AS BIGINT) END AS pre_ep, "
                        f"(native_rank >= 4 OR native_step_s > {pre_step_s}) AS is_coarse"
                    )
                    pre_res_select = (
                        "min(native_rank) AS min_native_rank, "
                        "min(native_step_s) AS native_step_s, "
                        "sum(native_step_s) AS covered_seconds"
                    )
                    group_by_sql = "GROUP BY 1, 2"
                    rank_select_out = f"{rank_case_sql} AS native_resolution"
                    min_rank_agg = "min(min_native_rank) AS min_native_rank"
                    finest_step_agg = "min(native_step_s) AS finest_native_step_s"
                coarse_mm_sql = (
                    "bool_or(is_coarse AND min_native_rank >= 4 AND "
                    "(ABS(CAST(epoch(min_t) AS BIGINT) - CAST(epoch(bucket_start) AS BIGINT)) "
                    "% native_step_s) != 0)"
                    if has_coarse_slices
                    else "FALSE"
                )
                sql = f"""
                COPY (
                    WITH raw_bars AS (
                        {union_sql}
                    ),
                    pre_grouped AS (
                        SELECT
                            {pre_group_cols},
                            min(time_utc) AS min_t,
                            max(time_utc) AS max_t,
                            arg_min(open, time_utc) AS open,
                            max(high) AS high,
                            min(low) AS low,
                            arg_max(close, time_utc) AS close,
                            {pre_vol_select},
                            {pre_spr_select},
                            {pre_res_select}
                        FROM raw_bars
                        {group_by_sql}
                    ),
                    pre_agg AS (
                        SELECT to_timestamp(pre_ep)::TIMESTAMPTZ AS h_utc, * FROM pre_grouped
                    ),
                    {bucket_join_cte},
                    grouped AS (
                        SELECT
                            bucket_start AS bucket_open_utc,
                            bucket_end,
                            arg_min(open, min_t) AS open,
                            max(high) AS high,
                            min(low) AS low,
                            arg_max(close, max_t) AS close,
                            {out_vol_select},
                            {out_spr_select},
                            {min_rank_agg},
                            {finest_step_agg},
                            sum(covered_seconds) AS covered_seconds,
                            {coarse_mm_sql} AS anchor_mismatch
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
                        {rank_select_out},
                        ({partial_sql}) AS partial,
                        anchor_mismatch
                    FROM grouped
                    ORDER BY time_utc ASC
                ) TO '{out_sql_path}' (FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 25000)
                """
            else:
                sql = _build_exact_asof_copy_sql(
                    union_sql=union_sql,
                    bucketed_cte=raw_join_cte,
                    partial_sql=partial_sql,
                    out_sql_path=out_sql_path,
                    include_volume=include_volume,
                    include_spread=include_spread,
                    single_res=single_res,
                    single_step_s=single_step_s,
                    single_rank=single_rank,
                )
        else:
            step_s = native_step_seconds(target_timeframe)
            direct_phase = _pick_direct_phase(day_start_epochs, step_s)
            if direct_phase is not None:
                # Direct O(N) integer hash grouping when anchor boundaries share one phase;
                # keep output sorted ascending so warm reads prune tail/cursor row groups.
                direct_bin_expr = (
                    f"((CAST(epoch(time_utc) AS BIGINT) - {direct_phase}) // {step_s}) "
                    f"* {step_s} + {direct_phase}"
                )
                vol_agg = (
                    "sum(volume) AS volume" if include_volume else "NULL::DOUBLE AS volume"
                )
                spr_agg = (
                    "arg_max(spread, time_utc) AS spread, max(spread) AS spread_max"
                    if include_spread
                    else "NULL::DOUBLE AS spread, NULL::DOUBLE AS spread_max"
                )
                if single_res is not None and single_rank is not None and single_step_s is not None:
                    res_agg = f"count(*)::BIGINT * {single_step_s} AS covered_seconds"
                    res_select = f"'{single_res.value}'::VARCHAR AS native_resolution"
                    if has_coarse_slices:
                        mismatch_sql = (
                            f"bool_or(ABS(CAST(epoch(time_utc) AS BIGINT) - ({direct_bin_expr})) "
                            f"% {single_step_s} != 0)"
                        )
                    else:
                        mismatch_sql = "FALSE"
                else:
                    res_agg = (
                        "min(native_rank) AS min_native_rank, "
                        "sum(native_step_s) AS covered_seconds"
                    )
                    res_select = f"{rank_case_sql} AS native_resolution"
                    mismatch_sql = (
                        f"""bool_or(
                                    CASE
                                        WHEN native_rank >= 4 THEN
                                            ABS(CAST(epoch(time_utc) AS BIGINT)
                                                - ({direct_bin_expr}))
                                            % native_step_s != 0
                                        ELSE FALSE
                                    END
                                )"""
                        if has_coarse_slices
                        else "FALSE"
                    )
                sql = f"""
                COPY (
                    WITH raw_bars AS (
                        {union_sql}
                    ),
                    grouped AS (
                        SELECT
                            {direct_bin_expr} AS b_ep,
                            arg_min(open, time_utc) AS open,
                            max(high) AS high,
                            min(low) AS low,
                            arg_max(close, time_utc) AS close,
                            {vol_agg},
                            {spr_agg},
                            {res_agg},
                            {mismatch_sql} AS anchor_mismatch
                        FROM raw_bars
                        GROUP BY 1
                    )
                    SELECT
                        to_timestamp(b_ep)::TIMESTAMPTZ AS time_utc,
                        open,
                        high,
                        low,
                        close,
                        volume,
                        spread,
                        spread_max,
                        {res_select},
                        (covered_seconds < {step_s}) AS partial,
                        anchor_mismatch
                    FROM grouped
                    ORDER BY b_ep ASC
                ) TO '{out_sql_path}' (FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 25000)
                """
            else:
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
                sql = _build_exact_asof_copy_sql(
                    union_sql=union_sql,
                    bucketed_cte=bucketed_cte,
                    partial_sql=partial_sql,
                    out_sql_path=out_sql_path,
                    include_volume=include_volume,
                    include_spread=include_spread,
                    single_res=single_res,
                    single_step_s=single_step_s,
                    single_rank=single_rank,
                )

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


def _build_exact_asof_copy_sql(
    *,
    union_sql: str,
    bucketed_cte: str,
    partial_sql: str,
    out_sql_path: str,
    include_volume: bool = True,
    include_spread: bool = True,
    single_res: Timeframe | None = None,
    single_step_s: int | None = None,
    single_rank: int | None = None,
) -> str:
    vol_agg = (
        "CASE WHEN count(volume) = 0 THEN NULL ELSE sum(volume) END AS volume"
        if include_volume
        else "NULL::DOUBLE AS volume"
    )
    spr_agg = (
        "arg_max(spread, bucketed.time_utc) AS spread, max(spread) AS spread_max"
        if include_spread
        else "NULL::DOUBLE AS spread, NULL::DOUBLE AS spread_max"
    )
    if single_res is not None and single_step_s is not None and single_rank is not None:
        res_sql = (
            f"'{single_res.value}'::VARCHAR AS native_resolution,\n"
            f"                {single_step_s}::BIGINT AS finest_native_step_s,\n"
            f"                count(*)::BIGINT * {single_step_s} AS covered_seconds,\n"
            + (
                f"                bool_or((ABS(CAST(epoch(bucketed.time_utc) AS BIGINT) "
                f"- CAST(epoch(bucket_start) AS BIGINT)) % {single_step_s}) != 0) "
                "AS anchor_mismatch"
                if single_rank >= 4
                else "                FALSE AS anchor_mismatch"
            )
        )
    else:
        res_sql = """arg_min(native_res, native_rank) AS native_resolution,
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
                ) AS anchor_mismatch"""

    return f"""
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
                {vol_agg},
                {spr_agg},
                {res_sql}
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
    ) TO '{out_sql_path}' (FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 25000)
    """


def read_native_1m_window_duckdb(
    *,
    store: DuckDBMarketStore,
    symbol: str,
    anchor: DailyCandleAnchor,
    data_version: int,
    spans: list[CoverageSpan],
    unavailable_ranges: list[UnavailableRange],
    slices: list[PlannedSourceSlice],
    from_utc: datetime | None = None,
    to_utc: datetime | None = None,
    before_utc: datetime | None = None,
    limit: int = 2000,
) -> ColumnarCandles:
    """Read native 1m bars via `(year, month)` partition pruning without copying history."""
    all_files = store.resolve_glob_files(store.symbol_resolution_glob(symbol, Timeframe.M1))
    before_bound = before_utc - timedelta(microseconds=1) if before_utc is not None else None
    if before_bound is not None and to_utc is not None:
        effective_to: datetime | None = min(before_bound, to_utc)
    else:
        effective_to = before_bound if before_bound is not None else to_utc
    candidate_files = _prune_files_for_window(all_files, from_utc, effective_to)
    if not candidate_files:
        return ColumnarCandles(
            symbol=symbol,
            timeframe=Timeframe.M1,
            anchor=anchor,
            data_version=data_version,
            count=0,
            has_more_left=False,
            native_resolution_by_range=spans,
            unavailable_ranges=unavailable_ranges,
        )

    cols = _inspect_parquet_columns_fast(candidate_files)
    vol_expr = "volume" if "volume" in cols else "NULL::DOUBLE AS volume"
    spr_expr = "spread" if "spread" in cols else "NULL::DOUBLE AS spread"
    has_active = "is_active" in cols

    order_desc = before_utc is not None or from_utc is None
    where_parts: list[str] = []
    if from_utc is not None:
        where_parts.append("time_utc >= ?")
    if to_utc is not None:
        where_parts.append("time_utc <= ?")
    if before_utc is not None:
        where_parts.append("time_utc < ?")
    if has_active:
        where_parts.append("COALESCE(is_active, TRUE) = TRUE")
    where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""

    def _bound_params(file_batch: list[str]) -> list[Any]:
        p: list[Any] = [file_batch]
        if from_utc is not None:
            p.append(ensure_utc(from_utc))
        if to_utc is not None:
            p.append(ensure_utc(to_utc))
        if before_utc is not None:
            p.append(ensure_utc(before_utc))
        return p

    # Walk backward by whole (year, month) groups so multi-source partitions stay ordered
    month_groups: list[list[str]] = []
    cur_ym_key: tuple[int, int] | None = None
    for path in candidate_files:
        m = _YEAR_MONTH_RE.search(path)
        ym_key = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
        if not month_groups or ym_key != cur_ym_key:
            month_groups.append([path])
            cur_ym_key = ym_key
        else:
            month_groups[-1].append(path)

    arrow_tbl: pa.Table | None = None
    has_more_left = False

    with store.connect() as conn:
        if order_desc and from_utc is None:
            collected: list[pa.Table] = []
            collected_rows = 0
            idx = len(month_groups)
            batch_size = 2
            while idx > 0 and collected_rows <= limit:
                start_idx = max(0, idx - batch_size)
                batch = [f for grp in month_groups[start_idx:idx] for f in grp]
                remaining = (limit + 1) - collected_rows
                sql = f"""
                SELECT
                    CAST(epoch(time_utc) AS BIGINT) AS ts_sec,
                    open,
                    high,
                    low,
                    close,
                    {vol_expr},
                    {spr_expr}
                FROM read_parquet(?, union_by_name = true)
                {where_sql}
                ORDER BY time_utc DESC
                LIMIT {remaining}
                """
                part_tbl = conn.sql(sql, params=_bound_params(batch)).to_arrow_table()
                if part_tbl.num_rows > 0:
                    collected.append(part_tbl)
                    collected_rows += part_tbl.num_rows
                idx = start_idx
                batch_size = 6

            if collected:
                merged = pa.concat_tables(collected) if len(collected) > 1 else collected[0]
                has_more_left = merged.num_rows > limit
                if merged.num_rows > limit:
                    merged = merged.slice(0, limit)
                indices = pa.array(list(range(merged.num_rows - 1, -1, -1)), type=pa.int64())
                arrow_tbl = merged.take(indices)
        else:
            sql = f"""
            SELECT
                CAST(epoch(time_utc) AS BIGINT) AS ts_sec,
                open,
                high,
                low,
                close,
                {vol_expr},
                {spr_expr}
            FROM read_parquet(?, union_by_name = true)
            {where_sql}
            ORDER BY time_utc ASC
            LIMIT {limit + 1}
            """
            arrow_tbl = conn.sql(sql, params=_bound_params(candidate_files)).to_arrow_table()
            if arrow_tbl.num_rows > limit:
                arrow_tbl = arrow_tbl.slice(0, limit)
            if arrow_tbl.num_rows > 0 and from_utc is not None and slices:
                has_more_left = ensure_utc(from_utc) > min(s.start_utc for s in slices)

    if arrow_tbl is None or arrow_tbl.num_rows == 0:
        return ColumnarCandles(
            symbol=symbol,
            timeframe=Timeframe.M1,
            anchor=anchor,
            data_version=data_version,
            count=0,
            has_more_left=False,
            native_resolution_by_range=spans,
            unavailable_ranges=unavailable_ranges,
        )

    data = arrow_tbl.to_pydict()
    times = [int(v) for v in data.get("ts_sec", [])]
    n = len(times)
    spreads = [float(v) if v is not None else None for v in data.get("spread", [])]
    return ColumnarCandles(
        symbol=symbol,
        timeframe=Timeframe.M1,
        anchor=anchor,
        data_version=data_version,
        count=n,
        has_more_left=has_more_left,
        time=times,
        open=[float(v) for v in data.get("open", [])],
        high=[float(v) for v in data.get("high", [])],
        low=[float(v) for v in data.get("low", [])],
        close=[float(v) for v in data.get("close", [])],
        volume=[float(v) if v is not None else None for v in data.get("volume", [])],
        spread=spreads,
        spread_max=list(spreads),
        partial=[False] * n,
        anchor_mismatch=[False] * n,
        forming=[False] * n,
        native_resolution=[Timeframe.M1.value] * n,
        native_resolution_by_range=spans,
        unavailable_ranges=unavailable_ranges,
    )


_CACHE_READ_COLUMNS: list[str] = [
    "time_utc",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "spread",
    "spread_max",
    "partial",
    "anchor_mismatch",
    "native_resolution",
]


def _arrow_table_to_columnar(
    *,
    table: pa.Table,
    symbol: str,
    timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    data_version: int,
    has_more_left: bool,
    spans: list[CoverageSpan],
    unavailable_ranges: list[UnavailableRange],
) -> ColumnarCandles:
    times_col = table["time_utc"]
    ts_list: list[int] = (
        pc.cast(times_col, pa.timestamp("s", tz="UTC")).cast(pa.int64()).to_pylist()
    )
    return ColumnarCandles(
        symbol=symbol,
        timeframe=timeframe,
        anchor=anchor,
        data_version=data_version,
        count=len(ts_list),
        has_more_left=has_more_left,
        time=ts_list,
        open=table["open"].to_pylist(),
        high=table["high"].to_pylist(),
        low=table["low"].to_pylist(),
        close=table["close"].to_pylist(),
        volume=table["volume"].to_pylist(),
        spread=table["spread"].to_pylist(),
        spread_max=table["spread_max"].to_pylist(),
        partial=table["partial"].to_pylist(),
        anchor_mismatch=table["anchor_mismatch"].to_pylist(),
        forming=[False] * len(ts_list),
        native_resolution=table["native_resolution"].to_pylist(),
        native_resolution_by_range=spans,
        unavailable_ranges=unavailable_ranges,
    )


def _try_read_sorted_parquet_pyarrow(
    *,
    cache_path: Path,
    symbol: str,
    timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    data_version: int,
    spans: list[CoverageSpan],
    unavailable_ranges: list[UnavailableRange],
    from_s: datetime | None,
    to_s: datetime | None,
    before_s: datetime | None,
    limit: int,
    order_desc: bool,
) -> ColumnarCandles | None:
    """Fast O(log R) row-group pruning reader for ascending sorted Parquet caches."""
    try:
        with pq.ParquetFile(cache_path) as pf:
            n_rgs = pf.num_row_groups
            if n_rgs == 0:
                return ColumnarCandles(
                    symbol=symbol,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    count=0,
                    has_more_left=False,
                    native_resolution_by_range=spans,
                    unavailable_ranges=unavailable_ranges,
                )

            time_idx = pf.schema_arrow.get_field_index("time_utc")
            if time_idx < 0:
                return None

            meta = pf.metadata
            rg_bounds: list[tuple[int, datetime, datetime]] = []
            prev_max: datetime | None = None
            for rg_idx in range(n_rgs):
                col_meta = meta.row_group(rg_idx).column(time_idx)
                stats = col_meta.statistics
                if stats is None or not stats.has_min_max or stats.min is None or stats.max is None:
                    return None
                rg_min = ensure_utc(stats.min)
                rg_max = ensure_utc(stats.max)
                if prev_max is not None and rg_min < prev_max:
                    return None
                prev_max = rg_max
                rg_bounds.append((rg_idx, rg_min, rg_max))

            global_min = rg_bounds[0][1]
            cand_rgs = [
                item
                for item in rg_bounds
                if not (
                    (from_s is not None and item[2] < from_s)
                    or (to_s is not None and item[1] > to_s)
                    or (before_s is not None and item[1] >= before_s)
                )
            ]
            if not cand_rgs:
                return ColumnarCandles(
                    symbol=symbol,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    count=0,
                    has_more_left=False,
                    native_resolution_by_range=spans,
                    unavailable_ranges=unavailable_ranges,
                )

            def _read_filtered_rg(rg_idx: int, rg_min: datetime, rg_max: datetime) -> pa.Table:
                tbl = pf.read_row_group(rg_idx, columns=_CACHE_READ_COLUMNS)
                t_col = tbl["time_utc"]
                mask: pa.Array | None = None
                if from_s is not None and rg_min < from_s:
                    m = pc.greater_equal(t_col, pa.scalar(from_s, type=t_col.type))
                    mask = m if mask is None else pc.and_(mask, m)
                if to_s is not None and rg_max > to_s:
                    m = pc.less_equal(t_col, pa.scalar(to_s, type=t_col.type))
                    mask = m if mask is None else pc.and_(mask, m)
                if before_s is not None and rg_max >= before_s:
                    m = pc.less(t_col, pa.scalar(before_s, type=t_col.type))
                    mask = m if mask is None else pc.and_(mask, m)
                return tbl.filter(mask) if mask is not None else tbl

            chunks: list[pa.Table] = []
            total_rows = 0
            if order_desc:
                for rg_idx, rg_min, rg_max in reversed(cand_rgs):
                    chunk = _read_filtered_rg(rg_idx, rg_min, rg_max)
                    if chunk.num_rows > 0:
                        chunks.append(chunk)
                        total_rows += chunk.num_rows
                        if total_rows > limit:
                            break
                if not chunks:
                    return ColumnarCandles(
                        symbol=symbol,
                        timeframe=timeframe,
                        anchor=anchor,
                        data_version=data_version,
                        count=0,
                        has_more_left=False,
                        native_resolution_by_range=spans,
                        unavailable_ranges=unavailable_ranges,
                    )
                chunks.reverse()
                combined = pa.concat_tables(chunks) if len(chunks) > 1 else chunks[0]
                has_more_left = total_rows > limit
                if total_rows > limit:
                    combined = combined.slice(total_rows - limit, limit)
            else:
                for rg_idx, rg_min, rg_max in cand_rgs:
                    chunk = _read_filtered_rg(rg_idx, rg_min, rg_max)
                    if chunk.num_rows > 0:
                        chunks.append(chunk)
                        total_rows += chunk.num_rows
                        if total_rows >= limit:
                            break
                if not chunks:
                    return ColumnarCandles(
                        symbol=symbol,
                        timeframe=timeframe,
                        anchor=anchor,
                        data_version=data_version,
                        count=0,
                        has_more_left=False,
                        native_resolution_by_range=spans,
                        unavailable_ranges=unavailable_ranges,
                    )
                combined = pa.concat_tables(chunks) if len(chunks) > 1 else chunks[0]
                if total_rows > limit:
                    combined = combined.slice(0, limit)
                has_more_left = bool(
                    combined.num_rows > 0 and from_s is not None and global_min < from_s
                )
    except (OSError, pa.ArrowInvalid):
        return None

    return _arrow_table_to_columnar(
        table=combined,
        symbol=symbol,
        timeframe=timeframe,
        anchor=anchor,
        data_version=data_version,
        has_more_left=has_more_left,
        spans=spans,
        unavailable_ranges=unavailable_ranges,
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
    from_s = ensure_utc(from_utc) if from_utc is not None else None
    to_s = ensure_utc(to_utc) if to_utc is not None else None
    before_s = ensure_utc(before_utc) if before_utc is not None else None
    order_desc = before_utc is not None or from_utc is None

    if (from_s is not None and to_s is not None and from_s > to_s) or (
        from_s is not None and before_s is not None and from_s >= before_s
    ):
        return ColumnarCandles(
            symbol=symbol,
            timeframe=timeframe,
            anchor=anchor,
            data_version=data_version,
            count=0,
            has_more_left=False,
            native_resolution_by_range=spans,
            unavailable_ranges=unavailable_ranges,
        )

    fast_result = _try_read_sorted_parquet_pyarrow(
        cache_path=cache_path,
        symbol=symbol,
        timeframe=timeframe,
        anchor=anchor,
        data_version=data_version,
        spans=spans,
        unavailable_ranges=unavailable_ranges,
        from_s=from_s,
        to_s=to_s,
        before_s=before_s,
        limit=limit,
        order_desc=order_desc,
    )
    if fast_result is not None:
        return fast_result

    where_parts: list[str] = []
    params: list[Any] = [cache_path.as_posix()]
    if from_s is not None:
        where_parts.append("time_utc >= ?")
        params.append(from_s)
    if to_s is not None:
        where_parts.append("time_utc <= ?")
        params.append(to_s)
    if before_s is not None:
        where_parts.append("time_utc < ?")
        params.append(before_s)

    where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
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
        indices = pa.array(list(range(arrow_tbl.num_rows - 1, -1, -1)), type=pa.int64())
        arrow_tbl = arrow_tbl.take(indices)
    else:
        if total_fetched > limit:
            arrow_tbl = arrow_tbl.slice(0, limit)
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
        forming=[False] * len(times),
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
