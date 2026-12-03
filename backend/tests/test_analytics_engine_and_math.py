"""Comprehensive Phase 10 unit tests: hand-computed Decimal math, DST, edge cases & 10k perf."""

from __future__ import annotations

import math
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.analytics import (
    AnalyticsSettingsSchema,
    FastEquityPoint,
    FastOpenInterval,
    FastTrade,
    SessionWindowConfig,
    compute_analytics_report,
)
from app.analytics.cache import AnalyticsCache


def _trade(
    pid: str,
    side: str,
    open_dt: datetime,
    close_dt: datetime,
    net: str,
    *,
    gross: str | None = None,
    comm: str = "2.00",
    swap: str = "0.00",
    spread: str = "1.00",
    slip: str = "0.50",
    vol: str = "0.10",
    reason: str = "manual",
    r: str | None = None,
    mae: str | None = None,
    mfe: str | None = None,
    ambiguous: bool = False,
) -> FastTrade:
    net_d = Decimal(net)
    comm_d = Decimal(comm)
    swap_d = Decimal(swap)
    gross_d = Decimal(gross) if gross is not None else (net_d + comm_d - swap_d)
    return FastTrade(
        position_id=pid,
        symbol="XAUUSD",
        side=side,
        volume=Decimal(vol),
        open_time_utc=open_dt,
        close_time_utc=close_dt,
        open_price=Decimal("2650.00"),
        close_price=Decimal("2655.00"),
        gross_pnl=gross_d,
        commission=comm_d,
        swap=swap_d,
        spread_cost=Decimal(spread),
        slippage_cost=Decimal(slip),
        net_pnl=net_d,
        close_reason=reason,
        r_multiple=Decimal(r) if r is not None else None,
        mae_money=Decimal(mae) if mae is not None else None,
        mfe_money=Decimal(mfe) if mfe is not None else None,
        ambiguous=ambiguous,
    )


def _default_settings() -> AnalyticsSettingsSchema:
    return AnalyticsSettingsSchema(
        session_windows=[
            SessionWindowConfig(name="Asia", start_utc="00:00", end_utc="07:00"),
            SessionWindowConfig(name="London", start_utc="07:00", end_utc="13:00"),
            SessionWindowConfig(name="New York", start_utc="13:00", end_utc="21:00"),
        ],
        mistakes_checklist=["FOMO Entry", "Early Exit"],
        risk_free_rate_annual="0",
    )


