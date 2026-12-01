"""Phase 4B tests: overnight swap rollovers, margin call hysteresis, and stop-out liquidation."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.core.anchors import DailyCandleAnchor
from app.engine import (
    AccountConfig,
    CloseReason,
    EngineBar,
    EngineErrorCode,
    EventType,
    FixedSlippage,
    FixedSpread,
    IntrabarPolicy,
    MarginCallConfig,
    MarginPriceBasis,
    Order,
    OrderSide,
    OrderStatus,
    OrderType,
    Position,
    PositionStatus,
    SpreadUnit,
    StopOutConfig,
    StopOutOrder,
    SwapConfig,
    SwapRate,
    SwapUnit,
    TradingEngineCore,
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


def _bar(
    symbol: str,
    t: datetime,
    o_px: str,
    h_px: str,
    l_px: str,
    c_px: str,
) -> EngineBar:
    return EngineBar.create(
        symbol=symbol,
        time_utc=t,
        open=o_px,
        high=h_px,
        low=l_px,
        close=c_px,
    )


def test_swap_single_night_before_rollover_and_units() -> None:
    """Before rollover pays 0 swap; holding across NY 17:00 rollover charges swap."""
    presets = _preset_map()
    swap_cfg = SwapConfig(
        enabled=True,
        anchor=DailyCandleAnchor(tz="America/New_York", time="17:00"),
        per_symbol={
            "XAUUSD": SwapRate(
                long_rate=Decimal("-12.50"),
                short_rate=Decimal("4.25"),
                unit=SwapUnit.MONEY_PER_LOT,
            ),
            "EURUSD": SwapRate(
                long_rate=Decimal("-1.5"),  # -1.5 pips per night => -15.00 USD per lot
                short_rate=Decimal("0.5"),
                unit=SwapUnit.PIPS,
            ),
        },
    )
    cfg = AccountConfig(
        starting_balance=Decimal("10000.00"),
        leverage=100,
        swap_config=swap_cfg,
    )
    engine = TradingEngineCore(cfg, instruments=[presets["XAUUSD"], presets["EURUSD"]])

    # 2025-01-06 is Monday (EST = UTC-5 => NY 17:00 == 22:00 UTC)
    t0 = datetime(2025, 1, 6, 21, 50, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    engine.process_bar(_bar("EURUSD", t0, "1.10000", "1.10000", "1.10000", "1.10000"))

    o1 = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    o2 = engine.place_order(
        symbol="EURUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    p1_id = o1.position_id
    p2_id = o2.position_id
    assert p1_id is not None and p2_id is not None

    # Bar before 22:00 UTC -> zero swap.
    t1 = datetime(2025, 1, 6, 21, 59, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t1, "2000.00", "2000.00", "2000.00", "2000.00"))
    assert _pos(engine, p1_id).swap == Decimal("0.00")
    assert _pos(engine, p1_id).swap_days_charged == 0

    # Bar AT exact rollover 22:00 UTC -> 1 night charged on XAUUSD (-12.50) & EURUSD (-15.00).
    t2 = datetime(2025, 1, 6, 22, 0, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t2, "2000.00", "2000.00", "2000.00", "2000.00"))
    assert _pos(engine, p1_id).swap == Decimal("-12.50")
    assert _pos(engine, p1_id).swap_days_charged == 1
    assert _pos(engine, p2_id).swap == Decimal("-15.00")
    assert _pos(engine, p2_id).swap_days_charged == 1

    # Position opened AT 22:00 UTC does NOT get charged on its entry bar.
    o3 = engine.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="2.00"
    )
    assert o3.position_id is not None
    t3 = datetime(2025, 1, 6, 22, 1, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t3, "2000.00", "2000.00", "2000.00", "2000.00"))
    assert _pos(engine, o3.position_id).swap == Decimal("0.00")
    assert _pos(engine, o3.position_id).swap_days_charged == 0
    # Prior positions are not double-charged either.
    assert _pos(engine, p1_id).swap == Decimal("-12.50")

    snap = engine.get_account_state()
    assert snap.swap_total == Decimal("-27.50")
    assert snap.balance == Decimal("9972.50")
    assert snap.net_realized_pnl == Decimal("-27.50")
    swap_events = [e for e in engine.get_events() if e.type == EventType.SWAP_CHARGED]
    assert len(swap_events) == 2


def test_swap_wednesday_triple_weekends_and_crypto() -> None:
    """FX pays 1+1+3+1+1 = 7 nights M-F (skipping Sat/Sun); Crypto pays 1x every calendar day."""
    presets = _preset_map()
    swap_cfg = SwapConfig(
        enabled=True,
        anchor=DailyCandleAnchor(tz="America/New_York", time="17:00"),
        per_symbol={
            "XAUUSD": SwapRate(
                long_rate=Decimal("-10.00"),
                short_rate=Decimal("3.00"),
                unit=SwapUnit.MONEY_PER_LOT,
            ),
            "BTCUSD": SwapRate(
                long_rate=Decimal("-5.00"),
                short_rate=Decimal("-2.00"),
                unit=SwapUnit.MONEY_PER_LOT,
            ),
            # Unset symbol keeps zero swap
        },
        triple_swap_weekday=2,  # Wednesday
    )
    cfg = AccountConfig(starting_balance=Decimal("10000.00"), swap_config=swap_cfg)
    engine = TradingEngineCore(
        cfg, instruments=[presets["XAUUSD"], presets["BTCUSD"], presets["GBPUSD"]]
    )

    # Monday 2025-01-06 15:00 UTC (10:00 NY) -> Next Monday 2025-01-13 15:00 UTC
    t_mon = datetime(2025, 1, 6, 15, 0, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t_mon, "2000.00", "2000.00", "2000.00", "2000.00"))
    engine.process_bar(_bar("BTCUSD", t_mon, "90000.00", "90000.00", "90000.00", "90000.00"))
    engine.process_bar(_bar("GBPUSD", t_mon, "1.25000", "1.25000", "1.25000", "1.25000"))

    px = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    pb = engine.place_order(
        symbol="BTCUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    pg = engine.place_order(
        symbol="GBPUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert px.position_id and pb.position_id and pg.position_id

    # Check Wednesday triple swap specifically
    engine.process_bar(
        _bar(
            "XAUUSD",
            datetime(2025, 1, 8, 21, 59, tzinfo=UTC),
            "2000.00",
            "2000.00",
            "2000.00",
            "2000.00",
        )
    )
    assert _pos(engine, px.position_id).swap_days_charged == 2
    assert _pos(engine, pb.position_id).swap_days_charged == 2

    engine.process_bar(
        _bar(
            "XAUUSD",
            datetime(2025, 1, 8, 22, 0, tzinfo=UTC),
            "2000.00",
            "2000.00",
            "2000.00",
            "2000.00",
        )
    )
    # Wednesday rollover adds 3 for XAUUSD, 1 for BTCUSD
    assert _pos(engine, px.position_id).swap_days_charged == 5
    assert _pos(engine, pb.position_id).swap_days_charged == 3

    # Step through Friday 15:00 -> Monday 15:00 gap
    engine.process_bar(
        _bar(
            "XAUUSD",
            datetime(2025, 1, 10, 15, 0, tzinfo=UTC),
            "2000.00",
            "2000.00",
            "2000.00",
            "2000.00",
        )
    )
    assert _pos(engine, px.position_id).swap_days_charged == 6
    assert _pos(engine, pb.position_id).swap_days_charged == 4

    engine.process_bar(
        _bar(
            "XAUUSD",
            datetime(2025, 1, 13, 15, 0, tzinfo=UTC),
            "2000.00",
            "2000.00",
            "2000.00",
            "2000.00",
        )
    )
    # Fri->Mon adds Fri(1) + Sat(0) + Sun(0) = 1 for XAUUSD (total 7),
    # and Fri(1) + Sat(1) + Sun(1) = 3 for BTCUSD (total 7)
    assert _pos(engine, px.position_id).swap_days_charged == 7
    assert _pos(engine, px.position_id).swap == Decimal("-70.00")
    assert _pos(engine, pb.position_id).swap_days_charged == 7
    assert _pos(engine, pb.position_id).swap == Decimal("-35.00")
    assert _pos(engine, pg.position_id).swap == Decimal("0.00")
    assert engine.get_account_state().balance == Decimal("9895.00")


def test_swap_ny_dst_transition_1m_vs_1d_parity_and_conversion() -> None:
    """Rollover tracks NY DST (22 vs 21 UTC), 1m vs 1D parity, and FX conversion."""
    presets = _preset_map()
    swap_cfg = SwapConfig(
        enabled=True,
        anchor=DailyCandleAnchor(tz="America/New_York", time="17:00"),
        per_symbol={
            "XAUUSD": SwapRate(
                long_rate=Decimal("-10.00"),
                short_rate=Decimal("4.00"),
                unit=SwapUnit.MONEY_PER_LOT,
                currency="EUR",
            )
        },
    )
    cfg = AccountConfig(
        starting_balance=Decimal("10000.00"),
        currency="USD",
        conversion_rates={"EURUSD": "1.10"},
        swap_config=swap_cfg,
    )

    bad_engine = TradingEngineCore(
        AccountConfig(starting_balance=Decimal("10000.00"), currency="USD", swap_config=swap_cfg),
        instruments=[presets["XAUUSD"]],
    )
    bad_engine.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 7, 15, 0, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )
    rej = bad_engine.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="1.00"
    )
    assert rej.status == OrderStatus.REJECTED
    assert rej.reject_code == EngineErrorCode.MISSING_CONVERSION_RATE

    # Stepping across US DST Sunday 2025-03-09 (Fri is EST 22:00, Mon is EDT 21:00)
    eng_1m = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    eng_1d = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])

    t_fri = datetime(2025, 3, 7, 15, 0, tzinfo=UTC)
    eng_1m.process_bar(_bar("XAUUSD", t_fri, "2000", "2000", "2000", "2000"))
    eng_1d.process_bar(_bar("XAUUSD", t_fri, "2000", "2000", "2000", "2000"))

    p1m = eng_1m.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="1.00"
    ).position_id
    p1d = eng_1d.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="1.00"
    ).position_id
    assert p1m and p1d

    eng_1m.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 7, 21, 59, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )
    assert _pos(eng_1m, p1m).swap_days_charged == 0
    eng_1m.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 7, 22, 0, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )
    assert _pos(eng_1m, p1m).swap_days_charged == 1

    # Monday 2025-03-10: EDT active => rollover at 21:00 UTC
    eng_1m.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 10, 20, 59, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )
    assert _pos(eng_1m, p1m).swap_days_charged == 1
    eng_1m.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 10, 21, 0, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )
    assert _pos(eng_1m, p1m).swap_days_charged == 2

    eng_1m.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 11, 15, 0, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )
    eng_1d.process_bar(
        _bar("XAUUSD", datetime(2025, 3, 11, 15, 0, tzinfo=UTC), "2000", "2000", "2000", "2000")
    )

    assert _pos(eng_1m, p1m).swap_days_charged == _pos(eng_1d, p1d).swap_days_charged == 2
    assert _pos(eng_1m, p1m).swap == Decimal("8.80")
    assert _pos(eng_1d, p1d).swap == Decimal("8.80")
    assert eng_1m.get_account_state().balance == Decimal("10008.80")


def test_margin_call_hysteresis_rearm_and_manual_recovery() -> None:
    """Margin call fires once <= level, stays quiet while low, re-arms strictly > level."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("2500.00"),
        leverage=100,
        margin_call=MarginCallConfig.from_percent(100, enabled=True),
    )
    engine = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    order = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert order.position_id is not None

    # Bar 1: drop below 100% margin level -> MARGIN_CALL #1
    engine.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "1994.00", "1995.00", "1994.00", "1994.00")
    )
    mc_events = [e for e in engine.get_events() if e.type == EventType.MARGIN_CALL]
    assert len(mc_events) == 1
    assert engine.get_account_state().margin_call_active is True

    # Bar 2: stay below 100% -> must NOT emit duplicate MARGIN_CALL
    engine.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=2), "1994.00", "1994.00", "1990.00", "1992.00")
    )
    assert len([e for e in engine.get_events() if e.type == EventType.MARGIN_CALL]) == 1
    assert engine.get_account_state().margin_call_active is True

    # Bar 3: recover above 100% -> re-arms!
    engine.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=3), "1992.00", "2001.00", "1992.00", "2000.00")
    )
    assert engine.get_account_state().margin_call_active is False

    # Bar 4: drop below 100% again -> emits MARGIN_CALL #2!
    engine.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=4), "2000.00", "2000.00", "1990.00", "1992.00")
    )
    assert len([e for e in engine.get_events() if e.type == EventType.MARGIN_CALL]) == 2
    assert engine.get_account_state().margin_call_active is True

    # Closing position clears active flag cleanly
    engine.close_position(order.position_id)
    assert engine.get_account_state().margin_call_active is False


