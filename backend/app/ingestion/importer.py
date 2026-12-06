"""Streaming, cancel-safe, atomic historical market data importer."""

from __future__ import annotations

import asyncio
import csv
import heapq
import logging
import os
import shutil
import threading
import uuid
from collections import deque
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from app.core.constants import IMPORTER_VERSION, WS_CHANNEL_DATA_IMPORT
from app.core.errors import BadRequestError, NotFoundError
from app.core.paths import KandelaPaths
from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc, utc_now, utc_now_ms
from app.db.repositories import DataCatalogRepository
from app.ingestion.detector import (
    _build_column_mapping,
    _detect_decimal_separator,
    _detect_delimiter,
    _looks_like_header,
    compute_file_sha256,
    infer_resolution_from_deltas,
    parse_float_value,
)
from app.ingestion.gap_reports import KnownGapAnnotation, parse_histdata_gap_report
from app.ingestion.models import (
    BarTimestampConvention,
    ColumnMapping,
    ImportFileConfig,
    ImportJobRequest,
)
from app.ingestion.reconciler import compute_and_store_seams, reconcile_symbol_overlaps
from app.ingestion.timezone_utils import LocalToUtcConverter
from app.instruments.models import Instrument
from app.instruments.registry import InstrumentRegistry
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.validation.engine import (
    BarInputRow,
    StreamingSegmentValidator,
)
from app.validation.models import IssueSeverity, IssueType, QuarantinedRowRecord

logger = logging.getLogger("kandeladesk.ingestion.importer")

CHUNK_FLUSH_SIZE = 25_000
REGIME_SWITCH_STREAK = 5
MICRO_REWIND_WINDOW = timedelta(minutes=10)

WsBroadcastFn = Callable[[dict[str, Any]], Awaitable[None]]


class ImportCancelledError(Exception):
    """Raised internally when a user cancels an active import job."""


@dataclass(slots=True)
class _StagedSegmentMeta:
    segment_id: str
    symbol: str
    native_resolution: Timeframe
    start_utc: datetime
    end_utc: datetime
    row_count: int
    validator_result: Any
    staged_files: list[tuple[Path, Path]]  # (staged_parquet, target_parquet)


class _PartitionedParquetStageWriter:
    """Streams bars into monthly Parquet files inside a staging directory in bounded RAM."""

    def __init__(
        self,
        *,
        staging_dir: Path,
        market_dir: Path,
        symbol: str,
        resolution: Timeframe,
        source_id: str,
    ) -> None:
        self._staging_dir = staging_dir
        self._market_dir = market_dir
        self._symbol = symbol
        self._resolution = resolution
        self._source_id = source_id

        self._writers: dict[tuple[int, int], pq.ParquetWriter] = {}
        self._paths: dict[tuple[int, int], tuple[Path, Path]] = {}
        self._buffers: dict[tuple[int, int], list[BarInputRow]] = {}
        self._buffered_count = 0

    def append(self, bar: BarInputRow) -> None:
        key = (bar.time_utc.year, bar.time_utc.month)
        buf = self._buffers.setdefault(key, [])
        buf.append(bar)
        self._buffered_count += 1
        if self._buffered_count >= CHUNK_FLUSH_SIZE:
            self.flush()

    def _get_or_open_writer(self, key: tuple[int, int]) -> pq.ParquetWriter:
        existing = self._writers.get(key)
        if existing is not None:
            return existing
        year, month = key
        res_folder = (
            "timeframe_base=1m"
            if self._resolution == Timeframe.M1
            else f"resolution={self._resolution.value}"
        )
        rel = Path(self._symbol) / res_folder / f"year={year:04d}" / f"month={month:02d}"
        staged_path = self._staging_dir / rel / f"part-{self._source_id}.parquet"
        target_path = self._market_dir / rel / f"part-{self._source_id}.parquet"
        staged_path.parent.mkdir(parents=True, exist_ok=True)
        writer = pq.ParquetWriter(staged_path, PARQUET_ARROW_SCHEMA, compression="snappy")
        self._writers[key] = writer
        self._paths[key] = (staged_path, target_path)
        return writer

    def flush(self) -> None:
        for key, rows in list(self._buffers.items()):
            if not rows:
                continue
            writer = self._get_or_open_writer(key)
            table = _bars_to_arrow_table(rows, self._source_id)
            writer.write_table(table)
            rows.clear()
        self._buffered_count = 0

    def close(self) -> list[tuple[Path, Path]]:
        self.flush()
        for writer in self._writers.values():
            writer.close()
        self._writers.clear()
        return list(self._paths.values())


