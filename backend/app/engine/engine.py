"""Phase 4A headless deterministic TradingEngineCore implementation."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal
from typing import Any

from app.candles.alignment import _trading_anchor_date_for_utc, resolve_anchor_utc_on_date
from app.core.anchors import (
    DailyCandleAnchor,
    default_daily_candle_anchor,
    parse_daily_candle_anchor,
)
from app.core.timeframes import ensure_utc, format_iso_utc, parse_iso_utc
from app.engine.account import AccountLedger
from app.engine.calculations import (
    LightEngineSnapshot,
    OrderPreviewResult,
    RiskCalculationResult,
    SymbolQuoteSnapshot,
    calculate_position_size_by_risk,
    compute_pip_value_account,
)
from app.engine.contracts import OrderSide, OrderType
from app.engine.conversion import ConversionProvider, FixedRateProvider
from app.engine.costs import (
    CommissionModel,
    MarginCallConfig,
    SlippageModel,
    StopOutConfig,
    SwapConfig,
    SwapUnit,
    ZeroCommission,
    ZeroSlippage,
    commission_model_from_dict,
    compute_adverse_slippage_price,
    compute_swap_amount_account,
    slippage_model_from_dict,
)
from app.engine.errors import (
    EngineConfigError,
    EngineError,
    EngineErrorCode,
    NonMonotonicBarError,
)
from app.engine.events import EquityRecorder, EventLog
from app.engine.fills import (
    BarQuotes,
    PendingTriggerOutcome,
    evaluate_pending_order,
    resolve_open_position_exit,
    resolve_same_bar_entry_exit,
)
from app.engine.margin import MarginModel, StandardMarginModel, get_margin_model
from app.engine.models import (
    MARGIN_LEVEL_QUANT,
    ZERO,
    ZERO_MONEY,
    AccountConfig,
    AccountMode,
    AccountState,
    ActionResult,
    BreakEvenRule,
    ChallengeStatus,
    CloseReason,
    DecimalLike,
    DistanceUnit,
    EngineBar,
    EngineEvent,
    EquityPoint,
    EventType,
    InstrumentSpec,
    IntrabarPolicy,
    MarginPriceBasis,
    Order,
    OrderStatus,
    Position,
    PositionStatus,
    StopOutOrder,
    TimeInForce,
    TrailingStopConfig,
    coerce_decimal,
    decimal_to_str,
)
from app.engine.orders import (
    parse_and_quantize_optional_price,
    validate_modify_pending_order,
    validate_modify_position,
    validate_new_order_inputs,
)
from app.engine.pricing import (
    DataSpread,
    FixedSpread,
    SessionSpread,
    SpreadModel,
    ZeroSpread,
    calculate_raw_pnl_quote,
    distance_unit_to_price,
    quantize_price,
    spread_model_from_dict,
)
from app.engine.risk import (
    BreachResponse,
    ChallengeConfig,
    ChallengeLockAction,
    ConsistencyRuleHook,
    DailyLossBasis,
    DrawdownMode,
    RiskConfig,
)
from app.instruments.models import Instrument
from app.providers.models import Bar

_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)
_HUNDRED = Decimal("100")
_TWO_DP = Decimal("0.01")


@dataclass(slots=True)
class _SymbolSlot:
    """Fast per-symbol execution state sharing list identity with history indices."""

    spec: InstrumentSpec
    margin_model: MarginModel
    open_list: list[Position]
    pending_list: list[Order]
    is_std_same_ccy: bool
    has_active_triggers: bool = False
    last_bar: EngineBar | None = None
    last_bar_time: datetime | None = None
    last_quotes: BarQuotes | None = None


class TradingEngineCore:
    """Headless, symbol-agnostic, Decimal-exact deterministic trading engine (Phase 4A)."""

    def __init__(
        self,
        config: AccountConfig,
        instruments: Iterable[Instrument] | None = None,
    ) -> None:
        self._config: AccountConfig = config
        self._acct_ccy: str = config.currency
        self._converter: ConversionProvider = (
            config.conversion_provider
            if config.conversion_provider is not None
            else FixedRateProvider(config.conversion_rates)
        )
        self._spread_model: SpreadModel = (
            config.spread_model if config.spread_model is not None else ZeroSpread()
        )
        self._is_zero_spread: bool = isinstance(self._spread_model, ZeroSpread)
        self._is_fast_bar_spread: bool = isinstance(
            self._spread_model, (ZeroSpread, FixedSpread, SessionSpread, DataSpread)
        )
        self._commission_model: CommissionModel = (
            config.commission_model if config.commission_model is not None else ZeroCommission()
        )
        self._is_zero_commission: bool = isinstance(self._commission_model, ZeroCommission)
        self._slippage_model: SlippageModel = (
            config.slippage_model if config.slippage_model is not None else ZeroSlippage()
        )
        self._is_zero_slippage: bool = isinstance(self._slippage_model, ZeroSlippage)
        self._is_open_price_margin: bool = config.margin_price_basis == MarginPriceBasis.OPEN_PRICE
        self._custom_margin_model: MarginModel | None = config.margin_model
        self._swap_config: SwapConfig | None = config.swap_config
        self._swap_enabled: bool = config.swap_config is not None and config.swap_config.enabled
        self._swap_anchor: DailyCandleAnchor | None = (
            config.swap_config.resolved_anchor(config.daily_anchor)
            if self._swap_enabled and config.swap_config is not None
            else None
        )
        self._swap_next_rollover_utc: datetime | None = None
        self._margin_call: MarginCallConfig | None = config.margin_call
        self._margin_call_enabled: bool = (
            config.margin_call is not None and config.margin_call.enabled
        )
        self._stop_out: StopOutConfig | None = config.stop_out
        self._stop_out_enabled: bool = config.stop_out is not None and config.stop_out.enabled
        self._margin_safety_enabled: bool = self._margin_call_enabled or self._stop_out_enabled
        self._risk: RiskConfig | None = config.risk
        self._challenge: ChallengeConfig | None = (
            config.challenge
            if (config.challenge is not None and config.challenge.enabled)
            else None
        )
        self._risk_or_challenge_enabled: bool = (
            self._risk is not None or self._challenge is not None
        )
        self._has_bar_hooks: bool = (
            self._swap_enabled or self._margin_safety_enabled or self._risk_or_challenge_enabled
        )
        self._default_trailing_stop: TrailingStopConfig | None = config.default_trailing_stop
        self._default_break_even: BreakEvenRule | None = config.default_break_even
        self._has_default_automation: bool = (
            self._default_trailing_stop is not None or self._default_break_even is not None
        )

        init_time = config.initial_time_utc if config.initial_time_utc is not None else _EPOCH_UTC
        self._current_time_utc: datetime = init_time
        self._ledger = AccountLedger(config=config, initial_time_utc=init_time)
        if self._challenge is not None:
            self._ledger.challenge_status = ChallengeStatus.ACTIVE

        self._risk_day_anchor: DailyCandleAnchor = (
            self._risk.daily_anchor
            if (self._risk is not None and self._risk.daily_anchor is not None)
            else (
                self._challenge.daily_anchor
                if (self._challenge is not None and self._challenge.daily_anchor is not None)
                else (
                    config.daily_anchor
                    if config.daily_anchor is not None
                    else default_daily_candle_anchor()
                )
            )
        )
        self._order_day_anchor: DailyCandleAnchor = (
            config.daily_anchor
            if config.daily_anchor is not None
            else default_daily_candle_anchor()
        )
        self._risk_day_date: date | None = None
        self._risk_day_next_utc: datetime | None = None
        self._risk_day_start_balance: Decimal = self._ledger.balance
        self._risk_day_start_equity: Decimal = self._ledger.equity
        self._high_water_mark_equity: Decimal = self._ledger.equity
        self._challenge_start_utc: datetime | None = config.initial_time_utc
        self._trading_days_done: set[date] = set()
        self._daily_realized_pnl: dict[date, Decimal] = {}
        self._next_order_expiry_utc: datetime | None = None
        self._next_oco_seq: int = 1
        self._oco_groups: dict[str, list[str]] = {}

        self._events = EventLog()
        self._equity = EquityRecorder(sample_interval_seconds=config.equity_sample_interval_seconds)
        self._record_snapshot_point(init_time, force=True, emit_event=False)

        self._specs: dict[str, InstrumentSpec] = {}
        self._margin_models: dict[str, MarginModel] = {}
        self._sym_slots: dict[str, _SymbolSlot] = {}
        self._cached_sym: str = ""
        self._cached_slot: _SymbolSlot | None = None
        self._leverage_dec: Decimal = Decimal(config.leverage)
        self._money_quant: Decimal = config.money_quant

        self._orders: dict[str, Order] = {}
        self._order_history: list[Order] = []
        self._order_index_by_id: dict[str, int] = {}
        self._pending_by_symbol: dict[str, list[Order]] = {}

        self._positions: dict[str, Position] = {}
        self._position_history: list[Position] = []
        self._position_index_by_id: dict[str, int] = {}
        self._open_positions: list[Position] = []
        self._open_by_symbol: dict[str, list[Position]] = {}

        self._next_order_seq: int = 1
        self._next_position_seq: int = 1

        if instruments is not None:
            for inst in instruments:
                self.register_instrument(inst)

    # ------------------------------------------------------------------
    # Properties & Inspection
    # ------------------------------------------------------------------
    @property
    def config(self) -> AccountConfig:
        """Account configuration bound to this engine."""
        return self._config

    @property
    def current_time_utc(self) -> datetime:
        """Latest UTC simulation timestamp seen by the engine."""
        return self._current_time_utc

    def register_instrument(self, instrument: Instrument) -> InstrumentSpec:
        """Register or update an instrument specification from the registry."""
        spec = InstrumentSpec.from_instrument(instrument)
        margin_model = (
            self._custom_margin_model
            if self._custom_margin_model is not None
            else get_margin_model(spec.margin_mode)
        )
        self._specs[spec.symbol] = spec
        self._margin_models[spec.symbol] = margin_model
        open_list = self._open_by_symbol.setdefault(spec.symbol, [])
        pending_list = self._pending_by_symbol.setdefault(spec.symbol, [])
        existing = self._sym_slots.get(spec.symbol)
        slot = _SymbolSlot(
            spec=spec,
            margin_model=margin_model,
            open_list=open_list,
            pending_list=pending_list,
            is_std_same_ccy=(
                spec.quote_currency == self._acct_ccy
                and isinstance(margin_model, StandardMarginModel)
            ),
            has_active_triggers=(
                existing.has_active_triggers if existing is not None else False
            ),
            last_bar=existing.last_bar if existing is not None else None,
            last_bar_time=existing.last_bar_time if existing is not None else None,
            last_quotes=None,
        )
        self._sym_slots[spec.symbol] = slot
        if self._cached_sym == spec.symbol:
            self._cached_slot = slot
        return spec

    def get_instrument(self, symbol: str) -> InstrumentSpec | None:
        """Return compiled InstrumentSpec for symbol, or None if not registered."""
        return self._specs.get(symbol)

    def last_bar(self, symbol: str) -> EngineBar | None:
        """Return the last EngineBar processed for symbol, if any."""
        slot = self._sym_slots.get(symbol)
        return slot.last_bar if slot is not None else None

    def get_account_state(self) -> AccountState:
        """Return current immutable AccountState snapshot."""
        return self._ledger.snapshot()

    def get_order(self, order_id: str) -> Order | None:
        """Return a clone of an order by ID, or None if missing."""
        order = self._orders.get(order_id)
        return order.clone() if order is not None else None

    def get_orders(
        self,
        *,
        status: OrderStatus | None = None,
        symbol: str | None = None,
    ) -> list[Order]:
        """Return cloned orders optionally filtered by status and/or symbol."""
        return [
            ord_.clone()
            for ord_ in self._order_history
            if (status is None or ord_.status == status)
            and (symbol is None or ord_.symbol == symbol)
        ]

    def get_pending_orders(self, *, symbol: str | None = None) -> list[Order]:
        """Return cloned pending orders optionally filtered by symbol."""
        if symbol is not None:
            return [ord_.clone() for ord_ in self._pending_by_symbol.get(symbol, ())]
        return [ord_.clone() for ord_ in self._order_history if ord_.status == OrderStatus.PENDING]

    def get_position(self, position_id: str) -> Position | None:
        """Return a clone of a position by ID, or None if missing."""
        pos = self._positions.get(position_id)
        return pos.clone() if pos is not None else None

    def get_open_positions(self, *, symbol: str | None = None) -> list[Position]:
        """Return cloned open positions optionally filtered by symbol."""
        source = (
            self._open_by_symbol.get(symbol, ()) if symbol is not None else self._open_positions
        )
        return [pos.clone() for pos in source]

    def get_closed_positions(self, *, symbol: str | None = None) -> list[Position]:
        """Return cloned closed positions optionally filtered by symbol."""
        return [
            pos.clone()
            for pos in self._position_history
            if pos.status == PositionStatus.CLOSED and (symbol is None or pos.symbol == symbol)
        ]

    def get_events(self, *, since_seq: int = 0) -> list[EngineEvent]:
        """Return append-only engine events with seq > since_seq."""
        return self._events.since(since_seq)

    def get_equity_curve(self) -> list[EquityPoint]:
        """Return recorded equity curve points."""
        return self._equity.points

    # ------------------------------------------------------------------
    # Pure Pre-Trade Preview, Sizing, and Quote Helpers (Phase 4C)
    # ------------------------------------------------------------------
    def get_symbol_quote(self, symbol: str) -> SymbolQuoteSnapshot:
        """Return current bid/ask/spread/pip metrics for a registered symbol."""
        norm_symbol = symbol.strip()
        spec = self._specs.get(norm_symbol)
        if spec is None:
            raise EngineError(EngineErrorCode.UNKNOWN_SYMBOL, f"Unknown symbol: {norm_symbol!r}.")
        slot = self._sym_slots[norm_symbol]
        quotes = self._get_quotes(norm_symbol)
        cur_bid = quotes.c_bid if quotes is not None else None
        cur_ask = quotes.c_ask if quotes is not None else None
        spread_px = (
            quantize_price(cur_ask - cur_bid, spec)
            if (cur_bid is not None and cur_ask is not None)
            else quantize_price(ZERO, spec)
        )
        spread_pips = (spread_px / spec.pip_size).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
        pip_val_lot = (
            compute_pip_value_account(
                spec=spec,
                volume=Decimal("1"),
                account_currency=self._acct_ccy,
                converter=self._converter,
                money_quant=self._money_quant,
            )
            if self._converter.has_rate(spec.quote_currency, self._acct_ccy)
            else self._ledger._zero_money
        )
        return SymbolQuoteSnapshot(
            symbol=spec.symbol,
            time_utc=slot.last_bar_time,
            bid=cur_bid,
            ask=cur_ask,
            spread_price=spread_px,
            spread_pips=spread_pips,
            pip_value_per_lot=pip_val_lot,
            contract_size=spec.contract_size,
            digits=spec.digits,
            pip_size=spec.pip_size,
            tick_size=spec.tick_size,
            tick_value=spec.tick_value,
            lot_min=spec.lot_min,
            lot_max=spec.lot_max,
            lot_step=spec.lot_step,
            base_currency=spec.base_currency,
            quote_currency=spec.quote_currency,
            margin_currency=spec.margin_currency,
        )

    def calculate_risk_size(
        self,
        *,
        symbol: str,
        risk_percent: DecimalLike | None = None,
        risk_amount: DecimalLike | None = None,
        risk_basis: str = "balance",
        sl_distance: DecimalLike | None = None,
        sl_unit: DistanceUnit | str = DistanceUnit.PRICE,
        entry_price: DecimalLike | None = None,
        sl_price: DecimalLike | None = None,
    ) -> RiskCalculationResult:
        """Compute rounded/clamped lot size for a risk budget without mutating state."""
        norm_symbol = symbol.strip()
        spec = self._specs.get(norm_symbol)
        if spec is None:
            raise EngineError(EngineErrorCode.UNKNOWN_SYMBOL, f"Unknown symbol: {norm_symbol!r}.")
        return calculate_position_size_by_risk(
            spec=spec,
            account_balance=self._ledger.balance,
            account_equity=self._ledger.equity,
            account_currency=self._acct_ccy,
            converter=self._converter,
            money_quant=self._money_quant,
            risk_percent=risk_percent,
            risk_amount=risk_amount,
            risk_basis=risk_basis,
            sl_distance=sl_distance,
            sl_unit=sl_unit,
            entry_price=entry_price,
            sl_price=sl_price,
        )

    def preview_order(
        self,
        *,
        symbol: str,
        side: OrderSide | str,
        order_type: OrderType | str,
        volume: DecimalLike,
        price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        time_in_force: TimeInForce | str = TimeInForce.GTC,
        expire_time: datetime | None = None,
    ) -> OrderPreviewResult:
        """Validate and compute full margin, P&L, and cost impact without mutating engine state."""
        norm_symbol = symbol.strip()
        parsed_side = OrderSide(side)
        parsed_type = OrderType(order_type)
        parsed_tif = TimeInForce(time_in_force)
        spec = self._specs.get(norm_symbol)
        quotes = self._get_quotes(norm_symbol)
        cur_bid = quotes.c_bid if quotes is not None else None
        cur_ask = quotes.c_ask if quotes is not None else None
        now = self._current_time_utc
        zero_m = self._ledger._zero_money

        err, norm_vol, norm_px, norm_stop, norm_limit, norm_sl, norm_tp, entry_ref = (
            validate_new_order_inputs(
                spec=spec,
                symbol=norm_symbol,
                side=parsed_side,
                order_type=parsed_type,
                raw_volume=volume,
                raw_price=price,
                raw_stop_price=stop_price,
                raw_limit_price=limit_price,
                raw_sl=sl,
                raw_tp=tp,
                current_bid=cur_bid,
                current_ask=cur_ask,
                config=self._config,
                converter=self._converter,
            )
        )

        # Also check account lock / challenge status (keeping pricing metrics populated).
        if err is None:
            if self._ledger.risk_locked:
                err = (
                    EngineErrorCode.ACCOUNT_LOCKED,
                    self._ledger.risk_lock_reason or "Account is risk-locked.",
                )
            elif self._challenge is not None and self._ledger.challenge_status in (
                ChallengeStatus.PASSED,
                ChallengeStatus.FAILED,
            ):
                err = (
                    EngineErrorCode.ACCOUNT_LOCKED,
                    (
                        f"Account locked because challenge already ended "
                        f"({self._ledger.challenge_status.value})."
                    ),
                )

        if err is None and parsed_type != OrderType.MARKET:
            if parsed_tif == TimeInForce.GTD:
                if expire_time is None:
                    err = (EngineErrorCode.INVALID_CONFIG, "GTD order requires expire_time.")
                elif ensure_utc(expire_time) <= now:
                    err = (
                        EngineErrorCode.INVALID_CONFIG,
                        "GTD expire_time must be strictly after current simulation time.",
                    )
            elif parsed_tif != TimeInForce.DAY and expire_time is not None:
                err = (
                    EngineErrorCode.INVALID_CONFIG,
                    "expire_time is only valid with TimeInForce.GTD.",
                )

        if err is None and spec is not None and not self._commission_model.check_currency_available(
            spec=spec, account_currency=self._acct_ccy, converter=self._converter
        ):
            err = (
                EngineErrorCode.MISSING_CONVERSION_RATE,
                f"Missing conversion rate for commission currency on {spec.symbol}.",
            )

        if (
            err is None
            and spec is not None
            and self._swap_enabled
            and self._swap_config is not None
        ):
            swap_rate = self._swap_config.rate_for_symbol(spec.symbol)
            if (
                swap_rate is not None
                and swap_rate.unit == SwapUnit.MONEY_PER_LOT
                and swap_rate.currency is not None
                and swap_rate.currency != self._acct_ccy
                and not self._converter.has_rate(swap_rate.currency, self._acct_ccy)
            ):
                err = (
                    EngineErrorCode.MISSING_CONVERSION_RATE,
                    (
                        f"Missing conversion rate for swap currency "
                        f"{swap_rate.currency}->{self._acct_ccy} on {spec.symbol}."
                    ),
                )

        if err is None and self._risk is not None and spec is not None:
            err = self._check_order_risk_limits(
                symbol=norm_symbol, side=parsed_side, volume=norm_vol
            )

        projected_px: Decimal | None = entry_ref if entry_ref > ZERO else None
        if projected_px is None and quotes is not None:
            if parsed_type == OrderType.MARKET:
                projected_px = cur_ask if parsed_side == OrderSide.BUY else cur_bid
            elif parsed_type in (OrderType.LIMIT, OrderType.STOP) and norm_px is not None:
                projected_px = norm_px
            elif parsed_type == OrderType.STOP_LIMIT and norm_limit is not None:
                projected_px = norm_limit

        if (
            spec is not None
            and quotes is not None
            and projected_px is not None
            and parsed_type == OrderType.MARKET
            and not self._is_zero_slippage
        ):
            projected_px, _ = self._apply_slippage(
                spec=spec,
                action_side=parsed_side,
                raw_price=projected_px,
                bar_range=quotes.bar_range,
            )

        req_margin = zero_m
        proj_used = self._ledger.used_margin
        free_after = self._ledger.free_margin
        ml_after = self._ledger.margin_level
        est_comm = zero_m
        est_spread_cost = zero_m
        spread_px = (
            quantize_price(cur_ask - cur_bid, spec)
            if (spec is not None and cur_bid is not None and cur_ask is not None)
            else ZERO
        )
        has_rate = (
            spec is not None and self._converter.has_rate(spec.quote_currency, self._acct_ccy)
        )
        pip_val_lot = (
            compute_pip_value_account(
                spec=spec,
                volume=Decimal("1"),
                account_currency=self._acct_ccy,
                converter=self._converter,
                money_quant=self._money_quant,
            )
            if has_rate and spec is not None
            else zero_m
        )
        pip_val = (
            compute_pip_value_account(
                spec=spec,
                volume=norm_vol,
                account_currency=self._acct_ccy,
                converter=self._converter,
                money_quant=self._money_quant,
            )
            if has_rate and spec is not None and norm_vol > ZERO
            else zero_m
        )

        if (
            spec is not None
            and quotes is not None
            and projected_px is not None
            and norm_vol > ZERO
            and has_rate
        ):
            margin_err, req_margin, proj_used, free_after, ml_after, est_comm = (
                self._evaluate_margin_impact(
                    spec=spec,
                    side=parsed_side,
                    volume=norm_vol,
                    exec_price=projected_px,
                    quotes=quotes,
                )
            )
            if err is None and margin_err is not None:
                err = margin_err
            if spread_px > ZERO:
                est_spread_cost = self._convert_quote_money(
                    spread_px * norm_vol * spec.contract_size, spec.quote_currency
                )

        pnl_sl, pnl_tp, sl_pips, tp_pips, rr_ratio = self._compute_sl_tp_preview_metrics(
            spec=spec,
            side=parsed_side,
            volume=norm_vol,
            entry_px=projected_px,
            sl=norm_sl,
            tp=norm_tp,
            err=err,
            has_rate=has_rate,
        )

        return OrderPreviewResult(
            valid=err is None,
            rejection_code=err[0] if err is not None else None,
            rejection_reason=err[1] if err is not None else None,
            symbol=spec.symbol if spec is not None else norm_symbol,
            action="new_order",
            side=parsed_side,
            order_type=parsed_type,
            volume=norm_vol,
            entry_price=projected_px,
            sl=norm_sl,
            tp=norm_tp,
            current_bid=cur_bid,
            current_ask=cur_ask,
            spread_price=spread_px,
            required_margin=req_margin,
            projected_used_margin=proj_used,
            free_margin_after=free_after,
            margin_level_after=ml_after,
            estimated_open_commission=est_comm,
            estimated_spread_cost=est_spread_cost,
            pnl_at_sl=pnl_sl,
            pnl_at_tp=pnl_tp,
            risk_reward_ratio=rr_ratio,
            pip_value=pip_val,
            pip_value_per_lot=pip_val_lot,
            sl_pips=sl_pips,
            tp_pips=tp_pips,
        )

    def preview_position_modify(
        self,
        position_id: str,
        *,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        clear_sl: bool = False,
        clear_tp: bool = False,
    ) -> OrderPreviewResult:
        """Preview SL/TP drag or edit on an open position without mutating state."""
        pos = self._positions.get(position_id)
        if pos is None:
            raise EngineError(
                EngineErrorCode.POSITION_NOT_FOUND, f"Position {position_id!r} not found."
            )
        if pos.status != PositionStatus.OPEN:
            raise EngineError(
                EngineErrorCode.POSITION_NOT_OPEN, f"Position {position_id!r} is already closed."
            )
        spec = self._specs[pos.symbol]
        quotes = self._get_quotes(pos.symbol)
        assert quotes is not None
        zero_m = self._ledger._zero_money

        err: tuple[EngineErrorCode, str] | None = None
        new_sl: Decimal | None = None if clear_sl else pos.sl
        if sl is not None and not clear_sl:
            new_sl, err = parse_and_quantize_optional_price(sl, field_name="sl", spec=spec)
        new_tp: Decimal | None = None if clear_tp else pos.tp
        if err is None and tp is not None and not clear_tp:
            new_tp, err = parse_and_quantize_optional_price(tp, field_name="tp", spec=spec)
        if err is None:
            err = validate_modify_position(
                position=pos,
                current_bid=quotes.c_bid,
                current_ask=quotes.c_ask,
                new_sl=new_sl,
                new_tp=new_tp,
            )

        has_rate = self._converter.has_rate(spec.quote_currency, self._acct_ccy)
        pnl_sl, pnl_tp, sl_pips, tp_pips, rr_ratio = self._compute_sl_tp_preview_metrics(
            spec=spec,
            side=pos.side,
            volume=pos.volume,
            entry_px=pos.open_price,
            sl=new_sl,
            tp=new_tp,
            err=err,
            has_rate=has_rate,
        )
        spread_px = quantize_price(quotes.c_ask - quotes.c_bid, spec)
        pip_val_lot = compute_pip_value_account(
            spec=spec,
            volume=Decimal("1"),
            account_currency=self._acct_ccy,
            converter=self._converter,
            money_quant=self._money_quant,
        )
        pip_val = compute_pip_value_account(
            spec=spec,
            volume=pos.volume,
            account_currency=self._acct_ccy,
            converter=self._converter,
            money_quant=self._money_quant,
        )
        return OrderPreviewResult(
            valid=err is None,
            rejection_code=err[0] if err is not None else None,
            rejection_reason=err[1] if err is not None else None,
            symbol=pos.symbol,
            action="modify_position",
            side=pos.side,
            order_type=None,
            volume=pos.volume,
            entry_price=pos.open_price,
            sl=new_sl,
            tp=new_tp,
            current_bid=quotes.c_bid,
            current_ask=quotes.c_ask,
            spread_price=spread_px,
            required_margin=zero_m,
            projected_used_margin=self._ledger.used_margin,
            free_margin_after=self._ledger.free_margin,
            margin_level_after=self._ledger.margin_level,
            estimated_open_commission=zero_m,
            estimated_spread_cost=zero_m,
            pnl_at_sl=pnl_sl,
            pnl_at_tp=pnl_tp,
            risk_reward_ratio=rr_ratio,
            pip_value=pip_val,
            pip_value_per_lot=pip_val_lot,
            sl_pips=sl_pips,
            tp_pips=tp_pips,
        )

    def _parse_pending_order_edits(
        self,
        order: Order,
        spec: InstrumentSpec,
        *,
        price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        clear_sl: bool = False,
        clear_tp: bool = False,
    ) -> tuple[
        Decimal | None,
        Decimal | None,
        Decimal | None,
        Decimal | None,
        Decimal | None,
        tuple[EngineErrorCode, str] | None,
    ]:
        new_price = order.price
        if price is not None:
            parsed, err = parse_and_quantize_optional_price(price, field_name="price", spec=spec)
            if err is not None:
                return new_price, order.stop_price, order.limit_price, order.sl, order.tp, err
            new_price = parsed

        new_stop = order.stop_price
        if stop_price is not None:
            parsed, err = parse_and_quantize_optional_price(
                stop_price, field_name="stop_price", spec=spec
            )
            if err is not None:
                return new_price, new_stop, order.limit_price, order.sl, order.tp, err
            new_stop = parsed

        new_limit = order.limit_price
        if limit_price is not None:
            parsed, err = parse_and_quantize_optional_price(
                limit_price, field_name="limit_price", spec=spec
            )
            if err is not None:
                return new_price, new_stop, new_limit, order.sl, order.tp, err
            new_limit = parsed

        new_sl: Decimal | None = None if clear_sl else order.sl
        if sl is not None and not clear_sl:
            parsed, err = parse_and_quantize_optional_price(sl, field_name="sl", spec=spec)
            if err is not None:
                return new_price, new_stop, new_limit, new_sl, order.tp, err
            new_sl = parsed

        new_tp: Decimal | None = None if clear_tp else order.tp
        if tp is not None and not clear_tp:
            parsed, err = parse_and_quantize_optional_price(tp, field_name="tp", spec=spec)
            if err is not None:
                return new_price, new_stop, new_limit, new_sl, new_tp, err
            new_tp = parsed

        return new_price, new_stop, new_limit, new_sl, new_tp, None

    def preview_order_modify(
        self,
        order_id: str,
        *,
        price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        clear_sl: bool = False,
        clear_tp: bool = False,
    ) -> OrderPreviewResult:
        """Preview trigger price or SL/TP edit on a pending order without mutating state."""
        order = self._orders.get(order_id)
        if order is None:
            raise EngineError(EngineErrorCode.ORDER_NOT_FOUND, f"Order {order_id!r} not found.")
        if order.status != OrderStatus.PENDING:
            raise EngineError(
                EngineErrorCode.ORDER_NOT_PENDING,
                f"Order {order_id!r} is {order.status.value}, not pending.",
            )
        spec = self._specs[order.symbol]
        quotes = self._get_quotes(order.symbol)
        assert quotes is not None
        zero_m = self._ledger._zero_money

        new_price, new_stop, new_limit, new_sl, new_tp, err = self._parse_pending_order_edits(
            order,
            spec,
            price=price,
            stop_price=stop_price,
            limit_price=limit_price,
            sl=sl,
            tp=tp,
            clear_sl=clear_sl,
            clear_tp=clear_tp,
        )
        if err is None:
            err = validate_modify_pending_order(
                order=order,
                spec=spec,
                current_bid=quotes.c_bid,
                current_ask=quotes.c_ask,
                new_price=new_price,
                new_stop_price=new_stop,
                new_limit_price=new_limit,
                new_sl=new_sl,
                new_tp=new_tp,
            )

        entry_ref = (
            new_limit
            if order.type == OrderType.STOP_LIMIT
            else (new_price if new_price is not None else new_stop)
        )
        has_rate = self._converter.has_rate(spec.quote_currency, self._acct_ccy)
        pnl_sl, pnl_tp, sl_pips, tp_pips, rr_ratio = self._compute_sl_tp_preview_metrics(
            spec=spec,
            side=order.side,
            volume=order.volume,
            entry_px=entry_ref,
            sl=new_sl,
            tp=new_tp,
            err=err,
            has_rate=has_rate,
        )
        spread_px = quantize_price(quotes.c_ask - quotes.c_bid, spec)
        pip_val_lot = (
            compute_pip_value_account(
                spec=spec,
                volume=Decimal("1"),
                account_currency=self._acct_ccy,
                converter=self._converter,
                money_quant=self._money_quant,
            )
            if has_rate
            else zero_m
        )
        pip_val = (
            compute_pip_value_account(
                spec=spec,
                volume=order.volume,
                account_currency=self._acct_ccy,
                converter=self._converter,
                money_quant=self._money_quant,
            )
            if has_rate
            else zero_m
        )
        return OrderPreviewResult(
            valid=err is None,
            rejection_code=err[0] if err is not None else None,
            rejection_reason=err[1] if err is not None else None,
            symbol=order.symbol,
            action="modify_order",
            side=order.side,
            order_type=order.type,
            volume=order.volume,
            entry_price=entry_ref,
            sl=new_sl,
            tp=new_tp,
            current_bid=quotes.c_bid,
            current_ask=quotes.c_ask,
            spread_price=spread_px,
            required_margin=zero_m,
            projected_used_margin=self._ledger.used_margin,
            free_margin_after=self._ledger.free_margin,
            margin_level_after=self._ledger.margin_level,
            estimated_open_commission=zero_m,
            estimated_spread_cost=zero_m,
            pnl_at_sl=pnl_sl,
            pnl_at_tp=pnl_tp,
            risk_reward_ratio=rr_ratio,
            pip_value=pip_val,
            pip_value_per_lot=pip_val_lot,
            sl_pips=sl_pips,
            tp_pips=tp_pips,
        )

    def preview_position_tool(
        self,
        *,
        symbol: str,
        side: OrderSide | str,
        order_type: OrderType | str | None = None,
        entry_price: DecimalLike | None = None,
        sl_price: DecimalLike | None = None,
        tp_price: DecimalLike | None = None,
        risk_percent: DecimalLike | None = "1",
        risk_amount: DecimalLike | None = None,
        risk_basis: str = "balance",
        rr_ratio: DecimalLike = "2",
    ) -> dict[str, Any]:
        """Compute default/edited Long/Short planning box via Decimal risk sizing + preview."""
        norm_symbol = symbol.strip()
        spec = self._specs.get(norm_symbol)
        if spec is None:
            raise EngineError(EngineErrorCode.UNKNOWN_SYMBOL, f"Unknown symbol {norm_symbol!r}.")
        quotes = self._get_quotes(norm_symbol)
        if quotes is None:
            raise EngineError(
                EngineErrorCode.INVALID_PRICE,
                f"No quote available yet for {norm_symbol!r}.",
            )
        parsed_side = OrderSide(side)
        market_ref = quotes.c_ask if parsed_side == OrderSide.BUY else quotes.c_bid

        if entry_price is not None:
            entry_px = quantize_price(
                coerce_decimal(entry_price, field_name="entry_price"), spec
            )
        else:
            entry_px = quantize_price(market_ref, spec)

        if order_type is not None:
            resolved_type = OrderType(order_type)
            if resolved_type == OrderType.MARKET:
                entry_px = quantize_price(market_ref, spec)
        elif parsed_side == OrderSide.BUY:
            if entry_px < quotes.c_ask:
                resolved_type = OrderType.LIMIT
            elif entry_px > quotes.c_ask:
                resolved_type = OrderType.STOP
            else:
                resolved_type = OrderType.MARKET
        else:
            if entry_px > quotes.c_bid:
                resolved_type = OrderType.LIMIT
            elif entry_px < quotes.c_bid:
                resolved_type = OrderType.STOP
            else:
                resolved_type = OrderType.MARKET

        slot = self._sym_slots.get(norm_symbol)
        bar_range = (
            slot.last_bar.high - slot.last_bar.low
            if (slot is not None and slot.last_bar is not None)
            else ZERO
        )
        default_sl_dist = quantize_price(
            max(bar_range, spec.pip_size * Decimal("50"), spec.tick_size * Decimal("10")),
            spec,
        )
        if default_sl_dist <= ZERO:
            default_sl_dist = spec.tick_size * Decimal("10")

        if sl_price is not None:
            resolved_sl = quantize_price(coerce_decimal(sl_price, field_name="sl_price"), spec)
        else:
            raw_sl = (
                entry_px - default_sl_dist
                if parsed_side == OrderSide.BUY
                else entry_px + default_sl_dist
            )
            resolved_sl = quantize_price(raw_sl, spec)

        parsed_rr = coerce_decimal(rr_ratio, field_name="rr_ratio")
        if parsed_rr <= ZERO:
            parsed_rr = Decimal("2")
        sl_dist_abs = abs(entry_px - resolved_sl)
        if sl_dist_abs <= ZERO:
            sl_dist_abs = default_sl_dist
        if tp_price is not None:
            resolved_tp = quantize_price(coerce_decimal(tp_price, field_name="tp_price"), spec)
        else:
            resolved_tp = quantize_price(
                entry_px + (sl_dist_abs * parsed_rr)
                if parsed_side == OrderSide.BUY
                else entry_px - (sl_dist_abs * parsed_rr),
                spec,
            )

        risk_res: RiskCalculationResult | None = None
        if abs(entry_px - resolved_sl) > ZERO:
            try:
                risk_res = self.calculate_risk_size(
                    symbol=spec.symbol,
                    risk_percent=risk_percent,
                    risk_amount=risk_amount,
                    risk_basis=risk_basis,
                    entry_price=entry_px,
                    sl_price=resolved_sl,
                )
            except EngineError:
                risk_res = None

        eff_vol = risk_res.suggested_volume if risk_res is not None else spec.lot_min
        preview = self.preview_order(
            symbol=spec.symbol,
            side=parsed_side,
            order_type=resolved_type,
            volume=eff_vol,
            price=entry_px if resolved_type in (OrderType.LIMIT, OrderType.STOP) else None,
            stop_price=entry_px if resolved_type == OrderType.STOP_LIMIT else None,
            limit_price=entry_px if resolved_type == OrderType.STOP_LIMIT else None,
            sl=resolved_sl,
            tp=resolved_tp,
        )
        return {
            "symbol": spec.symbol,
            "side": parsed_side.value,
            "order_type": resolved_type.value,
            "entry_price": decimal_to_str(entry_px) or "0",
            "sl_price": decimal_to_str(resolved_sl) or "0",
            "tp_price": decimal_to_str(resolved_tp) or "0",
            "suggested_volume": decimal_to_str(eff_vol) or "0",
            "raw_volume": (
                decimal_to_str(risk_res.raw_volume)
                if risk_res is not None
                else (decimal_to_str(eff_vol) or "0")
            ),
            "clamped": risk_res.clamped if risk_res is not None else False,
            "clamp_note": risk_res.clamp_note if risk_res is not None else None,
            "account_currency": self._acct_ccy,
            "risk_basis": risk_basis,
            "actual_risk_amount": (
                decimal_to_str(risk_res.actual_risk_amount) if risk_res is not None else "0.00"
            ),
            "actual_risk_percent": (
                decimal_to_str(risk_res.actual_risk_percent) if risk_res is not None else "0.00"
            ),
            "pnl_at_sl": decimal_to_str(preview.pnl_at_sl),
            "pnl_at_tp": decimal_to_str(preview.pnl_at_tp),
            "risk_reward_ratio": decimal_to_str(preview.risk_reward_ratio),
            "sl_pips": decimal_to_str(preview.sl_pips),
            "tp_pips": decimal_to_str(preview.tp_pips),
            "required_margin": decimal_to_str(preview.required_margin) or "0.00",
            "free_margin_after": decimal_to_str(preview.free_margin_after) or "0.00",
            "valid": preview.valid,
            "rejection_code": preview.rejection_code.value if preview.rejection_code else None,
            "rejection_reason": preview.rejection_reason,
            "digits": spec.digits,
            "tick_size": decimal_to_str(spec.tick_size) or "0.01",
        }

    def _compute_sl_tp_preview_metrics(
        self,
        *,
        spec: InstrumentSpec | None,
        side: OrderSide,
        volume: Decimal,
        entry_px: Decimal | None,
        sl: Decimal | None,
        tp: Decimal | None,
        err: tuple[EngineErrorCode, str] | None,
        has_rate: bool,
    ) -> tuple[
        Decimal | None,
        Decimal | None,
        Decimal | None,
        Decimal | None,
        Decimal | None,
    ]:
        if spec is None or entry_px is None or volume <= ZERO or not has_rate:
            return None, None, None, None, None
        pnl_sl: Decimal | None = None
        pnl_tp: Decimal | None = None
        sl_pips: Decimal | None = None
        tp_pips: Decimal | None = None
        if sl is not None:
            raw_sl_q = calculate_raw_pnl_quote(
                side=side,
                open_price=entry_px,
                exit_price=sl,
                volume=volume,
                contract_size=spec.contract_size,
            )
            pnl_sl = self._convert_quote_money(raw_sl_q, spec.quote_currency)
            sl_pips = (abs(entry_px - sl) / spec.pip_size).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
        if tp is not None:
            raw_tp_q = calculate_raw_pnl_quote(
                side=side,
                open_price=entry_px,
                exit_price=tp,
                volume=volume,
                contract_size=spec.contract_size,
            )
            pnl_tp = self._convert_quote_money(raw_tp_q, spec.quote_currency)
            tp_pips = (abs(tp - entry_px) / spec.pip_size).quantize(_TWO_DP, rounding=ROUND_HALF_UP)

        rr_ratio: Decimal | None = None
        invalid_sl_tp = err is not None and err[0] in (
            EngineErrorCode.INVALID_STOP_LOSS,
            EngineErrorCode.INVALID_TAKE_PROFIT,
        )
        if sl is not None and tp is not None and not invalid_sl_tp:
            sl_dist = abs(entry_px - sl)
            tp_dist = abs(tp - entry_px)
            if sl_dist > ZERO:
                rr_ratio = (tp_dist / sl_dist).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
        return pnl_sl, pnl_tp, sl_pips, tp_pips, rr_ratio

    def convert_sl_tp_value(
        self,
        *,
        symbol: str,
        side: OrderSide | str,
        order_type: OrderType | str = OrderType.MARKET,
        volume: DecimalLike = "0.01",
        entry_price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        target: str = "sl",
        input_unit: str = "price",
        input_value: DecimalLike = "0",
        sl_price: DecimalLike | None = None,
    ) -> dict[str, Any]:
        """Convert SL/TP input across price/pips/ticks/points/money/%balance/R:R."""
        norm_symbol = symbol.strip()
        spec = self._specs.get(norm_symbol)
        if spec is None:
            raise EngineError(EngineErrorCode.UNKNOWN_SYMBOL, f"Unknown symbol {norm_symbol!r}.")
        quotes = self._get_quotes(norm_symbol)
        if quotes is None:
            raise EngineError(
                EngineErrorCode.INVALID_PRICE,
                f"No quote available yet for {norm_symbol!r}.",
            )
        if not self._converter.has_rate(spec.quote_currency, self._acct_ccy):
            raise EngineError(
                EngineErrorCode.MISSING_CONVERSION_RATE,
                f"Missing conversion rate {spec.quote_currency}->{self._acct_ccy}.",
            )

        parsed_side = OrderSide(side)
        parsed_type = OrderType(order_type)
        raw_vol = coerce_decimal(volume, field_name="volume")
        eff_vol = raw_vol if raw_vol > ZERO else spec.lot_min

        resolved_entry: Decimal | None = None
        if parsed_type == OrderType.MARKET:
            resolved_entry = quotes.c_ask if parsed_side == OrderSide.BUY else quotes.c_bid
        elif parsed_type in (OrderType.LIMIT, OrderType.STOP) and entry_price is not None:
            resolved_entry = quantize_price(
                coerce_decimal(entry_price, field_name="entry_price"), spec
            )
        elif parsed_type == OrderType.STOP_LIMIT:
            if limit_price is not None:
                resolved_entry = quantize_price(
                    coerce_decimal(limit_price, field_name="limit_price"), spec
                )
            elif stop_price is not None:
                resolved_entry = quantize_price(
                    coerce_decimal(stop_price, field_name="stop_price"), spec
                )
        elif entry_price is not None:
            resolved_entry = quantize_price(
                coerce_decimal(entry_price, field_name="entry_price"), spec
            )

        if resolved_entry is None:
            resolved_entry = quotes.c_ask if parsed_side == OrderSide.BUY else quotes.c_bid

        amt = coerce_decimal(input_value, field_name="input_value")
        profit_sign = Decimal("1") if parsed_side == OrderSide.BUY else Decimal("-1")
        norm_target = target.strip().lower()
        if norm_target not in ("sl", "tp"):
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"target must be 'sl' or 'tp', got {target!r}.",
            )

        norm_unit = input_unit.strip().lower()
        q_sl_ref: Decimal | None = (
            quantize_price(coerce_decimal(sl_price, field_name="sl_price"), spec)
            if sl_price is not None
            else None
        )

        if norm_unit == "price":
            target_px = quantize_price(amt, spec)
        else:
            sign = Decimal("-1") if amt < ZERO else Decimal("1")
            abs_amt = abs(amt)
            if abs_amt == ZERO:
                dist_px = ZERO
            elif norm_unit in ("pips", "ticks", "points"):
                dist_px = distance_unit_to_price(
                    amount=abs_amt,
                    unit=DistanceUnit(norm_unit),
                    spec=spec,
                    volume=eff_vol,
                    converter=self._converter,
                    account_currency=self._acct_ccy,
                )
            elif norm_unit == "money":
                dist_px = distance_unit_to_price(
                    amount=abs_amt,
                    unit=DistanceUnit.MONEY,
                    spec=spec,
                    volume=eff_vol,
                    converter=self._converter,
                    account_currency=self._acct_ccy,
                )
            elif norm_unit == "percent_balance":
                bal = self._ledger.balance
                money_val = (
                    ((bal * abs_amt) / _HUNDRED).quantize(self._money_quant, rounding=ROUND_HALF_UP)
                    if bal > ZERO
                    else ZERO_MONEY
                )
                dist_px = (
                    distance_unit_to_price(
                        amount=money_val,
                        unit=DistanceUnit.MONEY,
                        spec=spec,
                        volume=eff_vol,
                        converter=self._converter,
                        account_currency=self._acct_ccy,
                    )
                    if money_val > ZERO_MONEY
                    else ZERO
                )
            elif norm_unit == "rr":
                if q_sl_ref is None:
                    raise EngineConfigError(
                        EngineErrorCode.INVALID_STOP_LOSS,
                        "SL price must be enabled before computing R:R take-profit target.",
                    )
                sl_dist = abs(resolved_entry - q_sl_ref)
                if sl_dist <= ZERO:
                    raise EngineConfigError(
                        EngineErrorCode.INVALID_STOP_LOSS,
                        "SL distance must be non-zero for R:R calculation.",
                    )
                dist_px = quantize_price(sl_dist * abs_amt, spec)
            else:
                raise EngineConfigError(
                    EngineErrorCode.INVALID_CONFIG,
                    f"Unsupported SL/TP conversion unit: {input_unit!r}.",
                )
            signed_dist = dist_px * sign
            target_px = quantize_price(
                resolved_entry - profit_sign * signed_dist
                if norm_target == "sl"
                else resolved_entry + profit_sign * signed_dist,
                spec,
            )

        signed_dist_out = (
            (resolved_entry - target_px) * profit_sign
            if norm_target == "sl"
            else (target_px - resolved_entry) * profit_sign
        )
        pips_out = (signed_dist_out / spec.pip_size).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
        ticks_out = (signed_dist_out / spec.tick_size).quantize(
            Decimal("1"), rounding=ROUND_HALF_UP
        )
        points_out = (signed_dist_out / spec.price_quant).quantize(
            Decimal("1"), rounding=ROUND_HALF_UP
        )
        raw_pnl_q = calculate_raw_pnl_quote(
            side=parsed_side,
            open_price=resolved_entry,
            exit_price=target_px,
            volume=eff_vol,
            contract_size=spec.contract_size,
        )
        money_out = self._convert_quote_money(raw_pnl_q, spec.quote_currency)
        bal_now = self._ledger.balance
        pct_out = (
            ((abs(money_out) / bal_now) * _HUNDRED).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
            if bal_now > ZERO
            else ZERO_MONEY
        )
        rr_out: Decimal | None = None
        if norm_target == "tp" and q_sl_ref is not None:
            sl_dist = abs(resolved_entry - q_sl_ref)
            if sl_dist > ZERO:
                rr_out = (abs(target_px - resolved_entry) / sl_dist).quantize(
                    _TWO_DP, rounding=ROUND_HALF_UP
                )

        return {
            "symbol": spec.symbol,
            "target": norm_target,
            "entry_price": decimal_to_str(resolved_entry) or "0",
            "price": decimal_to_str(target_px) or "0",
            "pips": decimal_to_str(pips_out) or "0",
            "ticks": decimal_to_str(ticks_out) or "0",
            "points": decimal_to_str(points_out) or "0",
            "money": decimal_to_str(money_out) or "0.00",
            "abs_money": decimal_to_str(abs(money_out)) or "0.00",
            "percent_balance": decimal_to_str(pct_out) or "0.00",
            "rr_multiple": decimal_to_str(rr_out),
        }

    def validate_oco_link_candidate(
        self, order_id: str | None, *, order_type: OrderType | str
    ) -> tuple[EngineErrorCode, str] | None:
        """Check if a new pending order may atomically join an OCO pair with `order_id`."""
        if not order_id:
            return None
        parsed_type = OrderType(order_type)
        if parsed_type == OrderType.MARKET:
            return (
                EngineErrorCode.OCO_CONFLICT,
                "Market orders execute immediately and cannot be linked in an OCO pair.",
            )
        target = self._orders.get(order_id)
        if target is None:
            return (EngineErrorCode.ORDER_NOT_FOUND, f"OCO link order {order_id!r} not found.")
        if target.status != OrderStatus.PENDING:
            return (
                EngineErrorCode.ORDER_NOT_PENDING,
                f"OCO link order {order_id!r} is {target.status.value}, not pending.",
            )
        if target.oco_group_id is not None:
            return (
                EngineErrorCode.OCO_CONFLICT,
                f"Order {order_id!r} already belongs to OCO group {target.oco_group_id!r}.",
            )
        return None

    def get_rules_summary(self) -> dict[str, Any]:
        """Return configured risk, margin safety, and challenge rules with live progress."""
        start_bal = self._config.quantize_money(self._config.starting_balance)
        mc = self._margin_call
        so = self._stop_out
        risk = self._risk
        ch = self._challenge

        risk_summary: dict[str, Any] | None = None
        if risk is not None:
            daily_used = (
                self._compute_daily_loss_metric(risk.daily_loss_basis)
                if risk.max_daily_loss is not None
                else None
            )
            dd_used: Decimal | None = None
            if risk.max_total_drawdown is not None:
                dd_base = (
                    start_bal
                    if risk.drawdown_mode == DrawdownMode.STATIC
                    else self._high_water_mark_equity
                )
                dd_amt = max(ZERO_MONEY, dd_base - self._ledger.equity)
                dd_used = (
                    ((dd_amt / dd_base) * _HUNDRED).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
                    if (risk.total_drawdown_is_percent and dd_base > ZERO)
                    else dd_amt.quantize(self._money_quant, rounding=ROUND_HALF_UP)
                )
            total_open_lots = sum((p.volume for p in self._open_positions), ZERO)
            risk_summary = {
                "enabled": True,
                "max_open_positions": risk.max_open_positions,
                "open_positions_count": len(self._open_positions),
                "max_lot_per_order": decimal_to_str(risk.max_lot_per_order),
                "max_total_lots": decimal_to_str(risk.max_total_lots),
                "total_open_lots": decimal_to_str(total_open_lots),
                "max_daily_loss": decimal_to_str(risk.max_daily_loss),
                "daily_loss_basis": risk.daily_loss_basis.value,
                "daily_loss_used": (
                    decimal_to_str(daily_used.quantize(self._money_quant, rounding=ROUND_HALF_UP))
                    if daily_used is not None
                    else None
                ),
                "max_total_drawdown": decimal_to_str(risk.max_total_drawdown),
                "total_drawdown_is_percent": risk.total_drawdown_is_percent,
                "drawdown_mode": risk.drawdown_mode.value,
                "drawdown_used": decimal_to_str(dd_used),
                "breach_response": risk.breach_response.value,
            }

        ch_summary: dict[str, Any] | None = None
        if ch is not None:
            gain = self._ledger.equity - start_bal
            gain_metric = (
                ((gain / start_bal) * _HUNDRED).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
                if (ch.profit_target_is_percent and start_bal > ZERO)
                else gain.quantize(self._money_quant, rounding=ROUND_HALF_UP)
            )
            daily_used_c = (
                self._compute_daily_loss_metric(ch.daily_loss_basis)
                if ch.max_daily_loss is not None
                else None
            )
            total_loss_c = max(ZERO_MONEY, start_bal - self._ledger.equity)
            total_loss_metric_c = (
                ((total_loss_c / start_bal) * _HUNDRED).quantize(_TWO_DP, rounding=ROUND_HALF_UP)
                if (ch.total_loss_is_percent and start_bal > ZERO)
                else total_loss_c.quantize(self._money_quant, rounding=ROUND_HALF_UP)
            )
            days_elapsed: int | None = None
            if self._challenge_start_utc is not None:
                days_elapsed = max(
                    0, int((self._current_time_utc - self._challenge_start_utc).days)
                )
            ch_summary = {
                "enabled": True,
                "status": self._ledger.challenge_status.value,
                "reason": self._ledger.challenge_reason,
                "profit_target": decimal_to_str(ch.profit_target),
                "profit_target_is_percent": ch.profit_target_is_percent,
                "profit_achieved": decimal_to_str(gain_metric),
                "max_daily_loss": decimal_to_str(ch.max_daily_loss),
                "daily_loss_basis": ch.daily_loss_basis.value,
                "daily_loss_used": (
                    decimal_to_str(
                        daily_used_c.quantize(self._money_quant, rounding=ROUND_HALF_UP)
                    )
                    if daily_used_c is not None
                    else None
                ),
                "max_total_loss": decimal_to_str(ch.max_total_loss),
                "total_loss_is_percent": ch.total_loss_is_percent,
                "total_loss_used": (
                    decimal_to_str(total_loss_metric_c) if ch.max_total_loss is not None else None
                ),
                "min_trading_days": ch.min_trading_days,
                "trading_days_done": len(self._trading_days_done),
                "time_limit_days": ch.time_limit_days,
                "days_elapsed": days_elapsed,
            }

        return {
            "account_mode": self._config.mode.value,
            "currency": self._acct_ccy,
            "leverage": self._config.leverage,
            "starting_balance": decimal_to_str(start_bal) or "0.00",
            "margin_call_enabled": self._margin_call_enabled,
            "margin_call_level": (
                decimal_to_str(mc.level) if mc and self._margin_call_enabled else None
            ),
            "stop_out_enabled": self._stop_out_enabled,
            "stop_out_level": decimal_to_str(so.level) if so and self._stop_out_enabled else None,
            "stop_out_order": so.order.value if so and self._stop_out_enabled else None,
            "risk": risk_summary,
            "challenge": ch_summary,
        }

    # ------------------------------------------------------------------
    # Bar Progression
    # ------------------------------------------------------------------
    def process_bars(self, bars: Iterable[EngineBar]) -> AccountState:
        """Process a sequence of normalized EngineBars and return final AccountState."""
        for bar in bars:
            self.process_bar(bar)
        return self._ledger.snapshot()

    def process_bar(self, bar: EngineBar | Bar, *, symbol: str | None = None) -> AccountState:
        """Advance simulation by one OHLC bar for its symbol."""
        if type(bar) is EngineBar or isinstance(bar, EngineBar):
            sym = bar.symbol
            raw_time = bar.time_utc
            engine_bar = bar
        else:
            if not symbol:
                raise EngineError(
                    EngineErrorCode.UNKNOWN_SYMBOL,
                    "symbol must be supplied when passing a provider Bar to process_bar.",
                )
            engine_bar = EngineBar.from_bar(symbol, bar)
            sym = engine_bar.symbol
            raw_time = engine_bar.time_utc

        slot = self._cached_slot
        if slot is None or self._cached_sym != sym:
            slot = self._sym_slots.get(sym)
            if slot is None:
                raise EngineError(
                    EngineErrorCode.UNKNOWN_SYMBOL,
                    f"Cannot process bar for unregistered symbol {sym!r}.",
                )
            self._cached_sym = sym
            self._cached_slot = slot

        bar_time = raw_time if raw_time.tzinfo is UTC else ensure_utc(raw_time)
        prev_time = slot.last_bar_time
        if prev_time is not None and bar_time <= prev_time:
            raise NonMonotonicBarError(
                EngineErrorCode.NON_MONOTONIC_BAR,
                (
                    f"Bar timestamp {format_iso_utc(bar_time)} for {sym} is not strictly "
                    f"after previous bar {format_iso_utc(prev_time)}."
                ),
            )

        event_time = bar_time if bar_time >= self._current_time_utc else self._current_time_utc
        self._current_time_utc = event_time
        slot.last_bar_time = bar_time
        slot.last_bar = engine_bar
        slot.last_quotes = None

        open_list = slot.open_list
        pending_list = slot.pending_list

        # Default-mode ultra-fast path: no swap, no margin safety, no risk/challenge, no expiry.
        if not self._has_bar_hooks and self._next_order_expiry_utc is None:
            if not open_list and not pending_list:
                self._ledger.updated_at_utc = event_time
                next_eq = self._equity._next_sample_time
                if next_eq is None or event_time >= next_eq:
                    self._record_snapshot_point(event_time, force=False, emit_event=True)
                return self._ledger.snapshot()
            if (
                self._is_zero_spread
                and open_list
                and not pending_list
                and not slot.has_active_triggers
            ):
                spec = slot.spec
                close_px = engine_bar.close.quantize(spec.price_quant, ROUND_HALF_UP)
                if slot.is_std_same_ccy:
                    m_quant = self._money_quant
                    c_size = spec.contract_size
                    lev_dec = self._leverage_dec
                    update_margin = not self._is_open_price_margin
                    for pos in open_list:
                        vol = pos.volume
                        diff = (
                            (close_px - pos.open_price)
                            if pos.side == OrderSide.BUY
                            else (pos.open_price - close_px)
                        )
                        pos.floating_pnl = (diff * vol * c_size).quantize(
                            m_quant, ROUND_HALF_UP
                        )
                        if update_margin:
                            pos.margin = ((vol * c_size * close_px) / lev_dec).quantize(
                                m_quant, ROUND_HALF_UP
                            )
                else:
                    for pos in open_list:
                        self._mark_position_price(spec, pos, close_px)
                self._ledger.recompute_totals(self._open_positions, at_utc=event_time)
                next_eq = self._equity._next_sample_time
                if next_eq is None or event_time >= next_eq:
                    self._record_snapshot_point(event_time, force=False, emit_event=True)
                return self._ledger.snapshot()

        spec = slot.spec
        if self._risk_or_challenge_enabled:
            if self._challenge is not None and self._challenge_start_utc is None:
                self._challenge_start_utc = event_time
            if self._risk_day_next_utc is None or event_time >= self._risk_day_next_utc:
                self._advance_risk_day(event_time)

        if (
            self._next_order_expiry_utc is not None
            and event_time >= self._next_order_expiry_utc
        ):
            self._expire_pending_orders(event_time)

        swap_ready_skip = not self._swap_enabled or (
            self._swap_next_rollover_utc is not None and event_time < self._swap_next_rollover_utc
        )

        # Hot idle path: no open positions globally and no pending orders on this symbol.
        if not open_list and not pending_list and not self._open_positions:
            if (
                self._challenge is not None
                and self._ledger.challenge_status == ChallengeStatus.ACTIVE
            ):
                self._evaluate_challenge_state(event_time=event_time)
            self._ledger.updated_at_utc = event_time
            next_eq = self._equity._next_sample_time
            if next_eq is None or event_time >= next_eq:
                self._record_snapshot_point(event_time, force=False, emit_event=True)
            return self._ledger.snapshot()

        # Fast-path marking when positions on this symbol have no SL/TP and no pending orders.
        if (
            self._is_zero_spread
            and open_list
            and not pending_list
            and swap_ready_skip
            and not self._margin_safety_enabled
            and not self._risk_or_challenge_enabled
            and not slot.has_active_triggers
        ):
            close_px = engine_bar.close.quantize(spec.price_quant, ROUND_HALF_UP)
            if slot.is_std_same_ccy:
                m_quant = self._money_quant
                c_size = spec.contract_size
                lev_dec = self._leverage_dec
                update_margin = not self._is_open_price_margin
                for pos in open_list:
                    vol = pos.volume
                    diff = (
                        (close_px - pos.open_price)
                        if pos.side == OrderSide.BUY
                        else (pos.open_price - close_px)
                    )
                    pos.floating_pnl = (diff * vol * c_size).quantize(m_quant, ROUND_HALF_UP)
                    if update_margin:
                        pos.margin = ((vol * c_size * close_px) / lev_dec).quantize(
                            m_quant, ROUND_HALF_UP
                        )
            else:
                for pos in open_list:
                    self._mark_position_price(spec, pos, close_px)
            self._ledger.recompute_totals(self._open_positions, at_utc=event_time)
            next_eq = self._equity._next_sample_time
            if next_eq is None or event_time >= next_eq:
                self._record_snapshot_point(event_time, force=False, emit_event=True)
            return self._ledger.snapshot()

        if (
            not open_list
            and not pending_list
            and swap_ready_skip
            and not self._margin_safety_enabled
            and not self._risk_or_challenge_enabled
        ):
            # Positions open on other symbols, none on sym, no swap/margin/risk checks needed.
            self._ledger.updated_at_utc = event_time
            next_eq = self._equity._next_sample_time
            if next_eq is None or event_time >= next_eq:
                self._record_snapshot_point(event_time, force=False, emit_event=True)
            return self._ledger.snapshot()

        quotes = self._build_bar_quotes(spec, engine_bar)
        slot.last_quotes = quotes

        balance_changed = False

        # Step 0b: Apply overnight swaps for pre-existing open positions crossing rollover.
        if self._swap_enabled and self._open_positions and self._apply_overnight_swaps(event_time):
            balance_changed = True

        # Step 1: Evaluate already-open positions on this symbol for SL/TP exits or re-mark.
        if open_list:
            for pos in list(open_list):
                exit_res = resolve_open_position_exit(
                    side=pos.side,
                    sl=pos.sl,
                    tp=pos.tp,
                    q=quotes,
                    policy=self._config.intrabar_policy,
                )
                if exit_res.closed and exit_res.close_price is not None:
                    if exit_res.ambiguous:
                        self._ledger.ambiguous_fills += 1
                    assert exit_res.close_reason is not None
                    self._close_open_position(
                        pos=pos,
                        spec=spec,
                        close_price=exit_res.close_price,
                        close_volume=pos.volume,
                        close_time=event_time,
                        quotes=quotes,
                        reason=exit_res.close_reason,
                        gap_fill=exit_res.gap_fill,
                        intrabar=exit_res.intrabar,
                        ambiguous=exit_res.ambiguous,
                        policy_used=exit_res.policy_used,
                    )
                    balance_changed = True
                else:
                    self._mark_position(spec, pos, quotes)

        # Step 2: Evaluate pending orders on this symbol (with OCO conflict handling).
        intrabar_opened: dict[str, OrderType] = {}
        if pending_list:
            b_chg, opened_map = self._evaluate_pending_orders_on_bar(
                spec=spec,
                quotes=quotes,
                pending_list=pending_list,
                event_time=event_time,
            )
            if b_chg:
                balance_changed = True
            intrabar_opened = opened_map

        # Step 3: Update Break-Even & Trailing Stop at bar end for next bar (no look-ahead).
        if open_list:
            self._update_break_even_and_trailing(
                spec=spec,
                quotes=quotes,
                open_list=open_list,
                event_time=event_time,
                intrabar_opened=intrabar_opened,
            )

        # Step 4: Evaluate worst-case intrabar Margin Safety, Risk Rules, and Challenge Status.
        if (
            self._margin_safety_enabled or self._risk_or_challenge_enabled
        ) and self._evaluate_margin_and_risk_on_bar(
            sym=sym,
            spec=spec,
            quotes=quotes,
            open_list=open_list,
            event_time=event_time,
            intrabar_opened=intrabar_opened,
        ):
            balance_changed = True

        self._ledger.recompute_totals(self._open_positions, at_utc=event_time)
        self._record_snapshot_point(event_time, force=balance_changed, emit_event=True)
        return self._ledger.snapshot()

    # ------------------------------------------------------------------
    # Order Commands
    # ------------------------------------------------------------------
    def place_order(
        self,
        *,
        symbol: str,
        side: OrderSide | str,
        order_type: OrderType | str,
        volume: DecimalLike,
        price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        time_in_force: TimeInForce | str = TimeInForce.GTC,
        expire_time: datetime | None = None,
        trailing_stop: TrailingStopConfig | None = None,
        break_even: BreakEvenRule | None = None,
        tag: str = "",
        comment: str = "",
    ) -> Order:
        """Validate and place a market or pending order at current simulation time."""
        norm_symbol = symbol.strip()
        parsed_side = OrderSide(side)
        parsed_type = OrderType(order_type)
        parsed_tif = TimeInForce(time_in_force)
        spec = self._specs.get(norm_symbol)
        quotes = self._get_quotes(norm_symbol)
        cur_bid = quotes.c_bid if quotes is not None else None
        cur_ask = quotes.c_ask if quotes is not None else None
        now = self._current_time_utc

        if self._ledger.risk_locked:
            lock_reason = self._ledger.risk_lock_reason or "Account is risk-locked."
            err: tuple[EngineErrorCode, str] | None = (
                EngineErrorCode.ACCOUNT_LOCKED,
                lock_reason,
            )
            norm_vol = ZERO
            norm_px = norm_stop = norm_limit = norm_sl = norm_tp = None
            entry_ref = ZERO
        elif self._challenge is not None and self._ledger.challenge_status in (
            ChallengeStatus.PASSED,
            ChallengeStatus.FAILED,
        ):
            err = (
                EngineErrorCode.ACCOUNT_LOCKED,
                (
                    f"Account locked because challenge already ended "
                    f"({self._ledger.challenge_status.value})."
                ),
            )
            norm_vol = ZERO
            norm_px = norm_stop = norm_limit = norm_sl = norm_tp = None
            entry_ref = ZERO
        else:
            err, norm_vol, norm_px, norm_stop, norm_limit, norm_sl, norm_tp, entry_ref = (
                validate_new_order_inputs(
                    spec=spec,
                    symbol=norm_symbol,
                    side=parsed_side,
                    order_type=parsed_type,
                    raw_volume=volume,
                    raw_price=price,
                    raw_stop_price=stop_price,
                    raw_limit_price=limit_price,
                    raw_sl=sl,
                    raw_tp=tp,
                    current_bid=cur_bid,
                    current_ask=cur_ask,
                    config=self._config,
                    converter=self._converter,
                )
            )

        resolved_expire: datetime | None = None
        if err is None and parsed_type != OrderType.MARKET:
            if parsed_tif == TimeInForce.GTD:
                if expire_time is None:
                    err = (
                        EngineErrorCode.INVALID_CONFIG,
                        "GTD order requires expire_time.",
                    )
                else:
                    resolved_expire = ensure_utc(expire_time)
                    if resolved_expire <= now:
                        err = (
                            EngineErrorCode.INVALID_CONFIG,
                            "GTD expire_time must be strictly after current simulation time.",
                        )
            elif parsed_tif == TimeInForce.DAY:
                resolved_expire = self._resolve_next_anchor_close(now, self._order_day_anchor)
            elif expire_time is not None:
                err = (
                    EngineErrorCode.INVALID_CONFIG,
                    "expire_time is only valid with TimeInForce.GTD.",
                )

        if err is None:
            assert spec is not None and quotes is not None
            if not self._commission_model.check_currency_available(
                spec=spec, account_currency=self._acct_ccy, converter=self._converter
            ):
                err = (
                    EngineErrorCode.MISSING_CONVERSION_RATE,
                    f"Missing conversion rate for commission currency on {spec.symbol}.",
                )

        if err is None and self._swap_enabled and self._swap_config is not None:
            assert spec is not None
            swap_rate = self._swap_config.rate_for_symbol(spec.symbol)
            if (
                swap_rate is not None
                and swap_rate.unit == SwapUnit.MONEY_PER_LOT
                and swap_rate.currency is not None
                and swap_rate.currency != self._acct_ccy
                and not self._converter.has_rate(swap_rate.currency, self._acct_ccy)
            ):
                err = (
                    EngineErrorCode.MISSING_CONVERSION_RATE,
                    (
                        f"Missing conversion rate for swap currency "
                        f"{swap_rate.currency}->{self._acct_ccy} on {spec.symbol}."
                    ),
                )

        if err is None and self._risk is not None:
            assert spec is not None
            err = self._check_order_risk_limits(
                symbol=norm_symbol, side=parsed_side, volume=norm_vol
            )

        if err is None:
            assert spec is not None and quotes is not None
            projected_px = entry_ref
            if parsed_type == OrderType.MARKET and not self._is_zero_slippage:
                projected_px, _ = self._apply_slippage(
                    spec=spec,
                    action_side=parsed_side,
                    raw_price=entry_ref,
                    bar_range=quotes.bar_range,
                )
            margin_err = self._check_order_margin(
                spec=spec,
                side=parsed_side,
                volume=norm_vol,
                exec_price=projected_px,
                quotes=quotes,
            )
            if margin_err is not None:
                err = margin_err

        order_id = self._allocate_order_id()

        if err is not None:
            code, reason = err
            rejected = Order(
                id=order_id,
                symbol=norm_symbol,
                side=parsed_side,
                type=parsed_type,
                volume=norm_vol if norm_vol > ZERO else ZERO,
                price=norm_px,
                stop_price=norm_stop,
                limit_price=norm_limit,
                sl=norm_sl,
                tp=norm_tp,
                status=OrderStatus.REJECTED,
                created_time=now,
                reject_code=code,
                reject_reason=reason,
                tag=tag,
                comment=comment,
                time_in_force=parsed_tif,
                expire_time=resolved_expire,
                trailing_stop=trailing_stop,
                break_even=break_even,
            )
            self._orders[order_id] = rejected
            self._order_index_by_id[order_id] = len(self._order_history)
            self._order_history.append(rejected)
            self._events.append(
                time_utc=now,
                event_type=EventType.ORDER_REJECTED,
                payload={
                    "order_id": rejected.id,
                    "symbol": rejected.symbol,
                    "side": rejected.side.value,
                    "type": rejected.type.value,
                    "volume": decimal_to_str(rejected.volume),
                    "error_code": code.value,
                    "reason": reason,
                },
            )
            return rejected.clone()

        order = Order(
            id=order_id,
            symbol=norm_symbol,
            side=parsed_side,
            type=parsed_type,
            volume=norm_vol,
            price=norm_px,
            stop_price=norm_stop,
            limit_price=norm_limit,
            sl=norm_sl,
            tp=norm_tp,
            status=OrderStatus.PENDING,
            created_time=now,
            tag=tag,
            comment=comment,
            time_in_force=parsed_tif,
            expire_time=resolved_expire,
            trailing_stop=trailing_stop,
            break_even=break_even,
        )
        self._orders[order_id] = order
        self._order_index_by_id[order_id] = len(self._order_history)
        self._order_history.append(order)
        placed_payload: dict[str, Any] = {
            "order_id": order.id,
            "symbol": order.symbol,
            "side": order.side.value,
            "type": order.type.value,
            "volume": decimal_to_str(order.volume),
            "price": decimal_to_str(order.price),
            "stop_price": decimal_to_str(order.stop_price),
            "limit_price": decimal_to_str(order.limit_price),
            "sl": decimal_to_str(order.sl),
            "tp": decimal_to_str(order.tp),
            "tag": order.tag,
        }
        if parsed_tif != TimeInForce.GTC:
            placed_payload["time_in_force"] = parsed_tif.value
        if resolved_expire is not None:
            placed_payload["expire_time"] = format_iso_utc(resolved_expire)
        self._events.append(
            time_utc=now,
            event_type=EventType.ORDER_PLACED,
            payload=placed_payload,
        )

        if order.type == OrderType.MARKET:
            assert spec is not None and quotes is not None
            _, closed_or_reduced = self._execute_order_fill(
                order=order,
                spec=spec,
                exec_price=entry_ref,
                exec_time=now,
                quotes=quotes,
                outcome=PendingTriggerOutcome(
                    triggered_stop_now=False,
                    filled=True,
                    fill_price=entry_ref,
                    gap_fill=False,
                    intrabar=False,
                    ambiguous=False,
                    policy_used=None,
                ),
            )
            self._ledger.recompute_totals(self._open_positions, at_utc=now)
            if self._risk_or_challenge_enabled:
                self._evaluate_risk_and_challenge_instant(event_time=now)
                self._ledger.recompute_totals(self._open_positions, at_utc=now)
            if closed_or_reduced:
                self._record_snapshot_point(now, force=True, emit_event=True)
            return order.clone()

        self._pending_by_symbol.setdefault(norm_symbol, []).append(order)
        if resolved_expire is not None and (
            self._next_order_expiry_utc is None
            or resolved_expire < self._next_order_expiry_utc
        ):
            self._next_order_expiry_utc = resolved_expire
        return order.clone()

    def link_orders(
        self,
        order_ids: Sequence[str],
        *,
        cancel_on_manual_cancel: bool = False,
    ) -> ActionResult:
        """Link 2 or more resting pending orders in an OCO (One-Cancels-Other) group."""
        unique_ids = list(dict.fromkeys(order_ids))
        if len(unique_ids) < 2:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.OCO_CONFLICT,
                error_message="OCO link requires at least 2 distinct pending orders.",
            )
        targets: list[Order] = []
        for oid in unique_ids:
            ord_ = self._orders.get(oid)
            if ord_ is None:
                return ActionResult(
                    ok=False,
                    error_code=EngineErrorCode.ORDER_NOT_FOUND,
                    error_message=f"Order {oid!r} not found.",
                )
            if ord_.status != OrderStatus.PENDING:
                return ActionResult(
                    ok=False,
                    error_code=EngineErrorCode.ORDER_NOT_PENDING,
                    error_message=f"Order {oid!r} is {ord_.status.value}, not pending.",
                )
            if ord_.oco_group_id is not None:
                return ActionResult(
                    ok=False,
                    error_code=EngineErrorCode.OCO_CONFLICT,
                    error_message=(
                        f"Order {oid!r} already belongs to OCO group {ord_.oco_group_id!r}."
                    ),
                )
            targets.append(ord_)

        group_id = f"oco-{self._next_oco_seq:06d}"
        self._next_oco_seq += 1
        self._oco_groups[group_id] = list(unique_ids)
        for ord_ in targets:
            ord_.oco_group_id = group_id
            ord_.oco_cancel_on_manual_cancel = cancel_on_manual_cancel

        self._events.append(
            time_utc=self._current_time_utc,
            event_type=EventType.ORDERS_LINKED,
            payload={
                "oco_group_id": group_id,
                "order_ids": unique_ids,
                "cancel_on_manual_cancel": cancel_on_manual_cancel,
            },
        )
        return ActionResult(ok=True, order_id=group_id)

    def place_oco_orders(
        self,
        orders: Sequence[dict[str, Any]],
        *,
        cancel_on_manual_cancel: bool = False,
    ) -> tuple[list[Order], ActionResult]:
        """Atomically place 2+ pending orders and link them in an OCO group."""
        if len(orders) < 2:
            return [], ActionResult(
                ok=False,
                error_code=EngineErrorCode.OCO_CONFLICT,
                error_message="place_oco_orders requires at least 2 order specs.",
            )
        placed: list[Order] = []
        for spec_dict in orders:
            ord_ = self.place_order(**spec_dict)
            placed.append(ord_)
            if ord_.status != OrderStatus.PENDING:
                # Roll back earlier placed siblings cleanly
                for prior in placed[:-1]:
                    if self._orders[prior.id].status == OrderStatus.PENDING:
                        self.cancel_order(prior.id, reason="oco_rollback")
                return placed, ActionResult(
                    ok=False,
                    error_code=ord_.reject_code or EngineErrorCode.INVALID_PRICE,
                    error_message=ord_.reject_reason or "Pending OCO leg rejected.",
                )
        link_res = self.link_orders(
            [o.id for o in placed], cancel_on_manual_cancel=cancel_on_manual_cancel
        )
        return [self._orders[o.id].clone() for o in placed], link_res

    def place_bracket(
        self,
        *,
        symbol: str,
        side: OrderSide | str,
        order_type: OrderType | str,
        volume: DecimalLike,
        price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        sl: DecimalLike,
        tp: DecimalLike,
        time_in_force: TimeInForce | str = TimeInForce.GTC,
        expire_time: datetime | None = None,
        trailing_stop: TrailingStopConfig | None = None,
        break_even: BreakEvenRule | None = None,
        tag: str = "",
        comment: str = "",
    ) -> Order:
        """Convenience bracket helper placing an order with mandatory SL and TP."""
        return self.place_order(
            symbol=symbol,
            side=side,
            order_type=order_type,
            volume=volume,
            price=price,
            stop_price=stop_price,
            limit_price=limit_price,
            sl=sl,
            tp=tp,
            time_in_force=time_in_force,
            expire_time=expire_time,
            trailing_stop=trailing_stop,
            break_even=break_even,
            tag=tag,
            comment=comment,
        )

    def modify_order(
        self,
        order_id: str,
        *,
        price: DecimalLike | None = None,
        stop_price: DecimalLike | None = None,
        limit_price: DecimalLike | None = None,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        clear_sl: bool = False,
        clear_tp: bool = False,
    ) -> ActionResult:
        """Modify price, stop/limit trigger, SL, or TP on a pending order."""
        order = self._orders.get(order_id)
        if order is None:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.ORDER_NOT_FOUND,
                error_message=f"Order {order_id!r} not found.",
            )
        if order.status != OrderStatus.PENDING:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.ORDER_NOT_PENDING,
                error_message=f"Order {order_id!r} is {order.status.value}, not pending.",
            )

        spec = self._specs[order.symbol]
        quotes = self._get_quotes(order.symbol)
        assert quotes is not None

        new_price, new_stop, new_limit, new_sl, new_tp, err = self._parse_pending_order_edits(
            order,
            spec,
            price=price,
            stop_price=stop_price,
            limit_price=limit_price,
            sl=sl,
            tp=tp,
            clear_sl=clear_sl,
            clear_tp=clear_tp,
        )
        if err is not None:
            return ActionResult(ok=False, error_code=err[0], error_message=err[1])

        err = validate_modify_pending_order(
            order=order,
            spec=spec,
            current_bid=quotes.c_bid,
            current_ask=quotes.c_ask,
            new_price=new_price,
            new_stop_price=new_stop,
            new_limit_price=new_limit,
            new_sl=new_sl,
            new_tp=new_tp,
        )
        if err is not None:
            return ActionResult(ok=False, error_code=err[0], error_message=err[1])

        order.price = new_price
        order.stop_price = new_stop
        order.limit_price = new_limit
        order.sl = new_sl
        order.tp = new_tp

        self._events.append(
            time_utc=self._current_time_utc,
            event_type=EventType.ORDER_MODIFIED,
            payload={
                "order_id": order.id,
                "symbol": order.symbol,
                "price": decimal_to_str(order.price),
                "stop_price": decimal_to_str(order.stop_price),
                "limit_price": decimal_to_str(order.limit_price),
                "sl": decimal_to_str(order.sl),
                "tp": decimal_to_str(order.tp),
            },
        )
        return ActionResult(ok=True, order_id=order.id)

    def cancel_order(self, order_id: str, *, reason: str = "") -> ActionResult:
        """Cancel a resting pending order (and OCO siblings if configured)."""
        order = self._orders.get(order_id)
        if order is None:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.ORDER_NOT_FOUND,
                error_message=f"Order {order_id!r} not found.",
            )
        if order.status != OrderStatus.PENDING:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.ORDER_NOT_PENDING,
                error_message=f"Order {order_id!r} is {order.status.value}, not pending.",
            )

        now = self._current_time_utc
        order.status = OrderStatus.CANCELLED
        order.cancelled_time = now
        order.cancel_reason = reason or "manual"
        self._remove_pending(order)
        self._events.append(
            time_utc=now,
            event_type=EventType.ORDER_CANCELLED,
            payload={
                "order_id": order.id,
                "symbol": order.symbol,
                "reason": reason,
            },
        )
        if (
            order.oco_group_id is not None
            and order.oco_cancel_on_manual_cancel
            and reason not in ("oco_sibling_filled", "oco_manual_cancel", "oco_rollback")
        ):
            self._cancel_oco_siblings(
                oco_group_id=order.oco_group_id,
                trigger_order_id=order.id,
                event_time=now,
                reason="oco_manual_cancel",
            )
        if order.expire_time is not None:
            self._recompute_next_order_expiry()
        return ActionResult(ok=True, order_id=order.id)

    def cancel_all_orders(
        self,
        *,
        symbol: str | None = None,
        reason: str = "manual_cancel_all",
    ) -> ActionResult:
        """Cancel all resting pending orders (optionally scoped to one symbol)."""
        pending = [
            o.id
            for o in sorted(
                self.get_pending_orders(symbol=symbol), key=lambda item: item.id
            )
        ]
        cancelled_ids: list[str] = []
        for oid in pending:
            ord_ = self._orders.get(oid)
            if ord_ is None or ord_.status != OrderStatus.PENDING:
                continue
            res = self.cancel_order(oid, reason=reason)
            if res.ok:
                cancelled_ids.append(oid)
        return ActionResult(ok=True, order_ids=tuple(cancelled_ids))

    # ------------------------------------------------------------------
    # Position Commands
    # ------------------------------------------------------------------
    def modify_position(
        self,
        position_id: str,
        *,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
        clear_sl: bool = False,
        clear_tp: bool = False,
        trailing_stop: TrailingStopConfig | None = None,
        clear_trailing_stop: bool = False,
        break_even: BreakEvenRule | None = None,
        clear_break_even: bool = False,
    ) -> ActionResult:
        """Modify SL, TP, trailing stop, or break-even config on an open position."""
        pos = self._positions.get(position_id)
        if pos is None:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_FOUND,
                error_message=f"Position {position_id!r} not found.",
            )
        if pos.status != PositionStatus.OPEN:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_OPEN,
                error_message=f"Position {position_id!r} is already closed.",
            )

        spec = self._specs[pos.symbol]
        quotes = self._get_quotes(pos.symbol)
        assert quotes is not None

        new_sl: Decimal | None = None if clear_sl else pos.sl
        if sl is not None and not clear_sl:
            parsed, err = parse_and_quantize_optional_price(sl, field_name="sl", spec=spec)
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_sl = parsed

        new_tp: Decimal | None = None if clear_tp else pos.tp
        if tp is not None and not clear_tp:
            parsed, err = parse_and_quantize_optional_price(tp, field_name="tp", spec=spec)
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_tp = parsed

        err = validate_modify_position(
            position=pos,
            current_bid=quotes.c_bid,
            current_ask=quotes.c_ask,
            new_sl=new_sl,
            new_tp=new_tp,
        )
        if err is not None:
            return ActionResult(ok=False, error_code=err[0], error_message=err[1])

        pos.sl = new_sl
        pos.tp = new_tp
        if clear_trailing_stop:
            pos.trailing_stop = None
            pos.trailing_activated = False
        elif trailing_stop is not None:
            pos.trailing_stop = trailing_stop
            pos.trailing_activated = False
        if clear_break_even:
            pos.break_even = None
            pos.break_even_applied = False
        elif break_even is not None:
            pos.break_even = break_even
            pos.break_even_applied = False
        self._sync_slot_triggers(self._sym_slots[pos.symbol])
        self._events.append(
            time_utc=self._current_time_utc,
            event_type=EventType.POSITION_MODIFIED,
            payload={
                "position_id": pos.id,
                "symbol": pos.symbol,
                "sl": decimal_to_str(pos.sl),
                "tp": decimal_to_str(pos.tp),
            },
        )
        return ActionResult(ok=True, position_ids=(pos.id,))

    def move_to_break_even(
        self,
        position_id: str,
        *,
        offset: DecimalLike = ZERO,
        offset_unit: DistanceUnit | str = DistanceUnit.PRICE,
        account_for_costs: bool = False,
    ) -> ActionResult:
        """Manually move an open position's SL to break-even (+ optional offset/costs)."""
        pos = self._positions.get(position_id)
        if pos is None:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_FOUND,
                error_message=f"Position {position_id!r} not found.",
            )
        if pos.status != PositionStatus.OPEN:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_OPEN,
                error_message=f"Position {position_id!r} is already closed.",
            )
        parsed_unit = DistanceUnit(offset_unit)
        if parsed_unit == DistanceUnit.MONEY:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.INVALID_CONFIG,
                error_message="Break-even offset_unit must be price, pips, ticks, or points.",
            )
        off_val = coerce_decimal(offset, field_name="break_even.offset")
        if off_val < ZERO:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.INVALID_CONFIG,
                error_message=f"Break-even offset must be >= 0, got {off_val}.",
            )
        spec = self._specs[pos.symbol]
        quotes = self._get_quotes(pos.symbol)
        assert quotes is not None
        target_sl, offset_px, cost_px = self._compute_break_even_sl(
            pos=pos,
            spec=spec,
            offset=off_val,
            offset_unit=parsed_unit,
            account_for_costs=account_for_costs,
        )
        err = validate_modify_position(
            position=pos,
            current_bid=quotes.c_bid,
            current_ask=quotes.c_ask,
            new_sl=target_sl,
            new_tp=pos.tp,
        )
        if err is not None:
            return ActionResult(ok=False, error_code=err[0], error_message=err[1])

        if pos.sl is not None:
            if pos.side == OrderSide.BUY and pos.sl >= target_sl:
                pos.break_even_applied = True
                self._sync_slot_triggers(self._sym_slots[pos.symbol])
                return ActionResult(ok=True, position_ids=(pos.id,))
            if pos.side == OrderSide.SELL and pos.sl <= target_sl:
                pos.break_even_applied = True
                self._sync_slot_triggers(self._sym_slots[pos.symbol])
                return ActionResult(ok=True, position_ids=(pos.id,))

        pos.sl = target_sl
        pos.break_even_applied = True
        self._sync_slot_triggers(self._sym_slots[pos.symbol])
        now = self._current_time_utc
        self._events.append(
            time_utc=now,
            event_type=EventType.BREAK_EVEN_SET,
            payload={
                "position_id": pos.id,
                "symbol": pos.symbol,
                "sl": decimal_to_str(target_sl),
                "offset": decimal_to_str(offset_px),
                "cost_buffer_price": decimal_to_str(cost_px),
                "manual": True,
            },
        )
        return ActionResult(ok=True, position_ids=(pos.id,))

    def close_position(
        self,
        position_id: str,
        *,
        volume: DecimalLike | None = None,
        reason: CloseReason = CloseReason.MANUAL,
    ) -> ActionResult:
        """Close all or part of an open position at current market bid/ask."""
        pos = self._positions.get(position_id)
        if pos is None:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_FOUND,
                error_message=f"Position {position_id!r} not found.",
            )
        if pos.status != PositionStatus.OPEN:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_OPEN,
                error_message=f"Position {position_id!r} is already closed.",
            )

        spec = self._specs[pos.symbol]
        quotes = self._get_quotes(pos.symbol)
        assert quotes is not None

        close_vol = pos.volume
        if volume is not None:
            try:
                close_vol = coerce_decimal(volume, field_name="volume")
            except EngineConfigError as exc:
                return ActionResult(
                    ok=False,
                    error_code=EngineErrorCode.INVALID_VOLUME,
                    error_message=exc.message,
                )
            if close_vol <= ZERO or close_vol > pos.volume or (close_vol % spec.lot_step) != ZERO:
                return ActionResult(
                    ok=False,
                    error_code=EngineErrorCode.INVALID_VOLUME,
                    error_message=(
                        f"Close volume {close_vol} must be in (0, {pos.volume}] aligned to "
                        f"lot_step {spec.lot_step}."
                    ),
                )

        exit_px = quotes.c_bid if pos.side == OrderSide.BUY else quotes.c_ask
        now = self._current_time_utc
        realized = self._close_open_position(
            pos=pos,
            spec=spec,
            close_price=exit_px,
            close_volume=close_vol,
            close_time=now,
            quotes=quotes,
            reason=reason,
            gap_fill=False,
            intrabar=False,
            ambiguous=False,
            policy_used=None,
        )
        if pos.status == PositionStatus.OPEN:
            self._mark_position(spec, pos, quotes)
        self._ledger.recompute_totals(self._open_positions, at_utc=now)
        if self._risk_or_challenge_enabled:
            self._evaluate_risk_and_challenge_instant(event_time=now)
            self._ledger.recompute_totals(self._open_positions, at_utc=now)
        self._sync_margin_call_recovery()
        self._record_snapshot_point(now, force=True, emit_event=True)
        return ActionResult(ok=True, position_ids=(pos.id,), realized_pnl=realized)

    def close_all(
        self,
        *,
        symbol: str | None = None,
        reason: CloseReason = CloseReason.MANUAL,
        filter_mode: str = "all",
    ) -> ActionResult:
        """Close open positions (all/winners/losers, optional symbol) at current prices."""
        norm_filter = filter_mode.strip().lower()
        if norm_filter not in ("all", "winners", "losers"):
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.INVALID_CONFIG,
                error_message=f"Unsupported close_all filter {filter_mode!r}.",
            )
        raw_targets = (
            list(self._open_by_symbol.get(symbol, ()))
            if symbol is not None
            else list(self._open_positions)
        )
        if norm_filter == "winners":
            targets = [pos for pos in raw_targets if pos.floating_pnl > ZERO_MONEY]
        elif norm_filter == "losers":
            targets = [pos for pos in raw_targets if pos.floating_pnl < ZERO_MONEY]
        else:
            targets = raw_targets
        closed_ids: list[str] = []
        total_realized = ZERO_MONEY
        now = self._current_time_utc

        for pos in targets:
            spec = self._specs[pos.symbol]
            quotes = self._get_quotes(pos.symbol)
            assert quotes is not None
            exit_px = quotes.c_bid if pos.side == OrderSide.BUY else quotes.c_ask
            realized = self._close_open_position(
                pos=pos,
                spec=spec,
                close_price=exit_px,
                close_volume=pos.volume,
                close_time=now,
                quotes=quotes,
                reason=reason,
                gap_fill=False,
                intrabar=False,
                ambiguous=False,
                policy_used=None,
            )
            closed_ids.append(pos.id)
            total_realized += realized

        if closed_ids:
            self._ledger.recompute_totals(self._open_positions, at_utc=now)
            if self._risk_or_challenge_enabled:
                self._evaluate_risk_and_challenge_instant(event_time=now)
                self._ledger.recompute_totals(self._open_positions, at_utc=now)
            self._sync_margin_call_recovery()
            self._record_snapshot_point(now, force=True, emit_event=True)

        return ActionResult(
            ok=True,
            position_ids=tuple(closed_ids),
            realized_pnl=self._config.quantize_money(total_realized),
        )

    def reverse_position(
        self,
        position_id: str,
        *,
        sl: DecimalLike | None = None,
        tp: DecimalLike | None = None,
    ) -> ActionResult:
        """Atomically close a position and open the opposite side of equal volume."""
        if self._ledger.risk_locked or (
            self._challenge is not None
            and self._ledger.challenge_status in (ChallengeStatus.PASSED, ChallengeStatus.FAILED)
        ):
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.ACCOUNT_LOCKED,
                error_message=(
                    self._ledger.risk_lock_reason
                    or self._ledger.challenge_reason
                    or "Account is locked."
                ),
            )
        pos = self._positions.get(position_id)
        if pos is None:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_FOUND,
                error_message=f"Position {position_id!r} not found.",
            )
        if pos.status != PositionStatus.OPEN:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.POSITION_NOT_OPEN,
                error_message=f"Position {position_id!r} is already closed.",
            )

        spec = self._specs[pos.symbol]
        quotes = self._get_quotes(pos.symbol)
        assert quotes is not None
        new_side = OrderSide.SELL if pos.side == OrderSide.BUY else OrderSide.BUY
        close_px = quotes.c_bid if pos.side == OrderSide.BUY else quotes.c_ask
        open_px = quotes.c_ask if new_side == OrderSide.BUY else quotes.c_bid

        new_sl, err = parse_and_quantize_optional_price(sl, field_name="sl", spec=spec)
        if err is not None:
            return ActionResult(ok=False, error_code=err[0], error_message=err[1])
        new_tp, err = parse_and_quantize_optional_price(tp, field_name="tp", spec=spec)
        if err is not None:
            return ActionResult(ok=False, error_code=err[0], error_message=err[1])

        from app.engine.orders import validate_sl_tp_for_price

        sl_tp_err = validate_sl_tp_for_price(
            side=new_side, entry_price=open_px, sl=new_sl, tp=new_tp
        )
        if sl_tp_err is not None:
            return ActionResult(ok=False, error_code=sl_tp_err[0], error_message=sl_tp_err[1])

        # Compute slipped prices & commissions for atomic reverse free-margin pre-check.
        eff_close_px = close_px
        eff_open_px = open_px
        if not self._is_zero_slippage:
            close_act = OrderSide.SELL if pos.side == OrderSide.BUY else OrderSide.BUY
            eff_close_px, _ = self._apply_slippage(
                spec=spec, action_side=close_act, raw_price=close_px, bar_range=quotes.bar_range
            )
            eff_open_px, _ = self._apply_slippage(
                spec=spec, action_side=new_side, raw_price=open_px, bar_range=quotes.bar_range
            )

        raw_quote = calculate_raw_pnl_quote(
            side=pos.side,
            open_price=pos.open_price,
            exit_price=eff_close_px,
            volume=pos.volume,
            contract_size=spec.contract_size,
        )
        projected_realized = self._convert_quote_money(raw_quote, spec.quote_currency)
        close_comm = self._calc_close_commission(spec, pos.side, pos.volume, eff_close_px)
        open_comm = self._calc_open_commission(spec, new_side, pos.volume, eff_open_px)
        other_float = self._ledger.floating_pnl - pos.floating_pnl
        other_margin = self._ledger.used_margin - pos.margin
        projected_equity = (
            self._ledger.balance + projected_realized - close_comm - open_comm
        ) + other_float
        rev_margin = self._calc_margin(spec, new_side, pos.volume, eff_open_px)
        if projected_equity - other_margin < rev_margin:
            return ActionResult(
                ok=False,
                error_code=EngineErrorCode.INSUFFICIENT_MARGIN,
                error_message=(
                    f"Insufficient free margin to reverse {pos.id}: "
                    f"required {rev_margin}, available {projected_equity - other_margin}."
                ),
            )

        now = self._current_time_utc
        realized = self._close_open_position(
            pos=pos,
            spec=spec,
            close_price=close_px,
            close_volume=pos.volume,
            close_time=now,
            quotes=quotes,
            reason=CloseReason.REVERSE,
            gap_fill=False,
            intrabar=False,
            ambiguous=False,
            policy_used=None,
        )

        rev_slip_delta = abs(eff_open_px - open_px)
        rev_slip_cost = (
            self._convert_quote_money(
                rev_slip_delta * pos.volume * spec.contract_size, spec.quote_currency
            )
            if rev_slip_delta > ZERO
            else self._ledger._zero_money
        )
        rev_spread_cost = (
            self._convert_quote_money(
                quotes.spread * pos.volume * spec.contract_size, spec.quote_currency
            )
            if quotes.spread > ZERO
            else self._ledger._zero_money
        )
        if rev_slip_cost > ZERO_MONEY:
            self._ledger.record_slippage_cost(rev_slip_cost)
        if rev_spread_cost > ZERO_MONEY:
            self._ledger.record_spread_cost(rev_spread_cost)

        # Netting mode: check if another same-symbol open position can't exist; hedging creates new.
        rev_pos = self._open_new_position(
            spec=spec,
            side=new_side,
            volume=pos.volume,
            open_price=eff_open_px,
            open_time=now,
            sl=new_sl,
            tp=new_tp,
            quotes=quotes,
            gap_fill=False,
            intrabar=False,
            ambiguous=False,
            policy_used=None,
            tag=pos.tag,
            comment=f"reverse:{pos.id}",
            entry_order_id=None,
            entry_spread_cost=rev_spread_cost,
            entry_slippage_cost=rev_slip_cost,
            entry_commission=open_comm,
        )
        self._ledger.recompute_totals(self._open_positions, at_utc=now)
        self._sync_margin_call_recovery()
        self._record_snapshot_point(now, force=True, emit_event=True)
        return ActionResult(
            ok=True,
            position_ids=(pos.id, rev_pos.id),
            realized_pnl=realized,
        )

    def snapshot_light(self) -> LightEngineSnapshot:
        """Capture an O(active state) checkpoint with constant size independent of log length."""
        ldg = self._ledger
        eq_pts = self._equity._points
        last_eq = eq_pts[-1] if eq_pts else None
        pending_pairs: list[tuple[int, Order]] = []
        for sym_pending in self._pending_by_symbol.values():
            for ord_ in sym_pending:
                pending_pairs.append((self._order_index_by_id[ord_.id], ord_.clone()))
        pending_pairs.sort(key=lambda item: item[0])

        open_pairs: list[tuple[int, Position]] = []
        for pos in self._open_positions:
            open_pairs.append((self._position_index_by_id[pos.id], pos.clone()))
        open_pairs.sort(key=lambda item: item[0])

        last_bars = tuple(
            (sym, slot.last_bar, slot.last_bar_time, slot.last_quotes)
            for sym, slot in sorted(self._sym_slots.items())
            if slot.last_bar is not None and slot.last_bar_time is not None
        )
        return LightEngineSnapshot(
            current_time_utc=self._current_time_utc,
            balance=ldg.balance,
            realized_pnl=ldg.realized_pnl,
            floating_pnl=ldg.floating_pnl,
            used_margin=ldg.used_margin,
            ambiguous_fills=ldg.ambiguous_fills,
            updated_at_utc=ldg.updated_at_utc,
            commission_total=ldg.commission_total,
            swap_total=ldg.swap_total,
            spread_cost_total=ldg.spread_cost_total,
            slippage_cost_total=ldg.slippage_cost_total,
            closed_spread_cost_total=ldg.closed_spread_cost_total,
            closed_slippage_cost_total=ldg.closed_slippage_cost_total,
            gross_realized_pnl=ldg.gross_realized_pnl,
            net_realized_pnl=ldg.net_realized_pnl,
            margin_call_active=ldg.margin_call_active,
            risk_locked=ldg.risk_locked,
            risk_lock_reason=ldg.risk_lock_reason,
            challenge_status=ldg.challenge_status,
            challenge_reason=ldg.challenge_reason,
            next_order_seq=self._next_order_seq,
            next_position_seq=self._next_position_seq,
            next_oco_seq=self._next_oco_seq,
            next_order_expiry_utc=self._next_order_expiry_utc,
            swap_next_rollover_utc=self._swap_next_rollover_utc,
            risk_day_date=self._risk_day_date,
            risk_day_next_utc=self._risk_day_next_utc,
            risk_day_start_balance=self._risk_day_start_balance,
            risk_day_start_equity=self._risk_day_start_equity,
            high_water_mark_equity=self._high_water_mark_equity,
            challenge_start_utc=self._challenge_start_utc,
            trading_days_done=tuple(sorted(self._trading_days_done)),
            daily_realized_pnl=tuple(sorted(self._daily_realized_pnl.items())),
            event_count=len(self._events._events),
            next_event_seq=self._events._next_seq,
            equity_count=len(eq_pts),
            last_equity_point=last_eq,
            next_equity_sample_time=self._equity._next_sample_time,
            order_history_count=len(self._order_history),
            position_history_count=len(self._position_history),
            pending_orders=tuple(pending_pairs),
            open_positions=tuple(open_pairs),
            oco_groups=tuple(
                (gid, tuple(oids)) for gid, oids in sorted(self._oco_groups.items())
            ),
            last_bars=last_bars,
        )

    def restore_light(self, snapshot: LightEngineSnapshot) -> None:
        """Restore engine state backwards to a previously captured LightEngineSnapshot."""
        if (
            len(self._order_history) < snapshot.order_history_count
            or len(self._position_history) < snapshot.position_history_count
            or len(self._events._events) < snapshot.event_count
            or len(self._equity._points) < snapshot.equity_count
        ):
            raise EngineError(
                EngineErrorCode.SERIALIZATION_ERROR,
                "Cannot restore light snapshot beyond current engine log length.",
            )

        # 1) Truncate append-only order history and rebuild active pending structures.
        if len(self._order_history) > snapshot.order_history_count:
            for removed_ord in self._order_history[snapshot.order_history_count :]:
                self._orders.pop(removed_ord.id, None)
                self._order_index_by_id.pop(removed_ord.id, None)
            del self._order_history[snapshot.order_history_count :]
        for pending in self._pending_by_symbol.values():
            pending.clear()
        for idx, saved_ord in snapshot.pending_orders:
            cloned_ord = saved_ord.clone()
            self._order_history[idx] = cloned_ord
            self._orders[cloned_ord.id] = cloned_ord
            self._pending_by_symbol.setdefault(cloned_ord.symbol, []).append(cloned_ord)

        # 2) Truncate append-only position history and rebuild open position indices.
        if len(self._position_history) > snapshot.position_history_count:
            for removed_pos in self._position_history[snapshot.position_history_count :]:
                self._positions.pop(removed_pos.id, None)
                self._position_index_by_id.pop(removed_pos.id, None)
            del self._position_history[snapshot.position_history_count :]
        self._open_positions.clear()
        for open_lst in self._open_by_symbol.values():
            open_lst.clear()
        for idx, saved_pos in snapshot.open_positions:
            cloned_pos = saved_pos.clone()
            self._position_history[idx] = cloned_pos
            self._positions[cloned_pos.id] = cloned_pos
            self._open_positions.append(cloned_pos)
            self._open_by_symbol.setdefault(cloned_pos.symbol, []).append(cloned_pos)

        # 3) Truncate append-only events & equity curve.
        del self._events._events[snapshot.event_count :]
        self._events._next_seq = snapshot.next_event_seq
        del self._equity._points[snapshot.equity_count :]
        if snapshot.equity_count > 0 and snapshot.last_equity_point is not None:
            self._equity._points[-1] = snapshot.last_equity_point
        self._equity._next_sample_time = snapshot.next_equity_sample_time

        # 4) Restore ledger scalars & derived metrics.
        ldg = self._ledger
        ldg.balance = snapshot.balance
        ldg.realized_pnl = snapshot.realized_pnl
        ldg.floating_pnl = snapshot.floating_pnl
        ldg.used_margin = snapshot.used_margin
        ldg.ambiguous_fills = snapshot.ambiguous_fills
        ldg.updated_at_utc = snapshot.updated_at_utc
        ldg.commission_total = snapshot.commission_total
        ldg.swap_total = snapshot.swap_total
        ldg.spread_cost_total = snapshot.spread_cost_total
        ldg.slippage_cost_total = snapshot.slippage_cost_total
        ldg.closed_spread_cost_total = snapshot.closed_spread_cost_total
        ldg.closed_slippage_cost_total = snapshot.closed_slippage_cost_total
        ldg.gross_realized_pnl = snapshot.gross_realized_pnl
        ldg.net_realized_pnl = snapshot.net_realized_pnl
        ldg.margin_call_active = snapshot.margin_call_active
        ldg.risk_locked = snapshot.risk_locked
        ldg.risk_lock_reason = snapshot.risk_lock_reason
        ldg.challenge_status = snapshot.challenge_status
        ldg.challenge_reason = snapshot.challenge_reason
        ldg._sync_derived()

        # 5) Restore sequences, timers, risk, challenge, OCO, and symbol bar cache.
        self._current_time_utc = snapshot.current_time_utc
        self._next_order_seq = snapshot.next_order_seq
        self._next_position_seq = snapshot.next_position_seq
        self._next_oco_seq = snapshot.next_oco_seq
        self._next_order_expiry_utc = snapshot.next_order_expiry_utc
        self._swap_next_rollover_utc = snapshot.swap_next_rollover_utc
        self._risk_day_date = snapshot.risk_day_date
        self._risk_day_next_utc = snapshot.risk_day_next_utc
        self._risk_day_start_balance = snapshot.risk_day_start_balance
        self._risk_day_start_equity = snapshot.risk_day_start_equity
        self._high_water_mark_equity = snapshot.high_water_mark_equity
        self._challenge_start_utc = snapshot.challenge_start_utc
        self._trading_days_done = set(snapshot.trading_days_done)
        self._daily_realized_pnl = dict(snapshot.daily_realized_pnl)
        self._oco_groups = {gid: list(oids) for gid, oids in snapshot.oco_groups}

        for slot in self._sym_slots.values():
            slot.last_bar = None
            slot.last_bar_time = None
            slot.last_quotes = None
        for sym, bar, bar_time, quotes in snapshot.last_bars:
            slot_opt = self._sym_slots.get(sym)
            if slot_opt is None:
                continue
            slot_opt.last_bar = bar
            slot_opt.last_bar_time = bar_time
            slot_opt.last_quotes = (
                quotes if quotes is not None else self._build_bar_quotes(slot_opt.spec, bar)
            )
        for slot in self._sym_slots.values():
            self._sync_slot_triggers(slot)

    # ------------------------------------------------------------------
    # Serialization (100% deterministic restore)
    # ------------------------------------------------------------------
    def to_dict(self) -> dict[str, Any]:
        """Serialize complete engine state deterministically into JSON-safe dict."""
        return {
            "schema_version": 1,
            "current_time_utc": format_iso_utc(self._current_time_utc),
            "config": {
                "starting_balance": decimal_to_str(self._config.starting_balance),
                "currency": self._config.currency,
                "leverage": self._config.leverage,
                "mode": self._config.mode.value,
                "intrabar_policy": self._config.intrabar_policy.value,
                "conversion_rates": self._converter.to_dict(),
                "spread_model": self._spread_model.to_dict(),
                "commission_model": self._commission_model.to_dict(),
                "slippage_model": self._slippage_model.to_dict(),
                "swap_config": self._swap_config.to_dict() if self._swap_config else None,
                "margin_price_basis": self._config.margin_price_basis.value,
                "margin_call": self._margin_call.to_dict() if self._margin_call else None,
                "stop_out": self._stop_out.to_dict() if self._stop_out else None,
                "risk": self._risk.to_dict() if self._risk else None,
                "challenge": self._challenge.to_dict() if self._challenge else None,
                "daily_anchor": (
                    {"tz": self._config.daily_anchor.tz, "time": self._config.daily_anchor.time}
                    if self._config.daily_anchor is not None
                    else None
                ),
                "default_trailing_stop": (
                    self._default_trailing_stop.to_dict()
                    if self._default_trailing_stop is not None
                    else None
                ),
                "default_break_even": (
                    self._default_break_even.to_dict()
                    if self._default_break_even is not None
                    else None
                ),
                "label": self._config.label,
                "equity_sample_interval_seconds": self._config.equity_sample_interval_seconds,
                "money_decimals": self._config.money_decimals,
            },
            "swap_next_rollover_utc": (
                format_iso_utc(self._swap_next_rollover_utc)
                if self._swap_next_rollover_utc is not None
                else None
            ),
            "risk_runtime": {
                "risk_day_date": self._risk_day_date.isoformat() if self._risk_day_date else None,
                "risk_day_next_utc": (
                    format_iso_utc(self._risk_day_next_utc)
                    if self._risk_day_next_utc is not None
                    else None
                ),
                "risk_day_start_balance": decimal_to_str(self._risk_day_start_balance),
                "risk_day_start_equity": decimal_to_str(self._risk_day_start_equity),
                "high_water_mark_equity": decimal_to_str(self._high_water_mark_equity),
                "challenge_start_utc": (
                    format_iso_utc(self._challenge_start_utc)
                    if self._challenge_start_utc is not None
                    else None
                ),
                "trading_days_done": sorted(d.isoformat() for d in self._trading_days_done),
                "daily_realized_pnl": {
                    d.isoformat(): decimal_to_str(v)
                    for d, v in sorted(self._daily_realized_pnl.items())
                },
            },
            "next_oco_seq": self._next_oco_seq,
            "oco_groups": {gid: list(oids) for gid, oids in sorted(self._oco_groups.items())},
            "next_order_expiry_utc": (
                format_iso_utc(self._next_order_expiry_utc)
                if self._next_order_expiry_utc is not None
                else None
            ),
            "instruments": [
                spec.to_instrument().model_dump(mode="json") for spec in self._specs.values()
            ],
            "ledger": self._ledger.to_dict(),
            "next_order_seq": self._next_order_seq,
            "next_position_seq": self._next_position_seq,
            "last_bars": {
                sym: {
                    "symbol": slot.last_bar.symbol,
                    "time_utc": format_iso_utc(slot.last_bar.time_utc),
                    "open": decimal_to_str(slot.last_bar.open),
                    "high": decimal_to_str(slot.last_bar.high),
                    "low": decimal_to_str(slot.last_bar.low),
                    "close": decimal_to_str(slot.last_bar.close),
                    "spread": decimal_to_str(slot.last_bar.spread),
                }
                for sym, slot in self._sym_slots.items()
                if slot.last_bar is not None
            },
            "orders": [ord_.to_dict() for ord_ in self._order_history],
            "positions": [pos.to_dict() for pos in self._position_history],
            "event_log": self._events.to_dict(),
            "equity_curve": self._equity.to_dict(),
        }

    @classmethod
    def from_dict(
        cls,
        payload: dict[str, Any],
        *,
        spread_model: SpreadModel | None = None,
        conversion_provider: ConversionProvider | None = None,
        margin_model: MarginModel | None = None,
        commission_model: CommissionModel | None = None,
        slippage_model: SlippageModel | None = None,
        consistency_hook: ConsistencyRuleHook | None = None,
    ) -> TradingEngineCore:
        """Reconstruct a TradingEngineCore with identical state from a serialized dict."""
        cfg_data = payload["config"]
        resolved_spread = (
            spread_model
            if spread_model is not None
            else (
                spread_model_from_dict(cfg_data["spread_model"])
                if cfg_data.get("spread_model")
                else None
            )
        )
        resolved_comm = (
            commission_model
            if commission_model is not None
            else (
                commission_model_from_dict(cfg_data["commission_model"])
                if cfg_data.get("commission_model")
                else None
            )
        )
        resolved_slip = (
            slippage_model
            if slippage_model is not None
            else (
                slippage_model_from_dict(cfg_data["slippage_model"])
                if cfg_data.get("slippage_model")
                else None
            )
        )
        config = AccountConfig(
            starting_balance=coerce_decimal(
                cfg_data["starting_balance"], field_name="starting_balance"
            ),
            currency=str(cfg_data["currency"]),
            leverage=int(cfg_data["leverage"]),
            mode=AccountMode(str(cfg_data["mode"])),
            intrabar_policy=IntrabarPolicy(str(cfg_data["intrabar_policy"])),
            conversion_rates={
                str(k): coerce_decimal(v, field_name=f"conversion_rates[{k}]")
                for k, v in cfg_data.get("conversion_rates", {}).items()
            },
            conversion_provider=conversion_provider,
            spread_model=resolved_spread,
            margin_model=margin_model,
            commission_model=resolved_comm,
            slippage_model=resolved_slip,
            swap_config=(
                SwapConfig.from_dict(cfg_data["swap_config"])
                if cfg_data.get("swap_config") is not None
                else None
            ),
            margin_price_basis=MarginPriceBasis(
                str(cfg_data.get("margin_price_basis", MarginPriceBasis.CURRENT_PRICE.value))
            ),
            margin_call=(
                MarginCallConfig.from_dict(cfg_data["margin_call"])
                if cfg_data.get("margin_call") is not None
                else None
            ),
            stop_out=(
                StopOutConfig.from_dict(cfg_data["stop_out"])
                if cfg_data.get("stop_out") is not None
                else None
            ),
            risk=(
                RiskConfig.from_dict(cfg_data["risk"])
                if cfg_data.get("risk") is not None
                else None
            ),
            challenge=(
                ChallengeConfig.from_dict(
                    cfg_data["challenge"], consistency_hook=consistency_hook
                )
                if cfg_data.get("challenge") is not None
                else None
            ),
            daily_anchor=(
                parse_daily_candle_anchor(cfg_data["daily_anchor"])
                if cfg_data.get("daily_anchor") is not None
                else None
            ),
            default_trailing_stop=(
                TrailingStopConfig.from_dict(cfg_data["default_trailing_stop"])
                if cfg_data.get("default_trailing_stop") is not None
                else None
            ),
            default_break_even=(
                BreakEvenRule.from_dict(cfg_data["default_break_even"])
                if cfg_data.get("default_break_even") is not None
                else None
            ),
            label=str(cfg_data.get("label", "")),
            equity_sample_interval_seconds=int(
                cfg_data.get("equity_sample_interval_seconds", 3600)
            ),
            money_decimals=int(cfg_data.get("money_decimals", 2)),
            initial_time_utc=parse_iso_utc(str(payload["current_time_utc"])),
        )
        instruments = [Instrument.model_validate(item) for item in payload.get("instruments", [])]
        engine = cls(config=config, instruments=instruments)
        engine._current_time_utc = parse_iso_utc(str(payload["current_time_utc"]))
        engine._ledger = AccountLedger.from_dict(config, payload["ledger"])
        engine._next_order_seq = int(payload["next_order_seq"])
        engine._next_position_seq = int(payload["next_position_seq"])
        raw_next_rollover = payload.get("swap_next_rollover_utc")
        engine._swap_next_rollover_utc = (
            parse_iso_utc(str(raw_next_rollover)) if raw_next_rollover else None
        )
        rr = payload.get("risk_runtime") or {}
        if rr:
            engine._risk_day_date = (
                date.fromisoformat(str(rr["risk_day_date"]))
                if rr.get("risk_day_date")
                else None
            )
            engine._risk_day_next_utc = (
                parse_iso_utc(str(rr["risk_day_next_utc"]))
                if rr.get("risk_day_next_utc")
                else None
            )
            if rr.get("risk_day_start_balance") is not None:
                engine._risk_day_start_balance = coerce_decimal(
                    rr["risk_day_start_balance"], field_name="risk_day_start_balance"
                )
            if rr.get("risk_day_start_equity") is not None:
                engine._risk_day_start_equity = coerce_decimal(
                    rr["risk_day_start_equity"], field_name="risk_day_start_equity"
                )
            if rr.get("high_water_mark_equity") is not None:
                engine._high_water_mark_equity = coerce_decimal(
                    rr["high_water_mark_equity"], field_name="high_water_mark_equity"
                )
            engine._challenge_start_utc = (
                parse_iso_utc(str(rr["challenge_start_utc"]))
                if rr.get("challenge_start_utc")
                else None
            )
            engine._trading_days_done = {
                date.fromisoformat(str(d)) for d in rr.get("trading_days_done", [])
            }
            engine._daily_realized_pnl = {
                date.fromisoformat(str(k)): coerce_decimal(v, field_name=f"daily_pnl[{k}]")
                for k, v in rr.get("daily_realized_pnl", {}).items()
            }
        engine._next_oco_seq = int(payload.get("next_oco_seq", 1))
        engine._oco_groups = {
            str(gid): [str(oid) for oid in oids]
            for gid, oids in payload.get("oco_groups", {}).items()
        }
        raw_next_exp = payload.get("next_order_expiry_utc")
        engine._next_order_expiry_utc = (
            parse_iso_utc(str(raw_next_exp)) if raw_next_exp else None
        )

        for sym, bar_data in payload.get("last_bars", {}).items():
            bar = EngineBar.create(
                symbol=str(bar_data["symbol"]),
                time_utc=str(bar_data["time_utc"]),
                open=bar_data["open"],
                high=bar_data["high"],
                low=bar_data["low"],
                close=bar_data["close"],
                spread=bar_data.get("spread"),
            )
            slot = engine._sym_slots[sym]
            slot.last_bar = bar
            slot.last_bar_time = bar.time_utc
            slot.last_quotes = engine._build_bar_quotes(slot.spec, bar)

        engine._orders.clear()
        engine._order_history.clear()
        engine._order_index_by_id.clear()
        for pending in engine._pending_by_symbol.values():
            pending.clear()
        for raw_ord in payload.get("orders", []):
            ord_ = Order.from_dict(raw_ord)
            engine._orders[ord_.id] = ord_
            engine._order_index_by_id[ord_.id] = len(engine._order_history)
            engine._order_history.append(ord_)
            if ord_.status == OrderStatus.PENDING:
                engine._pending_by_symbol.setdefault(ord_.symbol, []).append(ord_)

        engine._positions.clear()
        engine._position_history.clear()
        engine._position_index_by_id.clear()
        engine._open_positions.clear()
        for open_lst in engine._open_by_symbol.values():
            open_lst.clear()
        for raw_pos in payload.get("positions", []):
            pos = Position.from_dict(raw_pos)
            engine._positions[pos.id] = pos
            engine._position_index_by_id[pos.id] = len(engine._position_history)
            engine._position_history.append(pos)
            if pos.status == PositionStatus.OPEN:
                engine._open_positions.append(pos)
                engine._open_by_symbol.setdefault(pos.symbol, []).append(pos)

        engine._events = EventLog.from_dict(payload["event_log"])
        engine._equity = EquityRecorder.from_dict(payload["equity_curve"])
        for slot in engine._sym_slots.values():
            engine._sync_slot_triggers(slot)
        return engine

    # ------------------------------------------------------------------
    # Internal Execution & Accounting Helpers
    # ------------------------------------------------------------------
    @staticmethod
    def _sync_slot_triggers(slot: _SymbolSlot) -> None:
        for pos in slot.open_list:
            if (
                pos.sl is not None
                or pos.tp is not None
                or pos.trailing_stop is not None
                or (pos.break_even is not None and not pos.break_even_applied)
            ):
                slot.has_active_triggers = True
                return
        slot.has_active_triggers = False

    def _allocate_order_id(self) -> str:
        oid = f"ord-{self._next_order_seq:06d}"
        self._next_order_seq += 1
        return oid

    def _allocate_position_id(self) -> str:
        pid = f"pos-{self._next_position_seq:06d}"
        self._next_position_seq += 1
        return pid

    def _get_quotes(self, symbol: str) -> BarQuotes | None:
        slot = self._sym_slots.get(symbol)
        if slot is None:
            return None
        if slot.last_quotes is not None:
            return slot.last_quotes
        if slot.last_bar is None:
            return None
        quotes = self._build_bar_quotes(slot.spec, slot.last_bar)
        slot.last_quotes = quotes
        return quotes

    def _build_bar_quotes(self, spec: InstrumentSpec, bar: EngineBar) -> BarQuotes:
        if self._is_zero_spread:
            q_o = quantize_price(bar.open, spec)
            q_h = quantize_price(bar.high, spec)
            q_l = quantize_price(bar.low, spec)
            q_c = quantize_price(bar.close, spec)
            return BarQuotes(
                o_bid=q_o,
                o_ask=q_o,
                h_bid=q_h,
                h_ask=q_h,
                l_bid=q_l,
                l_ask=q_l,
                c_bid=q_c,
                c_ask=q_c,
                low_before_high=q_o <= q_c,
                spread=ZERO,
                bar_range=max(ZERO, q_h - q_l),
            )

        if self._is_fast_bar_spread:
            spread_w = self._spread_model.get_spread(
                spec, bar.close, time_utc=bar.time_utc, bar_spread=bar.spread
            )
            o_b = quantize_price(bar.open, spec)
            h_b = quantize_price(bar.high, spec)
            l_b = quantize_price(bar.low, spec)
            c_b = quantize_price(bar.close, spec)
            return BarQuotes(
                o_bid=o_b,
                o_ask=quantize_price(o_b + spread_w, spec),
                h_bid=h_b,
                h_ask=quantize_price(h_b + spread_w, spec),
                l_bid=l_b,
                l_ask=quantize_price(l_b + spread_w, spec),
                c_bid=c_b,
                c_ask=quantize_price(c_b + spread_w, spec),
                low_before_high=o_b <= c_b,
                spread=spread_w,
                bar_range=max(ZERO, h_b - l_b),
            )

        o_b, o_a = self._spread_model.get_bid_ask(
            spec, bar.open, time_utc=bar.time_utc, bar_spread=bar.spread
        )
        h_b, h_a = self._spread_model.get_bid_ask(
            spec, bar.high, time_utc=bar.time_utc, bar_spread=bar.spread
        )
        l_b, l_a = self._spread_model.get_bid_ask(
            spec, bar.low, time_utc=bar.time_utc, bar_spread=bar.spread
        )
        c_b, c_a = self._spread_model.get_bid_ask(
            spec, bar.close, time_utc=bar.time_utc, bar_spread=bar.spread
        )
        return BarQuotes(
            o_bid=o_b,
            o_ask=o_a,
            h_bid=h_b,
            h_ask=h_a,
            l_bid=l_b,
            l_ask=l_a,
            c_bid=c_b,
            c_ask=c_a,
            low_before_high=bar.open <= bar.close,
            spread=max(ZERO, c_a - c_b),
            bar_range=max(ZERO, h_b - l_b),
        )

    def _apply_slippage(
        self,
        *,
        spec: InstrumentSpec,
        action_side: OrderSide,
        raw_price: Decimal,
        bar_range: Decimal,
    ) -> tuple[Decimal, Decimal]:
        if self._is_zero_slippage:
            return raw_price, ZERO
        slip_w = self._slippage_model.get_slippage(spec=spec, bar_range=bar_range)
        if slip_w <= ZERO:
            return raw_price, ZERO
        slipped = compute_adverse_slippage_price(
            action_side=action_side,
            trigger_price=raw_price,
            slippage_price=slip_w,
            spec=spec,
        )
        return slipped, abs(slipped - raw_price)

    def _calc_open_commission(
        self, spec: InstrumentSpec, side: OrderSide, volume: Decimal, price: Decimal
    ) -> Decimal:
        if self._is_zero_commission or volume <= ZERO:
            return self._ledger._zero_money
        return self._config.quantize_money(
            self._commission_model.open_commission(
                spec=spec,
                side=side,
                volume=volume,
                price=price,
                account_currency=self._acct_ccy,
                converter=self._converter,
            )
        )

    def _calc_close_commission(
        self, spec: InstrumentSpec, side: OrderSide, volume: Decimal, price: Decimal
    ) -> Decimal:
        if self._is_zero_commission or volume <= ZERO:
            return self._ledger._zero_money
        return self._config.quantize_money(
            self._commission_model.close_commission(
                spec=spec,
                side=side,
                volume=volume,
                price=price,
                account_currency=self._acct_ccy,
                converter=self._converter,
            )
        )

    def _convert_quote_money(self, quote_amount: Decimal, quote_currency: str) -> Decimal:
        if quote_currency == self._acct_ccy:
            return self._config.quantize_money(quote_amount)
        return self._config.quantize_money(
            self._converter.convert(quote_amount, quote_currency, self._acct_ccy)
        )

    def _calc_margin(
        self,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
    ) -> Decimal:
        model = self._margin_models[spec.symbol]
        raw_margin = model.required_margin_account(
            spec=spec,
            side=side,
            volume=volume,
            price=price,
            leverage=self._config.leverage,
            account_currency=self._acct_ccy,
            converter=self._converter,
        )
        return self._config.quantize_money(raw_margin)

    def _calc_floating_pnl(
        self,
        spec: InstrumentSpec,
        side: OrderSide,
        open_price: Decimal,
        mark_price: Decimal,
        volume: Decimal,
    ) -> Decimal:
        raw_quote = calculate_raw_pnl_quote(
            side=side,
            open_price=open_price,
            exit_price=mark_price,
            volume=volume,
            contract_size=spec.contract_size,
        )
        return self._convert_quote_money(raw_quote, spec.quote_currency)

    def _mark_position_price(self, spec: InstrumentSpec, pos: Position, mark_px: Decimal) -> None:
        pos.floating_pnl = self._calc_floating_pnl(
            spec, pos.side, pos.open_price, mark_px, pos.volume
        )
        if not self._is_open_price_margin:
            pos.margin = self._calc_margin(spec, pos.side, pos.volume, mark_px)

    def _mark_position(self, spec: InstrumentSpec, pos: Position, quotes: BarQuotes) -> None:
        mark_px = quotes.c_bid if pos.side == OrderSide.BUY else quotes.c_ask
        self._mark_position_price(spec, pos, mark_px)

    def _find_netting_position(self, symbol: str) -> Position | None:
        open_list = self._open_by_symbol.get(symbol)
        return open_list[0] if open_list else None

    def _evaluate_margin_impact(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        exec_price: Decimal,
        quotes: BarQuotes,
    ) -> tuple[
        tuple[EngineErrorCode, str] | None,
        Decimal,
        Decimal,
        Decimal,
        Decimal | None,
        Decimal,
    ]:
        """Evaluate margin and commission impact on account metrics."""
        if self._config.mode == AccountMode.NETTING:
            existing = self._find_netting_position(spec.symbol)
            if existing is not None and existing.side != side:
                raw_close = calculate_raw_pnl_quote(
                    side=existing.side,
                    open_price=existing.open_price,
                    exit_price=exec_price,
                    volume=min(volume, existing.volume),
                    contract_size=spec.contract_size,
                )
                proj_realized = self._convert_quote_money(raw_close, spec.quote_currency)
                close_vol = min(volume, existing.volume)
                close_comm = self._calc_close_commission(spec, existing.side, close_vol, exec_price)
                other_float = self._ledger.floating_pnl - existing.floating_pnl
                other_margin = self._ledger.used_margin - existing.margin

                if volume <= existing.volume:
                    rem_vol = existing.volume - volume
                    rem_margin = ZERO_MONEY
                    rem_float = ZERO_MONEY
                    if rem_vol > ZERO:
                        mark_px = quotes.c_bid if existing.side == OrderSide.BUY else quotes.c_ask
                        margin_px = existing.open_price if self._is_open_price_margin else mark_px
                        rem_margin = self._calc_margin(spec, existing.side, rem_vol, margin_px)
                        rem_float = self._calc_floating_pnl(
                            spec, existing.side, existing.open_price, mark_px, rem_vol
                        )
                    proj_used = self._config.quantize_money(other_margin + rem_margin)
                    equity_after = (
                        self._ledger.balance + proj_realized - close_comm + other_float + rem_float
                    )
                    free_after = equity_after - proj_used
                    ml_after = (
                        (equity_after / proj_used).quantize(MARGIN_LEVEL_QUANT)
                        if proj_used > ZERO
                        else None
                    )
                    return None, ZERO_MONEY, proj_used, free_after, ml_after, close_comm

                residual_vol = volume - existing.volume
                residual_margin = self._calc_margin(spec, side, residual_vol, exec_price)
                open_comm = self._calc_open_commission(spec, side, residual_vol, exec_price)
                proj_used = self._config.quantize_money(other_margin + residual_margin)
                equity_after = (
                    self._ledger.balance + proj_realized - close_comm - open_comm + other_float
                )
                free_after = equity_after - proj_used
                ml_after = (
                    (equity_after / proj_used).quantize(MARGIN_LEVEL_QUANT)
                    if proj_used > ZERO
                    else None
                )
                if free_after < ZERO:
                    proj_avail = (
                        self._ledger.balance + proj_realized - close_comm - open_comm + other_float
                    ) - other_margin
                    return (
                        (
                            EngineErrorCode.INSUFFICIENT_MARGIN,
                            (
                                f"Insufficient free margin for netting reversal: "
                                f"required {residual_margin}, available {proj_avail}."
                            ),
                        ),
                        residual_margin,
                        proj_used,
                        free_after,
                        ml_after,
                        close_comm + open_comm,
                    )
                return (
                    None,
                    residual_margin,
                    proj_used,
                    free_after,
                    ml_after,
                    close_comm + open_comm,
                )

        req_margin = self._calc_margin(spec, side, volume, exec_price)
        open_comm = self._calc_open_commission(spec, side, volume, exec_price)
        avail = self._ledger.free_margin
        proj_used = self._config.quantize_money(self._ledger.used_margin + req_margin)
        equity_after = self._ledger.equity - open_comm
        free_after = avail - req_margin - open_comm
        ml_after = (
            (equity_after / proj_used).quantize(MARGIN_LEVEL_QUANT)
            if proj_used > ZERO
            else None
        )
        if avail < req_margin + open_comm:
            return (
                (
                    EngineErrorCode.INSUFFICIENT_MARGIN,
                    f"Insufficient free margin: required {req_margin + open_comm}, "
                    f"available {avail}.",
                ),
                req_margin,
                proj_used,
                free_after,
                ml_after,
                open_comm,
            )
        return None, req_margin, proj_used, free_after, ml_after, open_comm

    def _check_order_margin(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        exec_price: Decimal,
        quotes: BarQuotes,
    ) -> tuple[EngineErrorCode, str] | None:
        err, _, _, _, _, _ = self._evaluate_margin_impact(
            spec=spec,
            side=side,
            volume=volume,
            exec_price=exec_price,
            quotes=quotes,
        )
        return err

    def _remove_pending(self, order: Order) -> None:
        pending = self._pending_by_symbol.get(order.symbol)
        if pending is not None and order in pending:
            pending.remove(order)

    def _execute_order_fill(
        self,
        *,
        order: Order,
        spec: InstrumentSpec,
        exec_price: Decimal,
        exec_time: datetime,
        quotes: BarQuotes,
        outcome: PendingTriggerOutcome,
    ) -> tuple[Position | None, bool]:
        """Fill a pending or market order cleanly; return (target_pos, balance_changed)."""
        slip_delta = ZERO
        if not outcome.is_limit_fill and not self._is_zero_slippage:
            exec_price, slip_delta = self._apply_slippage(
                spec=spec,
                action_side=order.side,
                raw_price=exec_price,
                bar_range=quotes.bar_range,
            )

        if self._risk is not None and order.type != OrderType.MARKET:
            risk_err = self._check_order_risk_limits(
                symbol=order.symbol, side=order.side, volume=order.volume
            )
            if risk_err is not None:
                code, reason = risk_err
                order.status = OrderStatus.REJECTED
                order.reject_code = code
                order.reject_reason = reason
                self._remove_pending(order)
                if order.expire_time is not None:
                    self._recompute_next_order_expiry()
                self._events.append(
                    time_utc=exec_time,
                    event_type=EventType.ORDER_REJECTED,
                    payload={
                        "order_id": order.id,
                        "symbol": order.symbol,
                        "error_code": code.value,
                        "reason": reason,
                    },
                )
                return None, False

        margin_err = self._check_order_margin(
            spec=spec,
            side=order.side,
            volume=order.volume,
            exec_price=exec_price,
            quotes=quotes,
        )
        if margin_err is not None:
            code, reason = margin_err
            order.status = OrderStatus.REJECTED
            order.reject_code = code
            order.reject_reason = reason
            self._remove_pending(order)
            if order.expire_time is not None:
                self._recompute_next_order_expiry()
            self._events.append(
                time_utc=exec_time,
                event_type=EventType.ORDER_REJECTED,
                payload={
                    "order_id": order.id,
                    "symbol": order.symbol,
                    "error_code": code.value,
                    "reason": reason,
                },
            )
            return None, False

        self._remove_pending(order)
        slip_cost_total = (
            self._convert_quote_money(
                slip_delta * order.volume * spec.contract_size, spec.quote_currency
            )
            if slip_delta > ZERO
            else self._ledger._zero_money
        )
        spread_cost_total = (
            self._convert_quote_money(
                quotes.spread * order.volume * spec.contract_size, spec.quote_currency
            )
            if quotes.spread > ZERO
            else self._ledger._zero_money
        )

        order.status = OrderStatus.FILLED
        order.filled_volume = order.volume
        order.filled_price = exec_price
        order.filled_time = exec_time
        order.gap_fill = outcome.gap_fill
        order.intrabar = outcome.intrabar
        order.ambiguous = outcome.ambiguous
        order.policy_used = outcome.policy_used
        order.slippage = slip_delta
        order.slippage_cost = slip_cost_total
        if outcome.ambiguous:
            self._ledger.ambiguous_fills += 1

        fill_payload: dict[str, Any] = {
            "order_id": order.id,
            "symbol": order.symbol,
            "side": order.side.value,
            "type": order.type.value,
            "volume": decimal_to_str(order.volume),
            "filled_price": decimal_to_str(exec_price),
            "gap_fill": outcome.gap_fill,
            "intrabar": outcome.intrabar,
            "ambiguous": outcome.ambiguous,
            "policy_used": outcome.policy_used.value if outcome.policy_used else None,
        }
        if slip_delta > ZERO:
            fill_payload["slippage"] = decimal_to_str(slip_delta)
            fill_payload["slippage_cost"] = decimal_to_str(slip_cost_total)
        if spread_cost_total > ZERO_MONEY:
            fill_payload["spread_cost"] = decimal_to_str(spread_cost_total)

        self._events.append(
            time_utc=exec_time,
            event_type=EventType.ORDER_FILLED,
            payload=fill_payload,
        )
        if order.oco_group_id is not None:
            self._cancel_oco_siblings(
                oco_group_id=order.oco_group_id,
                trigger_order_id=order.id,
                event_time=exec_time,
                reason="oco_sibling_filled",
            )
        if order.expire_time is not None:
            self._recompute_next_order_expiry()
        if self._challenge is not None:
            self._record_trading_day(exec_time)

        resolved_ts = order.trailing_stop or self._default_trailing_stop
        resolved_be = order.break_even or self._default_break_even

        if self._config.mode == AccountMode.HEDGING:
            open_comm = self._calc_open_commission(spec, order.side, order.volume, exec_price)
            if spread_cost_total > ZERO_MONEY:
                self._ledger.record_spread_cost(spread_cost_total)
            if slip_cost_total > ZERO_MONEY:
                self._ledger.record_slippage_cost(slip_cost_total)
            pos = self._open_new_position(
                spec=spec,
                side=order.side,
                volume=order.volume,
                open_price=exec_price,
                open_time=exec_time,
                sl=order.sl,
                tp=order.tp,
                quotes=quotes,
                gap_fill=outcome.gap_fill,
                intrabar=outcome.intrabar,
                ambiguous=outcome.ambiguous,
                policy_used=outcome.policy_used,
                tag=order.tag,
                comment=order.comment,
                entry_order_id=order.id,
                entry_spread_cost=spread_cost_total,
                entry_slippage_cost=slip_cost_total,
                entry_commission=open_comm,
                trailing_stop=resolved_ts,
                break_even=resolved_be,
            )
            order.position_id = pos.id
            return pos, open_comm > ZERO_MONEY

        # NETTING MODE
        existing = self._find_netting_position(order.symbol)
        if existing is None:
            open_comm = self._calc_open_commission(spec, order.side, order.volume, exec_price)
            if spread_cost_total > ZERO_MONEY:
                self._ledger.record_spread_cost(spread_cost_total)
            if slip_cost_total > ZERO_MONEY:
                self._ledger.record_slippage_cost(slip_cost_total)
            pos = self._open_new_position(
                spec=spec,
                side=order.side,
                volume=order.volume,
                open_price=exec_price,
                open_time=exec_time,
                sl=order.sl,
                tp=order.tp,
                quotes=quotes,
                gap_fill=outcome.gap_fill,
                intrabar=outcome.intrabar,
                ambiguous=outcome.ambiguous,
                policy_used=outcome.policy_used,
                tag=order.tag,
                comment=order.comment,
                entry_order_id=order.id,
                entry_spread_cost=spread_cost_total,
                entry_slippage_cost=slip_cost_total,
                entry_commission=open_comm,
                trailing_stop=resolved_ts,
                break_even=resolved_be,
            )
            order.position_id = pos.id
            return pos, open_comm > ZERO_MONEY

        if existing.side == order.side:
            combined_vol = existing.volume + order.volume
            raw_avg = (
                (existing.volume * existing.open_price) + (order.volume * exec_price)
            ) / combined_vol
            existing.open_price = quantize_price(raw_avg, spec)
            existing.volume = combined_vol
            existing.initial_volume += order.volume
            if order.trailing_stop is not None:
                existing.trailing_stop = order.trailing_stop
                existing.trailing_activated = False
            if order.break_even is not None:
                existing.break_even = order.break_even
                existing.break_even_applied = False
            if spread_cost_total > ZERO_MONEY:
                existing.spread_cost += self._ledger.record_spread_cost(spread_cost_total)
            if slip_cost_total > ZERO_MONEY:
                existing.slippage_cost += self._ledger.record_slippage_cost(slip_cost_total)
            open_comm = self._calc_open_commission(spec, order.side, order.volume, exec_price)
            if open_comm > ZERO_MONEY:
                charged_comm = self._ledger.apply_commission(open_comm, at_utc=exec_time)
                existing.commission += charged_comm
                existing.net_realized_pnl -= charged_comm
                if self._challenge is not None:
                    self._record_daily_pnl_delta(exec_time, -charged_comm)
                self._emit_commission_event(
                    time_utc=exec_time,
                    order_id=order.id,
                    position_id=existing.id,
                    symbol=existing.symbol,
                    stage="open",
                    volume=order.volume,
                    amount=charged_comm,
                )
            sl_or_tp_added = False
            if order.sl is not None:
                existing.sl = order.sl
                sl_or_tp_added = True
            if order.tp is not None:
                existing.tp = order.tp
                sl_or_tp_added = True
            if self._is_open_price_margin:
                existing.margin = self._calc_margin(
                    spec, existing.side, existing.volume, existing.open_price
                )
            self._mark_position(spec, existing, quotes)
            self._sync_slot_triggers(self._sym_slots[spec.symbol])
            order.position_id = existing.id
            self._events.append(
                time_utc=exec_time,
                event_type=EventType.POSITION_MODIFIED,
                payload={
                    "position_id": existing.id,
                    "symbol": existing.symbol,
                    "reason": "netting_add",
                    "order_id": order.id,
                    "volume": decimal_to_str(existing.volume),
                    "open_price": decimal_to_str(existing.open_price),
                    "fill_price": decimal_to_str(exec_price),
                    "sl": decimal_to_str(existing.sl),
                    "tp": decimal_to_str(existing.tp),
                },
            )
            return (existing if sl_or_tp_added else None), open_comm > ZERO_MONEY

        # Opposite side in NETTING mode
        if order.volume < existing.volume:
            self._close_open_position(
                pos=existing,
                spec=spec,
                close_price=exec_price,
                close_volume=order.volume,
                close_time=exec_time,
                quotes=quotes,
                reason=CloseReason.CLOSED_BY_NETTING,
                gap_fill=outcome.gap_fill,
                intrabar=outcome.intrabar,
                ambiguous=outcome.ambiguous,
                policy_used=outcome.policy_used,
                override_exit_slip_cost=slip_cost_total,
            )
            if self._is_open_price_margin:
                existing.margin = self._calc_margin(
                    spec, existing.side, existing.volume, existing.open_price
                )
            self._mark_position(spec, existing, quotes)
            self._sync_slot_triggers(self._sym_slots[spec.symbol])
            order.position_id = existing.id
            return None, True

        if order.volume == existing.volume:
            self._close_open_position(
                pos=existing,
                spec=spec,
                close_price=exec_price,
                close_volume=existing.volume,
                close_time=exec_time,
                quotes=quotes,
                reason=CloseReason.CLOSED_BY_NETTING,
                gap_fill=outcome.gap_fill,
                intrabar=outcome.intrabar,
                ambiguous=outcome.ambiguous,
                policy_used=outcome.policy_used,
                override_exit_slip_cost=slip_cost_total,
            )
            order.position_id = existing.id
            return None, True

        # Reversal: order.volume > existing.volume
        closed_vol = existing.volume
        residual_vol = order.volume - closed_vol
        close_slip = (
            self._convert_quote_money(
                slip_delta * closed_vol * spec.contract_size, spec.quote_currency
            )
            if slip_delta > ZERO
            else self._ledger._zero_money
        )
        open_slip = self._config.quantize_money(max(ZERO_MONEY, slip_cost_total - close_slip))
        open_spread = (
            self._convert_quote_money(
                quotes.spread * residual_vol * spec.contract_size, spec.quote_currency
            )
            if quotes.spread > ZERO
            else self._ledger._zero_money
        )
        open_comm = self._calc_open_commission(spec, order.side, residual_vol, exec_price)

        self._close_open_position(
            pos=existing,
            spec=spec,
            close_price=exec_price,
            close_volume=closed_vol,
            close_time=exec_time,
            quotes=quotes,
            reason=CloseReason.CLOSED_BY_NETTING,
            gap_fill=outcome.gap_fill,
            intrabar=outcome.intrabar,
            ambiguous=outcome.ambiguous,
            policy_used=outcome.policy_used,
            override_exit_slip_cost=close_slip,
        )
        if open_spread > ZERO_MONEY:
            self._ledger.record_spread_cost(open_spread)
        if open_slip > ZERO_MONEY:
            self._ledger.record_slippage_cost(open_slip)
        rev_pos = self._open_new_position(
            spec=spec,
            side=order.side,
            volume=residual_vol,
            open_price=exec_price,
            open_time=exec_time,
            sl=order.sl,
            tp=order.tp,
            quotes=quotes,
            gap_fill=outcome.gap_fill,
            intrabar=outcome.intrabar,
            ambiguous=outcome.ambiguous,
            policy_used=outcome.policy_used,
            tag=order.tag,
            comment=order.comment,
            entry_order_id=order.id,
            entry_spread_cost=open_spread,
            entry_slippage_cost=open_slip,
            entry_commission=open_comm,
            trailing_stop=resolved_ts,
            break_even=resolved_be,
        )
        order.position_id = rev_pos.id
        return rev_pos, True

    def _emit_commission_event(
        self,
        *,
        time_utc: datetime,
        order_id: str | None,
        position_id: str,
        symbol: str,
        stage: str,
        volume: Decimal,
        amount: Decimal,
    ) -> None:
        self._events.append(
            time_utc=time_utc,
            event_type=EventType.COMMISSION_CHARGED,
            payload={
                "order_id": order_id,
                "position_id": position_id,
                "symbol": symbol,
                "stage": stage,
                "volume": decimal_to_str(volume),
                "amount": decimal_to_str(amount),
                "balance": decimal_to_str(self._ledger.balance),
            },
        )
        self._events.append(
            time_utc=time_utc,
            event_type=EventType.BALANCE_CHANGED,
            payload={
                "position_id": position_id,
                "symbol": symbol,
                "delta": decimal_to_str(-amount),
                "balance": decimal_to_str(self._ledger.balance),
                "reason": "commission",
            },
        )

    def _open_new_position(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        open_price: Decimal,
        open_time: datetime,
        sl: Decimal | None,
        tp: Decimal | None,
        quotes: BarQuotes,
        gap_fill: bool,
        intrabar: bool,
        ambiguous: bool,
        policy_used: IntrabarPolicy | None,
        tag: str,
        comment: str,
        entry_order_id: str | None,
        entry_spread_cost: Decimal = ZERO_MONEY,
        entry_slippage_cost: Decimal = ZERO_MONEY,
        entry_commission: Decimal = ZERO_MONEY,
        trailing_stop: TrailingStopConfig | None = None,
        break_even: BreakEvenRule | None = None,
    ) -> Position:
        pid = self._allocate_position_id()
        mark_px = quotes.c_bid if side == OrderSide.BUY else quotes.c_ask
        margin_px = open_price if self._is_open_price_margin else mark_px
        floating = self._calc_floating_pnl(spec, side, open_price, mark_px, volume)
        margin = self._calc_margin(spec, side, volume, margin_px)
        zero_m = self._ledger._zero_money
        q_spread = self._config.quantize_money(entry_spread_cost)
        q_slip = self._config.quantize_money(entry_slippage_cost)
        charged_comm = (
            self._ledger.apply_commission(entry_commission, at_utc=open_time)
            if entry_commission > ZERO_MONEY
            else zero_m
        )
        if charged_comm > ZERO_MONEY and self._challenge is not None:
            self._record_daily_pnl_delta(open_time, -charged_comm)
        pos = Position(
            id=pid,
            symbol=spec.symbol,
            side=side,
            volume=volume,
            initial_volume=volume,
            open_price=open_price,
            open_time=open_time,
            sl=sl,
            tp=tp,
            status=PositionStatus.OPEN,
            realized_pnl=zero_m,
            floating_pnl=floating,
            margin=margin,
            commission=charged_comm,
            swap=zero_m,
            spread_cost=q_spread,
            slippage_cost=q_slip,
            gross_realized_pnl=zero_m,
            net_realized_pnl=-charged_comm,
            closed_spread_cost=zero_m,
            closed_slippage_cost=zero_m,
            last_swap_check_time=open_time,
            trailing_stop=trailing_stop,
            break_even=break_even,
            gap_fill=gap_fill,
            intrabar=intrabar,
            ambiguous=ambiguous,
            policy_used=policy_used,
            tag=tag,
            comment=comment,
            entry_order_id=entry_order_id,
        )
        self._positions[pid] = pos
        self._position_index_by_id[pid] = len(self._position_history)
        self._position_history.append(pos)
        self._open_positions.append(pos)
        self._open_by_symbol.setdefault(spec.symbol, []).append(pos)
        if (
            sl is not None
            or tp is not None
            or trailing_stop is not None
            or break_even is not None
        ):
            self._sym_slots[spec.symbol].has_active_triggers = True

        open_payload: dict[str, Any] = {
            "position_id": pos.id,
            "order_id": entry_order_id,
            "symbol": pos.symbol,
            "side": pos.side.value,
            "volume": decimal_to_str(pos.volume),
            "open_price": decimal_to_str(pos.open_price),
            "sl": decimal_to_str(pos.sl),
            "tp": decimal_to_str(pos.tp),
            "margin": decimal_to_str(pos.margin),
        }
        if q_spread > ZERO_MONEY:
            open_payload["spread_cost"] = decimal_to_str(q_spread)
        self._events.append(
            time_utc=open_time,
            event_type=EventType.POSITION_OPENED,
            payload=open_payload,
        )
        if charged_comm > ZERO_MONEY:
            self._emit_commission_event(
                time_utc=open_time,
                order_id=entry_order_id,
                position_id=pos.id,
                symbol=pos.symbol,
                stage="open",
                volume=volume,
                amount=charged_comm,
            )
        return pos

    def _close_open_position(
        self,
        *,
        pos: Position,
        spec: InstrumentSpec,
        close_price: Decimal,
        close_volume: Decimal,
        close_time: datetime,
        quotes: BarQuotes,
        reason: CloseReason,
        gap_fill: bool,
        intrabar: bool,
        ambiguous: bool,
        policy_used: IntrabarPolicy | None,
        override_exit_slip_cost: Decimal | None = None,
    ) -> Decimal:
        slip_delta = ZERO
        exit_slip_cost = self._ledger._zero_money
        if reason == CloseReason.CLOSED_BY_NETTING:
            if override_exit_slip_cost is not None and override_exit_slip_cost > ZERO_MONEY:
                exit_slip_cost = self._ledger.record_slippage_cost(override_exit_slip_cost)
        elif reason != CloseReason.TP and not self._is_zero_slippage:
            close_action_side = OrderSide.SELL if pos.side == OrderSide.BUY else OrderSide.BUY
            close_price, slip_delta = self._apply_slippage(
                spec=spec,
                action_side=close_action_side,
                raw_price=close_price,
                bar_range=quotes.bar_range,
            )
            if slip_delta > ZERO:
                exit_slip_cost = self._ledger.record_slippage_cost(
                    self._convert_quote_money(
                        slip_delta * close_volume * spec.contract_size, spec.quote_currency
                    )
                )

        rem_spread = pos.spread_cost - pos.closed_spread_cost
        rem_entry_slip = pos.slippage_cost - pos.closed_slippage_cost
        if close_volume < pos.volume:
            frac = close_volume / pos.volume
            slice_spread = self._config.quantize_money(rem_spread * frac)
            slice_entry_slip = self._config.quantize_money(rem_entry_slip * frac)
        else:
            slice_spread = rem_spread
            slice_entry_slip = rem_entry_slip

        if exit_slip_cost > ZERO_MONEY:
            pos.slippage_cost = pos.slippage_cost + exit_slip_cost
        slice_slip_total = slice_entry_slip + exit_slip_cost
        pos.closed_spread_cost = pos.closed_spread_cost + slice_spread
        pos.closed_slippage_cost = pos.closed_slippage_cost + slice_slip_total

        raw_quote = calculate_raw_pnl_quote(
            side=pos.side,
            open_price=pos.open_price,
            exit_price=close_price,
            volume=close_volume,
            contract_size=spec.contract_size,
        )
        realized = self._ledger.apply_realized_pnl(
            self._converter.convert(raw_quote, spec.quote_currency, self._acct_ccy),
            at_utc=close_time,
            closed_spread_cost=slice_spread,
            closed_slippage_cost=slice_slip_total,
        )
        pos.realized_pnl = pos.realized_pnl + realized
        pos.gross_realized_pnl = pos.gross_realized_pnl + realized + slice_spread + slice_slip_total
        pos.net_realized_pnl = pos.net_realized_pnl + realized

        if close_volume < pos.volume:
            pos.volume = pos.volume - close_volume
            if self._is_open_price_margin:
                pos.margin = self._calc_margin(spec, pos.side, pos.volume, pos.open_price)
            part_payload: dict[str, Any] = {
                "position_id": pos.id,
                "symbol": pos.symbol,
                "closed_volume": decimal_to_str(close_volume),
                "remaining_volume": decimal_to_str(pos.volume),
                "close_price": decimal_to_str(close_price),
                "close_reason": reason.value,
                "realized_pnl": decimal_to_str(realized),
            }
            if exit_slip_cost > ZERO_MONEY:
                part_payload["slippage_cost"] = decimal_to_str(exit_slip_cost)
            self._events.append(
                time_utc=close_time,
                event_type=EventType.POSITION_PARTIALLY_CLOSED,
                payload=part_payload,
            )
        else:
            pos.status = PositionStatus.CLOSED
            pos.close_price = close_price
            pos.close_time = close_time
            pos.close_reason = reason
            pos.floating_pnl = self._ledger._zero_money
            pos.margin = self._ledger._zero_money
            if gap_fill:
                pos.gap_fill = True
            if intrabar:
                pos.intrabar = True
            if ambiguous:
                pos.ambiguous = True
            if policy_used is not None:
                pos.policy_used = policy_used

            if pos in self._open_positions:
                self._open_positions.remove(pos)
            sym_open = self._open_by_symbol.get(pos.symbol)
            if sym_open is not None and pos in sym_open:
                sym_open.remove(pos)
            self._sync_slot_triggers(self._sym_slots[pos.symbol])

            close_payload: dict[str, Any] = {
                "position_id": pos.id,
                "symbol": pos.symbol,
                "closed_volume": decimal_to_str(close_volume),
                "close_price": decimal_to_str(close_price),
                "close_reason": reason.value,
                "realized_pnl": decimal_to_str(pos.realized_pnl),
                "gap_fill": gap_fill,
                "intrabar": intrabar,
                "ambiguous": ambiguous,
                "policy_used": policy_used.value if policy_used else None,
            }
            if pos.spread_cost > ZERO_MONEY:
                close_payload["spread_cost"] = decimal_to_str(pos.spread_cost)
            if pos.slippage_cost > ZERO_MONEY:
                close_payload["slippage_cost"] = decimal_to_str(pos.slippage_cost)
            self._events.append(
                time_utc=close_time,
                event_type=EventType.POSITION_CLOSED,
                payload=close_payload,
            )

        self._events.append(
            time_utc=close_time,
            event_type=EventType.BALANCE_CHANGED,
            payload={
                "position_id": pos.id,
                "symbol": pos.symbol,
                "delta": decimal_to_str(realized),
                "balance": decimal_to_str(self._ledger.balance),
                "reason": reason.value,
            },
        )

        close_comm = self._calc_close_commission(spec, pos.side, close_volume, close_price)
        charged_close_comm = self._ledger._zero_money
        if close_comm > ZERO_MONEY:
            charged_close_comm = self._ledger.apply_commission(close_comm, at_utc=close_time)
            pos.commission = pos.commission + charged_close_comm
            pos.net_realized_pnl = pos.net_realized_pnl - charged_close_comm
            self._emit_commission_event(
                time_utc=close_time,
                order_id=None,
                position_id=pos.id,
                symbol=pos.symbol,
                stage="close",
                volume=close_volume,
                amount=charged_close_comm,
            )
        if self._challenge is not None:
            self._record_daily_pnl_delta(close_time, realized - charged_close_comm)
        return realized

    def _record_snapshot_point(
        self,
        at_utc: datetime,
        *,
        force: bool,
        emit_event: bool,
    ) -> None:
        recorded = self._equity.maybe_record(
            time_utc=at_utc,
            balance=self._ledger.balance,
            equity=self._ledger.equity,
            floating_pnl=self._ledger.floating_pnl,
            used_margin=self._ledger.used_margin,
            force=force,
        )
        if emit_event and recorded:
            self._events.append(
                time_utc=at_utc,
                event_type=EventType.ACCOUNT_SNAPSHOT,
                payload={
                    "balance": decimal_to_str(self._ledger.balance),
                    "equity": decimal_to_str(self._ledger.equity),
                    "floating_pnl": decimal_to_str(self._ledger.floating_pnl),
                    "used_margin": decimal_to_str(self._ledger.used_margin),
                },
            )

    # ------------------------------------------------------------------
    # Overnight Swap Rollovers & Margin Safety (Phase 4B)
    # ------------------------------------------------------------------
    def _collect_rollovers_after(
        self,
        start_utc: datetime,
        end_utc: datetime,
        anchor: DailyCandleAnchor,
    ) -> tuple[list[tuple[datetime, int]], datetime]:
        """Collect `(rollover_utc, local_weekday)` in `(start_utc, end_utc]` + next rollover."""
        td = _trading_anchor_date_for_utc(start_utc, anchor)
        day = td + timedelta(days=1)
        rollovers: list[tuple[datetime, int]] = []
        while True:
            r_utc = resolve_anchor_utc_on_date(day, anchor)
            if r_utc > end_utc:
                return rollovers, r_utc
            if r_utc > start_utc:
                rollovers.append((r_utc, day.weekday()))
            day = day + timedelta(days=1)

    def _apply_overnight_swaps(self, at_utc: datetime) -> bool:
        """Apply overnight rollover swaps for open positions crossing anchor boundaries."""
        if (
            not self._swap_enabled
            or self._swap_config is None
            or self._swap_anchor is None
            or not self._open_positions
        ):
            return False

        if self._swap_next_rollover_utc is not None and at_utc < self._swap_next_rollover_utc:
            return False

        earliest_check = min(
            (pos.last_swap_check_time if pos.last_swap_check_time is not None else pos.open_time)
            for pos in self._open_positions
        )
        rollovers, next_rollover = self._collect_rollovers_after(
            earliest_check, at_utc, self._swap_anchor
        )
        self._swap_next_rollover_utc = next_rollover

        if not rollovers:
            for pos in self._open_positions:
                pos.last_swap_check_time = at_utc
            return False

        changed = False
        zero_m = self._ledger._zero_money
        for pos in list(self._open_positions):
            pos_check = (
                pos.last_swap_check_time if pos.last_swap_check_time is not None else pos.open_time
            )
            pos.last_swap_check_time = at_utc
            if pos_check >= at_utc:
                continue
            rate = self._swap_config.rate_for_symbol(pos.symbol)
            if rate is None:
                continue
            spec = self._specs[pos.symbol]
            allow_weekend = self._swap_config.should_charge_weekends(spec)
            triple_wd = self._swap_config.effective_triple_weekday(spec, rate)
            nights = 0
            for r_utc, wd in rollovers:
                if not (pos_check < r_utc <= at_utc):
                    continue
                if wd in (5, 6) and not allow_weekend:
                    continue
                nights += 3 if (triple_wd is not None and wd == triple_wd) else 1
            if nights <= 0:
                continue

            pos.swap_days_charged += nights
            raw_swap = compute_swap_amount_account(
                rate=rate,
                spec=spec,
                side=pos.side,
                volume=pos.volume,
                nights=nights,
                account_currency=self._acct_ccy,
                converter=self._converter,
            )
            q_swap = self._ledger.apply_swap(raw_swap, at_utc=at_utc)
            if q_swap != zero_m:
                pos.swap = pos.swap + q_swap
                pos.net_realized_pnl = pos.net_realized_pnl + q_swap
                if self._challenge is not None:
                    self._record_daily_pnl_delta(at_utc, q_swap)
                self._events.append(
                    time_utc=at_utc,
                    event_type=EventType.SWAP_CHARGED,
                    payload={
                        "position_id": pos.id,
                        "symbol": pos.symbol,
                        "nights": nights,
                        "amount": decimal_to_str(q_swap),
                        "balance": decimal_to_str(self._ledger.balance),
                    },
                )
                self._events.append(
                    time_utc=at_utc,
                    event_type=EventType.BALANCE_CHANGED,
                    payload={
                        "position_id": pos.id,
                        "symbol": pos.symbol,
                        "delta": decimal_to_str(q_swap),
                        "balance": decimal_to_str(self._ledger.balance),
                        "reason": "swap",
                    },
                )
                changed = True
        return changed

    def _stage_sum_floating_sym(
        self, spec: InstrumentSpec, open_list: list[Position], bid_px: Decimal, ask_px: Decimal
    ) -> Decimal:
        """Compute floating P&L sum for open_list on `sym` at snapshot `(bid_px, ask_px)`."""
        total = ZERO_MONEY
        for pos in open_list:
            mark_px = bid_px if pos.side == OrderSide.BUY else ask_px
            total += self._calc_floating_pnl(spec, pos.side, pos.open_price, mark_px, pos.volume)
        return total

    def _position_eligible_at_stage(
        self,
        *,
        pos: Position,
        stage_name: str,
        quotes: BarQuotes,
        intrabar_opened: dict[str, OrderType],
    ) -> bool:
        entry_type = intrabar_opened.get(pos.id)
        if entry_type is None:
            return True
        if stage_name == "open":
            return False
        if stage_name == "close":
            return True
        if self._config.intrabar_policy == IntrabarPolicy.OHLC_PATH:
            if quotes.low_before_high:
                if stage_name == "low" and (
                    (pos.side == OrderSide.BUY and entry_type == OrderType.STOP)
                    or (pos.side == OrderSide.SELL and entry_type == OrderType.LIMIT)
                ):
                    return False
            else:
                if stage_name == "high" and (
                    (pos.side == OrderSide.BUY and entry_type == OrderType.LIMIT)
                    or (pos.side == OrderSide.SELL and entry_type == OrderType.STOP)
                ):
                    return False
        return True

    def _check_margin_call_at_current_ledger(
        self, *, sym: str, stage: str, event_time: datetime
    ) -> None:
        if not self._margin_call_enabled or self._margin_call is None:
            return
        level = self._ledger.margin_level
        if level is None:
            if self._ledger.margin_call_active:
                self._ledger.margin_call_active = False
            return
        if not self._ledger.margin_call_active and level <= self._margin_call.level:
            self._ledger.margin_call_active = True
            self._events.append(
                time_utc=event_time,
                event_type=EventType.MARGIN_CALL,
                payload={
                    "symbol": sym,
                    "stage": stage,
                    "margin_level": decimal_to_str(level),
                    "threshold": decimal_to_str(self._margin_call.level),
                    "equity": decimal_to_str(self._ledger.equity),
                    "used_margin": decimal_to_str(self._ledger.used_margin),
                    "free_margin": decimal_to_str(self._ledger.free_margin),
                },
            )

    def _sync_margin_call_recovery(self) -> None:
        if not self._margin_call_enabled or self._margin_call is None:
            self._ledger.margin_call_active = False
            return
        if self._ledger.margin_call_active:
            level = self._ledger.margin_level
            if level is None or level > self._margin_call.level:
                self._ledger.margin_call_active = False

    def _select_stop_out_victim(self) -> Position:
        assert self._stop_out is not None
        if self._stop_out.order == StopOutOrder.MOST_RECENT_FIRST:
            return max(self._open_positions, key=lambda p: (p.open_time, p.id))
        return min(self._open_positions, key=lambda p: (p.floating_pnl, p.open_time, p.id))

    def _cancel_all_pending(self, event_time: datetime, *, reason: str) -> None:
        for order in self._order_history:
            if order.status != OrderStatus.PENDING:
                continue
            order.status = OrderStatus.CANCELLED
            order.cancelled_time = event_time
            order.cancel_reason = reason
            self._remove_pending(order)
            self._events.append(
                time_utc=event_time,
                event_type=EventType.ORDER_CANCELLED,
                payload={
                    "order_id": order.id,
                    "symbol": order.symbol,
                    "reason": reason,
                },
            )
        self._next_order_expiry_utc = None

    def _resolve_next_anchor_close(
        self, after_utc: datetime, anchor: DailyCandleAnchor
    ) -> datetime:
        td = _trading_anchor_date_for_utc(after_utc, anchor)
        return resolve_anchor_utc_on_date(td + timedelta(days=1), anchor)

    def _recompute_next_order_expiry(self) -> None:
        earliest: datetime | None = None
        for pending in self._pending_by_symbol.values():
            for ord_ in pending:
                if ord_.expire_time is not None and (
                    earliest is None or ord_.expire_time < earliest
                ):
                    earliest = ord_.expire_time
        self._next_order_expiry_utc = earliest

    def _expire_pending_orders(self, event_time: datetime) -> None:
        changed = False
        for sym_pending in self._pending_by_symbol.values():
            for order in list(sym_pending):
                if order.expire_time is None or event_time < order.expire_time:
                    continue
                order.status = OrderStatus.EXPIRED
                order.cancelled_time = event_time
                order.cancel_reason = "expired"
                self._remove_pending(order)
                self._events.append(
                    time_utc=event_time,
                    event_type=EventType.ORDER_EXPIRED,
                    payload={
                        "order_id": order.id,
                        "symbol": order.symbol,
                        "time_in_force": order.time_in_force.value,
                        "expire_time": format_iso_utc(order.expire_time),
                    },
                )
                changed = True
        if changed or self._next_order_expiry_utc is not None:
            self._recompute_next_order_expiry()

    def _cancel_oco_siblings(
        self,
        *,
        oco_group_id: str,
        trigger_order_id: str,
        event_time: datetime,
        reason: str,
    ) -> None:
        member_ids = self._oco_groups.get(oco_group_id, ())
        expiry_touched = False
        for oid in member_ids:
            if oid == trigger_order_id:
                continue
            sib = self._orders.get(oid)
            if sib is None or sib.status != OrderStatus.PENDING:
                continue
            sib.status = OrderStatus.CANCELLED
            sib.cancelled_time = event_time
            sib.cancel_reason = reason
            if sib.expire_time is not None:
                expiry_touched = True
            self._remove_pending(sib)
            self._events.append(
                time_utc=event_time,
                event_type=EventType.ORDER_CANCELLED,
                payload={
                    "order_id": sib.id,
                    "symbol": sib.symbol,
                    "reason": reason,
                    "oco_group_id": oco_group_id,
                },
            )
            self._events.append(
                time_utc=event_time,
                event_type=EventType.ORDER_OCO_CANCELLED,
                payload={
                    "order_id": sib.id,
                    "symbol": sib.symbol,
                    "oco_group_id": oco_group_id,
                    "triggered_by_order_id": trigger_order_id,
                    "reason": reason,
                },
            )
        if expiry_touched:
            self._recompute_next_order_expiry()

    def _oco_path_distance_rank(
        self, order: Order, outcome: PendingTriggerOutcome, quotes: BarQuotes
    ) -> tuple[int, Decimal]:
        """Rank OCO fill precedence along OHLC bar trajectory (lower tuple triggers first)."""
        if outcome.gap_fill:
            return (0, ZERO)
        fill_px = outcome.fill_price or ZERO
        o_px = quotes.o_ask if order.side == OrderSide.BUY else quotes.o_bid
        first_extreme = quotes.l_bid if quotes.low_before_high else quotes.h_bid
        first_is_low = quotes.low_before_high
        reaches_on_first_leg = (
            (fill_px <= o_px and fill_px >= quotes.l_ask)
            if (first_is_low and order.side == OrderSide.BUY)
            else (
                (fill_px <= o_px and fill_px >= quotes.l_bid)
                if (first_is_low and order.side == OrderSide.SELL)
                else (
                    (fill_px >= o_px and fill_px <= quotes.h_ask)
                    if (not first_is_low and order.side == OrderSide.BUY)
                    else (fill_px >= o_px and fill_px <= quotes.h_bid)
                )
            )
        )
        leg = 1 if reaches_on_first_leg else 2
        if leg == 1:
            return (1, abs(fill_px - o_px))
        return (2, abs(fill_px - first_extreme))

    def _resolve_same_bar_oco_candidates(
        self,
        candidates: list[tuple[Order, PendingTriggerOutcome]],
        quotes: BarQuotes,
    ) -> tuple[Order, PendingTriggerOutcome]:
        """Choose single winning OCO order when 2+ siblings trigger on the same bar."""
        policy = self._config.intrabar_policy
        if policy == IntrabarPolicy.OHLC_PATH:
            win_ord, win_out = min(
                candidates, key=lambda item: self._oco_path_distance_rank(item[0], item[1], quotes)
            )
        else:
            def _close_pnl_score(item: tuple[Order, PendingTriggerOutcome]) -> Decimal:
                ord_, out = item
                assert out.fill_price is not None
                close_ref = quotes.c_bid if ord_.side == OrderSide.BUY else quotes.c_ask
                raw = (
                    close_ref - out.fill_price
                    if ord_.side == OrderSide.BUY
                    else out.fill_price - close_ref
                )
                return raw * ord_.volume

            if policy == IntrabarPolicy.PESSIMISTIC:
                win_ord, win_out = min(candidates, key=_close_pnl_score)
            else:
                win_ord, win_out = max(candidates, key=_close_pnl_score)

        return win_ord, PendingTriggerOutcome(
            triggered_stop_now=win_out.triggered_stop_now,
            filled=True,
            fill_price=win_out.fill_price,
            gap_fill=win_out.gap_fill,
            intrabar=win_out.intrabar,
            ambiguous=True,
            policy_used=policy,
            is_limit_fill=win_out.is_limit_fill,
        )

    def _evaluate_pending_orders_on_bar(
        self,
        *,
        spec: InstrumentSpec,
        quotes: BarQuotes,
        pending_list: list[Order],
        event_time: datetime,
    ) -> tuple[bool, dict[str, OrderType]]:
        """Evaluate pending orders FIFO, resolving any same-bar OCO sibling conflicts cleanly."""
        balance_changed = False
        intrabar_opened: dict[str, OrderType] = {}
        has_oco = any(ord_.oco_group_id is not None for ord_ in pending_list)

        if not has_oco:
            for order in list(pending_list):
                outcome = evaluate_pending_order(order, quotes, self._config.intrabar_policy)
                b_chg, opened_pos, was_gap = self._apply_pending_outcome(
                    order=order,
                    outcome=outcome,
                    spec=spec,
                    quotes=quotes,
                    event_time=event_time,
                )
                if b_chg:
                    balance_changed = True
                if opened_pos is not None and not was_gap:
                    intrabar_opened[opened_pos.id] = order.type
            return balance_changed, intrabar_opened

        # OCO-aware two-stage evaluation
        evaluated: list[tuple[Order, PendingTriggerOutcome]] = []
        oco_fills: dict[str, list[tuple[Order, PendingTriggerOutcome]]] = {}
        for order in list(pending_list):
            outcome = evaluate_pending_order(order, quotes, self._config.intrabar_policy)
            if outcome.triggered_stop_now and not order.stop_triggered:
                order.stop_triggered = True
                order.stop_triggered_time = event_time
                self._events.append(
                    time_utc=event_time,
                    event_type=EventType.ORDER_MODIFIED,
                    payload={
                        "order_id": order.id,
                        "symbol": order.symbol,
                        "reason": "stop_limit_triggered",
                        "stop_price": decimal_to_str(order.stop_price),
                        "limit_price": decimal_to_str(order.limit_price),
                    },
                )
            if outcome.ambiguous and not outcome.filled:
                order.ambiguous = True
                order.policy_used = outcome.policy_used
                self._ledger.ambiguous_fills += 1
            if outcome.filled and outcome.fill_price is not None:
                if order.oco_group_id is not None:
                    oco_fills.setdefault(order.oco_group_id, []).append((order, outcome))
                evaluated.append((order, outcome))

        oco_winner_by_group: dict[str, tuple[str, PendingTriggerOutcome]] = {}
        for gid, cands in oco_fills.items():
            if len(cands) >= 2:
                w_ord, w_out = self._resolve_same_bar_oco_candidates(cands, quotes)
                oco_winner_by_group[gid] = (w_ord.id, w_out)

        for order, outcome in evaluated:
            if order.status != OrderStatus.PENDING:
                continue
            if order.oco_group_id is not None and order.oco_group_id in oco_winner_by_group:
                win_id, win_out = oco_winner_by_group[order.oco_group_id]
                if order.id != win_id:
                    continue
                outcome = win_out
            b_chg, opened_pos, was_gap = self._apply_pending_outcome(
                order=order,
                outcome=outcome,
                spec=spec,
                quotes=quotes,
                event_time=event_time,
                stop_limit_already_logged=True,
            )
            if b_chg:
                balance_changed = True
            if opened_pos is not None and not was_gap:
                intrabar_opened[opened_pos.id] = order.type
        return balance_changed, intrabar_opened

    def _apply_pending_outcome(
        self,
        *,
        order: Order,
        outcome: PendingTriggerOutcome,
        spec: InstrumentSpec,
        quotes: BarQuotes,
        event_time: datetime,
        stop_limit_already_logged: bool = False,
    ) -> tuple[bool, Position | None, bool]:
        if not stop_limit_already_logged:
            if outcome.triggered_stop_now and not order.stop_triggered:
                order.stop_triggered = True
                order.stop_triggered_time = event_time
                self._events.append(
                    time_utc=event_time,
                    event_type=EventType.ORDER_MODIFIED,
                    payload={
                        "order_id": order.id,
                        "symbol": order.symbol,
                        "reason": "stop_limit_triggered",
                        "stop_price": decimal_to_str(order.stop_price),
                        "limit_price": decimal_to_str(order.limit_price),
                    },
                )
            if outcome.ambiguous and not outcome.filled:
                order.ambiguous = True
                order.policy_used = outcome.policy_used
                self._ledger.ambiguous_fills += 1

        if not outcome.filled or outcome.fill_price is None:
            return False, None, False

        balance_changed = False
        opened_pos, closed_or_reduced = self._execute_order_fill(
            order=order,
            spec=spec,
            exec_price=outcome.fill_price,
            exec_time=event_time,
            quotes=quotes,
            outcome=outcome,
        )
        if closed_or_reduced:
            balance_changed = True
        surviving_pos: Position | None = opened_pos
        if opened_pos is not None and (opened_pos.sl is not None or opened_pos.tp is not None):
            same_bar_exit = resolve_same_bar_entry_exit(
                side=opened_pos.side,
                entry_type=order.type,
                entry_price=outcome.fill_price,
                entry_gap_fill=outcome.gap_fill,
                sl=opened_pos.sl,
                tp=opened_pos.tp,
                q=quotes,
                policy=self._config.intrabar_policy,
            )
            if same_bar_exit.ambiguous:
                opened_pos.ambiguous = True
                opened_pos.policy_used = same_bar_exit.policy_used
                if not order.ambiguous:
                    self._ledger.ambiguous_fills += 1
            if same_bar_exit.closed and same_bar_exit.close_price is not None:
                assert same_bar_exit.close_reason is not None
                self._close_open_position(
                    pos=opened_pos,
                    spec=spec,
                    close_price=same_bar_exit.close_price,
                    close_volume=opened_pos.volume,
                    close_time=event_time,
                    quotes=quotes,
                    reason=same_bar_exit.close_reason,
                    gap_fill=same_bar_exit.gap_fill,
                    intrabar=same_bar_exit.intrabar,
                    ambiguous=same_bar_exit.ambiguous,
                    policy_used=same_bar_exit.policy_used,
                )
                balance_changed = True
                surviving_pos = None
        return balance_changed, surviving_pos, outcome.gap_fill

    def _compute_break_even_sl(
        self,
        *,
        pos: Position,
        spec: InstrumentSpec,
        offset: Decimal,
        offset_unit: DistanceUnit,
        account_for_costs: bool,
    ) -> tuple[Decimal, Decimal, Decimal]:
        offset_px = (
            distance_unit_to_price(
                amount=offset,
                unit=offset_unit,
                spec=spec,
                volume=pos.volume,
                converter=self._converter,
                account_currency=self._acct_ccy,
            )
            if offset > ZERO
            else ZERO
        )
        cost_px = ZERO
        if account_for_costs:
            close_comm_est = self._calc_close_commission(
                spec, pos.side, pos.volume, pos.open_price
            )
            net_cost_acct = max(ZERO_MONEY, pos.commission - pos.swap + close_comm_est)
            if net_cost_acct > ZERO_MONEY:
                cost_quote = (
                    self._converter.convert(net_cost_acct, self._acct_ccy, spec.quote_currency)
                    if spec.quote_currency != self._acct_ccy
                    else net_cost_acct
                )
                raw_px = cost_quote / (pos.volume * spec.contract_size)
                ticks = (raw_px / spec.price_quant).to_integral_value(rounding=ROUND_CEILING)
                cost_px = (ticks * spec.price_quant).quantize(spec.price_quant)

        if pos.side == OrderSide.BUY:
            target_sl = quantize_price(pos.open_price + offset_px + cost_px, spec)
        else:
            target_sl = quantize_price(pos.open_price - offset_px - cost_px, spec)
        return target_sl, offset_px, cost_px

    def _update_break_even_and_trailing(
        self,
        *,
        spec: InstrumentSpec,
        quotes: BarQuotes,
        open_list: list[Position],
        event_time: datetime,
        intrabar_opened: dict[str, OrderType],
    ) -> None:
        """Apply one-shot Break-Even & ratchet Trailing Stop after bar exits (no look-ahead)."""
        for pos in open_list:
            be_rule = pos.break_even
            ts_cfg = pos.trailing_stop
            if be_rule is None and ts_cfg is None:
                continue

            same_bar_new = pos.id in intrabar_opened
            if pos.side == OrderSide.BUY:
                fav_px = quotes.c_bid if same_bar_new else quotes.h_bid
                gain_px = max(ZERO, fav_px - pos.open_price)
            else:
                fav_px = quotes.c_ask if same_bar_new else quotes.l_ask
                gain_px = max(ZERO, pos.open_price - fav_px)

            # 1) Auto Break-Even (one-shot)
            if be_rule is not None and not pos.break_even_applied:
                trig_px = distance_unit_to_price(
                    amount=be_rule.trigger,
                    unit=be_rule.trigger_unit,
                    spec=spec,
                    volume=pos.volume,
                    converter=self._converter,
                    account_currency=self._acct_ccy,
                )
                if gain_px >= trig_px:
                    target_sl, offset_px, cost_px = self._compute_break_even_sl(
                        pos=pos,
                        spec=spec,
                        offset=be_rule.offset,
                        offset_unit=be_rule.offset_unit,
                        account_for_costs=be_rule.account_for_costs,
                    )
                    valid_side = (
                        target_sl < quotes.c_bid
                        if pos.side == OrderSide.BUY
                        else target_sl > quotes.c_ask
                    )
                    if valid_side:
                        tighter = (
                            pos.sl is None
                            or (pos.side == OrderSide.BUY and target_sl > pos.sl)
                            or (pos.side == OrderSide.SELL and target_sl < pos.sl)
                        )
                        if tighter:
                            pos.sl = target_sl
                            self._events.append(
                                time_utc=event_time,
                                event_type=EventType.BREAK_EVEN_SET,
                                payload={
                                    "position_id": pos.id,
                                    "symbol": pos.symbol,
                                    "sl": decimal_to_str(target_sl),
                                    "offset": decimal_to_str(offset_px),
                                    "cost_buffer_price": decimal_to_str(cost_px),
                                    "manual": False,
                                },
                            )
                        pos.break_even_applied = True

            # 2) Trailing Stop (ratchets strictly in favorable direction for next bar)
            if ts_cfg is not None:
                if not pos.trailing_activated:
                    if ts_cfg.activation is None:
                        pos.trailing_activated = True
                    else:
                        act_unit = (
                            ts_cfg.activation_unit
                            if ts_cfg.activation_unit is not None
                            else ts_cfg.unit
                        )
                        act_px = distance_unit_to_price(
                            amount=ts_cfg.activation,
                            unit=act_unit,
                            spec=spec,
                            volume=pos.volume,
                            converter=self._converter,
                            account_currency=self._acct_ccy,
                        )
                        if gain_px >= act_px:
                            pos.trailing_activated = True

                if pos.trailing_activated:
                    dist_px = distance_unit_to_price(
                        amount=ts_cfg.distance,
                        unit=ts_cfg.unit,
                        spec=spec,
                        volume=pos.volume,
                        converter=self._converter,
                        account_currency=self._acct_ccy,
                    )
                    step_px = (
                        distance_unit_to_price(
                            amount=ts_cfg.step,
                            unit=ts_cfg.unit,
                            spec=spec,
                            volume=pos.volume,
                            converter=self._converter,
                            account_currency=self._acct_ccy,
                        )
                        if ts_cfg.step > ZERO
                        else ZERO
                    )
                    if pos.side == OrderSide.BUY:
                        candidate = quantize_price(fav_px - dist_px, spec)
                        should_move = (
                            candidate > ZERO
                            and (
                                pos.sl is None
                                or (
                                    candidate > pos.sl
                                    and (step_px == ZERO or (candidate - pos.sl) >= step_px)
                                )
                            )
                        )
                    else:
                        candidate = quantize_price(fav_px + dist_px, spec)
                        should_move = (
                            candidate > ZERO
                            and (
                                pos.sl is None
                                or (
                                    candidate < pos.sl
                                    and (step_px == ZERO or (pos.sl - candidate) >= step_px)
                                )
                            )
                        )
                    if should_move:
                        prev_sl = pos.sl
                        pos.sl = candidate
                        self._events.append(
                            time_utc=event_time,
                            event_type=EventType.TRAILING_STOP_MOVED,
                            payload={
                                "position_id": pos.id,
                                "symbol": pos.symbol,
                                "sl": decimal_to_str(candidate),
                                "previous_sl": decimal_to_str(prev_sl),
                                "reference_price": decimal_to_str(fav_px),
                            },
                        )
        self._sync_slot_triggers(self._sym_slots[spec.symbol])

    def _check_order_risk_limits(
        self, *, symbol: str, side: OrderSide, volume: Decimal
    ) -> tuple[EngineErrorCode, str] | None:
        if self._risk is None:
            return None
        risk = self._risk
        if risk.max_lot_per_order is not None and volume > risk.max_lot_per_order:
            return (
                EngineErrorCode.RISK_RULE_REJECTED,
                f"Order volume {volume} exceeds max_lot_per_order {risk.max_lot_per_order}.",
            )

        existing = (
            self._find_netting_position(symbol)
            if self._config.mode == AccountMode.NETTING
            else None
        )
        is_netting_reduce_or_close = (
            existing is not None and existing.side != side and volume <= existing.volume
        )
        if is_netting_reduce_or_close:
            return None

        # Determine incremental positions & total lots after execution
        if risk.max_open_positions is not None:
            adds_new_position = (
                self._config.mode == AccountMode.HEDGING or existing is None
            )
            if adds_new_position and len(self._open_positions) >= risk.max_open_positions:
                return (
                    EngineErrorCode.RISK_RULE_REJECTED,
                    f"Open position count {len(self._open_positions)} reached max_open_positions "
                    f"{risk.max_open_positions}.",
                )

        if risk.max_total_lots is not None:
            current_lots = sum((p.volume for p in self._open_positions), ZERO)
            if existing is not None and existing.side != side:
                projected_lots = current_lots - existing.volume + (volume - existing.volume)
            else:
                projected_lots = current_lots + volume
            if projected_lots > risk.max_total_lots:
                return (
                    EngineErrorCode.RISK_RULE_REJECTED,
                    f"Projected total lots {projected_lots} exceeds max_total_lots "
                    f"{risk.max_total_lots}.",
                )
        return None

    def _advance_risk_day(self, event_time: datetime) -> None:
        td = _trading_anchor_date_for_utc(event_time, self._risk_day_anchor)
        next_open = resolve_anchor_utc_on_date(td + timedelta(days=1), self._risk_day_anchor)
        if self._risk_day_date != td:
            self._risk_day_date = td
            self._risk_day_next_utc = next_open
            self._risk_day_start_balance = self._ledger.balance
            self._risk_day_start_equity = self._ledger.equity

    def _record_trading_day(self, at_utc: datetime) -> None:
        td = _trading_anchor_date_for_utc(at_utc, self._risk_day_anchor)
        self._trading_days_done.add(td)

    def _record_daily_pnl_delta(self, at_utc: datetime, delta: Decimal) -> None:
        if delta == ZERO_MONEY:
            return
        td = _trading_anchor_date_for_utc(at_utc, self._risk_day_anchor)
        prev = self._daily_realized_pnl.get(td, self._ledger._zero_money)
        self._daily_realized_pnl[td] = prev + delta

    def _compute_daily_loss_metric(self, basis: DailyLossBasis) -> Decimal:
        if basis == DailyLossBasis.BALANCE:
            return max(ZERO_MONEY, self._risk_day_start_balance - self._ledger.balance)
        if basis == DailyLossBasis.EQUITY:
            return max(ZERO_MONEY, self._risk_day_start_equity - self._ledger.equity)
        if self._risk_day_start_equity <= ZERO:
            return ZERO
        loss = max(ZERO_MONEY, self._risk_day_start_equity - self._ledger.equity)
        return (loss / self._risk_day_start_equity) * Decimal("100")

    def _close_positions_at_stage(
        self,
        *,
        event_time: datetime,
        reason: CloseReason,
        sym: str | None = None,
        spec: InstrumentSpec | None = None,
        quotes: BarQuotes | None = None,
        stage_name: str = "close",
        bid_px: Decimal = ZERO,
        ask_px: Decimal = ZERO,
    ) -> bool:
        changed = False
        for victim in list(self._open_positions):
            if sym is not None and victim.symbol == sym and spec is not None and quotes is not None:
                v_spec = spec
                v_quotes = quotes
                raw_px = bid_px if victim.side == OrderSide.BUY else ask_px
            else:
                v_spec = self._specs[victim.symbol]
                v_q = self._get_quotes(victim.symbol)
                assert v_q is not None
                v_quotes = v_q
                raw_px = v_quotes.c_bid if victim.side == OrderSide.BUY else v_quotes.c_ask
            self._close_open_position(
                pos=victim,
                spec=v_spec,
                close_price=raw_px,
                close_volume=victim.volume,
                close_time=event_time,
                quotes=v_quotes,
                reason=reason,
                gap_fill=(stage_name == "open"),
                intrabar=(stage_name in ("low", "high")),
                ambiguous=False,
                policy_used=None,
            )
            changed = True
        self._ledger.recompute_totals(self._open_positions, at_utc=event_time)
        return changed

    def _lock_account_from_risk(
        self,
        *,
        rule_name: str,
        reason: str,
        event_time: datetime,
        sym: str | None = None,
        spec: InstrumentSpec | None = None,
        quotes: BarQuotes | None = None,
        stage_name: str = "close",
        bid_px: Decimal = ZERO,
        ask_px: Decimal = ZERO,
    ) -> bool:
        assert self._risk is not None
        closed_any = False
        if self._risk.breach_response == BreachResponse.CLOSE_ALL_AND_LOCK:
            closed_any = self._close_positions_at_stage(
                event_time=event_time,
                reason=CloseReason.RISK_RULE,
                sym=sym,
                spec=spec,
                quotes=quotes,
                stage_name=stage_name,
                bid_px=bid_px,
                ask_px=ask_px,
            )
            self._cancel_all_pending(event_time, reason="risk_rule")
        self._ledger.risk_locked = True
        self._ledger.risk_lock_reason = reason
        self._events.append(
            time_utc=event_time,
            event_type=EventType.RISK_RULE_TRIGGERED,
            payload={
                "rule": rule_name,
                "reason": reason,
                "breach_response": self._risk.breach_response.value,
                "equity": decimal_to_str(self._ledger.equity),
                "balance": decimal_to_str(self._ledger.balance),
                "stage": stage_name,
            },
        )
        self._events.append(
            time_utc=event_time,
            event_type=EventType.ACCOUNT_LOCKED,
            payload={"reason": reason, "source": "risk_rule"},
        )
        return closed_any

    def _evaluate_risk_rules_at_current_ledger(
        self,
        *,
        event_time: datetime,
        sym: str | None = None,
        spec: InstrumentSpec | None = None,
        quotes: BarQuotes | None = None,
        stage_name: str = "close",
        bid_px: Decimal = ZERO,
        ask_px: Decimal = ZERO,
    ) -> bool:
        if self._risk is None or self._ledger.risk_locked:
            return False
        risk = self._risk
        if risk.max_daily_loss is not None:
            daily_metric = self._compute_daily_loss_metric(risk.daily_loss_basis)
            if daily_metric >= risk.max_daily_loss:
                return self._lock_account_from_risk(
                    rule_name="max_daily_loss",
                    reason=(
                        f"Daily loss limit breached ({daily_metric} >= {risk.max_daily_loss} "
                        f"on {risk.daily_loss_basis.value})."
                    ),
                    event_time=event_time,
                    sym=sym,
                    spec=spec,
                    quotes=quotes,
                    stage_name=stage_name,
                    bid_px=bid_px,
                    ask_px=ask_px,
                )

        if risk.max_total_drawdown is not None:
            dd_base = (
                self._config.quantize_money(self._config.starting_balance)
                if risk.drawdown_mode == DrawdownMode.STATIC
                else self._high_water_mark_equity
            )
            dd_amount = max(ZERO_MONEY, dd_base - self._ledger.equity)
            dd_metric = (
                ((dd_amount / dd_base) * Decimal("100") if dd_base > ZERO else ZERO)
                if risk.total_drawdown_is_percent
                else dd_amount
            )
            if dd_metric >= risk.max_total_drawdown:
                return self._lock_account_from_risk(
                    rule_name="max_total_drawdown",
                    reason=(
                        f"Max total drawdown ({risk.drawdown_mode.value}) breached "
                        f"({dd_metric} >= {risk.max_total_drawdown})."
                    ),
                    event_time=event_time,
                    sym=sym,
                    spec=spec,
                    quotes=quotes,
                    stage_name=stage_name,
                    bid_px=bid_px,
                    ask_px=ask_px,
                )
        return False

    def _end_challenge(
        self,
        *,
        status: ChallengeStatus,
        reason: str,
        event_time: datetime,
        sym: str | None = None,
        spec: InstrumentSpec | None = None,
        quotes: BarQuotes | None = None,
        stage_name: str = "close",
        bid_px: Decimal = ZERO,
        ask_px: Decimal = ZERO,
    ) -> bool:
        assert self._challenge is not None
        closed_any = False
        if self._challenge.breach_position_action == ChallengeLockAction.CLOSE_ALL:
            closed_any = self._close_positions_at_stage(
                event_time=event_time,
                reason=CloseReason.CHALLENGE,
                sym=sym,
                spec=spec,
                quotes=quotes,
                stage_name=stage_name,
                bid_px=bid_px,
                ask_px=ask_px,
            )
            self._cancel_all_pending(event_time, reason="challenge_ended")
        self._ledger.challenge_status = status
        self._ledger.challenge_reason = reason
        self._ledger.risk_locked = True
        self._ledger.risk_lock_reason = reason

        evt_type = (
            EventType.CHALLENGE_PASSED
            if status == ChallengeStatus.PASSED
            else EventType.CHALLENGE_FAILED
        )
        self._events.append(
            time_utc=event_time,
            event_type=evt_type,
            payload={
                "status": status.value,
                "reason": reason,
                "equity": decimal_to_str(self._ledger.equity),
                "balance": decimal_to_str(self._ledger.balance),
                "trading_days": len(self._trading_days_done),
                "stage": stage_name,
            },
        )
        self._events.append(
            time_utc=event_time,
            event_type=EventType.ACCOUNT_LOCKED,
            payload={"reason": reason, "source": f"challenge_{status.value}"},
        )
        return closed_any

    def _evaluate_challenge_state(
        self,
        *,
        event_time: datetime,
        sym: str | None = None,
        spec: InstrumentSpec | None = None,
        quotes: BarQuotes | None = None,
        stage_name: str = "close",
        bid_px: Decimal = ZERO,
        ask_px: Decimal = ZERO,
    ) -> bool:
        if self._challenge is None or self._ledger.challenge_status != ChallengeStatus.ACTIVE:
            return False
        ch = self._challenge
        start_bal = self._config.quantize_money(self._config.starting_balance)

        # 1) Check Fail conditions first (daily loss & total loss)
        if ch.max_daily_loss is not None:
            daily_metric = self._compute_daily_loss_metric(ch.daily_loss_basis)
            if daily_metric >= ch.max_daily_loss:
                return self._end_challenge(
                    status=ChallengeStatus.FAILED,
                    reason=(
                        f"Challenge max_daily_loss breached "
                        f"({daily_metric} >= {ch.max_daily_loss})."
                    ),
                    event_time=event_time,
                    sym=sym,
                    spec=spec,
                    quotes=quotes,
                    stage_name=stage_name,
                    bid_px=bid_px,
                    ask_px=ask_px,
                )

        if ch.max_total_loss is not None:
            total_loss = max(ZERO_MONEY, start_bal - self._ledger.equity)
            loss_metric = (
                ((total_loss / start_bal) * Decimal("100") if start_bal > ZERO else ZERO)
                if ch.total_loss_is_percent
                else total_loss
            )
            if loss_metric >= ch.max_total_loss:
                return self._end_challenge(
                    status=ChallengeStatus.FAILED,
                    reason=(
                        f"Challenge max_total_loss breached ({loss_metric} >= {ch.max_total_loss})."
                    ),
                    event_time=event_time,
                    sym=sym,
                    spec=spec,
                    quotes=quotes,
                    stage_name=stage_name,
                    bid_px=bid_px,
                    ask_px=ask_px,
                )

        # 2) Check Pass conditions
        if ch.profit_target is not None:
            gain = self._ledger.equity - start_bal
            gain_metric = (
                ((gain / start_bal) * Decimal("100") if start_bal > ZERO else ZERO)
                if ch.profit_target_is_percent
                else gain
            )
            profit_ok = gain_metric >= ch.profit_target
        elif ch.time_limit_days is not None and self._challenge_start_utc is not None:
            deadline = self._challenge_start_utc + timedelta(days=ch.time_limit_days)
            profit_ok = event_time >= deadline
        else:
            profit_ok = False

        days_ok = len(self._trading_days_done) >= ch.min_trading_days
        if profit_ok and days_ok:
            hook_ok = True
            if ch.consistency_hook is not None:
                hook_ok = ch.consistency_hook.check_passed(
                    state=self._ledger.snapshot(),
                    closed_positions=self.get_closed_positions(),
                    daily_pnls=dict(self._daily_realized_pnl),
                )
            if hook_ok:
                return self._end_challenge(
                    status=ChallengeStatus.PASSED,
                    reason="Challenge target and criteria satisfied.",
                    event_time=event_time,
                    sym=sym,
                    spec=spec,
                    quotes=quotes,
                    stage_name=stage_name,
                    bid_px=bid_px,
                    ask_px=ask_px,
                )

        # 3) Check Time Limit expiration
        if ch.time_limit_days is not None and self._challenge_start_utc is not None:
            deadline = self._challenge_start_utc + timedelta(days=ch.time_limit_days)
            if event_time >= deadline:
                return self._end_challenge(
                    status=ChallengeStatus.FAILED,
                    reason=f"Challenge time_limit_days ({ch.time_limit_days}d) expired.",
                    event_time=event_time,
                    sym=sym,
                    spec=spec,
                    quotes=quotes,
                    stage_name=stage_name,
                    bid_px=bid_px,
                    ask_px=ask_px,
                )
        return False

    def _evaluate_risk_and_challenge_instant(self, *, event_time: datetime) -> None:
        if event_time >= (self._risk_day_next_utc or _EPOCH_UTC):
            self._advance_risk_day(event_time)
        if self._ledger.equity > self._high_water_mark_equity:
            self._high_water_mark_equity = self._ledger.equity
        self._evaluate_risk_rules_at_current_ledger(event_time=event_time)
        self._evaluate_challenge_state(event_time=event_time)

    def _evaluate_margin_and_risk_on_bar(
        self,
        *,
        sym: str,
        spec: InstrumentSpec,
        quotes: BarQuotes,
        open_list: list[Position],
        event_time: datetime,
        intrabar_opened: dict[str, OrderType],
    ) -> bool:
        """Evaluate Margin Call, Stop-Out, Risk Rules, and Challenge Status across bar stages."""
        balance_changed = False
        any_stop_out = False

        if self._ledger.equity > self._high_water_mark_equity:
            self._high_water_mark_equity = self._ledger.equity

        if not self._open_positions:
            self._sync_margin_call_recovery()
            if self._evaluate_risk_rules_at_current_ledger(event_time=event_time):
                balance_changed = True
            if self._evaluate_challenge_state(event_time=event_time):
                balance_changed = True
            return balance_changed

        if not open_list:
            stages: list[tuple[str, Decimal, Decimal]] = [("close", ZERO, ZERO)]
        else:
            has_pre_existing = any(pos.id not in intrabar_opened for pos in open_list)
            policy = self._config.intrabar_policy
            if policy == IntrabarPolicy.OHLC_PATH:
                mid_stages = (
                    [("low", quotes.l_bid, quotes.l_ask), ("high", quotes.h_bid, quotes.h_ask)]
                    if quotes.low_before_high
                    else [
                        ("high", quotes.h_bid, quotes.h_ask),
                        ("low", quotes.l_bid, quotes.l_ask),
                    ]
                )
            else:
                flt_low = self._stage_sum_floating_sym(spec, open_list, quotes.l_bid, quotes.l_ask)
                flt_high = self._stage_sum_floating_sym(spec, open_list, quotes.h_bid, quotes.h_ask)
                first_low = (
                    flt_low <= flt_high
                    if policy == IntrabarPolicy.PESSIMISTIC
                    else flt_low >= flt_high
                )
                mid_stages = (
                    [("low", quotes.l_bid, quotes.l_ask), ("high", quotes.h_bid, quotes.h_ask)]
                    if first_low
                    else [
                        ("high", quotes.h_bid, quotes.h_ask),
                        ("low", quotes.l_bid, quotes.l_ask),
                    ]
                )
            stages = []
            if has_pre_existing:
                stages.append(("open", quotes.o_bid, quotes.o_ask))
            stages.extend(mid_stages)
            stages.append(("close", quotes.c_bid, quotes.c_ask))

        for stage_name, bid_px, ask_px in stages:
            if open_list:
                for pos in open_list:
                    if not self._position_eligible_at_stage(
                        pos=pos,
                        stage_name=stage_name,
                        quotes=quotes,
                        intrabar_opened=intrabar_opened,
                    ):
                        continue
                    mark_px = bid_px if pos.side == OrderSide.BUY else ask_px
                    self._mark_position_price(spec, pos, mark_px)
            self._ledger.recompute_totals(self._open_positions, at_utc=event_time)

            if self._ledger.equity > self._high_water_mark_equity:
                self._high_water_mark_equity = self._ledger.equity

            self._check_margin_call_at_current_ledger(
                sym=sym, stage=stage_name, event_time=event_time
            )

            while (
                self._stop_out_enabled
                and self._stop_out is not None
                and self._open_positions
                and self._ledger.used_margin > ZERO
                and self._ledger.margin_level is not None
                and self._ledger.margin_level <= self._stop_out.level
            ):
                victim = self._select_stop_out_victim()
                trig_level = self._ledger.margin_level
                trig_equity = self._ledger.equity
                trig_margin = self._ledger.used_margin
                if victim.symbol == sym:
                    v_spec = spec
                    v_quotes = quotes
                    raw_close_px = bid_px if victim.side == OrderSide.BUY else ask_px
                else:
                    v_spec = self._specs[victim.symbol]
                    v_quotes_opt = self._get_quotes(victim.symbol)
                    assert v_quotes_opt is not None
                    v_quotes = v_quotes_opt
                    raw_close_px = (
                        v_quotes.c_bid if victim.side == OrderSide.BUY else v_quotes.c_ask
                    )

                self._events.append(
                    time_utc=event_time,
                    event_type=EventType.STOP_OUT,
                    payload={
                        "position_id": victim.id,
                        "symbol": victim.symbol,
                        "stage": stage_name,
                        "margin_level": decimal_to_str(trig_level),
                        "threshold": decimal_to_str(self._stop_out.level),
                        "equity": decimal_to_str(trig_equity),
                        "used_margin": decimal_to_str(trig_margin),
                        "close_price": decimal_to_str(raw_close_px),
                    },
                )
                self._close_open_position(
                    pos=victim,
                    spec=v_spec,
                    close_price=raw_close_px,
                    close_volume=victim.volume,
                    close_time=event_time,
                    quotes=v_quotes,
                    reason=CloseReason.STOP_OUT,
                    gap_fill=(stage_name == "open"),
                    intrabar=(stage_name in ("low", "high")),
                    ambiguous=False,
                    policy_used=None,
                )
                any_stop_out = True
                balance_changed = True
                self._ledger.recompute_totals(self._open_positions, at_utc=event_time)

            if self._evaluate_risk_rules_at_current_ledger(
                event_time=event_time,
                sym=sym,
                spec=spec,
                quotes=quotes,
                stage_name=stage_name,
                bid_px=bid_px,
                ask_px=ask_px,
            ):
                balance_changed = True
            if self._evaluate_challenge_state(
                event_time=event_time,
                sym=sym,
                spec=spec,
                quotes=quotes,
                stage_name=stage_name,
                bid_px=bid_px,
                ask_px=ask_px,
            ):
                balance_changed = True

        if any_stop_out and self._stop_out is not None and self._stop_out.cancel_pending_orders:
            self._cancel_all_pending(event_time, reason="stop_out")

        self._sync_margin_call_recovery()
        return balance_changed

    def delete_closed_position(
        self, position_id: str
    ) -> tuple[Position, int, tuple[datetime, ...], dict[date, Decimal], int]:
        """Remove a closed position from history and reconcile ledger, events & equity curve.

        Preserves `_next_position_seq` and all remaining position IDs identically.
        Returns `(deleted_pos_clone, deleted_index, removed_event_times, daily_deltas,
        ambiguous_delta)`.
        """
        norm_id = position_id.strip()
        pos = self._positions.get(norm_id)
        if pos is None:
            raise EngineError(
                EngineErrorCode.POSITION_NOT_FOUND,
                f"Position {position_id!r} not found.",
            )
        if pos.status != PositionStatus.CLOSED:
            raise EngineError(
                EngineErrorCode.POSITION_NOT_CLOSED,
                f"Position {position_id!r} is still open; close it before deleting.",
            )

        deleted_pos = pos.clone()
        close_t = pos.close_time or pos.open_time
        q = self._config.quantize_money
        balance_delta = q(pos.realized_pnl + pos.swap - pos.commission)

        kept_events: list[EngineEvent] = []
        removed_event_times: list[datetime] = []
        daily_deltas: dict[date, Decimal] = {}
        event_ambiguous_count = 0

        for ev in self._events._events:
            ev_pid = ev.payload.get("position_id") if isinstance(ev.payload, dict) else None
            if ev_pid != norm_id:
                kept_events.append(ev)
                continue
            removed_event_times.append(ev.time_utc)
            if ev.type == EventType.BALANCE_CHANGED:
                raw_delta = ev.payload.get("delta")
                if raw_delta is not None:
                    td = _trading_anchor_date_for_utc(ev.time_utc, self._risk_day_anchor)
                    daily_deltas[td] = q(daily_deltas.get(td, ZERO_MONEY) + Decimal(str(raw_delta)))
            elif ev.type == EventType.COMMISSION_CHARGED:
                raw_amt = ev.payload.get("amount")
                if raw_amt is not None:
                    td = _trading_anchor_date_for_utc(ev.time_utc, self._risk_day_anchor)
                    daily_deltas[td] = q(daily_deltas.get(td, ZERO_MONEY) - Decimal(str(raw_amt)))
            elif ev.type in (
                EventType.POSITION_OPENED,
                EventType.POSITION_CLOSED,
                EventType.POSITION_PARTIALLY_CLOSED,
            ) and bool(ev.payload.get("ambiguous", False)):
                event_ambiguous_count += 1

        ambiguous_delta = (
            event_ambiguous_count
            if event_ambiguous_count > 0
            else (1 if pos.ambiguous else 0)
        )

        self._events._events = kept_events

        deleted_idx = self._position_index_by_id.pop(norm_id)
        self._positions.pop(norm_id, None)
        del self._position_history[deleted_idx]
        for idx in range(deleted_idx, len(self._position_history)):
            self._position_index_by_id[self._position_history[idx].id] = idx

        ldg = self._ledger
        ldg.balance = q(ldg.balance - balance_delta)
        ldg.realized_pnl = q(ldg.realized_pnl - pos.realized_pnl)
        ldg.gross_realized_pnl = q(ldg.gross_realized_pnl - pos.gross_realized_pnl)
        ldg.net_realized_pnl = q(ldg.net_realized_pnl - pos.net_realized_pnl)
        ldg.commission_total = q(ldg.commission_total - pos.commission)
        ldg.swap_total = q(ldg.swap_total - pos.swap)
        ldg.spread_cost_total = q(ldg.spread_cost_total - pos.spread_cost)
        ldg.slippage_cost_total = q(ldg.slippage_cost_total - pos.slippage_cost)
        ldg.closed_spread_cost_total = q(ldg.closed_spread_cost_total - pos.closed_spread_cost)
        ldg.closed_slippage_cost_total = q(
            ldg.closed_slippage_cost_total - pos.closed_slippage_cost
        )
        ldg.ambiguous_fills = max(0, ldg.ambiguous_fills - ambiguous_delta)
        ldg.recompute_totals(self._open_positions, at_utc=ldg.updated_at_utc)
        ldg._sync_derived()
        self._sync_margin_call_recovery()

        eq_points = self._equity._points
        for idx, pt in enumerate(eq_points):
            if pt.time_utc >= close_t:
                eq_points[idx] = EquityPoint(
                    time_utc=pt.time_utc,
                    balance=q(pt.balance - balance_delta),
                    equity=q(pt.equity - balance_delta),
                    floating_pnl=pt.floating_pnl,
                    used_margin=pt.used_margin,
                )

        if self._daily_realized_pnl:
            for d, amt in daily_deltas.items():
                if d in self._daily_realized_pnl:
                    next_val = q(self._daily_realized_pnl[d] - amt)
                    if next_val == ZERO_MONEY:
                        del self._daily_realized_pnl[d]
                    else:
                        self._daily_realized_pnl[d] = next_val

        self._high_water_mark_equity = max(
            [q(self._config.starting_balance), ldg.equity, *(pt.equity for pt in eq_points)]
        )
        return (
            deleted_pos,
            deleted_idx,
            tuple(removed_event_times),
            daily_deltas,
            ambiguous_delta,
        )
