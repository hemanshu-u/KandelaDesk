"""Pure Decimal breakdown buckets across timezones, UTC sessions, lots & hold duration."""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.analytics.metrics import HUNDRED, ZERO, q2s
from app.analytics.models import (
    AnalyticsBreakdowns,
    BreakdownBucket,
    FastTrade,
    SessionWindowConfig,
)

WEEKDAY_LABELS: tuple[str, ...] = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")

LOT_BUCKETS: tuple[tuple[str, str, Decimal, Decimal | None], ...] = (
    ("<=0.05", "<= 0.05", Decimal("0"), Decimal("0.05")),
    ("0.06-0.20", "0.06 - 0.20", Decimal("0.05"), Decimal("0.20")),
    ("0.21-0.50", "0.21 - 0.50", Decimal("0.20"), Decimal("0.50")),
    ("0.51-1.00", "0.51 - 1.00", Decimal("0.50"), Decimal("1.00")),
    (">1.00", "> 1.00", Decimal("1.00"), None),
)

HOLD_BUCKETS: tuple[tuple[str, str, int, int | None], ...] = (
    ("<5m", "< 5m", 0, 300),
    ("5m-30m", "5m - 30m", 300, 1800),
    ("30m-2h", "30m - 2h", 1800, 7200),
    ("2h-12h", "2h - 12h", 7200, 43200),
    ("12h-24h", "12h - 24h", 43200, 86400),
    (">24h", "> 24h", 86400, None),
)


class _BucketAcc:
    __slots__ = ("trades", "wins", "losses", "net", "gross", "gross_profit", "gross_loss_abs")

    def __init__(self) -> None:
        self.trades = 0
        self.wins = 0
        self.losses = 0
        self.net = ZERO
        self.gross = ZERO
        self.gross_profit = ZERO
        self.gross_loss_abs = ZERO

    def add(self, trade: FastTrade) -> None:
        self.trades += 1
        net = trade.net_pnl
        self.net += net
        self.gross += trade.gross_pnl
        if net > ZERO:
            self.wins += 1
            self.gross_profit += net
        elif net < ZERO:
            self.losses += 1
            self.gross_loss_abs += -net

    def to_model(self, key: str, label: str) -> BreakdownBucket:
        n = self.trades
        if n == 0:
            return BreakdownBucket(key=key, label=label)
        wr = (Decimal(self.wins) * HUNDRED) / Decimal(n)
        exp = self.net / Decimal(n)
        pf: str | None = None
        pf_disp = "n/a"
        if self.gross_loss_abs > ZERO:
            pf = q2s(self.gross_profit / self.gross_loss_abs)
            pf_disp = pf
        return BreakdownBucket(
            key=key,
            label=label,
            trades=n,
            winning_trades=self.wins,
            losing_trades=self.losses,
            win_rate_percent=q2s(wr),
            net_pnl=q2s(self.net),
            gross_pnl=q2s(self.gross),
            profit_factor=pf,
            profit_factor_display=pf_disp,
            expectancy_money=q2s(exp),
        )


def _hhmm_to_minutes(hhmm: str) -> int:
    parts = hhmm.split(":")
    return int(parts[0]) * 60 + int(parts[1])


def _minute_in_window(minute: int, start_min: int, end_min: int) -> bool:
    if start_min == end_min:
        return True
    if start_min < end_min:
        return start_min <= minute < end_min
    return minute >= start_min or minute < end_min


def _lot_bucket_for(volume: Decimal) -> tuple[str, str]:
    for key, label, lo, hi in LOT_BUCKETS:
        if hi is None:
            return key, label
        if lo == Decimal("0"):
            if volume <= hi:
                return key, label
        elif lo < volume <= hi:
            return key, label
    return ">1.00", "> 1.00"


def _hold_bucket_for(dur_s: float) -> tuple[str, str]:
    for key, label, lo, hi in HOLD_BUCKETS:
        if hi is None or (lo <= dur_s < hi):
            return key, label
    return ">24h", "> 24h"