def _bars_to_arrow_table(rows: list[BarInputRow], source_id: str) -> pa.Table:
    n = len(rows)
    return pa.table(
        {
            "time_utc": pa.array([r.time_utc for r in rows], type=pa.timestamp("us", tz="UTC")),
            "open": pa.array([r.open for r in rows], type=pa.float64()),
            "high": pa.array([r.high for r in rows], type=pa.float64()),
            "low": pa.array([r.low for r in rows], type=pa.float64()),
            "close": pa.array([r.close for r in rows], type=pa.float64()),
            "volume": pa.array([r.volume for r in rows], type=pa.float64()),
            "spread": pa.array([r.spread for r in rows], type=pa.float64()),
            "bid_open": pa.array([r.bid_open for r in rows], type=pa.float64()),
            "bid_high": pa.array([r.bid_high for r in rows], type=pa.float64()),
            "bid_low": pa.array([r.bid_low for r in rows], type=pa.float64()),
            "bid_close": pa.array([r.bid_close for r in rows], type=pa.float64()),
            "ask_open": pa.array([r.ask_open for r in rows], type=pa.float64()),
            "ask_high": pa.array([r.ask_high for r in rows], type=pa.float64()),
            "ask_low": pa.array([r.ask_low for r in rows], type=pa.float64()),
            "ask_close": pa.array([r.ask_close for r in rows], type=pa.float64()),
            "source_id": pa.array([source_id] * n, type=pa.string()),
            "is_active": pa.array([True] * n, type=pa.bool_()),
        },
        schema=PARQUET_ARROW_SCHEMA,
    )


def clean_orphaned_staging_dirs(staging_dir: Path) -> int:
    """Remove any leftover staging folders left behind by an abrupt crash or kill."""
    if not staging_dir.exists():
        return 0
    removed = 0
    for entry in staging_dir.iterdir():
        if entry.is_dir():
            shutil.rmtree(entry, ignore_errors=True)
            removed += 1
    return removed


def _select_primary_row_for_timestamp(
    rows: list[tuple[BarInputRow, float]],
    stats_out: dict[str, int] | None = None,
) -> tuple[tuple[BarInputRow, float], list[tuple[BarInputRow, float]]]:
    """Select active bar + trailing duplicate/conflict rows for one UTC timestamp.

    Rule 2B (verified against Exness 5m UTC reference):
    - Exact OHLC duplicates keep the first chronological row; others emit as exact duplicates.
    - When differing OHLC conflict rows occur and the first row is flat (`high == low`) while
      a subsequent row has full candle range (`high > low`), promote that unmodified non-flat
      row first and leave the flat row trailing to quarantine as `duplicate_conflict`.
    - Otherwise (first is non-flat, both flat, or neither flat), keep the chronological first
      row and trail conflicting duplicates to quarantine without ever altering prices.
    """
    first_pair = rows[0]
    if len(rows) == 1:
        return first_pair, []

    first_bar = first_pair[0]
    first_ohlc = (first_bar.open, first_bar.high, first_bar.low, first_bar.close)
    primary_idx = 0
    if first_bar.high == first_bar.low:
        for idx, (candidate, _frac) in enumerate(rows[1:], start=1):
            if candidate.high > candidate.low:
                primary_idx = idx
                break

    primary_pair = rows[primary_idx]
    primary_bar = primary_pair[0]
    primary_ohlc = (primary_bar.open, primary_bar.high, primary_bar.low, primary_bar.close)
    extras = [pair for idx, pair in enumerate(rows) if idx != primary_idx]

    if stats_out is not None:
        has_conflict = False
        first_is_flat = first_bar.high == first_bar.low
        saw_nonflat_other = False
        for cand_bar, _ in extras:
            cand_ohlc = (cand_bar.open, cand_bar.high, cand_bar.low, cand_bar.close)
            if cand_ohlc == primary_ohlc:
                stats_out["exact_duplicates"] = stats_out.get("exact_duplicates", 0) + 1
            else:
                has_conflict = True
                stats_out["conflicts_total"] = stats_out.get("conflicts_total", 0) + 1
                if cand_bar.high > cand_bar.low:
                    saw_nonflat_other = True
        if has_conflict:
            if primary_idx != 0:
                stats_out["conflicts_nonflat_promoted"] = (
                    stats_out.get("conflicts_nonflat_promoted", 0) + 1
                )
            elif not first_is_flat and not saw_nonflat_other:
                stats_out["conflicts_first_kept_vs_flat"] = (
                    stats_out.get("conflicts_first_kept_vs_flat", 0) + 1
                )
            elif first_is_flat and not saw_nonflat_other:
                stats_out["conflicts_both_flat"] = stats_out.get("conflicts_both_flat", 0) + 1
            else:
                stats_out["conflicts_neither_flat"] = (
                    stats_out.get("conflicts_neither_flat", 0) + 1
                )
    _ = first_ohlc
    return primary_pair, extras