def test_hand_computed_summary_risk_drawdown_exposure_and_costs() -> None:
    t0 = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)  # Monday
    # Overlapping positions 1 & 2 share 10:00..11:00 (union = 2h, not 3h!)
    # Trade spans sum to 8h = 28800s union across days
    trades = [
        _trade(
            "pos_1",
            "buy",
            datetime(2025, 1, 6, 9, 0, tzinfo=UTC),
            datetime(2025, 1, 6, 10, 0, tzinfo=UTC),
            "200.00",
            gross="202.00",
            comm="2.00",
            swap="0.00",
            spread="1.00",
            slip="0.50",
            vol="0.10",
            reason="tp",
            r="2.00",
            mae="20.00",
            mfe="220.00",
        ),
        _trade(
            "pos_2",
            "sell",
            datetime(2025, 1, 6, 9, 0, tzinfo=UTC),
            datetime(2025, 1, 6, 11, 0, tzinfo=UTC),
            "-100.00",
            gross="-98.00",
            comm="2.00",
            swap="0.00",
            spread="1.00",
            slip="0.50",
            vol="0.25",
            reason="sl",
            r="-1.00",
            mae="110.00",
            mfe="15.00",
            ambiguous=True,
        ),
        _trade(
            "pos_3",
            "buy",
            datetime(2025, 1, 7, 14, 0, tzinfo=UTC),
            datetime(2025, 1, 7, 16, 0, tzinfo=UTC),
            "-50.00",
            gross="-46.00",
            comm="2.00",
            swap="-2.00",
            spread="1.50",
            slip="0.50",
            vol="0.10",
            reason="sl",
            r="-0.50",
            mae="60.00",
            mfe="10.00",
        ),
        _trade(
            "pos_4",
            "buy",
            datetime(2025, 1, 8, 8, 0, tzinfo=UTC),
            datetime(2025, 1, 8, 9, 0, tzinfo=UTC),
            "0.00",
            gross="2.00",
            comm="2.00",
            swap="0.00",
            spread="0.50",
            slip="0.00",
            vol="0.05",
            reason="manual",
            r="0.00",
            mae="5.00",
            mfe="5.00",
        ),
        _trade(
            "pos_5",
            "buy",
            datetime(2025, 1, 9, 1, 0, tzinfo=UTC),
            datetime(2025, 1, 9, 4, 0, tzinfo=UTC),
            "350.00",
            gross="352.00",
            comm="2.00",
            swap="0.00",
            spread="2.00",
            slip="1.00",
            vol="0.60",
            reason="tp",
            r="3.50",
            mae="10.00",
            mfe="380.00",
        ),
    ]

    # Daily equity path across 4 days: 10000 -> 10100 -> 10050 -> 10050 -> 10400
    # Includes mid-day peak & trough for max drawdown + recovery verification:
    equity_pts = [
        FastEquityPoint(t0, Decimal("10000.00"), Decimal("10000.00")),
        FastEquityPoint(
            datetime(2025, 1, 6, 10, 0, tzinfo=UTC), Decimal("10200.00"), Decimal("10200.00")
        ),
        FastEquityPoint(
            datetime(2025, 1, 6, 11, 0, tzinfo=UTC), Decimal("10100.00"), Decimal("10100.00")
        ),
        FastEquityPoint(
            datetime(2025, 1, 7, 16, 0, tzinfo=UTC), Decimal("10050.00"), Decimal("10050.00")
        ),
        FastEquityPoint(
            datetime(2025, 1, 8, 9, 0, tzinfo=UTC), Decimal("10050.00"), Decimal("10050.00")
        ),
        FastEquityPoint(
            datetime(2025, 1, 9, 4, 0, tzinfo=UTC), Decimal("10400.00"), Decimal("10400.00")
        ),
    ]

    end_t = datetime(2025, 1, 10, 0, 0, tzinfo=UTC)  # exactly 4 days = 96 hours = 345,600s
    report = compute_analytics_report(
        scope="session",
        trades=trades,
        equity_points=equity_pts,
        starting_balance=Decimal("10000.00"),
        final_balance=Decimal("10400.00"),
        final_equity=Decimal("10400.00"),
        currency="USD",
        display_timezone="UTC",
        settings=_default_settings(),
        period_start_utc=t0,
        period_end_utc=end_t,
        cursor_utc=end_t,
    )

    s = report.summary
    # Hand-checked sums:
    # Net = 200 - 100 - 50 + 0 + 350 = +400.00; Gross = 202 - 98 - 46 + 2 + 352 = +412.00
    assert s.net_pnl == "400.00"
    assert s.gross_pnl == "412.00"
    assert s.return_percent == "4.00"
    assert s.total_trades == 5
    assert s.winning_trades == 2
    assert s.losing_trades == 2
    assert s.breakeven_trades == 1
    assert s.win_rate_percent == "40.00"
    # Profit factor = (200+350)/(100+50) = 550 / 150 = 3.666... -> 3.67
    assert s.profit_factor == "3.67"
    assert s.profit_factor_display == "3.67"
    # Expectancy = 400 / 5 = 80.00; R sum = (2 - 1 - 0.5 + 0 + 3.5) = 4.00 / 5 = 0.80R
    assert s.expectancy_money == "80.00"
    assert s.expectancy_r == "0.80"
    assert s.avg_r == "0.80"
    assert s.best_r == "3.50"
    assert s.worst_r == "-1.00"
    assert s.avg_win == "275.00"
    assert s.avg_loss == "-75.00"
    # Payoff ratio = 275 / 75 = 3.67
    assert s.payoff_ratio == "3.67"
    assert s.best_trade_net == "350.00" and s.best_trade_position_id == "pos_5"
    assert s.worst_trade_net == "-100.00" and s.worst_trade_position_id == "pos_2"
    # Sequence outcomes: [W, L, L, BE, W] -> max win streak=1, max loss streak=2
    assert s.max_consecutive_wins == 1
    assert s.max_consecutive_losses == 2
    # Hold durations: 1h, 2h, 2h, 1h, 3h -> avg = 1.8h = 6480s, min = 3600s, max = 10800s
    assert s.avg_hold_seconds == 6480
    assert s.min_hold_seconds == 3600
    assert s.max_hold_seconds == 10800
    # Exposure union = (09..11=2h) + (14..16=2h) + (08..09=1h) + (01..04=3h) = 8h = 28800s
    assert s.time_in_market_seconds == 28800
    assert s.exposure_percent == "8.33"
    assert s.ambiguous_fill_count == 1

    # Costs: comm=10.00, swap=-2.00(drag=2.00), spread=6.00, slip=2.50 -> total=20.50
    c = s.costs
    assert c.commission == "10.00"
    assert c.swap == "-2.00"
    assert c.spread == "6.00"
    assert c.slippage == "2.50"
    assert c.total_costs == "20.50"
    # share_of_gross_pnl = 20.50 / 412.00 * 100 = 4.9757% -> 4.98%
    assert c.share_of_gross_pnl_percent == "4.98"
    assert c.commission_share_percent == "48.78"

    # Long vs Short split
    assert s.long_split.trades == 4 and s.long_split.net_pnl == "500.00"
    assert s.short_split.trades == 1 and s.short_split.net_pnl == "-100.00"

    # MAE / MFE
    assert s.mae_mfe.avg_mae_money == "41.00"  # (20+110+60+5+10)/5 = 205/5 = 41
    assert s.mae_mfe.max_mae_money == "110.00"
    assert s.mae_mfe.avg_mfe_money == "126.00"
    assert s.mae_mfe.avg_mae_winners == "15.00"  # (20+10)/2
    assert s.mae_mfe.avg_mae_losers == "85.00"  # (110+60)/2

    # Risk: Peak=10200 @ Jan6 10:00, Trough=10050 @ Jan7 16:00, Recovered=10400 @ Jan9 04:00
    r = report.risk
    assert r.max_drawdown_money == "150.00"
    assert r.max_drawdown_percent == "1.47"  # 150 / 10200 * 100 = 1.4705... -> 1.47
    assert r.is_recovered is True
    exp_dur_s = int(
        (
            datetime(2025, 1, 9, 4, 0, tzinfo=UTC) - datetime(2025, 1, 6, 10, 0, tzinfo=UTC)
        ).total_seconds()
    )
    exp_rec_s = int(
        (
            datetime(2025, 1, 9, 4, 0, tzinfo=UTC) - datetime(2025, 1, 7, 16, 0, tzinfo=UTC)
        ).total_seconds()
    )
    assert r.max_drawdown_duration_seconds == exp_dur_s
    assert r.max_drawdown_recovery_seconds == exp_rec_s
    assert r.best_day_date == "2025-01-09" and r.best_day_pnl == "350.00"
    assert r.worst_day_date == "2025-01-07" and r.worst_day_pnl == "-50.00"
    assert r.sharpe_sortino_days == 4
    assert r.sharpe_sortino_approximate is True

    # Hand-verify exact Sharpe & Sortino against math.sqrt
    rets = [
        (10100 - 10000) / 10000,
        (10050 - 10100) / 10100,
        (10050 - 10050) / 10050,
        (10400 - 10050) / 10050,
    ]
    mean_r = sum(rets) / 4
    sd = math.sqrt(sum((x - mean_r) ** 2 for x in rets) / 3)
    down_sd = math.sqrt(sum(min(0.0, x) ** 2 for x in rets) / 3)
    expected_sharpe = f"{(mean_r / sd) * math.sqrt(252):.2f}"
    expected_sortino = f"{(mean_r / down_sd) * math.sqrt(252):.2f}"
    assert r.sharpe_ratio == expected_sharpe
    assert r.sortino_ratio == expected_sortino