def compute_breakdowns(
    *,
    trades: list[FastTrade],
    display_timezone: str,
    session_windows: list[SessionWindowConfig],
) -> AnalyticsBreakdowns:
    """Compute all 8 dimensional breakdowns using display timezone and UTC session windows."""
    if not trades:
        return AnalyticsBreakdowns()

    tz = ZoneInfo(display_timezone)
    hour_acc: dict[int, _BucketAcc] = defaultdict(_BucketAcc)
    weekday_acc: dict[int, _BucketAcc] = defaultdict(_BucketAcc)
    month_acc: dict[str, _BucketAcc] = defaultdict(_BucketAcc)
    session_acc: dict[str, _BucketAcc] = {w.name: _BucketAcc() for w in session_windows}
    off_session_acc = _BucketAcc()
    side_acc: dict[str, _BucketAcc] = defaultdict(_BucketAcc)
    reason_acc: dict[str, _BucketAcc] = defaultdict(_BucketAcc)
    lot_acc: dict[str, _BucketAcc] = defaultdict(_BucketAcc)
    hold_acc: dict[str, _BucketAcc] = defaultdict(_BucketAcc)

    parsed_windows = [
        (w.name, _hhmm_to_minutes(w.start_utc), _hhmm_to_minutes(w.end_utc))
        for w in session_windows
    ]

    for t in trades:
        # Trade entry timestamp converted cleanly into active display timezone (handles DST)
        open_utc = t.open_time_utc
        local_open = open_utc.astimezone(tz)
        hour_acc[local_open.hour].add(t)
        weekday_acc[local_open.weekday()].add(t)
        month_acc[f"{local_open.year:04d}-{local_open.month:02d}"].add(t)

        # Trading session windows evaluated strictly in UTC against entry time
        utc_minutes = open_utc.hour * 60 + open_utc.minute
        matched_any_session = False
        for s_name, s_start, s_end in parsed_windows:
            if _minute_in_window(utc_minutes, s_start, s_end):
                session_acc[s_name].add(t)
                matched_any_session = True
        if not matched_any_session:
            off_session_acc.add(t)

        side_acc[t.side.lower()].add(t)
        reason_acc[t.close_reason.lower()].add(t)

        lot_key, _ = _lot_bucket_for(t.volume)
        lot_acc[lot_key].add(t)

        dur_s = max(0.0, (t.close_time_utc - t.open_time_utc).total_seconds())
        hold_key, _ = _hold_bucket_for(dur_s)
        hold_acc[hold_key].add(t)

    by_hour = [hour_acc[h].to_model(f"{h:02d}", f"{h:02d}:00") for h in range(24)]
    by_weekday = [
        weekday_acc[i].to_model(WEEKDAY_LABELS[i].lower(), WEEKDAY_LABELS[i])
        for i in range(7)
    ]
    by_month = [
        month_acc[m].to_model(m, m) for m in sorted(month_acc.keys())
    ]

    by_session = [
        session_acc[w.name].to_model(w.name, w.name) for w in session_windows
    ]
    if off_session_acc.trades > 0:
        by_session.append(off_session_acc.to_model("off_session", "Off-Session"))

    side_order = [("buy", "Long"), ("sell", "Short")]
    by_side = [
        side_acc[k].to_model(k, lbl) for k, lbl in side_order if k in side_acc
    ]
    by_reason = [
        reason_acc[r].to_model(r, r.replace("_", " ").title())
        for r in sorted(reason_acc.keys())
    ]
    by_lot = [
        lot_acc[k].to_model(k, lbl) for k, lbl, _, _ in LOT_BUCKETS if k in lot_acc
    ]
    by_hold = [
        hold_acc[k].to_model(k, lbl) for k, lbl, _, _ in HOLD_BUCKETS if k in hold_acc
    ]

    return AnalyticsBreakdowns(
        by_hour=by_hour,
        by_weekday=by_weekday,
        by_month=by_month,
        by_trading_session=by_session,
        by_side=by_side,
        by_close_reason=by_reason,
        by_lot_bucket=by_lot,
        by_holding_bucket=by_hold,
    )