def _iter_window_sorted_rows(
    row_iter: Iterator[tuple[BarInputRow, float]],
    *,
    rewind_window: timedelta,
    stats_out: dict[str, int] | None = None,
) -> Iterator[tuple[BarInputRow, float]]:
    """Sort small-window out-of-order rewinds cleanly while passing large OOO straight through."""
    pending: dict[datetime, list[tuple[BarInputRow, float]]] = {}
    min_heap: list[datetime] = []
    max_seen_utc: datetime | None = None
    last_flushed_utc: datetime | None = None

    def _emit_timestamp(ts: datetime) -> Iterator[tuple[BarInputRow, float]]:
        nonlocal last_flushed_utc
        bucket = pending.pop(ts)
        last_flushed_utc = ts
        primary, extras = _select_primary_row_for_timestamp(bucket, stats_out=stats_out)
        yield primary
        yield from extras

    for bar, frac in row_iter:
        ts = bar.time_utc
        if last_flushed_utc is not None and ts <= last_flushed_utc:
            if stats_out is not None:
                stats_out["outside_window_ooo"] = stats_out.get("outside_window_ooo", 0) + 1
            yield bar, frac
            continue

        if max_seen_utc is not None and ts < max_seen_utc and stats_out is not None:
            stats_out["rewinds_reordered"] = stats_out.get("rewinds_reordered", 0) + 1

        if max_seen_utc is None or ts > max_seen_utc:
            max_seen_utc = ts

        if ts not in pending:
            pending[ts] = []
            heapq.heappush(min_heap, ts)
        pending[ts].append((bar, frac))

        watermark = max_seen_utc - rewind_window
        while min_heap and min_heap[0] < watermark:
            yield from _emit_timestamp(heapq.heappop(min_heap))

    while min_heap:
        yield from _emit_timestamp(heapq.heappop(min_heap))


def _iter_source_rows(
    cfg: ImportFileConfig,
    instrument: Instrument,
    quarantine_out: list[QuarantinedRowRecord],
) -> Iterator[tuple[BarInputRow, float]]:
    """Yield `(BarInputRow, approx_fraction_complete)` streamingly from CSV/TXT/Parquet."""
    file_path = Path(cfg.file_path).expanduser().resolve()
    size = max(1, file_path.stat().st_size)
    digits = instrument.digits
    converter = LocalToUtcConverter(cfg.source_timezone)

    if file_path.suffix.lower() == ".parquet":
        pf = pq.ParquetFile(file_path)
        cols = list(pf.schema_arrow.names)
        mapping = cfg.column_mapping or _build_column_mapping(cols, has_header=True)
        total_rows = max(1, pf.metadata.num_rows)
        seen = 0
        for rg_idx in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg_idx)
            for rec in tbl.to_pylist():
                seen += 1
                bar = _build_bar_from_dict(
                    row_num=seen,
                    rec=rec,
                    mapping=mapping,
                    converter=converter,
                    cfg=cfg,
                    digits=digits,
                    quarantine_out=quarantine_out,
                )
                if bar is not None:
                    yield bar, min(1.0, seen / total_rows)
        return

    with file_path.open("r", encoding="utf-8", errors="replace") as fh:
        sample = [fh.readline().rstrip("\r\n") for _ in range(15)]
    non_empty = [ln for ln in sample if ln.strip()]
    delim = cfg.delimiter or _detect_delimiter(non_empty, file_path.suffix.lower())
    parsed_sample = [next(csv.reader([ln], delimiter=delim)) for ln in non_empty]
    has_header = cfg.has_header if parsed_sample else True
    if cfg.column_mapping is None and parsed_sample:
        has_header = _looks_like_header(parsed_sample[0])
    dec = cfg.decimal_separator or _detect_decimal_separator(
        parsed_sample[1:] if has_header else parsed_sample, delim
    )

    with file_path.open("rb") as raw_fh:
        # Read via binary wrapper for byte-offset progress while decoding UTF-8 lines
        first_line_bytes = raw_fh.readline()
        if not first_line_bytes:
            return
        first_text = first_line_bytes.decode("utf-8", errors="replace").rstrip("\r\n")
        first_row = next(csv.reader([first_text], delimiter=delim))
        columns = (
            [c.strip() for c in first_row]
            if has_header
            else [f"col_{i}" for i in range(len(first_row))]
        )
        mapping = cfg.column_mapping or _build_column_mapping(columns, has_header)
        col_idx = {name: i for i, name in enumerate(columns)}

        if not has_header:
            raw_fh.seek(0)
            row_num = 0
        else:
            row_num = 1

        while line_b := raw_fh.readline():
            line_str = line_b.decode("utf-8", errors="replace").strip()
            if not line_str:
                continue
            row_num += 1
            row = next(csv.reader([line_str], delimiter=delim))
            rec = {
                col: (row[idx] if idx < len(row) else "")
                for col, idx in col_idx.items()
            }
            bar = _build_bar_from_dict(
                row_num=row_num,
                rec=rec,
                mapping=mapping,
                converter=converter,
                cfg=cfg,
                digits=digits,
                decimal_sep=dec,
                quarantine_out=quarantine_out,
            )
            if bar is not None:
                yield bar, min(1.0, raw_fh.tell() / size)


