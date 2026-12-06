"""Priority-based overlap reconciliation and source seam calculation."""

from __future__ import annotations

import os
import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore


def reconcile_symbol_overlaps(
    symbol: str,
    *,
    store: DuckDBMarketStore,
    catalog: DataCatalogRepository,
    staging_root: Path,
) -> None:
    """Resolve overlapping sources per `(symbol, native_resolution)` by source priority.

    Higher priority wins (`is_active = True`); losing rows remain in their source Parquet
    files marked `is_active = False` so no market data is ever silently deleted.
    """
    segments = catalog.get_segments_for_symbol(symbol)
    if not segments:
        return

    sources = {str(s["id"]): s for s in catalog.list_sources_for_symbol(symbol)}
    resolutions = sorted({seg.native_resolution for seg in segments}, key=lambda r: r.value)

    for res in resolutions:
        res_dir = store.resolution_dir(symbol, res)
        if not res_dir.exists():
            continue

        # Walk each year=/month= directory
        month_dirs = sorted(
            p for p in res_dir.glob("year=*/month=*") if p.is_dir()
        )
        active_counts_by_source: dict[str, int] = {}

        for m_dir in month_dirs:
            part_files = sorted(m_dir.glob("part-*.parquet"))
            if not part_files:
                continue

            if len(part_files) == 1:
                pf = part_files[0]
                _ensure_single_file_active(pf, staging_root, active_counts_by_source)
                continue

            # Multiple sources exist in this (year, month) partition: resolve per time_utc
            # Winner is highest source priority, tie-broken by most recent imported_at.
            file_strs = [f.as_posix() for f in part_files]
            with store.connect() as conn:
                try:
                    conn.execute(
                        "CREATE OR REPLACE TEMP TABLE src_prio "
                        "(source_id VARCHAR, priority INTEGER, imported_at VARCHAR);"
                    )
                    for sid, sdata in sources.items():
                        conn.execute(
                            "INSERT INTO src_prio VALUES (?, ?, ?);",
                            [sid, int(sdata["priority"]), str(sdata["imported_at"])],
                        )
                    conn.execute(
                        """
                        CREATE OR REPLACE TEMP TABLE ranked AS
                        SELECT p.*,
                               ROW_NUMBER() OVER (
                                   PARTITION BY p.time_utc
                                   ORDER BY COALESCE(sp.priority, 0) DESC,
                                            COALESCE(sp.imported_at, '') DESC,
                                            p.source_id DESC
                               ) AS rn
                        FROM read_parquet(?, union_by_name = true) p
                        LEFT JOIN src_prio sp ON sp.source_id = p.source_id;
                        """,
                        [file_strs],
                    )
                    for pf in part_files:
                        sid_guess = pf.stem.removeprefix("part-")
                        rows = conn.execute(
                            """
                            SELECT time_utc, open, high, low, close, volume, spread,
                                   bid_open, bid_high, bid_low, bid_close,
                                   ask_open, ask_high, ask_low, ask_close,
                                   source_id, (rn = 1) AS is_active
                            FROM ranked
                            WHERE source_id = ?
                            ORDER BY time_utc ASC;
                            """,
                            [sid_guess],
                        ).fetchall()
                        if not rows:
                            continue
                        active_in_file = sum(1 for r in rows if bool(r[-1]))
                        active_counts_by_source[sid_guess] = (
                            active_counts_by_source.get(sid_guess, 0) + active_in_file
                        )
                        _rewrite_partition_rows_atomic(pf, rows, staging_root)
                finally:
                    conn.execute("DROP TABLE IF EXISTS ranked;")
                    conn.execute("DROP TABLE IF EXISTS src_prio;")

        # Update segment is_active flags (True if at least 1 active row remains for that source+res)
        for seg in segments:
            if seg.native_resolution != res:
                continue
            has_active = active_counts_by_source.get(seg.source_id, 0) > 0
            catalog.update_segment_active_state(seg.segment_id, has_active)


