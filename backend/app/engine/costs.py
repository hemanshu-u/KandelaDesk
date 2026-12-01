"""Deterministic trading costs and margin safety config models."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from enum import StrEnum
from typing import Any, Protocol, runtime_checkable

from app.core.anchors import (
    DailyCandleAnchor,
    default_daily_candle_anchor,
    parse_daily_candle_anchor,
)
from app.engine.contracts import OrderSide
from app.engine.conversion import ConversionProvider
from app.engine.errors import EngineConfigError, EngineErrorCode
from app.engine.models import (
    ZERO,
    DecimalLike,
    InstrumentSpec,
    SpreadUnit,
    StopOutOrder,
    coerce_decimal,
    decimal_to_str,
    optional_decimal_from_dict,
)
from app.engine.pricing import quantize_spread, spread_unit_to_price
from app.instruments.models import AssetClass

_HALF = Decimal("0.5")
_HUNDRED = Decimal("100")


# ----------------------------------------------------------------------
# Commissions
# ----------------------------------------------------------------------
class CommissionMode(StrEnum):
    """Supported commission fee structures."""

    PER_LOT_PER_SIDE = "per_lot_per_side"
    PER_LOT_ROUND_TURN = "per_lot_round_turn"
    PERCENT_OF_NOTIONAL = "percent_of_notional"


class RoundTurnTiming(StrEnum):
    """When per-lot round-turn commission is billed."""

    HALF_OPEN_HALF_CLOSE = "half_open_half_close"
    ALL_AT_CLOSE = "all_at_close"


@runtime_checkable
class CommissionModel(Protocol):
    """Commission billing contract returning account-currency charges (non-negative)."""

    @property
    def name(self) -> str:
        """Identifier name of the commission model."""
        ...

    def open_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Compute opening leg commission in account currency (unquantized)."""
        ...

    def close_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Compute closing leg commission for closed volume in account currency."""
        ...

    def check_currency_available(
        self, *, spec: InstrumentSpec, account_currency: str, converter: ConversionProvider
    ) -> bool:
        """Verify fixed conversion path exists if commission uses a non-account currency."""
        ...

    def to_dict(self) -> dict[str, Any]:
        """Serialize commission model config."""
        ...


class ZeroCommission:
    """Default zero-commission model matching Phase 4A behavior."""

    name: str = "zero"

    def open_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Return exact zero."""
        return ZERO

    def close_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Return exact zero."""
        return ZERO

    def check_currency_available(
        self, *, spec: InstrumentSpec, account_currency: str, converter: ConversionProvider
    ) -> bool:
        """Always available."""
        return True

    def to_dict(self) -> dict[str, Any]:
        """Serialize ZeroCommission."""
        return {"type": "zero"}


@dataclass(frozen=True, slots=True)
class FixedPerLotCommission:
    """Per-lot commission supporting per-side or round-turn billing and custom currency."""

    amount: Decimal
    mode: CommissionMode = CommissionMode.PER_LOT_PER_SIDE
    round_turn_timing: RoundTurnTiming = RoundTurnTiming.HALF_OPEN_HALF_CLOSE
    currency: str | None = None
    name: str = "fixed_per_lot"

    def __post_init__(self) -> None:
        amt = coerce_decimal(self.amount, field_name="commission.amount")
        if amt < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Commission amount must be >= 0, got {amt}.",
            )
        mode_val = CommissionMode(self.mode)
        if mode_val == CommissionMode.PERCENT_OF_NOTIONAL:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                "Use PercentNotionalCommission for percent_of_notional mode.",
            )
        object.__setattr__(self, "amount", amt)
        object.__setattr__(self, "mode", mode_val)
        object.__setattr__(
            self, "round_turn_timing", RoundTurnTiming(self.round_turn_timing)
        )
        if self.currency is not None:
            cleaned = self.currency.strip().upper()
            object.__setattr__(self, "currency", cleaned or None)

    def check_currency_available(
        self, *, spec: InstrumentSpec, account_currency: str, converter: ConversionProvider
    ) -> bool:
        """Check whether configured fee currency converts to account_currency."""
        if self.currency is None or self.currency == account_currency:
            return True
        return converter.has_rate(self.currency, account_currency)

    def _convert_fee(
        self, raw_fee: Decimal, account_currency: str, converter: ConversionProvider
    ) -> Decimal:
        if raw_fee == ZERO or self.currency is None or self.currency == account_currency:
            return raw_fee
        return converter.convert(raw_fee, self.currency, account_currency)

    def open_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Compute opening commission in account currency."""
        if self.amount == ZERO:
            return ZERO
        if self.mode == CommissionMode.PER_LOT_PER_SIDE:
            return self._convert_fee(self.amount * volume, account_currency, converter)
        if self.round_turn_timing == RoundTurnTiming.ALL_AT_CLOSE:
            return ZERO
        return self._convert_fee(self.amount * volume * _HALF, account_currency, converter)

    def close_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Compute closing leg commission for closed volume."""
        if self.amount == ZERO:
            return ZERO
        if self.mode == CommissionMode.PER_LOT_PER_SIDE:
            return self._convert_fee(self.amount * volume, account_currency, converter)
        if self.round_turn_timing == RoundTurnTiming.ALL_AT_CLOSE:
            return self._convert_fee(self.amount * volume, account_currency, converter)
        return self._convert_fee(self.amount * volume * _HALF, account_currency, converter)

    def to_dict(self) -> dict[str, Any]:
        """Serialize FixedPerLotCommission config."""
        return {
            "type": "fixed_per_lot",
            "amount": decimal_to_str(self.amount),
            "mode": self.mode.value,
            "round_turn_timing": self.round_turn_timing.value,
            "currency": self.currency,
        }


@dataclass(frozen=True, slots=True)
class PercentNotionalCommission:
    """Commission expressed as a percentage of notional trade value (e.g. 0.01 = 1 bps)."""

    percent: Decimal
    per_side: bool = True
    name: str = "percent_of_notional"

    def __post_init__(self) -> None:
        pct = coerce_decimal(self.percent, field_name="commission.percent")
        if pct < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Commission percent must be >= 0, got {pct}.",
            )
        object.__setattr__(self, "percent", pct)

    def check_currency_available(
        self, *, spec: InstrumentSpec, account_currency: str, converter: ConversionProvider
    ) -> bool:
        """Quote currency is already validated on order placement."""
        return converter.has_rate(spec.quote_currency, account_currency)

    def _calc(
        self,
        *,
        spec: InstrumentSpec,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        if self.percent == ZERO:
            return ZERO
        notional_quote = volume * spec.contract_size * price
        fee_quote = (notional_quote * self.percent) / _HUNDRED
        if spec.quote_currency == account_currency:
            return fee_quote
        return converter.convert(fee_quote, spec.quote_currency, account_currency)

    def open_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Charge notional percentage on open if per_side is True, else 0."""
        if not self.per_side:
            return ZERO
        return self._calc(
            spec=spec,
            volume=volume,
            price=price,
            account_currency=account_currency,
            converter=converter,
        )

    def close_commission(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Charge notional percentage on close slice."""
        return self._calc(
            spec=spec,
            volume=volume,
            price=price,
            account_currency=account_currency,
            converter=converter,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize PercentNotionalCommission config."""
        return {
            "type": "percent_of_notional",
            "percent": decimal_to_str(self.percent),
            "per_side": self.per_side,
        }


def commission_model_from_dict(payload: dict[str, Any] | None) -> CommissionModel:
    """Reconstruct CommissionModel from serialized dict."""
    if payload is None:
        return ZeroCommission()
    kind = str(payload.get("type", "zero")).lower()
    if kind == "zero":
        return ZeroCommission()
    if kind == "fixed_per_lot":
        return FixedPerLotCommission(
            amount=coerce_decimal(payload["amount"], field_name="commission.amount"),
            mode=CommissionMode(str(payload.get("mode", CommissionMode.PER_LOT_PER_SIDE.value))),
            round_turn_timing=RoundTurnTiming(
                str(payload.get("round_turn_timing", RoundTurnTiming.HALF_OPEN_HALF_CLOSE.value))
            ),
            currency=payload.get("currency"),
        )
    if kind == "percent_of_notional":
        return PercentNotionalCommission(
            percent=coerce_decimal(payload["percent"], field_name="commission.percent"),
            per_side=bool(payload.get("per_side", True)),
        )
    raise EngineConfigError(
        EngineErrorCode.SERIALIZATION_ERROR, f"Unknown commission model type: {kind!r}"
    )


# ----------------------------------------------------------------------
# Slippage
# ----------------------------------------------------------------------
@runtime_checkable
class SlippageModel(Protocol):
    """Deterministic adverse slippage model (applied to market, stop, stop-limit, SL fills)."""

    @property
    def name(self) -> str:
        """Identifier name of the slippage model."""
        ...

    def get_slippage(
        self,
        *,
        spec: InstrumentSpec,
        bar_range: Decimal,
    ) -> Decimal:
        """Return non-negative adverse price distance quantized to spec.tick_size."""
        ...

    def to_dict(self) -> dict[str, Any]:
        """Serialize slippage config."""
        ...


class ZeroSlippage:
    """Default zero-slippage model matching Phase 4A."""

    name: str = "zero"

    def get_slippage(self, *, spec: InstrumentSpec, bar_range: Decimal) -> Decimal:
        """Return exact zero."""
        return ZERO

    def to_dict(self) -> dict[str, Any]:
        """Serialize ZeroSlippage."""
        return {"type": "zero"}


@dataclass(frozen=True, slots=True)
class FixedSlippage:
    """Constant deterministic adverse slippage in price, pips, ticks, or points."""

    amount: Decimal
    unit: SpreadUnit = SpreadUnit.PRICE
    name: str = "fixed"

    def __post_init__(self) -> None:
        amt = coerce_decimal(self.amount, field_name="slippage.amount")
        if amt < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG, f"FixedSlippage must be >= 0, got {amt}."
            )
        object.__setattr__(self, "amount", amt)
        object.__setattr__(self, "unit", SpreadUnit(self.unit))

    def get_slippage(self, *, spec: InstrumentSpec, bar_range: Decimal) -> Decimal:
        """Return fixed slippage in quote price units quantized to tick size."""
        return spread_unit_to_price(self.amount, self.unit, spec)

    def to_dict(self) -> dict[str, Any]:
        """Serialize FixedSlippage."""
        return {
            "type": "fixed",
            "amount": decimal_to_str(self.amount),
            "unit": self.unit.value,
        }


