"""Step 3 Phase 4B tests: Risk rules, Challenge mode, Break-even, Trailing, OCO, Expiry."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.core.anchors import DailyCandleAnchor
from app.engine import (
    AccountConfig,
    AccountMode,
    BreachResponse,
    BreakEvenRule,
    ChallengeConfig,
    ChallengeLockAction,
    ChallengeStatus,
    CloseReason,
    DailyLossBasis,
    DistanceUnit,
    DrawdownMode,
    EngineBar,
    EngineErrorCode,
    EventType,
    FixedPerLotCommission,
    FixedSpread,
    IntrabarPolicy,
    MaxSingleDayProfitShareHook,
    Order,
    OrderSide,
    OrderStatus,
    OrderType,
    Position,
    PositionStatus,
    RiskConfig,
    SwapConfig,
    SwapRate,
    TimeInForce,
    TradingEngineCore,
    TrailingStopConfig,
)
from app.instruments import Instrument, load_instrument_presets


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


def _pos(engine: TradingEngineCore, position_id: str | None) -> Position:
    assert position_id is not None
    found = engine.get_position(position_id)
    assert found is not None
    return found


def _ord(engine: TradingEngineCore, order_id: str) -> Order:
    found = engine.get_order(order_id)
    assert found is not None
    return found


def _bar(symbol: str, t: datetime, o: str, h: str, low_px: str, c: str) -> EngineBar:
    return EngineBar.create(symbol=symbol, time_utc=t, open=o, high=h, low=low_px, close=c)


def test_risk_exposure_limits_daily_loss_and_trailing_drawdown() -> None:
    """Verify lot/position caps, daily loss reset & breach actions, and trailing HWM drawdown."""
    presets = _preset_map()

    # 1) Exposure limits & netting reduction exception + simultaneous pending cap at fill
    risk_cap = RiskConfig(
        max_open_positions=2,
        max_lot_per_order=Decimal("0.50"),
        max_total_lots=Decimal("0.80"),
        breach_response=BreachResponse.BLOCK_NEW_ORDERS,
    )
    e1 = TradingEngineCore(
        AccountConfig(
            starting_balance=Decimal("10000.00"), mode=AccountMode.NETTING, risk=risk_cap
        ),
        instruments=[presets["XAUUSD"], presets["EURUSD"]],
    )
    t0 = datetime(2025, 1, 6, 10, 0, tzinfo=UTC)
    e1.process_bar(_bar("XAUUSD", t0, "2000", "2000", "2000", "2000"))
    e1.process_bar(_bar("EURUSD", t0, "1.10000", "1.10000", "1.10000", "1.10000"))

    r_big = e1.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.60"
    )
    assert r_big.status == OrderStatus.REJECTED
    assert r_big.reject_code == EngineErrorCode.RISK_RULE_REJECTED

    p_xau = e1.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.50"
    )
    assert p_xau.status == OrderStatus.FILLED

    # 0.40 on EURUSD pushes total lots to 0.90 > 0.80 -> rejected!
    r_tot = e1.place_order(
        symbol="EURUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.40"
    )
    assert r_tot.status == OrderStatus.REJECTED
    assert r_tot.reject_code == EngineErrorCode.RISK_RULE_REJECTED

    p_eur = e1.place_order(
        symbol="EURUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.30"
    )
    assert p_eur.status == OrderStatus.FILLED

    # Netting reduce (selling 0.20 XAUUSD) is STILL allowed despite full positions & lots
    r_red = e1.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.20"
    )
    assert r_red.status == OrderStatus.FILLED

    # 2) Daily loss with BALANCE vs EQUITY + midnight anchor reset + CLOSE_ALL_AND_LOCK
    risk_daily = RiskConfig(
        max_daily_loss=Decimal("300.00"),
        daily_loss_basis=DailyLossBasis.EQUITY,
        breach_response=BreachResponse.CLOSE_ALL_AND_LOCK,
        daily_anchor=DailyCandleAnchor(tz="UTC", time="00:00"),
    )
    e2 = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00"), risk=risk_daily),
        instruments=[presets["XAUUSD"]],
    )
    d1 = datetime(2025, 1, 6, 12, 0, tzinfo=UTC)
    e2.process_bar(_bar("XAUUSD", d1, "2000", "2000", "2000", "2000"))
    e2.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    # Small loss -200 on day 1 (safe) -> closes manually so balance = 9800 before next day!
    e2.process_bar(_bar("XAUUSD", d1 + timedelta(hours=1), "2000", "2000", "1998", "1998"))
    e2.close_all()
    assert e2.get_account_state().risk_locked is False

    # Next UTC day (2025-01-07 00:00): day_start_equity resets to 9800 -> fresh 300 allowance!
    d2 = datetime(2025, 1, 7, 1, 0, tzinfo=UTC)
    e2.process_bar(_bar("XAUUSD", d2, "1998", "1998", "1998", "1998"))
    e2.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    # Drop to 1995 (-300 from 9800 => equity 9500) breaches max_daily_loss -> CLOSE_ALL_AND_LOCK!
    e2.process_bar(_bar("XAUUSD", d2 + timedelta(minutes=5), "1998", "1998", "1995", "1996"))
    st2 = e2.get_account_state()
    assert st2.risk_locked is True
    assert len(e2.get_open_positions()) == 0
    assert e2.get_closed_positions()[-1].close_reason == CloseReason.RISK_RULE
    evt_types = {e.type for e in e2.get_events()}
    assert EventType.RISK_RULE_TRIGGERED in evt_types
    assert EventType.ACCOUNT_LOCKED in evt_types
    locked_ord = e2.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.10"
    )
    assert locked_ord.status == OrderStatus.REJECTED
    assert locked_ord.reject_code == EngineErrorCode.ACCOUNT_LOCKED

    # 3) Trailing HWM drawdown catches fall from peak profit even when above starting balance
    risk_trail = RiskConfig(
        max_total_drawdown=Decimal("5.0"),
        total_drawdown_is_percent=True,
        drawdown_mode=DrawdownMode.TRAILING,
        breach_response=BreachResponse.BLOCK_NEW_ORDERS,
    )
    e3 = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00"), risk=risk_trail),
        instruments=[presets["XAUUSD"]],
    )
    e3.process_bar(_bar("XAUUSD", t0, "2000", "2000", "2000", "2000"))
    e3.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    # Peak up to 2020 => HWM equity = 12000; 5% trailing DD breaches at <= 11400
    e3.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=1), "2000", "2020", "2020", "2020"))
    assert e3.get_account_state().risk_locked is False
    # Drops to 2013 => equity = 11300 (still +1300 above start, but 700 below HWM >= 5%)!
    e3.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=2), "2020", "2020", "2013", "2014"))
    assert e3.get_account_state().risk_locked is True
    assert len(e3.get_open_positions()) == 1  # BLOCK_NEW_ORDERS kept position open


def test_challenge_pass_fail_freeze_time_limit_and_consistency() -> None:
    """Test challenge PASS with min days & consistency hook, FAIL loss/timeout, & FREEZE."""
    presets = _preset_map()

    # 1) Pass after min_trading_days + consistency rule satisfied across 2 balanced days
    ch_pass = ChallengeConfig(
        profit_target=Decimal("1000.00"),
        max_daily_loss=Decimal("500.00"),
        max_total_loss=Decimal("1000.00"),
        min_trading_days=2,
        time_limit_days=10,
        consistency_hook=MaxSingleDayProfitShareHook(max_share_percent=Decimal("60")),
        daily_anchor=DailyCandleAnchor(tz="UTC", time="00:00"),
    )
    ec = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00"), challenge=ch_pass),
        instruments=[presets["XAUUSD"]],
    )
    day1 = datetime(2025, 1, 6, 10, 0, tzinfo=UTC)
    ec.process_bar(_bar("XAUUSD", day1, "2000", "2000", "2000", "2000"))
    ec.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    ec.process_bar(_bar("XAUUSD", day1 + timedelta(hours=1), "2000", "2005", "2000", "2005"))
    ec.close_all()  # +500 on Day 1
    assert ec.get_account_state().challenge_status == ChallengeStatus.ACTIVE

    day2 = datetime(2025, 1, 7, 10, 0, tzinfo=UTC)
    ec.process_bar(_bar("XAUUSD", day2, "2005", "2005", "2005", "2005"))
    ec.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    # Hit +500 on Day 2 (equity = 11000 => target hit + 2 days + 50/50% <= 60% consistency!)
    ec.process_bar(_bar("XAUUSD", day2 + timedelta(hours=1), "2005", "2010", "2005", "2010"))
    st_pass = ec.get_account_state()
    assert st_pass.challenge_status == ChallengeStatus.PASSED
    assert st_pass.risk_locked is True
    assert len(ec.get_open_positions()) == 0
    assert any(e.type == EventType.CHALLENGE_PASSED for e in ec.get_events())

    # 2) Consistency failure prevents pass when 1 day dominates > 60%
    ec_bad = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00"), challenge=ch_pass),
        instruments=[presets["XAUUSD"]],
    )
    ec_bad.process_bar(_bar("XAUUSD", day1, "2000", "2000", "2000", "2000"))
    ec_bad.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    ec_bad.process_bar(_bar("XAUUSD", day1 + timedelta(hours=1), "2000", "2009", "2000", "2009"))
    ec_bad.close_all()  # +900 on Day 1 (90%)
    ec_bad.process_bar(_bar("XAUUSD", day2, "2009", "2009", "2009", "2009"))
    ec_bad.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    ec_bad.process_bar(_bar("XAUUSD", day2 + timedelta(hours=1), "2009", "2010", "2009", "2010"))
    ec_bad.close_all()  # +100 on Day 2 => Day 1 was 90% > 60%! Stays ACTIVE until resolved/expired!
    assert ec_bad.get_account_state().challenge_status == ChallengeStatus.ACTIVE

    # Advance past 10-day time_limit -> FAILED!
    ec_bad.process_bar(_bar("XAUUSD", day1 + timedelta(days=11), "2010", "2010", "2010", "2010"))
    assert ec_bad.get_account_state().challenge_status == ChallengeStatus.FAILED
    assert any(e.type == EventType.CHALLENGE_FAILED for e in ec_bad.get_events())

    # 3) FREEZE action leaves position open while locking new orders on total_loss breach
    ch_freeze = ChallengeConfig(
        max_total_loss=Decimal("5.0"),
        total_loss_is_percent=True,
        breach_position_action=ChallengeLockAction.FREEZE,
    )
    ef = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00"), challenge=ch_freeze),
        instruments=[presets["XAUUSD"]],
    )
    ef.process_bar(_bar("XAUUSD", day1, "2000", "2000", "2000", "2000"))
    ef.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    ef.process_bar(_bar("XAUUSD", day1 + timedelta(minutes=5), "2000", "2000", "1994", "1994"))
    assert ef.get_account_state().challenge_status == ChallengeStatus.FAILED
    assert ef.get_account_state().risk_locked is True
    assert len(ef.get_open_positions()) == 1  # frozen open


def test_break_even_manual_with_costs_and_auto_no_lookahead() -> None:
    """Manual break-even recovers comm+swap cleanly; auto BE fires once and avoids look-ahead."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("10000.00"),
        commission_model=FixedPerLotCommission(amount=Decimal("5.00")),  # $5 open + $5 close = $10
        swap_config=SwapConfig(
            enabled=True,
            per_symbol={"XAUUSD": SwapRate(long_rate=Decimal("-10.00"), short_rate=Decimal("0"))},
        ),
    )
    e = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 1, 6, 21, 55, tzinfo=UTC)
    e.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    pid = e.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    ).position_id
    assert pid is not None

    # Hold over 22:00 NY close (-10 swap) + price up to 2005
    e.process_bar(
        _bar("XAUUSD", datetime(2025, 1, 6, 22, 1, tzinfo=UTC), "2000", "2005", "2000", "2005")
    )
    # Total costs = $5 open + $5 close + $10 swap = $20 == 0.20 price move on 1 lot XAUUSD!
    res = e.move_to_break_even(pid, offset="0", account_for_costs=True)
    assert res.ok is True
    assert _pos(e, pid).sl == Decimal("2000.20")

    # Hit BE SL next bar -> net_realized_pnl must be exact 0.00!
    e.process_bar(
        _bar("XAUUSD", datetime(2025, 1, 6, 22, 2, tzinfo=UTC), "2005", "2005", "1999", "2000")
    )
    closed = _pos(e, pid)
    assert closed.status == PositionStatus.CLOSED
    assert closed.close_reason == CloseReason.SL
    assert closed.net_realized_pnl == Decimal("0.00")

    # Auto break-even with spread and short position
    e_auto = TradingEngineCore(
        AccountConfig(
            starting_balance=Decimal("10000.00"),
            spread_model=FixedSpread.from_price("0.50"),
            default_break_even=BreakEvenRule(
                trigger=Decimal("5.00"), offset=Decimal("1.00"), offset_unit=DistanceUnit.PRICE
            ),
        ),
        instruments=[presets["XAUUSD"]],
    )
    e_auto.process_bar(_bar("XAUUSD", t0, "2000", "2000", "2000", "2000"))
    pid_s = e_auto.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="1.00"
    ).position_id
    assert pid_s is not None
    # Short opens at BID 2000.00; asks = bid + 0.50 -> l_ask = 1994.50 (+5.50 gain >= 5.00)
    e_auto.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=1), "2000", "2000", "1994", "1994"))
    assert _pos(e_auto, pid_s).break_even_applied is True
    assert _pos(e_auto, pid_s).sl == Decimal("1999.00")


