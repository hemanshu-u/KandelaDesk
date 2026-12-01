"""DST-aware timezone parsing and streaming local-to-UTC timestamp conversion."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.core.errors import BadRequestError
from app.ingestion.models import TimestampFormat

_LONDON_TZ = ZoneInfo("Europe/London")
_FIVE_HOURS = timedelta(hours=5)


class _EuDstEasternTz(tzinfo):
    """Eastern offset (`UTC-05:00` winter / `UTC-04:00` summer) switching on EU DST dates."""

    def utcoffset(self, dt: datetime | None) -> timedelta:
        if dt is None:
            return -_FIVE_HOURS
        london_local = (dt.replace(tzinfo=None) + _FIVE_HOURS).replace(
            tzinfo=_LONDON_TZ,
            fold=dt.fold,
        )
        london_off = _LONDON_TZ.utcoffset(london_local) or timedelta(0)
        return london_off - _FIVE_HOURS

    def dst(self, dt: datetime | None) -> timedelta:
        if dt is None:
            return timedelta(0)
        london_local = (dt.replace(tzinfo=None) + _FIVE_HOURS).replace(
            tzinfo=_LONDON_TZ,
            fold=dt.fold,
        )
        return _LONDON_TZ.dst(london_local) or timedelta(0)

    def tzname(self, dt: datetime | None) -> str:
        return "EDT-EU" if self.dst(dt) != timedelta(0) else "EST-EU"

    def fromutc(self, dt: datetime) -> datetime:
        if dt.tzinfo is not self:
            raise ValueError("fromutc: dt.tzinfo is not self")
        london_wall = _LONDON_TZ.fromutc(dt.replace(tzinfo=_LONDON_TZ))
        shifted = london_wall.replace(tzinfo=None) - _FIVE_HOURS
        return shifted.replace(tzinfo=self, fold=london_wall.fold)


EST5EDT_EU = _EuDstEasternTz()

_FIXED_OFFSET_RE = re.compile(
    r"^(?:UTC|GMT)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$",
    re.IGNORECASE,
)

# Common friendly aliases for fixed non-DST offsets
_FIXED_ALIASES: dict[str, tzinfo] = {
    "UTC": UTC,
    "Z": UTC,
    "EST": timezone(timedelta(hours=-5), name="EST"),
    "EDT": timezone(timedelta(hours=-4), name="EDT"),
    "IST": ZoneInfo("Asia/Kolkata"),
}

_CUSTOM_DST_ALIASES: dict[str, tzinfo] = {
    "EST5EDT_EU": EST5EDT_EU,
    "EU_EASTERN": EST5EDT_EU,
    "AMERICA/NEW_YORK_EU_DST": EST5EDT_EU,
}


def parse_timezone_spec(tz_spec: str) -> tzinfo:
    """Resolve an IANA timezone name or fixed offset string (`EST`, `EST5EDT_EU`, `UTC-5`)."""
    cleaned = tz_spec.strip()
    if not cleaned:
        raise BadRequestError("Source timezone specification must not be empty.")

    upper = cleaned.upper()
    if upper in _FIXED_ALIASES:
        return _FIXED_ALIASES[upper]
    if upper in _CUSTOM_DST_ALIASES:
        return _CUSTOM_DST_ALIASES[upper]

    if upper.startswith("UTC") and len(cleaned) > 3:
        offset_part = cleaned[3:].strip()
        match = _FIXED_OFFSET_RE.match(offset_part)
        if match:
            return _match_to_fixed_tz(match)

    match = _FIXED_OFFSET_RE.match(cleaned)
    if match:
        return _match_to_fixed_tz(match)

    try:
        return ZoneInfo(cleaned)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise BadRequestError(
            f"Unsupported or unknown timezone: {tz_spec!r}.",
            details={"timezone": tz_spec},
        ) from exc


def _match_to_fixed_tz(match: re.Match[str]) -> timezone:
    sign = 1 if match.group(1) == "+" else -1
    hours = int(match.group(2))
    minutes = int(match.group(3) or "0")
    if hours > 14 or minutes >= 60:
        raise BadRequestError(f"Invalid fixed UTC offset: {match.group(0)!r}.")
    delta = timedelta(hours=hours, minutes=minutes) * sign
    label = f"UTC{match.group(1)}{hours:02d}:{minutes:02d}"
    return timezone(delta, name=label)


def is_fixed_timezone(tz: tzinfo) -> bool:
    """Return True when `tz` is a constant-offset `timezone` rather than a DST `ZoneInfo`."""
    return isinstance(tz, timezone)


@dataclass(frozen=True, slots=True)
class TimestampConversionResult:
    """Result of parsing a raw timestamp string and normalizing it to UTC."""

    time_utc: datetime
    had_explicit_offset: bool
    is_dst_ambiguous: bool = False
    is_dst_nonexistent: bool = False
    resolution_note: str | None = None


def parse_raw_datetime(
    raw_value: str,
    fmt: TimestampFormat = TimestampFormat.AUTO,
    *,
    raw_time_part: str | None = None,
) -> tuple[datetime, bool]:
    """Parse a raw timestamp (or date + time pair) into `(dt, has_explicit_offset)`."""
    text = raw_value.strip()
    if raw_time_part is not None:
        text = f"{text} {raw_time_part.strip()}".strip()

    if not text:
        raise ValueError("Empty timestamp value.")

    if fmt in (TimestampFormat.EPOCH_SECONDS, TimestampFormat.EPOCH_MILLIS):
        num = float(text)
        if fmt == TimestampFormat.EPOCH_MILLIS:
            num = num / 1000.0
        return datetime.fromtimestamp(num, tz=UTC), True

    if fmt == TimestampFormat.AUTO and re.fullmatch(r"\d{10,13}(?:\.\d+)?", text):
        num = float(text)
        if num >= 1_000_000_000_000:
            num = num / 1000.0
        return datetime.fromtimestamp(num, tz=UTC), True

    if fmt == TimestampFormat.HISTDATA_COMPACT or (
        fmt == TimestampFormat.AUTO and re.fullmatch(r"\d{8}\s+\d{6}", text)
    ):
        dt = datetime.strptime(" ".join(text.split()), "%Y%m%d %H%M%S")
        return dt, False

    # Try ISO-8601 first (covers `2026-06-01 20:00:00+00:00` and `...Z`)
    iso_candidate = f"{text[:-1]}+00:00" if text.endswith("Z") else text
    try:
        dt = datetime.fromisoformat(iso_candidate)
        has_offset = dt.tzinfo is not None and dt.utcoffset() is not None
        return dt, has_offset
    except ValueError:
        pass

    for strp_fmt in (
        "%Y.%m.%d %H:%M:%S",
        "%Y.%m.%d %H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%Y/%m/%d %H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%d.%m.%Y %H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
        "%Y%m%d%H%M%S",
        "%Y-%m-%d",
        "%Y.%m.%d",
    ):
        try:
            return datetime.strptime(text, strp_fmt), False
        except ValueError:
            continue

    raise ValueError(f"Unrecognized timestamp format: {text!r}")


class LocalToUtcConverter:
    """Stateful stream converter from source local time to UTC with explicit DST checks."""

    def __init__(self, source_timezone: str) -> None:
        self._tz_name = source_timezone
        self._tz = parse_timezone_spec(source_timezone)
        self._prev_utc: datetime | None = None

    @property
    def timezone_name(self) -> str:
        return self._tz_name

    def convert(
        self,
        raw_value: str,
        fmt: TimestampFormat = TimestampFormat.AUTO,
        *,
        raw_time_part: str | None = None,
    ) -> TimestampConversionResult:
        """Parse and convert a timestamp to UTC, flagging DST ambiguities and gaps."""
        parsed, has_offset = parse_raw_datetime(raw_value, fmt, raw_time_part=raw_time_part)
        if has_offset:
            utc_dt = parsed.astimezone(UTC)
            self._prev_utc = utc_dt
            return TimestampConversionResult(time_utc=utc_dt, had_explicit_offset=True)

        naive = parsed.replace(tzinfo=None)

        # Fixed offsets (UTC, EST, +05:30) have no DST transitions.
        if is_fixed_timezone(self._tz):
            utc_dt = naive.replace(tzinfo=self._tz).astimezone(UTC)
            self._prev_utc = utc_dt
            return TimestampConversionResult(time_utc=utc_dt, had_explicit_offset=False)

        # Check for non-existent spring-forward local time via round-trip comparison.
        dt_fold0 = naive.replace(tzinfo=self._tz, fold=0)
        utc_fold0 = dt_fold0.astimezone(UTC)
        roundtrip_wall = utc_fold0.astimezone(self._tz).replace(tzinfo=None)

        if roundtrip_wall != naive:
            # Non-existent local wall time during spring-forward DST gap.
            # Advance to valid post-transition UTC instant and flag explicitly.
            shift = roundtrip_wall - naive
            utc_dt = utc_fold0
            self._prev_utc = utc_dt
            return TimestampConversionResult(
                time_utc=utc_dt,
                had_explicit_offset=False,
                is_dst_nonexistent=True,
                resolution_note=(
                    f"Non-existent local time {naive.isoformat()} in {self._tz_name} "
                    f"(spring-forward DST gap of {shift}); resolved to {utc_dt.isoformat()}"
                ),
            )

        # Check for ambiguous fall-back local time (`fold=0` vs `fold=1`).
        dt_fold1 = naive.replace(tzinfo=self._tz, fold=1)
        utc_fold1 = dt_fold1.astimezone(UTC)
        if utc_fold0 != utc_fold1:
            use_second = self._prev_utc is not None and utc_fold0 <= self._prev_utc
            chosen = utc_fold1 if use_second else utc_fold0
            chosen_fold = 1 if use_second else 0
            self._prev_utc = chosen
            return TimestampConversionResult(
                time_utc=chosen,
                had_explicit_offset=False,
                is_dst_ambiguous=True,
                resolution_note=(
                    f"Ambiguous local time {naive.isoformat()} in {self._tz_name} "
                    f"(fall-back DST overlap); selected fold={chosen_fold} -> {chosen.isoformat()}"
                ),
            )

        self._prev_utc = utc_fold0
        return TimestampConversionResult(time_utc=utc_fold0, had_explicit_offset=False)