@dataclass(frozen=True, slots=True)
class RangeProportionalSlippage:
    """Deterministic adverse slippage proportional to current bar range (H - L), capped."""

    fraction: Decimal
    max_amount: Decimal | None = None
    max_unit: SpreadUnit = SpreadUnit.PRICE
    name: str = "range_proportional"

    def __post_init__(self) -> None:
        frac = coerce_decimal(self.fraction, field_name="slippage.fraction")
        if frac < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG, f"Slippage fraction must be >= 0, got {frac}."
            )
        object.__setattr__(self, "fraction", frac)
        if self.max_amount is not None:
            cap = coerce_decimal(self.max_amount, field_name="slippage.max_amount")
            if cap < ZERO:
                raise EngineConfigError(
                    EngineErrorCode.INVALID_CONFIG,
                    f"Slippage max_amount must be >= 0, got {cap}.",
                )
            object.__setattr__(self, "max_amount", cap)
        object.__setattr__(self, "max_unit", SpreadUnit(self.max_unit))

    def get_slippage(self, *, spec: InstrumentSpec, bar_range: Decimal) -> Decimal:
        """Compute bar_range * fraction capped at max_amount and quantized to tick size."""
        raw = max(ZERO, bar_range) * self.fraction
        q_raw = quantize_spread(raw, spec)
        if self.max_amount is not None:
            cap = spread_unit_to_price(self.max_amount, self.max_unit, spec)
            return min(q_raw, cap)
        return q_raw

    def to_dict(self) -> dict[str, Any]:
        """Serialize RangeProportionalSlippage."""
        return {
            "type": "range_proportional",
            "fraction": decimal_to_str(self.fraction),
            "max_amount": decimal_to_str(self.max_amount),
            "max_unit": self.max_unit.value,
        }


