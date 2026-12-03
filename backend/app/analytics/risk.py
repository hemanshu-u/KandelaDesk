"""Pure Decimal risk metrics: drawdown depth/duration/recovery, Sharpe, Sortino & period P&L."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.analytics.metrics import HUNDRED, ZERO, q2s
from app.analytics.models import (
    FastEquityPoint,
    FastTrade,
    MonthlyGridCell,
    MonthlyGridYearRow,
    PeriodPnlRow,
    RiskMetrics,
)

SHARPE_MIN_FULL_DAYS = 30
TRADING_DAYS_PER_YEAR = Decimal("252")
SQRT_252 = TRADING_DAYS_PER_YEAR.sqrt()


def compute_risk_and_periods(
    *,
    equity_points: list[FastEquityPoint],
    trades: list[FastTrade],
    starting_balance: Decimal,
    period_start_utc: datetime | None,
    display_timezone: str,
    risk_free_rate_annual: Decimal = ZERO,
) -> tuple[
    RiskMetrics,
    list[PeriodPnlRow],
    list[PeriodPnlRow],
    list[PeriodPnlRow],
    list[MonthlyGridYearRow],
]:
    """Compute exact drawdown analytics, daily Sharpe/Sortino, and daily/weekly/monthly P&L."""
    tz = ZoneInfo(display_timezone)

    # 1. Exact chronological drawdown walk on un-downsampled equity curve
    max_dd_money = ZERO
    max_dd_pct = ZERO
    max_dd_peak_t: datetime | None = None
    max_dd_trough_t: datetime | None = None
    max_dd_recovery_t: datetime | None = None
    max_dd_recovered = True
    max_dd_recovery_s: int | None = None
    longest_dd_s = 0

    if equity_points:
        peak_eq = starting_balance
        peak_t = period_start_utc or equity_points[0].time_utc
        if equity_points[0].time_utc < peak_t:
            peak_t = equity_points[0].time_utc

        cur_dd_peak_eq = peak_eq
        cur_dd_peak_t = peak_t
        cur_dd_trough_t = peak_t
        cur_dd_max_money = ZERO
        cur_dd_max_pct = ZERO
        in_dd = False
        cur_is_global_max = False

        for pt in equity_points:
            eq = pt.equity
            t = pt.time_utc
            if eq >= cur_dd_peak_eq:
                if in_dd:
                    span_s = max(0, round((t - cur_dd_peak_t).total_seconds()))
                    if span_s > longest_dd_s:
                        longest_dd_s = span_s
                    if cur_is_global_max:
                        max_dd_recovery_t = t
                        max_dd_recovered = True
                        max_dd_recovery_s = max(0, round((t - cur_dd_trough_t).total_seconds()))
                cur_dd_peak_eq = eq
                cur_dd_peak_t = t
                cur_dd_trough_t = t
                cur_dd_max_money = ZERO
                cur_dd_max_pct = ZERO
                in_dd = False
                cur_is_global_max = False
            else:
                in_dd = True
                dd_money = cur_dd_peak_eq - eq
                dd_pct = (
                    (dd_money * HUNDRED) / cur_dd_peak_eq
                    if cur_dd_peak_eq > ZERO
                    else ZERO
                )
                if dd_money > cur_dd_max_money:
                    cur_dd_max_money = dd_money
                    cur_dd_trough_t = t
                if dd_pct > cur_dd_max_pct:
                    cur_dd_max_pct = dd_pct
                if dd_money > max_dd_money:
                    max_dd_money = dd_money
                    max_dd_peak_t = cur_dd_peak_t
                    max_dd_trough_t = t
                    max_dd_recovery_t = None
                    max_dd_recovered = False
                    max_dd_recovery_s = None
                    cur_is_global_max = True
                if dd_pct > max_dd_pct:
                    max_dd_pct = dd_pct

        last_t = equity_points[-1].time_utc
        if in_dd:
            open_span_s = max(0, round((last_t - cur_dd_peak_t).total_seconds()))
            if open_span_s > longest_dd_s:
                longest_dd_s = open_span_s

        if max_dd_money > ZERO and max_dd_peak_t is not None:
            end_ref = max_dd_recovery_t if max_dd_recovery_t is not None else last_t
            max_dd_duration_s = max(0, round((end_ref - max_dd_peak_t).total_seconds()))
        else:
            max_dd_duration_s = 0
    else:
        max_dd_duration_s = 0

    # 2. Daily closing equity bucketing in display timezone (distinct active equity days)
    daily_close_eq: dict[date, Decimal] = {}
    for pt in equity_points:
        local_day = pt.time_utc.astimezone(tz).date()
        daily_close_eq[local_day] = pt.equity

    trades_per_day: dict[date, int] = defaultdict(int)
    realized_per_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    for tr in trades:
        d = tr.close_time_utc.astimezone(tz).date()
        trades_per_day[d] += 1
        realized_per_day[d] += tr.net_pnl

    all_days = sorted(daily_close_eq.keys())
    daily_returns: list[Decimal] = []
    daily_rows: list[PeriodPnlRow] = []

    best_day_date: str | None = None
    best_day_pnl: Decimal | None = None
    best_day_ret: Decimal | None = None
    worst_day_date: str | None = None
    worst_day_pnl: Decimal | None = None
    worst_day_ret: Decimal | None = None

    weekly_pnl_acc: dict[str, Decimal] = defaultdict(lambda: ZERO)
    weekly_start_eq: dict[str, Decimal] = {}
    weekly_end_eq: dict[str, Decimal] = {}
    weekly_trades: dict[str, int] = defaultdict(int)

    monthly_pnl_acc: dict[tuple[int, int], Decimal] = defaultdict(lambda: ZERO)
    monthly_start_eq: dict[tuple[int, int], Decimal] = {}
    monthly_end_eq: dict[tuple[int, int], Decimal] = {}
    monthly_trades: dict[tuple[int, int], int] = defaultdict(int)

    prev_eq = starting_balance
    daily_rf = risk_free_rate_annual / TRADING_DAYS_PER_YEAR

    for d in all_days:
        end_eq = daily_close_eq[d]
        day_delta = end_eq - prev_eq
        ret_dec = (day_delta / prev_eq) if prev_eq > ZERO else ZERO
        ret_pct = ret_dec * HUNDRED
        daily_returns.append(ret_dec)
        t_cnt = trades_per_day.get(d, 0)
        d_iso = d.isoformat()

        daily_rows.append(
            PeriodPnlRow(
                period=d_iso,
                net_pnl=q2s(day_delta),
                return_percent=q2s(ret_pct),
                trades=t_cnt,
                equity_end=q2s(end_eq),
            )
        )

        # Best/worst day considers days with trades or non-zero equity movement
        if t_cnt > 0 or day_delta != ZERO:
            if best_day_pnl is None or day_delta > best_day_pnl:
                best_day_pnl = day_delta
                best_day_date = d_iso
                best_day_ret = ret_pct
            if worst_day_pnl is None or day_delta < worst_day_pnl:
                worst_day_pnl = day_delta
                worst_day_date = d_iso
                worst_day_ret = ret_pct

        iso_cal = d.isocalendar()
        w_key = f"{iso_cal.year}-W{iso_cal.week:02d}"
        if w_key not in weekly_start_eq:
            weekly_start_eq[w_key] = prev_eq
        weekly_pnl_acc[w_key] += day_delta
        weekly_end_eq[w_key] = end_eq
        weekly_trades[w_key] += t_cnt

        m_key = (d.year, d.month)
        if m_key not in monthly_start_eq:
            monthly_start_eq[m_key] = prev_eq
        monthly_pnl_acc[m_key] += day_delta
        monthly_end_eq[m_key] = end_eq
        monthly_trades[m_key] += t_cnt

        prev_eq = end_eq

    # Fallback when synthetic fixture has closed trades without equity_points
    if not all_days and trades:
        trade_days = sorted(trades_per_day.keys())
        running_bal = starting_balance
        for d in trade_days:
            day_delta = realized_per_day[d]
            end_bal = running_bal + day_delta
            ret_pct = (day_delta * HUNDRED / running_bal) if running_bal > ZERO else ZERO
            t_cnt = trades_per_day[d]
            d_iso = d.isoformat()
            daily_rows.append(
                PeriodPnlRow(
                    period=d_iso,
                    net_pnl=q2s(day_delta),
                    return_percent=q2s(ret_pct),
                    trades=t_cnt,
                    equity_end=q2s(end_bal),
                )
            )
            if best_day_pnl is None or day_delta > best_day_pnl:
                best_day_pnl, best_day_date, best_day_ret = day_delta, d_iso, ret_pct
            if worst_day_pnl is None or day_delta < worst_day_pnl:
                worst_day_pnl, worst_day_date, worst_day_ret = day_delta, d_iso, ret_pct

            iso_cal = d.isocalendar()
            w_key = f"{iso_cal.year}-W{iso_cal.week:02d}"
            if w_key not in weekly_start_eq:
                weekly_start_eq[w_key] = running_bal
            weekly_pnl_acc[w_key] += day_delta
            weekly_end_eq[w_key] = end_bal
            weekly_trades[w_key] += t_cnt

            m_key = (d.year, d.month)
            if m_key not in monthly_start_eq:
                monthly_start_eq[m_key] = running_bal
            monthly_pnl_acc[m_key] += day_delta
            monthly_end_eq[m_key] = end_bal
            monthly_trades[m_key] += t_cnt
            running_bal = end_bal

    weekly_rows = [
        PeriodPnlRow(
            period=w_key,
            net_pnl=q2s(weekly_pnl_acc[w_key]),
            return_percent=q2s(
                (weekly_pnl_acc[w_key] * HUNDRED) / weekly_start_eq[w_key]
                if weekly_start_eq[w_key] > ZERO
                else ZERO
            ),
            trades=weekly_trades[w_key],
            equity_end=q2s(weekly_end_eq[w_key]),
        )
        for w_key in sorted(weekly_pnl_acc.keys())
    ]

    monthly_rows = [
        PeriodPnlRow(
            period=f"{yr:04d}-{mo:02d}",
            net_pnl=q2s(monthly_pnl_acc[(yr, mo)]),
            return_percent=q2s(
                (monthly_pnl_acc[(yr, mo)] * HUNDRED) / monthly_start_eq[(yr, mo)]
                if monthly_start_eq[(yr, mo)] > ZERO
                else ZERO
            ),
            trades=monthly_trades[(yr, mo)],
            equity_end=q2s(monthly_end_eq[(yr, mo)]),
        )
        for yr, mo in sorted(monthly_pnl_acc.keys())
    ]

    years_sorted = sorted({yr for yr, _ in monthly_pnl_acc})
    monthly_grid: list[MonthlyGridYearRow] = []
    for yr in years_sorted:
        cells: list[MonthlyGridCell] = []
        ytd_pnl = ZERO
        ytd_trades = 0
        year_start_eq: Decimal | None = None
        for mo in range(1, 13):
            key = (yr, mo)
            if key in monthly_pnl_acc:
                if year_start_eq is None:
                    year_start_eq = monthly_start_eq[key]
                m_pnl = monthly_pnl_acc[key]
                m_start = monthly_start_eq[key]
                m_ret = (m_pnl * HUNDRED) / m_start if m_start > ZERO else ZERO
                m_tr = monthly_trades[key]
                ytd_pnl += m_pnl
                ytd_trades += m_tr
                cells.append(
                    MonthlyGridCell(
                        month=mo,
                        net_pnl=q2s(m_pnl),
                        return_percent=q2s(m_ret),
                        trades=m_tr,
                    )
                )
            else:
                cells.append(MonthlyGridCell(month=mo))
        ytd_ret = (
            (ytd_pnl * HUNDRED) / year_start_eq
            if (year_start_eq is not None and year_start_eq > ZERO)
            else ZERO
        )
        monthly_grid.append(
            MonthlyGridYearRow(
                year=yr,
                months=cells,
                ytd_pnl=q2s(ytd_pnl),
                ytd_return_percent=q2s(ytd_ret),
                trades=ytd_trades,
            )
        )

    # 3. Annualized Sharpe & Sortino from daily simple returns (`ddof=1`, `sqrt(252)`)
    n_days = len(daily_returns)
    sharpe_str: str | None = None
    sortino_str: str | None = None
    sharpe_display = "n/a"
    sortino_display = "n/a"
    approx = n_days < SHARPE_MIN_FULL_DAYS

    if n_days >= 2:
        excess = [r - daily_rf for r in daily_returns]
        mean_ex = sum(excess, ZERO) / Decimal(n_days)
        denom = Decimal(n_days - 1)
        var_total = sum(((e - mean_ex) * (e - mean_ex) for e in excess), ZERO) / denom
        if var_total > ZERO:
            std_total = var_total.sqrt()
            if std_total > ZERO:
                sharpe_val = (mean_ex / std_total) * SQRT_252
                sharpe_str = q2s(sharpe_val)
                sharpe_display = sharpe_str

        downside_sq = sum(
            ((e * e) for e in excess if e < ZERO),
            ZERO,
        )
        var_down = downside_sq / denom
        if var_down > ZERO:
            std_down = var_down.sqrt()
            if std_down > ZERO:
                sortino_val = (mean_ex / std_down) * SQRT_252
                sortino_str = q2s(sortino_val)
                sortino_display = sortino_str

    if n_days == 0:
        note = "No active trading days recorded yet."
    elif n_days < 2:
        note = "Requires at least 2 trading days to compute daily return volatility."
    elif approx:
        note = (
            f"Approximate: computed over {n_days} active trading days "
            f"(< {SHARPE_MIN_FULL_DAYS} days)."
        )
    else:
        note = f"Computed from {n_days} active trading days (ddof=1, annualized sqrt(252))."

    risk = RiskMetrics(
        max_drawdown_money=q2s(max_dd_money),
        max_drawdown_percent=q2s(max_dd_pct),
        max_drawdown_peak_utc=max_dd_peak_t,
        max_drawdown_trough_utc=max_dd_trough_t,
        max_drawdown_recovery_utc=max_dd_recovery_t,
        max_drawdown_duration_seconds=max_dd_duration_s,
        max_drawdown_recovery_seconds=max_dd_recovery_s,
        longest_drawdown_duration_seconds=longest_dd_s,
        is_recovered=max_dd_recovered,
        sharpe_ratio=sharpe_str,
        sortino_ratio=sortino_str,
        sharpe_display=sharpe_display,
        sortino_display=sortino_display,
        sharpe_sortino_days=n_days,
        sharpe_sortino_approximate=approx,
        sharpe_sortino_note=note,
        best_day_date=best_day_date,
        best_day_pnl=q2s(best_day_pnl) if best_day_pnl is not None else None,
        best_day_return_percent=q2s(best_day_ret) if best_day_ret is not None else None,
        worst_day_date=worst_day_date,
        worst_day_pnl=q2s(worst_day_pnl) if worst_day_pnl is not None else None,
        worst_day_return_percent=q2s(worst_day_ret) if worst_day_ret is not None else None,
    )
    return risk, daily_rows, weekly_rows, monthly_rows, monthly_grid