def test_fix_avg_mfe_hand_check() -> None:
    # Verify (220+15+10+5+380)/5 == 126.00 cleanly
    t0 = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)
    trades = [
        _trade("p1", "buy", t0, t0 + timedelta(hours=1), "200.00", mae="20", mfe="220"),
        _trade("p2", "buy", t0, t0 + timedelta(hours=1), "-100.00", mae="110", mfe="15"),
        _trade("p3", "buy", t0, t0 + timedelta(hours=1), "-50.00", mae="60", mfe="10"),
        _trade("p4", "buy", t0, t0 + timedelta(hours=1), "0.00", mae="5", mfe="5"),
        _trade("p5", "buy", t0, t0 + timedelta(hours=1), "350.00", mae="10", mfe="380"),
    ]
    rep = compute_analytics_report(
        scope="session",
        trades=trades,
        equity_points=[],
        starting_balance=Decimal("10000"),
        final_balance=Decimal("10400"),
        final_equity=Decimal("10400"),
        currency="USD",
        display_timezone="UTC",
        settings=_default_settings(),
    )
    assert rep.summary.mae_mfe.avg_mfe_money == "126.00"


def test_edge_cases_empty_single_trade_and_zero_losses() -> None:
    settings = _default_settings()
    t0 = datetime(2025, 2, 3, 8, 0, tzinfo=UTC)

    # 1. Empty session
    empty = compute_analytics_report(
        scope="session",
        trades=[],
        equity_points=[FastEquityPoint(t0, Decimal("10000"), Decimal("10000"))],
        starting_balance=Decimal("10000"),
        final_balance=Decimal("10000"),
        final_equity=Decimal("10000"),
        currency="USD",
        display_timezone="Asia/Kolkata",
        settings=settings,
        period_start_utc=t0,
        period_end_utc=t0 + timedelta(days=2),
    )
    assert empty.summary.total_trades == 0
    assert empty.summary.profit_factor is None
    assert empty.summary.profit_factor_display == "n/a"
    assert empty.summary.payoff_ratio_display == "n/a"
    assert empty.risk.sharpe_display == "n/a"
    assert empty.breakdowns.by_hour == []
    assert empty.series.pnl_distribution == []

    # 2. Single winning trade (zero losses -> profit factor "n/a", sharpe "n/a")
    win1 = _trade("p1", "buy", t0, t0 + timedelta(minutes=30), "150.00", r="1.50")
    single = compute_analytics_report(
        scope="session",
        trades=[win1],
        equity_points=[
            FastEquityPoint(t0, Decimal("10000"), Decimal("10000")),
            FastEquityPoint(t0 + timedelta(minutes=30), Decimal("10150"), Decimal("10150")),
        ],
        starting_balance=Decimal("10000"),
        final_balance=Decimal("10150"),
        final_equity=Decimal("10150"),
        currency="USD",
        display_timezone="Asia/Kolkata",
        settings=settings,
    )
    assert single.summary.total_trades == 1
    assert single.summary.win_rate_percent == "100.00"
    assert single.summary.profit_factor is None
    assert single.summary.profit_factor_display == "n/a"
    assert single.summary.profit_factor_infinite is True
    assert single.summary.max_consecutive_wins == 1
    assert single.risk.sharpe_ratio is None


