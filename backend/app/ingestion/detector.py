"""Automatic file format, column mapping, symbol, and resolution detection."""

from __future__ import annotations

import csv
import hashlib
import os
import re
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

import pyarrow.parquet as pq

from app.core.errors import BadRequestError, NotFoundError
from app.core.timeframes import Timeframe
from app.ingestion.gap_reports import is_histdata_gap_report
from app.ingestion.models import (
    BarTimestampConvention,
    ColumnMapping,
    DetectedSegmentPreview,
    FileInspectionResult,
    PreviewRow,
    TimestampFormat,
)
from app.ingestion.timezone_utils import LocalToUtcConverter, parse_raw_datetime

if TYPE_CHECKING:
    from app.db.repositories import DataCatalogRepository
    from app.instruments.registry import InstrumentRegistry

_TIME_SYNONYMS = {"timestamp", "time", "datetime", "time_utc", "date_time", "ts", "dt"}
_DATE_SYNONYMS = {"date", "<date>"}
_TIME_ONLY_SYNONYMS = {"<time>", "time_only", "hhmmss"}
_OPEN_SYNONYMS = {"open", "o", "bid_open", "<open>"}
_HIGH_SYNONYMS = {"high", "h", "bid_high", "<high>"}
_LOW_SYNONYMS = {"low", "l", "bid_low", "<low>"}
_CLOSE_SYNONYMS = {"close", "c", "bid_close", "<close>"}
_VOL_SYNONYMS = {"volume", "vol", "v", "tickvol", "tick_volume", "<tickvol>", "<vol>"}
_SPREAD_SYNONYMS = {"spread", "<spread>"}
_ASK_OPEN_SYNONYMS = {"ask_open"}
_ASK_HIGH_SYNONYMS = {"ask_high"}
_ASK_LOW_SYNONYMS = {"ask_low"}
_ASK_CLOSE_SYNONYMS = {"ask_close"}
_BID_OPEN_SYNONYMS = {"bid_open"}
_BID_HIGH_SYNONYMS = {"bid_high"}
_BID_LOW_SYNONYMS = {"bid_low"}
_BID_CLOSE_SYNONYMS = {"bid_close"}

_SPACING_TO_TIMEFRAME: list[tuple[int, Timeframe]] = [
    (60, Timeframe.M1),
    (300, Timeframe.M5),
    (900, Timeframe.M15),
    (1800, Timeframe.M30),
    (3600, Timeframe.H1),
    (14400, Timeframe.H4),
    (86400, Timeframe.D1),
    (604800, Timeframe.W1),
]


def compute_file_sha256(file_path: Path) -> str:
    """Compute SHA-256 hex digest in bounded 1 MB chunks without loading file into RAM."""
    hasher = hashlib.sha256()
    with file_path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest()


def parse_float_value(raw: str, decimal_separator: str = ".") -> float:
    """Parse a numeric string respecting `.` or `,` decimal separators."""
    cleaned = raw.strip()
    if decimal_separator == ",":
        cleaned = cleaned.replace(".", "").replace(",", ".")
    return float(cleaned)


