"""Decimal price quantization, spread abstraction, and instrument P&L/pip math."""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Protocol, runtime_checkable

from app.engine.contracts import OrderSide
from app.engine.errors import EngineError, EngineErrorCode
from app.engine.models import ZERO, InstrumentSpec


@runtime_checkable
class SpreadModel(Protocol):
    """Bid/ask spread abstraction (Phase 4A uses ZeroSpread; 4B plugs in broker spreads)."""

    name: str

    def get_spread(self, spec: InstrumentSpec, reference_price: Decimal) -> Decimal:
        """Return the spread width in quote price units for an instrument at reference_price."""
        ...

    def get_bid_ask(
        self, spec: InstrumentSpec, reference_price: Decimal
    ) -> tuple[Decimal, Decimal]:
        """Return (bid, ask) prices quantized to spec.digits around reference_price."""
        ...


class ZeroSpread:
    """Default Phase 4A SpreadModel where bid == ask == reference price."""

    name: str = "zero"

    def get_spread(self, spec: InstrumentSpec, reference_price: Decimal) -> Decimal:
        """Return exact zero spread."""
        return ZERO

    def get_bid_ask(
        self, spec: InstrumentSpec, reference_price: Decimal
    ) -> tuple[Decimal, Decimal]:
        """Return quantized (mid, mid) because zero spread is active in Phase 4A."""
        q_price = quantize_price(reference_price, spec)
        return q_price, q_price


def quantize_price(price: Decimal, spec: InstrumentSpec) -> Decimal:
    """Quantize a price to the instrument's decimal digits using ROUND_HALF_UP."""
    return price.quantize(spec.price_quant, rounding=ROUND_HALF_UP)


def quantize_lot(volume: Decimal, spec: InstrumentSpec) -> Decimal:
    """Quantize a lot size to the nearest lot_step multiple relative to zero."""
    if spec.lot_step <= ZERO:
        raise EngineError(
            EngineErrorCode.INVALID_CONFIG,
            f"Instrument {spec.symbol} has non-positive lot_step {spec.lot_step}.",
        )
    steps = (volume / spec.lot_step).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return (steps * spec.lot_step).quantize(spec.lot_step.normalize(), rounding=ROUND_HALF_UP)


def is_valid_lot(volume: Decimal, spec: InstrumentSpec) -> bool:
    """Check whether volume satisfies lot_min <= volume <= lot_max and aligns to lot_step."""
    if volume <= ZERO or volume < spec.lot_min or volume > spec.lot_max:
        return False
    offset = volume - spec.lot_min
    return (offset % spec.lot_step) == ZERO


def calculate_raw_pnl_quote(
    *,
    side: OrderSide,
    open_price: Decimal,
    exit_price: Decimal,
    volume: Decimal,
    contract_size: Decimal,
) -> Decimal:
    """Compute exact unrounded P&L in the instrument's quote currency."""
    price_diff = (exit_price - open_price) if side == OrderSide.BUY else (open_price - exit_price)
    return price_diff * volume * contract_size


def price_to_pips(price_delta: Decimal, spec: InstrumentSpec) -> Decimal:
    """Convert a signed price delta into pips using instrument pip_size."""
    return price_delta / spec.pip_size


def price_to_ticks(price_delta: Decimal, spec: InstrumentSpec) -> Decimal:
    """Convert a signed price delta into ticks using instrument tick_size."""
    return price_delta / spec.tick_size


def pip_value_quote(volume: Decimal, spec: InstrumentSpec) -> Decimal:
    """Return value of 1 pip movement in quote currency for the given lot volume."""
    return volume * spec.contract_size * spec.pip_size


def tick_value_quote(volume: Decimal, spec: InstrumentSpec) -> Decimal:
    """Return value of 1 tick movement in quote currency for the given lot volume."""
    return volume * spec.contract_size * spec.tick_size
