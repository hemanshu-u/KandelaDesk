"""Phase 4B regression (4A default parity), property invariants, and 1M-bar performance."""

from __future__ import annotations

import json
import random
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest

from app.engine import (
    AccountConfig,
    AccountMode,
    BreachResponse,
    BreakEvenRule,
    CommissionMode,
    ConversionProvider,
    DistanceUnit,
    DrawdownMode,
    EngineBar,
    FixedPerLotCommission,
    FixedSlippage,
    FixedSpread,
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
from app.engine.scenarios import run_scenario
from app.instruments import Instrument, load_instrument_presets

SCENARIOS_DIR = Path(__file__).resolve().parent / "scenarios"
PHASE_4A_SCENARIOS = sorted(
    p for p in SCENARIOS_DIR.glob("*.json") if p.name[:2].isdigit() and int(p.name[:2]) <= 12
)


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


@pytest.mark.parametrize(
    "scenario_path",
    PHASE_4A_SCENARIOS,
    ids=[p.stem for p in PHASE_4A_SCENARIOS],
)
def test_phase4a_default_behavior_regression(scenario_path: Path) -> None:
    """With all 4B features off/default, all 4A scenarios give exact zero costs & clean events."""
    raw = json.loads(scenario_path.read_text(encoding="utf-8"))
    result = run_scenario(raw)
    engine = result.engine
    acct = engine.get_account_state()

    assert acct.commission_total == Decimal("0.00")
    assert acct.swap_total == Decimal("0.00")
    assert acct.spread_cost_total == Decimal("0.00")
    assert acct.slippage_cost_total == Decimal("0.00")
    assert acct.gross_realized_pnl == acct.realized_pnl
    assert acct.net_realized_pnl == acct.realized_pnl
    assert acct.margin_call_active is False
    assert acct.risk_locked is False

    # Re-run serialized events through clean roundtrip check
    saved = engine.to_dict()
    restored = TradingEngineCore.from_dict(saved)
    assert restored.to_dict()["event_log"] == saved["event_log"]
    assert restored.get_account_state() == acct


def test_default_account_config_leaves_all_4b_features_off() -> None:
    """Plain AccountConfig preserves exact Phase 4A pricing, zero costs, and no 4B side effects."""
    presets = _preset_map()
    cfg = AccountConfig(starting_balance=Decimal("10000.00"))
    eng = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])

    t0 = datetime(2025, 1, 6, 21, 55, tzinfo=UTC)
    eng.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0,
            open="2000.00",
            high="2005.00",
            low="1995.00",
            close="2000.00",
            spread="1.25",
        )
    )
    ord_ = eng.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert ord_.filled_price == Decimal("2000.00")
    eng.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(days=3),
            open="2000.00",
            high="2010.00",
            low="1985.00",
            close="2010.00",
            spread="2.00",
        )
    )
    eng.close_all()
    st = eng.get_account_state()
    assert st.balance == Decimal("11000.00")
    assert st.commission_total == Decimal("0.00")
    assert st.swap_total == Decimal("0.00")
    assert st.spread_cost_total == Decimal("0.00")
    assert st.slippage_cost_total == Decimal("0.00")
    assert st.gross_realized_pnl == Decimal("1000.00")
    assert st.net_realized_pnl == Decimal("1000.00")


