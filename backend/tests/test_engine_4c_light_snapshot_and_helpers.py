"""Phase 4C tests for constant-size light snapshots, risk-calc, and order preview helpers."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from app.engine import (
    AccountConfig,
    AccountMode,
    BreakEvenRule,
    CommissionMode,
    DistanceUnit,
    DrawdownMode,
    EngineBar,
    EngineError,
    EngineErrorCode,
    FixedPerLotCommission,
    FixedSlippage,
    FixedSpread,
    LightEngineSnapshot,
    MarginCallConfig,
    OrderSide,
    OrderStatus,
    OrderType,
    RiskConfig,
    RoundTurnTiming,
    SpreadUnit,
    StopOutConfig,
    SwapConfig,
    SwapRate,
    TimeInForce,
    TradingEngineCore,
    TrailingStopConfig,
)
from app.instruments import Instrument, load_instrument_presets


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


def test_light_snapshot_size_stays_constant_as_history_grows() -> None:
    """snapshot_light() remains O(active state) even as events and closed trades reach 10,000+."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("50000.00"),
        equity_sample_interval_seconds=60,
        spread_model=FixedSpread.from_price("0.20"),
    )
    engine = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])

    t0 = datetime(2025, 1, 2, 0, 0, tzinfo=UTC)
    early_open_bytes: int | None = None
    early_flat_bytes: int | None = None
    late_open_bytes: int | None = None

    for i in range(12_000):
        bar = EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=i),
            open="2000.00",
            high="2001.00",
            low="1999.00",
            close="2000.50",
        )
        engine.process_bar(bar)
        if i % 30 == 5:
            ord_res = engine.place_order(
                symbol="XAUUSD",
                side=OrderSide.BUY,
                order_type=OrderType.MARKET,
                volume="0.05",
            )
            assert ord_res.status == OrderStatus.FILLED
        elif i % 30 == 20:
            engine.close_all()

        if i == 100:
            early_open_bytes = len(json.dumps(engine.snapshot_light().to_dict()))
        elif i == 120:
            early_flat_bytes = len(json.dumps(engine.snapshot_light().to_dict()))
        elif i == 11_980:
            late_open_bytes = len(json.dumps(engine.snapshot_light().to_dict()))

    late_flat_snap = engine.snapshot_light()
    late_flat_bytes = len(json.dumps(late_flat_snap.to_dict()))
    full_bytes = len(json.dumps(engine.to_dict()))

    assert early_open_bytes is not None
    assert early_flat_bytes is not None
    assert late_open_bytes is not None
    assert len(engine.get_events()) > 12_000
    assert len(engine.get_closed_positions()) == 400
    assert early_open_bytes < 3_000
    assert late_open_bytes < 3_000
    assert early_flat_bytes < 2_500
    assert late_flat_bytes < 2_500
    # Scalar digit lengths add at most ~30 bytes across 12,000+ events vs > 2 MB full dict.
    assert abs(late_open_bytes - early_open_bytes) < 50
    assert abs(late_flat_bytes - early_flat_bytes) < 50
    assert full_bytes > late_flat_bytes * 100


