"""Unit tests for Phase 4A order types, fill rules, gaps, ambiguity, and lifecycle ops."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from app.engine import (
    AccountConfig,
    CloseReason,
    EngineBar,
    IntrabarPolicy,
    OrderSide,
    OrderStatus,
    OrderType,
    PositionStatus,
    TradingEngineCore,
)
from app.instruments import Instrument, load_instrument_presets


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


def _make_engine(
    *,
    policy: IntrabarPolicy = IntrabarPolicy.PESSIMISTIC,
    starting_balance: str = "10000",
    leverage: int = 100,
) -> tuple[TradingEngineCore, datetime]:
    presets = _preset_map()
    t0 = datetime(2026, 1, 2, 0, 0, tzinfo=UTC)
    cfg = AccountConfig(
        starting_balance=Decimal(starting_balance),
        currency="USD",
        leverage=leverage,
        intrabar_policy=policy,
        conversion_rates={"USDJPY": "150"},
        initial_time_utc=t0,
    )
    engine = TradingEngineCore(
        config=cfg,
        instruments=[presets["XAUUSD"], presets["EURUSD"], presets["USDJPY"]],
    )
    return engine, t0


def test_market_orders_and_same_bar_pending_non_execution() -> None:
    engine, t0 = _make_engine()
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0,
            open=2000,
            high=2005,
            low=1995,
            close=2000,
        )
    )

    # Market buy fills immediately at current bar close (2000.00).
    mkt_buy = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="1.00",
        sl="1990",
        tp="2020",
        tag="breakout",
        comment="entry-1",
    )
    assert mkt_buy.status == OrderStatus.FILLED
    assert mkt_buy.filled_price == Decimal("2000.00")
    assert mkt_buy.position_id is not None

    # A pending order placed while at t0 must NOT evaluate on t0.
    pending_lim = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.50",
        price="1998",  # Was touched on t0 low (1995), must stay pending until t0+1m!
    )
    assert pending_lim.status == OrderStatus.PENDING
    assert len(engine.get_open_positions()) == 1

    # Next bar touches 1998 -> fills at exact limit price intrabar.
    t1 = t0 + timedelta(minutes=1)
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t1,
            open=2001,
            high=2002,
            low=1997,
            close=2000,
        )
    )
    filled_lim = engine.get_order(pending_lim.id)
    assert filled_lim is not None
    assert filled_lim.status == OrderStatus.FILLED
    assert filled_lim.filled_price == Decimal("1998.00")
    assert filled_lim.intrabar is True
    assert filled_lim.gap_fill is False
    assert len(engine.get_open_positions()) == 2


def test_limit_and_stop_normal_and_gap_fills() -> None:
    engine, t0 = _make_engine()
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2002, low=1998, close=2000)
    )

    buy_lim = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.LIMIT, volume="0.10", price="1995"
    )
    sell_lim = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.SELL,
        order_type=OrderType.LIMIT,
        volume="0.10",
        price="2005",
    )
    buy_stop = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.STOP, volume="0.10", price="2010"
    )
    sell_stop = engine.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.STOP, volume="0.10", price="1990"
    )

    # Bar gaps DOWN to 1985:
    # - buy_lim (1995) fills favorably at gap open 1985.00
    # - sell_stop (1990) fills adversely (gap slippage) at 1985.00
    # - sell_lim (2005) & buy_stop (2010) remain pending if high stays below
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=1985,
            high=1989,
            low=1984,
            close=1988,
        )
    )
    o_bl = engine.get_order(buy_lim.id)
    o_ss = engine.get_order(sell_stop.id)
    assert o_bl is not None and o_bl.filled_price == Decimal("1985.00") and o_bl.gap_fill is True
    assert o_ss is not None and o_ss.filled_price == Decimal("1985.00") and o_ss.gap_fill is True
    assert engine.get_order(sell_lim.id) is not None
    assert engine.get_order(sell_lim.id).status == OrderStatus.PENDING  # type: ignore[union-attr]

    # Bar gaps UP to 2015: sell_lim (2005) & buy_stop (2010) both fill at gap open 2015.00
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open=2015,
            high=2016,
            low=2014,
            close=2015,
        )
    )
    o_sl = engine.get_order(sell_lim.id)
    o_bs = engine.get_order(buy_stop.id)
    assert o_sl is not None and o_sl.filled_price == Decimal("2015.00") and o_sl.gap_fill is True
    assert o_bs is not None and o_bs.filled_price == Decimal("2015.00") and o_bs.gap_fill is True


def test_stop_limit_same_bar_triggered_and_delayed_limit_fill() -> None:
    engine, t0 = _make_engine()
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )

    # Scenario 1: Buy stop 2005 with ceiling limit 2007 fills immediately when stop hits at 2005.
    sl_cap = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP_LIMIT,
        volume="0.10",
        stop_price="2005",
        limit_price="2007",
    )
    # Scenario 2: Buy stop 2005 with limit 2006 when bar gaps straight over BOTH to 2010 -> waits!
    sl_gap_wait = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP_LIMIT,
        volume="0.10",
        stop_price="2005",
        limit_price="2006",
    )

    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=2002,
            high=2008,
            low=2001,
            close=2007,
        )
    )
    assert engine.get_order(sl_cap.id).filled_price == Decimal("2005.00")  # type: ignore[union-attr]
    # Also fills immediately at 2005 <= limit 2006
    assert engine.get_order(sl_gap_wait.id).status == OrderStatus.FILLED  # type: ignore[union-attr]

    # Scenario 3: Fresh Buy Stop-Limit (stop=2010, limit=2011) gaps straight to O=2015, L=2013
    sl_gap = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.STOP_LIMIT,
        volume="0.10",
        stop_price="2010",
        limit_price="2011",
    )
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open=2015,
            high=2016,
            low=2013,
            close=2015,
        )
    )
    mid_state = engine.get_order(sl_gap.id)
    assert mid_state is not None
    assert mid_state.status == OrderStatus.PENDING
    assert mid_state.stop_triggered is True

    # Pullback bar touches 2011 -> triggered limit fills at 2011.00!
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=3),
            open=2014,
            high=2014,
            low=2010.50,
            close=2012,
        )
    )
    final_state = engine.get_order(sl_gap.id)
    assert final_state is not None
    assert final_state.status == OrderStatus.FILLED
    assert final_state.filled_price == Decimal("2011.00")


def test_stop_limit_pullback_same_bar_policies() -> None:
    for policy, expected_status in (
        (IntrabarPolicy.PESSIMISTIC, OrderStatus.PENDING),
        (IntrabarPolicy.OPTIMISTIC, OrderStatus.FILLED),
        (IntrabarPolicy.OHLC_PATH, OrderStatus.PENDING),  # O <= C => O->L->H->C (low before stop)
    ):
        engine, t0 = _make_engine(policy=policy)
        engine.process_bar(
            EngineBar.create(
                symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000
            )
        )
        ord_ = engine.place_order(
            symbol="XAUUSD",
            side=OrderSide.BUY,
            order_type=OrderType.STOP_LIMIT,
            volume="0.10",
            stop_price="2005",
            limit_price="1999",
        )
        # Bar O=2000, L=1998, H=2006, C=2001 (bullish: O <= C)
        engine.process_bar(
            EngineBar.create(
                symbol="XAUUSD",
                time_utc=t0 + timedelta(minutes=1),
                open=2000,
                high=2006,
                low=1998,
                close=2001,
            )
        )
        after = engine.get_order(ord_.id)
        assert after is not None
        assert after.status == expected_status
        assert after.stop_triggered is True
        assert after.ambiguous is True


@pytest.mark.parametrize(
    ("policy", "open_px", "close_px", "expected_reason", "expected_px"),
    [
        (IntrabarPolicy.PESSIMISTIC, "2000", "2005", CloseReason.SL, Decimal("1995.00")),
        (IntrabarPolicy.OPTIMISTIC, "2000", "1996", CloseReason.TP, Decimal("2010.00")),
        (IntrabarPolicy.OHLC_PATH, "2000", "2005", CloseReason.SL, Decimal("1995.00")),
        (IntrabarPolicy.OHLC_PATH, "2005", "2000", CloseReason.TP, Decimal("2010.00")),
    ],
)
def test_intrabar_ambiguity_policies_on_open_long_position(
    policy: IntrabarPolicy,
    open_px: str,
    close_px: str,
    expected_reason: CloseReason,
    expected_px: Decimal,
) -> None:
    engine, t0 = _make_engine(policy=policy)
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )
    mkt = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.MARKET,
        volume="1.00",
        sl="1995",
        tp="2010",
    )
    assert mkt.position_id is not None

    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=open_px,
            high="2012",
            low="1993",
            close=close_px,
        )
    )
    pos = engine.get_position(mkt.position_id)
    assert pos is not None
    assert pos.status == PositionStatus.CLOSED
    assert pos.close_reason == expected_reason
    assert pos.close_price == expected_px
    assert pos.ambiguous is True
    assert pos.policy_used == policy
    assert engine.get_account_state().ambiguous_fills == 1


def test_gap_sl_slippage_and_same_bar_entry_exit() -> None:
    engine, t0 = _make_engine(policy=IntrabarPolicy.PESSIMISTIC)
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )

    # Gap SL exit on open position
    mkt = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00", sl="1995"
    )
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open="1985",
            high="1998",
            low="1984",
            close="1990",
        )
    )
    pos = engine.get_position(mkt.position_id)  # type: ignore[arg-type]
    assert pos is not None
    assert pos.close_price == Decimal("1985.00")
    assert pos.close_reason == CloseReason.SL
    assert pos.gap_fill is True
    assert pos.realized_pnl == Decimal("-1500.00")

    # Same-bar limit entry at 1980 then SL hit at 1975 in same bar
    lim = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="1.00",
        price="1980",
        sl="1975",
        tp="2000",
    )
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open="1988",
            high="1989",
            low="1972",
            close="1974",
        )
    )
    lim_done = engine.get_order(lim.id)
    assert lim_done is not None and lim_done.position_id is not None
    same_bar_pos = engine.get_position(lim_done.position_id)
    assert same_bar_pos is not None
    assert same_bar_pos.status == PositionStatus.CLOSED
    assert same_bar_pos.open_price == Decimal("1980.00")
    assert same_bar_pos.close_price == Decimal("1975.00")
    assert same_bar_pos.close_reason == CloseReason.SL
    assert same_bar_pos.realized_pnl == Decimal("-500.00")


def test_partial_close_modify_cancel_close_all_and_reverse() -> None:
    engine, t0 = _make_engine(starting_balance="20000")
    engine.process_bar(
        EngineBar.create(symbol="XAUUSD", time_utc=t0, open=2000, high=2000, low=2000, close=2000)
    )

    # Modify & cancel pending order
    pending = engine.place_order(
        symbol="XAUUSD",
        side=OrderSide.BUY,
        order_type=OrderType.LIMIT,
        volume="0.50",
        price="1990",
        sl="1980",
    )
    mod_res = engine.modify_order(pending.id, price="1992", tp="2010")
    assert mod_res.ok is True
    assert engine.get_order(pending.id).price == Decimal("1992.00")  # type: ignore[union-attr]
    assert engine.cancel_order(pending.id, reason="no longer needed").ok is True
    assert engine.get_order(pending.id).status == OrderStatus.CANCELLED  # type: ignore[union-attr]

    # Open 1.00 lot BUY at 2000
    mkt = engine.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume="1.00"
    )
    assert mkt.position_id is not None

    # Advance to 2010: move SL to break-even +2 (2002), partial close 0.40 (+400)
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=1),
            open=2000,
            high=2011,
            low=2000,
            close=2010,
        )
    )
    assert engine.modify_position(mkt.position_id, sl="2002", tp="2030").ok is True
    part = engine.close_position(mkt.position_id, volume="0.40")
    assert part.ok is True and part.realized_pnl == Decimal("400.00")

    mid_pos = engine.get_position(mkt.position_id)
    assert mid_pos is not None
    assert mid_pos.volume == Decimal("0.60")
    assert mid_pos.initial_volume == Decimal("1.00")
    assert mid_pos.floating_pnl == Decimal("600.00")
    assert mid_pos.margin == Decimal("1206.00")

    # Reverse remaining 0.60 BUY into 0.60 SELL at 2010 -> closes BUY (+600 realized), opens SELL
    rev = engine.reverse_position(mkt.position_id, sl="2025", tp="1990")
    assert rev.ok is True
    assert rev.realized_pnl == Decimal("600.00")
    assert len(rev.position_ids) == 2

    closed_old = engine.get_position(mkt.position_id)
    assert closed_old is not None
    assert closed_old.status == PositionStatus.CLOSED
    assert closed_old.close_reason == CloseReason.REVERSE
    assert closed_old.volume == Decimal("0.60")
    assert closed_old.realized_pnl == Decimal("1000.00")

    rev_open = engine.get_position(rev.position_ids[1])
    assert rev_open is not None
    assert rev_open.side == OrderSide.SELL
    assert rev_open.volume == Decimal("0.60")
    assert rev_open.open_price == Decimal("2010.00")

    # close_all closes remaining position cleanly
    engine.process_bar(
        EngineBar.create(
            symbol="XAUUSD",
            time_utc=t0 + timedelta(minutes=2),
            open=2010,
            high=2010,
            low=2000,
            close=2000,
        )
    )
    all_res = engine.close_all()
    assert all_res.ok is True
    assert all_res.realized_pnl == Decimal("600.00")
    acct = engine.get_account_state()
    assert acct.balance == Decimal("21600.00")
    assert acct.equity == Decimal("21600.00")
    assert acct.used_margin == Decimal("0.00")
    assert acct.margin_level is None
