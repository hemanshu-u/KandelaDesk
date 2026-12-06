"""Pure deterministic Decimal calculations and light checkpoint snapshot types."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import date, datetime
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal
from typing import Any

from app.core.timeframes import format_iso_utc, parse_iso_utc
from app.engine.contracts import OrderSide, OrderType
from app.engine.conversion import ConversionProvider
from app.engine.errors import EngineConfigError, EngineError, EngineErrorCode
from app.engine.fills import BarQuotes
from app.engine.models import (
    MARGIN_LEVEL_QUANT,
    ZERO,
    ZERO_MONEY,
    ChallengeStatus,
    DecimalLike,
    DistanceUnit,
    EngineBar,
    EquityPoint,
    InstrumentSpec,
    Order,
    Position,
    coerce_decimal,
    decimal_to_str,
)
from app.engine.pricing import distance_unit_to_price, quantize_price

_HUNDRED = Decimal("100")
_TWO_DP = Decimal("0.01")


@dataclass(frozen=True, slots=True)
class LightEngineSnapshot:
    """Constant-size O(active state) checkpoint enabling millisecond rewind restore.

    Instead of copying full closed-trade/event/equity histories (which grow O(N)),
    this snapshot captures only mutable open positions, pending orders, ledger scalars,
    risk/swap/OCO cursors, per-symbol last bars, and integer truncation indices into
    the append-only event/equity/order/position logs.
    """

    current_time_utc: datetime
    # Ledger scalars
    balance: Decimal
    realized_pnl: Decimal
    floating_pnl: Decimal
    used_margin: Decimal
    ambiguous_fills: int
    updated_at_utc: datetime
    commission_total: Decimal
    swap_total: Decimal
    spread_cost_total: Decimal
    slippage_cost_total: Decimal
    closed_spread_cost_total: Decimal
    closed_slippage_cost_total: Decimal
    gross_realized_pnl: Decimal
    net_realized_pnl: Decimal
    margin_call_active: bool
    risk_locked: bool
    risk_lock_reason: str | None
    challenge_status: ChallengeStatus
    challenge_reason: str | None
    # Sequences & timers
    next_order_seq: int
    next_position_seq: int
    next_oco_seq: int
    next_order_expiry_utc: datetime | None
    swap_next_rollover_utc: datetime | None
    # Risk / challenge state
    risk_day_date: date | None
    risk_day_next_utc: datetime | None
    risk_day_start_balance: Decimal
    risk_day_start_equity: Decimal
    high_water_mark_equity: Decimal
    challenge_start_utc: datetime | None
    trading_days_done: tuple[date, ...]
    daily_realized_pnl: tuple[tuple[date, Decimal], ...]
    # Log truncation cursors
    event_count: int
    next_event_seq: int
    equity_count: int
    last_equity_point: EquityPoint | None
    next_equity_sample_time: datetime | None
    order_history_count: int
    position_history_count: int
    # Active positions & pending orders with their history slot indices
    pending_orders: tuple[tuple[int, Order], ...]
    open_positions: tuple[tuple[int, Position], ...]
    oco_groups: tuple[tuple[str, tuple[str, ...]], ...]
    # Per-symbol last bar state
    last_bars: tuple[tuple[str, EngineBar, datetime, BarQuotes | None], ...]

    def to_dict(self) -> dict[str, Any]:
        """Serialize light snapshot deterministically into a JSON-safe dict."""
        return {
            "schema_version": 1,
            "current_time_utc": format_iso_utc(self.current_time_utc),
            "ledger": {
                "balance": decimal_to_str(self.balance),
                "realized_pnl": decimal_to_str(self.realized_pnl),
                "floating_pnl": decimal_to_str(self.floating_pnl),
                "used_margin": decimal_to_str(self.used_margin),
                "ambiguous_fills": self.ambiguous_fills,
                "updated_at_utc": format_iso_utc(self.updated_at_utc),
                "commission_total": decimal_to_str(self.commission_total),
                "swap_total": decimal_to_str(self.swap_total),
                "spread_cost_total": decimal_to_str(self.spread_cost_total),
                "slippage_cost_total": decimal_to_str(self.slippage_cost_total),
                "closed_spread_cost_total": decimal_to_str(self.closed_spread_cost_total),
                "closed_slippage_cost_total": decimal_to_str(self.closed_slippage_cost_total),
                "gross_realized_pnl": decimal_to_str(self.gross_realized_pnl),
                "net_realized_pnl": decimal_to_str(self.net_realized_pnl),
                "margin_call_active": self.margin_call_active,
                "risk_locked": self.risk_locked,
                "risk_lock_reason": self.risk_lock_reason,
                "challenge_status": self.challenge_status.value,
                "challenge_reason": self.challenge_reason,
            },
            "next_order_seq": self.next_order_seq,
            "next_position_seq": self.next_position_seq,
            "next_oco_seq": self.next_oco_seq,
            "next_order_expiry_utc": (
                format_iso_utc(self.next_order_expiry_utc)
                if self.next_order_expiry_utc is not None
                else None
            ),
            "swap_next_rollover_utc": (
                format_iso_utc(self.swap_next_rollover_utc)
                if self.swap_next_rollover_utc is not None
                else None
            ),
            "risk_runtime": {
                "risk_day_date": self.risk_day_date.isoformat() if self.risk_day_date else None,
                "risk_day_next_utc": (
                    format_iso_utc(self.risk_day_next_utc)
                    if self.risk_day_next_utc is not None
                    else None
                ),
                "risk_day_start_balance": decimal_to_str(self.risk_day_start_balance),
                "risk_day_start_equity": decimal_to_str(self.risk_day_start_equity),
                "high_water_mark_equity": decimal_to_str(self.high_water_mark_equity),
                "challenge_start_utc": (
                    format_iso_utc(self.challenge_start_utc)
                    if self.challenge_start_utc is not None
                    else None
                ),
                "trading_days_done": [d.isoformat() for d in self.trading_days_done],
                "daily_realized_pnl": [
                    [d.isoformat(), decimal_to_str(v)] for d, v in self.daily_realized_pnl
                ],
            },
            "event_count": self.event_count,
            "next_event_seq": self.next_event_seq,
            "equity_count": self.equity_count,
            "last_equity_point": (
                self.last_equity_point.to_dict() if self.last_equity_point is not None else None
            ),
            "next_equity_sample_time": (
                format_iso_utc(self.next_equity_sample_time)
                if self.next_equity_sample_time is not None
                else None
            ),
            "order_history_count": self.order_history_count,
            "position_history_count": self.position_history_count,
            "pending_orders": [[idx, ord_.to_dict()] for idx, ord_ in self.pending_orders],
            "open_positions": [[idx, pos.to_dict()] for idx, pos in self.open_positions],
            "oco_groups": [[gid, list(oids)] for gid, oids in self.oco_groups],
            "last_bars": [
                {
                    "symbol": sym,
                    "time_utc": format_iso_utc(bar_time),
                    "bar": {
                        "symbol": bar.symbol,
                        "time_utc": format_iso_utc(bar.time_utc),
                        "open": decimal_to_str(bar.open),
                        "high": decimal_to_str(bar.high),
                        "low": decimal_to_str(bar.low),
                        "close": decimal_to_str(bar.close),
                        "spread": decimal_to_str(bar.spread),
                    },
                }
                for sym, bar, bar_time, _ in self.last_bars
            ],
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> LightEngineSnapshot:
        """Reconstruct a LightEngineSnapshot from a serialized dict."""
        ldg = payload["ledger"]
        rr = payload.get("risk_runtime") or {}
        raw_eq = payload.get("last_equity_point")
        raw_next_eq = payload.get("next_equity_sample_time")
        raw_next_exp = payload.get("next_order_expiry_utc")
        raw_next_roll = payload.get("swap_next_rollover_utc")

        last_bars_out: list[tuple[str, EngineBar, datetime, BarQuotes | None]] = []
        for entry in payload.get("last_bars", []):
            raw_bar = entry["bar"]
            eb = EngineBar.create(
                symbol=str(raw_bar["symbol"]),
                time_utc=str(raw_bar["time_utc"]),
                open=raw_bar["open"],
                high=raw_bar["high"],
                low=raw_bar["low"],
                close=raw_bar["close"],
                spread=raw_bar.get("spread"),
            )
            last_bars_out.append(
                (str(entry["symbol"]), eb, parse_iso_utc(str(entry["time_utc"])), None)
            )

        return cls(
            current_time_utc=parse_iso_utc(str(payload["current_time_utc"])),
            balance=coerce_decimal(ldg["balance"], field_name="balance"),
            realized_pnl=coerce_decimal(ldg["realized_pnl"], field_name="realized_pnl"),
            floating_pnl=coerce_decimal(ldg["floating_pnl"], field_name="floating_pnl"),
            used_margin=coerce_decimal(ldg["used_margin"], field_name="used_margin"),
            ambiguous_fills=int(ldg.get("ambiguous_fills", 0)),
            updated_at_utc=parse_iso_utc(str(ldg["updated_at_utc"])),
            commission_total=coerce_decimal(
                ldg.get("commission_total", "0.00"), field_name="commission_total"
            ),
            swap_total=coerce_decimal(ldg.get("swap_total", "0.00"), field_name="swap_total"),
            spread_cost_total=coerce_decimal(
                ldg.get("spread_cost_total", "0.00"), field_name="spread_cost_total"
            ),
            slippage_cost_total=coerce_decimal(
                ldg.get("slippage_cost_total", "0.00"), field_name="slippage_cost_total"
            ),
            closed_spread_cost_total=coerce_decimal(
                ldg.get("closed_spread_cost_total", "0.00"),
                field_name="closed_spread_cost_total",
            ),
            closed_slippage_cost_total=coerce_decimal(
                ldg.get("closed_slippage_cost_total", "0.00"),
                field_name="closed_slippage_cost_total",
            ),
            gross_realized_pnl=coerce_decimal(
                ldg.get("gross_realized_pnl", ldg["realized_pnl"]),
                field_name="gross_realized_pnl",
            ),
            net_realized_pnl=coerce_decimal(
                ldg.get("net_realized_pnl", ldg["realized_pnl"]),
                field_name="net_realized_pnl",
            ),
            margin_call_active=bool(ldg.get("margin_call_active", False)),
            risk_locked=bool(ldg.get("risk_locked", False)),
            risk_lock_reason=ldg.get("risk_lock_reason"),
            challenge_status=ChallengeStatus(
                str(ldg.get("challenge_status", ChallengeStatus.DISABLED.value))
            ),
            challenge_reason=ldg.get("challenge_reason"),
            next_order_seq=int(payload["next_order_seq"]),
            next_position_seq=int(payload["next_position_seq"]),
            next_oco_seq=int(payload.get("next_oco_seq", 1)),
            next_order_expiry_utc=(parse_iso_utc(str(raw_next_exp)) if raw_next_exp else None),
            swap_next_rollover_utc=(parse_iso_utc(str(raw_next_roll)) if raw_next_roll else None),
            risk_day_date=(
                date.fromisoformat(str(rr["risk_day_date"])) if rr.get("risk_day_date") else None
            ),
            risk_day_next_utc=(
                parse_iso_utc(str(rr["risk_day_next_utc"]))
                if rr.get("risk_day_next_utc")
                else None
            ),
            risk_day_start_balance=coerce_decimal(
                rr.get("risk_day_start_balance", ldg["balance"]),
                field_name="risk_day_start_balance",
            ),
            risk_day_start_equity=coerce_decimal(
                rr.get("risk_day_start_equity", ldg["balance"]),
                field_name="risk_day_start_equity",
            ),
            high_water_mark_equity=coerce_decimal(
                rr.get("high_water_mark_equity", ldg["balance"]),
                field_name="high_water_mark_equity",
            ),
            challenge_start_utc=(
                parse_iso_utc(str(rr["challenge_start_utc"]))
                if rr.get("challenge_start_utc")
                else None
            ),
            trading_days_done=tuple(
                date.fromisoformat(str(d)) for d in rr.get("trading_days_done", [])
            ),
            daily_realized_pnl=tuple(
                (date.fromisoformat(str(item[0])), coerce_decimal(item[1], field_name="daily_pnl"))
                for item in rr.get("daily_realized_pnl", [])
            ),
            event_count=int(payload["event_count"]),
            next_event_seq=int(payload["next_event_seq"]),
            equity_count=int(payload["equity_count"]),
            last_equity_point=EquityPoint.from_dict(raw_eq) if raw_eq is not None else None,
            next_equity_sample_time=(parse_iso_utc(str(raw_next_eq)) if raw_next_eq else None),
            order_history_count=int(payload["order_history_count"]),
            position_history_count=int(payload["position_history_count"]),
            pending_orders=tuple(
                (int(pair[0]), Order.from_dict(pair[1]))
                for pair in payload.get("pending_orders", [])
            ),
            open_positions=tuple(
                (int(pair[0]), Position.from_dict(pair[1]))
                for pair in payload.get("open_positions", [])
            ),
            oco_groups=tuple(
                (str(pair[0]), tuple(str(x) for x in pair[1]))
                for pair in payload.get("oco_groups", [])
            ),
            last_bars=tuple(last_bars_out),
        )


@dataclass(frozen=True, slots=True)
class RiskCalculationResult:
    """Deterministic position sizing calculation in exact Decimal arithmetic."""

    symbol: str
    account_currency: str
    risk_basis: str
    basis_amount: Decimal
    target_risk_amount: Decimal
    sl_distance_price: Decimal
    sl_pips: Decimal
    raw_volume: Decimal
    stepped_volume: Decimal
    suggested_volume: Decimal
    actual_risk_amount: Decimal
    actual_risk_percent: Decimal
    pip_value_per_lot: Decimal
    pip_value_at_volume: Decimal
    clamped: bool
    clamp_note: str | None


@dataclass(frozen=True, slots=True)
class OrderPreviewResult:
    """What-if order or SL/TP edit calculation without mutating engine state."""

    valid: bool
    rejection_code: EngineErrorCode | None
    rejection_reason: str | None
    symbol: str
    action: str
    side: OrderSide
    order_type: OrderType | None
    volume: Decimal
    entry_price: Decimal | None
    sl: Decimal | None
    tp: Decimal | None
    current_bid: Decimal | None
    current_ask: Decimal | None
    spread_price: Decimal
    required_margin: Decimal
    projected_used_margin: Decimal
    free_margin_after: Decimal
    margin_level_after: Decimal | None
    estimated_open_commission: Decimal
    estimated_spread_cost: Decimal
    pnl_at_sl: Decimal | None
    pnl_at_tp: Decimal | None
    risk_reward_ratio: Decimal | None
    pip_value: Decimal
    pip_value_per_lot: Decimal
    sl_pips: Decimal | None
    tp_pips: Decimal | None


@dataclass(frozen=True, slots=True)
class SymbolQuoteSnapshot:
    """Current bid/ask/spread/pip snapshot for an instrument in the active engine."""

    symbol: str
    time_utc: datetime | None
    bid: Decimal | None
    ask: Decimal | None
    spread_price: Decimal
    spread_pips: Decimal
    pip_value_per_lot: Decimal
    contract_size: Decimal
    digits: int
    pip_size: Decimal
    tick_size: Decimal
    tick_value: Decimal
    lot_min: Decimal
    lot_max: Decimal
    lot_step: Decimal
    base_currency: str
    quote_currency: str
    margin_currency: str


def compute_pip_value_account(
    *,
    spec: InstrumentSpec,
    volume: Decimal,
    account_currency: str,
    converter: ConversionProvider,
    money_quant: Decimal,
) -> Decimal:
    """Compute value of 1 pip movement for given volume in account currency."""
    raw_quote = spec.pip_size * volume * spec.contract_size
    if spec.quote_currency != account_currency:
        raw_acct = converter.convert(raw_quote, spec.quote_currency, account_currency)
    else:
        raw_acct = raw_quote
    return raw_acct.quantize(money_quant, rounding=ROUND_HALF_UP)


def calculate_position_size_by_risk(
    *,
    spec: InstrumentSpec,
    account_balance: Decimal,
    account_equity: Decimal,
    account_currency: str,
    converter: ConversionProvider,
    money_quant: Decimal,
    risk_percent: DecimalLike | None = None,
    risk_amount: DecimalLike | None = None,
    risk_basis: str = "balance",
    sl_distance: DecimalLike | None = None,
    sl_unit: DistanceUnit | str = DistanceUnit.PRICE,
    entry_price: DecimalLike | None = None,
    sl_price: DecimalLike | None = None,
) -> RiskCalculationResult:
    """Calculate lot size floored to lot_step and clamped to [lot_min, lot_max] for SL risk."""
    if not converter.has_rate(spec.quote_currency, account_currency):
        raise EngineError(
            EngineErrorCode.MISSING_CONVERSION_RATE,
            f"Missing conversion rate from {spec.quote_currency} to {account_currency}.",
        )

    basis_norm = risk_basis.strip().lower()
    if basis_norm not in ("balance", "equity"):
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            f"risk_basis must be 'balance' or 'equity', got {risk_basis!r}.",
        )
    basis_money = account_balance if basis_norm == "balance" else account_equity

    if (risk_percent is None) == (risk_amount is None):
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            "Provide exactly one of risk_percent or risk_amount.",
        )

    if risk_percent is not None:
        pct = coerce_decimal(risk_percent, field_name="risk_percent")
        if pct <= ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"risk_percent must be positive, got {pct}.",
            )
        target_risk = ((basis_money * pct) / _HUNDRED).quantize(money_quant, rounding=ROUND_HALF_UP)
    else:
        assert risk_amount is not None
        amt = coerce_decimal(risk_amount, field_name="risk_amount")
        if amt <= ZERO:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"risk_amount must be positive, got {amt}.",
            )
        target_risk = amt.quantize(money_quant, rounding=ROUND_HALF_UP)

    if sl_distance is not None:
        raw_dist = coerce_decimal(sl_distance, field_name="sl_distance")
        if raw_dist <= ZERO:
            raise EngineError(
                EngineErrorCode.INVALID_STOP_LOSS,
                f"sl_distance must be positive, got {raw_dist}.",
            )
        parsed_unit = DistanceUnit(sl_unit)
        if parsed_unit == DistanceUnit.MONEY:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                "sl_unit for risk calculation must be price, pips, ticks, or points.",
            )
        sl_dist_price = distance_unit_to_price(
            amount=raw_dist,
            unit=parsed_unit,
            spec=spec,
            converter=converter,
            account_currency=account_currency,
        )
    elif entry_price is not None and sl_price is not None:
        q_entry = quantize_price(coerce_decimal(entry_price, field_name="entry_price"), spec)
        q_sl = quantize_price(coerce_decimal(sl_price, field_name="sl_price"), spec)
        sl_dist_price = abs(q_entry - q_sl)
    else:
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            "Provide either sl_distance (+ sl_unit) or both entry_price and sl_price.",
        )

    if sl_dist_price <= ZERO:
        raise EngineError(
            EngineErrorCode.INVALID_STOP_LOSS,
            "Stop-loss distance quantized to zero; increase distance.",
        )

    loss_per_lot_quote = sl_dist_price * spec.contract_size
    loss_per_lot_acct = (
        converter.convert(loss_per_lot_quote, spec.quote_currency, account_currency)
        if spec.quote_currency != account_currency
        else loss_per_lot_quote
    )
    if loss_per_lot_acct <= ZERO:
        raise EngineError(
            EngineErrorCode.INVALID_STOP_LOSS,
            "Loss per lot must be positive for risk sizing.",
        )

    raw_volume = target_risk / loss_per_lot_acct
    steps = (raw_volume / spec.lot_step).to_integral_value(rounding=ROUND_FLOOR)
    stepped_volume = (steps * spec.lot_step).quantize(spec.lot_step)

    clamped = False
    clamp_note: str | None = None
    suggested_volume = stepped_volume
    if stepped_volume < spec.lot_min:
        suggested_volume = spec.lot_min
        clamped = True
        clamp_note = (
            f"Floored volume {stepped_volume} is below lot_min ({spec.lot_min}); "
            f"clamped up to {spec.lot_min} (actual risk may exceed target)."
        )
    elif stepped_volume > spec.lot_max:
        suggested_volume = spec.lot_max
        clamped = True
        clamp_note = (
            f"Floored volume {stepped_volume} exceeds lot_max ({spec.lot_max}); "
            f"clamped down to {spec.lot_max}."
        )

    actual_loss_quote = sl_dist_price * suggested_volume * spec.contract_size
    actual_loss_acct = (
        converter.convert(actual_loss_quote, spec.quote_currency, account_currency)
        if spec.quote_currency != account_currency
        else actual_loss_quote
    )
    actual_risk_amount = actual_loss_acct.quantize(money_quant, rounding=ROUND_HALF_UP)
    actual_risk_percent = (
        ((actual_risk_amount / basis_money) * _HUNDRED).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
        if basis_money > ZERO
        else ZERO_MONEY
    )

    sl_pips = (sl_dist_price / spec.pip_size).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
    pip_val_lot = compute_pip_value_account(
        spec=spec,
        volume=Decimal("1"),
        account_currency=account_currency,
        converter=converter,
        money_quant=money_quant,
    )
    pip_val_vol = compute_pip_value_account(
        spec=spec,
        volume=suggested_volume,
        account_currency=account_currency,
        converter=converter,
        money_quant=money_quant,
    )
    return RiskCalculationResult(
        symbol=spec.symbol,
        account_currency=account_currency,
        risk_basis=basis_norm,
        basis_amount=basis_money.quantize(money_quant, rounding=ROUND_HALF_UP),
        target_risk_amount=target_risk,
        sl_distance_price=sl_dist_price,
        sl_pips=sl_pips,
        raw_volume=raw_volume.quantize(Decimal("0.000001"), rounding=ROUND_FLOOR),
        stepped_volume=stepped_volume,
        suggested_volume=suggested_volume,
        actual_risk_amount=actual_risk_amount,
        actual_risk_percent=actual_risk_percent,
        pip_value_per_lot=pip_val_lot,
        pip_value_at_volume=pip_val_vol,
        clamped=clamped,
        clamp_note=clamp_note,
    )


def adjust_snapshot_for_deleted_position(
    snapshot: LightEngineSnapshot,
    *,
    deleted_idx: int,
    pos: Position,
    close_time_utc: datetime,
    balance_delta: Decimal,
    ambiguous_delta: int,
    removed_events_count: int,
    daily_deltas: dict[date, Decimal],
    high_water_mark_equity: Decimal,
    quantize_money: Callable[[Decimal], Decimal],
    margin_call_level: Decimal | None = None,
) -> LightEngineSnapshot:
    """Reconcile a post-close LightEngineSnapshot deterministically after position deletion."""
    new_balance = quantize_money(snapshot.balance - balance_delta)
    new_equity = new_balance + snapshot.floating_pnl
    new_mc = snapshot.margin_call_active
    if new_mc and margin_call_level is not None:
        if snapshot.used_margin <= ZERO:
            new_mc = False
        else:
            ml = (new_equity / snapshot.used_margin).quantize(MARGIN_LEVEL_QUANT)
            if ml > margin_call_level:
                new_mc = False

    risk_day = snapshot.risk_day_date
    prior_day_delta = (
        sum(
            (amt for d, amt in daily_deltas.items() if risk_day is not None and d < risk_day),
            ZERO_MONEY,
        )
        if risk_day is not None
        else ZERO_MONEY
    )

    last_eq = snapshot.last_equity_point
    if last_eq is not None and last_eq.time_utc >= close_time_utc:
        last_eq = EquityPoint(
            time_utc=last_eq.time_utc,
            balance=quantize_money(last_eq.balance - balance_delta),
            equity=quantize_money(last_eq.equity - balance_delta),
            floating_pnl=last_eq.floating_pnl,
            used_margin=last_eq.used_margin,
        )

    adjusted_daily: list[tuple[date, Decimal]] = []
    for d, amt in snapshot.daily_realized_pnl:
        diff = daily_deltas.get(d)
        updated_amt = quantize_money(amt - diff) if diff is not None else amt
        if updated_amt != ZERO_MONEY:
            adjusted_daily.append((d, updated_amt))

    shifted_open = tuple(
        ((p_idx - 1 if p_idx > deleted_idx else p_idx), open_pos)
        for p_idx, open_pos in snapshot.open_positions
    )

    return replace(
        snapshot,
        balance=new_balance,
        realized_pnl=quantize_money(snapshot.realized_pnl - pos.realized_pnl),
        ambiguous_fills=max(0, snapshot.ambiguous_fills - ambiguous_delta),
        commission_total=quantize_money(snapshot.commission_total - pos.commission),
        swap_total=quantize_money(snapshot.swap_total - pos.swap),
        spread_cost_total=quantize_money(snapshot.spread_cost_total - pos.spread_cost),
        slippage_cost_total=quantize_money(snapshot.slippage_cost_total - pos.slippage_cost),
        closed_spread_cost_total=quantize_money(
            snapshot.closed_spread_cost_total - pos.closed_spread_cost
        ),
        closed_slippage_cost_total=quantize_money(
            snapshot.closed_slippage_cost_total - pos.closed_slippage_cost
        ),
        gross_realized_pnl=quantize_money(
            snapshot.gross_realized_pnl - pos.gross_realized_pnl
        ),
        net_realized_pnl=quantize_money(snapshot.net_realized_pnl - pos.net_realized_pnl),
        margin_call_active=new_mc,
        risk_day_start_balance=quantize_money(snapshot.risk_day_start_balance - prior_day_delta),
        risk_day_start_equity=quantize_money(snapshot.risk_day_start_equity - prior_day_delta),
        high_water_mark_equity=high_water_mark_equity,
        daily_realized_pnl=tuple(adjusted_daily),
        event_count=max(0, snapshot.event_count - removed_events_count),
        last_equity_point=last_eq,
        position_history_count=max(0, snapshot.position_history_count - 1),
        open_positions=shifted_open,
    )
