"""Shared Pydantic-to-engine configuration builders for Trading API and Sessions."""

from __future__ import annotations

from app.engine import (
    AccountConfig,
    BreakEvenRule,
    ChallengeConfig,
    CommissionModel,
    DataSpread,
    FixedPerLotCommission,
    FixedSlippage,
    FixedSpread,
    MarginCallConfig,
    MaxSingleDayProfitShareHook,
    PercentNotionalCommission,
    RangeProportionalSlippage,
    RiskConfig,
    SessionSpread,
    SessionSpreadWindow,
    SlippageModel,
    SpreadModel,
    StopOutConfig,
    SwapConfig,
    SwapRate,
    TrailingStopConfig,
    ZeroCommission,
    ZeroSlippage,
    ZeroSpread,
)
from app.engine.models import coerce_decimal
from app.trading.schemas import (
    BreakEvenInput,
    ChallengeConfigInput,
    CommissionConfigInput,
    RiskConfigInput,
    SlippageConfigInput,
    SpreadConfigInput,
    SwapConfigInput,
    TradingAttachRequest,
    TrailingStopInput,
)


def build_spread_model(cfg: SpreadConfigInput | None) -> SpreadModel:
    """Construct concrete SpreadModel from validated API input schema."""
    if cfg is None or cfg.type == "zero":
        return ZeroSpread()
    if cfg.type == "fixed":
        amt = coerce_decimal(
            cfg.amount if cfg.amount is not None else "0", field_name="spread.amount"
        )
        return FixedSpread(amount=amt, unit=cfg.unit)
    if cfg.type == "session":
        windows = tuple(
            SessionSpreadWindow.create(
                start_utc=str(w["start_utc"]),
                end_utc=str(w["end_utc"]),
                amount=w["amount"],
                unit=str(w.get("unit", "price")),
            )
            for w in cfg.windows
        )
        return SessionSpread(
            default_amount=coerce_decimal(cfg.default_amount, field_name="spread.default_amount"),
            default_unit=cfg.default_unit,
            windows=windows,
        )
    return DataSpread(
        fallback_amount=coerce_decimal(cfg.fallback_amount, field_name="spread.fallback_amount"),
        fallback_unit=cfg.fallback_unit,
    )


def build_commission_model(cfg: CommissionConfigInput | None) -> CommissionModel:
    """Construct concrete CommissionModel from validated API input schema."""
    if cfg is None or cfg.type == "zero":
        return ZeroCommission()
    if cfg.type == "fixed_per_lot":
        return FixedPerLotCommission(
            amount=coerce_decimal(
                cfg.amount if cfg.amount is not None else "0", field_name="commission.amount"
            ),
            mode=cfg.mode,
            round_turn_timing=cfg.round_turn_timing,
            currency=cfg.currency,
        )
    return PercentNotionalCommission(
        percent=coerce_decimal(
            cfg.percent if cfg.percent is not None else "0", field_name="commission.percent"
        ),
        per_side=cfg.per_side,
    )


def build_slippage_model(cfg: SlippageConfigInput | None) -> SlippageModel:
    """Construct concrete SlippageModel from validated API input schema."""
    if cfg is None or cfg.type == "zero":
        return ZeroSlippage()
    if cfg.type == "fixed":
        return FixedSlippage(
            amount=coerce_decimal(
                cfg.amount if cfg.amount is not None else "0", field_name="slippage.amount"
            ),
            unit=cfg.unit,
        )
    return RangeProportionalSlippage(
        fraction=coerce_decimal(
            cfg.fraction if cfg.fraction is not None else "0",
            field_name="slippage.fraction",
        ),
        max_amount=(
            coerce_decimal(cfg.max_amount, field_name="slippage.max_amount")
            if cfg.max_amount is not None
            else None
        ),
        max_unit=cfg.max_unit,
    )


def build_swap_config(cfg: SwapConfigInput | None) -> SwapConfig | None:
    """Construct SwapConfig from optional API input schema."""
    if cfg is None:
        return None
    return SwapConfig(
        enabled=cfg.enabled,
        anchor=cfg.anchor,
        default_rate=(
            SwapRate(
                long_rate=coerce_decimal(cfg.default_rate.long_rate, field_name="swap.long_rate"),
                short_rate=coerce_decimal(
                    cfg.default_rate.short_rate, field_name="swap.short_rate"
                ),
                unit=cfg.default_rate.unit,
                currency=cfg.default_rate.currency,
                triple_swap_weekday=cfg.default_rate.triple_swap_weekday,
            )
            if cfg.default_rate is not None
            else None
        ),
        per_symbol={
            sym: SwapRate(
                long_rate=coerce_decimal(r.long_rate, field_name="swap.long_rate"),
                short_rate=coerce_decimal(r.short_rate, field_name="swap.short_rate"),
                unit=r.unit,
                currency=r.currency,
                triple_swap_weekday=r.triple_swap_weekday,
            )
            for sym, r in cfg.per_symbol.items()
        },
        triple_swap_weekday=cfg.triple_swap_weekday,
        charge_weekends=cfg.charge_weekends,
    )


