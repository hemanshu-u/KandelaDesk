"""Market-hours and holiday-aware gap classification without hardcoding symbols."""

from __future__ import annotations

from datetime import datetime, timedelta

from app.ingestion.gap_reports import KnownGapAnnotation
from app.instruments.models import AssetClass, Instrument
from app.validation.models import IssueType


def _is_weekend_closure(start_utc: datetime, end_utc: datetime) -> bool:
    """Return True if `[start_utc, end_utc]` falls across standard weekend market closure.

    Forex/metals/index CFD sessions generally close Friday ~20:45-22:30 UTC and
    reopen Sunday ~21:00-23:15 UTC (spanning ~47-51 hours). Daily bars can span
    Fri->Mon (72h).
    """
    gap_sec = (end_utc - start_utc).total_seconds()
    # Standard weekend gap is roughly 36h..78h starting Thu/Fri and reopening Sun/Mon
    if not (30 * 3600 <= gap_sec <= 84 * 3600):
        return False
    start_wd = start_utc.weekday()  # Mon=0 .. Sun=6
    end_wd = end_utc.weekday()
    return start_wd in (4, 5) and end_wd in (6, 0)


def _is_major_holiday_gap(start_utc: datetime, end_utc: datetime) -> bool:
    """Detect common global market holiday closures (Christmas, New Year, Good Friday-like)."""
    gap_sec = (end_utc - start_utc).total_seconds()
    if gap_sec < 8 * 3600:
        return False
    cur = start_utc.date()
    end_d = end_utc.date()
    while cur <= end_d:
        if (cur.month == 12 and cur.day in (25, 26)) or (cur.month == 1 and cur.day == 1):
            return True
        cur = cur + timedelta(days=1)
    return False


def _matches_known_source_gap(
    start_utc: datetime,
    end_utc: datetime,
    known_gaps: list[KnownGapAnnotation],
) -> KnownGapAnnotation | None:
    """Match an observed gap against companion gap annotations (allowing 180s slack)."""
    slack = timedelta(seconds=180)
    for ann in known_gaps:
        if ann.start_utc <= end_utc + slack and ann.end_utc >= start_utc - slack:
            return ann
    return None


def _is_daily_rollover_break(
    start_utc: datetime,
    end_utc: datetime,
    instrument: Instrument,
) -> bool:
    """Detect standard 1-hour to 4-hour daily session rollover/maintenance breaks."""
    if instrument.asset_class == AssetClass.CRYPTO:
        return False
    gap_sec = (end_utc - start_utc).total_seconds()
    if not (45 * 60 <= gap_sec <= 5 * 3600):
        return False
    # Forex/Metal daily rollover happens around 21:00-23:05 UTC; US indices around 20:00-23:15 UTC
    return start_utc.hour in (20, 21, 22) and end_utc.hour in (21, 22, 23, 0)


def classify_gap(
    start_utc: datetime,
    end_utc: datetime,
    *,
    instrument: Instrument,
    known_gaps: list[KnownGapAnnotation] | None = None,
) -> tuple[IssueType, str]:
    """Classify a time gap using instrument asset class, market hours, and known reports."""
    if known_gaps:
        matched = _matches_known_source_gap(start_utc, end_utc, known_gaps)
        if matched is not None:
            return (
                IssueType.GAP_KNOWN_SOURCE,
                f"Known gap from {matched.source_file} ({matched.gap_seconds}s).",
            )

    if instrument.asset_class != AssetClass.CRYPTO:
        # Check trading_hours hint for explicit 24/7 mention
        is_24_7 = bool(
            instrument.trading_hours
            and any("24/7" in s for s in instrument.trading_hours.sessions)
        )
        if not is_24_7:
            if _is_weekend_closure(start_utc, end_utc):
                return IssueType.GAP_EXPECTED_WEEKEND, "Expected weekend market closure."
            if _is_major_holiday_gap(start_utc, end_utc):
                return IssueType.GAP_EXPECTED_HOLIDAY, "Expected major holiday closure."
            if _is_daily_rollover_break(start_utc, end_utc, instrument):
                return (
                    IssueType.GAP_EXPECTED_WEEKEND,
                    "Expected daily market rollover/maintenance break.",
                )

    return IssueType.GAP_UNEXPLAINED, "Unexplained gap during expected trading hours."
