"""Typed Decimal-first domain models for the Phase 4A headless trading engine."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from enum import StrEnum
from typing import TYPE_CHECKING, Any

from app.core.timeframes import ensure_utc, format_iso_utc, parse_iso_utc
from app.engine.contracts import OrderSide, OrderType
from app.engine.errors import EngineConfigError, EngineError, EngineErrorCode
from app.instruments.models import Instrument, MarginMode
from app.providers.models import Bar

if TYPE_CHECKING:
    from app.engine.conversion import ConversionProvider
    from app.engine.margin import MarginModel
    from app.engine.pricing import SpreadModel

DecimalLike = Decimal | int | str | float

MONEY_QUANT = Decimal("0.01")
MARGIN_LEVEL_QUANT = Decimal("0.0001")
ZERO = Decimal("0")
ZERO_MONEY = Decimal("0.00")


def coerce_decimal(value: DecimalLike, *, field_name: str = "value") -> Decimal:
    """Convert an input numeric or string value to finite Decimal without float tails."""
    if isinstance(value, bool):
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            f"{field_name} cannot be boolean.",
        )
    if isinstance(value, Decimal):
        result = value
    elif isinstance(value, int):
        result = Decimal(value)
    elif isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"{field_name} must not be blank.",
            )
        try:
            result = Decimal(cleaned)
        except InvalidOperation as exc:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"{field_name} is not a valid decimal: {value!r}",
            ) from exc
    elif isinstance(value, float):
        try:
            result = Decimal(str(value))
        except InvalidOperation as exc:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"{field_name} is not a valid finite number: {value!r}",
            ) from exc
    else:
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            f"{field_name} has unsupported numeric type: {type(value).__name__}",
        )

    if not result.is_finite():
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            f"{field_name} must be finite, got {value!r}.",
        )
    return result


def decimal_to_str(value: Decimal | None) -> str | None:
    """Serialize Decimal canonically as string without scientific-notation artifacts."""
    if value is None:
        return None
    return format(value, "f")


def optional_decimal_from_dict(value: Any, *, field_name: str) -> Decimal | None:
    """Parse an optional serialized Decimal value."""
    if value is None:
        return None
    if isinstance(value, (Decimal, int, str, float)):
        return coerce_decimal(value, field_name=field_name)
    raise EngineError(
        EngineErrorCode.SERIALIZATION_ERROR,
        f"Invalid serialized decimal for {field_name}: {value!r}",
    )


class AccountMode(StrEnum):
    """Position accounting mode per account."""

    HEDGING = "hedging"
    NETTING = "netting"


class IntrabarPolicy(StrEnum):
    """Policy used when a single bar hits multiple price triggers."""

    PESSIMISTIC = "pessimistic"
    OPTIMISTIC = "optimistic"
    OHLC_PATH = "ohlc_path"


class OrderStatus(StrEnum):
    """Lifecycle states for engine orders."""

    PENDING = "pending"
    FILLED = "filled"
    PARTIALLY_FILLED = "partially_filled"
    CANCELLED = "cancelled"
    REJECTED = "rejected"


class PositionStatus(StrEnum):
    """Lifecycle states for engine positions."""

    OPEN = "open"
    CLOSED = "closed"


class CloseReason(StrEnum):
    """Reason an open position was closed or reduced."""

    MANUAL = "manual"
    SL = "sl"
    TP = "tp"
    REVERSE = "reverse"
    CLOSED_BY_NETTING = "closed_by_netting"
    END_OF_DATA = "end_of_data"


class EventType(StrEnum):
    """Append-only deterministic event types emitted by the engine."""

    ORDER_PLACED = "order_placed"
    ORDER_REJECTED = "order_rejected"
    ORDER_CANCELLED = "order_cancelled"
    ORDER_MODIFIED = "order_modified"
    ORDER_FILLED = "order_filled"
    POSITION_OPENED = "position_opened"
    POSITION_MODIFIED = "position_modified"
    POSITION_PARTIALLY_CLOSED = "position_partially_closed"
    POSITION_CLOSED = "position_closed"
    BALANCE_CHANGED = "balance_changed"
    ACCOUNT_SNAPSHOT = "account_snapshot"


@dataclass(frozen=True, slots=True)
class InstrumentSpec:
    """Pre-compiled Decimal specification for fast, symbol-agnostic instrument math."""

    symbol: str
    display_name: str
    digits: int
    price_quant: Decimal
    pip_size: Decimal
    tick_size: Decimal
    tick_value: Decimal
    contract_size: Decimal
    lot_min: Decimal
    lot_max: Decimal
    lot_step: Decimal
    base_currency: str
    quote_currency: str
    margin_currency: str
    margin_mode: MarginMode

    @classmethod
    def from_instrument(cls, instrument: Instrument) -> InstrumentSpec:
        """Compile an Instrument registry model into exact Decimal math specs."""
        digits = int(instrument.digits)
        price_quant = Decimal(1) if digits == 0 else Decimal(1).scaleb(-digits)
        return cls(
            symbol=instrument.symbol,
            display_name=instrument.display_name,
            digits=digits,
            price_quant=price_quant,
            pip_size=coerce_decimal(instrument.pip_size, field_name="pip_size"),
            tick_size=coerce_decimal(instrument.tick_size, field_name="tick_size"),
            tick_value=coerce_decimal(instrument.tick_value, field_name="tick_value"),
            contract_size=coerce_decimal(instrument.contract_size, field_name="contract_size"),
            lot_min=coerce_decimal(instrument.lot_min, field_name="lot_min"),
            lot_max=coerce_decimal(instrument.lot_max, field_name="lot_max"),
            lot_step=coerce_decimal(instrument.lot_step, field_name="lot_step"),
            base_currency=instrument.base_currency.upper(),
            quote_currency=instrument.quote_currency.upper(),
            margin_currency=instrument.margin_currency.upper(),
            margin_mode=instrument.margin_mode,
        )

    def to_instrument(self) -> Instrument:
        """Convert back to Pydantic Instrument model for serialization."""
        from app.instruments.models import AssetClass

        return Instrument(
            symbol=self.symbol,
            display_name=self.display_name,
            asset_class=AssetClass.OTHER,
            digits=self.digits,
            pip_size=float(self.pip_size),
            tick_size=float(self.tick_size),
            tick_value=float(self.tick_value),
            contract_size=float(self.contract_size),
            lot_min=float(self.lot_min),
            lot_max=float(self.lot_max),
            lot_step=float(self.lot_step),
            base_currency=self.base_currency,
            quote_currency=self.quote_currency,
            margin_currency=self.margin_currency,
            margin_mode=self.margin_mode,
        )


@dataclass(frozen=True, slots=True)
class EngineBar:
    """Normalized immutable OHLC bar consumed by TradingEngineCore.process_bar."""

    symbol: str
    time_utc: datetime
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal

    @classmethod
    def create(
        cls,
        *,
        symbol: str,
        time_utc: datetime | str,
        open: DecimalLike,
        high: DecimalLike,
        low: DecimalLike,
        close: DecimalLike,
    ) -> EngineBar:
        """Construct an EngineBar from flexible inputs and normalize timestamp to UTC."""
        dt = parse_iso_utc(time_utc) if isinstance(time_utc, str) else ensure_utc(time_utc)
        return cls(
            symbol=symbol.strip(),
            time_utc=dt,
            open=coerce_decimal(open, field_name="open"),
            high=coerce_decimal(high, field_name="high"),
            low=coerce_decimal(low, field_name="low"),
            close=coerce_decimal(close, field_name="close"),
        )

    @classmethod
    def from_bar(cls, symbol: str, bar: Bar) -> EngineBar:
        """Adapt a provider Bar model into an EngineBar."""
        return cls(
            symbol=symbol.strip(),
            time_utc=ensure_utc(bar.time_utc),
            open=coerce_decimal(bar.open, field_name="open"),
            high=coerce_decimal(bar.high, field_name="high"),
            low=coerce_decimal(bar.low, field_name="low"),
            close=coerce_decimal(bar.close, field_name="close"),
        )


@dataclass(slots=True)
class AccountConfig:
    """Configuration for a simulated trading account."""

    starting_balance: Decimal
    currency: str = "USD"
    leverage: int = 100
    mode: AccountMode = AccountMode.HEDGING
    intrabar_policy: IntrabarPolicy = IntrabarPolicy.PESSIMISTIC
    conversion_rates: Mapping[str, DecimalLike] = field(default_factory=dict)
    conversion_provider: ConversionProvider | None = None
    spread_model: SpreadModel | None = None
    margin_model: MarginModel | None = None
    label: str = ""
    equity_sample_interval_seconds: int = 3600
    money_decimals: int = 2
    initial_time_utc: datetime | None = None
    _money_quant: Decimal = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self.starting_balance = coerce_decimal(
            self.starting_balance, field_name="starting_balance"
        )
        if self.starting_balance <= ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"starting_balance must be positive, got {self.starting_balance}.",
            )
        cleaned_currency = self.currency.strip().upper()
        if not cleaned_currency:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                "Account currency must not be empty.",
            )
        self.currency = cleaned_currency
        if not (1 <= int(self.leverage) <= 5000):
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"leverage must be between 1 and 5000, got {self.leverage}.",
            )
        self.leverage = int(self.leverage)
        self.mode = AccountMode(self.mode)
        self.intrabar_policy = IntrabarPolicy(self.intrabar_policy)
        normalized_rates: dict[str, Decimal] = {}
        for pair, raw_rate in self.conversion_rates.items():
            rate = coerce_decimal(raw_rate, field_name=f"conversion_rates[{pair}]")
            if rate <= ZERO:
                raise EngineConfigError(
                    EngineErrorCode.INVALID_CONFIG,
                    f"Conversion rate for {pair} must be positive, got {rate}.",
                )
            normalized_rates[pair.strip()] = rate
        self.conversion_rates = normalized_rates
        if self.money_decimals < 0 or self.money_decimals > 8:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"money_decimals must be between 0 and 8, got {self.money_decimals}.",
            )
        if self.equity_sample_interval_seconds < 0:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                "equity_sample_interval_seconds must be >= 0.",
            )
        if self.initial_time_utc is not None:
            self.initial_time_utc = ensure_utc(self.initial_time_utc)
        self._money_quant = (
            Decimal(1) if self.money_decimals == 0 else Decimal(1).scaleb(-self.money_decimals)
        )

    @property
    def money_quant(self) -> Decimal:
        """Decimal quantizer for this account's money decimals."""
        return self._money_quant

    def quantize_money(self, amount: Decimal) -> Decimal:
        """Round money consistently using ROUND_HALF_UP."""
        return amount.quantize(self._money_quant, rounding=ROUND_HALF_UP)


