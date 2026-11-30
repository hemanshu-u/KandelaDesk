"""Month-by-month timezone & DST verification tool comparing target vs UTC reference."""

from __future__ import annotations

import csv
import math
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.core.errors import BadRequestError, NotFoundError
from app.ingestion.detector import _detect_decimal_separator, _detect_delimiter, _looks_like_header
from app.ingestion.models import (
    BarTimestampConvention,
    MonthlyTimezoneMatch,
    TimestampFormat,
    TimezoneVerificationReport,
)
from app.ingestion.timezone_utils import parse_raw_datetime


def _floor_to_bucket(dt: datetime, bucket_seconds: int) -> datetime:
    epoch_sec = int(dt.timestamp())
    floored = epoch_sec - (epoch_sec % bucket_seconds)
    return datetime.fromtimestamp(floored, tz=UTC)


def _load_utc_reference_bars(
    ref_path: Path,
) -> tuple[dict[datetime, tuple[float, float, float, float]], int]:
    """Load a known-UTC reference file into `{bucket_utc: (O, H, L, C)}` + inferred bucket_sec."""
    with ref_path.open("r", encoding="utf-8", errors="replace") as fh:
        lines = [fh.readline() for _ in range(25)]
    non_empty = [ln.rstrip("\r\n") for ln in lines if ln.strip()]
    delim = _detect_delimiter(non_empty, ref_path.suffix.lower())
    parsed = [next(csv.reader([ln], delimiter=delim)) for ln in non_empty]
    has_header = _looks_like_header(parsed[0])
    dec = _detect_decimal_separator(parsed[1:] if has_header else parsed, delim)

    bars: dict[datetime, tuple[float, float, float, float]] = {}
    times: list[datetime] = []
    with ref_path.open("r", encoding="utf-8", errors="replace") as fh:
        reader = csv.reader(fh, delimiter=delim)
        header = next(reader) if has_header else None
        col_map = {c.strip().lower(): i for i, c in enumerate(header)} if header else {}
        t_i = col_map.get("timestamp", col_map.get("time", col_map.get("time_utc", 0)))
        o_i = col_map.get("open", 1)
        h_i = col_map.get("high", 2)
        l_i = col_map.get("low", 3)
        c_i = col_map.get("close", 4)

        for row in reader:
            if len(row) <= max(t_i, o_i, h_i, l_i, c_i):
                continue
            try:
                dt, has_off = parse_raw_datetime(row[t_i], TimestampFormat.AUTO)
            except ValueError:
                continue
            dt_utc = dt.astimezone(UTC) if has_off else dt.replace(tzinfo=UTC)
            o = float(row[o_i].replace(",", ".") if dec == "," else row[o_i])
            h = float(row[h_i].replace(",", ".") if dec == "," else row[h_i])
            low_v = float(row[l_i].replace(",", ".") if dec == "," else row[l_i])
            c = float(row[c_i].replace(",", ".") if dec == "," else row[c_i])
            bars[dt_utc] = (o, h, low_v, c)
            if len(times) < 500:
                times.append(dt_utc)

    if len(bars) < 2:
        raise BadRequestError(f"Reference file {ref_path.name} has insufficient bars.")

    deltas = sorted(
        int((times[i] - times[i - 1]).total_seconds())
        for i in range(1, len(times))
        if times[i] > times[i - 1]
    )
    bucket_sec = min((d for d in deltas if d >= 300), default=3600)
    # Snap to common reference bucket (e.g. 900s, 3600s)
    if bucket_sec not in (300, 900, 1800, 3600, 14400):
        bucket_sec = 3600
    return bars, bucket_sec


def _pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 3:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys, strict=True))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if dx == 0.0 or dy == 0.0:
        return 0.0
    return num / (dx * dy)


def _format_offset_label(offset_minutes: int) -> str:
    sign = "+" if offset_minutes >= 0 else "-"
    abs_m = abs(offset_minutes)
    return f"UTC{sign}{abs_m // 60:02d}:{abs_m % 60:02d}"


