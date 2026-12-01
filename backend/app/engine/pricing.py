"""Decimal price quantization, spread models (Zero/Fixed/Session/Data), and P&L helpers."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, time
from decimal import ROUND_HALF_UP, Decimal
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

from app.engine.contracts import OrderSide
from app.engine.errors import EngineConfigError, EngineError, EngineErrorCode
from app.engine.models import (
    ZERO,
    DecimalLike,
    DistanceUnit,
    InstrumentSpec,
    SpreadUnit,
    coerce_decimal,
    decimal_to_str,
)

if TYPE_CHECKING:
    from app.engine.conversion import ConversionProvider


@runtime_checkable
class SpreadModel(Protocol):
    """Bid/ask spread model (chart prices represent bid; ask = bid + spread)."""

    @property
    def name(self) -> str:
        """Identifier name of the spread model."""
        ...

    def get_spread(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> Decimal:
        """Return spread width in quote price units, quantized to tick size."""
        ...

    def get_bid_ask(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> tuple[Decimal, Decimal]:
        """Return quantized (bid, ask) tuple where ask = bid + spread."""
        ...

    def to_dict(self) -> dict[str, Any]:
        """Serialize spread configuration for deterministic save/restore."""
        ...


def quantize_price(price: Decimal, spec: InstrumentSpec) -> Decimal:
    """Quantize a price to the instrument's decimal digits using ROUND_HALF_UP."""
    return price.quantize(spec.price_quant, rounding=ROUND_HALF_UP)


def quantize_spread(raw_spread: Decimal, spec: InstrumentSpec) -> Decimal:
    """Quantize a raw non-negative spread to spec.tick_size and spec.digits."""
    if raw_spread <= ZERO:
        return quantize_price(ZERO, spec)
    ticks = (raw_spread / spec.tick_size).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    snapped = ticks * spec.tick_size
    return quantize_price(snapped, spec)


def spread_unit_to_price(amount: Decimal, unit: SpreadUnit, spec: InstrumentSpec) -> Decimal:
    """Convert an amount in price/pips/ticks/points to quantized price width."""
    if unit == SpreadUnit.PRICE:
        raw = amount
    elif unit == SpreadUnit.PIPS:
        raw = amount * spec.pip_size
    elif unit == SpreadUnit.TICKS:
        raw = amount * spec.tick_size
    elif unit == SpreadUnit.POINTS:
        raw = amount * spec.price_quant
    else:
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG, f"Unsupported spread unit: {unit!r}"
        )
    return quantize_spread(raw, spec)


def distance_unit_to_price(
    *,
    amount: Decimal,
    unit: DistanceUnit,
    spec: InstrumentSpec,
    volume: Decimal | None = None,
    converter: ConversionProvider | None = None,
    account_currency: str = "USD",
) -> Decimal:
    """Convert a trailing/break-even distance from price/pips/ticks/points/money to price."""
    if unit == DistanceUnit.PRICE:
        return quantize_price(amount, spec)
    if unit == DistanceUnit.PIPS:
        return quantize_price(amount * spec.pip_size, spec)
    if unit == DistanceUnit.TICKS:
        return quantize_price(amount * spec.tick_size, spec)
    if unit == DistanceUnit.POINTS:
        return quantize_price(amount * spec.price_quant, spec)
    if unit == DistanceUnit.MONEY:
        if volume is None or volume <= ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                "volume must be positive when converting money distance to price.",
            )
        quote_amount = (
            converter.convert(amount, account_currency, spec.quote_currency)
            if converter is not None and account_currency != spec.quote_currency
            else amount
        )
        return quantize_price(quote_amount / (volume * spec.contract_size), spec)
    raise EngineConfigError(EngineErrorCode.INVALID_CONFIG, f"Unsupported distance unit: {unit!r}")