def test_trailing_stop_strict_no_lookahead_and_activation_step() -> None:
    """Trailing evaluates old SL before updating from H_bid/L_ask for next bar."""
    presets = _preset_map()
    e = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00")),
        instruments=[presets["XAUUSD"]],
    )
    t0 = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)
    e.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))

    ts_cfg = TrailingStopConfig(
        distance=Decimal("5.00"),
        unit=DistanceUnit.PRICE,
        activation=Decimal("10.00"),
        activation_unit=DistanceUnit.PRICE,
        step=Decimal("2.00"),
    )
    pid = e.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="1.00",
        sl="1995.00",
        trailing_stop=ts_cfg,
    ).position_id
    assert pid is not None

    # Bar 1: gains +8 (high=2008 < activation 10) -> trailing NOT activated, SL stays 1995
    e.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=1), "2000", "2008", "1999", "2006"))
    assert _pos(e, pid).trailing_activated is False
    assert _pos(e, pid).sl == Decimal("1995.00")

    # Bar 2: [o=2006, l=2001, h=2015, c=2012].
    # Old SL=1995 not hit (l=2001). High=2015 activates, setting SL = 2010 for BAR 3!
    # CRITICAL NO LOOK-AHEAD CHECK: Low=2001 on Bar 2 MUST NOT stop out new SL=2010!
    e.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=2), "2006", "2015", "2001", "2012"))
    p_after_b2 = _pos(e, pid)
    assert p_after_b2.status == PositionStatus.OPEN
    assert p_after_b2.trailing_activated is True
    assert p_after_b2.sl == Decimal("2010.00")

    # Bar 3: small move h=2016 -> candidate=2011 (delta only +1.00 < step 2.00) -> does NOT move SL!
    e.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=3), "2012", "2016", "2011", "2015"))
    assert _pos(e, pid).sl == Decimal("2010.00")

    # Bar 4: h=2017 -> candidate=2012 (delta +2.00 >= step 2.00) -> moves SL to 2012!
    e.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=4), "2015", "2017", "2013", "2014"))
    assert _pos(e, pid).sl == Decimal("2012.00")

    # Bar 5: drops to low=2011 <= 2012 -> closes via SL at 2012.00!
    e.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=5), "2014", "2014", "2011", "2011"))
    p_closed = _pos(e, pid)
    assert p_closed.status == PositionStatus.CLOSED
    assert p_closed.close_reason == CloseReason.SL
    assert p_closed.close_price == Decimal("2012.00")
    assert len([ev for ev in e.get_events() if ev.type == EventType.TRAILING_STOP_MOVED]) == 2