def _build_bar_from_dict(
    *,
    row_num: int,
    rec: dict[str, Any],
    mapping: ColumnMapping,
    converter: LocalToUtcConverter,
    cfg: ImportFileConfig,
    digits: int,
    decimal_sep: str = ".",
    quarantine_out: list[QuarantinedRowRecord],
) -> BarInputRow | None:
    def _num(col: str | None) -> float | None:
        if not col:
            return None
        val = rec.get(col)
        if val is None:
            return None
        if isinstance(val, (int, float)):
            return float(val)
        s = str(val).strip()
        if not s:
            return None
        return parse_float_value(s, decimal_sep)

    raw_time_str = ""
    raw_time_part: str | None = None
    if mapping.date_column and mapping.time_only_column:
        raw_time_str = str(rec.get(mapping.date_column, "")).strip()
        raw_time_part = str(rec.get(mapping.time_only_column, "")).strip()
    elif mapping.time_column:
        raw_time_str = str(rec.get(mapping.time_column, "")).strip()

    try:
        conv = converter.convert(raw_time_str, cfg.timestamp_format, raw_time_part=raw_time_part)
        o = _num(mapping.open_column)
        h = _num(mapping.high_column)
        low_v = _num(mapping.low_column)
        c = _num(mapping.close_column)
        if o is None or h is None or low_v is None or c is None:
            raise ValueError("Missing required OHLC column value.")
        v = _num(mapping.volume_column)
        sp = _num(mapping.spread_column)

        bid_o = _num(mapping.bid_open_column)
        bid_h = _num(mapping.bid_high_column)
        bid_l = _num(mapping.bid_low_column)
        bid_c = _num(mapping.bid_close_column)
        ask_o = _num(mapping.ask_open_column)
        ask_h = _num(mapping.ask_high_column)
        ask_l = _num(mapping.ask_low_column)
        ask_c = _num(mapping.ask_close_column)

        has_ask = any(x is not None for x in (ask_o, ask_h, ask_l, ask_c))
        if has_ask and bid_o is None and bid_c is None:
            bid_o, bid_h, bid_l, bid_c = o, h, low_v, c

        # Round prices to instrument digits to eliminate float representation tails
        o = round(o, digits)
        h = round(h, digits)
        low_v = round(low_v, digits)
        c = round(c, digits)

        if bid_o is not None:
            bid_o = round(bid_o, digits)
        if bid_h is not None:
            bid_h = round(bid_h, digits)
        if bid_l is not None:
            bid_l = round(bid_l, digits)
        if bid_c is not None:
            bid_c = round(bid_c, digits)
        if ask_o is not None:
            ask_o = round(ask_o, digits)
        if ask_h is not None:
            ask_h = round(ask_h, digits)
        if ask_l is not None:
            ask_l = round(ask_l, digits)
        if ask_c is not None:
            ask_c = round(ask_c, digits)

        if sp is None and ask_c is not None and bid_c is not None:
            # Spread derived as ask minus bid in quote-currency price units
            sp = round(ask_c - bid_c, digits)
    except Exception as exc:
        quarantine_out.append(
            QuarantinedRowRecord(
                row_number=row_num,
                raw_time=f"{raw_time_str} {raw_time_part or ''}".strip(),
                time_utc=None,
                reason=f"Parse error: {exc}",
                raw_row={str(k): str(val) for k, val in rec.items()},
            )
        )
        return None

    return BarInputRow(
        row_number=row_num,
        raw_time=f"{raw_time_str} {raw_time_part or ''}".strip(),
        time_utc=conv.time_utc,
        open=o,
        high=h,
        low=low_v,
        close=c,
        volume=v,
        spread=sp,
        bid_open=bid_o,
        bid_high=bid_h,
        bid_low=bid_l,
        bid_close=bid_c,
        ask_open=ask_o,
        ask_high=ask_h,
        ask_low=ask_l,
        ask_close=ask_c,
        is_dst_ambiguous=conv.is_dst_ambiguous,
        is_dst_nonexistent=conv.is_dst_nonexistent,
        dst_note=conv.resolution_note,
        raw_row=None,
    )


def _commit_staged_partitions(staged_files: list[tuple[Path, Path]]) -> None:
    """Atomically move staged Parquet files into their final `market/` locations."""
    for staged, target in staged_files:
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(staged, target)


