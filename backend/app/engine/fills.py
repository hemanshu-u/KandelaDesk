"""Deterministic pending-order trigger checks and intrabar SL/TP fill rules."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from app.engine.contracts import OrderSide, OrderType
from app.engine.models import ZERO, CloseReason, IntrabarPolicy, Order


@dataclass(frozen=True, slots=True)
class BarQuotes:
    """Pre-quantized bid/ask OHLC prices and spread width for one bar."""

    o_bid: Decimal
    o_ask: Decimal
    h_bid: Decimal
    h_ask: Decimal
    l_bid: Decimal
    l_ask: Decimal
    c_bid: Decimal
    c_ask: Decimal
    low_before_high: bool  # True when O <= C (heuristic path O -> L -> H -> C)
    spread: Decimal = ZERO
    bar_range: Decimal = ZERO


@dataclass(frozen=True, slots=True)
class PendingTriggerOutcome:
    """Result of checking one pending order against a bar."""

    triggered_stop_now: bool
    filled: bool
    fill_price: Decimal | None
    gap_fill: bool
    intrabar: bool
    ambiguous: bool
    policy_used: IntrabarPolicy | None
    is_limit_fill: bool = False


@dataclass(frozen=True, slots=True)
class ExitResolution:
    """Result of checking open position SL/TP triggers against a bar."""

    closed: bool
    close_price: Decimal | None
    close_reason: CloseReason | None
    gap_fill: bool
    intrabar: bool
    ambiguous: bool
    policy_used: IntrabarPolicy | None


def _eval_limit_fill(
    *,
    side: OrderSide,
    limit_price: Decimal,
    q: BarQuotes,
) -> tuple[bool, Decimal | None, bool, bool]:
    """Return (filled, fill_price, gap_fill, intrabar) for a limit price."""
    if side == OrderSide.BUY:
        if q.o_ask <= limit_price:
            return True, q.o_ask, True, False
        if q.l_ask <= limit_price:
            return True, limit_price, False, True
        return False, None, False, False

    if q.o_bid >= limit_price:
        return True, q.o_bid, True, False
    if q.h_bid >= limit_price:
        return True, limit_price, False, True
    return False, None, False, False


def _eval_stop_fill(
    *,
    side: OrderSide,
    stop_price: Decimal,
    q: BarQuotes,
) -> tuple[bool, Decimal | None, bool, bool]:
    """Return (filled, fill_price, gap_fill, intrabar) for a stop price."""
    if side == OrderSide.BUY:
        if q.o_ask >= stop_price:
            return True, q.o_ask, True, False
        if q.h_ask >= stop_price:
            return True, stop_price, False, True
        return False, None, False, False

    if q.o_bid <= stop_price:
        return True, q.o_bid, True, False
    if q.l_bid <= stop_price:
        return True, stop_price, False, True
    return False, None, False, False


def evaluate_pending_order(
    order: Order,
    q: BarQuotes,
    policy: IntrabarPolicy,
) -> PendingTriggerOutcome:
    """Evaluate a pending limit, stop, or stop-limit order against bar quotes."""
    if order.type == OrderType.LIMIT:
        assert order.price is not None
        filled, fill_px, gap, intra = _eval_limit_fill(
            side=order.side, limit_price=order.price, q=q
        )
        return PendingTriggerOutcome(
            triggered_stop_now=False,
            filled=filled,
            fill_price=fill_px,
            gap_fill=gap,
            intrabar=intra,
            ambiguous=False,
            policy_used=None,
            is_limit_fill=True,
        )

    if order.type == OrderType.STOP:
        assert order.price is not None
        filled, fill_px, gap, intra = _eval_stop_fill(
            side=order.side, stop_price=order.price, q=q
        )
        return PendingTriggerOutcome(
            triggered_stop_now=False,
            filled=filled,
            fill_price=fill_px,
            gap_fill=gap,
            intrabar=intra,
            ambiguous=False,
            policy_used=None,
            is_limit_fill=False,
        )

    # STOP_LIMIT
    assert order.stop_price is not None and order.limit_price is not None
    limit_px = order.limit_price

    if order.stop_triggered:
        filled, fill_px, gap, intra = _eval_limit_fill(
            side=order.side, limit_price=limit_px, q=q
        )
        return PendingTriggerOutcome(
            triggered_stop_now=False,
            filled=filled,
            fill_price=fill_px,
            gap_fill=gap,
            intrabar=intra,
            ambiguous=False,
            policy_used=None,
            is_limit_fill=True,
        )

    stop_hit, stop_exec_px, stop_gap, stop_intra = _eval_stop_fill(
        side=order.side, stop_price=order.stop_price, q=q
    )
    if not stop_hit or stop_exec_px is None:
        return PendingTriggerOutcome(
            triggered_stop_now=False,
            filled=False,
            fill_price=None,
            gap_fill=False,
            intrabar=False,
            ambiguous=False,
            policy_used=None,
        )

    # Stop leg triggered on this bar at stop_exec_px.
    if order.side == OrderSide.BUY:
        if stop_exec_px <= limit_px:
            # Market at trigger is already within buy-limit ceiling -> fill at trigger price.
            return PendingTriggerOutcome(
                triggered_stop_now=True,
                filled=True,
                fill_price=stop_exec_px,
                gap_fill=stop_gap,
                intrabar=stop_intra,
                ambiguous=False,
                policy_used=None,
            )
        if stop_gap:
            # Gapped open above limit_px: limit fills only if low pulls back to limit_px.
            if q.l_ask <= limit_px:
                return PendingTriggerOutcome(
                    triggered_stop_now=True,
                    filled=True,
                    fill_price=limit_px,
                    gap_fill=False,
                    intrabar=True,
                    ambiguous=False,
                    policy_used=None,
                )
            return PendingTriggerOutcome(
                triggered_stop_now=True,
                filled=False,
                fill_price=None,
                gap_fill=False,
                intrabar=False,
                ambiguous=False,
                policy_used=None,
            )

        # Intrabar stop hit with pullback limit_px < stop_price: check post-trigger reachability.
        if q.c_ask <= limit_px:
            return PendingTriggerOutcome(
                triggered_stop_now=True,
                filled=True,
                fill_price=limit_px,
                gap_fill=False,
                intrabar=True,
                ambiguous=False,
                policy_used=None,
            )
        if q.l_ask <= limit_px:
            # Low could have been before high (O->L->H->C) or after high (O->H->L->C).
            should_fill = (
                policy == IntrabarPolicy.OPTIMISTIC
                or (policy == IntrabarPolicy.OHLC_PATH and not q.low_before_high)
            )
            return PendingTriggerOutcome(
                triggered_stop_now=True,
                filled=should_fill,
                fill_price=limit_px if should_fill else None,
                gap_fill=False,
                intrabar=should_fill,
                ambiguous=True,
                policy_used=policy,
            )
        return PendingTriggerOutcome(
            triggered_stop_now=True,
            filled=False,
            fill_price=None,
            gap_fill=False,
            intrabar=False,
            ambiguous=False,
            policy_used=None,
        )

    # SELL STOP_LIMIT
    if stop_exec_px >= limit_px:
        # Market at trigger is already at or above sell-limit floor -> fill at trigger price.
        return PendingTriggerOutcome(
            triggered_stop_now=True,
            filled=True,
            fill_price=stop_exec_px,
            gap_fill=stop_gap,
            intrabar=stop_intra,
            ambiguous=False,
            policy_used=None,
        )
    if stop_gap:
        # Gapped open below limit_px: limit fills only if high bounces up to limit_px.
        if q.h_bid >= limit_px:
            return PendingTriggerOutcome(
                triggered_stop_now=True,
                filled=True,
                fill_price=limit_px,
                gap_fill=False,
                intrabar=True,
                ambiguous=False,
                policy_used=None,
            )
        return PendingTriggerOutcome(
            triggered_stop_now=True,
            filled=False,
            fill_price=None,
            gap_fill=False,
            intrabar=False,
            ambiguous=False,
            policy_used=None,
        )

    if q.c_bid >= limit_px:
        return PendingTriggerOutcome(
            triggered_stop_now=True,
            filled=True,
            fill_price=limit_px,
            gap_fill=False,
            intrabar=True,
            ambiguous=False,
            policy_used=None,
        )
    if q.h_bid >= limit_px:
        should_fill = (
            policy == IntrabarPolicy.OPTIMISTIC
            or (policy == IntrabarPolicy.OHLC_PATH and q.low_before_high)
        )
        return PendingTriggerOutcome(
            triggered_stop_now=True,
            filled=should_fill,
            fill_price=limit_px if should_fill else None,
            gap_fill=False,
            intrabar=should_fill,
            ambiguous=True,
            policy_used=policy,
        )
    return PendingTriggerOutcome(
        triggered_stop_now=True,
        filled=False,
        fill_price=None,
        gap_fill=False,
        intrabar=False,
        ambiguous=False,
        policy_used=None,
    )


def resolve_open_position_exit(
    *,
    side: OrderSide,
    sl: Decimal | None,
    tp: Decimal | None,
    q: BarQuotes,
    policy: IntrabarPolicy,
) -> ExitResolution:
    """Evaluate SL/TP exits for an already-open position across a full bar."""
    if sl is None and tp is None:
        return ExitResolution(False, None, None, False, False, False, None)

    o_exit, h_exit, l_exit = (
        (q.o_bid, q.h_bid, q.l_bid) if side == OrderSide.BUY else (q.o_ask, q.h_ask, q.l_ask)
    )

    if side == OrderSide.BUY:
        if sl is not None and o_exit <= sl:
            return ExitResolution(True, o_exit, CloseReason.SL, True, False, False, None)
        if tp is not None and o_exit >= tp:
            return ExitResolution(True, o_exit, CloseReason.TP, True, False, False, None)
        sl_hit = sl is not None and l_exit <= sl
        tp_hit = tp is not None and h_exit >= tp
    else:
        if sl is not None and o_exit >= sl:
            return ExitResolution(True, o_exit, CloseReason.SL, True, False, False, None)
        if tp is not None and o_exit <= tp:
            return ExitResolution(True, o_exit, CloseReason.TP, True, False, False, None)
        sl_hit = sl is not None and h_exit >= sl
        tp_hit = tp is not None and l_exit <= tp

    if not sl_hit and not tp_hit:
        return ExitResolution(False, None, None, False, False, False, None)

    if sl_hit and not tp_hit:
        return ExitResolution(True, sl, CloseReason.SL, False, True, False, None)
    if tp_hit and not sl_hit:
        return ExitResolution(True, tp, CloseReason.TP, False, True, False, None)

    # Both SL and TP touched within this single bar -> apply IntrabarPolicy.
    if policy == IntrabarPolicy.PESSIMISTIC:
        win_sl = True
    elif policy == IntrabarPolicy.OPTIMISTIC:
        win_sl = False
    else:
        # OHLC_PATH: low_before_high == True means O -> L -> H -> C.
        win_sl = q.low_before_high if side == OrderSide.BUY else (not q.low_before_high)

    if win_sl:
        return ExitResolution(True, sl, CloseReason.SL, False, True, True, policy)
    return ExitResolution(True, tp, CloseReason.TP, False, True, True, policy)


def resolve_same_bar_entry_exit(
    *,
    side: OrderSide,
    entry_type: OrderType,
    entry_price: Decimal,
    entry_gap_fill: bool,
    sl: Decimal | None,
    tp: Decimal | None,
    q: BarQuotes,
    policy: IntrabarPolicy,
) -> ExitResolution:
    """Resolve SL/TP on the exact bar where an entry pending order filled."""
    if sl is None and tp is None:
        return ExitResolution(False, None, None, False, False, False, None)

    # If the entry filled at bar open (gap), the entire bar body follows the fill.
    if entry_gap_fill:
        return resolve_open_position_exit(side=side, sl=sl, tp=tp, q=q, policy=policy)

    # Entry happened intrabar after open. Analyze which exits are guaranteed vs ambiguous.
    h_exit, l_exit, c_exit = (
        (q.h_bid, q.l_bid, q.c_bid) if side == OrderSide.BUY else (q.h_ask, q.l_ask, q.c_ask)
    )

    if side == OrderSide.BUY:
        sl_close = sl is not None and c_exit <= sl
        tp_close = tp is not None and c_exit >= tp
        sl_extreme = sl is not None and l_exit <= sl
        tp_extreme = tp is not None and h_exit >= tp
        is_limit_like = (
            entry_type in (OrderType.LIMIT, OrderType.STOP_LIMIT) and q.o_ask > entry_price
        )
    else:
        sl_close = sl is not None and c_exit >= sl
        tp_close = tp is not None and c_exit <= tp
        sl_extreme = sl is not None and h_exit >= sl
        tp_extreme = tp is not None and l_exit <= tp
        is_limit_like = (
            entry_type in (OrderType.LIMIT, OrderType.STOP_LIMIT) and q.o_bid < entry_price
        )

    if not sl_extreme and not tp_extreme:
        return ExitResolution(False, None, None, False, False, False, None)

    # Close-level breaches are mathematically unavoidable after trigger on any continuous path.
    if sl_close and tp_close:
        # Guard impossible simultaneous breach cleanly.
        return ExitResolution(True, sl, CloseReason.SL, False, True, True, policy)
    if sl_close and not tp_extreme:
        return ExitResolution(True, sl, CloseReason.SL, False, True, False, None)
    if tp_close and not sl_extreme:
        return ExitResolution(True, tp, CloseReason.TP, False, True, False, None)

    # Determine whether SL and TP are definitely reachable post-fill or order-ambiguous vs entry.
    # For a BUY LIMIT filled going down, SL (< entry) is along the continuation downward, while TP
    # (> entry) may have occurred before entry if O->H->L->C. For a BUY STOP filled going up,
    # TP (> entry) is along the continuation upward, while SL (< entry) may have occurred before.
    if is_limit_like:
        sl_certain_if_extreme = True
        tp_certain_if_extreme = tp_close
    else:
        sl_certain_if_extreme = sl_close
        tp_certain_if_extreme = True

    sl_reached_for_sure = sl_extreme and sl_certain_if_extreme
    tp_reached_for_sure = tp_extreme and tp_certain_if_extreme

    # If neither ambiguity exists:
    if sl_reached_for_sure and not tp_extreme:
        return ExitResolution(True, sl, CloseReason.SL, False, True, False, None)
    if tp_reached_for_sure and not sl_extreme:
        return ExitResolution(True, tp, CloseReason.TP, False, True, False, None)

    # Ambiguous intrabar timing (either both SL+TP touched, or open lies between entry and hit):
    if sl_extreme and tp_extreme:
        if policy == IntrabarPolicy.PESSIMISTIC:
            return ExitResolution(True, sl, CloseReason.SL, False, True, True, policy)
        if policy == IntrabarPolicy.OPTIMISTIC:
            return ExitResolution(True, tp, CloseReason.TP, False, True, True, policy)
        # OHLC_PATH
        if is_limit_like:
            # O->L->H->C for BUY LIMIT fills at L then could go to H; check if SL hit before bounce.
            if side == OrderSide.BUY:
                win_sl = q.low_before_high or not tp_close
            else:
                win_sl = (not q.low_before_high) or not tp_close
        else:
            # Stop entry
            if side == OrderSide.BUY:
                win_sl = (not q.low_before_high) or sl_close
            else:
                win_sl = q.low_before_high or sl_close
        if win_sl:
            return ExitResolution(True, sl, CloseReason.SL, False, True, True, policy)
        return ExitResolution(True, tp, CloseReason.TP, False, True, True, policy)

    # Exactly one extreme was touched intrabar, and its sequence relative to entry is ambiguous:
    if sl_extreme:
        # e.g., Stop entry filled while low touched SL before breakout (unless close <= SL).
        if sl_close:
            return ExitResolution(True, sl, CloseReason.SL, False, True, False, None)
        should_close = (
            policy == IntrabarPolicy.PESSIMISTIC
            or (
                policy == IntrabarPolicy.OHLC_PATH
                and (
                    (side == OrderSide.BUY and not q.low_before_high)
                    or (side == OrderSide.SELL and q.low_before_high)
                )
            )
        )
        if should_close:
            return ExitResolution(True, sl, CloseReason.SL, False, True, True, policy)
        return ExitResolution(False, None, None, False, False, True, policy)

    # tp_extreme only on a limit entry when open was between limit_px and TP:
    if tp_close:
        return ExitResolution(True, tp, CloseReason.TP, False, True, False, None)
    should_take_tp = (
        policy == IntrabarPolicy.OPTIMISTIC
        or (
            policy == IntrabarPolicy.OHLC_PATH
            and (
                (side == OrderSide.BUY and q.low_before_high)
                or (side == OrderSide.SELL and not q.low_before_high)
            )
        )
    )
    if should_take_tp:
        return ExitResolution(True, tp, CloseReason.TP, False, True, True, policy)
    return ExitResolution(False, None, None, False, False, True, policy)