@pytest.mark.parametrize("mode", [AccountMode.HEDGING, AccountMode.NETTING])
def test_seeded_property_invariants_4b_hedging_and_netting(mode: AccountMode) -> None:
    """Randomized multi-day 4B runs verify exact Decimal accounting & mid-run roundtrip."""
    presets = _preset_map()
    seed = 4201 if mode == AccountMode.HEDGING else 4202
    rng = random.Random(seed)

    cfg = AccountConfig(
        starting_balance=Decimal("50000.00"),
        leverage=100,
        mode=mode,
        spread_model=FixedSpread.from_price("0.30"),
        commission_model=FixedPerLotCommission(
            amount=Decimal("6.00"),
            mode=CommissionMode.PER_LOT_ROUND_TURN,
            round_turn_timing=RoundTurnTiming.HALF_OPEN_HALF_CLOSE,
        ),
        slippage_model=FixedSlippage(amount=Decimal("0.10"), unit=SpreadUnit.PRICE),
        swap_config=SwapConfig(
            enabled=True,
            per_symbol={
                "XAUUSD": SwapRate(long_rate=Decimal("-8.00"), short_rate=Decimal("2.50"))
            },
        ),
        margin_call=MarginCallConfig.from_percent(120, enabled=True),
        stop_out=StopOutConfig.from_percent(40, enabled=True),
        risk=RiskConfig(
            max_open_positions=6,
            max_lot_per_order=Decimal("1.00"),
            max_total_lots=Decimal("4.00"),
            max_total_drawdown=Decimal("30000.00"),
            drawdown_mode=DrawdownMode.STATIC,
            breach_response=BreachResponse.CLOSE_ALL_AND_LOCK,
        ),
        default_trailing_stop=TrailingStopConfig(
            distance=Decimal("8.00"),
            unit=DistanceUnit.PRICE,
            activation=Decimal("10.00"),
            activation_unit=DistanceUnit.PRICE,
        ),
        default_break_even=BreakEvenRule(trigger=Decimal("6.00"), offset=Decimal("0.50")),
    )

    eng = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])
    eng_clone: TradingEngineCore | None = None
    replay_bars: list[EngineBar] = []

    price = Decimal("2000.00")
    t = datetime(2025, 1, 6, 0, 0, tzinfo=UTC)
    split_bar_idx = 220

    for i in range(450):
        t = t + timedelta(hours=1)
        delta = Decimal(str(round(rng.uniform(-4.5, 4.5), 2)))
        o_px = price
        c_px = max(Decimal("1800.00"), price + delta)
        wick_up = Decimal(str(round(rng.uniform(0.1, 3.0), 2)))
        wick_dn = Decimal(str(round(rng.uniform(0.1, 3.0), 2)))
        h_px = max(o_px, c_px) + wick_up
        l_px = max(Decimal("1750.00"), min(o_px, c_px) - wick_dn)
        price = c_px

        bar = EngineBar.create(
            symbol="XAUUSD",
            time_utc=t,
            open=o_px,
            high=h_px,
            low=l_px,
            close=c_px,
        )
        replay_bars.append(bar)
        st = eng.process_bar(bar)
        if eng_clone is not None:
            st_clone = eng_clone.process_bar(bar)
            assert st == st_clone

        # Verify exact live accounting invariants every bar
        assert st.equity == st.balance + st.floating_pnl
        assert st.free_margin == st.equity - st.used_margin
        assert (st.balance - cfg.starting_balance) == st.net_realized_pnl
        assert st.net_realized_pnl == (st.realized_pnl - st.commission_total + st.swap_total)

        if i == split_bar_idx:
            eng_clone = TradingEngineCore.from_dict(eng.to_dict())

        if st.risk_locked:
            continue

        action = rng.random()
        if action < 0.16:
            side = OrderSide.BUY if rng.random() < 0.5 else OrderSide.SELL
            vol = Decimal(str(round(rng.uniform(0.05, 0.25), 2)))
            sl = (c_px - Decimal("12.00")) if side == OrderSide.BUY else (c_px + Decimal("12.00"))
            tp = (c_px + Decimal("18.00")) if side == OrderSide.BUY else (c_px - Decimal("18.00"))
            ord_res = eng.place_order(
                symbol="XAUUSD",
                side=side,
                order_type=OrderType.MARKET,
                volume=vol,
                sl=sl,
                tp=tp,
            )
            if eng_clone is not None:
                c_res = eng_clone.place_order(
                    symbol="XAUUSD",
                    side=side,
                    order_type=OrderType.MARKET,
                    volume=vol,
                    sl=sl,
                    tp=tp,
                )
                assert ord_res.status == c_res.status
                assert ord_res.filled_price == c_res.filled_price
        elif action < 0.24:
            side = OrderSide.BUY if rng.random() < 0.5 else OrderSide.SELL
            off = Decimal("3.00")
            lim_px = (c_px - off) if side == OrderSide.BUY else (c_px + off)
            tif = TimeInForce.DAY if rng.random() < 0.5 else TimeInForce.GTC
            eng.place_order(
                symbol="XAUUSD",
                side=side,
                order_type=OrderType.LIMIT,
                volume="0.10",
                price=lim_px,
                time_in_force=tif,
            )
            if eng_clone is not None:
                eng_clone.place_order(
                    symbol="XAUUSD",
                    side=side,
                    order_type=OrderType.LIMIT,
                    volume="0.10",
                    price=lim_px,
                    time_in_force=tif,
                )
        elif action < 0.29 and eng.get_open_positions():
            pos_id = eng.get_open_positions()[0].id
            eng.close_position(pos_id)
            if eng_clone is not None:
                eng_clone.close_position(pos_id)

    assert eng_clone is not None
    assert eng.to_dict() == eng_clone.to_dict()

    eng.close_all()
    for p in eng.get_pending_orders():
        eng.cancel_order(p.id)
    final = eng.get_account_state()
    assert final.used_margin == Decimal("0.00")
    assert final.floating_pnl == Decimal("0.00")
    assert final.equity == final.balance
    assert (final.balance - cfg.starting_balance) == final.net_realized_pnl
    # Closed portfolio identity: net == gross - spread - slippage - commission + swap
    assert final.net_realized_pnl == (
        final.gross_realized_pnl
        - final.spread_cost_total
        - final.slippage_cost_total
        - final.commission_total
        + final.swap_total
    )
    for idx, ev in enumerate(eng.get_events(), start=1):
        assert ev.seq == idx