def slippage_model_from_dict(payload: dict[str, Any] | None) -> SlippageModel:
    """Reconstruct SlippageModel from serialized dict."""
    if payload is None:
        return ZeroSlippage()
    kind = str(payload.get("type", "zero")).lower()
    if kind == "zero":
        return ZeroSlippage()
    if kind == "fixed":
        return FixedSlippage(
            amount=coerce_decimal(payload["amount"], field_name="slippage.amount"),
            unit=SpreadUnit(str(payload.get("unit", SpreadUnit.PRICE.value))),
        )
    if kind == "range_proportional":
        return RangeProportionalSlippage(
            fraction=coerce_decimal(payload["fraction"], field_name="slippage.fraction"),
            max_amount=optional_decimal_from_dict(
                payload.get("max_amount"), field_name="slippage.max_amount"
            ),
            max_unit=SpreadUnit(str(payload.get("max_unit", SpreadUnit.PRICE.value))),
        )
    raise EngineConfigError(
        EngineErrorCode.SERIALIZATION_ERROR, f"Unknown slippage model type: {kind!r}"
    )


# ----------------------------------------------------------------------
# Overnight Swap, Margin Call & Stop-Out Configs
# ----------------------------------------------------------------------
class SwapUnit(StrEnum):
    """Unit for expressing long/short overnight swap financing rates."""

    MONEY_PER_LOT = "money_per_lot"
    POINTS = "points"
    PIPS = "pips"