def test_stop_out_single_exact_boundary_spike_recovery_and_gap() -> None:
    """Stop-out triggers at exact <= level, catches intrabar spikes, and handles gaps."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("2200.00"),
        leverage=100,
        margin_price_basis=MarginPriceBasis.OPEN_PRICE,
        stop_out=StopOutConfig.from_percent(50, enabled=True, cancel_pending_orders=True),
    )
    engine = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)
    engine.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    pos_ord = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    pending = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="1950.00",
    )
    assert pos_ord.position_id is not None
    assert pending.status == OrderStatus.PENDING

    # Exact 50.00% on spike low=1988.00 (equity=1000 / margin=2000), despite close recovery
    engine.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "2000.00", "2006.00", "1988.00", "2005.00")
    )
    closed = _pos(engine, pos_ord.position_id)
    assert closed.status == PositionStatus.CLOSED
    assert closed.close_reason == CloseReason.STOP_OUT
    assert closed.close_price == Decimal("1988.00")
    assert closed.intrabar is True
    assert _ord(engine, pending.id).status == OrderStatus.CANCELLED
    so_events = [e for e in engine.get_events() if e.type == EventType.STOP_OUT]
    assert len(so_events) == 1

    # Gap-open liquidation with adverse slippage
    cfg_gap = AccountConfig(
        starting_balance=Decimal("2200.00"),
        leverage=100,
        slippage_model=FixedSlippage(amount=Decimal("0.50"), unit=SpreadUnit.PRICE),
        stop_out=StopOutConfig.from_percent(50, enabled=True),
    )
    eng_gap = TradingEngineCore(cfg_gap, instruments=[presets["XAUUSD"]])
    eng_gap.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    p_gap = eng_gap.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    ).position_id
    assert p_gap is not None
    eng_gap.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "1985.00", "1986.00", "1985.00", "1986.00")
    )
    pos_gap = _pos(eng_gap, p_gap)
    assert pos_gap.status == PositionStatus.CLOSED
    assert pos_gap.close_reason == CloseReason.STOP_OUT
    assert pos_gap.gap_fill is True
    assert pos_gap.close_price == Decimal("1984.50")


def test_stop_out_multi_position_order_hedged_and_ohlc_entry_guard() -> None:
    """Test stop-out ordering rules, hedged intrabar marking, and OHLC entry guard."""
    presets = _preset_map()
    cfg1 = AccountConfig(
        starting_balance=Decimal("2500.00"),
        leverage=100,
        stop_out=StopOutConfig.from_percent(
            50, enabled=True, order=StopOutOrder.LARGEST_LOSS_FIRST
        ),
    )
    e1 = TradingEngineCore(cfg1, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)
    e1.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    p_loser = e1.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    ).position_id
    e1.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "2010.00", "2010.00", "2010.00", "2010.00")
    )
    p_smaller = e1.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.20"
    ).position_id
    assert p_loser and p_smaller

    e1.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=2), "1995.00", "1995.00", "1981.00", "1990.00")
    )
    assert _pos(e1, p_loser).status == PositionStatus.CLOSED
    assert _pos(e1, p_loser).close_reason == CloseReason.STOP_OUT
    assert _pos(e1, p_smaller).status == PositionStatus.OPEN

    # Case 2: MOST_RECENT_FIRST stops newest position first
    cfg2 = AccountConfig(
        starting_balance=Decimal("2500.00"),
        leverage=100,
        stop_out=StopOutConfig.from_percent(
            50, enabled=True, order=StopOutOrder.MOST_RECENT_FIRST
        ),
    )
    e2 = TradingEngineCore(cfg2, instruments=[presets["XAUUSD"]])
    e2.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    p_old = e2.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.60"
    ).position_id
    e2.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "2000.00", "2000.00", "2000.00", "2000.00")
    )
    p_new = e2.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.50"
    ).position_id
    assert p_old and p_new
    e2.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=2), "2000.00", "2000.00", "1985.00", "1985.00")
    )
    assert _pos(e2, p_new).status == PositionStatus.CLOSED
    assert _pos(e2, p_old).status == PositionStatus.OPEN

    # Case 3: Hedged symmetric pair does not suffer phantom double-extreme loss
    cfg_hedged = AccountConfig(
        starting_balance=Decimal("4500.00"),
        leverage=100,
        spread_model=FixedSpread.from_price("0.10"),
        stop_out=StopOutConfig.from_percent(50, enabled=True),
    )
    eh = TradingEngineCore(cfg_hedged, instruments=[presets["XAUUSD"]])
    eh.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    eh.place_order(symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00")
    eh.place_order(symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="1.00")
    eh.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "2000.00", "2100.00", "1900.00", "2000.00")
    )
    assert len(eh.get_open_positions()) == 2

    # Case 4: OHLC_PATH ascending Buy Stop skips prior pre-entry low (survives),
    # whereas Buy Limit filled BEFORE reaching 1950 DOES stop out on 1950!
    cfg_ohlc = AccountConfig(
        starting_balance=Decimal("2500.00"),
        leverage=100,
        intrabar_policy=IntrabarPolicy.OHLC_PATH,
        stop_out=StopOutConfig.from_percent(50, enabled=True),
    )
    eo = TradingEngineCore(cfg_ohlc, instruments=[presets["XAUUSD"]])
    eo.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    o_stop = eo.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP,
        volume="1.00",
        price="2010.00",
    )
    assert o_stop.status == OrderStatus.PENDING
    eo.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "2000.00", "2020.00", "1950.00", "2015.00")
    )
    assert len(eo.get_open_positions()) == 1

    el = TradingEngineCore(cfg_ohlc, instruments=[presets["XAUUSD"]])
    el.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    o_lim = el.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="1.00",
        price="1995.00",
    )
    assert o_lim.status == OrderStatus.PENDING
    el.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "2000.00", "2020.00", "1950.00", "2015.00")
    )
    assert len(el.get_open_positions()) == 0
    assert el.get_closed_positions()[0].close_reason == CloseReason.STOP_OUT


def test_swap_and_margin_safety_serialization_roundtrip() -> None:
    """Serialized state mid-run preserves swap schedules and active margin-call hysteresis."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("2500.00"),
        leverage=100,
        swap_config=SwapConfig(
            enabled=True,
            per_symbol={
                "XAUUSD": SwapRate(long_rate=Decimal("-10.00"), short_rate=Decimal("2.00"))
            },
        ),
        margin_call=MarginCallConfig.from_percent(100, enabled=True),
        stop_out=StopOutConfig.from_percent(50, enabled=True),
    )
    orig = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 1, 6, 21, 55, tzinfo=UTC)
    orig.process_bar(_bar("XAUUSD", t0, "2000.00", "2000.00", "2000.00", "2000.00"))
    orig.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    orig.process_bar(
        _bar("XAUUSD", t0 + timedelta(minutes=1), "1994.00", "1994.00", "1994.00", "1994.00")
    )

    saved = orig.to_dict()
    restored = TradingEngineCore.from_dict(saved)

    b_roll = _bar(
        "XAUUSD",
        datetime(2025, 1, 6, 22, 0, tzinfo=UTC),
        "1994.00",
        "1994.00",
        "1993.00",
        "1993.00",
    )
    b_rec = _bar(
        "XAUUSD",
        datetime(2025, 1, 6, 22, 5, tzinfo=UTC),
        "1993.00",
        "2001.00",
        "1993.00",
        "2000.00",
    )
    assert orig.process_bar(b_roll) == restored.process_bar(b_roll)
    assert orig.process_bar(b_rec) == restored.process_bar(b_rec)
    assert orig.to_dict() == restored.to_dict()