def test_benchmark_one_million_bars_with_4b_features() -> None:
    """Benchmark 1,000,000 1m bars with spread, commission, swap, trailing, & risk < 15s."""
    presets = _preset_map()
    cfg = AccountConfig(
        starting_balance=Decimal("100000.00"),
        leverage=100,
        spread_model=FixedSpread.from_price("0.20"),
        commission_model=FixedPerLotCommission(amount=Decimal("3.50")),
        swap_config=SwapConfig(
            enabled=True,
            per_symbol={
                "XAUUSD": SwapRate(long_rate=Decimal("-5.00"), short_rate=Decimal("1.50"))
            },
        ),
        risk=RiskConfig(
            max_daily_loss=Decimal("20000.00"),
            max_total_drawdown=Decimal("40000.00"),
            drawdown_mode=DrawdownMode.TRAILING,
        ),
        default_trailing_stop=TrailingStopConfig(
            distance=Decimal("4.00"),
            activation=Decimal("6.00"),
        ),
        equity_sample_interval_seconds=3600,
    )
    engine = TradingEngineCore(cfg, instruments=[presets["XAUUSD"]])

    total_bars = 1_000_000
    base_t = datetime(2023, 1, 2, 0, 0, tzinfo=UTC)
    bars: list[EngineBar] = []
    # Pre-construct deterministic wave of 1m bars outside timing window so we benchmark the engine
    o_val = Decimal("2000.00")
    step_up = Decimal("0.25")
    step_dn = Decimal("0.20")
    delta_1m = timedelta(minutes=1)
    cur_t = base_t
    for i in range(total_bars):
        phase = i % 200
        c_val = o_val + step_up if phase < 100 else o_val - step_dn
        hi = max(o_val, c_val) + Decimal("0.10")
        lo = min(o_val, c_val) - Decimal("0.10")
        bars.append(
            EngineBar(
                symbol="XAUUSD",
                time_utc=cur_t,
                open=o_val,
                high=hi,
                low=lo,
                close=c_val,
            )
        )
        o_val = c_val
        cur_t += delta_1m

    start_sec = time.perf_counter()
    # Process 1M bars while opening a trade every 5,000 bars (~200 trades w/ trailing+SL+swap+risk)
    trade_every = 5_000
    for idx, b in enumerate(bars):
        engine.process_bar(b)
        if idx % trade_every == 0 and idx < total_bars - 100 and not engine.get_open_positions():
            side = OrderSide.BUY if (idx // trade_every) % 2 == 0 else OrderSide.SELL
            sl_px = (
                b.close - Decimal("8.00")
                if side == OrderSide.BUY
                else b.close + Decimal("8.00")
            )
            tp_px = (
                b.close + Decimal("15.00")
                if side == OrderSide.BUY
                else b.close - Decimal("15.00")
            )
            ord_res = engine.place_order(
                symbol="XAUUSD",
                side=side,
                order_type=OrderType.MARKET,
                volume=Decimal("0.20"),
                sl=sl_px,
                tp=tp_px,
            )
            assert ord_res.status == OrderStatus.FILLED

    engine.close_all()
    elapsed = time.perf_counter() - start_sec

    st = engine.get_account_state()
    print(
        f"[BENCHMARK 4B] 1,000,000 1m bars (spread+comm+swap+trailing+risk, "
        f"{len(engine.get_closed_positions())} trades) in {elapsed:.3f}s"
    )
    assert elapsed < 15.0, f"4B 1M benchmark took {elapsed:.3f}s >= 15.0s limit"
    assert st.commission_total > Decimal("0.00")
    assert st.spread_cost_total > Decimal("0.00")
    assert st.swap_total != Decimal("0.00")
    assert (st.balance - cfg.starting_balance) == st.net_realized_pnl
    assert st.equity == st.balance + st.floating_pnl


# Satisfy unused symbol check without altering type exports if ConversionProvider is referenced.
_UNUSED_PROVIDER_TYPE = ConversionProvider
