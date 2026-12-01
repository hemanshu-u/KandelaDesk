"""Phase 4A headless deterministic TradingEngineCore implementation."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.candles.alignment import _trading_anchor_date_for_utc, resolve_anchor_utc_on_date
from app.core.anchors import DailyCandleAnchor, parse_daily_candle_anchor
from app.core.timeframes import ensure_utc, format_iso_utc, parse_iso_utc
from app.engine.account import AccountLedger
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
    ZERO,
    ZERO_MONEY,
    AccountConfig,
    AccountMode,
    AccountState,
    ActionResult,
    CloseReason,
    DecimalLike,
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
    quantize_price,
    spread_model_from_dict,
)
from app.instruments.models import Instrument
from app.providers.models import Bar

_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)


@dataclass(slots=True)
class _SymbolSlot:
    """Fast per-symbol execution state sharing list identity with history indices."""

    spec: InstrumentSpec
    margin_model: MarginModel
    open_list: list[Position]
    pending_list: list[Order]
    is_std_same_ccy: bool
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

        init_time = config.initial_time_utc if config.initial_time_utc is not None else _EPOCH_UTC
        self._current_time_utc: datetime = init_time
        self._ledger = AccountLedger(config=config, initial_time_utc=init_time)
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
        self._pending_by_symbol: dict[str, list[Order]] = {}

        self._positions: dict[str, Position] = {}
        self._position_history: list[Position] = []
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
    # Bar Progression
    # ------------------------------------------------------------------
    def process_bars(self, bars: Iterable[EngineBar]) -> AccountState:
        """Process a sequence of normalized EngineBars and return final AccountState."""
        for bar in bars:
            self.process_bar(bar)
        return self._ledger.snapshot()

    def process_bar(self, bar: EngineBar | Bar, *, symbol: str | None = None) -> AccountState:
        """Advance simulation by one OHLC bar for its symbol."""
        if isinstance(bar, EngineBar):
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

        spec = slot.spec
        open_list = slot.open_list
        pending_list = slot.pending_list

        swap_ready_skip = not self._swap_enabled or (
            self._swap_next_rollover_utc is not None and event_time < self._swap_next_rollover_utc
        )

        # Hot idle path: no open positions globally and no pending orders on this symbol.
        if not open_list and not pending_list and not self._open_positions:
            self._ledger.updated_at_utc = event_time
            next_eq = self._equity.next_sample_time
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
            and all(pos.sl is None and pos.tp is None for pos in open_list)
        ):
            close_px = engine_bar.close.quantize(spec.price_quant, rounding=ROUND_HALF_UP)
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
                        m_quant, rounding=ROUND_HALF_UP
                    )
                    if update_margin:
                        pos.margin = ((vol * c_size * close_px) / lev_dec).quantize(
                            m_quant, rounding=ROUND_HALF_UP
                        )
            else:
                for pos in open_list:
                    self._mark_position_price(spec, pos, close_px)
            self._ledger.recompute_totals(self._open_positions, at_utc=event_time)
            next_eq = self._equity.next_sample_time
            if next_eq is None or event_time >= next_eq:
                self._record_snapshot_point(event_time, force=False, emit_event=True)
            return self._ledger.snapshot()

        if (
            not open_list
            and not pending_list
            and swap_ready_skip
            and not self._margin_safety_enabled
        ):
            # Positions open on other symbols, none on sym, no swap/margin checks needed.
            self._ledger.updated_at_utc = event_time
            next_eq = self._equity.next_sample_time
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

        # Step 2: Evaluate pending orders on this symbol in FIFO creation order.
        intrabar_opened: dict[str, OrderType] = {}
        if pending_list:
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
                    # Ambiguous stop-limit pullback stayed pending under current policy.
                    order.ambiguous = True
                    order.policy_used = outcome.policy_used
                    self._ledger.ambiguous_fills += 1

                if outcome.filled and outcome.fill_price is not None:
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
                    if opened_pos is not None:
                        if not outcome.gap_fill:
                            intrabar_opened[opened_pos.id] = order.type
                        if opened_pos.sl is not None or opened_pos.tp is not None:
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

        # Step 4: Evaluate worst-case intrabar Margin Call & Stop-Out safety checks.
        if self._margin_safety_enabled and self._evaluate_margin_safety_on_bar(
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
        tag: str = "",
        comment: str = "",
    ) -> Order:
        """Validate and place a market or pending order at current simulation time."""
        norm_symbol = symbol.strip()
        parsed_side = OrderSide(side)
        parsed_type = OrderType(order_type)
        spec = self._specs.get(norm_symbol)
        quotes = self._get_quotes(norm_symbol)
        cur_bid = quotes.c_bid if quotes is not None else None
        cur_ask = quotes.c_ask if quotes is not None else None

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
        now = self._current_time_utc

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
            )
            self._orders[order_id] = rejected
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
        )
        self._orders[order_id] = order
        self._order_history.append(order)
        self._events.append(
            time_utc=now,
            event_type=EventType.ORDER_PLACED,
            payload={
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
            },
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
            if closed_or_reduced:
                self._record_snapshot_point(now, force=True, emit_event=True)
            return order.clone()

        self._pending_by_symbol.setdefault(norm_symbol, []).append(order)
        return order.clone()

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

        new_price = order.price
        if price is not None:
            parsed, err = parse_and_quantize_optional_price(price, field_name="price", spec=spec)
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_price = parsed

        new_stop = order.stop_price
        if stop_price is not None:
            parsed, err = parse_and_quantize_optional_price(
                stop_price, field_name="stop_price", spec=spec
            )
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_stop = parsed

        new_limit = order.limit_price
        if limit_price is not None:
            parsed, err = parse_and_quantize_optional_price(
                limit_price, field_name="limit_price", spec=spec
            )
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_limit = parsed

        new_sl: Decimal | None = None if clear_sl else order.sl
        if sl is not None and not clear_sl:
            parsed, err = parse_and_quantize_optional_price(sl, field_name="sl", spec=spec)
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_sl = parsed

        new_tp: Decimal | None = None if clear_tp else order.tp
        if tp is not None and not clear_tp:
            parsed, err = parse_and_quantize_optional_price(tp, field_name="tp", spec=spec)
            if err is not None:
                return ActionResult(ok=False, error_code=err[0], error_message=err[1])
            new_tp = parsed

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
        """Cancel a resting pending order."""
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
        return ActionResult(ok=True, order_id=order.id)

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
    ) -> ActionResult:
        """Modify SL and/or TP on an open position relative to current market price."""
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
        self._sync_margin_call_recovery()
        self._record_snapshot_point(now, force=True, emit_event=True)
        return ActionResult(ok=True, position_ids=(pos.id,), realized_pnl=realized)

    def close_all(
        self,
        *,
        symbol: str | None = None,
        reason: CloseReason = CloseReason.MANUAL,
    ) -> ActionResult:
        """Close all open positions (optionally for one symbol) at current market prices."""
        targets = (
            list(self._open_by_symbol.get(symbol, ()))
            if symbol is not None
            else list(self._open_positions)
        )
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
                "daily_anchor": (
                    {"tz": self._config.daily_anchor.tz, "time": self._config.daily_anchor.time}
                    if self._config.daily_anchor is not None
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
            daily_anchor=(
                parse_daily_candle_anchor(cfg_data["daily_anchor"])
                if cfg_data.get("daily_anchor") is not None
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
        for pending in engine._pending_by_symbol.values():
            pending.clear()
        for raw_ord in payload.get("orders", []):
            ord_ = Order.from_dict(raw_ord)
            engine._orders[ord_.id] = ord_
            engine._order_history.append(ord_)
            if ord_.status == OrderStatus.PENDING:
                engine._pending_by_symbol.setdefault(ord_.symbol, []).append(ord_)

        engine._positions.clear()
        engine._position_history.clear()
        engine._open_positions.clear()
        for open_lst in engine._open_by_symbol.values():
            open_lst.clear()
        for raw_pos in payload.get("positions", []):
            pos = Position.from_dict(raw_pos)
            engine._positions[pos.id] = pos
            engine._position_history.append(pos)
            if pos.status == PositionStatus.OPEN:
                engine._open_positions.append(pos)
                engine._open_by_symbol.setdefault(pos.symbol, []).append(pos)

        engine._events = EventLog.from_dict(payload["event_log"])
        engine._equity = EquityRecorder.from_dict(payload["equity_curve"])
        return engine

    # ------------------------------------------------------------------
    # Internal Execution & Accounting Helpers
    # ------------------------------------------------------------------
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

    def _check_order_margin(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        exec_price: Decimal,
        quotes: BarQuotes,
    ) -> tuple[EngineErrorCode, str] | None:
        if self._config.mode == AccountMode.NETTING:
            existing = self._find_netting_position(spec.symbol)
            if existing is not None and existing.side != side:
                if volume <= existing.volume:
                    return None
                residual_vol = volume - existing.volume
                residual_margin = self._calc_margin(spec, side, residual_vol, exec_price)
                raw_close = calculate_raw_pnl_quote(
                    side=existing.side,
                    open_price=existing.open_price,
                    exit_price=exec_price,
                    volume=existing.volume,
                    contract_size=spec.contract_size,
                )
                proj_realized = self._convert_quote_money(raw_close, spec.quote_currency)
                close_comm = self._calc_close_commission(
                    spec, existing.side, existing.volume, exec_price
                )
                open_comm = self._calc_open_commission(spec, side, residual_vol, exec_price)
                other_float = self._ledger.floating_pnl - existing.floating_pnl
                other_margin = self._ledger.used_margin - existing.margin
                proj_free = (
                    self._ledger.balance + proj_realized - close_comm - open_comm + other_float
                ) - other_margin
                if proj_free < residual_margin:
                    return (
                        EngineErrorCode.INSUFFICIENT_MARGIN,
                        (
                            f"Insufficient free margin for netting reversal: "
                            f"required {residual_margin}, available {proj_free}."
                        ),
                    )
                return None

        req_margin = self._calc_margin(spec, side, volume, exec_price)
        open_comm = self._calc_open_commission(spec, side, volume, exec_price)
        avail = self._ledger.free_margin
        if avail < req_margin + open_comm:
            return (
                EngineErrorCode.INSUFFICIENT_MARGIN,
                f"Insufficient free margin: required {req_margin + open_comm}, available {avail}.",
            )
        return None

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
            if spread_cost_total > ZERO_MONEY:
                existing.spread_cost += self._ledger.record_spread_cost(spread_cost_total)
            if slip_cost_total > ZERO_MONEY:
                existing.slippage_cost += self._ledger.record_slippage_cost(slip_cost_total)
            open_comm = self._calc_open_commission(spec, order.side, order.volume, exec_price)
            if open_comm > ZERO_MONEY:
                charged_comm = self._ledger.apply_commission(open_comm, at_utc=exec_time)
                existing.commission += charged_comm
                existing.net_realized_pnl -= charged_comm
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
            gap_fill=gap_fill,
            intrabar=intrabar,
            ambiguous=ambiguous,
            policy_used=policy_used,
            tag=tag,
            comment=comment,
            entry_order_id=entry_order_id,
        )
        self._positions[pid] = pos
        self._position_history.append(pos)
        self._open_positions.append(pos)
        self._open_by_symbol.setdefault(spec.symbol, []).append(pos)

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

    def _cancel_all_pending_on_stop_out(self, event_time: datetime) -> None:
        for order in self._order_history:
            if order.status != OrderStatus.PENDING:
                continue
            order.status = OrderStatus.CANCELLED
            order.cancelled_time = event_time
            self._remove_pending(order)
            self._events.append(
                time_utc=event_time,
                event_type=EventType.ORDER_CANCELLED,
                payload={
                    "order_id": order.id,
                    "symbol": order.symbol,
                    "reason": "stop_out",
                },
            )

    def _evaluate_margin_safety_on_bar(
        self,
        *,
        sym: str,
        spec: InstrumentSpec,
        quotes: BarQuotes,
        open_list: list[Position],
        event_time: datetime,
        intrabar_opened: dict[str, OrderType],
    ) -> bool:
        """Evaluate Margin Call and Stop-Out across deterministic intrabar stages."""
        if not self._open_positions:
            self._sync_margin_call_recovery()
            return False

        balance_changed = False
        any_liquidated = False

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
                if policy == IntrabarPolicy.PESSIMISTIC:
                    first_low = flt_low <= flt_high
                else:
                    first_low = flt_low >= flt_high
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
            if not self._open_positions:
                break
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
                any_liquidated = True
                balance_changed = True
                self._ledger.recompute_totals(self._open_positions, at_utc=event_time)

        if any_liquidated and self._stop_out is not None and self._stop_out.cancel_pending_orders:
            self._cancel_all_pending_on_stop_out(event_time)

        self._sync_margin_call_recovery()
        return balance_changed
