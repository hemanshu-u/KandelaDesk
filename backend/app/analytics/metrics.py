"""Pure Python Decimal summary metrics, streaks, exposure & cost attribution."""

from __future__ import annotations

from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from operator import itemgetter

from app.analytics.models import (
    AnalyticsSummary,
    CostsBreakdown,
    FastOpenInterval,
    FastTrade,
    MaeMfeStats,
    SideSplitStats,
)

ZERO = Decimal("0")
HUNDRED = Decimal("100")
QUANT2 = Decimal("0.01")


def quant2(val: Decimal) -> Decimal:
    """Quantize `Decimal` cleanly to 2 decimal places (`ROUND_HALF_UP`)."""
    return val.quantize(QUANT2, rounding=ROUND_HALF_UP)


def q2s(val: Decimal) -> str:
    """Format `Decimal` cleanly to a fixed 2-decimal-place string."""
    return str(val.quantize(QUANT2, rounding=ROUND_HALF_UP))


def _build_side_split(
    trades: list[FastTrade],
    target_side: str,
) -> SideSplitStats:
    subset = [t for t in trades if t.side.lower() == target_side]
    n = len(subset)
    if n == 0:
        return SideSplitStats()

    wins = 0
    losses = 0
    bes = 0
    net_sum = ZERO
    gross_sum = ZERO
    gross_profit = ZERO
    gross_loss_abs = ZERO
    r_sum = ZERO
    r_count = 0

    for t in subset:
        net = t.net_pnl
        net_sum += net
        gross_sum += t.gross_pnl
        if net > ZERO:
            wins += 1
            gross_profit += net
        elif net < ZERO:
            losses += 1
            gross_loss_abs += -net
        else:
            bes += 1
        if t.r_multiple is not None:
            r_sum += t.r_multiple
            r_count += 1

    win_rate = (Decimal(wins) * HUNDRED) / Decimal(n)
    expectancy = net_sum / Decimal(n)
    pf_str: str | None = None
    pf_display = "n/a"
    if gross_loss_abs > ZERO:
        pf_val = quant2(gross_profit / gross_loss_abs)
        pf_str = str(pf_val)
        pf_display = pf_str

    return SideSplitStats(
        trades=n,
        winning_trades=wins,
        losing_trades=losses,
        breakeven_trades=bes,
        win_rate_percent=q2s(win_rate),
        net_pnl=q2s(net_sum),
        gross_pnl=q2s(gross_sum),
        profit_factor=pf_str,
        profit_factor_display=pf_display,
        expectancy_money=q2s(expectancy),
        avg_r=q2s(r_sum / Decimal(r_count)) if r_count > 0 else None,
    )


def _compute_exposure_seconds(
    trades: list[FastTrade],
    open_intervals: list[FastOpenInterval],
) -> int:
    """Compute non-overlapping union of time in market across closed + open trades."""
    intervals: list[tuple[datetime, datetime]] = []
    for t in trades:
        if t.close_time_utc > t.open_time_utc:
            intervals.append((t.open_time_utc, t.close_time_utc))
    for op in open_intervals:
        if op.end_time_utc > op.open_time_utc:
            intervals.append((op.open_time_utc, op.end_time_utc))
    if not intervals:
        return 0

    intervals.sort(key=itemgetter(0))
    total_s = 0.0
    cur_start, cur_end = intervals[0]
    for s, e in intervals[1:]:
        if s <= cur_end:
            if e > cur_end:
                cur_end = e
        else:
            total_s += (cur_end - cur_start).total_seconds()
            cur_start, cur_end = s, e
    total_s += (cur_end - cur_start).total_seconds()
    return max(0, round(total_s))