def verify_source_timezone(
    target_file: Path,
    reference_file: Path,
    *,
    delimiter: str | None = None,
    has_header: bool | None = None,
    decimal_separator: str | None = None,
) -> TimezoneVerificationReport:
    """Compare target file against a known-UTC reference across ALL overlapping months."""
    target = target_file.expanduser().resolve()
    ref = reference_file.expanduser().resolve()
    if not target.is_file():
        raise NotFoundError(f"Target file not found: {target_file}")
    if not ref.is_file():
        raise NotFoundError(f"Reference file not found: {reference_file}")

    ref_bars, bucket_sec = _load_utc_reference_bars(ref)
    ref_min = min(ref_bars) - timedelta(days=2)
    ref_max = max(ref_bars) + timedelta(days=2)

    with target.open("r", encoding="utf-8", errors="replace") as fh:
        sample = [fh.readline().rstrip("\r\n") for _ in range(20)]
    non_empty = [ln for ln in sample if ln.strip()]
    eff_delim = delimiter or _detect_delimiter(non_empty, target.suffix.lower())
    parsed_sample = [next(csv.reader([ln], delimiter=eff_delim)) for ln in non_empty]
    eff_header = has_header if has_header is not None else _looks_like_header(parsed_sample[0])
    eff_dec = decimal_separator or _detect_decimal_separator(
        parsed_sample[1:] if eff_header else parsed_sample, eff_delim
    )

    # Aggregate target bars into 1-hour (or bucket_sec) buckets in naive local time
    # keyed by month -> {naive_bucket_as_utc: [O, H, L, C]}
    local_buckets: dict[datetime, list[float]] = {}
    with target.open("r", encoding="utf-8", errors="replace") as fh:
        reader = csv.reader(fh, delimiter=eff_delim)
        header = next(reader) if eff_header else None
        col_map = {c.strip().lower(): i for i, c in enumerate(header)} if header else {}
        t_i = col_map.get("timestamp", col_map.get("time", col_map.get("time_utc", 0)))
        o_i = col_map.get("open", 1)
        h_i = col_map.get("high", 2)
        l_i = col_map.get("low", 3)
        c_i = col_map.get("close", 4)

        for row in reader:
            if len(row) <= max(t_i, o_i, h_i, l_i, c_i):
                continue
            try:
                dt, has_off = parse_raw_datetime(row[t_i], TimestampFormat.AUTO)
            except ValueError:
                continue
            naive_utc_view = dt.astimezone(UTC) if has_off else dt.replace(tzinfo=UTC)
            if naive_utc_view < ref_min or naive_utc_view > ref_max:
                continue
            b = _floor_to_bucket(naive_utc_view, bucket_sec)
            o = float(row[o_i].replace(",", ".") if eff_dec == "," else row[o_i])
            h = float(row[h_i].replace(",", ".") if eff_dec == "," else row[h_i])
            low_v = float(row[l_i].replace(",", ".") if eff_dec == "," else row[l_i])
            c = float(row[c_i].replace(",", ".") if eff_dec == "," else row[c_i])
            cur = local_buckets.get(b)
            if cur is None:
                local_buckets[b] = [o, h, low_v, c]
            else:
                if h > cur[1]:
                    cur[1] = h
                if low_v < cur[2]:
                    cur[2] = low_v
                cur[3] = c

    if not local_buckets:
        raise BadRequestError(
            "No overlapping timestamps found between target file and UTC reference file."
        )

    # Group reference bars by YYYY-MM
    ref_by_month: dict[str, list[tuple[datetime, tuple[float, float, float, float]]]] = defaultdict(
        list
    )
    for dt_utc, ohlc in ref_bars.items():
        ref_by_month[dt_utc.strftime("%Y-%m")].append((dt_utc, ohlc))

    # Candidate UTC offsets in minutes: every whole hour -12..+14 plus +05:30 (IST)
    candidate_offsets = sorted({h * 60 for h in range(-12, 15)} | {330})

    monthly_results: list[MonthlyTimezoneMatch] = []
    prev_offset: int | None = None
    dst_transitions: list[str] = []

    for month in sorted(ref_by_month):
        month_refs = ref_by_month[month]
        # Skip months where target file has no buckets within +/-1 day
        m_min = month_refs[0][0] - timedelta(days=1)
        m_max = month_refs[-1][0] + timedelta(days=1)
        if not any(m_min <= k <= m_max for k in local_buckets):
            continue

        best_offset: int | None = None
        best_mae = float("inf")
        best_corr = 0.0
        best_overlap = 0

        for offset_min in candidate_offsets:
            shift = timedelta(minutes=offset_min)
            errs: list[float] = []
            tgt_deltas: list[float] = []
            ref_deltas: list[float] = []

            for ref_dt, ref_ohlc in month_refs:
                # If local = UTC + offset -> naive bucket key is ref_dt + offset
                local_key = ref_dt + shift
                tgt = local_buckets.get(local_key)
                if tgt is None:
                    continue
                bar_err = (
                    abs(tgt[0] - ref_ohlc[0])
                    + abs(tgt[1] - ref_ohlc[1])
                    + abs(tgt[2] - ref_ohlc[2])
                    + abs(tgt[3] - ref_ohlc[3])
                ) / 4.0
                errs.append(bar_err)
                tgt_deltas.append(tgt[3] - tgt[0])
                ref_deltas.append(ref_ohlc[3] - ref_ohlc[0])

            if len(errs) < 20:
                continue
            mae = sum(errs) / len(errs)
            corr = _pearson(tgt_deltas, ref_deltas)
            # Prefer strongly correlated offsets with minimal MAE
            score = mae * (1.5 - max(0.0, corr))
            best_score = (
                best_mae * (1.5 - max(0.0, best_corr))
                if best_offset is not None
                else float("inf")
            )
            if score < best_score:
                best_offset = offset_min
                best_mae = mae
                best_corr = corr
                best_overlap = len(errs)

        if best_offset is None:
            continue

        is_shift = prev_offset is not None and best_offset != prev_offset
        if is_shift and prev_offset is not None:
            prev_lbl = _format_offset_label(prev_offset)
            cur_lbl = _format_offset_label(best_offset)
            dst_transitions.append(f"{month}: {prev_lbl} -> {cur_lbl}")
        prev_offset = best_offset

        monthly_results.append(
            MonthlyTimezoneMatch(
                month=month,
                overlap_bars=best_overlap,
                detected_offset_minutes=best_offset,
                detected_offset_label=_format_offset_label(best_offset),
                mean_abs_error=round(best_mae, 6),
                correlation_score=round(best_corr, 4),
                is_dst_shift_from_prev=is_shift,
            )
        )

    if not monthly_results:
        raise BadRequestError(
            "Insufficient overlapping bars across months to verify source timezone."
        )

    unique_offsets = {m.detected_offset_minutes for m in monthly_results}
    notes: list[str] = []
    if unique_offsets == {0}:
        recommended_tz = "UTC"
        notes.append("All overlapping months aligned strictly at UTC+00:00.")
    elif unique_offsets == {-300}:
        recommended_tz = "EST"
        notes.append("All overlapping months aligned strictly at fixed UTC-05:00 (no DST).")
    elif unique_offsets <= {-300, -240} and len(unique_offsets) == 2:
        recommended_tz = "America/New_York"
        notes.append(
            "Detected seasonal shift between UTC-05:00 (winter) and UTC-04:00 (summer), "
            "matching US Eastern Daylight Saving Time (America/New_York)."
        )
    elif unique_offsets <= {0, 60} and len(unique_offsets) == 2:
        recommended_tz = "Europe/London"
        notes.append("Detected seasonal shift between UTC+00:00 and UTC+01:00 (Europe/London).")
    elif unique_offsets == {330}:
        recommended_tz = "Asia/Kolkata"
        notes.append("All overlapping months aligned at UTC+05:30 (Asia/Kolkata).")
    else:
        dominant = Counter(m.detected_offset_minutes for m in monthly_results).most_common(1)[0][0]
        recommended_tz = _format_offset_label(dominant)
        notes.append(f"Most frequent detected offset was {recommended_tz}.")

    # Check OPEN vs CLOSE bar timestamp convention across candidate offsets
    conv_scores: dict[BarTimestampConvention, float] = {
        BarTimestampConvention.OPEN: 0.0,
        BarTimestampConvention.CLOSE: 0.0,
    }
    dominant_min = Counter(m.detected_offset_minutes for m in monthly_results).most_common(1)[0][0]
    for conv, extra_shift in (
        (BarTimestampConvention.OPEN, timedelta(0)),
        (BarTimestampConvention.CLOSE, timedelta(seconds=bucket_sec)),
    ):
        shift = timedelta(minutes=dominant_min) + extra_shift
        conv_errs: list[float] = []
        for ref_dt, ref_ohlc in ref_bars.items():
            tgt = local_buckets.get(ref_dt + shift)
            if tgt is None:
                continue
            conv_errs.append(abs(tgt[0] - ref_ohlc[0]) + abs(tgt[3] - ref_ohlc[3]))
            if len(conv_errs) >= 500:
                break
        conv_scores[conv] = (sum(conv_errs) / len(conv_errs)) if conv_errs else float("inf")

    best_convention = (
        BarTimestampConvention.CLOSE
        if conv_scores[BarTimestampConvention.CLOSE]
        < conv_scores[BarTimestampConvention.OPEN] * 0.7
        else BarTimestampConvention.OPEN
    )
    if best_convention == BarTimestampConvention.CLOSE:
        notes.append(
            "Reference comparison shows lower error when shifting timestamps backward by "
            f"{bucket_sec}s, indicating bar CLOSE timestamps."
        )

    avg_corr = sum(m.correlation_score for m in monthly_results) / len(monthly_results)
    confidence = round(max(0.0, min(1.0, avg_corr)), 3)

    return TimezoneVerificationReport(
        target_file=str(target),
        reference_file=str(ref),
        months_analyzed=len(monthly_results),
        recommended_timezone=recommended_tz,
        recommended_bar_convention=best_convention,
        confidence=confidence,
        dst_transitions_detected=dst_transitions,
        monthly_results=monthly_results,
        notes=notes,
    )
