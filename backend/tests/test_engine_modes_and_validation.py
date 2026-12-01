"""Tests for hedging vs netting, multi-currency, validations, and serialization."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from app.engine import (
    AccountConfig,
    AccountMode,
    CloseReason,
    EngineBar,
    EngineErrorCode,
    NonMonotonicBarError,
    OrderSide,
    OrderStatus,
    OrderType,
    TradingEngineCore,
)
from app.instruments import Instrument, load_instrument_presets


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


def test_hedging_allows_simultaneous_opposite_positions() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 2, 1, 0, 0, tzinfo=UTC)
    engine = TradingEngineCore(
        config=AccountConfig(starting_balance=Decimal("20000"), mode=AccountMode.HEDGING),
        instruments=[presets["XAUUSD"]],
    )
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )

    b = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    s = engine.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.50"
    )
    assert b.status == OrderStatus.FILLED and s.status == OrderStatus.FILLED
    open_pos = engine.get_open_positions()
    assert len(open_pos) == 2

    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=2000,
            high=2010,
            low=2000,
            close=2010,
        )
    )
    acct = engine.get_account_state()
    assert acct.floating_pnl == Decimal("500.00")
    # Independent margin on both hedging legs
    assert acct.used_margin == Decimal("3015.00")


def test_netting_add_partial_reduce_close_and_reverse() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 2, 1, 0, 0, tzinfo=UTC)
    engine = TradingEngineCore(
        config=AccountConfig(starting_balance=Decimal("20000"), mode=AccountMode.NETTING),
        instruments=[presets["XAUUSD"]],
    )
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )

    # Buy 1.00 @ 2000
    engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    # Price rises to 2010, Buy 1.00 more -> net 2.00 @ 2005.00 weighted average
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=2000,
            high=2010,
            low=2000,
            close=2010,
        )
    )
    engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    net_open = engine.get_open_positions()
    assert len(net_open) == 1
    assert net_open[0].side == OrderSide.BUY
    assert net_open[0].volume == Decimal("2.00")
    assert net_open[0].open_price == Decimal("2005.00")

    # Partial reduce via SELL 0.50 @ 2015 -> realizes (2015 - 2005)*0.5*100 = +500
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open=2010,
            high=2015,
            low=2010,
            close=2015,
        )
    )
    engine.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume="0.50"
    )
    net_open = engine.get_open_positions()
    assert len(net_open) == 1 and net_open[0].volume == Decimal("1.50")
    assert engine.get_account_state().balance == Decimal("20500.00")

    # Reversal SELL 2.50 @ 2025 -> closes remaining 1.50 BUY (+3000) and opens 1.00 SELL @ 2025
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=3),
            open=2015,
            high=2025,
            low=2015,
            close=2025,
        )
    )
    rev = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.SELL,
        order_type=OrderType.MARKET,
        volume="2.50",
        sl="2035",
    )
    assert rev.status == OrderStatus.FILLED
    net_open = engine.get_open_positions()
    assert len(net_open) == 1
    assert net_open[0].side == OrderSide.SELL
    assert net_open[0].volume == Decimal("1.00")
    assert net_open[0].open_price == Decimal("2025.00")
    assert net_open[0].sl == Decimal("2035.00")

    closed = engine.get_closed_positions()
    assert len(closed) == 1
    assert closed[0].close_reason == CloseReason.CLOSED_BY_NETTING
    assert engine.get_account_state().balance == Decimal("23500.00")


def test_validation_rejections_and_pending_margin_exhaustion() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 2, 1, 0, 0, tzinfo=UTC)
    engine = TradingEngineCore(
        config=AccountConfig(
            starting_balance=Decimal("2500"),
            currency="EUR",
            leverage=100,
            conversion_rates={"USDJPY": "150", "EURUSD": "1.10"},
        ),
        instruments=[presets["XAUUSD"], presets["USDJPY"], presets["EURUSD"]],
    )

    # Rejection before first bar
    no_bar = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert no_bar.status == OrderStatus.REJECTED
    assert no_bar.reject_code == EngineErrorCode.MISSING_MARKET_PRICE

    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )

    # Non-monotonic bar rejection
    with pytest.raises(NonMonotonicBarError):
        engine.process_bar(
            EngineBar.create(
                symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000
            )
        )

    # Unknown symbol
    assert (
        engine.place_order(
            symbol="NOPE", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
        ).reject_code
        == EngineErrorCode.UNKNOWN_SYMBOL
    )

    # Bad volume / price / SL / TP
    assert (
        engine.place_order(
            symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.005"
        ).reject_code
        == EngineErrorCode.INVALID_VOLUME
    )
    assert (
        engine.place_order(
            symbol="XAUUSD",
            side=OrderSide.BUY,
            order_type=OrderType.LIMIT,
            volume="0.10",
            price="2005",
        ).reject_code
        == EngineErrorCode.INVALID_PRICE
    )
    assert (
        engine.place_order(
            symbol="XAUUSD",
            side=OrderSide.BUY,
            order_type=OrderType.MARKET,
            volume="0.10",
            sl="2005",
        ).reject_code
        == EngineErrorCode.INVALID_STOP_LOSS
    )
    assert (
        engine.place_order(
            symbol="XAUUSD",
            side=OrderSide.BUY,
            order_type=OrderType.MARKET,
            volume="0.10",
            tp="1995",
        ).reject_code
        == EngineErrorCode.INVALID_TAKE_PROFIT
    )

    # Missing conversion rate when trading instrument in an unlinked currency (e.g. CHF)
    chf_inst = presets["USDJPY"].model_copy(
        update={
            "symbol": "USDCHF_TEST",
            "quote_currency": "CHF",
            "margin_currency": "USD",
        }
    )
    engine.register_instrument(chf_inst)
    engine.process_bar(
        EngineBar.create(
            symbol="USDCHF_TEST", time_utc=t0, open="0.90", high="0.90", low="0.90", close="0.90"
        )
    )
    assert (
        engine.place_order(
            symbol="USDCHF_TEST", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.10"
        ).reject_code
        == EngineErrorCode.MISSING_CONVERSION_RATE
    )

    # Cross-currency USDJPY trade on EUR account succeeds via USDJPY + EURUSD fixed triangulation!
    engine.process_bar(
        EngineBar.create(
            symbol="USDJPY",
            time_utc=t0,
            open="150.000",
            high="150.000",
            low="150.000",
            close="150.000",
        )
    )
    jpy_ok = engine.place_order(
        symbol="USDJPY", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert jpy_ok.status == OrderStatus.FILLED
    # 150,000 JPY margin / 150 / 1.10 = 909.09 EUR
    assert engine.get_account_state().used_margin == Decimal("909.09")

    # Free margin = 2500 - 909.09 = 1590.91 EUR; XAUUSD 0.80 lot at 1990 = 1447.27 EUR -> fits
    pending_big = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.80",
        price="1990",
    )
    assert pending_big.status == OrderStatus.PENDING

    # Now USDJPY drops to 148 -> floating loss on 1 lot BUY USDJPY erodes free margin
    engine.process_bar(
        EngineBar.create(
            symbol="USDJPY",
            time_utc=t0 + timedelta(minutes=1),
            open="150.000",
            high="150.000",
            low="148.000",
            close="148.000",
        )
    )
    # Trigger XAUUSD buy limit -> fill-time margin recheck rejects it cleanly!
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open="1998",
            high="1999",
            low="1988",
            close="1992",
        )
    )
    after_pending = engine.get_order(pending_big.id)
    assert after_pending is not None
    assert after_pending.status == OrderStatus.REJECTED
    assert after_pending.reject_code == EngineErrorCode.INSUFFICIENT_MARGIN


def test_deterministic_serialization_mid_run_equivalence() -> None:
    presets = _preset_map()
    t0 = datetime(2026, 3, 1, 0, 0, tzinfo=UTC)
    cfg = AccountConfig(
        starting_balance=Decimal("10000"),
        currency="USD",
        leverage=200,
        conversion_rates={"USDJPY": "150"},
    )
    engine1 = TradingEngineCore(config=cfg, instruments=[presets["XAUUSD"], presets["EURUSD"]])

    bars = [
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=i),
            open=2000 + i,
            high=2003 + i,
            low=1998 + i,
            close=2001 + i,
        )
        for i in range(6)
    ]

    engine1.process_bar(bars[0])
    engine1.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="0.50", sl="1990"
    )
    engine1.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP_LIMIT,
        volume="0.25",
        stop_price="2004",
        limit_price="2005",
        tp="2020",
    )
    engine1.process_bar(bars[1])

    snapshot_dict = engine1.to_dict()
    engine2 = TradingEngineCore.from_dict(snapshot_dict)

    for b in bars[2:]:
        engine1.process_bar(b)
        engine2.process_bar(b)

    assert engine1.to_dict() == engine2.to_dict()
    assert engine1.get_account_state() == engine2.get_account_state()
    assert len(engine1.get_open_positions()) == len(engine2.get_open_positions())
    assert [e.to_dict() for e in engine1.get_events()] == [
        e.to_dict() for e in engine2.get_events()
    ]
