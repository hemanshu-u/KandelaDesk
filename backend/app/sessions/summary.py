"""Exact Decimal session performance summaries, closed trades extraction & sparklines."""

from __future__ import annotations

from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.engine.models import ZERO, PositionStatus, decimal_to_str
from app.sessions.models import (
    SessionEquityPoint,
    SessionSummary,
    SessionTradeRecord,
)
from app.trading.runtime import TradingRuntime

_HUNDRED = Decimal("100")


def _quant2(val: Decimal, money_quant: Decimal = Decimal("0.01")) -> str:
    return str(val.quantize(money_quant, rounding=ROUND_HALF_UP))


def extract_closed_trades(session_id: str, runtime: TradingRuntime) -> list[SessionTradeRecord]:
    """Flatten closed engine positions paired with MAE/MFE/R-multiple telemetry."""
    records: list[SessionTradeRecord] = []
    for pos in runtime.engine.get_closed_positions():
        if pos.status != PositionStatus.CLOSED or pos.close_time is None or pos.close_price is None:
            continue
        enriched = runtime.enrich_position(pos)
        records.append(
            SessionTradeRecord(
                id=f"{session_id}:{pos.id}",
                session_id=session_id,
                position_id=pos.id,
                symbol=pos.symbol,
                side=pos.side.value,
                volume=str(decimal_to_str(pos.initial_volume)),
                open_time_utc=pos.open_time,
                close_time_utc=pos.close_time,
                open_price=str(decimal_to_str(pos.open_price)),
                close_price=str(decimal_to_str(pos.close_price)),
                gross_pnl=str(decimal_to_str(pos.gross_realized_pnl)),
                commission=str(decimal_to_str(pos.commission)),
                swap=str(decimal_to_str(pos.swap)),
                net_pnl=str(decimal_to_str(pos.net_realized_pnl)),
                close_reason=pos.close_reason.value if pos.close_reason else "manual",
                r_multiple=(
                    str(enriched["r_multiple"])
                    if enriched.get("r_multiple") is not None
                    else None
                ),
                mae_money=(
                    str(enriched["mae_money"])
                    if enriched.get("mae_money") is not None
                    else None
                ),
                mfe_money=(
                    str(enriched["mfe_money"])
                    if enriched.get("mfe_money") is not None
                    else None
                ),
                spread_cost=str(decimal_to_str(pos.closed_spread_cost) or "0.00"),
                slippage_cost=str(decimal_to_str(pos.closed_slippage_cost) or "0.00"),
                ambiguous=bool(pos.ambiguous),
            )
        )
    return records


def downsample_equity_curve(
    runtime: TradingRuntime,
    *,
    max_points: int = 120,
) -> list[SessionEquityPoint]:
    """Extract and uniformly downsample account equity points (retaining start & latest)."""
    curve = runtime.engine.get_equity_curve()
    acct = runtime.engine.get_account_state()
    points: list[SessionEquityPoint] = [
        SessionEquityPoint(
            time_utc=pt.time_utc,
            balance=str(decimal_to_str(pt.balance)),
            equity=str(decimal_to_str(pt.equity)),
        )
        for pt in curve
    ]
    latest_pt = SessionEquityPoint(
        time_utc=acct.updated_at_utc,
        balance=str(decimal_to_str(acct.balance)),
        equity=str(decimal_to_str(acct.equity)),
    )
    if not points or points[-1].time_utc < latest_pt.time_utc:
        points.append(latest_pt)
    elif points[-1].time_utc == latest_pt.time_utc:
        points[-1] = latest_pt

    if len(points) <= max_points:
        return points

    step = (len(points) - 1) / float(max(2, max_points) - 1)
    indices = [round(i * step) for i in range(max_points - 1)]
    indices.append(len(points) - 1)
    seen: set[int] = set()
    sampled: list[SessionEquityPoint] = []
    for idx in indices:
        clamped = min(max(0, idx), len(points) - 1)
        if clamped not in seen:
            seen.add(clamped)
            sampled.append(points[clamped])
    return sampled


