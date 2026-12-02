"""Pydantic request and response schemas for `/api/v1/trading` endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.anchors import DailyCandleAnchor
from app.core.timeframes import ensure_utc
from app.engine import (
    AccountMode,
    BreachResponse,
    ChallengeStatus,
    CloseReason,
    CommissionMode,
    DailyLossBasis,
    DistanceUnit,
    DrawdownMode,
    IntrabarPolicy,
    MarginPriceBasis,
    OrderSide,
    OrderStatus,
    OrderType,
    PositionStatus,
    RoundTurnTiming,
    SpreadUnit,
    StopOutOrder,
    SwapUnit,
    TimeInForce,
)
from app.engine.risk import ChallengeLockAction
from app.trading.models import RuntimeStatus

DecimalInput = str | float | int


class SpreadConfigInput(BaseModel):
    """REST configuration for deterministic bid/ask spread model."""

    type: Literal["zero", "fixed", "session", "data"] = "zero"
    amount: DecimalInput | None = None
    unit: SpreadUnit = SpreadUnit.PRICE
    default_amount: DecimalInput = "0"
    default_unit: SpreadUnit = SpreadUnit.PRICE
    windows: list[dict[str, Any]] = Field(default_factory=list)
    fallback_amount: DecimalInput = "0"
    fallback_unit: SpreadUnit = SpreadUnit.PRICE


class CommissionConfigInput(BaseModel):
    """REST configuration for broker commission billing."""

    type: Literal["zero", "fixed_per_lot", "percent_of_notional"] = "zero"
    amount: DecimalInput | None = None
    mode: CommissionMode = CommissionMode.PER_LOT_PER_SIDE
    round_turn_timing: RoundTurnTiming = RoundTurnTiming.HALF_OPEN_HALF_CLOSE
    currency: str | None = None
    percent: DecimalInput | None = None
    per_side: bool = True


class SlippageConfigInput(BaseModel):
    """REST configuration for deterministic adverse execution slippage."""

    type: Literal["zero", "fixed", "range_proportional"] = "zero"
    amount: DecimalInput | None = None
    unit: SpreadUnit = SpreadUnit.PRICE
    fraction: DecimalInput | None = None
    max_amount: DecimalInput | None = None
    max_unit: SpreadUnit = SpreadUnit.PRICE


class SwapRateInput(BaseModel):
    """Long/short overnight swap rate per symbol or fallback."""

    long_rate: DecimalInput
    short_rate: DecimalInput
    unit: SwapUnit = SwapUnit.MONEY_PER_LOT
    currency: str | None = None
    triple_swap_weekday: int | None = None


class SwapConfigInput(BaseModel):
    """REST overnight swap rollover schedule configuration."""

    enabled: bool = False
    anchor: DailyCandleAnchor | None = None
    default_rate: SwapRateInput | None = None
    per_symbol: dict[str, SwapRateInput] = Field(default_factory=dict)
    triple_swap_weekday: int | None = 2
    charge_weekends: bool | None = None


class MarginCallConfigInput(BaseModel):
    """Margin call alert threshold config (level ratio 1.00 == 100%)."""

    enabled: bool = False
    level: DecimalInput = "1.00"


class StopOutConfigInput(BaseModel):
    """Forced liquidation stop-out threshold config."""

    enabled: bool = False
    level: DecimalInput = "0.50"
    order: StopOutOrder = StopOutOrder.LARGEST_LOSS_FIRST
    cancel_pending_orders: bool = True


class RiskConfigInput(BaseModel):
    """Account risk management caps and drawdown policy."""

    max_open_positions: int | None = None
    max_lot_per_order: DecimalInput | None = None
    max_total_lots: DecimalInput | None = None
    max_daily_loss: DecimalInput | None = None
    daily_loss_basis: DailyLossBasis = DailyLossBasis.EQUITY
    max_total_drawdown: DecimalInput | None = None
    total_drawdown_is_percent: bool = False
    drawdown_mode: DrawdownMode = DrawdownMode.STATIC
    breach_response: BreachResponse = BreachResponse.CLOSE_ALL_AND_LOCK
    daily_anchor: DailyCandleAnchor | None = None


class ConsistencyHookInput(BaseModel):
    """Built-in challenge consistency constraint config."""

    type: Literal["max_single_day_share"] = "max_single_day_share"
    max_share_percent: DecimalInput


class ChallengeConfigInput(BaseModel):
    """Prop-style challenge evaluation configuration."""

    enabled: bool = True
    profit_target: DecimalInput | None = None
    profit_target_is_percent: bool = False
    max_daily_loss: DecimalInput | None = None
    daily_loss_basis: DailyLossBasis = DailyLossBasis.EQUITY
    max_total_loss: DecimalInput | None = None
    total_loss_is_percent: bool = False
    min_trading_days: int = 0
    time_limit_days: int | None = None
    breach_position_action: ChallengeLockAction = ChallengeLockAction.CLOSE_ALL
    consistency_hook: ConsistencyHookInput | None = None
    daily_anchor: DailyCandleAnchor | None = None


class TrailingStopInput(BaseModel):
    """Trailing stop attachment/default config."""

    distance: DecimalInput
    unit: DistanceUnit = DistanceUnit.PRICE
    activation: DecimalInput | None = None
    activation_unit: DistanceUnit | None = None
    step: DecimalInput = "0"


class BreakEvenInput(BaseModel):
    """Auto break-even rule attachment/default config."""

    trigger: DecimalInput
    trigger_unit: DistanceUnit = DistanceUnit.PRICE
    offset: DecimalInput = "0"
    offset_unit: DistanceUnit = DistanceUnit.PRICE
    account_for_costs: bool = False


class TradingAttachRequest(BaseModel):
    """Attach a TradingRuntime to an active replay session (`POST /trading/attach`).

    Note: REST/runtime attach defaults `margin_price_basis` to `open_price` per Phase 4C
    convention (broker standard), while TradingEngineCore keeps `current_price` for 4A parity.
    """

    replay_id: str = Field(min_length=1)
    starting_balance: DecimalInput = "10000.00"
    currency: str = Field(default="USD", min_length=1)
    leverage: int = Field(default=100, ge=1, le=5000)
    mode: AccountMode = AccountMode.HEDGING
    intrabar_policy: IntrabarPolicy = IntrabarPolicy.PESSIMISTIC
    margin_price_basis: MarginPriceBasis = MarginPriceBasis.OPEN_PRICE
    conversion_rates: dict[str, DecimalInput] = Field(default_factory=dict)
    spread: SpreadConfigInput | None = None
    commission: CommissionConfigInput | None = None
    slippage: SlippageConfigInput | None = None
    swap: SwapConfigInput | None = None
    margin_call: MarginCallConfigInput | None = None
    stop_out: StopOutConfigInput | None = None
    risk: RiskConfigInput | None = None
    challenge: ChallengeConfigInput | None = None
    daily_anchor: DailyCandleAnchor | None = None
    default_break_even: BreakEvenInput | None = None
    default_trailing_stop: TrailingStopInput | None = None
    label: str = ""
    equity_sample_interval_seconds: int = Field(default=3600, ge=0)
    money_decimals: int = Field(default=2, ge=0, le=8)


class TradingResetRequest(BaseModel):
    """Reset runtime & account cleanly (`POST /trading/reset`)."""

    replay_id: str | None = None
    acknowledge_stale_only: bool = False
    starting_balance: DecimalInput | None = None
    currency: str | None = None
    leverage: int | None = Field(default=None, ge=1, le=5000)
    mode: AccountMode | None = None
    intrabar_policy: IntrabarPolicy | None = None
    margin_price_basis: MarginPriceBasis | None = None
    conversion_rates: dict[str, DecimalInput] | None = None
    spread: SpreadConfigInput | None = None
    commission: CommissionConfigInput | None = None
    slippage: SlippageConfigInput | None = None
    swap: SwapConfigInput | None = None
    margin_call: MarginCallConfigInput | None = None
    stop_out: StopOutConfigInput | None = None
    risk: RiskConfigInput | None = None
    challenge: ChallengeConfigInput | None = None
    label: str | None = None


class TradingSessionRef(BaseModel):
    """Session reference defaulting to active single runtime if `replay_id` is omitted."""

    replay_id: str | None = None


class TradingFinishRequest(BaseModel):
    """Finalize trading session cleanly (`POST /trading/finish`)."""

    replay_id: str | None = None
    close_open_positions: bool = True
    cancel_pending_orders: bool = True


class PlaceOrderRequest(BaseModel):
    """Order placement request (`POST /trading/orders`)."""

    replay_id: str | None = None
    symbol: str | None = None
    side: OrderSide
    order_type: OrderType
    volume: DecimalInput
    price: DecimalInput | None = None
    stop_price: DecimalInput | None = None
    limit_price: DecimalInput | None = None
    sl: DecimalInput | None = None
    tp: DecimalInput | None = None
    time_in_force: TimeInForce = TimeInForce.GTC
    expire_time: datetime | None = None
    trailing_stop: TrailingStopInput | None = None
    break_even: BreakEvenInput | None = None
    tag: str = ""
    comment: str = ""
    oco_link_order_id: str | None = None
    oco_cancel_on_manual_cancel: bool = False

    @field_validator("expire_time")
    @classmethod
    def _validate_tz_expire(cls, value: datetime | None) -> datetime | None:
        return ensure_utc(value, assume_utc_if_naive=False) if value is not None else None


class ModifyOrderRequest(BaseModel):
    """Modify resting pending order (`PATCH /trading/orders/{order_id}`)."""

    replay_id: str | None = None
    price: DecimalInput | None = None
    stop_price: DecimalInput | None = None
    limit_price: DecimalInput | None = None
    sl: DecimalInput | None = None
    tp: DecimalInput | None = None
    clear_sl: bool = False
    clear_tp: bool = False


class LinkOrdersRequest(BaseModel):
    """Link resting pending orders as OCO (`POST /trading/orders/link`)."""

    replay_id: str | None = None
    order_ids: list[str] = Field(min_length=2)
    cancel_on_manual_cancel: bool = False


class ClosePositionRequest(BaseModel):
    """Close full or partial position (`POST /trading/positions/{id}/close`)."""

    replay_id: str | None = None
    volume: DecimalInput | None = None


class CloseAllPositionsRequest(BaseModel):
    """Flatten all matching open positions (`POST /trading/positions/close-all`)."""

    replay_id: str | None = None
    symbol: str | None = None
    filter: Literal["all", "winners", "losers"] = "all"


class CancelAllOrdersRequest(BaseModel):
    """Cancel all resting pending orders (`POST /trading/orders/cancel-all`)."""

    replay_id: str | None = None
    symbol: str | None = None


class ReversePositionRequest(BaseModel):
    """Atomically reverse an open position (`POST /trading/positions/{id}/reverse`)."""

    replay_id: str | None = None
    sl: DecimalInput | None = None
    tp: DecimalInput | None = None


class ModifyPositionRequest(BaseModel):
    """Edit SL/TP/trailing/break-even on an open position."""

    replay_id: str | None = None
    sl: DecimalInput | None = None
    tp: DecimalInput | None = None
    clear_sl: bool = False
    clear_tp: bool = False
    trailing_stop: TrailingStopInput | None = None
    clear_trailing_stop: bool = False
    break_even: BreakEvenInput | None = None
    clear_break_even: bool = False


class MoveBreakEvenRequest(BaseModel):
    """Manually move SL to break-even (+ offset/costs)."""

    replay_id: str | None = None
    offset: DecimalInput = "0"
    offset_unit: DistanceUnit = DistanceUnit.PRICE
    account_for_costs: bool = False


class TradingPreviewRequest(BaseModel):
    """What-if preview for new order, position SL/TP edit, or pending order edit."""

    replay_id: str | None = None
    position_id: str | None = None
    order_id: str | None = None
    symbol: str | None = None
    side: OrderSide = OrderSide.BUY
    order_type: OrderType = OrderType.MARKET
    volume: DecimalInput = "0.01"
    price: DecimalInput | None = None
    stop_price: DecimalInput | None = None
    limit_price: DecimalInput | None = None
    sl: DecimalInput | None = None
    tp: DecimalInput | None = None
    clear_sl: bool = False
    clear_tp: bool = False
    time_in_force: TimeInForce = TimeInForce.GTC
    expire_time: datetime | None = None
    oco_link_order_id: str | None = None

    @field_validator("expire_time")
    @classmethod
    def _validate_tz_preview_expire(cls, value: datetime | None) -> datetime | None:
        return ensure_utc(value, assume_utc_if_naive=False) if value is not None else None


class RiskCalcRequest(BaseModel):
    """Deterministic risk sizing request (`POST /trading/risk-calc`)."""

    replay_id: str | None = None
    symbol: str | None = None
    risk_percent: DecimalInput | None = None
    risk_amount: DecimalInput | None = None
    risk_basis: Literal["balance", "equity"] = "balance"
    sl_distance: DecimalInput | None = None
    sl_unit: DistanceUnit = DistanceUnit.PRICE
    entry_price: DecimalInput | None = None
    sl_price: DecimalInput | None = None


class AccountStateSchema(BaseModel):
    """JSON representation of AccountState with string Decimal values."""

    balance: str
    equity: str
    used_margin: str
    free_margin: str
    margin_level: str | None = None
    floating_pnl: str
    realized_pnl: str
    currency: str
    mode: AccountMode
    leverage: int
    label: str = ""
    ambiguous_fills: int = 0
    updated_at_utc: datetime
    commission_total: str = "0.00"
    swap_total: str = "0.00"
    spread_cost_total: str = "0.00"
    slippage_cost_total: str = "0.00"
    gross_realized_pnl: str = "0.00"
    net_realized_pnl: str = "0.00"
    margin_call_active: bool = False
    risk_locked: bool = False
    risk_lock_reason: str | None = None
    challenge_status: ChallengeStatus = ChallengeStatus.DISABLED
    challenge_reason: str | None = None


class OrderSchema(BaseModel):
    """JSON representation of an Order."""

    id: str
    symbol: str
    side: OrderSide
    type: OrderType
    volume: str
    price: str | None = None
    stop_price: str | None = None
    limit_price: str | None = None
    sl: str | None = None
    tp: str | None = None
    status: OrderStatus
    created_time: datetime
    filled_volume: str = "0"
    filled_price: str | None = None
    filled_time: datetime | None = None
    cancelled_time: datetime | None = None
    reject_code: str | None = None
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
    slippage: str = "0"
    slippage_cost: str = "0.00"
    time_in_force: TimeInForce = TimeInForce.GTC
    expire_time: datetime | None = None
    oco_group_id: str | None = None
    oco_cancel_on_manual_cancel: bool = False
    cancel_reason: str | None = None
    trailing_stop: dict[str, Any] | None = None
    break_even: dict[str, Any] | None = None
    bar_close_utc: datetime | None = None


class PositionSchema(BaseModel):
    """JSON representation of a Position including costs and MAE/MFE/R telemetry."""

    id: str
    symbol: str
    side: OrderSide
    volume: str
    initial_volume: str
    open_price: str
    open_time: datetime
    sl: str | None = None
    tp: str | None = None
    status: PositionStatus
    close_price: str | None = None
    close_time: datetime | None = None
    close_reason: CloseReason | None = None
    realized_pnl: str = "0.00"
    floating_pnl: str = "0.00"
    margin: str = "0.00"
    commission: str = "0.00"
    swap: str = "0.00"
    spread_cost: str = "0.00"
    slippage_cost: str = "0.00"
    gross_realized_pnl: str = "0.00"
    net_realized_pnl: str = "0.00"
    closed_spread_cost: str = "0.00"
    closed_slippage_cost: str = "0.00"
    last_swap_check_time: datetime | None = None
    swap_days_charged: int = 0
    trailing_stop: dict[str, Any] | None = None
    trailing_activated: bool = False
    break_even: dict[str, Any] | None = None
    break_even_applied: bool = False
    gap_fill: bool = False
    intrabar: bool = False
    ambiguous: bool = False
    policy_used: IntrabarPolicy | None = None
    tag: str = ""
    comment: str = ""
    entry_order_id: str | None = None
    initial_sl: str | None = None
    initial_risk_money: str | None = None
    mfe_money: str = "0.00"
    mae_money: str = "0.00"
    mfe_price: str | None = None
    mae_price: str | None = None
    r_multiple: str | None = None
    current_price: str | None = None
    floating_pips: str | None = None


class TradingEventItem(BaseModel):
    """Serialized EngineEvent with added `bar_close_utc` projection."""

    seq: int
    time_utc: datetime
    bar_close_utc: datetime
    type: str
    payload: dict[str, Any] = Field(default_factory=dict)


class EquityPointItem(BaseModel):
    """Serialized EquityPoint with added `bar_close_utc` projection."""

    time_utc: datetime
    bar_close_utc: datetime
    balance: str
    equity: str
    floating_pnl: str
    used_margin: str


class RiskRulesStateSchema(BaseModel):
    """Active risk rule thresholds and live consumption."""

    enabled: bool = True
    max_open_positions: int | None = None
    open_positions_count: int = 0
    max_lot_per_order: str | None = None
    max_total_lots: str | None = None
    total_open_lots: str = "0"
    max_daily_loss: str | None = None
    daily_loss_basis: str = "equity"
    daily_loss_used: str | None = None
    max_total_drawdown: str | None = None
    total_drawdown_is_percent: bool = False
    drawdown_mode: str = "static"
    drawdown_used: str | None = None
    breach_response: str = "close_all_and_lock"


class ChallengeRulesStateSchema(BaseModel):
    """Active challenge targets, thresholds, and live progress."""

    enabled: bool = True
    status: str = "disabled"
    reason: str | None = None
    profit_target: str | None = None
    profit_target_is_percent: bool = False
    profit_achieved: str = "0.00"
    max_daily_loss: str | None = None
    daily_loss_basis: str = "equity"
    daily_loss_used: str | None = None
    max_total_loss: str | None = None
    total_loss_is_percent: bool = False
    total_loss_used: str | None = None
    min_trading_days: int = 0
    trading_days_done: int = 0
    time_limit_days: int | None = None
    days_elapsed: int | None = None


class TradingRulesStateSchema(BaseModel):
    """Account safety, risk, and challenge threshold summary."""

    account_mode: str
    currency: str
    leverage: int
    starting_balance: str
    margin_call_enabled: bool = False
    margin_call_level: str | None = None
    stop_out_enabled: bool = False
    stop_out_level: str | None = None
    stop_out_order: str | None = None
    risk: RiskRulesStateSchema | None = None
    challenge: ChallengeRulesStateSchema | None = None


class TradingStateResponse(BaseModel):
    """Complete live trading runtime state (`GET /trading/state`, `/attach`, `/reset`)."""

    runtime_id: str
    replay_id: str
    symbol: str
    symbols: list[str]
    status: RuntimeStatus
    stale_reason: str | None = None
    fault_error: dict[str, str] | None = None
    bound_data_version: int
    runtime_seq: int
    replay_seq: int
    cursor_utc: datetime
    replay_time_utc: datetime
    account: AccountStateSchema
    open_positions: list[PositionSchema] = Field(default_factory=list)
    pending_orders: list[OrderSchema] = Field(default_factory=list)
    checkpoint_count: int = 0
    journal_count: int = 0
    rules: TradingRulesStateSchema | None = None


class TradingDetachResponse(BaseModel):
    """Confirmation payload after detaching trading runtime."""

    detached: bool = True
    state: TradingStateResponse


class PlaceOrderResponse(BaseModel):
    """Response for `POST /trading/orders`."""

    order: OrderSchema
    state: TradingStateResponse


class TradingActionResponse(BaseModel):
    """Response for order/position mutation endpoints."""

    ok: bool = True
    order_ids: list[str] = Field(default_factory=list)
    position_ids: list[str] = Field(default_factory=list)
    realized_pnl: str | None = None
    state: TradingStateResponse


class TradingEventsResponse(BaseModel):
    """Response for `GET /trading/events`."""

    runtime_id: str
    replay_id: str
    events: list[TradingEventItem] = Field(default_factory=list)


class TradingEquityResponse(BaseModel):
    """Response for `GET /trading/equity`."""

    runtime_id: str
    replay_id: str
    points: list[EquityPointItem] = Field(default_factory=list)


class TradingHistoryTotalsSchema(BaseModel):
    """Backend Decimal totals across all closed trades matching history query."""

    count: int = 0
    volume: str = "0.00"
    gross_realized_pnl: str = "0.00"
    commission: str = "0.00"
    swap: str = "0.00"
    spread_cost: str = "0.00"
    slippage_cost: str = "0.00"
    net_realized_pnl: str = "0.00"
    pips: str = "0.00"


class TradingHistoryResponse(BaseModel):
    """Response for `GET /trading/history`."""

    runtime_id: str
    replay_id: str
    closed_positions: list[PositionSchema] = Field(default_factory=list)
    orders: list[OrderSchema] = Field(default_factory=list)
    total_closed_positions: int = 0
    total_orders: int = 0
    totals: TradingHistoryTotalsSchema | None = None


class TradingFinishResponse(BaseModel):
    """Final session summary returned by `POST /trading/finish`."""

    runtime_id: str
    replay_id: str
    status: RuntimeStatus
    account: AccountStateSchema
    history: TradingHistoryResponse
    equity_curve: list[EquityPointItem] = Field(default_factory=list)
    events: list[TradingEventItem] = Field(default_factory=list)


class TradingPreviewResponse(BaseModel):
    """Response for `POST /trading/preview`."""

    valid: bool
    rejection_code: str | None = None
    rejection_reason: str | None = None
    symbol: str
    action: str
    side: OrderSide
    order_type: OrderType | None = None
    volume: str
    entry_price: str | None = None
    sl: str | None = None
    tp: str | None = None
    current_bid: str | None = None
    current_ask: str | None = None
    spread_price: str
    required_margin: str
    projected_used_margin: str
    free_margin_after: str
    margin_level_after: str | None = None
    estimated_open_commission: str
    estimated_spread_cost: str
    pnl_at_sl: str | None = None
    pnl_at_tp: str | None = None
    risk_reward_ratio: str | None = None
    pip_value: str
    pip_value_per_lot: str
    sl_pips: str | None = None
    tp_pips: str | None = None


class RiskCalcResponse(BaseModel):
    """Response for `POST /trading/risk-calc`."""

    symbol: str
    account_currency: str
    risk_basis: str
    basis_amount: str
    target_risk_amount: str
    sl_distance_price: str
    sl_pips: str
    raw_volume: str
    stepped_volume: str
    suggested_volume: str
    actual_risk_amount: str
    actual_risk_percent: str
    pip_value_per_lot: str
    pip_value_at_volume: str
    clamped: bool
    clamp_note: str | None = None


class TradingQuoteResponse(BaseModel):
    """Response for `GET /trading/quote`."""

    symbol: str
    time_utc: datetime | None = None
    bid: str | None = None
    ask: str | None = None
    spread_price: str
    spread_pips: str
    pip_value_per_lot: str
    contract_size: str
    digits: int
    pip_size: str
    tick_size: str
    tick_value: str
    lot_min: str
    lot_max: str
    lot_step: str
    base_currency: str
    quote_currency: str
    margin_currency: str


SlTpUnit = Literal["price", "pips", "ticks", "points", "money", "percent_balance", "rr"]


class TradingSlTpConvertRequest(BaseModel):
    """Two-way backend Decimal converter for SL/TP units & R:R targets."""

    replay_id: str | None = None
    symbol: str | None = None
    side: OrderSide = OrderSide.BUY
    order_type: OrderType = OrderType.MARKET
    volume: DecimalInput = "0.01"
    entry_price: DecimalInput | None = None
    stop_price: DecimalInput | None = None
    limit_price: DecimalInput | None = None
    target: Literal["sl", "tp"] = "sl"
    input_unit: SlTpUnit = "price"
    input_value: DecimalInput = "0"
    sl_price: DecimalInput | None = None


class TradingSlTpConvertResponse(BaseModel):
    """Equivalent price, pips, ticks, points, signed money, % balance, and R:R."""

    symbol: str
    target: Literal["sl", "tp"]
    entry_price: str
    price: str
    pips: str
    ticks: str
    points: str
    money: str
    abs_money: str
    percent_balance: str
    rr_multiple: str | None = None


class PositionToolPreviewRequest(BaseModel):
    """Phase 6B Long/Short Position Planning Tool sizing + preview request."""

    replay_id: str | None = None
    symbol: str | None = None
    side: OrderSide = OrderSide.BUY
    order_type: OrderType | None = None
    entry_price: DecimalInput | None = None
    sl_price: DecimalInput | None = None
    tp_price: DecimalInput | None = None
    risk_percent: DecimalInput | None = "1"
    risk_amount: DecimalInput | None = None
    risk_basis: Literal["balance", "equity"] = "balance"
    rr_ratio: DecimalInput = "2"


class PositionToolPreviewResponse(BaseModel):
    """Phase 6B Long/Short Position Planning Tool backend-calculated box & metrics."""

    symbol: str
    side: OrderSide
    order_type: OrderType
    entry_price: str
    sl_price: str
    tp_price: str
    suggested_volume: str
    raw_volume: str
    clamped: bool
    clamp_note: str | None = None
    account_currency: str
    risk_basis: str
    actual_risk_amount: str
    actual_risk_percent: str
    pnl_at_sl: str | None = None
    pnl_at_tp: str | None = None
    risk_reward_ratio: str | None = None
    sl_pips: str | None = None
    tp_pips: str | None = None
    required_margin: str
    free_margin_after: str
    valid: bool
    rejection_code: str | None = None
    rejection_reason: str | None = None
    digits: int
    tick_size: str