def test_restore_light_rewinds_identical_to_fresh_replay_oco_modify_partial() -> None:
    """restore_light() undoes partial closes, OCO triggers, swaps, trailing/BE & equity pts."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("20000.00"),
        leverage=100,
        mode=AccountMode.HEDGING,
        spread_model=FixedSpread.from_price("0.20"),
        commission_model=FixedPerLotCommission(
            amount=Decimal("6.00"),
            mode=CommissionMode.PER_LOT_ROUND_TURN,
            round_turn_timing=RoundTurnTiming.HALF_OPEN_HALF_CLOSE,
        ),
        slippage_model=FixedSlippage(amount=Decimal("0.05"), unit=SpreadUnit.PRICE),
        swap_config=SwapConfig(
            enabled=True,
            per_symbol={
                "XAUUSD": SwapRate(long_rate=Decimal("-4.00"), short_rate=Decimal("1.50"))
            },
        ),
        margin_call=MarginCallConfig.from_percent(120, enabled=True),
        stop_out=StopOutConfig.from_percent(50, enabled=True),
        risk=RiskConfig(
            max_total_drawdown=Decimal("15000.00"),
            drawdown_mode=DrawdownMode.TRAILING,
        ),
        default_break_even=BreakEvenRule(trigger=Decimal("3.00"), offset=Decimal("0.20")),
        default_trailing_stop=TrailingStopConfig(
            distance=Decimal("2.50"),
            activation=Decimal("4.00"),
        ),
        equity_sample_interval_seconds=3600,
    )

    eng = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    ref = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 2, 3, 21, 0, tzinfo=UTC)

    def feed_both(idx: int, o: str, h: str, lo: str, c: str) -> None:
        bar = EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=idx * 15),
            open=o,
            high=h,
            low=lo,
            close=c,
        )
        eng.process_bar(bar)
        if idx <= 3:
            ref.process_bar(bar)

    feed_both(0, "2000.00", "2001.00", "1999.50", "2000.00")
    # Place open market position + two OCO pending orders before checkpoint at bar 2.
    pos_ord_a = eng.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="0.50",
        sl="1990.00",
    )
    pos_ord_r = ref.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="0.50",
        sl="1990.00",
    )
    assert pos_ord_a.position_id is not None and pos_ord_r.position_id is not None

    oco_1a = eng.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.20",
        price="1996.00",
    )
    oco_2a = eng.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP,
        volume="0.20",
        price="2008.00",
        time_in_force=TimeInForce.GTD,
        expire_time=t0 + timedelta(hours=3),
    )
    eng.link_orders([oco_1a.id, oco_2a.id])

    oco_1r = ref.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.20",
        price="1996.00",
    )
    oco_2r = ref.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP,
        volume="0.20",
        price="2008.00",
        time_in_force=TimeInForce.GTD,
        expire_time=t0 + timedelta(hours=3),
    )
    ref.link_orders([oco_1r.id, oco_2r.id])

    feed_both(1, "2000.00", "2002.00", "1999.00", "2001.50")
    feed_both(2, "2001.50", "2002.50", "2000.00", "2002.00")
    # Partial close at bar 2 before taking light snapshot.
    eng.close_position(pos_ord_a.position_id, volume="0.20")
    ref.close_position(pos_ord_r.position_id, volume="0.20")

    feed_both(3, "2002.00", "2003.00", "2001.00", "2002.50")
    snap_at_3 = eng.snapshot_light()
    # Also verify snapshot serialization roundtrip before restore.
    snap_roundtrip = LightEngineSnapshot.from_dict(
        json.loads(json.dumps(snap_at_3.to_dict()))
    )
    expected_state_at_3 = ref.to_dict()

    # Future: crosses swap rollover, triggers BE+trailing, fills OCO & cancels sibling!
    feed_both(4, "2002.50", "2010.00", "2002.00", "2009.00")
    feed_both(5, "2009.00", "2009.50", "1985.00", "1988.00")
    assert eng.to_dict() != expected_state_at_3

    # Rewind using roundtripped light snapshot (even across save/restore JSON boundary).
    eng.restore_light(snap_roundtrip)
    assert eng.to_dict() == expected_state_at_3

    # Take an alternate branch after rewind and ensure causal equivalence.
    alt_ord_a = eng.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.10"
    )
    alt_ord_r = ref.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.10"
    )
    assert alt_ord_a.status == alt_ord_r.status == OrderStatus.FILLED
    bar_alt = EngineBar.create(
        symbol="XAUUSD",
        time_utc=t0 + timedelta(minutes=4 * 15),
        open="2002.50",
        high="2006.00",
        low="1995.00",
        close="1995.50",
    )
    eng.process_bar(bar_alt)
    ref.process_bar(bar_alt)
    assert eng.to_dict() == ref.to_dict()

    # Restoring a future snapshot beyond truncated history raises SERIALIZATION_ERROR.
    with pytest.raises(EngineError) as exc_info:
        TradingEngineCore(cfg, instruments=[presets["XAUUSD"]]).restore_light(snap_at_3)
    assert exc_info.value.code == EngineErrorCode.SERIALIZATION_ERROR


def test_calculate_risk_size_units_fx_and_clamping() -> None:
    """Risk sizing floors to lot_step, converts quote->account FX, and reports clamping cleanly."""
    presets = _preset_map()
    cfg_usd = AccountConfig(starting_balance=Decimal("10000.00"), currency="USD")
    eng = TradingEngineCore(cfg_usd, instruments=[presets["XAUUSD"], presets["EURUSD"]])

    # XAUUSD: 1% of $10,000 = $100, SL = 2.00 price ($200 per 1.00 lot) => 0.50 lots.
    res = eng.calculate_risk_size(
        symbol="XAUUSD",
        risk_percent="1",
        risk_basis="balance",
        sl_distance="2.00",
        sl_unit=DistanceUnit.PRICE,
    )
    assert res.target_risk_amount == Decimal("100.00")
    assert res.suggested_volume == Decimal("0.50")
    assert res.actual_risk_amount == Decimal("100.00")
    assert res.pip_value_per_lot == Decimal("10.00")
    assert res.clamped is False
    assert res.clamp_note is None

    # Fixed $155 across 20 pips (2.00 price): raw=0.775 -> floored down to 0.77 -> risk $154.00.
    res_floor = eng.calculate_risk_size(
        symbol="XAUUSD",
        risk_amount="155.00",
        sl_distance="20",
        sl_unit=DistanceUnit.PIPS,
    )
    assert res_floor.raw_volume == Decimal("0.775000")
    assert res_floor.suggested_volume == Decimal("0.77")
    assert res_floor.actual_risk_amount == Decimal("154.00")
    assert res_floor.clamped is False

    # Clamp to lot_min (0.01) when risk budget is tiny ($1 -> 0.002 -> 0.00 -> 0.01).
    res_min = eng.calculate_risk_size(
        symbol="XAUUSD",
        risk_amount="1.00",
        entry_price="2000.00",
        sl_price="1995.00",
    )
    assert res_min.stepped_volume == Decimal("0.00")
    assert res_min.suggested_volume == Decimal("0.01")
    assert res_min.actual_risk_amount == Decimal("5.00")
    assert res_min.clamped is True
    assert res_min.clamp_note is not None and "lot_min" in res_min.clamp_note

    # Non-USD account conversion (EUR account with USDJPY quote JPY->EUR = 0.00625).
    # 1 pip on 1 lot USDJPY = 1,000 JPY * 0.00625 = 6.25 EUR; 10 pips (0.100) = 62.50 EUR/lot.
    # Risk 250 EUR => 250 / 62.50 = 4.00 lots!
    cfg_eur = AccountConfig(
        starting_balance=Decimal("25000.00"),
        currency="EUR",
        conversion_rates={"JPY/EUR": Decimal("0.00625"), "USD/EUR": Decimal("0.92")},
    )
    eng_fx = TradingEngineCore(cfg_eur, instruments=[presets["USDJPY"]])
    res_fx = eng_fx.calculate_risk_size(
        symbol="USDJPY",
        risk_percent="1",
        sl_distance="100",
        sl_unit=DistanceUnit.TICKS,
    )
    assert res_fx.sl_distance_price == Decimal("0.100")
    assert res_fx.pip_value_per_lot == Decimal("6.25")
    assert res_fx.suggested_volume == Decimal("4.00")
    assert res_fx.actual_risk_amount == Decimal("250.00")

    # Clamp to lot_max (100.00) when risk budget is huge.
    res_max = eng.calculate_risk_size(
        symbol="XAUUSD",
        risk_amount="50000.00",
        sl_distance="0.50",
        sl_unit=DistanceUnit.PRICE,
    )
    assert res_max.suggested_volume == Decimal("100.00")
    assert res_max.clamped is True
    assert res_max.clamp_note is not None and "lot_max" in res_max.clamp_note


def test_preview_order_and_modify_zero_side_effects_and_netting() -> None:
    """preview_order & preview_position_modify compute costs/margin/RR with zero mutation."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("5000.00"),
        leverage=100,
        mode=AccountMode.HEDGING,
        spread_model=FixedSpread.from_price("0.50"),
        commission_model=FixedPerLotCommission(amount=Decimal("4.00")),
    )
    eng = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    t0 = datetime(2025, 1, 6, 10, 0, tzinfo=UTC)
    eng.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0,
            open="2000.00",
            high="2002.00",
            low="1999.00",
            close="2000.00",
        )
    )
    before_dict = eng.to_dict()

    # BUY MARKET: ask=2000.50, bid=2000.00; SL=1990.50 (-10.00), TP=2020.50 (+20.00) -> R:R 2.00.
    prev = eng.preview_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="1.00",
        sl="1990.50",
        tp="2020.50",
    )
    assert prev.valid is True
    assert prev.entry_price == Decimal("2000.50")
    assert prev.required_margin == Decimal("2000.50")
    assert prev.estimated_open_commission == Decimal("4.00")
    assert prev.estimated_spread_cost == Decimal("50.00")
    assert prev.free_margin_after == Decimal("5000.00") - Decimal("2000.50") - Decimal("4.00")
    assert prev.margin_level_after == Decimal("2.4974")  # (5000 - 4) / 2000.50
    assert prev.pnl_at_sl == Decimal("-1000.00")
    assert prev.pnl_at_tp == Decimal("2000.00")
    assert prev.risk_reward_ratio == Decimal("2.00")
    assert prev.pip_value == Decimal("10.00")
    assert prev.sl_pips == Decimal("100.00")
    assert prev.tp_pips == Decimal("200.00")

    # Excessive lot size fails with INSUFFICIENT_MARGIN yet preserves zero state mutation.
    bad_margin = eng.preview_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="10.00",
    )
    assert bad_margin.valid is False
    assert bad_margin.rejection_code == EngineErrorCode.INSUFFICIENT_MARGIN
    assert bad_margin.required_margin == Decimal("20005.00")

    # Invalid BUY SL above bid rejected cleanly with zero mutation.
    bad_sl = eng.preview_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="0.50",
        sl="2001.00",
    )
    assert bad_sl.valid is False
    assert bad_sl.rejection_code == EngineErrorCode.INVALID_STOP_LOSS
    assert bad_sl.risk_reward_ratio is None
    assert eng.to_dict() == before_dict

    # Quote snapshot verification
    quote = eng.get_symbol_quote("XAUUSD")
    assert quote.bid == Decimal("2000.00")
    assert quote.ask == Decimal("2000.50")
    assert quote.spread_price == Decimal("0.50")
    assert quote.spread_pips == Decimal("5.00")
    assert quote.pip_value_per_lot == Decimal("10.00")

    # Place position and preview drag-to-set SL/TP without mutating it.
    ord_ = eng.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.50"
    )
    assert ord_.position_id is not None
    snapshot_after_open = eng.to_dict()
    mod_prev = eng.preview_position_modify(ord_.position_id, sl="1995.50", tp="2015.50")
    assert mod_prev.valid is True
    assert mod_prev.pnl_at_sl == Decimal("-250.00")
    assert mod_prev.pnl_at_tp == Decimal("750.00")
    assert mod_prev.risk_reward_ratio == Decimal("3.00")
    assert eng.to_dict() == snapshot_after_open

    # Netting mode opposite-side close releases margin instead of requiring additional margin.
    cfg_net = AccountConfig(starting_balance=Decimal("5000.00"), mode=AccountMode.NETTING)
    eng_net = TradingEngineCore(cfg_net, instruments=[presets["XAUUSD"]])
    eng_net.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0,
            open="2000.00",
            high="2000.00",
            low="2000.00",
            close="2000.00",
        )
    )
    eng_net.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    net_reduce = eng_net.preview_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.60"
    )
    assert net_reduce.valid is True
    assert net_reduce.required_margin == Decimal("0.00")
    assert net_reduce.projected_used_margin == Decimal("800.00")