def compute_session_summary(
    *,
    session_id: str,
    runtime: TradingRuntime,
    date_range_start_utc: datetime,
    date_range_end_utc: datetime,
    closed_at_end_count: int = 0,
    max_sparkline_points: int = 60,
) -> tuple[SessionSummary, list[SessionTradeRecord], list[SessionEquityPoint]]:
    """Compute exact Decimal session metrics, trade list & equity samples."""
    engine = runtime.engine
    acct = engine.get_account_state()
    starting_balance = engine.config.starting_balance
    mq = engine.config.money_quant

    closed_positions = [
        p for p in engine.get_closed_positions() if p.status == PositionStatus.CLOSED
    ]
    open_positions = engine.get_open_positions()

    net_list = [p.net_realized_pnl for p in closed_positions]
    winners = [n for n in net_list if n > ZERO]
    losers = [n for n in net_list if n < ZERO]

    win_count = len(winners)
    lose_count = len(losers)
    total_trades = len(closed_positions)
    win_rate = (
        (Decimal(win_count) * _HUNDRED) / Decimal(total_trades)
        if total_trades > 0
        else ZERO
    )

    gross_profit = sum(winners, ZERO)
    gross_loss_abs = abs(sum(losers, ZERO))
    profit_factor_str: str | None = None
    if total_trades > 0 and gross_loss_abs > ZERO:
        profit_factor_str = _quant2(gross_profit / gross_loss_abs, Decimal("0.01"))
    elif total_trades > 0 and gross_profit > ZERO:
        profit_factor_str = None  # Infinite (zero losing trades)

    net_pnl = acct.balance - starting_balance
    return_pct = (net_pnl * _HUNDRED) / starting_balance if starting_balance > ZERO else ZERO
    total_costs = (
        acct.commission_total
        + acct.spread_cost_total
        + acct.slippage_cost_total
        - (acct.swap_total if acct.swap_total < ZERO else ZERO)
    )

    best_trade = _quant2(max(net_list), mq) if net_list else None
    worst_trade = _quant2(min(net_list), mq) if net_list else None

    # Max equity drawdown across recorded curve + current equity
    raw_curve = engine.get_equity_curve()
    equities = [pt.equity for pt in raw_curve]
    equities.append(acct.equity)
    peak = starting_balance
    max_dd = ZERO
    max_dd_pct = ZERO
    for eq in equities:
        if eq > peak:
            peak = eq
        dd = peak - eq
        if dd > max_dd:
            max_dd = dd
        if peak > ZERO:
            dd_pct = (dd * _HUNDRED) / peak
            if dd_pct > max_dd_pct:
                max_dd_pct = dd_pct

    replay_snap = runtime.replay_engine.snapshot()
    cursor_utc = replay_snap.cursor_utc
    total_span_s = max(1.0, (date_range_end_utc - date_range_start_utc).total_seconds())
    elapsed_s = max(0.0, (cursor_utc - date_range_start_utc).total_seconds())
    progress_pct = round(min(100.0, max(0.0, (elapsed_s / total_span_s) * 100.0)), 2)

    days_set = {pt.time_utc.date() for pt in raw_curve}
    days_set.add(cursor_utc.date())
    days_simulated = max(1, len(days_set))

    equity_curve = downsample_equity_curve(runtime, max_points=120)
    sparkline = (
        equity_curve
        if len(equity_curve) <= max_sparkline_points
        else equity_curve[-max_sparkline_points:]
    )

    summary = SessionSummary(
        net_pnl=_quant2(net_pnl, mq),
        return_percent=_quant2(return_pct, Decimal("0.01")),
        gross_pnl=_quant2(acct.gross_realized_pnl, mq),
        total_trades=total_trades,
        winning_trades=win_count,
        losing_trades=lose_count,
        win_rate_percent=_quant2(win_rate, Decimal("0.01")),
        profit_factor=profit_factor_str,
        max_drawdown_money=_quant2(max_dd, mq),
        max_drawdown_percent=_quant2(max_dd_pct, Decimal("0.01")),
        best_trade_net=best_trade,
        worst_trade_net=worst_trade,
        total_commission=_quant2(acct.commission_total, mq),
        total_swap=_quant2(acct.swap_total, mq),
        total_spread_cost=_quant2(acct.spread_cost_total, mq),
        total_slippage_cost=_quant2(acct.slippage_cost_total, mq),
        total_costs=_quant2(total_costs, mq),
        days_simulated=days_simulated,
        open_trades_count=len(open_positions),
        closed_at_end_count=closed_at_end_count,
        final_balance=_quant2(acct.balance, mq),
        final_equity=_quant2(acct.equity, mq),
        progress_percent=progress_pct,
        cursor_utc=cursor_utc,
        equity_sparkline=sparkline,
    )
    trades = extract_closed_trades(session_id, runtime)
    return summary, trades, equity_curve


def build_session_chart_state(
    *,
    symbol: str,
    timeframe: str,
    anchor: dict[str, Any],
    existing: dict[str, Any] | None = None,
    appearance_defaults: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Produce normalized `chart_state_json` payload preserving scale/visible range & appearance."""
    base = dict(appearance_defaults or {})
    if existing:
        base.update(existing)
    base.update(
        {
            "symbol": symbol,
            "timeframe": timeframe,
            "anchor": anchor,
            "scale_mode": str(base.get("scale_mode", "normal")),
            "auto_scale": bool(base.get("auto_scale", True)),
            "invert_scale": bool(base.get("invert_scale", False)),
        }
    )
    return base
