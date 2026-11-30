"""Streaming validation engine, transparent quality scoring, and CSV/JSON export."""

from __future__ import annotations

import csv
import io
import json
import math
import statistics
from collections import deque
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from app.core.timeframes import Timeframe, format_iso_utc
from app.ingestion.gap_reports import KnownGapAnnotation
from app.instruments.models import Instrument
from app.providers.models import QualityBreakdown
from app.validation.gaps import classify_gap
from app.validation.models import (
    IssueSeverity,
    IssueType,
    QuarantinedRowRecord,
    SegmentValidationResult,
    ValidationIssueRecord,
)

MAX_STORED_QUARANTINE_SAMPLES = 2000


@dataclass(slots=True)
class BarInputRow:
    """Normalized candidate bar row fed into the streaming segment validator."""

    row_number: int
    raw_time: str
    time_utc: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float | None
    spread: float | None
    bid_open: float | None = None
    bid_high: float | None = None
    bid_low: float | None = None
    bid_close: float | None = None
    ask_open: float | None = None
    ask_high: float | None = None
    ask_low: float | None = None
    ask_close: float | None = None
    is_dst_ambiguous: bool = False
    is_dst_nonexistent: bool = False
    dst_note: str | None = None
    raw_row: dict[str, Any] | None = None


def compute_quality_breakdown(
    *,
    native_resolution: Timeframe,
    total_candidate_rows: int,
    error_rows: int,
    unexplained_gap_count: int,
    unexplained_gap_bars: int,
    outlier_count: int,
    streak_count: int,
    dst_nonexistent_count: int,
    mixed_resolution: bool,
    has_spread: bool,
    has_volume: bool,
) -> QualityBreakdown:
    """Compute a transparent 0-100 quality score with explicit category sub-scores.

    Formula:
    - Integrity (0-35): penalizes quarantined error rows proportionally + 2pt error floor
    - Completeness (0-30): penalizes unexplained missing bars & unexplained gap occurrences
    - Consistency (0-20): penalizes outliers, zero-range streaks, DST gaps, mixed-res splits
    - Richness (0-15): +8 spread present, +4 volume present, +3 native 1m resolution
    """
    deductions: list[str] = []
    denom = max(1, total_candidate_rows)

    if error_rows > 0:
        err_pen = min(35.0, (error_rows / denom) * 3500.0 + 2.0)
        integrity = max(0.0, 35.0 - err_pen)
        deductions.append(f"Integrity -{err_pen:.2f}: {error_rows} error/quarantined row(s)")
    else:
        integrity = 35.0

    if unexplained_gap_count > 0:
        missing_ratio = unexplained_gap_bars / max(1, denom + unexplained_gap_bars)
        gap_pen = min(30.0, missing_ratio * 300.0 + min(10.0, unexplained_gap_count * 0.1))
        completeness = max(0.0, 30.0 - gap_pen)
        deductions.append(
            f"Completeness -{gap_pen:.2f}: {unexplained_gap_count} unexplained gap(s) "
            f"(~{unexplained_gap_bars} bars)"
        )
    else:
        completeness = 30.0

    cons_pen = (
        outlier_count * 0.5
        + streak_count * 0.5
        + dst_nonexistent_count * 1.0
        + (1.0 if mixed_resolution else 0.0)
    )
    cons_pen = min(20.0, cons_pen)
    consistency = max(0.0, 20.0 - cons_pen)
    if cons_pen > 0:
        deductions.append(
            f"Consistency -{cons_pen:.2f}: outliers={outlier_count}, streaks={streak_count}, "
            f"dst_gaps={dst_nonexistent_count}, mixed_res={mixed_resolution}"
        )

    richness = (
        (8.0 if has_spread else 0.0)
        + (4.0 if has_volume else 0.0)
        + (3.0 if native_resolution == Timeframe.M1 else 0.0)
    )
    if not has_spread:
        deductions.append("Richness -8.00: no non-zero spread data")
    if not has_volume:
        deductions.append("Richness -4.00: volume missing or all zero")
    if native_resolution != Timeframe.M1:
        deductions.append(
            f"Richness -3.00: native resolution is {native_resolution.value} (not 1m)"
        )

    total = round(max(0.0, min(100.0, integrity + completeness + consistency + richness)), 2)
    return QualityBreakdown(
        integrity_score=round(integrity, 2),
        completeness_score=round(completeness, 2),
        consistency_score=round(consistency, 2),
        richness_score=round(richness, 2),
        total_score=total,
        deductions=deductions,
    )