def build_risk_config(cfg: RiskConfigInput | None) -> RiskConfig | None:
    """Construct RiskConfig from optional API input schema."""
    if cfg is None:
        return None
    return RiskConfig(
        max_open_positions=cfg.max_open_positions,
        max_lot_per_order=coerce_decimal(cfg.max_lot_per_order, field_name="risk.max_lot_per_order")
        if cfg.max_lot_per_order is not None
        else None,
        max_total_lots=coerce_decimal(cfg.max_total_lots, field_name="risk.max_total_lots")
        if cfg.max_total_lots is not None
        else None,
        max_daily_loss=coerce_decimal(cfg.max_daily_loss, field_name="risk.max_daily_loss")
        if cfg.max_daily_loss is not None
        else None,
        daily_loss_basis=cfg.daily_loss_basis,
        max_total_drawdown=coerce_decimal(
            cfg.max_total_drawdown, field_name="risk.max_total_drawdown"
        )
        if cfg.max_total_drawdown is not None
        else None,
        total_drawdown_is_percent=cfg.total_drawdown_is_percent,
        drawdown_mode=cfg.drawdown_mode,
        breach_response=cfg.breach_response,
        daily_anchor=cfg.daily_anchor,
    )


def build_challenge_config(cfg: ChallengeConfigInput | None) -> ChallengeConfig | None:
    """Construct ChallengeConfig from optional API input schema."""
    if cfg is None:
        return None
    hook = (
        MaxSingleDayProfitShareHook(
            max_share_percent=coerce_decimal(
                cfg.consistency_hook.max_share_percent,
                field_name="consistency.max_share_percent",
            )
        )
        if cfg.consistency_hook is not None
        else None
    )
    return ChallengeConfig(
        enabled=cfg.enabled,
        profit_target=coerce_decimal(cfg.profit_target, field_name="challenge.profit_target")
        if cfg.profit_target is not None
        else None,
        profit_target_is_percent=cfg.profit_target_is_percent,
        max_daily_loss=coerce_decimal(cfg.max_daily_loss, field_name="challenge.max_daily_loss")
        if cfg.max_daily_loss is not None
        else None,
        daily_loss_basis=cfg.daily_loss_basis,
        max_total_loss=coerce_decimal(cfg.max_total_loss, field_name="challenge.max_total_loss")
        if cfg.max_total_loss is not None
        else None,
        total_loss_is_percent=cfg.total_loss_is_percent,
        min_trading_days=cfg.min_trading_days,
        time_limit_days=cfg.time_limit_days,
        breach_position_action=cfg.breach_position_action,
        consistency_hook=hook,
        daily_anchor=cfg.daily_anchor,
    )


def build_trailing_from_input(raw: TrailingStopInput | None) -> TrailingStopConfig | None:
    """Construct optional default TrailingStopConfig."""
    if raw is None:
        return None
    return TrailingStopConfig(
        distance=coerce_decimal(raw.distance, field_name="trailing.distance"),
        unit=raw.unit,
        activation=coerce_decimal(raw.activation, field_name="trailing.activation")
        if raw.activation is not None
        else None,
        activation_unit=raw.activation_unit,
        step=coerce_decimal(raw.step, field_name="trailing.step"),
    )


def build_break_even_from_input(raw: BreakEvenInput | None) -> BreakEvenRule | None:
    """Construct optional default BreakEvenRule."""
    if raw is None:
        return None
    return BreakEvenRule(
        trigger=coerce_decimal(raw.trigger, field_name="break_even.trigger"),
        trigger_unit=raw.trigger_unit,
        offset=coerce_decimal(raw.offset, field_name="break_even.offset"),
        offset_unit=raw.offset_unit,
        account_for_costs=raw.account_for_costs,
    )


def build_account_config_from_attach(payload: TradingAttachRequest) -> AccountConfig:
    """Build deterministic AccountConfig cleanly from REST attach or session parameters."""
    return AccountConfig(
        starting_balance=coerce_decimal(
            payload.starting_balance, field_name="starting_balance"
        ),
        currency=payload.currency,
        leverage=payload.leverage,
        mode=payload.mode,
        intrabar_policy=payload.intrabar_policy,
        conversion_rates={
            k: coerce_decimal(v, field_name=f"conversion_rates[{k}]")
            for k, v in payload.conversion_rates.items()
        },
        spread_model=build_spread_model(payload.spread),
        commission_model=build_commission_model(payload.commission),
        slippage_model=build_slippage_model(payload.slippage),
        swap_config=build_swap_config(payload.swap),
        margin_price_basis=payload.margin_price_basis,
        margin_call=(
            MarginCallConfig(
                enabled=payload.margin_call.enabled,
                level=coerce_decimal(
                    payload.margin_call.level, field_name="margin_call.level"
                ),
            )
            if payload.margin_call is not None
            else None
        ),
        stop_out=(
            StopOutConfig(
                enabled=payload.stop_out.enabled,
                level=coerce_decimal(
                    payload.stop_out.level, field_name="stop_out.level"
                ),
                order=payload.stop_out.order,
                cancel_pending_orders=payload.stop_out.cancel_pending_orders,
            )
            if payload.stop_out is not None
            else None
        ),
        risk=build_risk_config(payload.risk),
        challenge=build_challenge_config(payload.challenge),
        daily_anchor=payload.daily_anchor,
        default_break_even=build_break_even_from_input(payload.default_break_even),
        default_trailing_stop=build_trailing_from_input(payload.default_trailing_stop),
        label=payload.label,
        equity_sample_interval_seconds=payload.equity_sample_interval_seconds,
        money_decimals=payload.money_decimals,
    )