def test_oco_conflict_resolution_bracket_and_order_expiry() -> None:
    """Verify OCO linking, manual cancel option, same-bar ambiguity policy, and DAY/GTD expiry."""
    presets = _preset_map()
    t0 = datetime(2025, 1, 6, 15, 0, tzinfo=UTC)  # Monday 10:00 NY (EST => NY close = 22:00 UTC)

    # 1) Same-bar OCO straddle resolved by OHLC_PATH vs PESSIMISTIC vs OPTIMISTIC
    for policy, expect_side in [
        (IntrabarPolicy.OHLC_PATH, OrderSide.SELL),  # o<=c -> low first -> SELL@1990
        (IntrabarPolicy.PESSIMISTIC, OrderSide.SELL),  # close=2012 -> SELL@1990 worse PnL (-22)
        (IntrabarPolicy.OPTIMISTIC, OrderSide.BUY),  # close=2012 -> BUY@2010 better PnL (+2)
    ]:
        eng = TradingEngineCore(
            AccountConfig(starting_balance=Decimal("10000.00"), intrabar_policy=policy),
            instruments=[presets["XAUUSD"]],
        )
        eng.process_bar(_bar("XAUUSD", t0, "2000", "2000", "2000", "2000"))
        orders, link_res = eng.place_oco_orders(
            [
                {
                    "symbol": "XAUUSD",
                    "side": OrderSide.BUY,
                    "order_type": OrderType.STOP,
                    "volume": "0.10",
                    "price": "2010.00",
                },
                {
                    "symbol": "XAUUSD",
                    "side": OrderSide.SELL,
                    "order_type": OrderType.STOP,
                    "volume": "0.10",
                    "price": "1990.00",
                },
            ],
            cancel_on_manual_cancel=True,
        )
        assert link_res.ok is True
        eng.process_bar(_bar("XAUUSD", t0 + timedelta(minutes=1), "2000", "2015", "1985", "2012"))
        open_pos = eng.get_open_positions()
        assert len(open_pos) == 1
        assert open_pos[0].side == expect_side
        assert open_pos[0].ambiguous is True
        assert eng.get_account_state().ambiguous_fills == 1
        oco_cancel_evts = [
            ev for ev in eng.get_events() if ev.type == EventType.ORDER_OCO_CANCELLED
        ]
        assert len(oco_cancel_evts) == 1

    # 2) Manual cancel propagation when cancel_on_manual_cancel=True + OCO_CONFLICT guard
    eo = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00")),
        instruments=[presets["XAUUSD"]],
    )
    eo.process_bar(_bar("XAUUSD", t0, "2000", "2000", "2000", "2000"))
    o1 = eo.place_bracket(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1990.00",
        sl="1980.00",
        tp="2010.00",
    )
    o2 = eo.place_order(
        symbol="XAUUSD",
        side=OrderSide.SELL,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="2010.00",
    )
    o3 = eo.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1985.00",
    )
    assert eo.link_orders([o1.id, o2.id], cancel_on_manual_cancel=True).ok is True
    # Attempting to link o1 into another group yields OCO_CONFLICT
    conflict = eo.link_orders([o1.id, o3.id])
    assert conflict.ok is False
    assert conflict.error_code == EngineErrorCode.OCO_CONFLICT

    eo.cancel_order(o1.id)
    assert _ord(eo, o2.id).status == OrderStatus.CANCELLED
    assert _ord(eo, o2.id).cancel_reason == "oco_manual_cancel"

    # 3) GTC, DAY, GTD expiry including cross-symbol clock advance
    ee = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00")),
        instruments=[presets["XAUUSD"], presets["EURUSD"]],
    )
    ee.process_bar(_bar("XAUUSD", t0, "2000", "2000", "2000", "2000"))
    ee.process_bar(_bar("EURUSD", t0, "1.10000", "1.10000", "1.10000", "1.10000"))

    bad_gtd = ee.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1990.00",
        time_in_force=TimeInForce.GTD,
        expire_time=t0,
    )
    assert bad_gtd.status == OrderStatus.REJECTED

    o_gtc = ee.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1980.00",
        time_in_force=TimeInForce.GTC,
    )
    o_day = ee.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1995.00",
        time_in_force=TimeInForce.DAY,
    )
    o_gtd = ee.place_order(
        symbol="EURUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1.09500",
        time_in_force=TimeInForce.GTD,
        expire_time=datetime(2025, 1, 6, 18, 0, tzinfo=UTC),
    )

    # At 18:00 UTC bar on XAUUSD, EURUSD GTD expires cleanly BEFORE fills
    ee.process_bar(
        _bar("XAUUSD", datetime(2025, 1, 6, 18, 0, tzinfo=UTC), "2000", "2000", "1998", "2000")
    )
    assert _ord(ee, o_gtd.id).status == OrderStatus.EXPIRED
    assert _ord(ee, o_day.id).status == OrderStatus.PENDING

    # At 22:00 UTC (NY 17:00), DAY expires BEFORE evaluating bar low=1990 (must NOT fill at 1995!)
    ee.process_bar(
        _bar("XAUUSD", datetime(2025, 1, 6, 22, 0, tzinfo=UTC), "2000", "2000", "1990", "2000")
    )
    assert _ord(ee, o_day.id).status == OrderStatus.EXPIRED
    assert _ord(ee, o_gtc.id).status == OrderStatus.PENDING
    assert len(ee.get_open_positions()) == 0
    assert len([ev for ev in ee.get_events() if ev.type == EventType.ORDER_EXPIRED]) == 2


