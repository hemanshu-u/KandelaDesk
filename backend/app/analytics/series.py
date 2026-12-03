"""Chart series generation: peak/trough-preserving downsampling, markers, rolling & histogram."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from app.analytics.metrics import HUNDRED, ZERO, q2s
from app.analytics.models import (
    AnalyticsSeries,
    AnalyticsTradeMarker,
    EquityCurveChartPoint,
    FastEquityPoint,
    FastTrade,
    MonthlyGridYearRow,
    PeriodPnlRow,
    PnlDistributionBin,
    RollingStatPoint,
)


def _select_envelope_indices(
    equities: list[Decimal],
    dd_money_list: list[Decimal],
    max_points: int,
) -> list[int]:
    """Downsample long series preserving start, end, peak equity, and deepest trough."""
    n = len(equities)
    if n <= max_points or max_points < 4:
        return list(range(n))

    critical: set[int] = {0, n - 1}
    # Always preserve global peak and deepest drawdown point
    peak_idx = max(range(n), key=lambda idx: equities[idx])
    trough_idx = max(range(n), key=lambda idx: dd_money_list[idx])
    critical.add(peak_idx)
    critical.add(trough_idx)

    # Reserve two samples (min + max) per uniform bucket inside [1 .. n-2]
    interior = n - 2
    target_buckets = max(1, (max_points - len(critical)) // 2)
    step = interior / target_buckets
    indices: set[int] = set(critical)
    for b in range(target_buckets):
        lo = 1 + int(b * step)
        hi = 1 + int((b + 1) * step)
        if b == target_buckets - 1:
            hi = n - 1
        hi = max(lo + 1, min(hi, n - 1))
        min_i = lo
        max_i = lo
        min_v = equities[lo]
        max_v = equities[lo]
        for idx in range(lo + 1, hi):
            v = equities[idx]
            if v < min_v:
                min_v = v
                min_i = idx
            if v > max_v:
                max_v = v
                max_i = idx
        indices.add(min_i)
        indices.add(max_i)

    return sorted(indices)


def _compute_rolling_series(
    trades: list[FastTrade],
    max_points: int = 400,
) -> list[RollingStatPoint]:
    n = len(trades)
    if n == 0:
        return []
    window = min(20, max(5, n // 4)) if n >= 8 else n

    wins_prefix = [0] * (n + 1)
    net_prefix = [ZERO] * (n + 1)
    r_prefix = [ZERO] * (n + 1)
    r_cnt_prefix = [0] * (n + 1)

    for i, t in enumerate(trades, start=1):
        wins_prefix[i] = wins_prefix[i - 1] + (1 if t.net_pnl > ZERO else 0)
        net_prefix[i] = net_prefix[i - 1] + t.net_pnl
        if t.r_multiple is not None:
            r_prefix[i] = r_prefix[i - 1] + t.r_multiple
            r_cnt_prefix[i] = r_cnt_prefix[i - 1] + 1
        else:
            r_prefix[i] = r_prefix[i - 1]
            r_cnt_prefix[i] = r_cnt_prefix[i - 1]

    indices = list(range(1, n + 1))
    if n > max_points:
        step = (n - 1) / float(max(2, max_points) - 1)
        picked = {1 + round(i * step) for i in range(max_points - 1)}
        picked.add(n)
        indices = sorted(picked)

    out: list[RollingStatPoint] = []
    for idx in indices:
        start_idx = max(0, idx - window)
        count = idx - start_idx
        win_cnt = wins_prefix[idx] - wins_prefix[start_idx]
        net_sum = net_prefix[idx] - net_prefix[start_idx]
        r_sum = r_prefix[idx] - r_prefix[start_idx]
        r_cnt = r_cnt_prefix[idx] - r_cnt_prefix[start_idx]
        out.append(
            RollingStatPoint(
                trade_index=idx,
                close_time_utc=trades[idx - 1].close_time_utc,
                window_size=count,
                win_rate_percent=q2s((Decimal(win_cnt) * HUNDRED) / Decimal(count)),
                expectancy_money=q2s(net_sum / Decimal(count)),
                expectancy_r=q2s(r_sum / Decimal(r_cnt)) if r_cnt > 0 else None,
            )
        )
    return out


def _compute_pnl_distribution(
    trades: list[FastTrade],
    target_bins: int = 16,
) -> list[PnlDistributionBin]:
    if not trades:
        return []
    nets = [t.net_pnl for t in trades]
    lo = min(nets)
    hi = max(nets)
    if lo == hi:
        val_str = q2s(lo)
        return [
            PnlDistributionBin(
                bin_start=val_str,
                bin_end=val_str,
                label=val_str,
                count=len(nets),
                winners=sum(1 for v in nets if v > ZERO),
                losers=sum(1 for v in nets if v < ZERO),
            )
        ]

    bins_count = min(target_bins, max(4, len(nets) if len(nets) < target_bins else target_bins))
    span = hi - lo
    width = span / Decimal(bins_count)
    counts = [0] * bins_count
    winners = [0] * bins_count
    losers = [0] * bins_count

    for v in nets:
        if v == hi:
            idx = bins_count - 1
        else:
            idx = int((v - lo) / width)
            if idx >= bins_count:
                idx = bins_count - 1
            elif idx < 0:
                idx = 0
        counts[idx] += 1
        if v > ZERO:
            winners[idx] += 1
        elif v < ZERO:
            losers[idx] += 1

    bins: list[PnlDistributionBin] = []
    for idx in range(bins_count):
        b_start = lo + (width * Decimal(idx))
        b_end = hi if idx == bins_count - 1 else lo + (width * Decimal(idx + 1))
        s_str = q2s(b_start)
        e_str = q2s(b_end)
        bins.append(
            PnlDistributionBin(
                bin_start=s_str,
                bin_end=e_str,
                label=f"{s_str}..{e_str}",
                count=counts[idx],
                winners=winners[idx],
                losers=losers[idx],
            )
        )
    return bins


def compute_chart_series(
    *,
    equity_points: list[FastEquityPoint],
    trades: list[FastTrade],
    starting_balance: Decimal,
    daily_pnl: list[PeriodPnlRow],
    weekly_pnl: list[PeriodPnlRow],
    monthly_pnl: list[PeriodPnlRow],
    monthly_grid: list[MonthlyGridYearRow],
    max_equity_points: int = 600,
    max_markers: int = 1000,
) -> AnalyticsSeries:
    """Build downsampled equity/drawdown curve, clickable markers, rolling & histogram series."""
    total_pts = len(equity_points)
    chart_eq: list[EquityCurveChartPoint] = []
    downsampled = False

    if total_pts > 0:
        peak = starting_balance
        equities_only: list[Decimal] = []
        dd_money_only: list[Decimal] = []
        dd_pct_only: list[Decimal] = []

        for pt in equity_points:
            eq = pt.equity
            if eq > peak:
                peak = eq
            dd_m = peak - eq if peak > eq else ZERO
            dd_p = (dd_m * HUNDRED) / peak if peak > ZERO else ZERO
            equities_only.append(eq)
            dd_money_only.append(dd_m)
            dd_pct_only.append(dd_p)

        chosen = _select_envelope_indices(equities_only, dd_money_only, max_equity_points)
        downsampled = len(chosen) < total_pts

        # Enforce strictly ascending unix-second timestamps? Keep exact epoch seconds (`int`)
        for idx in chosen:
            pt = equity_points[idx]
            ret_pct = (
                ((pt.equity - starting_balance) * HUNDRED) / starting_balance
                if starting_balance > ZERO
                else ZERO
            )
            chart_eq.append(
                EquityCurveChartPoint(
                    time_utc=pt.time_utc,
                    time_sec=int(pt.time_utc.timestamp()),
                    balance=q2s(pt.balance),
                    equity=q2s(pt.equity),
                    return_percent=q2s(ret_pct),
                    drawdown_money=q2s(dd_money_only[idx]),
                    drawdown_percent=q2s(dd_pct_only[idx]),
                )
            )

    # Trade markers (uniformly capped only if huge, preserving recent + all if <= max_markers)
    marker_trades = trades
    if len(trades) > max_markers:
        step = (len(trades) - 1) / float(max(2, max_markers) - 1)
        idxs = sorted({round(i * step) for i in range(max_markers - 1)} | {len(trades) - 1})
        marker_trades = [trades[i] for i in idxs]

    markers = [
        AnalyticsTradeMarker(
            position_id=t.position_id,
            open_time_utc=t.open_time_utc,
            close_time_utc=t.close_time_utc,
            time_sec=int(t.close_time_utc.timestamp()),
            side=t.side,
            volume=str(t.volume),
            net_pnl=q2s(t.net_pnl),
            return_percent=q2s(
                (t.net_pnl * HUNDRED) / starting_balance
                if starting_balance > ZERO
                else ZERO
            ),
            r_multiple=q2s(t.r_multiple) if t.r_multiple is not None else None,
            close_reason=t.close_reason,
        )
        for t in marker_trades
    ]

    return AnalyticsSeries(
        equity_curve=chart_eq,
        trade_markers=markers,
        rolling_metrics=_compute_rolling_series(trades),
        pnl_distribution=_compute_pnl_distribution(trades),
        daily_pnl=daily_pnl,
        weekly_pnl=weekly_pnl,
        monthly_pnl=monthly_pnl,
        monthly_grid=monthly_grid,
        equity_downsampled=downsampled,
        equity_total_points=total_pts,
    )


def build_normalized_compare_curve(
    equity_points: list[FastEquityPoint],
    starting_balance: Decimal,
    period_start_utc: datetime | None,
    *,
    max_points: int = 400,
) -> list[EquityCurveChartPoint]:
    """Normalize session equity curve cleanly onto a percentage return & base-100 scale."""
    if not equity_points:
        return []
    equities = [pt.equity for pt in equity_points]
    peak = starting_balance
    dd_money: list[Decimal] = []
    dd_pct: list[Decimal] = []
    for eq in equities:
        if eq > peak:
            peak = eq
        dm = peak - eq if peak > eq else ZERO
        dd_money.append(dm)
        dd_pct.append((dm * HUNDRED) / peak if peak > ZERO else ZERO)

    chosen = _select_envelope_indices(equities, dd_money, max_points)
    out: list[EquityCurveChartPoint] = []
    for idx in chosen:
        pt = equity_points[idx]
        ret = (
            ((pt.equity - starting_balance) * HUNDRED) / starting_balance
            if starting_balance > ZERO
            else ZERO
        )
        # Keep chronological UTC timestamp AND elapsed seconds offset cleanly
        out.append(
            EquityCurveChartPoint(
                time_utc=pt.time_utc,
                time_sec=int(pt.time_utc.timestamp()),
                balance=q2s(pt.balance),
                equity=q2s(Decimal("100") + ret),  # Normalized base-100 index
                return_percent=q2s(ret),
                drawdown_money=q2s(dd_money[idx]),
                drawdown_percent=q2s(dd_pct[idx]),
            )
        )
    return out
