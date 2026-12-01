"""Property invariant tests, mixed-timeframe interleaving, and 1M-bar performance benchmark."""

from __future__ import annotations

import random
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from app.engine import (
    AccountConfig,
    AccountMode,
    EngineBar,
    OrderSide,
    OrderType,
    TradingEngineCore,
)
from app.engine.models import MARGIN_LEVEL_QUANT, ZERO
from app.instruments import Instrument, load_instrument_presets


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


def _assert_account_invariants(engine: TradingEngineCore, starting_balance: Decimal) -> None:
    acct = engine.get_account_state()
    open_pos = engine.get_open_positions()
    all_closed = engine.get_closed_positions()

    sum_open_float = sum((p.floating_pnl for p in open_pos), Decimal("0.00"))
    sum_open_margin = sum((p.margin for p in open_pos), Decimal("0.00"))
    sum_realized = sum((p.realized_pnl for p in open_pos), Decimal("0.00")) + sum(
        (p.realized_pnl for p in all_closed), Decimal("0.00")
    )

    assert acct.floating_pnl == sum_open_float
    assert acct.used_margin == sum_open_margin
    assert acct.equity == acct.balance + acct.floating_pnl
    assert acct.free_margin == acct.equity - acct.used_margin
    assert acct.realized_pnl == sum_realized
    assert acct.balance - starting_balance == acct.realized_pnl

    if acct.used_margin <= ZERO:
        assert acct.margin_level is None
    else:
        assert acct.margin_level == (acct.equity / acct.used_margin).quantize(MARGIN_LEVEL_QUANT)

    events = engine.get_events()
    for expected_seq, ev in enumerate(events, start=1):
        assert ev.seq == expected_seq


@pytest.mark.parametrize("mode", [AccountMode.HEDGING, AccountMode.NETTING])
def test_seeded_random_sequence_maintains_exact_accounting_invariants(mode: AccountMode) -> None:
    presets = _preset_map()
    starting = Decimal("50000.00")
    t0 = datetime(2026, 4, 1, 0, 0, tzinfo=UTC)
    engine = TradingEngineCore(
        config=AccountConfig(
            starting_balance=starting,
            currency="USD",
            leverage=100,
            mode=mode,
            equity_sample_interval_seconds=60,
        ),
        instruments=[presets["XAUUSD"]],
    )

    rng = random.Random(42 if mode == AccountMode.HEDGING else 99)
    price = Decimal("2000.00")
    for idx in range(1000):
        delta = Decimal(rng.randint(-400, 400)) / Decimal("100")
        o_px = price
        c_px = max(Decimal("1500.00"), o_px + delta)
        wick_up = Decimal(rng.randint(0, 300)) / Decimal("100")
        wick_dn = Decimal(rng.randint(0, 300)) / Decimal("100")
        h_px = max(o_px, c_px) + wick_up
        l_px = max(Decimal("1400.00"), min(o_px, c_px) - wick_dn)

        engine.process_bar(
            EngineBar(
                symbol="XAUUSD",
                time_utc=t0 + timedelta(minutes=idx),
                open=o_px,
                high=h_px,
                low=l_px,
                close=c_px,
            )
        )
        price = c_px

        action = rng.random()
        side = OrderSide.BUY if rng.random() < 0.5 else OrderSide.SELL
        vol = Decimal(rng.randint(1, 5)) * Decimal("0.05")
        if action < 0.12:
            sl = c_px - Decimal("8.00") if side == OrderSide.BUY else c_px + Decimal("8.00")
            tp = c_px + Decimal("12.00") if side == OrderSide.BUY else c_px - Decimal("12.00")
            engine.place_order(
                symbol="XAUUSD",
                side=side,
                order_type=OrderType.MARKET,
                volume=vol,
                sl=sl,
                tp=tp,
            )
        elif action < 0.22:
            lim_px = c_px - Decimal("3.00") if side == OrderSide.BUY else c_px + Decimal("3.00")
            engine.place_order(
                symbol="XAUUSD",
                side=side,
                order_type=OrderType.LIMIT,
                volume=vol,
                price=lim_px,
            )
        elif action < 0.28:
            stop_px = c_px + Decimal("3.00") if side == OrderSide.BUY else c_px - Decimal("3.00")
            engine.place_order(
                symbol="XAUUSD",
                side=side,
                order_type=OrderType.STOP,
                volume=vol,
                price=stop_px,
            )
        elif action < 0.33 and engine.get_open_positions():
            pos = engine.get_open_positions()[0]
            if pos.volume >= Decimal("0.10") and rng.random() < 0.5:
                engine.close_position(pos.id, volume=Decimal("0.05"))
            else:
                engine.close_position(pos.id)
        elif action < 0.36 and engine.get_pending_orders():
            engine.cancel_order(engine.get_pending_orders()[0].id)

        if idx % 50 == 0:
            _assert_account_invariants(engine, starting)

    engine.close_all()
    _assert_account_invariants(engine, starting)
    eq_curve = engine.get_equity_curve()
    assert len(eq_curve) > 10
    for a, b in zip(eq_curve, eq_curve[1:], strict=False):
        assert a.time_utc < b.time_utc