def test_step3_full_serialization_mid_run_equivalence() -> None:
    """Mid-run to_dict/from_dict preserves challenge, risk, OCO, trailing, BE, & expiry."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("10000.00"),
        risk=RiskConfig(
            max_total_drawdown=Decimal("600.00"),
            drawdown_mode=DrawdownMode.TRAILING,
        ),
        challenge=ChallengeConfig(
            profit_target=Decimal("800.00"),
            min_trading_days=2,
            consistency_hook=MaxSingleDayProfitShareHook(Decimal("70")),
            daily_anchor=DailyCandleAnchor(tz="UTC", time="00:00"),
        ),
        default_trailing_stop=TrailingStopConfig(distance=Decimal("4.00")),
        default_break_even=BreakEvenRule(trigger=Decimal("3.00"), offset=Decimal("0.50")),
    )
    orig = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    d1 = datetime(2025, 1, 6, 10, 0, tzinfo=UTC)
    orig.process_bar(_bar("XAUUSD", d1, "2000", "2000", "2000", "2000"))
    orig.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    orig.process_bar(_bar("XAUUSD", d1 + timedelta(hours=1), "2000", "2005", "2000", "2004"))
    orig.close_all()  # +400 on day 1, BE & trailing also tested

    # Add OCO + GTD pending before saving mid-run
    orig.place_oco_orders(
        [
            {
                "symbol": "XAUUSD",
                "side": OrderSide.BUY,
                "order_type": OrderType.STOP,
                "volume": "1.00",
                "price": "2006.00",
                "time_in_force": TimeInForce.DAY,
            },
            {
                "symbol": "XAUUSD",
                "side": OrderSide.SELL,
                "order_type": OrderType.STOP,
                "volume": "1.00",
                "price": "1996.00",
                "time_in_force": TimeInForce.GTD,
                "expire_time": datetime(2025, 1, 8, 12, 0, tzinfo=UTC),
            },
        ]
    )

    saved = orig.to_dict()
    restored = TradingEngineCore.from_dict(saved)

    d2 = datetime(2025, 1, 7, 10, 0, tzinfo=UTC)
    bars = [
        _bar("XAUUSD", d2, "2000", "2000", "1995", "1995"),  # GTD SELL@1996 fills (DAY expired!)
        _bar("XAUUSD", d2 + timedelta(minutes=1), "1995", "1995", "1990", "1991"),  # Challenge PASS
    ]
    for b in bars:
        assert orig.process_bar(b) == restored.process_bar(b)

    assert orig.to_dict() == restored.to_dict()
    assert orig.get_account_state().challenge_status == ChallengeStatus.PASSED