def compute_summary_metrics(
    *,
    trades: list[FastTrade],
    open_intervals: list[FastOpenInterval],
    starting_balance: Decimal,
    final_balance: Decimal,
    final_equity: Decimal,
    currency: str,
    period_start_utc: datetime | None,
    effective_end_utc: datetime | None,
    fallback_ambiguous_fills: int = 0,
    fallback_spread_cost: Decimal = ZERO,
    fallback_slippage_cost: Decimal = ZERO,
) -> AnalyticsSummary:
    """Compute exact headless Decimal summary statistics across closed trades."""
    n = len(trades)
    open_count = len(open_intervals)

    if n == 0:
        return AnalyticsSummary(
            starting_balance=q2s(starting_balance),
            final_balance=q2s(final_balance),
            final_equity=q2s(final_equity),
            currency=currency,
            open_trades_count=open_count,
            time_in_market_seconds=_compute_exposure_seconds([], open_intervals),
            total_elapsed_seconds=(
                max(0, round((effective_end_utc - period_start_utc).total_seconds()))
                if (period_start_utc and effective_end_utc and effective_end_utc > period_start_utc)
                else 0
            ),
            ambiguous_fill_count=fallback_ambiguous_fills,
        )

    wins = 0
    losses = 0
    bes = 0
    net_sum = ZERO
    gross_sum = ZERO
    gross_profit = ZERO
    gross_loss_signed = ZERO
    comm_sum = ZERO
    swap_sum = ZERO
    spread_sum = ZERO
    slip_sum = ZERO
    ambiguous_trades = 0

    best_net: Decimal | None = None
    best_pid: str | None = None
    worst_net: Decimal | None = None
    worst_pid: str | None = None

    r_sum = ZERO
    r_count = 0
    best_r: Decimal | None = None
    worst_r: Decimal | None = None

    cur_win_streak = 0
    cur_loss_streak = 0
    max_win_streak = 0
    max_loss_streak = 0

    hold_sum_s = 0.0
    min_hold_s: float | None = None
    max_hold_s = 0.0

    mae_all_sum = ZERO
    mae_all_max = ZERO
    mfe_all_sum = ZERO
    mfe_all_max = ZERO
    exc_count = 0
    mae_win_sum = ZERO
    mfe_win_sum = ZERO
    exc_win_count = 0
    mae_loss_sum = ZERO
    mfe_loss_sum = ZERO
    exc_loss_count = 0

    for t in trades:
        net = t.net_pnl
        net_sum += net
        gross_sum += t.gross_pnl
        comm_sum += t.commission
        swap_sum += t.swap
        spread_sum += t.spread_cost
        slip_sum += t.slippage_cost
        if t.ambiguous:
            ambiguous_trades += 1

        if best_net is None or net > best_net:
            best_net = net
            best_pid = t.position_id
        if worst_net is None or net < worst_net:
            worst_net = net
            worst_pid = t.position_id

        if net > ZERO:
            wins += 1
            gross_profit += net
            cur_win_streak += 1
            cur_loss_streak = 0
            if cur_win_streak > max_win_streak:
                max_win_streak = cur_win_streak
        elif net < ZERO:
            losses += 1
            gross_loss_signed += net
            cur_loss_streak += 1
            cur_win_streak = 0
            if cur_loss_streak > max_loss_streak:
                max_loss_streak = cur_loss_streak
        else:
            bes += 1
            cur_win_streak = 0
            cur_loss_streak = 0

        if t.r_multiple is not None:
            r = t.r_multiple
            r_sum += r
            r_count += 1
            if best_r is None or r > best_r:
                best_r = r
            if worst_r is None or r < worst_r:
                worst_r = r

        dur_s = max(0.0, (t.close_time_utc - t.open_time_utc).total_seconds())
        hold_sum_s += dur_s
        if min_hold_s is None or dur_s < min_hold_s:
            min_hold_s = dur_s
        if dur_s > max_hold_s:
            max_hold_s = dur_s

        if t.mae_money is not None or t.mfe_money is not None:
            exc_count += 1
            mae_v = abs(t.mae_money) if t.mae_money is not None else ZERO
            mfe_v = abs(t.mfe_money) if t.mfe_money is not None else ZERO
            mae_all_sum += mae_v
            mfe_all_sum += mfe_v
            if mae_v > mae_all_max:
                mae_all_max = mae_v
            if mfe_v > mfe_all_max:
                mfe_all_max = mfe_v
            if net > ZERO:
                exc_win_count += 1
                mae_win_sum += mae_v
                mfe_win_sum += mfe_v
            elif net < ZERO:
                exc_loss_count += 1
                mae_loss_sum += mae_v
                mfe_loss_sum += mfe_v

    # Support legacy pre-Phase-10 saved sessions whose per-trade spread/slippage was zeroed
    if spread_sum == ZERO and fallback_spread_cost != ZERO:
        spread_sum = fallback_spread_cost
    if slip_sum == ZERO and fallback_slippage_cost != ZERO:
        slip_sum = fallback_slippage_cost

    gross_loss_abs = abs(gross_loss_signed)
    win_rate = (Decimal(wins) * HUNDRED) / Decimal(n)
    return_pct = (net_sum * HUNDRED) / starting_balance if starting_balance > ZERO else ZERO
    expectancy_money = net_sum / Decimal(n)

    pf_str: str | None = None
    pf_display = "n/a"
    pf_infinite = False
    if gross_loss_abs > ZERO:
        pf_val = quant2(gross_profit / gross_loss_abs)
        pf_str = str(pf_val)
        pf_display = pf_str
    elif gross_profit > ZERO:
        pf_infinite = True

    avg_win_dec = (gross_profit / Decimal(wins)) if wins > 0 else None
    avg_loss_dec = (gross_loss_signed / Decimal(losses)) if losses > 0 else None
    payoff_str: str | None = None
    payoff_display = "n/a"
    if avg_win_dec is not None and avg_loss_dec is not None and avg_loss_dec < ZERO:
        payoff_str = q2s(avg_win_dec / abs(avg_loss_dec))
        payoff_display = payoff_str

    avg_r_str = q2s(r_sum / Decimal(r_count)) if r_count > 0 else None

    # Costs attribution: net swap < 0 adds cost; swap > 0 offsets costs as credit
    swap_drag = -swap_sum if swap_sum < ZERO else ZERO
    total_costs = comm_sum + spread_sum + slip_sum + swap_drag
    gross_trade_profit_pos = sum((t.gross_pnl for t in trades if t.gross_pnl > ZERO), ZERO)
    share_gross_pnl = (
        q2s((total_costs * HUNDRED) / abs(gross_sum)) if gross_sum != ZERO else None
    )
    share_gross_profit = (
        q2s((total_costs * HUNDRED) / gross_trade_profit_pos)
        if gross_trade_profit_pos > ZERO
        else None
    )
    if total_costs > ZERO:
        comm_share = q2s((comm_sum * HUNDRED) / total_costs)
        swap_share = q2s((swap_drag * HUNDRED) / total_costs)
        spread_share = q2s((spread_sum * HUNDRED) / total_costs)
        slip_share = q2s((slip_sum * HUNDRED) / total_costs)
    else:
        comm_share = swap_share = spread_share = slip_share = "0.00"

    costs = CostsBreakdown(
        commission=q2s(comm_sum),
        swap=q2s(swap_sum),
        spread=q2s(spread_sum),
        slippage=q2s(slip_sum),
        total_costs=q2s(total_costs),
        gross_pnl=q2s(gross_sum),
        gross_profit=q2s(gross_trade_profit_pos),
        share_of_gross_pnl_percent=share_gross_pnl,
        share_of_gross_profit_percent=share_gross_profit,
        commission_share_percent=comm_share,
        swap_share_percent=swap_share,
        spread_share_percent=spread_share,
        slippage_share_percent=slip_share,
    )

    mae_mfe = MaeMfeStats(
        trades_with_excursion=exc_count,
        avg_mae_money=q2s(mae_all_sum / Decimal(exc_count)) if exc_count > 0 else None,
        max_mae_money=q2s(mae_all_max) if exc_count > 0 else None,
        avg_mfe_money=q2s(mfe_all_sum / Decimal(exc_count)) if exc_count > 0 else None,
        max_mfe_money=q2s(mfe_all_max) if exc_count > 0 else None,
        avg_mae_winners=q2s(mae_win_sum / Decimal(exc_win_count)) if exc_win_count > 0 else None,
        avg_mae_losers=q2s(mae_loss_sum / Decimal(exc_loss_count)) if exc_loss_count > 0 else None,
        avg_mfe_winners=q2s(mfe_win_sum / Decimal(exc_win_count)) if exc_win_count > 0 else None,
        avg_mfe_losers=q2s(mfe_loss_sum / Decimal(exc_loss_count)) if exc_loss_count > 0 else None,
    )

    time_in_market_s = _compute_exposure_seconds(trades, open_intervals)
    eff_start = period_start_utc
    if eff_start is None or trades[0].open_time_utc < eff_start:
        eff_start = trades[0].open_time_utc
    eff_end = effective_end_utc
    if eff_end is None or trades[-1].close_time_utc > eff_end:
        eff_end = trades[-1].close_time_utc
    total_elapsed_s = max(0, round((eff_end - eff_start).total_seconds()))
    exposure_pct = (
        min(
            HUNDRED,
            (Decimal(time_in_market_s) * HUNDRED) / Decimal(total_elapsed_s),
        )
        if total_elapsed_s > 0
        else ZERO
    )

    return AnalyticsSummary(
        starting_balance=q2s(starting_balance),
        final_balance=q2s(final_balance),
        final_equity=q2s(final_equity),
        currency=currency,
        net_pnl=q2s(net_sum),
        gross_pnl=q2s(gross_sum),
        return_percent=q2s(return_pct),
        total_trades=n,
        winning_trades=wins,
        losing_trades=losses,
        breakeven_trades=bes,
        open_trades_count=open_count,
        win_rate_percent=q2s(win_rate),
        profit_factor=pf_str,
        profit_factor_display=pf_display,
        profit_factor_infinite=pf_infinite,
        expectancy_money=q2s(expectancy_money),
        expectancy_r=avg_r_str,
        avg_win=q2s(avg_win_dec) if avg_win_dec is not None else None,
        avg_loss=q2s(avg_loss_dec) if avg_loss_dec is not None else None,
        payoff_ratio=payoff_str,
        payoff_ratio_display=payoff_display,
        avg_r=avg_r_str,
        best_r=q2s(best_r) if best_r is not None else None,
        worst_r=q2s(worst_r) if worst_r is not None else None,
        r_trades_count=r_count,
        best_trade_net=q2s(best_net) if best_net is not None else None,
        best_trade_position_id=best_pid,
        worst_trade_net=q2s(worst_net) if worst_net is not None else None,
        worst_trade_position_id=worst_pid,
        max_consecutive_wins=max_win_streak,
        max_consecutive_losses=max_loss_streak,
        avg_hold_seconds=round(hold_sum_s / n),
        min_hold_seconds=round(min_hold_s or 0.0),
        max_hold_seconds=round(max_hold_s),
        time_in_market_seconds=time_in_market_s,
        total_elapsed_seconds=total_elapsed_s,
        exposure_percent=q2s(exposure_pct),
        long_split=_build_side_split(trades, "buy"),
        short_split=_build_side_split(trades, "sell"),
        costs=costs,
        mae_mfe=mae_mfe,
        ambiguous_fill_count=max(ambiguous_trades, fallback_ambiguous_fills),
    )