class StreamingSegmentValidator:
    """Bounded-memory validator checking OHLC, duplicates, outliers, gaps, volume, spread, DST."""

    def __init__(
        self,
        *,
        instrument: Instrument,
        native_resolution: Timeframe,
        known_gaps: list[KnownGapAnnotation] | None = None,
        mixed_resolution: bool = False,
        quarantine_sink: list[QuarantinedRowRecord] | None = None,
    ) -> None:
        self._instrument = instrument
        self._resolution = native_resolution
        self._known_gaps = known_gaps or []
        self._mixed_resolution = mixed_resolution
        self._step_sec = native_resolution.duration_seconds or 30 * 86400

        self._total_candidates = 0
        self._valid_count = 0
        self._quarantined_count = 0
        self._quarantine_samples: list[QuarantinedRowRecord] = (
            quarantine_sink if quarantine_sink is not None else []
        )
        self._issues: list[ValidationIssueRecord] = []

        self._start_utc: datetime | None = None
        self._end_utc: datetime | None = None
        self._prev_bar: BarInputRow | None = None

        self._recent_ranges: deque[float] = deque(maxlen=60)
        self._recent_abs_changes: deque[float] = deque(maxlen=60)

        self._flat_streak_len = 0
        self._flat_streak_start: datetime | None = None
        self._streak_count = 0
        self._outlier_count = 0

        self._unexplained_gap_count = 0
        self._unexplained_gap_bars = 0
        self._known_gap_count = 0
        self._weekend_gap_count = 0
        self._holiday_gap_count = 0

        self._volume_missing_count = 0
        self._volume_zero_count = 0
        self._volume_positive_count = 0

        self._spread_missing_count = 0
        self._spread_zero_count = 0
        self._spread_positive_count = 0
        self._spread_from_utc: datetime | None = None
        self._implausible_spread_count = 0

        self._dst_ambiguous_count = 0
        self._dst_nonexistent_count = 0
        self._exact_dup_count = 0

        if mixed_resolution:
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.WARNING,
                    type=IssueType.MIXED_RESOLUTION_SPLIT,
                    count=1,
                    details={"native_resolution": native_resolution.value},
                )
            )

    def _quarantine(self, row: BarInputRow, issue_type: IssueType, reason: str) -> None:
        self._quarantined_count += 1
        if self._quarantined_count <= 500:
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.ERROR,
                    type=issue_type,
                    start_utc=format_iso_utc(row.time_utc),
                    end_utc=format_iso_utc(row.time_utc),
                    count=1,
                    details={"row_number": row.row_number, "reason": reason},
                )
            )
        if len(self._quarantine_samples) < MAX_STORED_QUARANTINE_SAMPLES:
            raw_payload = row.raw_row or {
                "raw_time": row.raw_time,
                "open": row.open,
                "high": row.high,
                "low": row.low,
                "close": row.close,
                "volume": row.volume,
                "spread": row.spread,
            }
            self._quarantine_samples.append(
                QuarantinedRowRecord(
                    row_number=row.row_number,
                    raw_time=row.raw_time,
                    time_utc=format_iso_utc(row.time_utc),
                    reason=reason,
                    raw_row=raw_payload,
                )
            )

    def _flush_flat_streak(self, end_time: datetime) -> None:
        if self._flat_streak_len >= 10 and self._flat_streak_start is not None:
            self._streak_count += 1
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.WARNING,
                    type=IssueType.ZERO_RANGE_STREAK,
                    start_utc=format_iso_utc(self._flat_streak_start),
                    end_utc=format_iso_utc(end_time),
                    count=self._flat_streak_len,
                    details={"streak_bars": self._flat_streak_len},
                )
            )
        self._flat_streak_len = 0
        self._flat_streak_start = None

    def process_row(self, row: BarInputRow) -> bool:
        """Validate one bar row. Returns True if accepted, False if quarantined/skipped."""
        self._total_candidates += 1

        if row.is_dst_ambiguous:
            self._dst_ambiguous_count += 1
            if self._dst_ambiguous_count <= 20:
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.INFO,
                        type=IssueType.DST_AMBIGUOUS_TIME,
                        start_utc=format_iso_utc(row.time_utc),
                        end_utc=format_iso_utc(row.time_utc),
                        count=1,
                        details={"note": row.dst_note or "Ambiguous DST timestamp resolved"},
                    )
                )

        if row.is_dst_nonexistent:
            self._dst_nonexistent_count += 1
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.WARNING,
                    type=IssueType.DST_NONEXISTENT_TIME,
                    start_utc=format_iso_utc(row.time_utc),
                    end_utc=format_iso_utc(row.time_utc),
                    count=1,
                    details={"note": row.dst_note or "Non-existent DST local timestamp"},
                )
            )

        prices = (row.open, row.high, row.low, row.close)
        if any(not math.isfinite(p) or p <= 0.0 for p in prices):
            self._quarantine(
                row,
                IssueType.INVALID_PRICE,
                f"Zero, negative, or non-finite OHLC price: {prices}",
            )
            return False

        if (
            row.high < row.low
            or row.high < max(row.open, row.close)
            or row.low > min(row.open, row.close)
        ):
            self._quarantine(
                row,
                IssueType.INVALID_OHLC,
                f"OHLC envelope violation: O={row.open}, H={row.high}, L={row.low}, C={row.close}",
            )
            return False

        if row.spread is not None and (not math.isfinite(row.spread) or row.spread < 0.0):
            self._quarantine(
                row,
                IssueType.SPREAD_NEGATIVE,
                f"Negative or invalid spread value: {row.spread}",
            )
            return False

        if self._prev_bar is not None:
            if row.time_utc < self._prev_bar.time_utc:
                self._quarantine(
                    row,
                    IssueType.OUT_OF_ORDER,
                    f"Timestamp {format_iso_utc(row.time_utc)} precedes previous "
                    f"{format_iso_utc(self._prev_bar.time_utc)}",
                )
                return False

            if row.time_utc == self._prev_bar.time_utc:
                same_ohlc = (
                    row.open == self._prev_bar.open
                    and row.high == self._prev_bar.high
                    and row.low == self._prev_bar.low
                    and row.close == self._prev_bar.close
                )
                if same_ohlc:
                    self._exact_dup_count += 1
                    self._issues.append(
                        ValidationIssueRecord(
                            severity=IssueSeverity.INFO,
                            type=IssueType.DUPLICATE_EXACT,
                            start_utc=format_iso_utc(row.time_utc),
                            end_utc=format_iso_utc(row.time_utc),
                            count=1,
                            details={"row_number": row.row_number},
                        )
                    )
                    return False
                self._quarantine(
                    row,
                    IssueType.DUPLICATE_CONFLICT,
                    f"Conflicting duplicate timestamp at {format_iso_utc(row.time_utc)}",
                )
                return False

            # Check gap vs expected bar spacing
            delta_sec = int((row.time_utc - self._prev_bar.time_utc).total_seconds())
            if delta_sec > int(self._step_sec * 1.5):
                gap_type, reason = classify_gap(
                    self._prev_bar.time_utc,
                    row.time_utc,
                    instrument=self._instrument,
                    known_gaps=self._known_gaps,
                )
                missing_bars = max(1, (delta_sec // self._step_sec) - 1)
                if gap_type == IssueType.GAP_UNEXPLAINED:
                    self._unexplained_gap_count += 1
                    self._unexplained_gap_bars += missing_bars
                    sev = IssueSeverity.WARNING
                    if len([i for i in self._issues if i.type == IssueType.GAP_UNEXPLAINED]) < 500:
                        self._issues.append(
                            ValidationIssueRecord(
                                severity=sev,
                                type=gap_type,
                                start_utc=format_iso_utc(self._prev_bar.time_utc),
                                end_utc=format_iso_utc(row.time_utc),
                                count=missing_bars,
                                details={"gap_seconds": delta_sec, "reason": reason},
                            )
                        )
                else:
                    if gap_type == IssueType.GAP_KNOWN_SOURCE:
                        self._known_gap_count += 1
                    elif gap_type == IssueType.GAP_EXPECTED_HOLIDAY:
                        self._holiday_gap_count += 1
                    else:
                        self._weekend_gap_count += 1

            # Outlier detection (flag only, never delete!)
            if len(self._recent_ranges) >= 20:
                med_range = statistics.median(self._recent_ranges)
                bar_range = row.high - row.low
                if (
                    med_range > 0
                    and bar_range > med_range * 15.0
                    and (bar_range / row.close) > 0.015
                ):
                    self._outlier_count += 1
                    self._issues.append(
                        ValidationIssueRecord(
                            severity=IssueSeverity.WARNING,
                            type=IssueType.EXTREME_RANGE_OUTLIER,
                            start_utc=format_iso_utc(row.time_utc),
                            end_utc=format_iso_utc(row.time_utc),
                            count=1,
                            details={
                                "bar_range": bar_range,
                                "median_range": med_range,
                            },
                        )
                    )
            if len(self._recent_abs_changes) >= 20:
                med_chg = statistics.median(self._recent_abs_changes)
                jump = abs(row.close - self._prev_bar.close)
                if med_chg > 0 and jump > med_chg * 15.0 and (jump / self._prev_bar.close) > 0.015:
                    self._outlier_count += 1
                    self._issues.append(
                        ValidationIssueRecord(
                            severity=IssueSeverity.WARNING,
                            type=IssueType.PRICE_JUMP_OUTLIER,
                            start_utc=format_iso_utc(row.time_utc),
                            end_utc=format_iso_utc(row.time_utc),
                            count=1,
                            details={
                                "jump": jump,
                                "median_change": med_chg,
                            },
                        )
                    )

            self._recent_abs_changes.append(abs(row.close - self._prev_bar.close))

        self._recent_ranges.append(row.high - row.low)

        # Zero-range candle streak tracking
        if row.open == row.high == row.low == row.close:
            if self._flat_streak_len == 0:
                self._flat_streak_start = row.time_utc
            self._flat_streak_len += 1
        else:
            if self._prev_bar is not None:
                self._flush_flat_streak(self._prev_bar.time_utc)

        # Volume accounting
        if row.volume is None:
            self._volume_missing_count += 1
        elif row.volume == 0.0:
            self._volume_zero_count += 1
        else:
            self._volume_positive_count += 1

        # Spread accounting
        if row.spread is None:
            self._spread_missing_count += 1
        elif row.spread == 0.0:
            self._spread_zero_count += 1
        else:
            self._spread_positive_count += 1
            if self._spread_from_utc is None:
                self._spread_from_utc = row.time_utc
            if row.spread > row.close * 0.05:
                self._implausible_spread_count += 1
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.WARNING,
                        type=IssueType.SPREAD_IMPLAUSIBLE,
                        start_utc=format_iso_utc(row.time_utc),
                        end_utc=format_iso_utc(row.time_utc),
                        count=1,
                        details={"spread": row.spread, "close": row.close},
                    )
                )

        if self._start_utc is None:
            self._start_utc = row.time_utc
        self._end_utc = row.time_utc
        self._prev_bar = row
        self._valid_count += 1
        return True

    def finalize(self) -> SegmentValidationResult:
        """Finalize aggregate checks (volume, spread, trailing streaks, quality score)."""
        if self._prev_bar is not None:
            self._flush_flat_streak(self._prev_bar.time_utc)

        start = self._start_utc or datetime.fromtimestamp(0, tz=self._instrument_utc())
        end = self._end_utc or start

        # Summary gap counts for non-error expected gaps
        if self._weekend_gap_count > 0:
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.INFO,
                    type=IssueType.GAP_EXPECTED_WEEKEND,
                    start_utc=format_iso_utc(start),
                    end_utc=format_iso_utc(end),
                    count=self._weekend_gap_count,
                    details={"expected_weekend_or_rollover_breaks": self._weekend_gap_count},
                )
            )
        if self._holiday_gap_count > 0:
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.INFO,
                    type=IssueType.GAP_EXPECTED_HOLIDAY,
                    start_utc=format_iso_utc(start),
                    end_utc=format_iso_utc(end),
                    count=self._holiday_gap_count,
                    details={"expected_holiday_breaks": self._holiday_gap_count},
                )
            )
        if self._known_gap_count > 0:
            self._issues.append(
                ValidationIssueRecord(
                    severity=IssueSeverity.INFO,
                    type=IssueType.GAP_KNOWN_SOURCE,
                    start_utc=format_iso_utc(start),
                    end_utc=format_iso_utc(end),
                    count=self._known_gap_count,
                    details={"known_source_gaps_matched": self._known_gap_count},
                )
            )

        has_volume = self._volume_positive_count > 0
        if self._valid_count > 0:
            if self._volume_missing_count == self._valid_count:
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.INFO,
                        type=IssueType.MISSING_VOLUME,
                        start_utc=format_iso_utc(start),
                        end_utc=format_iso_utc(end),
                        count=self._volume_missing_count,
                        details={"note": "Source does not include volume."},
                    )
                )
            elif not has_volume:
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.INFO,
                        type=IssueType.ALL_ZERO_VOLUME,
                        start_utc=format_iso_utc(start),
                        end_utc=format_iso_utc(end),
                        count=self._volume_zero_count,
                        details={"note": "All volume values are zero (typical for spot FX/CFD)."},
                    )
                )

        has_spread = self._spread_positive_count > 0
        if self._valid_count > 0:
            if self._spread_missing_count == self._valid_count:
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.INFO,
                        type=IssueType.SPREAD_MISSING,
                        start_utc=format_iso_utc(start),
                        end_utc=format_iso_utc(end),
                        count=self._spread_missing_count,
                        details={"note": "Source has no spread or bid/ask columns."},
                    )
                )
            elif not has_spread:
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.INFO,
                        type=IssueType.SPREAD_ALL_ZERO,
                        start_utc=format_iso_utc(start),
                        end_utc=format_iso_utc(end),
                        count=self._spread_zero_count,
                        details={"note": "Spread column is zero across entire segment."},
                    )
                )
            elif self._spread_zero_count > 0 and self._spread_from_utc is not None:
                self._issues.append(
                    ValidationIssueRecord(
                        severity=IssueSeverity.INFO,
                        type=IssueType.SPREAD_PARTIAL_ZERO,
                        start_utc=format_iso_utc(start),
                        end_utc=format_iso_utc(self._spread_from_utc),
                        count=self._spread_zero_count,
                        details={
                            "spread_usable_from_utc": format_iso_utc(self._spread_from_utc),
                            "zero_spread_rows": self._spread_zero_count,
                        },
                    )
                )

        breakdown = compute_quality_breakdown(
            native_resolution=self._resolution,
            total_candidate_rows=self._total_candidates,
            error_rows=self._quarantined_count,
            unexplained_gap_count=self._unexplained_gap_count,
            unexplained_gap_bars=self._unexplained_gap_bars,
            outlier_count=self._outlier_count,
            streak_count=self._streak_count,
            dst_nonexistent_count=self._dst_nonexistent_count,
            mixed_resolution=self._mixed_resolution,
            has_spread=has_spread,
            has_volume=has_volume,
        )

        return SegmentValidationResult(
            symbol=self._instrument.symbol,
            native_resolution=self._resolution,
            start_utc=start,
            end_utc=end,
            valid_row_count=self._valid_count,
            quarantined_count=self._quarantined_count,
            has_spread=has_spread,
            spread_from_utc=self._spread_from_utc,
            has_volume=has_volume,
            quality_breakdown=breakdown,
            issues=self._issues,
            quarantined_rows=self._quarantine_samples,
        )

    @staticmethod
    def _instrument_utc() -> Any:
        from datetime import UTC

        return UTC


def export_validation_report_json(
    *,
    symbol: str,
    segments: list[dict[str, Any]],
    issues: list[dict[str, Any]],
    seams: list[dict[str, Any]],
    quarantined_count: int,
) -> str:
    """Serialize a complete validation report as pretty JSON."""
    return json.dumps(
        {
            "symbol": symbol,
            "quarantined_rows_count": quarantined_count,
            "segments": segments,
            "issues": issues,
            "seams": seams,
        },
        indent=2,
    )


def export_validation_report_csv(issues: list[dict[str, Any]]) -> str:
    """Serialize validation issues list into CSV text."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        ["id", "symbol", "severity", "type", "start_utc", "end_utc", "count", "details"]
    )
    for item in issues:
        writer.writerow(
            [
                item.get("id", ""),
                item.get("symbol", ""),
                item.get("severity", ""),
                item.get("type", ""),
                item.get("start_utc", ""),
                item.get("end_utc", ""),
                item.get("count", ""),
                json.dumps(item.get("details", {})),
            ]
        )
    return buf.getvalue()