def infer_resolution_from_deltas(deltas_seconds: list[int]) -> Timeframe:
    """Infer nearest canonical Timeframe from positive timestamp spacing deltas."""
    positives = sorted(d for d in deltas_seconds if d > 0)
    if not positives:
        return Timeframe.M1
    # Use the mode of smaller typical deltas when weekend gaps are present, else median.
    counts = Counter(positives)
    most_common_delta, _ = counts.most_common(1)[0]
    candidate = most_common_delta
    if candidate > 7 * 86400:
        candidate = positives[len(positives) // 2]

    best_tf = Timeframe.M1
    best_diff = abs(candidate - 60)
    for sec, tf in _SPACING_TO_TIMEFRAME:
        diff = abs(candidate - sec)
        if diff < best_diff:
            best_diff = diff
            best_tf = tf
    if candidate >= 25 * 86400:
        return Timeframe.MN1
    return best_tf


def _detect_delimiter(sample_lines: list[str], suffix: str) -> str:
    if suffix == ".tsv":
        return "\t"
    counts: dict[str, int] = {",": 0, ";": 0, "\t": 0, "|": 0}
    for line in sample_lines[:20]:
        for delim in counts:
            counts[delim] += line.count(delim)
    best = max(counts.items(), key=lambda item: item[1])
    return best[0] if best[1] > 0 else ","


def _looks_like_header(first_fields: list[str]) -> bool:
    if not first_fields:
        return False
    lowered = {f.strip().lower() for f in first_fields}
    if lowered & (_TIME_SYNONYMS | _OPEN_SYNONYMS | _DATE_SYNONYMS):
        return True
    # If every non-first field parses as float, row 0 is numeric data (headerless)
    numeric_tail = 0
    for field in first_fields[1:]:
        try:
            float(field.replace(",", "."))
            numeric_tail += 1
        except ValueError:
            pass
    return numeric_tail == 0 and any(any(ch.isalpha() for ch in f) for f in first_fields)


def _detect_decimal_separator(rows: list[list[str]], delimiter: str) -> str:
    if delimiter == ",":
        return "."
    comma_nums = 0
    dot_nums = 0
    for row in rows[:20]:
        for cell in row[1:]:
            val = cell.strip()
            if re.fullmatch(r"-?\d+,\d+", val):
                comma_nums += 1
            elif re.fullmatch(r"-?\d+\.\d+", val):
                dot_nums += 1
    return "," if comma_nums > dot_nums else "."


def _build_column_mapping(columns: list[str], has_header: bool) -> ColumnMapping:
    if not has_header:
        # Standard headerless OHLCV layout: col_0=time, col_1..4=OHLC, col_5=volume, col_6=spread
        return ColumnMapping(
            time_column=columns[0] if len(columns) > 0 else None,
            open_column=columns[1] if len(columns) > 1 else None,
            high_column=columns[2] if len(columns) > 2 else None,
            low_column=columns[3] if len(columns) > 3 else None,
            close_column=columns[4] if len(columns) > 4 else None,
            volume_column=columns[5] if len(columns) > 5 else None,
            spread_column=columns[6] if len(columns) > 6 else None,
        )

    mapping = ColumnMapping()
    for col in columns:
        low = col.strip().lower()
        if mapping.time_column is None and low in _TIME_SYNONYMS:
            mapping.time_column = col
        elif mapping.date_column is None and low in _DATE_SYNONYMS:
            mapping.date_column = col
        elif mapping.time_only_column is None and low in _TIME_ONLY_SYNONYMS:
            mapping.time_only_column = col
        elif mapping.open_column is None and low in _OPEN_SYNONYMS:
            mapping.open_column = col
        elif mapping.high_column is None and low in _HIGH_SYNONYMS:
            mapping.high_column = col
        elif mapping.low_column is None and low in _LOW_SYNONYMS:
            mapping.low_column = col
        elif mapping.close_column is None and low in _CLOSE_SYNONYMS:
            mapping.close_column = col
        elif mapping.volume_column is None and low in _VOL_SYNONYMS:
            mapping.volume_column = col
        elif mapping.spread_column is None and low in _SPREAD_SYNONYMS:
            mapping.spread_column = col

        if low in _BID_OPEN_SYNONYMS:
            mapping.bid_open_column = col
        elif low in _BID_HIGH_SYNONYMS:
            mapping.bid_high_column = col
        elif low in _BID_LOW_SYNONYMS:
            mapping.bid_low_column = col
        elif low in _BID_CLOSE_SYNONYMS:
            mapping.bid_close_column = col
        elif low in _ASK_OPEN_SYNONYMS:
            mapping.ask_open_column = col
        elif low in _ASK_HIGH_SYNONYMS:
            mapping.ask_high_column = col
        elif low in _ASK_LOW_SYNONYMS:
            mapping.ask_low_column = col
        elif low in _ASK_CLOSE_SYNONYMS:
            mapping.ask_close_column = col

    if (
        mapping.date_column is not None
        and mapping.time_only_column is None
        and mapping.time_column is not None
    ):
        # When a separate date column is paired with `time`, treat them as split date+time
        mapping.time_only_column = mapping.time_column
        mapping.time_column = None
    return mapping


def _infer_timestamp_format(samples: list[str], split_date_time: bool) -> TimestampFormat:
    if split_date_time:
        return TimestampFormat.DATE_TIME_SPLIT
    for raw in samples:
        s = raw.strip()
        if not s:
            continue
        if re.fullmatch(r"\d{13}(?:\.\d+)?", s):
            return TimestampFormat.EPOCH_MILLIS
        if re.fullmatch(r"\d{10}(?:\.\d+)?", s):
            return TimestampFormat.EPOCH_SECONDS
        if re.fullmatch(r"\d{8}\s+\d{6}", s):
            return TimestampFormat.HISTDATA_COMPACT
        if "T" in s or "+" in s or s.endswith("Z"):
            return TimestampFormat.ISO_8601
    return TimestampFormat.AUTO


def _extract_symbol_candidates(file_path: Path) -> list[str]:
    """Extract alphanumeric symbol tokens from filename without hardcoding symbols."""
    stem = file_path.stem
    tokens = [tok for tok in re.split(r"[_\-\.\s]+", stem) if tok]
    noise = {
        "dat", "ascii", "m1", "m5", "m15", "m30", "h1", "h4", "d1", "1m", "5m", "15m",
        "30m", "1h", "4h", "1d", "yf", "exness", "mt5", "histdata", "com", "x",
        "180d", "365d", "730d", "1460d", "2300d", "max",
    }
    candidates: list[str] = []
    # Also check compound Yahoo tokens like yf_GC_F -> GC=F or GC_F
    for tok in tokens:
        if tok.lower() in noise or tok.isdigit():
            continue
        candidates.append(tok.upper())
    # Deduplicate preserving order
    seen: set[str] = set()
    ordered: list[str] = []
    for cand in candidates:
        if cand not in seen:
            seen.add(cand)
            ordered.append(cand)
    return ordered


def _read_tail_lines(file_path: Path, count: int = 20) -> list[str]:
    size = file_path.stat().st_size
    if size == 0:
        return []
    chunk_size = min(size, 65536)
    with file_path.open("rb") as fh:
        fh.seek(max(0, size - chunk_size))
        data = fh.read().decode("utf-8", errors="replace")
    lines = [ln for ln in data.splitlines() if ln.strip()]
    return lines[-count:]


def _sample_file_positions_for_resolutions(
    file_path: Path,
    *,
    delimiter: str,
    has_header: bool,
    time_idx: int,
    date_idx: int | None,
    time_only_idx: int | None,
    ts_format: TimestampFormat,
) -> tuple[list[Timeframe], list[DetectedSegmentPreview], int]:
    """Sample head, evenly spaced slices, and tail to detect mixed resolutions quickly."""
    size = file_path.stat().st_size
    if size == 0:
        return [Timeframe.M1], [], 0

    sample_offsets = [0]
    if size > 512_000:
        for frac in (0.01, 0.03, 0.08, 0.25, 0.5, 0.75, 0.95):
            sample_offsets.append(int(size * frac))

    detected_tfs: list[Timeframe] = []
    segments: list[DetectedSegmentPreview] = []
    avg_line_bytes = 64.0

    with file_path.open("rb") as fh:
        for idx, offset in enumerate(sample_offsets):
            fh.seek(offset)
            if offset > 0:
                fh.readline()  # align to next full line
            raw_lines: list[str] = []
            bytes_read = 0
            for _ in range(120):
                raw_b = fh.readline()
                if not raw_b:
                    break
                bytes_read += len(raw_b)
                decoded = raw_b.decode("utf-8", errors="replace").strip()
                if decoded:
                    raw_lines.append(decoded)
            if idx == 0 and raw_lines:
                avg_line_bytes = max(16.0, bytes_read / len(raw_lines))
                if has_header:
                    raw_lines = raw_lines[1:]
            parsed_dts: list[tuple[datetime, str]] = []
            for ln in raw_lines:
                row = next(csv.reader([ln], delimiter=delimiter))
                try:
                    if date_idx is not None and time_only_idx is not None:
                        raw_t = f"{row[date_idx]} {row[time_only_idx]}"
                        dt, _ = parse_raw_datetime(raw_t, ts_format)
                    elif time_idx < len(row):
                        raw_t = row[time_idx]
                        dt, _ = parse_raw_datetime(raw_t, ts_format)
                    else:
                        continue
                    parsed_dts.append((dt, raw_t))
                except (ValueError, IndexError):
                    continue
            if len(parsed_dts) >= 2:
                # Split contiguous resolution regimes even within a single small sample chunk
                run_start = 0
                cur_deltas: list[int] = []
                for pos in range(1, len(parsed_dts)):
                    delta = int((parsed_dts[pos][0] - parsed_dts[pos - 1][0]).total_seconds())
                    if delta <= 0:
                        continue
                    cur_deltas.append(delta)
                    if len(cur_deltas) >= 5:
                        cur_tf = infer_resolution_from_deltas(cur_deltas[:-4])
                        recent_tf = infer_resolution_from_deltas(cur_deltas[-5:])
                        if recent_tf != cur_tf and len(cur_deltas) >= 6:
                            if not detected_tfs or detected_tfs[-1] != cur_tf:
                                detected_tfs.append(cur_tf)
                                approx_row = int(offset / avg_line_bytes) + 1 + run_start
                                segments.append(
                                    DetectedSegmentPreview(
                                        resolution=cur_tf,
                                        approx_start_row=approx_row,
                                        approx_end_row=approx_row + (pos - 5 - run_start),
                                        sample_start_raw=parsed_dts[run_start][1],
                                        sample_end_raw=parsed_dts[pos - 5][1],
                                    )
                                )
                            run_start = max(0, pos - 4)
                            cur_deltas = cur_deltas[-4:]
                if cur_deltas:
                    tf = infer_resolution_from_deltas(cur_deltas)
                    if not detected_tfs or detected_tfs[-1] != tf:
                        detected_tfs.append(tf)
                        approx_row = int(offset / avg_line_bytes) + 1 + run_start
                        segments.append(
                            DetectedSegmentPreview(
                                resolution=tf,
                                approx_start_row=approx_row,
                                approx_end_row=approx_row + (len(parsed_dts) - run_start),
                                sample_start_raw=parsed_dts[run_start][1],
                                sample_end_raw=parsed_dts[-1][1],
                            )
                        )

    if not detected_tfs:
        detected_tfs = [Timeframe.M1]
    estimated_rows = max(0, int(size / avg_line_bytes) - (1 if has_header else 0))
    return detected_tfs, segments, estimated_rows


def _detect_bar_convention(
    timestamps: list[datetime],
    primary_tf: Timeframe,
) -> tuple[BarTimestampConvention, str]:
    """Detect whether bar timestamps represent bar OPEN or bar CLOSE time."""
    if not timestamps:
        return BarTimestampConvention.OPEN, "Defaulted to bar OPEN time."
    step = primary_tf.duration_seconds or 86400
    if step >= 86400:
        midnight_hits = sum(
            1 for dt in timestamps if dt.hour == 0 and dt.minute == 0 and dt.second == 0
        )
        if midnight_hits >= len(timestamps) // 2:
            return (
                BarTimestampConvention.OPEN,
                "Timestamps align to 00:00:00 period boundaries (bar OPEN convention).",
            )
    end_of_bar_hits = sum(
        1
        for dt in timestamps
        if dt.second == 59
        or (step >= 300 and dt.minute % (step // 60) == (step // 60) - 1)
    )
    if end_of_bar_hits > len(timestamps) // 2:
        return (
            BarTimestampConvention.CLOSE,
            "Timestamps fall at the final minute/second of intervals (bar CLOSE convention).",
        )
    return (
        BarTimestampConvention.OPEN,
        "Timestamps align cleanly to period start boundaries (bar OPEN convention).",
    )


def inspect_data_file(
    file_path: Path,
    *,
    registry: InstrumentRegistry,
    catalog: DataCatalogRepository | None = None,
) -> FileInspectionResult:
    """Inspect a CSV, TSV, TXT, or Parquet file without modifying it."""
    resolved = file_path.expanduser().resolve()
    if not resolved.is_file():
        raise NotFoundError(
            f"Source file does not exist: {file_path}",
            details={"file_path": str(file_path)},
        )

    size_bytes = resolved.stat().st_size
    file_hash = compute_file_sha256(resolved)
    already_imported = bool(catalog and catalog.find_sources_by_hash(file_hash))
    suffix = resolved.suffix.lower()

    if suffix == ".parquet":
        return _inspect_parquet_file(
            resolved,
            size_bytes=size_bytes,
            file_hash=file_hash,
            already_imported=already_imported,
            registry=registry,
        )

    with resolved.open("r", encoding="utf-8", errors="replace") as fh:
        head_lines: list[str] = []
        for _ in range(30):
            ln = fh.readline()
            if not ln:
                break
            if ln.strip():
                head_lines.append(ln.rstrip("\r\n"))

    if not head_lines:
        raise BadRequestError(
            f"File is empty: {resolved.name}",
            details={"file_path": str(resolved)},
        )

    delimiter = _detect_delimiter(head_lines, suffix)
    parsed_head = [next(csv.reader([ln], delimiter=delimiter)) for ln in head_lines]
    has_header = _looks_like_header(parsed_head[0])
    data_rows_head = parsed_head[1:] if has_header else parsed_head
    columns = (
        [c.strip() for c in parsed_head[0]]
        if has_header
        else [f"col_{i}" for i in range(len(parsed_head[0]))]
    )
    decimal_sep = _detect_decimal_separator(data_rows_head, delimiter)
    mapping = _build_column_mapping(columns, has_header)

    col_idx = {name: i for i, name in enumerate(columns)}
    time_idx = col_idx.get(mapping.time_column or "", 0)
    date_idx = col_idx.get(mapping.date_column) if mapping.date_column else None
    time_only_idx = (
        col_idx.get(mapping.time_only_column) if mapping.time_only_column else None
    )

    sample_raw_times: list[str] = []
    for row in data_rows_head[:10]:
        if date_idx is not None and time_only_idx is not None:
            if date_idx < len(row) and time_only_idx < len(row):
                sample_raw_times.append(f"{row[date_idx]} {row[time_only_idx]}")
        elif time_idx < len(row):
            sample_raw_times.append(row[time_idx])

    ts_format = _infer_timestamp_format(
        sample_raw_times,
        split_date_time=(date_idx is not None and time_only_idx is not None),
    )

    has_explicit_offset = False
    if sample_raw_times:
        try:
            _, has_explicit_offset = parse_raw_datetime(sample_raw_times[0], ts_format)
        except ValueError:
            has_explicit_offset = False

    suggested_tz = "UTC" if has_explicit_offset else (
        "America/New_York" if ts_format == TimestampFormat.HISTDATA_COMPACT else "UTC"
    )
    converter = LocalToUtcConverter(suggested_tz)

    def _row_to_preview(row_num: int, row: list[str]) -> PreviewRow:
        raw_t = ""
        if date_idx is not None and time_only_idx is not None:
            if date_idx < len(row) and time_only_idx < len(row):
                raw_t = f"{row[date_idx]} {row[time_only_idx]}"
        elif time_idx < len(row):
            raw_t = row[time_idx]

        def _get_f(col_name: str | None) -> float | None:
            if not col_name or col_name not in col_idx:
                return None
            idx = col_idx[col_name]
            if idx >= len(row) or not row[idx].strip():
                return None
            return parse_float_value(row[idx], decimal_sep)

        try:
            conv = converter.convert(raw_t, ts_format)
            parsed_utc = conv.time_utc
            err = None
        except Exception as exc:
            parsed_utc = None
            err = str(exc)

        try:
            o = _get_f(mapping.open_column)
            h = _get_f(mapping.high_column)
            low_v = _get_f(mapping.low_column)
            c = _get_f(mapping.close_column)
            v = _get_f(mapping.volume_column)
            sp = _get_f(mapping.spread_column)
            if sp is None and mapping.ask_close_column and c is not None:
                ask_c = _get_f(mapping.ask_close_column)
                if ask_c is not None:
                    sp = round(ask_c - c, 6)
        except ValueError as exc:
            o = h = low_v = c = v = sp = None
            err = str(exc)

        return PreviewRow(
            row_number=row_num,
            raw_time=raw_t,
            parsed_utc=parsed_utc,
            open=o,
            high=h,
            low=low_v,
            close=c,
            volume=v,
            spread=sp,
            parse_error=err,
        )

    preview_head = [
        _row_to_preview(i + (2 if has_header else 1), row)
        for i, row in enumerate(data_rows_head[:10])
    ]

    tail_lines = _read_tail_lines(resolved, 10)
    tail_rows = [next(csv.reader([ln], delimiter=delimiter)) for ln in tail_lines]
    if has_header and tail_rows and tail_rows[0] == parsed_head[0]:
        tail_rows = tail_rows[1:]
    preview_tail = [_row_to_preview(0, row) for row in tail_rows]

    detected_tfs, seg_previews, est_rows = _sample_file_positions_for_resolutions(
        resolved,
        delimiter=delimiter,
        has_header=has_header,
        time_idx=time_idx,
        date_idx=date_idx,
        time_only_idx=time_only_idx,
        ts_format=ts_format,
    )

    sample_dts = [p.parsed_utc for p in preview_head if p.parsed_utc is not None]
    convention, conv_reason = _detect_bar_convention(sample_dts, detected_tfs[0])

    # Resolve symbol candidates purely through InstrumentRegistry
    sym_candidates = _extract_symbol_candidates(resolved)
    resolved_sym: str | None = None
    suggested_sym = sym_candidates[0] if sym_candidates else None
    for cand in sym_candidates:
        match = registry.resolve_alias(cand)
        if match is not None:
            resolved_sym = match.symbol
            suggested_sym = match.symbol
            break

    companion_txt = resolved.with_suffix(".txt")
    companion_gap = str(companion_txt) if is_histdata_gap_report(companion_txt) else None

    file_fmt = "tsv" if delimiter == "\t" else ("txt" if suffix == ".txt" else "csv")
    return FileInspectionResult(
        file_path=str(resolved),
        file_name=resolved.name,
        file_size_bytes=size_bytes,
        file_hash=file_hash,
        file_format=file_fmt,
        delimiter=delimiter,
        decimal_separator=decimal_sep,
        has_header=has_header,
        columns=columns,
        timestamp_format=ts_format,
        has_explicit_offset=has_explicit_offset,
        column_mapping=mapping,
        detected_resolutions=detected_tfs,
        segment_previews=seg_previews,
        bar_timestamp_convention=convention,
        convention_reason=conv_reason,
        suggested_symbol=suggested_sym,
        resolved_registry_symbol=resolved_sym,
        suggested_timezone=suggested_tz,
        companion_gap_file=companion_gap,
        estimated_rows=est_rows,
        already_imported=already_imported,
        preview_head=preview_head,
        preview_tail=preview_tail,
    )


def _inspect_parquet_file(
    resolved: Path,
    *,
    size_bytes: int,
    file_hash: str,
    already_imported: bool,
    registry: InstrumentRegistry,
) -> FileInspectionResult:
    pf = pq.ParquetFile(resolved)
    columns = list(pf.schema_arrow.names)
    total_rows = pf.metadata.num_rows
    mapping = _build_column_mapping(columns, has_header=True)
    table_head = pf.read_row_group(0) if pf.num_row_groups > 0 else None
    rows_dict = table_head.to_pylist()[:10] if table_head is not None else []
    tail_group = (
        pf.read_row_group(pf.num_row_groups - 1) if pf.num_row_groups > 0 else None
    )
    tail_dict = tail_group.to_pylist()[-10:] if tail_group is not None else []
    converter = LocalToUtcConverter("UTC")

    def _to_preview(idx: int, rec: dict[str, object]) -> PreviewRow:
        raw_t = rec.get(mapping.time_column or "time_utc")
        parsed_utc: datetime | None = None
        if isinstance(raw_t, datetime):
            parsed_utc = raw_t if raw_t.tzinfo else converter.convert(raw_t.isoformat()).time_utc
        elif raw_t is not None:
            parsed_utc = converter.convert(str(raw_t)).time_utc
        def _opt_float(col: str | None) -> float | None:
            if not col:
                return None
            val = rec.get(col)
            return float(val) if isinstance(val, (int, float, str)) else None

        return PreviewRow(
            row_number=idx,
            raw_time=str(raw_t),
            parsed_utc=parsed_utc,
            open=_opt_float(mapping.open_column),
            high=_opt_float(mapping.high_column),
            low=_opt_float(mapping.low_column),
            close=_opt_float(mapping.close_column),
            volume=_opt_float(mapping.volume_column),
            spread=_opt_float(mapping.spread_column),
        )

    head_previews = [_to_preview(i + 1, rec) for i, rec in enumerate(rows_dict)]
    tail_start = max(1, total_rows - len(tail_dict) + 1)
    tail_previews = [_to_preview(tail_start + i, rec) for i, rec in enumerate(tail_dict)]
    dts = [p.parsed_utc for p in head_previews if p.parsed_utc is not None]
    deltas = [int((dts[i] - dts[i - 1]).total_seconds()) for i in range(1, len(dts))]
    tf = infer_resolution_from_deltas(deltas)
    sym_candidates = _extract_symbol_candidates(resolved)
    resolved_sym = None
    suggested_sym = sym_candidates[0] if sym_candidates else None
    for cand in sym_candidates:
        match = registry.resolve_alias(cand)
        if match is not None:
            resolved_sym = match.symbol
            suggested_sym = match.symbol
            break

    return FileInspectionResult(
        file_path=str(resolved),
        file_name=resolved.name,
        file_size_bytes=size_bytes,
        file_hash=file_hash,
        file_format="parquet",
        delimiter=",",
        decimal_separator=".",
        has_header=True,
        columns=columns,
        timestamp_format=TimestampFormat.ISO_8601,
        has_explicit_offset=True,
        column_mapping=mapping,
        detected_resolutions=[tf],
        bar_timestamp_convention=BarTimestampConvention.OPEN,
        convention_reason="Parquet UTC timestamps treated as bar OPEN times.",
        suggested_symbol=suggested_sym,
        resolved_registry_symbol=resolved_sym,
        suggested_timezone="UTC",
        estimated_rows=total_rows,
        already_imported=already_imported,
        preview_head=head_previews,
        preview_tail=tail_previews,
    )


def scan_folder_for_data_files(folder_path: Path) -> list[Path]:
    """Recursively discover importable market files while skipping gap-report .txt files."""
    resolved = folder_path.expanduser().resolve()
    if not resolved.is_dir():
        raise NotFoundError(
            f"Folder does not exist: {folder_path}",
            details={"folder_path": str(folder_path)},
        )
    supported_ext = {".csv", ".tsv", ".txt", ".parquet"}
    results: list[Path] = []
    for root, _dirs, files in os.walk(resolved):
        for fname in sorted(files):
            candidate = Path(root) / fname
            if candidate.suffix.lower() not in supported_ext:
                continue
            if is_histdata_gap_report(candidate):
                continue
            results.append(candidate)
    return sorted(results)