@dataclass(frozen=True, slots=True)
class SwapRate:
    """Long and short overnight rollover rates per 1-day night."""

    long_rate: Decimal
    short_rate: Decimal
    unit: SwapUnit = SwapUnit.MONEY_PER_LOT
    currency: str | None = None
    triple_swap_weekday: int | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "long_rate", coerce_decimal(self.long_rate, field_name="swap.long_rate")
        )
        object.__setattr__(
            self, "short_rate", coerce_decimal(self.short_rate, field_name="swap.short_rate")
        )
        object.__setattr__(self, "unit", SwapUnit(self.unit))
        if self.currency is not None:
            cleaned = self.currency.strip().upper()
            object.__setattr__(self, "currency", cleaned or None)
        if self.triple_swap_weekday is not None and not (0 <= self.triple_swap_weekday <= 6):
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"triple_swap_weekday must be 0..6, got {self.triple_swap_weekday}.",
            )

    def to_dict(self) -> dict[str, Any]:
        """Serialize SwapRate cleanly."""
        return {
            "long_rate": decimal_to_str(self.long_rate),
            "short_rate": decimal_to_str(self.short_rate),
            "unit": self.unit.value,
            "currency": self.currency,
            "triple_swap_weekday": self.triple_swap_weekday,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> SwapRate:
        """Reconstruct SwapRate from dict."""
        return cls(
            long_rate=coerce_decimal(payload["long_rate"], field_name="swap.long_rate"),
            short_rate=coerce_decimal(payload["short_rate"], field_name="swap.short_rate"),
            unit=SwapUnit(str(payload.get("unit", SwapUnit.MONEY_PER_LOT.value))),
            currency=payload.get("currency"),
            triple_swap_weekday=payload.get("triple_swap_weekday"),
        )


@dataclass(slots=True)
class SwapConfig:
    """Overnight swap configuration evaluated at DailyCandleAnchor rollovers."""

    enabled: bool = False
    anchor: DailyCandleAnchor | None = None
    default_rate: SwapRate | None = None
    per_symbol: Mapping[str, SwapRate] = field(default_factory=dict)
    triple_swap_weekday: int | None = 2  # Wednesday (0=Mon .. 6=Sun)
    charge_weekends: bool | None = None  # None => False non-crypto, True crypto

    def __post_init__(self) -> None:
        if self.triple_swap_weekday is not None and not (0 <= self.triple_swap_weekday <= 6):
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"triple_swap_weekday must be 0..6, got {self.triple_swap_weekday}.",
            )
        self.per_symbol = {str(k).strip(): v for k, v in self.per_symbol.items()}

    def resolved_anchor(self, fallback_anchor: DailyCandleAnchor | None) -> DailyCandleAnchor:
        """Return effective swap rollover anchor."""
        if self.anchor is not None:
            return self.anchor
        return fallback_anchor if fallback_anchor is not None else default_daily_candle_anchor()

    def rate_for_symbol(self, symbol: str) -> SwapRate | None:
        """Return SwapRate for symbol or default_rate if configured."""
        return self.per_symbol.get(symbol, self.default_rate)

    def effective_triple_weekday(self, spec: InstrumentSpec, rate: SwapRate) -> int | None:
        """Return triple-swap weekday for instrument (None disables triple swap e.g. crypto)."""
        if rate.triple_swap_weekday is not None:
            return rate.triple_swap_weekday
        if spec.asset_class == AssetClass.CRYPTO:
            return None
        return self.triple_swap_weekday

    def should_charge_weekends(self, spec: InstrumentSpec) -> bool:
        """Return True if Saturday/Sunday rollovers should charge."""
        if self.charge_weekends is not None:
            return self.charge_weekends
        return spec.asset_class == AssetClass.CRYPTO

    def to_dict(self) -> dict[str, Any]:
        """Serialize SwapConfig cleanly."""
        return {
            "enabled": self.enabled,
            "anchor": (
                {"tz": self.anchor.tz, "time": self.anchor.time} if self.anchor else None
            ),
            "default_rate": self.default_rate.to_dict() if self.default_rate else None,
            "per_symbol": {sym: rate.to_dict() for sym, rate in sorted(self.per_symbol.items())},
            "triple_swap_weekday": self.triple_swap_weekday,
            "charge_weekends": self.charge_weekends,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any] | None) -> SwapConfig:
        """Reconstruct SwapConfig from dict."""
        if payload is None:
            return cls()
        raw_anchor = payload.get("anchor")
        return cls(
            enabled=bool(payload.get("enabled", False)),
            anchor=parse_daily_candle_anchor(raw_anchor) if raw_anchor else None,
            default_rate=(
                SwapRate.from_dict(payload["default_rate"])
                if payload.get("default_rate")
                else None
            ),
            per_symbol={
                str(sym): SwapRate.from_dict(r)
                for sym, r in payload.get("per_symbol", {}).items()
            },
            triple_swap_weekday=payload.get("triple_swap_weekday", 2),
            charge_weekends=payload.get("charge_weekends"),
        )