class ImportJobManager:
    """Coordinates background streaming imports, progress WS events, and cancellation."""

    def __init__(
        self,
        *,
        paths: KandelaPaths,
        store: DuckDBMarketStore,
        catalog: DataCatalogRepository,
        registry: InstrumentRegistry,
        ws_broadcast: WsBroadcastFn | None = None,
    ) -> None:
        self._paths = paths
        self._store = store
        self._catalog = catalog
        self._registry = registry
        self._ws_broadcast = ws_broadcast
        self._cancel_flags: dict[str, threading.Event] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}

    async def start_job(self, req: ImportJobRequest) -> str:
        """Create a background import job and return `job_id` immediately."""
        job_id = f"job-{uuid.uuid4().hex[:12]}"
        self._catalog.create_import_job(job_id, total_files=len(req.files))
        cancel_event = threading.Event()
        self._cancel_flags[job_id] = cancel_event
        loop = asyncio.get_running_loop()

        async def _runner() -> None:
            try:
                report = await asyncio.to_thread(
                    self.run_import_job_sync,
                    job_id,
                    req,
                    cancel_event,
                    loop,
                )
                if cancel_event.is_set():
                    await self._emit_ws("cancelled", job_id, {"job_id": job_id})
                else:
                    await self._emit_ws("completed", job_id, {"job_id": job_id, "report": report})
            except ImportCancelledError:
                await self._emit_ws("cancelled", job_id, {"job_id": job_id})
            except Exception as exc:
                logger.exception("Import job %s failed: %s", job_id, exc)
                self._catalog.update_import_job(
                    job_id,
                    status="failed",
                    stage="failed",
                    finished_at=format_iso_utc(utc_now()),
                    error=str(exc),
                )
                await self._emit_ws("failed", job_id, {"job_id": job_id, "error": str(exc)})
            finally:
                self._cancel_flags.pop(job_id, None)
                self._tasks.pop(job_id, None)

        self._tasks[job_id] = asyncio.create_task(_runner())
        return job_id

    def cancel_job(self, job_id: str) -> bool:
        """Signal an active import job to abort cleanly before committing staged partitions."""
        ev = self._cancel_flags.get(job_id)
        if ev is None:
            return False
        ev.set()
        return True

    async def _emit_ws(self, event_type: str, job_id: str, payload: dict[str, Any]) -> None:
        if self._ws_broadcast is None:
            return
        await self._ws_broadcast(
            {
                "type": event_type,
                "channel": f"{WS_CHANNEL_DATA_IMPORT}.{event_type}",
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )

    def _emit_ws_from_thread(
        self,
        loop: asyncio.AbstractEventLoop | None,
        event_type: str,
        job_id: str,
        payload: dict[str, Any],
    ) -> None:
        if loop is None or self._ws_broadcast is None or loop.is_closed():
            return
        asyncio.run_coroutine_threadsafe(self._emit_ws(event_type, job_id, payload), loop)

    def run_import_job_sync(
        self,
        job_id: str,
        req: ImportJobRequest,
        cancel_event: threading.Event | None = None,
        loop: asyncio.AbstractEventLoop | None = None,
    ) -> dict[str, Any]:
        """Execute a single or batch import job synchronously inside staging -> atomic move."""
        if cancel_event is None:
            cancel_event = threading.Event()
        job_staging = self._paths.staging_dir / job_id
        job_staging.mkdir(parents=True, exist_ok=True)
        self._catalog.update_import_job(job_id, status="running", stage="preparing", progress=0.01)

        total_files = len(req.files)
        file_reports: list[dict[str, Any]] = []
        impacted_symbols: set[str] = set()

        try:
            for file_idx, cfg in enumerate(req.files):
                if cancel_event.is_set():
                    raise ImportCancelledError("Cancelled before file start.")

                report = self._import_single_file(
                    job_id=job_id,
                    cfg=cfg,
                    file_idx=file_idx,
                    total_files=total_files,
                    job_staging=job_staging,
                    cancel_event=cancel_event,
                    loop=loop,
                )
                file_reports.append(report)
                if report.get("status") == "imported":
                    impacted_symbols.add(cfg.symbol)

                self._catalog.update_import_job(
                    job_id,
                    processed_files=file_idx + 1,
                    progress=round((file_idx + 1) / total_files, 4),
                )

            # Reconcile overlap priorities and compute seams across impacted symbols
            for sym in sorted(impacted_symbols):
                if cancel_event.is_set():
                    raise ImportCancelledError("Cancelled before reconciliation.")
                reconcile_symbol_overlaps(
                    sym,
                    store=self._store,
                    catalog=self._catalog,
                    staging_root=job_staging,
                )
                seams = compute_and_store_seams(sym, store=self._store, catalog=self._catalog)
                for seam in seams:
                    self._catalog.add_validation_issues(
                        job_id=job_id,
                        source_id=seam["right_source_id"],
                        symbol=sym,
                        issues=[
                            {
                                "severity": IssueSeverity.INFO.value,
                                "type": IssueType.SOURCE_SEAM.value,
                                "start_utc": seam["seam_time_utc"],
                                "end_utc": seam["overlap_end_utc"] or seam["seam_time_utc"],
                                "count": max(1, int(seam.get("overlap_bars") or 1)),
                                "details": seam,
                            }
                        ],
                    )
                self._catalog.bump_symbol_data_version(sym)

            final_report = {
                "job_id": job_id,
                "files": file_reports,
                "impacted_symbols": sorted(impacted_symbols),
            }
            self._catalog.update_import_job(
                job_id,
                status="completed",
                progress=1.0,
                stage="completed",
                finished_at=format_iso_utc(utc_now()),
                report=final_report,
            )
            return final_report
        except ImportCancelledError:
            self._catalog.update_import_job(
                job_id,
                status="cancelled",
                stage="cancelled",
                finished_at=format_iso_utc(utc_now()),
                error="Import cancelled by user.",
            )
            raise
        finally:
            shutil.rmtree(job_staging, ignore_errors=True)

    def _import_single_file(
        self,
        *,
        job_id: str,
        cfg: ImportFileConfig,
        file_idx: int,
        total_files: int,
        job_staging: Path,
        cancel_event: threading.Event,
        loop: asyncio.AbstractEventLoop | None,
    ) -> dict[str, Any]:
        file_path = Path(cfg.file_path).expanduser().resolve()
        if not file_path.is_file():
            raise NotFoundError(f"Source file not found: {cfg.file_path}")

        instrument = self._registry.get(cfg.symbol)
        if instrument is None:
            raise BadRequestError(
                f"Instrument {cfg.symbol!r} is not registered in InstrumentRegistry.",
                details={"symbol": cfg.symbol},
            )

        file_hash = compute_file_sha256(file_path)
        existing_sources = self._catalog.find_sources_by_hash(file_hash)
        if existing_sources and not cfg.overwrite_existing:
            return {
                "file_path": str(file_path),
                "symbol": cfg.symbol,
                "status": "skipped_duplicate",
                "reason": "Identical file_hash already imported.",
                "existing_source_id": existing_sources[0]["id"],
            }

        if existing_sources and cfg.overwrite_existing:
            # Remove prior Parquet files and catalog entries for that exact hash before re-importing
            for old in existing_sources:
                old_id = str(old["id"])
                for p in self._store.symbol_dir(cfg.symbol).glob(f"**/part-{old_id}.parquet"):
                    p.unlink(missing_ok=True)
                with self._catalog._conn_mgr.transaction() as conn:  # noqa: SLF001
                    conn.execute("DELETE FROM data_sources WHERE id = ?;", (old_id,))

        known_gaps: list[KnownGapAnnotation] = []
        if cfg.companion_gap_file:
            known_gaps = parse_histdata_gap_report(
                Path(cfg.companion_gap_file), cfg.source_timezone
            )
        else:
            sibling = file_path.with_suffix(".txt")
            if sibling.is_file():
                known_gaps = parse_histdata_gap_report(sibling, cfg.source_timezone)

        source_id = f"src-{uuid.uuid4().hex[:12]}"
        source_name = cfg.source_name or file_path.name
        spread_unit = cfg.spread_unit

        parse_quarantine: list[QuarantinedRowRecord] = []
        raw_iter = _iter_source_rows(cfg, instrument, parse_quarantine)
        rewind_stats: dict[str, int] = {
            "rewinds_reordered": 0,
            "outside_window_ooo": 0,
            "exact_duplicates": 0,
            "conflicts_total": 0,
            "conflicts_nonflat_promoted": 0,
            "conflicts_first_kept_vs_flat": 0,
            "conflicts_both_flat": 0,
            "conflicts_neither_flat": 0,
        }
        row_iter = _iter_window_sorted_rows(
            raw_iter,
            rewind_window=MICRO_REWIND_WINDOW,
            stats_out=rewind_stats,
        )

        # Look ahead initial rows to classify first native resolution
        lookahead: list[BarInputRow] = []
        for bar, _frac in row_iter:
            lookahead.append(bar)
            if len(lookahead) >= 40:
                break

        if not lookahead:
            raise BadRequestError(f"No valid OHLC rows found in {file_path.name}.")

        init_deltas = [
            int((lookahead[i].time_utc - lookahead[i - 1].time_utc).total_seconds())
            for i in range(1, len(lookahead))
        ]
        current_res = infer_resolution_from_deltas(init_deltas)

        # Detect whether bid/ask columns existed to infer spread unit automatically
        if spread_unit is None:
            if lookahead[0].ask_close is not None:
                spread_unit = "quote_currency"
            elif lookahead[0].spread is not None:
                spread_unit = "points"

        staged_segments: list[_StagedSegmentMeta] = []
        mixed_split_occurred = False
        candidate_streak: deque[tuple[Timeframe, BarInputRow]] = deque(maxlen=REGIME_SWITCH_STREAK)

        def _open_segment(
            res: Timeframe, mixed: bool
        ) -> tuple[StreamingSegmentValidator, _PartitionedParquetStageWriter]:
            val = StreamingSegmentValidator(
                instrument=instrument,
                native_resolution=res,
                known_gaps=known_gaps,
                mixed_resolution=mixed,
            )
            wr = _PartitionedParquetStageWriter(
                staging_dir=job_staging,
                market_dir=self._store.market_dir,
                symbol=instrument.symbol,
                resolution=res,
                source_id=source_id,
            )
            return val, wr

        validator, writer = _open_segment(current_res, mixed=False)
        prev_time: datetime | None = None
        last_ws_emit = 0.0
        total_valid_rows = 0

        def _normalize_convention(bar: BarInputRow, res: Timeframe) -> BarInputRow:
            if cfg.bar_timestamp_convention == BarTimestampConvention.CLOSE:
                dur = res.fixed_duration or timedelta(days=30)
                bar.time_utc = bar.time_utc - dur
            return bar

        def _accept_into_current(bar: BarInputRow) -> None:
            nonlocal total_valid_rows
            _normalize_convention(bar, current_res)
            if validator.process_row(bar):
                writer.append(bar)
                total_valid_rows += 1

        def _close_current_segment() -> None:
            staged_files = writer.close()
            res_obj = validator.finalize()
            if res_obj.valid_row_count > 0:
                staged_segments.append(
                    _StagedSegmentMeta(
                        segment_id=f"seg-{uuid.uuid4().hex[:12]}",
                        symbol=instrument.symbol,
                        native_resolution=current_res,
                        start_utc=res_obj.start_utc,
                        end_utc=res_obj.end_utc,
                        row_count=res_obj.valid_row_count,
                        validator_result=res_obj,
                        staged_files=staged_files,
                    )
                )

        # Stream lookahead + remaining file rows cleanly
        def _combined_stream() -> Iterator[tuple[BarInputRow, float]]:
            for idx, b in enumerate(lookahead):
                yield b, min(0.05, (idx + 1) / max(1, len(lookahead)) * 0.05)
            yield from row_iter

        for bar, frac in _combined_stream():
            if cancel_event.is_set():
                writer.close()
                raise ImportCancelledError("Cancelled mid-stream.")

            if prev_time is not None and bar.time_utc > prev_time:
                delta_s = int((bar.time_utc - prev_time).total_seconds())
                cur_step = current_res.duration_seconds or 86400
                # Check if consecutive bars form a distinct new resolution regime
                step_tf = infer_resolution_from_deltas([delta_s])
                step_sec = step_tf.duration_seconds or 86400
                is_different_regime = (
                    step_tf != current_res
                    and 0 < delta_s <= 86400
                    and abs(step_sec - cur_step) >= min(step_sec, cur_step)
                )
                if is_different_regime:
                    candidate_streak.append((step_tf, bar))
                else:
                    if candidate_streak:
                        for _, buffered_bar in candidate_streak:
                            _accept_into_current(buffered_bar)
                        candidate_streak.clear()

                if (
                    len(candidate_streak) == REGIME_SWITCH_STREAK
                    and len({t for t, _ in candidate_streak}) == 1
                ):
                    new_tf = candidate_streak[0][0]
                    # Flush current segment up to prev_time before starting new resolution segment
                    mixed_split_occurred = True
                    _close_current_segment()
                    current_res = new_tf
                    validator, writer = _open_segment(current_res, mixed=True)
                    for _, buffered_bar in candidate_streak:
                        _accept_into_current(buffered_bar)
                    candidate_streak.clear()
                    prev_time = bar.time_utc
                    continue

                if candidate_streak:
                    prev_time = bar.time_utc
                    continue

            if candidate_streak:
                for _, buffered_bar in candidate_streak:
                    _accept_into_current(buffered_bar)
                candidate_streak.clear()

            _accept_into_current(bar)
            prev_time = bar.time_utc

            overall = (file_idx + frac) / total_files
            if overall - last_ws_emit >= 0.05:
                last_ws_emit = overall
                self._catalog.update_import_job(
                    job_id,
                    progress=round(overall, 4),
                    stage=f"importing {file_path.name} ({current_res.value})",
                )
                self._emit_ws_from_thread(
                    loop,
                    "progress",
                    job_id,
                    {
                        "job_id": job_id,
                        "file": file_path.name,
                        "symbol": instrument.symbol,
                        "progress": round(overall, 4),
                        "rows_processed": total_valid_rows,
                    },
                )

        # Flush any trailing buffered streak items that never completed a full switch
        if candidate_streak:
            for _, buffered_bar in candidate_streak:
                _accept_into_current(buffered_bar)
            candidate_streak.clear()

        _close_current_segment()

        if cancel_event.is_set():
            raise ImportCancelledError("Cancelled before atomic commit.")

        # Commit staged Parquet files into market/ atomically
        all_staged = [pair for seg in staged_segments for pair in seg.staged_files]
        _commit_staged_partitions(all_staged)

        primary_res = (
            staged_segments[-1].native_resolution.value
            if staged_segments
            else current_res.value
        )
        notes_text = (
            f"Mixed resolutions split into {len(staged_segments)} segment(s)."
            if mixed_split_occurred
            else None
        )
        self._catalog.insert_source(
            source_id=source_id,
            name=source_name,
            file_path=str(file_path),
            file_hash=file_hash,
            imported_at=format_iso_utc(utc_now()),
            importer_version=IMPORTER_VERSION,
            original_timezone=cfg.source_timezone,
            priority=cfg.priority,
            row_count=total_valid_rows,
            status="completed",
            spread_unit=spread_unit,
            notes=notes_text,
        )

        # Persist parse-stage quarantined rows
        if parse_quarantine:
            self._catalog.add_quarantined_rows(
                job_id=job_id,
                source_id=source_id,
                symbol=instrument.symbol,
                rows=[q.model_dump() for q in parse_quarantine],
            )
            self._catalog.add_validation_issues(
                job_id=job_id,
                source_id=source_id,
                symbol=instrument.symbol,
                issues=[
                    {
                        "severity": IssueSeverity.ERROR.value,
                        "type": IssueType.INVALID_PRICE.value,
                        "count": len(parse_quarantine),
                        "details": {"parse_errors": len(parse_quarantine)},
                    }
                ],
            )

        segment_summaries: list[dict[str, Any]] = []
        for seg in staged_segments:
            val_res = seg.validator_result
            self._catalog.insert_segment(
                segment_id=seg.segment_id,
                symbol=instrument.symbol,
                native_resolution=seg.native_resolution,
                start_utc=seg.start_utc,
                end_utc=seg.end_utc,
                row_count=seg.row_count,
                source_id=source_id,
                quality_breakdown=val_res.quality_breakdown,
                has_spread=val_res.has_spread,
                spread_from_utc=val_res.spread_from_utc,
                has_volume=val_res.has_volume,
                is_active=True,
                notes=notes_text,
            )
            if val_res.issues:
                self._catalog.add_validation_issues(
                    job_id=job_id,
                    source_id=source_id,
                    symbol=instrument.symbol,
                    issues=[i.model_dump() for i in val_res.issues],
                )
            if val_res.quarantined_rows:
                self._catalog.add_quarantined_rows(
                    job_id=job_id,
                    source_id=source_id,
                    symbol=instrument.symbol,
                    rows=[q.model_dump() for q in val_res.quarantined_rows],
                )
            segment_summaries.append(
                {
                    "segment_id": seg.segment_id,
                    "native_resolution": seg.native_resolution.value,
                    "start_utc": format_iso_utc(seg.start_utc),
                    "end_utc": format_iso_utc(seg.end_utc),
                    "row_count": seg.row_count,
                    "quality_score": val_res.quality_breakdown.total_score,
                    "quarantined_count": val_res.quarantined_count,
                }
            )

        return {
            "file_path": str(file_path),
            "source_id": source_id,
            "symbol": instrument.symbol,
            "primary_resolution": primary_res,
            "status": "imported",
            "total_valid_rows": total_valid_rows,
            "quarantined_rows": len(parse_quarantine)
            + sum(s.validator_result.quarantined_count for s in staged_segments),
            "segments": segment_summaries,
            "rewind_stats": rewind_stats,
        }

    def revalidate_symbol(self, symbol: str) -> list[dict[str, Any]]:
        """Re-run validation on stored active bars per segment and refresh SQLite diagnostics."""
        instrument = self._registry.get(symbol)
        if instrument is None:
            raise NotFoundError(f"Instrument {symbol!r} not found.")
        segments = self._catalog.get_segments_for_symbol(symbol)
        if not segments:
            raise NotFoundError(f"No imported segments found for {symbol!r}.")

        reval_job_id = f"reval-{uuid.uuid4().hex[:10]}"
        self._catalog.create_import_job(reval_job_id, total_files=len(segments))
        self._catalog.clear_issues_for_symbol(symbol)

        results: list[dict[str, Any]] = []
        for seg in segments:
            files = sorted(
                p.as_posix()
                for p in self._store.resolution_dir(symbol, seg.native_resolution).glob(
                    f"year=*/month=*/part-{seg.source_id}.parquet"
                )
            )
            val = StreamingSegmentValidator(
                instrument=instrument,
                native_resolution=seg.native_resolution,
                mixed_resolution=bool(seg.notes and "Mixed" in seg.notes),
            )
            if files:
                rows = self._store.query_parquet_files(
                    files,
                    columns="time_utc, open, high, low, close, volume, spread",
                    where_sql="time_utc >= ? AND time_utc <= ?",
                    params=[seg.start_utc, seg.end_utc],
                    order_by="time_utc ASC",
                )
                for idx, row in enumerate(rows, start=1):
                    ts = ensure_utc(row["time_utc"], assume_utc_if_naive=True)
                    val.process_row(
                        BarInputRow(
                            row_number=idx,
                            raw_time=format_iso_utc(ts),
                            time_utc=ts,
                            open=float(row["open"]),
                            high=float(row["high"]),
                            low=float(row["low"]),
                            close=float(row["close"]),
                            volume=float(row["volume"]) if row["volume"] is not None else None,
                            spread=float(row["spread"]) if row["spread"] is not None else None,
                        )
                    )
            res_obj = val.finalize()
            self._catalog.update_segment_validation(
                segment_id=seg.segment_id,
                quality_breakdown=res_obj.quality_breakdown,
                has_spread=res_obj.has_spread,
                spread_from_utc=res_obj.spread_from_utc,
                has_volume=res_obj.has_volume,
            )
            if res_obj.issues:
                self._catalog.add_validation_issues(
                    job_id=reval_job_id,
                    source_id=seg.source_id,
                    symbol=symbol,
                    issues=[i.model_dump() for i in res_obj.issues],
                )
            results.append(
                {
                    "segment_id": seg.segment_id,
                    "native_resolution": seg.native_resolution.value,
                    "quality_score": res_obj.quality_breakdown.total_score,
                    "issue_count": len(res_obj.issues),
                }
            )

        seams = compute_and_store_seams(symbol, store=self._store, catalog=self._catalog)
        self._catalog.bump_symbol_data_version(symbol)
        self._catalog.update_import_job(
            reval_job_id,
            status="completed",
            progress=1.0,
            stage="completed",
            finished_at=format_iso_utc(utc_now()),
            report={"revalidated_segments": results, "seams": seams},
        )
        return results
