"""DST-aware daily candle anchor alignment and bucket boundary helpers."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pyarrow as pa

from app.core.anchors import DailyCandleAnchor
from app.core.timeframes import Timeframe, ensure_utc

RESOLUTION_RANK: dict[Timeframe, int] = {
    Timeframe.M1: 0,
    Timeframe.M5: 1,
    Timeframe.M15: 2,
    Timeframe.M30: 3,
    Timeframe.H1: 4,
    Timeframe.H2: 5,
    Timeframe.H4: 6,
    Timeframe.D1: 7,
    Timeframe.W1: 8,
    Timeframe.MN1: 9,
}

ANCHOR_ALIGNED_TIMEFRAMES: frozenset[Timeframe] = frozenset(
    {
        Timeframe.H1,
        Timeframe.H2,
        Timeframe.H4,
        Timeframe.D1,
        Timeframe.W1,
        Timeframe.MN1,
    }
)


def can_resample(native: Timeframe, target: Timeframe) -> bool:
    """Return True if `target` candles can be derived honestly from `native` without fabrication."""
    if native == target:
        return True
    native_rank = RESOLUTION_RANK[native]
    target_rank = RESOLUTION_RANK[target]
    if native_rank > target_rank:
        return False

    if target in (
        Timeframe.M1,
        Timeframe.M5,
        Timeframe.M15,
        Timeframe.M30,
        Timeframe.H1,
        Timeframe.H2,
        Timeframe.H4,
    ):
        native_sec = native.duration_seconds
        target_sec = target.duration_seconds
        if native_sec is None or target_sec is None:
            return False
        return target_sec % native_sec == 0

    if target in (Timeframe.D1, Timeframe.W1):
        return True

    # Monthly candles cannot be aggregated evenly from weekly bars that cross month ends
    return native != Timeframe.W1


def resolve_anchor_utc_on_date(anchor_date: date, anchor: DailyCandleAnchor) -> datetime:
    """Resolve local `(anchor_date, anchor.time)` in `anchor.tz` and convert to UTC.

    Handles nonexistent local spring-forward gap times deterministically without raising
    by advancing minute-by-minute across the DST gap to the first valid instant.
    """
    tz = ZoneInfo(anchor.tz)
    naive = datetime(
        anchor_date.year,
        anchor_date.month,
        anchor_date.day,
        anchor.hour,
        anchor.minute,
        0,
    )
    candidate_local = naive.replace(tzinfo=tz, fold=0)
    candidate_utc = candidate_local.astimezone(UTC)
    roundtrip_local = candidate_utc.astimezone(tz)
    # Detect spring-forward gap: wall clock jumped forward
    if (
        roundtrip_local.year != naive.year
        or roundtrip_local.month != naive.month
        or roundtrip_local.day != naive.day
        or roundtrip_local.hour != naive.hour
        or roundtrip_local.minute != naive.minute
    ):
        probe = (naive - timedelta(hours=2)).replace(tzinfo=tz, fold=0).astimezone(UTC)
        for step_min in range(1, 360):
            nxt = probe + timedelta(minutes=step_min)
            nxt_local = nxt.astimezone(tz).replace(tzinfo=None)
            if nxt_local >= naive:
                return nxt
    return candidate_utc


def _trading_anchor_date_for_utc(time_utc: datetime, anchor: DailyCandleAnchor) -> date:
    """Return the anchor date `td` whose `[anchor(td), anchor(td + 1d))` contains `time_utc`."""
    utc_dt = ensure_utc(time_utc, assume_utc_if_naive=False)
    local_dt = utc_dt.astimezone(ZoneInfo(anchor.tz))
    d = local_dt.date()
    d_utc = resolve_anchor_utc_on_date(d, anchor)
    if utc_dt < d_utc:
        return d - timedelta(days=1)
    next_utc = resolve_anchor_utc_on_date(d + timedelta(days=1), anchor)
    if utc_dt >= next_utc:
        return d + timedelta(days=1)
    return d


def _week_start_anchor_date(td: date, anchor: DailyCandleAnchor) -> date:
    """Return the starting anchor date of the trading week containing `td`.

    - Afternoon/evening anchors (e.g. `17:00 NY`, hour >= 12) open the weekly market on Sunday.
    - Morning/midnight anchors (e.g. `00:00 UTC`, `00:00 IST`, hour < 12) open Monday ISO week.
    """
    if anchor.hour >= 12:
        # Sunday is weekday == 6 -> offset 0; Mon (0) -> offset 1; ...; Sat (5) -> offset 6
        return td - timedelta(days=(td.weekday() + 1) % 7)
    return td - timedelta(days=td.weekday())


def _month_next_first(y: int, m: int) -> date:
    if m == 12:
        return date(y + 1, 1, 1)
    return date(y, m + 1, 1)


def get_bucket_bounds(
    time_utc: datetime,
    target: Timeframe,
    anchor: DailyCandleAnchor,
) -> tuple[datetime, datetime]:
    """Compute exact `(bucket_open_utc, bucket_close_utc)` for `time_utc` in `target` & `anchor`."""
    utc_dt = ensure_utc(time_utc, assume_utc_if_naive=False)
    td = _trading_anchor_date_for_utc(utc_dt, anchor)
    day_open = resolve_anchor_utc_on_date(td, anchor)
    day_close = resolve_anchor_utc_on_date(td + timedelta(days=1), anchor)

    if target == Timeframe.D1:
        return day_open, day_close

    if target == Timeframe.W1:
        w_start = _week_start_anchor_date(td, anchor)
        return (
            resolve_anchor_utc_on_date(w_start, anchor),
            resolve_anchor_utc_on_date(w_start + timedelta(days=7), anchor),
        )

    if target == Timeframe.MN1:
        m_start = date(td.year, td.month, 1)
        m_end = _month_next_first(td.year, td.month)
        return (
            resolve_anchor_utc_on_date(m_start, anchor),
            resolve_anchor_utc_on_date(m_end, anchor),
        )

    step_s = target.duration_seconds
    assert step_s is not None
    offset_s = int((utc_dt - day_open).total_seconds())
    idx = offset_s // step_s
    bucket_open = day_open + timedelta(seconds=idx * step_s)
    bucket_close = min(day_close, bucket_open + timedelta(seconds=step_s))
    return bucket_open, bucket_close


def generate_anchor_days_table(
    start_utc: datetime,
    end_utc: datetime,
    anchor: DailyCandleAnchor,
) -> pa.Table:
    """Build a PyArrow table of `(day_start, day_end)` covering `[start_utc, end_utc]`."""
    start_td = _trading_anchor_date_for_utc(start_utc, anchor) - timedelta(days=2)
    end_td = _trading_anchor_date_for_utc(end_utc, anchor) + timedelta(days=2)

    day_starts: list[datetime] = []
    day_ends: list[datetime] = []
    cur_date = start_td
    prev_utc = resolve_anchor_utc_on_date(cur_date, anchor)
    while cur_date <= end_td:
        nxt_date = cur_date + timedelta(days=1)
        nxt_utc = resolve_anchor_utc_on_date(nxt_date, anchor)
        day_starts.append(prev_utc)
        day_ends.append(nxt_utc)
        prev_utc = nxt_utc
        cur_date = nxt_date

    return pa.table(
        {
            "day_start": pa.array(day_starts, type=pa.timestamp("us", tz="UTC")),
            "day_end": pa.array(day_ends, type=pa.timestamp("us", tz="UTC")),
        }
    )


def generate_coarse_buckets_table(
    start_utc: datetime,
    end_utc: datetime,
    target: Timeframe,
    anchor: DailyCandleAnchor,
) -> pa.Table:
    """Build a PyArrow table of `(bucket_start, bucket_end)` for `D1`, `W1`, or `MN1`."""
    if target not in (Timeframe.D1, Timeframe.W1, Timeframe.MN1):
        raise ValueError(f"Expected D1, W1, or MN1; got {target.value!r}.")

    start_td = _trading_anchor_date_for_utc(start_utc, anchor)
    end_td = _trading_anchor_date_for_utc(end_utc, anchor)

    starts: list[datetime] = []
    ends: list[datetime] = []

    if target == Timeframe.D1:
        cur = start_td - timedelta(days=1)
        stop = end_td + timedelta(days=1)
        prev_utc = resolve_anchor_utc_on_date(cur, anchor)
        while cur <= stop:
            nxt = cur + timedelta(days=1)
            nxt_utc = resolve_anchor_utc_on_date(nxt, anchor)
            starts.append(prev_utc)
            ends.append(nxt_utc)
            prev_utc = nxt_utc
            cur = nxt
    elif target == Timeframe.W1:
        cur = _week_start_anchor_date(start_td, anchor) - timedelta(days=7)
        stop = _week_start_anchor_date(end_td, anchor) + timedelta(days=7)
        prev_utc = resolve_anchor_utc_on_date(cur, anchor)
        while cur <= stop:
            nxt = cur + timedelta(days=7)
            nxt_utc = resolve_anchor_utc_on_date(nxt, anchor)
            starts.append(prev_utc)
            ends.append(nxt_utc)
            prev_utc = nxt_utc
            cur = nxt
    else:
        cur = date(start_td.year, start_td.month, 1)
        # Pad 1 month back safely
        cur = date(cur.year - 1, 12, 1) if cur.month == 1 else date(cur.year, cur.month - 1, 1)
        stop = _month_next_first(end_td.year, end_td.month)
        prev_utc = resolve_anchor_utc_on_date(cur, anchor)
        while cur <= stop:
            nxt = _month_next_first(cur.year, cur.month)
            nxt_utc = resolve_anchor_utc_on_date(nxt, anchor)
            starts.append(prev_utc)
            ends.append(nxt_utc)
            prev_utc = nxt_utc
            cur = nxt

    return pa.table(
        {
            "bucket_start": pa.array(starts, type=pa.timestamp("us", tz="UTC")),
            "bucket_end": pa.array(ends, type=pa.timestamp("us", tz="UTC")),
        }
    )