class ZeroSpread:
    """Default SpreadModel where spread is zero and bid == ask."""

    name: str = "zero"

    def get_spread(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> Decimal:
        """Return exact zero spread."""
        return ZERO

    def get_bid_ask(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> tuple[Decimal, Decimal]:
        """Return quantized (bid, bid) because spread is zero."""
        q_price = quantize_price(reference_price, spec)
        return q_price, q_price

    def to_dict(self) -> dict[str, Any]:
        """Serialize ZeroSpread config."""
        return {"type": "zero"}


@dataclass(frozen=True, slots=True)
class FixedSpread:
    """Constant spread configured in price units, pips, ticks, or points."""

    amount: Decimal
    unit: SpreadUnit = SpreadUnit.PRICE
    name: str = "fixed"

    def __post_init__(self) -> None:
        amt = coerce_decimal(self.amount, field_name="spread.amount")
        if amt < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"FixedSpread amount must be >= 0, got {amt}.",
            )
        object.__setattr__(self, "amount", amt)
        object.__setattr__(self, "unit", SpreadUnit(self.unit))

    @classmethod
    def from_price(cls, price: DecimalLike) -> FixedSpread:
        """Create FixedSpread expressed in quote price units (e.g. 0.30 on XAUUSD)."""
        return cls(amount=coerce_decimal(price, field_name="spread"), unit=SpreadUnit.PRICE)

    @classmethod
    def from_pips(cls, pips: DecimalLike) -> FixedSpread:
        """Create FixedSpread expressed in instrument pips."""
        return cls(amount=coerce_decimal(pips, field_name="pips"), unit=SpreadUnit.PIPS)

    @classmethod
    def from_ticks(cls, ticks: DecimalLike) -> FixedSpread:
        """Create FixedSpread expressed in instrument ticks."""
        return cls(amount=coerce_decimal(ticks, field_name="ticks"), unit=SpreadUnit.TICKS)

    @classmethod
    def from_points(cls, points: DecimalLike) -> FixedSpread:
        """Create FixedSpread expressed in minimum digit points (10^-digits)."""
        return cls(amount=coerce_decimal(points, field_name="points"), unit=SpreadUnit.POINTS)

    def get_spread(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> Decimal:
        """Return tick-quantized fixed spread width for spec."""
        return spread_unit_to_price(self.amount, self.unit, spec)

    def get_bid_ask(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> tuple[Decimal, Decimal]:
        """Return (bid, bid + spread) quantized to spec.digits."""
        q_bid = quantize_price(reference_price, spec)
        q_spread = self.get_spread(spec, reference_price)
        return q_bid, quantize_price(q_bid + q_spread, spec)

    def to_dict(self) -> dict[str, Any]:
        """Serialize FixedSpread config."""
        return {
            "type": "fixed",
            "amount": decimal_to_str(self.amount),
            "unit": self.unit.value,
        }


def _parse_utc_time(raw: time | str) -> time:
    if isinstance(raw, time):
        return raw.replace(tzinfo=None)
    parts = [int(p) for p in raw.strip().split(":")]
    if len(parts) == 2:
        return time(hour=parts[0], minute=parts[1], second=0)
    if len(parts) == 3:
        return time(hour=parts[0], minute=parts[1], second=parts[2])
    raise EngineConfigError(
        EngineErrorCode.INVALID_CONFIG,
        f"Invalid UTC window time {raw!r}; expected HH:MM or HH:MM:SS.",
    )


@dataclass(frozen=True, slots=True)
class SessionSpreadWindow:
    """Spread rule active over UTC time window [start_utc, end_utc) (supports midnight wrap)."""

    start_utc: time
    end_utc: time
    amount: Decimal
    unit: SpreadUnit = SpreadUnit.PRICE

    @classmethod
    def create(
        cls,
        *,
        start_utc: time | str,
        end_utc: time | str,
        amount: DecimalLike,
        unit: SpreadUnit | str = SpreadUnit.PRICE,
    ) -> SessionSpreadWindow:
        """Construct a SessionSpreadWindow cleanly from time strings or time objects."""
        amt = coerce_decimal(amount, field_name="window.amount")
        if amt < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG, f"Window spread must be >= 0, got {amt}."
            )
        return cls(
            start_utc=_parse_utc_time(start_utc),
            end_utc=_parse_utc_time(end_utc),
            amount=amt,
            unit=SpreadUnit(unit),
        )

    def matches(self, t_utc: time) -> bool:
        """Return True if UTC time-of-day falls inside [start_utc, end_utc)."""
        if self.start_utc <= self.end_utc:
            return self.start_utc <= t_utc < self.end_utc
        return t_utc >= self.start_utc or t_utc < self.end_utc

    def to_dict(self) -> dict[str, Any]:
        """Serialize window cleanly."""
        return {
            "start_utc": self.start_utc.strftime("%H:%M:%S"),
            "end_utc": self.end_utc.strftime("%H:%M:%S"),
            "amount": decimal_to_str(self.amount),
            "unit": self.unit.value,
        }


class SessionSpread:
    """UTC time-of-day schedule of spreads with a configured default fallback."""

    name: str = "session"

    def __init__(
        self,
        *,
        windows: Sequence[SessionSpreadWindow],
        default_amount: DecimalLike = ZERO,
        default_unit: SpreadUnit = SpreadUnit.PRICE,
    ) -> None:
        self.windows: tuple[SessionSpreadWindow, ...] = tuple(windows)
        amt = coerce_decimal(default_amount, field_name="default_amount")
        if amt < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG, f"Default spread must be >= 0, got {amt}."
            )
        self.default_amount: Decimal = amt
        self.default_unit: SpreadUnit = SpreadUnit(default_unit)

    def get_spread(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> Decimal:
        """Select window matching time_utc (or default) and quantize to spec.tick_size."""
        if time_utc is not None:
            t_only = time(time_utc.hour, time_utc.minute, time_utc.second)
            for window in self.windows:
                if window.matches(t_only):
                    return spread_unit_to_price(window.amount, window.unit, spec)
        return spread_unit_to_price(self.default_amount, self.default_unit, spec)

    def get_bid_ask(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> tuple[Decimal, Decimal]:
        """Return (bid, bid + session_spread) quantized cleanly."""
        q_bid = quantize_price(reference_price, spec)
        q_spread = self.get_spread(spec, reference_price, time_utc=time_utc)
        return q_bid, quantize_price(q_bid + q_spread, spec)

    def to_dict(self) -> dict[str, Any]:
        """Serialize SessionSpread config."""
        return {
            "type": "session",
            "default_amount": decimal_to_str(self.default_amount),
            "default_unit": self.default_unit.value,
            "windows": [w.to_dict() for w in self.windows],
        }


class DataSpread:
    """Uses bar.spread when non-null, falling back to a configured spread or model."""

    name: str = "data"

    def __init__(
        self,
        *,
        fallback_amount: DecimalLike = ZERO,
        fallback_unit: SpreadUnit = SpreadUnit.PRICE,
        fallback_model: SpreadModel | None = None,
    ) -> None:
        amt = coerce_decimal(fallback_amount, field_name="fallback_amount")
        if amt < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG, f"Fallback spread must be >= 0, got {amt}."
            )
        self.fallback_amount: Decimal = amt
        self.fallback_unit: SpreadUnit = SpreadUnit(fallback_unit)
        self.fallback_model: SpreadModel | None = fallback_model

    def get_spread(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> Decimal:
        """Return quantized bar_spread if provided, else fallback."""
        if bar_spread is not None:
            return quantize_spread(max(ZERO, bar_spread), spec)
        if self.fallback_model is not None:
            return self.fallback_model.get_spread(
                spec, reference_price, time_utc=time_utc, bar_spread=None
            )
        return spread_unit_to_price(self.fallback_amount, self.fallback_unit, spec)

    def get_bid_ask(
        self,
        spec: InstrumentSpec,
        reference_price: Decimal,
        *,
        time_utc: datetime | None = None,
        bar_spread: Decimal | None = None,
    ) -> tuple[Decimal, Decimal]:
        """Return (bid, bid + data_or_fallback_spread) quantized cleanly."""
        q_bid = quantize_price(reference_price, spec)
        q_spread = self.get_spread(spec, reference_price, time_utc=time_utc, bar_spread=bar_spread)
        return q_bid, quantize_price(q_bid + q_spread, spec)

    def to_dict(self) -> dict[str, Any]:
        """Serialize DataSpread config."""
        return {
            "type": "data",
            "fallback_amount": decimal_to_str(self.fallback_amount),
            "fallback_unit": self.fallback_unit.value,
            "fallback_model": (
                self.fallback_model.to_dict() if self.fallback_model is not None else None
            ),
        }


def spread_model_from_dict(payload: dict[str, Any] | None) -> SpreadModel:
    """Reconstruct a SpreadModel instance from serialized configuration dict."""
    if payload is None:
        return ZeroSpread()
    kind = str(payload.get("type", "zero")).lower()
    if kind == "zero":
        return ZeroSpread()
    if kind == "fixed":
        return FixedSpread(
            amount=coerce_decimal(payload["amount"], field_name="spread.amount"),
            unit=SpreadUnit(str(payload.get("unit", SpreadUnit.PRICE.value))),
        )
    if kind == "session":
        windows = [
            SessionSpreadWindow.create(
                start_utc=str(w["start_utc"]),
                end_utc=str(w["end_utc"]),
                amount=w["amount"],
                unit=w.get("unit", SpreadUnit.PRICE.value),
            )
            for w in payload.get("windows", [])
        ]
        return SessionSpread(
            windows=windows,
            default_amount=payload.get("default_amount", "0"),
            default_unit=SpreadUnit(str(payload.get("default_unit", SpreadUnit.PRICE.value))),
        )
    if kind == "data":
        raw_fb = payload.get("fallback_model")
        return DataSpread(
            fallback_amount=payload.get("fallback_amount", "0"),
            fallback_unit=SpreadUnit(str(payload.get("fallback_unit", SpreadUnit.PRICE.value))),
            fallback_model=spread_model_from_dict(raw_fb) if raw_fb else None,
        )
    raise EngineConfigError(
        EngineErrorCode.SERIALIZATION_ERROR, f"Unknown spread model type: {kind!r}"
    )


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