def compute_swap_amount_account(
    *,
    rate: SwapRate,
    spec: InstrumentSpec,
    side: OrderSide,
    volume: Decimal,
    nights: int,
    account_currency: str,
    converter: ConversionProvider,
) -> Decimal:
    """Compute signed swap credit/debit in account currency (unquantized)."""
    if nights <= 0:
        return ZERO
    daily_rate = rate.long_rate if side == OrderSide.BUY else rate.short_rate
    if daily_rate == ZERO:
        return ZERO
    total_units = Decimal(nights) * volume
    if rate.unit == SwapUnit.MONEY_PER_LOT:
        raw_money = daily_rate * total_units
        src_ccy = rate.currency or account_currency
        if src_ccy == account_currency:
            return raw_money
        return converter.convert(raw_money, src_ccy, account_currency)
    if rate.unit == SwapUnit.POINTS:
        raw_quote = daily_rate * spec.price_quant * total_units * spec.contract_size
    elif rate.unit == SwapUnit.PIPS:
        raw_quote = daily_rate * spec.pip_size * total_units * spec.contract_size
    else:
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG, f"Unsupported swap unit: {rate.unit!r}"
        )
    if spec.quote_currency == account_currency:
        return raw_quote
    return converter.convert(raw_quote, spec.quote_currency, account_currency)