def test_breakdowns_across_ist_and_ny_dst_transition_and_wrapping_sessions() -> None:
    # 2025-03-09 02:00 local America/New_York is spring-forward DST!
    # Identical 14:00 UTC entries: Mar 8 EST (09:00) vs Mar 10 EDT (10:00)
    pre_dst = datetime(2025, 3, 8, 14, 0, tzinfo=UTC)
    post_dst = datetime(2025, 3, 10, 14, 0, tzinfo=UTC)
    asia_late = datetime(2025, 3, 10, 23, 0, tzinfo=UTC)  # wraps midnight 22:00..04:00 window!

    trades = [
        _trade("p1", "buy", pre_dst, pre_dst + timedelta(minutes=20), "100.00"),
        _trade("p2", "sell", post_dst, post_dst + timedelta(minutes=20), "200.00"),
        _trade("p3", "buy", asia_late, asia_late + timedelta(hours=1), "50.00"),
    ]
    settings = AnalyticsSettingsSchema(
        session_windows=[
            SessionWindowConfig(name="Overnight", start_utc="22:00", end_utc="04:00"),
            SessionWindowConfig(name="New York", start_utc="13:00", end_utc="21:00"),
        ],
        mistakes_checklist=[],
    )

    # 1. IST (UTC+5:30 fixed): both 14:00 UTC entries map to hour 19 (19:30 IST)!
    rep_ist = compute_analytics_report(
        scope="session",
        trades=trades,
        equity_points=[],
        starting_balance=Decimal("10000"),
        final_balance=Decimal("10350"),
        final_equity=Decimal("10350"),
        currency="USD",
        display_timezone="Asia/Kolkata",
        settings=settings,
    )
    h19 = next(b for b in rep_ist.breakdowns.by_hour if b.key == "19")
    assert h19.trades == 2 and h19.net_pnl == "300.00"
    # 23:00 UTC -> 04:30 IST next day (hour 04 on Mar 11 = Tue)
    h04 = next(b for b in rep_ist.breakdowns.by_hour if b.key == "04")
    assert h04.trades == 1 and h04.net_pnl == "50.00"
    sessions_map = {b.key: b for b in rep_ist.breakdowns.by_trading_session}
    assert sessions_map["Overnight"].trades == 1
    assert sessions_map["New York"].trades == 2

    # 2. America/New_York across DST: Mar 8 14:00 UTC -> 09:00 EST; Mar 10 14:00 UTC -> 10:00 EDT!
    rep_ny = compute_analytics_report(
        scope="session",
        trades=trades,
        equity_points=[],
        starting_balance=Decimal("10000"),
        final_balance=Decimal("10350"),
        final_equity=Decimal("10350"),
        currency="USD",
        display_timezone="America/New_York",
        settings=settings,
    )
    h09_ny = next(b for b in rep_ny.breakdowns.by_hour if b.key == "09")
    h10_ny = next(b for b in rep_ny.breakdowns.by_hour if b.key == "10")
    assert h09_ny.trades == 1 and h09_ny.net_pnl == "100.00"
    assert h10_ny.trades == 1 and h10_ny.net_pnl == "200.00"