def _ensure_single_file_active(
    pf: Path,
    staging_root: Path,
    active_counts_by_source: dict[str, int],
) -> None:
    """Fast-path check for single-source month partitions: only rewrite if any row is inactive."""
    meta = pq.read_metadata(pf)
    sid = pf.stem.removeprefix("part-")
    if meta.num_rows == 0:
        return
    active_counts_by_source[sid] = active_counts_by_source.get(sid, 0) + meta.num_rows
    active_only = pq.read_table(pf, columns=["is_active"])
    false_count = sum(1 for val in active_only.column("is_active").to_pylist() if not bool(val))
    if false_count == 0:
        return
    table = pq.read_table(pf)
    updated_col = pa.array([True] * table.num_rows, type=pa.bool_())
    idx = table.schema.get_field_index("is_active")
    updated = table.set_column(idx, "is_active", updated_col)
    tmp_file = staging_root / f"reconcile-{uuid.uuid4().hex}.parquet"
    tmp_file.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(updated, tmp_file, compression="snappy")
    os.replace(tmp_file, pf)


def _rewrite_partition_rows_atomic(
    pf: Path,
    rows: list[tuple[Any, ...]],
    staging_root: Path,
) -> None:
    columns_data: dict[str, list[Any]] = {
        field.name: [] for field in PARQUET_ARROW_SCHEMA
    }
    for row in rows:
        columns_data["time_utc"].append(ensure_utc(row[0], assume_utc_if_naive=True))
        columns_data["open"].append(row[1])
        columns_data["high"].append(row[2])
        columns_data["low"].append(row[3])
        columns_data["close"].append(row[4])
        columns_data["volume"].append(row[5])
        columns_data["spread"].append(row[6])
        columns_data["bid_open"].append(row[7])
        columns_data["bid_high"].append(row[8])
        columns_data["bid_low"].append(row[9])
        columns_data["bid_close"].append(row[10])
        columns_data["ask_open"].append(row[11])
        columns_data["ask_high"].append(row[12])
        columns_data["ask_low"].append(row[13])
        columns_data["ask_close"].append(row[14])
        columns_data["source_id"].append(row[15])
        columns_data["is_active"].append(bool(row[16]))

    table = pa.table(columns_data, schema=PARQUET_ARROW_SCHEMA)
    tmp_file = staging_root / f"reconcile-{uuid.uuid4().hex}.parquet"
    tmp_file.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, tmp_file, compression="snappy")
    os.replace(tmp_file, pf)


def compute_and_store_seams(
    symbol: str,
    *,
    store: DuckDBMarketStore,
    catalog: DataCatalogRepository,
) -> list[dict[str, Any]]:
    """Measure seams where different sources join or overlap for `symbol`."""
    segments = sorted(
        catalog.get_segments_for_symbol(symbol),
        key=lambda s: (s.start_utc, -s.priority),
    )
    if len(segments) < 2:
        catalog.replace_seams_for_symbol(symbol, [])
        return []

    seams: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str, str, str]] = set()

    for i in range(len(segments) - 1):
        left = segments[i]
        right = segments[i + 1]
        if left.source_id == right.source_id:
            continue
        pair_key = (
            left.source_id,
            right.source_id,
            left.native_resolution.value,
            right.native_resolution.value,
        )
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)

        seam = _measure_pair_seam(
            symbol=symbol,
            left_source_id=left.source_id,
            right_source_id=right.source_id,
            left_res=left.native_resolution,
            right_res=right.native_resolution,
            left_start=left.start_utc,
            left_end=left.end_utc,
            right_start=right.start_utc,
            right_end=right.end_utc,
            store=store,
        )
        seams.append(seam)

    catalog.replace_seams_for_symbol(symbol, seams)
    return seams


def _source_files_for_res(
    store: DuckDBMarketStore,
    symbol: str,
    res: Timeframe,
    source_id: str,
) -> list[str]:
    res_dir = store.resolution_dir(symbol, res)
    if not res_dir.exists():
        return []
    return sorted(p.as_posix() for p in res_dir.glob(f"year=*/month=*/part-{source_id}.parquet"))