@dataclass(slots=True)
class AccountState:
    """Point-in-time snapshot of account metrics."""

    balance: Decimal
    equity: Decimal
    used_margin: Decimal
    free_margin: Decimal
    margin_level: Decimal | None
    floating_pnl: Decimal
    realized_pnl: Decimal
    currency: str
    mode: AccountMode
    leverage: int
    label: str
    ambiguous_fills: int
    updated_at_utc: datetime

    def to_dict(self) -> dict[str, Any]:
        """Serialize snapshot to JSON-safe primitives."""
        return {
            "balance": decimal_to_str(self.balance),
            "equity": decimal_to_str(self.equity),
            "used_margin": decimal_to_str(self.used_margin),
            "free_margin": decimal_to_str(self.free_margin),
            "margin_level": decimal_to_str(self.margin_level),
            "floating_pnl": decimal_to_str(self.floating_pnl),
            "realized_pnl": decimal_to_str(self.realized_pnl),
            "currency": self.currency,
            "mode": self.mode.value,
            "leverage": self.leverage,
            "label": self.label,
            "ambiguous_fills": self.ambiguous_fills,
            "updated_at_utc": format_iso_utc(self.updated_at_utc),
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> AccountState:
        """Reconstruct AccountState from serialized dict."""
        return cls(
            balance=coerce_decimal(payload["balance"], field_name="balance"),
            equity=coerce_decimal(payload["equity"], field_name="equity"),
            used_margin=coerce_decimal(payload["used_margin"], field_name="used_margin"),
            free_margin=coerce_decimal(payload["free_margin"], field_name="free_margin"),
            margin_level=optional_decimal_from_dict(
                payload.get("margin_level"), field_name="margin_level"
            ),
            floating_pnl=coerce_decimal(payload["floating_pnl"], field_name="floating_pnl"),
            realized_pnl=coerce_decimal(payload["realized_pnl"], field_name="realized_pnl"),
            currency=str(payload["currency"]),
            mode=AccountMode(str(payload["mode"])),
            leverage=int(payload["leverage"]),
            label=str(payload.get("label", "")),
            ambiguous_fills=int(payload.get("ambiguous_fills", 0)),
            updated_at_utc=parse_iso_utc(str(payload["updated_at_utc"])),
        )


@dataclass(slots=True)
class Order:
    """Engine order record capturing placement, execution, or rejection details."""

    id: str
    symbol: str
    side: OrderSide
    type: OrderType
    volume: Decimal
    price: Decimal | None
    stop_price: Decimal | None
    limit_price: Decimal | None
    sl: Decimal | None
    tp: Decimal | None
    status: OrderStatus
    created_time: datetime
    filled_volume: Decimal = ZERO
    filled_price: Decimal | None = None
    filled_time: datetime | None = None
    cancelled_time: datetime | None = None
    reject_code: EngineErrorCode | None = None
    reject_reason: str | None = None
    tag: str = ""
    comment: str = ""
    stop_triggered: bool = False
    stop_triggered_time: datetime | None = None
    gap_fill: bool = False
    intrabar: bool = False
    ambiguous: bool = False
    policy_used: IntrabarPolicy | None = None
    position_id: str | None = None

    @property
    def is_rejected(self) -> bool:
        """True when the order was rejected by validation or risk checks."""
        return self.status == OrderStatus.REJECTED

    def clone(self) -> Order:
        """Return a shallow copy (fields are all immutable types)."""
        return Order(
            id=self.id,
            symbol=self.symbol,
            side=self.side,
            type=self.type,
            volume=self.volume,
            price=self.price,
            stop_price=self.stop_price,
            limit_price=self.limit_price,
            sl=self.sl,
            tp=self.tp,
            status=self.status,
            created_time=self.created_time,
            filled_volume=self.filled_volume,
            filled_price=self.filled_price,
            filled_time=self.filled_time,
            cancelled_time=self.cancelled_time,
            reject_code=self.reject_code,
            reject_reason=self.reject_reason,
            tag=self.tag,
            comment=self.comment,
            stop_triggered=self.stop_triggered,
            stop_triggered_time=self.stop_triggered_time,
            gap_fill=self.gap_fill,
            intrabar=self.intrabar,
            ambiguous=self.ambiguous,
            policy_used=self.policy_used,
            position_id=self.position_id,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize order state with string Decimals and ISO UTC timestamps."""
        return {
            "id": self.id,
            "symbol": self.symbol,
            "side": self.side.value,
            "type": self.type.value,
            "volume": decimal_to_str(self.volume),
            "price": decimal_to_str(self.price),
            "stop_price": decimal_to_str(self.stop_price),
            "limit_price": decimal_to_str(self.limit_price),
            "sl": decimal_to_str(self.sl),
            "tp": decimal_to_str(self.tp),
            "status": self.status.value,
            "created_time": format_iso_utc(self.created_time),
            "filled_volume": decimal_to_str(self.filled_volume),
            "filled_price": decimal_to_str(self.filled_price),
            "filled_time": format_iso_utc(self.filled_time) if self.filled_time else None,
            "cancelled_time": format_iso_utc(self.cancelled_time) if self.cancelled_time else None,
            "reject_code": self.reject_code.value if self.reject_code else None,
            "reject_reason": self.reject_reason,
            "tag": self.tag,
            "comment": self.comment,
            "stop_triggered": self.stop_triggered,
            "stop_triggered_time": (
                format_iso_utc(self.stop_triggered_time) if self.stop_triggered_time else None
            ),
            "gap_fill": self.gap_fill,
            "intrabar": self.intrabar,
            "ambiguous": self.ambiguous,
            "policy_used": self.policy_used.value if self.policy_used else None,
            "position_id": self.position_id,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> Order:
        """Reconstruct an Order from serialized dict."""
        return cls(
            id=str(payload["id"]),
            symbol=str(payload["symbol"]),
            side=OrderSide(str(payload["side"])),
            type=OrderType(str(payload["type"])),
            volume=coerce_decimal(payload["volume"], field_name="volume"),
            price=optional_decimal_from_dict(payload.get("price"), field_name="price"),
            stop_price=optional_decimal_from_dict(
                payload.get("stop_price"), field_name="stop_price"
            ),
            limit_price=optional_decimal_from_dict(
                payload.get("limit_price"), field_name="limit_price"
            ),
            sl=optional_decimal_from_dict(payload.get("sl"), field_name="sl"),
            tp=optional_decimal_from_dict(payload.get("tp"), field_name="tp"),
            status=OrderStatus(str(payload["status"])),
            created_time=parse_iso_utc(str(payload["created_time"])),
            filled_volume=coerce_decimal(
                payload.get("filled_volume", "0"), field_name="filled_volume"
            ),
            filled_price=optional_decimal_from_dict(
                payload.get("filled_price"), field_name="filled_price"
            ),
            filled_time=(
                parse_iso_utc(str(payload["filled_time"])) if payload.get("filled_time") else None
            ),
            cancelled_time=(
                parse_iso_utc(str(payload["cancelled_time"]))
                if payload.get("cancelled_time")
                else None
            ),
            reject_code=(
                EngineErrorCode(str(payload["reject_code"]))
                if payload.get("reject_code")
                else None
            ),
            reject_reason=payload.get("reject_reason"),
            tag=str(payload.get("tag", "")),
            comment=str(payload.get("comment", "")),
            stop_triggered=bool(payload.get("stop_triggered", False)),
            stop_triggered_time=(
                parse_iso_utc(str(payload["stop_triggered_time"]))
                if payload.get("stop_triggered_time")
                else None
            ),
            gap_fill=bool(payload.get("gap_fill", False)),
            intrabar=bool(payload.get("intrabar", False)),
            ambiguous=bool(payload.get("ambiguous", False)),
            policy_used=(
                IntrabarPolicy(str(payload["policy_used"]))
                if payload.get("policy_used")
                else None
            ),
            position_id=payload.get("position_id"),
        )


@dataclass(slots=True)
class Position:
    """Engine position tracking open/closed state, P&L, margin, and audit flags."""

    id: str
    symbol: str
    side: OrderSide
    volume: Decimal
    initial_volume: Decimal
    open_price: Decimal
    open_time: datetime
    sl: Decimal | None
    tp: Decimal | None
    status: PositionStatus
    close_price: Decimal | None = None
    close_time: datetime | None = None
    close_reason: CloseReason | None = None
    realized_pnl: Decimal = ZERO_MONEY
    floating_pnl: Decimal = ZERO_MONEY
    margin: Decimal = ZERO_MONEY
    commission: Decimal = ZERO_MONEY
    swap: Decimal = ZERO_MONEY
    spread_cost: Decimal = ZERO_MONEY
    gap_fill: bool = False
    intrabar: bool = False
    ambiguous: bool = False
    policy_used: IntrabarPolicy | None = None
    tag: str = ""
    comment: str = ""
    entry_order_id: str | None = None

    def clone(self) -> Position:
        """Return a shallow copy (fields are immutable)."""
        return Position(
            id=self.id,
            symbol=self.symbol,
            side=self.side,
            volume=self.volume,
            initial_volume=self.initial_volume,
            open_price=self.open_price,
            open_time=self.open_time,
            sl=self.sl,
            tp=self.tp,
            status=self.status,
            close_price=self.close_price,
            close_time=self.close_time,
            close_reason=self.close_reason,
            realized_pnl=self.realized_pnl,
            floating_pnl=self.floating_pnl,
            margin=self.margin,
            commission=self.commission,
            swap=self.swap,
            spread_cost=self.spread_cost,
            gap_fill=self.gap_fill,
            intrabar=self.intrabar,
            ambiguous=self.ambiguous,
            policy_used=self.policy_used,
            tag=self.tag,
            comment=self.comment,
            entry_order_id=self.entry_order_id,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize position state with string Decimals and ISO UTC timestamps."""
        return {
            "id": self.id,
            "symbol": self.symbol,
            "side": self.side.value,
            "volume": decimal_to_str(self.volume),
            "initial_volume": decimal_to_str(self.initial_volume),
            "open_price": decimal_to_str(self.open_price),
            "open_time": format_iso_utc(self.open_time),
            "sl": decimal_to_str(self.sl),
            "tp": decimal_to_str(self.tp),
            "status": self.status.value,
            "close_price": decimal_to_str(self.close_price),
            "close_time": format_iso_utc(self.close_time) if self.close_time else None,
            "close_reason": self.close_reason.value if self.close_reason else None,
            "realized_pnl": decimal_to_str(self.realized_pnl),
            "floating_pnl": decimal_to_str(self.floating_pnl),
            "margin": decimal_to_str(self.margin),
            "commission": decimal_to_str(self.commission),
            "swap": decimal_to_str(self.swap),
            "spread_cost": decimal_to_str(self.spread_cost),
            "gap_fill": self.gap_fill,
            "intrabar": self.intrabar,
            "ambiguous": self.ambiguous,
            "policy_used": self.policy_used.value if self.policy_used else None,
            "tag": self.tag,
            "comment": self.comment,
            "entry_order_id": self.entry_order_id,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> Position:
        """Reconstruct Position from serialized dict."""
        return cls(
            id=str(payload["id"]),
            symbol=str(payload["symbol"]),
            side=OrderSide(str(payload["side"])),
            volume=coerce_decimal(payload["volume"], field_name="volume"),
            initial_volume=coerce_decimal(payload["initial_volume"], field_name="initial_volume"),
            open_price=coerce_decimal(payload["open_price"], field_name="open_price"),
            open_time=parse_iso_utc(str(payload["open_time"])),
            sl=optional_decimal_from_dict(payload.get("sl"), field_name="sl"),
            tp=optional_decimal_from_dict(payload.get("tp"), field_name="tp"),
            status=PositionStatus(str(payload["status"])),
            close_price=optional_decimal_from_dict(
                payload.get("close_price"), field_name="close_price"
            ),
            close_time=(
                parse_iso_utc(str(payload["close_time"])) if payload.get("close_time") else None
            ),
            close_reason=(
                CloseReason(str(payload["close_reason"]))
                if payload.get("close_reason")
                else None
            ),
            realized_pnl=coerce_decimal(
                payload.get("realized_pnl", "0.00"), field_name="realized_pnl"
            ),
            floating_pnl=coerce_decimal(
                payload.get("floating_pnl", "0.00"), field_name="floating_pnl"
            ),
            margin=coerce_decimal(payload.get("margin", "0.00"), field_name="margin"),
            commission=coerce_decimal(payload.get("commission", "0.00"), field_name="commission"),
            swap=coerce_decimal(payload.get("swap", "0.00"), field_name="swap"),
            spread_cost=coerce_decimal(
                payload.get("spread_cost", "0.00"), field_name="spread_cost"
            ),
            gap_fill=bool(payload.get("gap_fill", False)),
            intrabar=bool(payload.get("intrabar", False)),
            ambiguous=bool(payload.get("ambiguous", False)),
            policy_used=(
                IntrabarPolicy(str(payload["policy_used"]))
                if payload.get("policy_used")
                else None
            ),
            tag=str(payload.get("tag", "")),
            comment=str(payload.get("comment", "")),
            entry_order_id=payload.get("entry_order_id"),
        )


@dataclass(frozen=True, slots=True)
class EngineEvent:
    """Append-only engine audit log entry with monotonic seq."""

    seq: int
    time_utc: datetime
    type: EventType
    payload: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        """Serialize event entry."""
        return {
            "seq": self.seq,
            "time_utc": format_iso_utc(self.time_utc),
            "type": self.type.value,
            "payload": dict(self.payload),
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> EngineEvent:
        """Reconstruct EngineEvent from serialized dict."""
        return cls(
            seq=int(payload["seq"]),
            time_utc=parse_iso_utc(str(payload["time_utc"])),
            type=EventType(str(payload["type"])),
            payload=dict(payload["payload"]),
        )


@dataclass(frozen=True, slots=True)
class EquityPoint:
    """Sampled equity curve data point."""

    time_utc: datetime
    balance: Decimal
    equity: Decimal
    floating_pnl: Decimal
    used_margin: Decimal

    def to_dict(self) -> dict[str, Any]:
        """Serialize equity point."""
        return {
            "time_utc": format_iso_utc(self.time_utc),
            "balance": decimal_to_str(self.balance),
            "equity": decimal_to_str(self.equity),
            "floating_pnl": decimal_to_str(self.floating_pnl),
            "used_margin": decimal_to_str(self.used_margin),
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> EquityPoint:
        """Reconstruct EquityPoint from serialized dict."""
        return cls(
            time_utc=parse_iso_utc(str(payload["time_utc"])),
            balance=coerce_decimal(payload["balance"], field_name="balance"),
            equity=coerce_decimal(payload["equity"], field_name="equity"),
            floating_pnl=coerce_decimal(payload["floating_pnl"], field_name="floating_pnl"),
            used_margin=coerce_decimal(payload["used_margin"], field_name="used_margin"),
        )


@dataclass(frozen=True, slots=True)
class ActionResult:
    """Structured outcome returned by position/order mutation operations."""

    ok: bool
    error_code: EngineErrorCode | None = None
    error_message: str | None = None
    order_id: str | None = None
    position_ids: tuple[str, ...] = ()
    realized_pnl: Decimal = ZERO_MONEY