def test_sharpe_full_days_and_unrecovered_drawdown_duration() -> None:
    t0 = datetime(2025, 1, 1, 10, 0, tzinfo=UTC)
    eq_pts: list[FastEquityPoint] = []
    bal = Decimal("10000")
    # 35 distinct trading days; goes up first 10 days, then suffers unrecovered drawdown to day 35
    for d in range(35):
        delta = Decimal("50") if d < 10 else (Decimal("-20") if d % 2 == 0 else Decimal("10"))
        bal += delta
        eq_pts.append(
            FastEquityPoint(t0 + timedelta(days=d), bal, bal)
        )
    rep = compute_analytics_report(
        scope="session",
        trades=[],
        equity_points=eq_pts,
        starting_balance=Decimal("10000"),
        final_balance=bal,
        final_equity=bal,
        currency="USD",
        display_timezone="UTC",
        settings=_default_settings(),
    )
    assert rep.risk.sharpe_sortino_days == 35
    assert rep.risk.sharpe_sortino_approximate is False
    assert rep.risk.is_recovered is False
    assert rep.risk.max_drawdown_recovery_utc is None
    assert rep.risk.max_drawdown_duration_seconds == 25 * 86400


def test_10000_trade_analytics_benchmark_under_one_second() -> None:
    t0 = datetime(2024, 1, 1, 0, 0, tzinfo=UTC)
    trades: list[FastTrade] = []
    eq_pts: list[FastEquityPoint] = []
    bal = Decimal("100000.00")

    for i in range(10_000):
        open_t = t0 + timedelta(minutes=15 * i)
        close_t = open_t + timedelta(minutes=10 + (i % 45))
        pnl = Decimal("45.00") if (i % 3 != 0) else Decimal("-30.00")
        bal += pnl
        trades.append(
            FastTrade(
                position_id=f"pos_{i+1}",
                symbol="XAUUSD",
                side="buy" if i % 2 == 0 else "sell",
                volume=Decimal("0.20"),
                open_time_utc=open_t,
                close_time_utc=close_t,
                open_price=Decimal("2500.00"),
                close_price=Decimal("2502.25"),
                gross_pnl=pnl + Decimal("2.00"),
                commission=Decimal("2.00"),
                swap=Decimal("0.00"),
                spread_cost=Decimal("1.00"),
                slippage_cost=Decimal("0.50"),
                net_pnl=pnl,
                close_reason="tp" if pnl > 0 else "sl",
                r_multiple=Decimal("1.50") if pnl > 0 else Decimal("-1.00"),
                mae_money=Decimal("12.00"),
                mfe_money=Decimal("55.00"),
                ambiguous=(i % 100 == 0),
            )
        )
        eq_pts.append(FastEquityPoint(close_t, bal, bal))

    settings = _default_settings()
    t_start = time.perf_counter()
    rep = compute_analytics_report(
        scope="session",
        trades=trades,
        equity_points=eq_pts,
        open_intervals=[FastOpenInterval(t0, t0 + timedelta(hours=1))],
        starting_balance=Decimal("100000.00"),
        final_balance=bal,
        final_equity=bal,
        currency="USD",
        display_timezone="Asia/Kolkata",
        settings=settings,
        period_start_utc=t0,
        period_end_utc=t0 + timedelta(minutes=15 * 10_000),
    )
    elapsed_s = time.perf_counter() - t_start

    assert rep.summary.total_trades == 10_000
    assert rep.series.equity_downsampled is True
    assert rep.series.equity_total_points == 10_000
    assert len(rep.series.equity_curve) <= 605
    assert elapsed_s < 1.0, f"10k analytics took {elapsed_s:.3f}s (expected < 1.0s)"


def test_analytics_cache_hit_and_invalidation() -> None:
    cache: AnalyticsCache[str] = AnalyticsCache(max_entries=16)
    cache.put(("session", "sess_1", 1, "sigA"), "rep_1")
    cache.put(("session", "sess_2", 1, "sigA"), "rep_2")
    cache.put(("strategy", "scalp", 2, "sigA"), "rep_strat")

    assert cache.get(("session", "sess_1", 1, "sigA")) == "rep_1"
    # Invalidating sess_1 drops sess_1 AND strategy rollups, preserving sess_2!
    cache.invalidate_session("sess_1")
    assert cache.get(("session", "sess_1", 1, "sigA")) is None
    assert cache.get(("strategy", "scalp", 2, "sigA")) is None
    assert cache.get(("session", "sess_2", 1, "sigA")) == "rep_2"