def _measure_pair_seam(
    *,
    symbol: str,
    left_source_id: str,
    right_source_id: str,
    left_res: Timeframe,
    right_res: Timeframe,
    left_start: datetime,
    left_end: datetime,
    right_start: datetime,
    right_end: datetime,
    store: DuckDBMarketStore,
) -> dict[str, Any]:
    left_files = _source_files_for_res(store, symbol, left_res, left_source_id)
    right_files = _source_files_for_res(store, symbol, right_res, right_source_id)
    seam_id = f"seam-{uuid.uuid4().hex[:12]}"

    overlap_start = max(left_start, right_start)
    overlap_end = min(left_end, right_end)

    if overlap_start <= overlap_end and left_files and right_files:
        # Measure overlap price difference directly at matching bar timestamps or hourly buckets
        bucket_sec = max(
            left_res.duration_seconds or 86400,
            right_res.duration_seconds or 86400,
        )
        with store.connect() as conn:
            row = conn.execute(
                f"""
                WITH l AS (
                    SELECT time_bucket(INTERVAL '{bucket_sec} seconds', time_utc) AS bt,
                           LAST(close ORDER BY time_utc) AS l_close
                    FROM read_parquet(?, union_by_name = true)
                    WHERE time_utc >= ? AND time_utc <= ?
                    GROUP BY 1
                ),
                r AS (
                    SELECT time_bucket(INTERVAL '{bucket_sec} seconds', time_utc) AS bt,
                           LAST(close ORDER BY time_utc) AS r_close
                    FROM read_parquet(?, union_by_name = true)
                    WHERE time_utc >= ? AND time_utc <= ?
                    GROUP BY 1
                )
                SELECT COUNT(*) AS cnt,
                       MAX(ABS(l.l_close - r.r_close)) AS max_diff,
                       AVG(ABS(l.l_close - r.r_close)) AS mean_diff
                FROM l
                JOIN r ON l.bt = r.bt;
                """,
                [left_files, overlap_start, overlap_end, right_files, overlap_start, overlap_end],
            ).fetchone()

        cnt = int(row[0]) if row and row[0] is not None else 0
        max_d = round(float(row[1]), 6) if row and row[1] is not None else None
        mean_d = round(float(row[2]), 6) if row and row[2] is not None else None
        return {
            "id": seam_id,
            "left_source_id": left_source_id,
            "right_source_id": right_source_id,
            "left_resolution": left_res.value,
            "right_resolution": right_res.value,
            "seam_time_utc": format_iso_utc(overlap_start),
            "overlap_start_utc": format_iso_utc(overlap_start),
            "overlap_end_utc": format_iso_utc(overlap_end),
            "overlap_bars": cnt,
            "max_price_diff": max_d,
            "mean_abs_price_diff": mean_d,
            "gap_seconds": 0,
            "notes": (
                f"Overlapping transition ({left_res.value} vs {right_res.value}) "
                f"with {cnt} matched comparison bucket(s)."
            ),
        }

    # Non-overlapping boundary seam: compare last close of left vs first open of right
    gap_sec = max(0, int((right_start - left_end).total_seconds()))
    boundary_diff: float | None = None
    if left_files and right_files:
        with store.connect() as conn:
            l_row = conn.execute(
                "SELECT close FROM read_parquet(?, union_by_name = true) "
                "ORDER BY time_utc DESC LIMIT 1;",
                [left_files],
            ).fetchone()
            r_row = conn.execute(
                "SELECT open FROM read_parquet(?, union_by_name = true) "
                "ORDER BY time_utc ASC LIMIT 1;",
                [right_files],
            ).fetchone()
            if l_row and r_row:
                boundary_diff = round(abs(float(r_row[0]) - float(l_row[0])), 6)

    return {
        "id": seam_id,
        "left_source_id": left_source_id,
        "right_source_id": right_source_id,
        "left_resolution": left_res.value,
        "right_resolution": right_res.value,
        "seam_time_utc": format_iso_utc(right_start),
        "overlap_start_utc": None,
        "overlap_end_utc": None,
        "overlap_bars": 0,
        "max_price_diff": boundary_diff,
        "mean_abs_price_diff": boundary_diff,
        "gap_seconds": gap_sec,
        "notes": (
            f"Boundary transition ({left_res.value} -> {right_res.value}); "
            f"gap={gap_sec}s, boundary price diff={boundary_diff}."
        ),
    }


def clean_empty_parent_dirs(base_dir: Path) -> None:
    """Remove empty directories beneath `base_dir` safely."""
    if not base_dir.exists():
        return
    for root, dirs, files in os.walk(base_dir, topdown=False):
        if not dirs and not files:
            shutil.rmtree(root, ignore_errors=True)
