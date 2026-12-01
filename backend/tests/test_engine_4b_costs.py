"""Step 1 tests for Phase 4B: Spread models, Commission, Slippage, and Margin Price Basis."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.engine import (
    AccountConfig,
    CloseReason,
    CommissionMode,
    DataSpread,
    EngineBar,
    EventType,
    FixedPerLotCommission,
    FixedSlippage,
    FixedSpread,
    InstrumentSpec,
    MarginPriceBasis,
    OrderSide,
    OrderStatus,
    OrderType,
    PercentNotionalCommission,
    PositionStatus,
    RangeProportionalSlippage,
    RoundTurnTiming,
    SessionSpread,
    SessionSpreadWindow,
    SpreadUnit,
    TradingEngineCore,
)
from app.engine.pricing import calculate_raw_pnl_quote
from app.instruments import Instrument, load_instrument_presets


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


def test_spot_check_printed_reference_values() -> None:
    presets = _preset_map()
    xau_spec = InstrumentSpec.from_instrument(presets["XAUUSD"])
    eur_spec = InstrumentSpec.from_instrument(presets["EURUSD"])

    xau_pnl = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("2000.00"),
        exit_price=Decimal("2001.00"),
        volume=Decimal("1.00"),
        contract_size=xau_spec.contract_size,
    ).quantize(Decimal("0.01"))
    eur_pnl = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("1.10000"),
        exit_price=Decimal("1.10100"),
        volume=Decimal("1.00"),
        contract_size=eur_spec.contract_size,
    ).quantize(Decimal("0.01"))

    assert xau_pnl == Decimal("100.00")
    assert eur_pnl == Decimal("100.00")
    print(f"[SPOT-CHECK] 1 lot XAUUSD moving 1.00 = {xau_pnl} USD")
    print(f"[SPOT-CHECK] 1 lot EURUSD moving 10 pips = {eur_pnl} USD")


def test_fixed_spread_ask_trigger_and_cost_breakdown() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 6, 1, 10, 0, tzinfo=UTC)
    cfg = AccountConfig(
        starting_balance=Decimal("10000"),
        spread_model=FixedSpread.from_price("0.30"),
    )
    engine = TradingEngineCore(config=cfg, instruments=[presets["XAUUSD"]])

    # Chart/bar prices are BID (2000.00), so ask = 2000.30
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0,
            open=2000,
            high=2000,
            low=2000,
            close=2000,
        )
    )

    # BUY 1 lot enters at ask 2000.30; immediately valued at bid 2000.00 => -30.00 floating
    mkt_buy = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="1.00",
    )
    assert mkt_buy.filled_price == Decimal("2000.30")
    pos_b = engine.get_position(mkt_buy.position_id)  # type: ignore[arg-type]
    assert pos_b is not None
    assert pos_b.spread_cost == Decimal("30.00")
    assert pos_b.floating_pnl == Decimal("-30.00")

    # Closing BUY immediately at bid 2000.00 yields realized -30.00, gross 0.00, net -30.00
    engine.close_position(pos_b.id)
    closed_b = engine.get_position(pos_b.id)
    assert closed_b is not None
    assert closed_b.close_price == Decimal("2000.00")
    assert closed_b.realized_pnl == Decimal("-30.00")
    assert closed_b.gross_realized_pnl == Decimal("0.00")
    assert closed_b.net_realized_pnl == Decimal("-30.00")
    assert closed_b.spread_cost == Decimal("30.00")

    # Mirrored SELL: enters at bid 2000.00, SL = 2005.00 triggers on ASK series!
    mkt_sell = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.SELL,
        order_type=OrderType.MARKET,
        volume="1.00",
        sl="2005.00",
    )
    # Buy limit @ 1995.00 triggers ONLY when ask <= 1995.00 (i.e. bid <= 1994.70)!
    buy_lim = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="1.00",
        price="1995.00",
    )

    # Bar low_bid = 1994.80 => low_ask = 1995.10 (NOT filled at 1995.00!)
    # Bar high_bid = 2004.70 => high_ask = 2005.00 (SELL SL DOES trigger at 2005.00!)
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open="2000.00",
            high="2004.70",
            low="1994.80",
            close="2001.00",
        )
    )
    assert engine.get_order(buy_lim.id).status == OrderStatus.PENDING  # type: ignore[union-attr]
    sell_pos = engine.get_position(mkt_sell.position_id)  # type: ignore[arg-type]
    assert sell_pos is not None
    assert sell_pos.status == PositionStatus.CLOSED
    assert sell_pos.close_reason == CloseReason.SL
    assert sell_pos.close_price == Decimal("2005.00")

    # Next bar low_bid = 1994.70 => low_ask = 1995.00 => Buy limit fills at 1995.00!
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open="1999.00",
            high="1999.00",
            low="1994.70",
            close="1996.00",
        )
    )
    assert engine.get_order(buy_lim.id).status == OrderStatus.FILLED  # type: ignore[union-attr]

    # Spread unit helpers: 2 pips on EURUSD = 0.00020; 3 ticks on XAUUSD = 0.03
    eur_spec = InstrumentSpec.from_instrument(presets["EURUSD"])
    xau_spec = InstrumentSpec.from_instrument(presets["XAUUSD"])
    assert FixedSpread.from_pips(2).get_spread(eur_spec, Decimal("1.10000")) == Decimal("0.00020")
    assert FixedSpread.from_ticks(3).get_spread(xau_spec, Decimal("2000.00")) == Decimal("0.03")
    pts15 = FixedSpread.from_points(15).get_spread(eur_spec, Decimal("1.10000"))
    assert pts15 == Decimal("0.00015")


def test_session_spread_and_data_spread_models() -> None:
    presets = _preset_map()
    xau_spec = InstrumentSpec.from_instrument(presets["XAUUSD"])
    t_normal = datetime(2026, 6, 1, 14, 0, tzinfo=UTC)
    t_rollover = datetime(2026, 6, 1, 21, 30, tzinfo=UTC)
    t_midnight = datetime(2026, 6, 2, 0, 30, tzinfo=UTC)

    sess = SessionSpread(
        windows=[
            SessionSpreadWindow.create(start_utc="21:00", end_utc="01:00", amount="0.80"),
        ],
        default_amount="0.20",
    )
    assert sess.get_spread(xau_spec, Decimal("2000"), time_utc=t_normal) == Decimal("0.20")
    assert sess.get_spread(xau_spec, Decimal("2000"), time_utc=t_rollover) == Decimal("0.80")
    assert sess.get_spread(xau_spec, Decimal("2000"), time_utc=t_midnight) == Decimal("0.80")

    data_sp = DataSpread(fallback_amount="0.25", fallback_unit=SpreadUnit.PRICE)
    engine = TradingEngineCore(
        config=AccountConfig(starting_balance=Decimal("10000"), spread_model=data_sp),
        instruments=[presets["XAUUSD"]],
    )
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t_normal,
            open=2000,
            high=2000,
            low=2000,
            close=2000,
            spread="0.45",
        )
    )
    o1 = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert o1.filled_price == Decimal("2000.45")

    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t_normal + timedelta(minutes=1),
            open=2000,
            high=2000,
            low=2000,
            close=2000,
            spread=None,
        )
    )
    o2 = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert o2.filled_price == Decimal("2000.25")


def test_commission_models_partial_closes_and_currency_conversion() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 6, 1, 10, 0, tzinfo=UTC)

    # 1. Round-turn half-open-half-close ($7.00 RT in USD) with partial close split
    cfg_rt = AccountConfig(
        starting_balance=Decimal("10000"),
        commission_model=FixedPerLotCommission(
            amount=Decimal("7.00"),
            mode=CommissionMode.PER_LOT_ROUND_TURN,
            round_turn_timing=RoundTurnTiming.HALF_OPEN_HALF_CLOSE,
        ),
    )
    eng = TradingEngineCore(config=cfg_rt, instruments=[presets["XAUUSD"]])
    eng.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )
    ord_ = eng.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    pos = eng.get_position(ord_.position_id)  # type: ignore[arg-type]
    assert pos is not None and pos.commission == Decimal("3.50")
    assert eng.get_account_state().balance == Decimal("9996.50")

    eng.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=2000,
            high=2010,
            low=2000,
            close=2010,
        )
    )
    eng.close_position(pos.id, volume="0.40")
    pos_mid = eng.get_position(pos.id)
    assert pos_mid is not None and pos_mid.commission == Decimal("4.90")  # 3.50 + 0.4*3.50
    eng.close_position(pos.id)
    pos_end = eng.get_position(pos.id)
    assert pos_end is not None and pos_end.commission == Decimal("7.00")
    acct = eng.get_account_state()
    assert acct.commission_total == Decimal("7.00")
    assert acct.realized_pnl == Decimal("1000.00")
    assert acct.net_realized_pnl == Decimal("993.00")
    assert acct.balance == Decimal("10993.00")

    # 2. All-at-close RT + EUR fee currency converted to USD + Percent of Notional
    cfg_conv = AccountConfig(
        starting_balance=Decimal("10000"),
        currency="USD",
        conversion_rates={"EUR/USD": "1.10"},
        commission_model=FixedPerLotCommission(
            amount=Decimal("10.00"),
            mode=CommissionMode.PER_LOT_ROUND_TURN,
            round_turn_timing=RoundTurnTiming.ALL_AT_CLOSE,
            currency="EUR",
        ),
    )
    eng2 = TradingEngineCore(config=cfg_conv, instruments=[presets["XAUUSD"]])
    eng2.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )
    o2 = eng2.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert eng2.get_account_state().balance == Decimal("10000.00")
    eng2.close_position(o2.position_id)  # type: ignore[arg-type]
    # 10 EUR * 1.10 = 11.00 USD deducted on close
    assert eng2.get_account_state().commission_total == Decimal("11.00")
    assert eng2.get_account_state().balance == Decimal("9989.00")

    # 3. Percent of notional (0.01% = 1 bps per side)
    cfg_pct = AccountConfig(
        starting_balance=Decimal("10000"),
        commission_model=PercentNotionalCommission(percent=Decimal("0.01"), per_side=True),
    )
    eng3 = TradingEngineCore(config=cfg_pct, instruments=[presets["XAUUSD"]])
    eng3.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )
    o3 = eng3.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert o3.position_id is not None
    # 1.00 * 100 * 2000 = 200,000 * 0.01% = 20.00 USD per side
    assert eng3.get_position(o3.position_id).commission == Decimal("20.00")  # type: ignore[union-attr]
    eng3.close_position(o3.position_id)
    assert eng3.get_account_state().commission_total == Decimal("40.00")
    comm_events = [e for e in eng3.get_events() if e.type == EventType.COMMISSION_CHARGED]
    assert len(comm_events) == 2


def test_slippage_models_and_margin_price_basis_roundtrip() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)

    # FixedSlippage: market/stop/stop_limit/SL get adverse slippage; limit/TP NEVER slip
    cfg = AccountConfig(
        starting_balance=Decimal("20000"),
        slippage_model=FixedSlippage(amount=Decimal("0.20"), unit=SpreadUnit.PRICE),
        margin_price_basis=MarginPriceBasis.OPEN_PRICE,
    )
    eng = TradingEngineCore(config=cfg, instruments=[presets["XAUUSD"]])
    eng.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2002, low=1998, close=2000)
    )

    mkt = eng.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00", sl="1990"
    )
    assert mkt.filled_price == Decimal("2000.20")
    assert mkt.slippage == Decimal("0.20")
    assert mkt.slippage_cost == Decimal("20.00")

    buy_lim = eng.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="1.00",
        price="1995.00",
        tp="2010.00",
    )
    buy_stop = eng.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP,
        volume="1.00",
        price="2005.00",
    )
    buy_sl = eng.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP_LIMIT,
        volume="1.00",
        stop_price="2005.00",
        limit_price="2006.00",
    )

    # Bar triggers limit (exact 1995.00), stop (2005.20), stop_limit (2005.20), and SL exits?
    # Keep low=1994 so mkt SL=1990 stays open, check OPEN_PRICE margin frozen across move!
    eng.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open="2000.00",
            high="2006.00",
            low="1994.00",
            close="2006.00",
        )
    )
    assert eng.get_order(buy_lim.id).filled_price == Decimal("1995.00")  # type: ignore[union-attr]
    assert eng.get_order(buy_lim.id).slippage == Decimal("0.00")  # type: ignore[union-attr]
    assert eng.get_order(buy_stop.id).filled_price == Decimal("2005.20")  # type: ignore[union-attr]
    assert eng.get_order(buy_sl.id).filled_price == Decimal("2005.20")  # type: ignore[union-attr]

    # OPEN_PRICE basis freezes margin at open_price even as close rises to 2006
    p_mkt = eng.get_position(mkt.position_id)  # type: ignore[arg-type]
    assert p_mkt is not None and p_mkt.margin == Decimal("2000.20")

    # Partial close 0.40 scales OPEN_PRICE margin proportionally (0.60 * 2000.20 = 1200.12)
    eng.close_position(p_mkt.id, volume="0.40")
    assert eng.get_position(p_mkt.id).margin == Decimal("1200.12")  # type: ignore[union-attr]

    # Hit TP on buy_lim at 2010.00 (no TP slippage!) while hitting SL on remaining mkt at 1990
    eng.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open="2006.00",
            high="2012.00",
            low="1988.00",
            close="2011.00",
        )
    )
    lim_pos = eng.get_position(eng.get_order(buy_lim.id).position_id)  # type: ignore[arg-type, union-attr]
    assert lim_pos is not None and lim_pos.close_price == Decimal("2010.00")
    assert lim_pos.slippage_cost == Decimal("0.00")

    sl_pos = eng.get_position(p_mkt.id)
    assert sl_pos is not None and sl_pos.close_price == Decimal("1989.80")
    assert sl_pos.close_reason == CloseReason.SL

    # RangeProportionalSlippage deterministic cap
    range_slip = RangeProportionalSlippage(fraction=Decimal("0.10"), max_amount=Decimal("0.25"))
    xau_spec = InstrumentSpec.from_instrument(presets["XAUUSD"])
    assert range_slip.get_slippage(spec=xau_spec, bar_range=Decimal("1.00")) == Decimal("0.10")
    assert range_slip.get_slippage(spec=xau_spec, bar_range=Decimal("10.00")) == Decimal("0.25")

    # Full serialization roundtrip preserves FixedSpread, FixedSlippage, Commission, OPEN_PRICE
    restored = TradingEngineCore.from_dict(eng.to_dict())
    assert restored.to_dict() == eng.to_dict()