def compute_adverse_slippage_price(
    *,
    action_side: OrderSide,
    trigger_price: Decimal,
    slippage_price: Decimal,
    spec: InstrumentSpec,
) -> Decimal:
    """Apply non-negative slippage adversarially (higher on buy execution, lower on sell)."""
    if slippage_price <= ZERO:
        return trigger_price
    adjusted = (
        trigger_price + slippage_price
        if action_side == OrderSide.BUY
        else trigger_price - slippage_price
    )
    snapped = adjusted.quantize(spec.price_quant, rounding=ROUND_HALF_UP)
    return max(spec.price_quant, snapped)


@dataclass(frozen=True, slots=True)
class MarginCallConfig:
    """Optional margin-call alert threshold (disabled by default)."""

    enabled: bool = False
    level: Decimal = Decimal("1.00")  # Ratio equity / used_margin (1.00 == 100%)

    def __post_init__(self) -> None:
        lvl = coerce_decimal(self.level, field_name="margin_call.level")
        if lvl < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Margin call level must be >= 0, got {lvl}.",
            )
        object.__setattr__(self, "level", lvl)

    @classmethod
    def from_percent(cls, percent: DecimalLike, *, enabled: bool = True) -> MarginCallConfig:
        """Create MarginCallConfig from percentage (e.g. 100 => ratio 1.00)."""
        return cls(
            enabled=enabled,
            level=coerce_decimal(percent, field_name="margin_call.percent") / _HUNDRED,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize MarginCallConfig."""
        return {"enabled": self.enabled, "level": decimal_to_str(self.level)}

    @classmethod
    def from_dict(cls, payload: dict[str, Any] | None) -> MarginCallConfig:
        """Reconstruct MarginCallConfig from dict."""
        if payload is None:
            return cls()
        return cls(
            enabled=bool(payload.get("enabled", False)),
            level=coerce_decimal(payload.get("level", "1.00"), field_name="margin_call.level"),
        )


@dataclass(frozen=True, slots=True)
class StopOutConfig:
    """Optional forced liquidation threshold and liquidation rule (disabled by default)."""

    enabled: bool = False
    level: Decimal = Decimal("0.50")  # Ratio equity / used_margin (0.50 == 50%)
    order: StopOutOrder = StopOutOrder.LARGEST_LOSS_FIRST
    cancel_pending_orders: bool = True

    def __post_init__(self) -> None:
        lvl = coerce_decimal(self.level, field_name="stop_out.level")
        if lvl < ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG, f"Stop-out level must be >= 0, got {lvl}."
            )
        object.__setattr__(self, "level", lvl)
        object.__setattr__(self, "order", StopOutOrder(self.order))

    @classmethod
    def from_percent(
        cls,
        percent: DecimalLike,
        *,
        enabled: bool = True,
        order: StopOutOrder = StopOutOrder.LARGEST_LOSS_FIRST,
        cancel_pending_orders: bool = True,
    ) -> StopOutConfig:
        """Create StopOutConfig from percentage (e.g. 50 => ratio 0.50)."""
        return cls(
            enabled=enabled,
            level=coerce_decimal(percent, field_name="stop_out.percent") / _HUNDRED,
            order=order,
            cancel_pending_orders=cancel_pending_orders,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize StopOutConfig."""
        return {
            "enabled": self.enabled,
            "level": decimal_to_str(self.level),
            "order": self.order.value,
            "cancel_pending_orders": self.cancel_pending_orders,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any] | None) -> StopOutConfig:
        """Reconstruct StopOutConfig from dict."""
        if payload is None:
            return cls()
        return cls(
            enabled=bool(payload.get("enabled", False)),
            level=coerce_decimal(payload.get("level", "0.50"), field_name="stop_out.level"),
            order=StopOutOrder(str(payload.get("order", StopOutOrder.LARGEST_LOSS_FIRST.value))),
            cancel_pending_orders=bool(payload.get("cancel_pending_orders", True)),
        )
