"""Pure validation helpers for order placement and order/position modification."""

from __future__ import annotations

from decimal import Decimal

from app.engine.contracts import OrderSide, OrderType
from app.engine.conversion import ConversionProvider
from app.engine.errors import EngineErrorCode
from app.engine.models import (
    ZERO,
    AccountConfig,
    DecimalLike,
    InstrumentSpec,
    Order,
    Position,
    coerce_decimal,
)
from app.engine.pricing import is_valid_lot, quantize_price


def validate_sl_tp_for_price(
    *,
    side: OrderSide,
    entry_price: Decimal,
    sl: Decimal | None,
    tp: Decimal | None,
) -> tuple[EngineErrorCode, str] | None:
    """Ensure SL and TP lie on the valid side of entry_price."""
    if side == OrderSide.BUY:
        if sl is not None and sl >= entry_price:
            return (
                EngineErrorCode.INVALID_STOP_LOSS,
                f"BUY stop loss ({sl}) must be strictly below entry price ({entry_price}).",
            )
        if tp is not None and tp <= entry_price:
            return (
                EngineErrorCode.INVALID_TAKE_PROFIT,
                f"BUY take profit ({tp}) must be strictly above entry price ({entry_price}).",
            )
    else:
        if sl is not None and sl <= entry_price:
            return (
                EngineErrorCode.INVALID_STOP_LOSS,
                f"SELL stop loss ({sl}) must be strictly above entry price ({entry_price}).",
            )
        if tp is not None and tp >= entry_price:
            return (
                EngineErrorCode.INVALID_TAKE_PROFIT,
                f"SELL take profit ({tp}) must be strictly below entry price ({entry_price}).",
            )
    return None


def parse_and_quantize_optional_price(
    raw: DecimalLike | None,
    *,
    field_name: str,
    spec: InstrumentSpec,
) -> tuple[Decimal | None, tuple[EngineErrorCode, str] | None]:
    """Parse an optional positive price and quantize it to spec.digits."""
    if raw is None:
        return None, None
    try:
        dec = coerce_decimal(raw, field_name=field_name)
    except Exception as exc:
        return None, (EngineErrorCode.INVALID_PRICE, str(exc))
    if dec <= ZERO:
        return None, (
            EngineErrorCode.INVALID_PRICE,
            f"{field_name} must be positive, got {dec}.",
        )
    q_price = quantize_price(dec, spec)
    if q_price <= ZERO:
        return None, (
            EngineErrorCode.INVALID_PRICE,
            f"{field_name} quantized to non-positive price {q_price}.",
        )
    return q_price, None


