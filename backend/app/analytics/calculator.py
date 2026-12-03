"""Single pure-Python headless entrypoint computing full analytics from Decimal inputs."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal

from app.analytics.breakdowns import compute_breakdowns
from app.analytics.metrics import ZERO, compute_summary_metrics
from app.analytics.models import (
    AnalyticsSettingsSchema,
    FastEquityPoint,
    FastOpenInterval,
    FastTrade,
    JournalCountsSummary,
    SessionAnalyticsResponse,
)
from app.analytics.risk import compute_risk_and_periods
from app.analytics.series import compute_chart_series
from app.core.timeframes import utc_now


def compute_analytics_report(
    *,
    scope: Literal["session", "strategy", "all"],
    trades: list[FastTrade],
    equity_points: list[FastEquityPoint],
    open_intervals: list[FastOpenInterval] | None = None,
    starting_balance: Decimal,
    final_balance: Decimal,
    final_equity: Decimal,
    currency: str,
    display_timezone: str,
    settings: AnalyticsSettingsSchema,
    session_id: str | None = None,
    session_name: str | None = None,
    strategy_name: str | None = None,
    symbol: str | None = None,
    status: str | None = None,
    read_only: bool = False,
    is_live: bool = False,
    history_version: int = 0,
    period_start_utc: datetime | None = None,
    period_end_utc: datetime | None = None,
    cursor_utc: datetime | None = None,
    fallback_ambiguous_fills: int = 0,
    fallback_spread_cost: Decimal = ZERO,
    fallback_slippage_cost: Decimal = ZERO,
    journal_summary: JournalCountsSummary | None = None,
    max_equity_points: int = 600,
) -> SessionAnalyticsResponse:
    """Compute complete Decimal summary, risk, breakdowns & chart series headlessly."""
    sorted_trades = sorted(trades, key=lambda t: (t.close_time_utc, t.position_id))
    sorted_equity = sorted(equity_points, key=lambda p: p.time_utc)
    open_list = open_intervals or []

    try:
        rf_dec = Decimal(settings.risk_free_rate_annual)
    except Exception:
        rf_dec = ZERO

    effective_end_utc = cursor_utc or (
        sorted_equity[-1].time_utc
        if sorted_equity
        else (sorted_trades[-1].close_time_utc if sorted_trades else period_end_utc)
    )

    summary = compute_summary_metrics(
        trades=sorted_trades,
        open_intervals=open_list,
        starting_balance=starting_balance,
        final_balance=final_balance,
        final_equity=final_equity,
        currency=currency,
        period_start_utc=period_start_utc,
        effective_end_utc=effective_end_utc,
        fallback_ambiguous_fills=fallback_ambiguous_fills,
        fallback_spread_cost=fallback_spread_cost,
        fallback_slippage_cost=fallback_slippage_cost,
    )

    risk, daily_pnl, weekly_pnl, monthly_pnl, monthly_grid = compute_risk_and_periods(
        equity_points=sorted_equity,
        trades=sorted_trades,
        starting_balance=starting_balance,
        period_start_utc=period_start_utc,
        display_timezone=display_timezone,
        risk_free_rate_annual=rf_dec,
    )

    breakdowns = compute_breakdowns(
        trades=sorted_trades,
        display_timezone=display_timezone,
        session_windows=settings.session_windows,
    )

    series = compute_chart_series(
        equity_points=sorted_equity,
        trades=sorted_trades,
        starting_balance=starting_balance,
        daily_pnl=daily_pnl,
        weekly_pnl=weekly_pnl,
        monthly_pnl=monthly_pnl,
        monthly_grid=monthly_grid,
        max_equity_points=max_equity_points,
    )

    return SessionAnalyticsResponse(
        scope=scope,
        session_id=session_id,
        session_name=session_name,
        strategy_name=strategy_name,
        symbol=symbol,
        currency=currency,
        status=status,
        read_only=read_only,
        is_live=is_live,
        history_version=history_version,
        display_timezone=display_timezone,
        period_start_utc=period_start_utc,
        period_end_utc=period_end_utc,
        cursor_utc=cursor_utc,
        computed_at_utc=utc_now(),
        cache_hit=False,
        summary=summary,
        risk=risk,
        breakdowns=breakdowns,
        series=series,
        journal_summary=journal_summary or JournalCountsSummary(),
    )
