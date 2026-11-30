"""Canonical timeframes and UTC-only date/time helpers (no resampling in Phase 0)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from enum import StrEnum


class Timeframe(StrEnum):
    """Canonical chart and data timeframes supported across Trading Astra."""

    M1 = "1m"
    M5 = "5m"
    M15 = "15m"
    M30 = "30m"
    H1 = "1H"
    H2 = "2H"
    H4 = "4H"
    D1 = "1D"
    W1 = "1W"
    MN1 = "1M"

    @property
    def fixed_duration(self) -> timedelta | None:
        """Exact fixed duration, or `None` for calendar-variable timeframes (`1M`)."""
        seconds = _FIXED_TIMEFRAME_SECONDS[self]
        return timedelta(seconds=seconds) if seconds is not None else None

    @property
    def nominal_duration(self) -> timedelta:
        """Approximate duration (uses 30 days for `1M`) for UI/sorting hints only."""
        seconds = _FIXED_TIMEFRAME_SECONDS[self]
        if seconds is not None:
            return timedelta(seconds=seconds)
        return timedelta(days=30)

    @property
    def duration_seconds(self) -> int | None:
        """Duration in seconds for fixed-length timeframes, or `None` for `1M`."""
        return _FIXED_TIMEFRAME_SECONDS[self]

    @property
    def is_fixed_duration(self) -> bool:
        """Return True when every bar of this timeframe spans a constant number of seconds."""
        return _FIXED_TIMEFRAME_SECONDS[self] is not None


_FIXED_TIMEFRAME_SECONDS: dict[Timeframe, int | None] = {
    Timeframe.M1: 60,
    Timeframe.M5: 5 * 60,
    Timeframe.M15: 15 * 60,
    Timeframe.M30: 30 * 60,
    Timeframe.H1: 60 * 60,
    Timeframe.H2: 2 * 60 * 60,
    Timeframe.H4: 4 * 60 * 60,
    Timeframe.D1: 24 * 60 * 60,
    Timeframe.W1: 7 * 24 * 60 * 60,
    Timeframe.MN1: None,
}


def utc_now() -> datetime:
    """Return the current UTC timezone-aware datetime."""
    return datetime.now(UTC)


def utc_now_ms() -> int:
    """Return the current UTC timestamp in integer milliseconds since Unix epoch."""
    return to_utc_ms(utc_now())


def ensure_utc(dt: datetime, *, assume_utc_if_naive: bool = False) -> datetime:
    """Normalize a datetime to UTC; reject naive datetimes unless explicitly allowed."""
    if dt.tzinfo is None or dt.utcoffset() is None:
        if not assume_utc_if_naive:
            raise ValueError(
                "Naive datetime passed where a timezone-aware UTC datetime is required."
            )
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def to_utc_ms(dt: datetime, *, assume_utc_if_naive: bool = False) -> int:
    """Convert a datetime to UTC epoch milliseconds."""
    utc_dt = ensure_utc(dt, assume_utc_if_naive=assume_utc_if_naive)
    return int(round(utc_dt.timestamp() * 1000))


def from_utc_ms(ms: int) -> datetime:
    """Convert UTC epoch milliseconds into a timezone-aware UTC datetime."""
    return datetime.fromtimestamp(ms / 1000.0, tz=UTC)


def parse_iso_utc(value: str) -> datetime:
    """Parse an ISO-8601 timestamp string (requiring explicit offset or `Z`) as UTC."""
    normalized = value.strip()
    if normalized.endswith("Z"):
        normalized = f"{normalized[:-1]}+00:00"
    dt = datetime.fromisoformat(normalized)
    return ensure_utc(dt, assume_utc_if_naive=False)


def format_iso_utc(dt: datetime) -> str:
    """Format a datetime as an ISO-8601 UTC string ending with `Z`."""
    utc_dt = ensure_utc(dt, assume_utc_if_naive=False)
    return utc_dt.isoformat().replace("+00:00", "Z")