def validate_new_order_inputs(
    *,
    spec: InstrumentSpec | None,
    symbol: str,
    side: OrderSide,
    order_type: OrderType,
    raw_volume: DecimalLike,
    raw_price: DecimalLike | None,
    raw_stop_price: DecimalLike | None,
    raw_limit_price: DecimalLike | None,
    raw_sl: DecimalLike | None,
    raw_tp: DecimalLike | None,
    current_bid: Decimal | None,
    current_ask: Decimal | None,
    config: AccountConfig,
    converter: ConversionProvider,
) -> tuple[
    tuple[EngineErrorCode, str] | None,
    Decimal,
    Decimal | None,
    Decimal | None,
    Decimal | None,
    Decimal | None,
    Decimal | None,
    Decimal,
]:
    """Validate an incoming order specification and return normalized quantized fields.

    Returns ``(error, volume, price, stop_price, limit_price, sl, tp, entry_ref_price)``.
    """
    if spec is None:
        return (
            (EngineErrorCode.UNKNOWN_SYMBOL, f"Unknown symbol: {symbol!r}."),
            ZERO,
            None,
            None,
            None,
            None,
            None,
            ZERO,
        )

    if not converter.has_rate(spec.quote_currency, config.currency):
        return (
            (
                EngineErrorCode.MISSING_CONVERSION_RATE,
                f"Missing conversion rate from {spec.quote_currency} to {config.currency}.",
            ),
            ZERO,
            None,
            None,
            None,
            None,
            None,
            ZERO,
        )

    if current_bid is None or current_ask is None:
        return (
            (
                EngineErrorCode.MISSING_MARKET_PRICE,
                f"No market bar processed yet for symbol {spec.symbol}.",
            ),
            ZERO,
            None,
            None,
            None,
            None,
            None,
            ZERO,
        )

    try:
        volume = coerce_decimal(raw_volume, field_name="volume")
    except Exception as exc:
        return (
            (EngineErrorCode.INVALID_VOLUME, str(exc)),
            ZERO,
            None,
            None,
            None,
            None,
            None,
            ZERO,
        )

    if not is_valid_lot(volume, spec):
        return (
            (
                EngineErrorCode.INVALID_VOLUME,
                (
                    f"Volume {volume} for {spec.symbol} violates lot bounds "
                    f"[{spec.lot_min}, {spec.lot_max}] or step {spec.lot_step}."
                ),
            ),
            volume,
            None,
            None,
            None,
            None,
            None,
            ZERO,
        )

    price, err = parse_and_quantize_optional_price(raw_price, field_name="price", spec=spec)
    if err is not None:
        return err, volume, None, None, None, None, None, ZERO

    stop_price, err = parse_and_quantize_optional_price(
        raw_stop_price, field_name="stop_price", spec=spec
    )
    if err is not None:
        return err, volume, price, None, None, None, None, ZERO

    limit_price, err = parse_and_quantize_optional_price(
        raw_limit_price, field_name="limit_price", spec=spec
    )
    if err is not None:
        return err, volume, price, stop_price, None, None, None, ZERO

    sl, err = parse_and_quantize_optional_price(raw_sl, field_name="sl", spec=spec)
    if err is not None:
        return err, volume, price, stop_price, limit_price, None, None, ZERO

    tp, err = parse_and_quantize_optional_price(raw_tp, field_name="tp", spec=spec)
    if err is not None:
        return err, volume, price, stop_price, limit_price, sl, None, ZERO

    market_ref = current_ask if side == OrderSide.BUY else current_bid
    entry_ref: Decimal

    if order_type == OrderType.MARKET:
        entry_ref = market_ref
    elif order_type == OrderType.LIMIT:
        if price is None:
            return (
                (EngineErrorCode.INVALID_PRICE, "LIMIT order requires price."),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        if side == OrderSide.BUY and price >= current_ask:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    f"BUY LIMIT price ({price}) must be below current ask ({current_ask}).",
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        if side == OrderSide.SELL and price <= current_bid:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    f"SELL LIMIT price ({price}) must be above current bid ({current_bid}).",
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        entry_ref = price
    elif order_type == OrderType.STOP:
        if price is None:
            return (
                (EngineErrorCode.INVALID_PRICE, "STOP order requires price."),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        if side == OrderSide.BUY and price <= current_ask:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    f"BUY STOP price ({price}) must be above current ask ({current_ask}).",
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        if side == OrderSide.SELL and price >= current_bid:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    f"SELL STOP price ({price}) must be below current bid ({current_bid}).",
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        entry_ref = price
    elif order_type == OrderType.STOP_LIMIT:
        if stop_price is None or limit_price is None:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    "STOP_LIMIT order requires both stop_price and limit_price.",
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        if side == OrderSide.BUY and stop_price <= current_ask:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    (
                        f"BUY STOP_LIMIT stop_price ({stop_price}) must be above "
                        f"current ask ({current_ask})."
                    ),
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        if side == OrderSide.SELL and stop_price >= current_bid:
            return (
                (
                    EngineErrorCode.INVALID_PRICE,
                    (
                        f"SELL STOP_LIMIT stop_price ({stop_price}) must be below "
                        f"current bid ({current_bid})."
                    ),
                ),
                volume,
                price,
                stop_price,
                limit_price,
                sl,
                tp,
                ZERO,
            )
        entry_ref = limit_price
    else:
        return (
            (EngineErrorCode.INVALID_ORDER, f"Unsupported order type: {order_type!r}."),
            volume,
            price,
            stop_price,
            limit_price,
            sl,
            tp,
            ZERO,
        )

    if order_type == OrderType.MARKET:
        sl_ref = current_bid if side == OrderSide.BUY else current_ask
        tp_ref = entry_ref
        sl_err = validate_sl_tp_for_price(side=side, entry_price=sl_ref, sl=sl, tp=None)
        if sl_err is not None:
            return sl_err, volume, price, stop_price, limit_price, sl, tp, entry_ref
        tp_err = validate_sl_tp_for_price(side=side, entry_price=tp_ref, sl=None, tp=tp)
        if tp_err is not None:
            return tp_err, volume, price, stop_price, limit_price, sl, tp, entry_ref
    else:
        sl_tp_err = validate_sl_tp_for_price(side=side, entry_price=entry_ref, sl=sl, tp=tp)
        if sl_tp_err is not None:
            return sl_tp_err, volume, price, stop_price, limit_price, sl, tp, entry_ref

    return None, volume, price, stop_price, limit_price, sl, tp, entry_ref


def validate_modify_pending_order(
    *,
    order: Order,
    spec: InstrumentSpec,
    current_bid: Decimal,
    current_ask: Decimal,
    new_price: Decimal | None,
    new_stop_price: Decimal | None,
    new_limit_price: Decimal | None,
    new_sl: Decimal | None,
    new_tp: Decimal | None,
) -> tuple[EngineErrorCode, str] | None:
    """Validate edits to a resting pending order against current market prices."""
    if order.type == OrderType.LIMIT:
        assert new_price is not None
        if order.side == OrderSide.BUY and new_price >= current_ask:
            return (
                EngineErrorCode.INVALID_PRICE,
                f"BUY LIMIT price ({new_price}) must be below current ask ({current_ask}).",
            )
        if order.side == OrderSide.SELL and new_price <= current_bid:
            return (
                EngineErrorCode.INVALID_PRICE,
                f"SELL LIMIT price ({new_price}) must be above current bid ({current_bid}).",
            )
        entry_ref = new_price
    elif order.type == OrderType.STOP:
        assert new_price is not None
        if order.side == OrderSide.BUY and new_price <= current_ask:
            return (
                EngineErrorCode.INVALID_PRICE,
                f"BUY STOP price ({new_price}) must be above current ask ({current_ask}).",
            )
        if order.side == OrderSide.SELL and new_price >= current_bid:
            return (
                EngineErrorCode.INVALID_PRICE,
                f"SELL STOP price ({new_price}) must be below current bid ({current_bid}).",
            )
        entry_ref = new_price
    elif order.type == OrderType.STOP_LIMIT:
        assert new_stop_price is not None and new_limit_price is not None
        if not order.stop_triggered:
            if order.side == OrderSide.BUY and new_stop_price <= current_ask:
                return (
                    EngineErrorCode.INVALID_PRICE,
                    (
                        f"BUY STOP_LIMIT stop_price ({new_stop_price}) must be above "
                        f"current ask ({current_ask})."
                    ),
                )
            if order.side == OrderSide.SELL and new_stop_price >= current_bid:
                return (
                    EngineErrorCode.INVALID_PRICE,
                    (
                        f"SELL STOP_LIMIT stop_price ({new_stop_price}) must be below "
                        f"current bid ({current_bid})."
                    ),
                )
        else:
            if order.side == OrderSide.BUY and new_limit_price >= current_ask:
                return (
                    EngineErrorCode.INVALID_PRICE,
                    (
                        f"Triggered BUY STOP_LIMIT limit_price ({new_limit_price}) must be "
                        f"below current ask ({current_ask})."
                    ),
                )
            if order.side == OrderSide.SELL and new_limit_price <= current_bid:
                return (
                    EngineErrorCode.INVALID_PRICE,
                    (
                        f"Triggered SELL STOP_LIMIT limit_price ({new_limit_price}) must be "
                        f"above current bid ({current_bid})."
                    ),
                )
        entry_ref = new_limit_price
    else:
        return (EngineErrorCode.ORDER_NOT_PENDING, "Market orders cannot be modified.")

    return validate_sl_tp_for_price(
        side=order.side,
        entry_price=entry_ref,
        sl=new_sl,
        tp=new_tp,
    )


def validate_modify_position(
    *,
    position: Position,
    current_bid: Decimal,
    current_ask: Decimal,
    new_sl: Decimal | None,
    new_tp: Decimal | None,
) -> tuple[EngineErrorCode, str] | None:
    """Ensure SL/TP edits on an open position are valid relative to current market price."""
    exit_ref = current_bid if position.side == OrderSide.BUY else current_ask
    return validate_sl_tp_for_price(
        side=position.side,
        entry_price=exit_ref,
        sl=new_sl,
        tp=new_tp,
    )