def test_mixed_timeframe_multi_symbol_interleaving() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 5, 1, 0, 0, tzinfo=UTC)
    engine = TradingEngineCore(
        config=AccountConfig(starting_balance=Decimal("25000")),
        instruments=[presets["XAUUSD"], presets["EURUSD"]],
    )

    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2002, low=1999, close=2001)
    )
    engine.process_bar(
        EngineBar.create(
            symbol="EURUSD",
            time_utc=t0,
            open="1.10000",
            high="1.10100",
            low="1.09900",
            close="1.10000",
        )
    )

    engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.50"
    )
    engine.place_order(
        symbol="EURUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="1.00"
    )

    # Interleave 60 XAUUSD 1m bars with 1 EURUSD 1H bar cleanly
    for minute in range(1, 61):
        engine.process_bar(
            EngineBar.create(
                symbol="XAUUSD",
                time_utc=t0 + timedelta(minutes=minute),
                open=2001,
                high=2006,
                low=2000,
                close=2005,
            )
        )
    engine.process_bar(
        EngineBar.create(
            symbol="EURUSD",
            time_utc=t0 + timedelta(hours=1),
            open="1.10000",
            high="1.10050",
            low="1.09700",
            close="1.09800",
        )
    )

    acct = engine.get_account_state()
    # XAUUSD +4.00 * 0.50 * 100 = +200.00; EURUSD +0.00200 * 1.00 * 100000 = +200.00
    assert acct.floating_pnl == Decimal("400.00")
    assert acct.used_margin == Decimal("1002.50") + Decimal("1098.00")


def test_benchmark_1_million_bars_under_ten_seconds() -> None:
    presets = _preset_map()
    t0 = datetime(2024, 1, 1, 0, 0, tzinfo=UTC)
    engine = TradingEngineCore(
        config=AccountConfig(
            starting_balance=Decimal("100000"),
            equity_sample_interval_seconds=3600,
        ),
        instruments=[presets["XAUUSD"]],
    )

    # Pre-construct deterministic rolling bars across 1,000,000 1m ticks outside pure engine timing
    total_bars = 1_000_000
    p0 = Decimal("2000.00")
    p1 = Decimal("2002.00")
    p_hi = Decimal("2003.00")
    p_lo = Decimal("1999.00")
    bars = [
        EngineBar(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=i),
            open=p0,
            high=p_hi,
            low=p_lo,
            close=p1 if (i & 1) else p0,
        )
        for i in range(total_bars)
    ]

    started = time.perf_counter()
    for idx, bar in enumerate(bars):
        engine.process_bar(bar)
        # Execute realistic periodic trades (~200 round trips across 1M bars)
        if idx % 5000 == 10:
            engine.place_order(
                symbol="XAUUSD",
                side=OrderSide.BUY,
                order_type=OrderType.MARKET,
                volume=Decimal("0.10"),
            )
        elif idx % 5000 == 1010:
            engine.close_all()
    elapsed = time.perf_counter() - started

    acct = engine.get_account_state()
    assert len(engine.get_closed_positions()) == 200
    assert acct.equity == acct.balance + acct.floating_pnl
    assert len(engine.get_equity_curve()) < 20_000
    assert elapsed < 10.0, f"1,000,000 bars took {elapsed:.3f}s (target < 10.0s)"
    print(
        f"[PERF] 1,000,000 bars + 200 round-trip trades completed in {elapsed:.3f}s "
        f"(equity_points={len(engine.get_equity_curve())}, events={len(engine.get_events())})"
    )
