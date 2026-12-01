"""REST API routes and WebSocket broadcaster for Phase 4C `/api/v1/trading`."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, NoReturn, cast

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import require_auth
from app.core.constants import (
    WS_CHANNEL_TRADING_EVENT,
    WS_CHANNEL_TRADING_PROGRESS,
    WS_CHANNEL_TRADING_REWOUND,
    WS_CHANNEL_TRADING_STATE,
    WS_CHANNEL_TRADING_UPDATE,
)
from app.core.errors import EngineDomainError
from app.core.timeframes import ensure_utc, utc_now_ms
from app.engine import (
    AccountConfig,
    ActionResult,
    BreakEvenRule,
    ChallengeConfig,
    CommissionModel,
    DataSpread,
    EngineError,
    EngineErrorCode,
    EventType,
    FixedPerLotCommission,
    FixedSlippage,
    FixedSpread,
    MarginCallConfig,
    MaxSingleDayProfitShareHook,
    Order,
    OrderStatus,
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
from app.engine.models import coerce_decimal, decimal_to_str
from app.replay import ReplayStepResult
from app.trading import RewindSummary, TradingManager, TradingProgressUpdate
from app.trading.models import TradingCommandType
from app.trading.schemas import (
    BreakEvenInput,
    ChallengeConfigInput,
    CloseAllPositionsRequest,
    ClosePositionRequest,
    CommissionConfigInput,
    LinkOrdersRequest,
    ModifyOrderRequest,
    ModifyPositionRequest,
    MoveBreakEvenRequest,
    PlaceOrderRequest,
    PlaceOrderResponse,
    ReversePositionRequest,
    RiskCalcRequest,
    RiskCalcResponse,
    RiskConfigInput,
    SlippageConfigInput,
    SpreadConfigInput,
    SwapConfigInput,
    TradingActionResponse,
    TradingAttachRequest,
    TradingDetachResponse,
    TradingEquityResponse,
    TradingEventsResponse,
    TradingFinishRequest,
    TradingFinishResponse,
    TradingHistoryResponse,
    TradingPreviewRequest,
    TradingPreviewResponse,
    TradingQuoteResponse,
    TradingResetRequest,
    TradingSessionRef,
    TradingStateResponse,
    TrailingStopInput,
)
from app.ws.hub import WebSocketHub
from app.ws.schemas import (
    WsTradingEventPayload,
    WsTradingProgressPayload,
    WsTradingRewoundPayload,
    WsTradingStatePayload,
    WsTradingUpdatePayload,
)

router = APIRouter(prefix="/trading", tags=["trading"], dependencies=[Depends(require_auth)])

_NOT_FOUND_CODES = frozenset(
    {
        EngineErrorCode.ORDER_NOT_FOUND,
        EngineErrorCode.POSITION_NOT_FOUND,
        EngineErrorCode.UNKNOWN_SYMBOL,
    }
)
_CONFLICT_CODES = frozenset(
    {
        EngineErrorCode.INSUFFICIENT_MARGIN,
        EngineErrorCode.ACCOUNT_LOCKED,
        EngineErrorCode.ORDER_NOT_PENDING,
        EngineErrorCode.POSITION_NOT_OPEN,
        EngineErrorCode.RISK_RULE_REJECTED,
        EngineErrorCode.OCO_CONFLICT,
        EngineErrorCode.NON_MONOTONIC_BAR,
    }
)
_UNSUPPORTED_CODES = frozenset(
    {
        EngineErrorCode.UNSUPPORTED_MARGIN_MODE,
        EngineErrorCode.UNSUPPORTED_OPERATION,
    }
)


def _status_for_engine_code(code: EngineErrorCode) -> int:
    if code in _NOT_FOUND_CODES:
        return 404
    if code in _CONFLICT_CODES:
        return 409
    if code in _UNSUPPORTED_CODES:
        return 501
    return 400


def _raise_engine_error(
    code: EngineErrorCode,
    message: str,
    *,
    details: dict[str, Any] | None = None,
) -> NoReturn:
    raise EngineDomainError(
        engine_code=code.value,
        message=message,
        status_code=_status_for_engine_code(code),
        details=details,
    )


class TradingWsBroadcaster:
    """Connects TradingManager notifications and synchronized replay ticks to WebSocketHub."""

    def __init__(self, ws_hub: WebSocketHub, manager: TradingManager) -> None:
        self._ws_hub = ws_hub
        self._manager = manager

    async def on_state(self, state_payload: dict[str, Any]) -> None:
        """Broadcast `trading.state` envelope."""
        parsed = WsTradingStatePayload(state=TradingStateResponse.model_validate(state_payload))
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_TRADING_STATE,
                "channel": WS_CHANNEL_TRADING_STATE,
                "ts": utc_now_ms(),
                "payload": parsed.model_dump(mode="json"),
            }
        )

    async def on_update(self, update_payload: dict[str, Any]) -> None:
        """Broadcast `trading.update` envelope."""
        parsed = WsTradingUpdatePayload.model_validate(update_payload)
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_TRADING_UPDATE,
                "channel": WS_CHANNEL_TRADING_UPDATE,
                "ts": utc_now_ms(),
                "payload": parsed.model_dump(mode="json"),
            }
        )

    async def on_event(self, replay_id: str, event_payload: dict[str, Any]) -> None:
        """Broadcast lossless `trading.event` envelope (excluding pure noise snapshot ticks)."""
        if event_payload.get("type") == EventType.ACCOUNT_SNAPSHOT.value:
            return
        parsed = WsTradingEventPayload.model_validate(
            {"replay_id": replay_id, "event": event_payload}
        )
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_TRADING_EVENT,
                "channel": WS_CHANNEL_TRADING_EVENT,
                "ts": utc_now_ms(),
                "payload": parsed.model_dump(mode="json"),
            }
        )

    async def on_rewound(self, summary: RewindSummary, state_payload: dict[str, Any]) -> None:
        """Broadcast `trading.rewound` envelope after Option A timeline jump."""
        parsed = WsTradingRewoundPayload(
            replay_id=summary.replay_id,
            from_cursor_utc=summary.from_cursor_utc,
            to_cursor_utc=summary.to_cursor_utc,
            to_bar_close_utc=summary.to_bar_close_utc,
            restored_checkpoint_cursor_utc=summary.restored_checkpoint_cursor_utc,
            replayed_bars=summary.replayed_bars,
            replayed_commands=summary.replayed_commands,
            discarded_commands=summary.discarded_commands,
            seq=summary.seq,
            state=TradingStateResponse.model_validate(state_payload),
        )
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_TRADING_REWOUND,
                "channel": WS_CHANNEL_TRADING_REWOUND,
                "ts": utc_now_ms(),
                "payload": parsed.model_dump(mode="json"),
            }
        )

    async def on_progress(self, prog: TradingProgressUpdate) -> None:
        """Broadcast `trading.progress` envelope during long forward jumps."""
        parsed = WsTradingProgressPayload(
            replay_id=prog.replay_id,
            runtime_id=prog.runtime_id,
            processed_bars=prog.processed_bars,
            total_estimate=prog.total_estimate,
            percent=prog.percent,
            cursor_utc=prog.cursor_utc,
        )
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_TRADING_PROGRESS,
                "channel": WS_CHANNEL_TRADING_PROGRESS,
                "ts": utc_now_ms(),
                "payload": parsed.model_dump(mode="json"),
            }
        )

    async def on_replay_tick(self, result: ReplayStepResult) -> None:
        """Emit seq-matched `trading.update` & lossless `trading.event` right beside replay.tick."""
        rt = self._manager.get_optional_runtime(result.state.replay_id)
        if rt is None:
            return
        upd_payload, new_events = rt.consume_pending_tick_update()
        if upd_payload is None:
            return
        for ev_dict in new_events:
            await self.on_event(result.state.replay_id, ev_dict)
        await self.on_update(upd_payload)


def _get_trading_manager(request: Request) -> TradingManager:
    return cast(TradingManager, request.app.state.trading_manager)


def _build_spread_model(cfg: SpreadConfigInput | None) -> SpreadModel:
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


def _build_commission_model(cfg: CommissionConfigInput | None) -> CommissionModel:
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


def _build_slippage_model(cfg: SlippageConfigInput | None) -> SlippageModel:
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


def _build_swap_config(cfg: SwapConfigInput | None) -> SwapConfig | None:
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


def _build_risk_config(cfg: RiskConfigInput | None) -> RiskConfig | None:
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


def _build_challenge_config(cfg: ChallengeConfigInput | None) -> ChallengeConfig | None:
    if cfg is None:
        return None
    hook = (
        MaxSingleDayProfitShareHook(max_share_percent=coerce_decimal(
            cfg.consistency_hook.max_share_percent, field_name="consistency.max_share_percent"
        ))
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


def _trailing_from_input(raw: TrailingStopInput | None) -> TrailingStopConfig | None:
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


def _break_even_from_input(raw: BreakEvenInput | None) -> BreakEvenRule | None:
    if raw is None:
        return None
    return BreakEvenRule(
        trigger=coerce_decimal(raw.trigger, field_name="break_even.trigger"),
        trigger_unit=raw.trigger_unit,
        offset=coerce_decimal(raw.offset, field_name="break_even.offset"),
        offset_unit=raw.offset_unit,
        account_for_costs=raw.account_for_costs,
    )


def _build_account_config_from_attach(payload: TradingAttachRequest) -> AccountConfig:
    try:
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
            spread_model=_build_spread_model(payload.spread),
            commission_model=_build_commission_model(payload.commission),
            slippage_model=_build_slippage_model(payload.slippage),
            swap_config=_build_swap_config(payload.swap),
            margin_price_basis=payload.margin_price_basis,
            margin_call=(
                MarginCallConfig(
                    enabled=payload.margin_call.enabled,
                    level=coerce_decimal(payload.margin_call.level, field_name="margin_call.level"),
                )
                if payload.margin_call is not None
                else None
            ),
            stop_out=(
                StopOutConfig(
                    enabled=payload.stop_out.enabled,
                    level=coerce_decimal(payload.stop_out.level, field_name="stop_out.level"),
                    order=payload.stop_out.order,
                    cancel_pending_orders=payload.stop_out.cancel_pending_orders,
                )
                if payload.stop_out is not None
                else None
            ),
            risk=_build_risk_config(payload.risk),
            challenge=_build_challenge_config(payload.challenge),
            daily_anchor=payload.daily_anchor,
            default_break_even=_break_even_from_input(payload.default_break_even),
            default_trailing_stop=_trailing_from_input(payload.default_trailing_stop),
            label=payload.label,
            equity_sample_interval_seconds=payload.equity_sample_interval_seconds,
            money_decimals=payload.money_decimals,
        )
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)


def _override_account_config(
    base: AccountConfig, payload: TradingResetRequest
) -> AccountConfig:
    try:
        return AccountConfig(
            starting_balance=(
                coerce_decimal(payload.starting_balance, field_name="starting_balance")
                if payload.starting_balance is not None
                else base.starting_balance
            ),
            currency=payload.currency if payload.currency is not None else base.currency,
            leverage=payload.leverage if payload.leverage is not None else base.leverage,
            mode=payload.mode if payload.mode is not None else base.mode,
            intrabar_policy=(
                payload.intrabar_policy
                if payload.intrabar_policy is not None
                else base.intrabar_policy
            ),
            conversion_rates=(
                {
                    k: coerce_decimal(v, field_name=f"conversion_rates[{k}]")
                    for k, v in payload.conversion_rates.items()
                }
                if payload.conversion_rates is not None
                else dict(base.conversion_rates)
            ),
            spread_model=(
                _build_spread_model(payload.spread)
                if payload.spread is not None
                else base.spread_model
            ),
            commission_model=(
                _build_commission_model(payload.commission)
                if payload.commission is not None
                else base.commission_model
            ),
            slippage_model=(
                _build_slippage_model(payload.slippage)
                if payload.slippage is not None
                else base.slippage_model
            ),
            swap_config=(
                _build_swap_config(payload.swap)
                if payload.swap is not None
                else base.swap_config
            ),
            margin_price_basis=(
                payload.margin_price_basis
                if payload.margin_price_basis is not None
                else base.margin_price_basis
            ),
            margin_call=(
                MarginCallConfig(
                    enabled=payload.margin_call.enabled,
                    level=coerce_decimal(payload.margin_call.level, field_name="margin_call.level"),
                )
                if payload.margin_call is not None
                else base.margin_call
            ),
            stop_out=(
                StopOutConfig(
                    enabled=payload.stop_out.enabled,
                    level=coerce_decimal(payload.stop_out.level, field_name="stop_out.level"),
                    order=payload.stop_out.order,
                    cancel_pending_orders=payload.stop_out.cancel_pending_orders,
                )
                if payload.stop_out is not None
                else base.stop_out
            ),
            risk=_build_risk_config(payload.risk) if payload.risk is not None else base.risk,
            challenge=(
                _build_challenge_config(payload.challenge)
                if payload.challenge is not None
                else base.challenge
            ),
            daily_anchor=base.daily_anchor,
            default_break_even=base.default_break_even,
            default_trailing_stop=base.default_trailing_stop,
            label=payload.label if payload.label is not None else base.label,
            equity_sample_interval_seconds=base.equity_sample_interval_seconds,
            money_decimals=base.money_decimals,
        )
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)


@router.post("/attach", response_model=TradingStateResponse)
async def attach_trading(
    request: Request, payload: TradingAttachRequest
) -> TradingStateResponse:
    """Attach a TradingRuntime to an active replay session cleanly."""
    manager = _get_trading_manager(request)
    cfg = _build_account_config_from_attach(payload)
    rt = await manager.attach(replay_id=payload.replay_id, account_config=cfg)
    return TradingStateResponse.model_validate(rt.build_state_payload())


@router.post("/reset", response_model=TradingStateResponse)
async def reset_trading(
    request: Request, payload: TradingResetRequest
) -> TradingStateResponse:
    """Reset the active trading runtime or acknowledge stale market data."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(payload.replay_id)
    rt = manager.get_runtime(rid)
    if payload.acknowledge_stale_only:
        state_dict = await rt.acknowledge_stale()
        return TradingStateResponse.model_validate(state_dict)
    override_cfg = _override_account_config(rt.engine.config, payload)
    state_dict = await rt.reset(account_config=override_cfg)
    return TradingStateResponse.model_validate(state_dict)


@router.post("/detach", response_model=TradingDetachResponse)
async def detach_trading(
    request: Request, payload: TradingSessionRef | None = None
) -> TradingDetachResponse:
    """Detach TradingRuntime cleanly from its ReplayEngine."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(payload.replay_id if payload else None)
    state_dict = await manager.detach(rid)
    return TradingDetachResponse(
        detached=True, state=TradingStateResponse.model_validate(state_dict)
    )


@router.post("/finish", response_model=TradingFinishResponse)
async def finish_trading_session(
    request: Request, payload: TradingFinishRequest
) -> TradingFinishResponse:
    """Finalize trading session, optionally flattening open trades & returning final report."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(payload.replay_id)
    rt = manager.get_runtime(rid)
    summary = await rt.finish_session(
        close_open_positions=payload.close_open_positions,
        cancel_pending_orders=payload.cancel_pending_orders,
    )
    hist_raw = summary["history"]
    return TradingFinishResponse.model_validate(
        {
            "runtime_id": summary["runtime_id"],
            "replay_id": summary["replay_id"],
            "status": summary["status"],
            "account": summary["account"],
            "history": {
                "runtime_id": summary["runtime_id"],
                "replay_id": summary["replay_id"],
                "closed_positions": hist_raw["closed_positions"],
                "orders": hist_raw["orders"],
            },
            "equity_curve": summary["equity_curve"],
            "events": summary["events"],
        }
    )


@router.get("/state", response_model=TradingStateResponse)
async def get_trading_state(
    request: Request,
    replay_id: Annotated[str | None, Query()] = None,
) -> TradingStateResponse:
    """Return current complete account, position, order, and runtime state."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(replay_id)
    rt = manager.get_runtime(rid)
    return TradingStateResponse.model_validate(rt.build_state_payload())


@router.post("/orders", response_model=PlaceOrderResponse)
async def place_order(
    request: Request, payload: PlaceOrderRequest
) -> PlaceOrderResponse:
    """Place a market or pending order atomically against current revealed replay bar."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(payload.replay_id)
    rt = manager.get_runtime(rid)
    sym = payload.symbol.strip().upper() if payload.symbol else rt.symbol

    params: dict[str, Any] = {
        "symbol": sym,
        "side": payload.side.value,
        "order_type": payload.order_type.value,
        "volume": str(payload.volume),
        "price": str(payload.price) if payload.price is not None else None,
        "stop_price": str(payload.stop_price) if payload.stop_price is not None else None,
        "limit_price": str(payload.limit_price) if payload.limit_price is not None else None,
        "sl": str(payload.sl) if payload.sl is not None else None,
        "tp": str(payload.tp) if payload.tp is not None else None,
        "time_in_force": payload.time_in_force.value,
        "expire_time": (
            payload.expire_time.isoformat() if payload.expire_time is not None else None
        ),
        "trailing_stop": (
            _trailing_from_input(payload.trailing_stop).to_dict()  # type: ignore[union-attr]
            if payload.trailing_stop is not None
            else None
        ),
        "break_even": (
            _break_even_from_input(payload.break_even).to_dict()  # type: ignore[union-attr]
            if payload.break_even is not None
            else None
        ),
        "tag": payload.tag,
        "comment": payload.comment,
    }
    try:
        ord_res = cast(
            Order, await rt.execute_command(TradingCommandType.PLACE_ORDER, params)
        )
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)

    if ord_res.status == OrderStatus.REJECTED:
        code = ord_res.reject_code or EngineErrorCode.INVALID_ORDER
        _raise_engine_error(
            code,
            ord_res.reject_reason or "Order rejected.",
            details={"order_id": ord_res.id, "symbol": ord_res.symbol},
        )
    return PlaceOrderResponse.model_validate(
        {
            "order": ord_res.to_dict(),
            "state": rt.build_state_payload(),
        }
    )


async def _run_action_command(
    *,
    request: Request,
    replay_id: str | None,
    command_type: TradingCommandType,
    params: dict[str, Any],
    fallback_code: EngineErrorCode,
    fallback_message: str,
    details: dict[str, Any] | None = None,
    extra_order_ids: list[str] | None = None,
) -> TradingActionResponse:
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(replay_id)
    rt = manager.get_runtime(rid)
    try:
        res = cast(ActionResult, await rt.execute_command(command_type, params))
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)
    if not res.ok:
        _raise_engine_error(
            res.error_code or fallback_code,
            res.error_message or fallback_message,
            details=details,
        )
    order_ids = list(extra_order_ids) if extra_order_ids else (
        [res.order_id] if res.order_id is not None else []
    )
    return TradingActionResponse.model_validate(
        {
            "ok": True,
            "order_ids": order_ids,
            "position_ids": list(res.position_ids),
            "realized_pnl": decimal_to_str(res.realized_pnl),
            "state": rt.build_state_payload(),
        }
    )


@router.post("/orders/link", response_model=TradingActionResponse)
async def link_orders_oco(
    request: Request, payload: LinkOrdersRequest
) -> TradingActionResponse:
    """Link 2+ resting pending orders into an OCO group."""
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id,
        command_type=TradingCommandType.LINK_ORDERS,
        params={
            "order_ids": list(payload.order_ids),
            "cancel_on_manual_cancel": payload.cancel_on_manual_cancel,
        },
        fallback_code=EngineErrorCode.OCO_CONFLICT,
        fallback_message="Failed to link OCO orders.",
        extra_order_ids=list(payload.order_ids),
    )


@router.patch("/orders/{order_id}", response_model=TradingActionResponse)
async def modify_pending_order(
    request: Request, order_id: str, payload: ModifyOrderRequest
) -> TradingActionResponse:
    """Modify resting pending order price/triggers/SL/TP cleanly."""
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id,
        command_type=TradingCommandType.MODIFY_ORDER,
        params={
            "order_id": order_id,
            "price": str(payload.price) if payload.price is not None else None,
            "stop_price": str(payload.stop_price) if payload.stop_price is not None else None,
            "limit_price": str(payload.limit_price) if payload.limit_price is not None else None,
            "sl": str(payload.sl) if payload.sl is not None else None,
            "tp": str(payload.tp) if payload.tp is not None else None,
            "clear_sl": payload.clear_sl,
            "clear_tp": payload.clear_tp,
        },
        fallback_code=EngineErrorCode.INVALID_ORDER,
        fallback_message="Failed to modify order.",
        details={"order_id": order_id},
    )


@router.delete("/orders/{order_id}", response_model=TradingActionResponse)
async def cancel_pending_order(
    request: Request,
    order_id: str,
    replay_id: Annotated[str | None, Query()] = None,
) -> TradingActionResponse:
    """Cancel a resting pending order cleanly."""
    return await _run_action_command(
        request=request,
        replay_id=replay_id,
        command_type=TradingCommandType.CANCEL_ORDER,
        params={"order_id": order_id},
        fallback_code=EngineErrorCode.ORDER_NOT_PENDING,
        fallback_message="Failed to cancel order.",
        details={"order_id": order_id},
    )


@router.post("/positions/close-all", response_model=TradingActionResponse)
async def close_all_positions(
    request: Request, payload: CloseAllPositionsRequest | None = None
) -> TradingActionResponse:
    """Close all currently open positions atomically."""
    sym = payload.symbol.strip().upper() if (payload and payload.symbol) else None
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id if payload else None,
        command_type=TradingCommandType.CLOSE_ALL,
        params={"symbol": sym},
        fallback_code=EngineErrorCode.ACCOUNT_LOCKED,
        fallback_message="Failed to close all positions.",
    )


@router.post("/positions/{position_id}/close", response_model=TradingActionResponse)
async def close_position(
    request: Request,
    position_id: str,
    payload: ClosePositionRequest | None = None,
) -> TradingActionResponse:
    """Close an open position (full or partial volume)."""
    vol_str = (
        str(payload.volume) if (payload is not None and payload.volume is not None) else None
    )
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id if payload else None,
        command_type=TradingCommandType.CLOSE_POSITION,
        params={"position_id": position_id, "volume": vol_str},
        fallback_code=EngineErrorCode.POSITION_NOT_OPEN,
        fallback_message="Failed to close position.",
        details={"position_id": position_id},
    )


@router.post("/positions/{position_id}/reverse", response_model=TradingActionResponse)
async def reverse_position(
    request: Request,
    position_id: str,
    payload: ReversePositionRequest | None = None,
) -> TradingActionResponse:
    """Atomically close and flip an open position to the opposite side."""
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id if payload else None,
        command_type=TradingCommandType.REVERSE_POSITION,
        params={
            "position_id": position_id,
            "sl": str(payload.sl) if (payload and payload.sl is not None) else None,
            "tp": str(payload.tp) if (payload and payload.tp is not None) else None,
        },
        fallback_code=EngineErrorCode.INSUFFICIENT_MARGIN,
        fallback_message="Failed to reverse position.",
        details={"position_id": position_id},
    )


@router.patch("/positions/{position_id}", response_model=TradingActionResponse)
async def modify_position(
    request: Request, position_id: str, payload: ModifyPositionRequest
) -> TradingActionResponse:
    """Update SL/TP/trailing-stop/break-even rule on an open position."""
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id,
        command_type=TradingCommandType.MODIFY_POSITION,
        params={
            "position_id": position_id,
            "sl": str(payload.sl) if payload.sl is not None else None,
            "tp": str(payload.tp) if payload.tp is not None else None,
            "clear_sl": payload.clear_sl,
            "clear_tp": payload.clear_tp,
            "trailing_stop": (
                _trailing_from_input(payload.trailing_stop).to_dict()  # type: ignore[union-attr]
                if payload.trailing_stop is not None
                else None
            ),
            "clear_trailing_stop": payload.clear_trailing_stop,
            "break_even": (
                _break_even_from_input(payload.break_even).to_dict()  # type: ignore[union-attr]
                if payload.break_even is not None
                else None
            ),
            "clear_break_even": payload.clear_break_even,
        },
        fallback_code=EngineErrorCode.INVALID_STOP_LOSS,
        fallback_message="Failed to modify position.",
        details={"position_id": position_id},
    )


@router.post("/positions/{position_id}/break-even", response_model=TradingActionResponse)
async def move_position_break_even(
    request: Request,
    position_id: str,
    payload: MoveBreakEvenRequest | None = None,
) -> TradingActionResponse:
    """Manually move SL to break-even (+ optional offset/cost buffer)."""
    req = payload or MoveBreakEvenRequest()
    return await _run_action_command(
        request=request,
        replay_id=payload.replay_id if payload else None,
        command_type=TradingCommandType.MOVE_TO_BREAK_EVEN,
        params={
            "position_id": position_id,
            "offset": str(req.offset),
            "offset_unit": req.offset_unit.value,
            "account_for_costs": req.account_for_costs,
        },
        fallback_code=EngineErrorCode.INVALID_STOP_LOSS,
        fallback_message="Failed to move position to break-even.",
        details={"position_id": position_id},
    )


@router.get("/events", response_model=TradingEventsResponse)
async def get_trading_events(
    request: Request,
    replay_id: Annotated[str | None, Query()] = None,
    since_seq: Annotated[int, Query(ge=0)] = 0,
) -> TradingEventsResponse:
    """Return engine events strictly after `since_seq` with `bar_close_utc` projection."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(replay_id)
    rt = manager.get_runtime(rid)
    return TradingEventsResponse.model_validate(
        {
            "runtime_id": rt.runtime_id,
            "replay_id": rt.replay_id,
            "events": rt.get_events(since_seq=since_seq),
        }
    )


@router.get("/equity", response_model=TradingEquityResponse)
async def get_trading_equity(
    request: Request,
    replay_id: Annotated[str | None, Query()] = None,
) -> TradingEquityResponse:
    """Return recorded equity curve series."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(replay_id)
    rt = manager.get_runtime(rid)
    return TradingEquityResponse.model_validate(
        {
            "runtime_id": rt.runtime_id,
            "replay_id": rt.replay_id,
            "points": rt.get_equity_curve(),
        }
    )


@router.get("/history", response_model=TradingHistoryResponse)
async def get_trading_history(
    request: Request,
    replay_id: Annotated[str | None, Query()] = None,
    symbol: Annotated[str | None, Query()] = None,
    start_utc: Annotated[datetime | None, Query()] = None,
    end_utc: Annotated[datetime | None, Query()] = None,
    outcome: Annotated[str | None, Query()] = None,
) -> TradingHistoryResponse:
    """Return closed positions (with costs, MAE/MFE, R-multiple) and order history."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(replay_id)
    rt = manager.get_runtime(rid)
    norm_s = ensure_utc(start_utc, assume_utc_if_naive=False) if start_utc is not None else None
    norm_e = ensure_utc(end_utc, assume_utc_if_naive=False) if end_utc is not None else None
    hist = rt.get_history(symbol=symbol, start_utc=norm_s, end_utc=norm_e, outcome=outcome)
    return TradingHistoryResponse.model_validate(
        {
            "runtime_id": rt.runtime_id,
            "replay_id": rt.replay_id,
            "closed_positions": hist["closed_positions"],
            "orders": hist["orders"],
        }
    )


@router.post("/preview", response_model=TradingPreviewResponse)
async def preview_order_or_edit(
    request: Request, payload: TradingPreviewRequest
) -> TradingPreviewResponse:
    """Zero-side-effect margin, cost, P&L at SL/TP, R:R, and validation check."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(payload.replay_id)
    rt = manager.get_runtime(rid)
    try:
        if payload.position_id is not None:
            res = rt.preview_position_modify(
                payload.position_id,
                sl=payload.sl,
                tp=payload.tp,
                clear_sl=payload.clear_sl,
                clear_tp=payload.clear_tp,
            )
        else:
            sym = payload.symbol.strip().upper() if payload.symbol else rt.symbol
            res = rt.preview_order(
                symbol=sym,
                side=payload.side,
                order_type=payload.order_type,
                volume=payload.volume,
                price=payload.price,
                stop_price=payload.stop_price,
                limit_price=payload.limit_price,
                sl=payload.sl,
                tp=payload.tp,
                time_in_force=payload.time_in_force,
                expire_time=payload.expire_time,
            )
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)

    return TradingPreviewResponse(
        valid=res.valid,
        rejection_code=res.rejection_code.value if res.rejection_code else None,
        rejection_reason=res.rejection_reason,
        symbol=res.symbol,
        action=res.action,
        side=res.side,
        order_type=res.order_type,
        volume=decimal_to_str(res.volume) or "0",
        entry_price=decimal_to_str(res.entry_price),
        sl=decimal_to_str(res.sl),
        tp=decimal_to_str(res.tp),
        current_bid=decimal_to_str(res.current_bid),
        current_ask=decimal_to_str(res.current_ask),
        spread_price=decimal_to_str(res.spread_price) or "0",
        required_margin=decimal_to_str(res.required_margin) or "0.00",
        projected_used_margin=decimal_to_str(res.projected_used_margin) or "0.00",
        free_margin_after=decimal_to_str(res.free_margin_after) or "0.00",
        margin_level_after=decimal_to_str(res.margin_level_after),
        estimated_open_commission=decimal_to_str(res.estimated_open_commission) or "0.00",
        estimated_spread_cost=decimal_to_str(res.estimated_spread_cost) or "0.00",
        pnl_at_sl=decimal_to_str(res.pnl_at_sl),
        pnl_at_tp=decimal_to_str(res.pnl_at_tp),
        risk_reward_ratio=decimal_to_str(res.risk_reward_ratio),
        pip_value=decimal_to_str(res.pip_value) or "0.00",
        pip_value_per_lot=decimal_to_str(res.pip_value_per_lot) or "0.00",
        sl_pips=decimal_to_str(res.sl_pips),
        tp_pips=decimal_to_str(res.tp_pips),
    )


@router.post("/risk-calc", response_model=RiskCalcResponse)
async def calculate_risk_sizing(
    request: Request, payload: RiskCalcRequest
) -> RiskCalcResponse:
    """Compute floored & clamped lot size for risk % or money and SL distance."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(payload.replay_id)
    rt = manager.get_runtime(rid)
    sym = payload.symbol.strip().upper() if payload.symbol else rt.symbol
    try:
        res = rt.calculate_risk_size(
            symbol=sym,
            risk_percent=payload.risk_percent,
            risk_amount=payload.risk_amount,
            risk_basis=payload.risk_basis,
            sl_distance=payload.sl_distance,
            sl_unit=payload.sl_unit,
            entry_price=payload.entry_price,
            sl_price=payload.sl_price,
        )
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)

    return RiskCalcResponse(
        symbol=res.symbol,
        account_currency=res.account_currency,
        risk_basis=res.risk_basis,
        basis_amount=decimal_to_str(res.basis_amount) or "0.00",
        target_risk_amount=decimal_to_str(res.target_risk_amount) or "0.00",
        sl_distance_price=decimal_to_str(res.sl_distance_price) or "0",
        sl_pips=decimal_to_str(res.sl_pips) or "0",
        raw_volume=decimal_to_str(res.raw_volume) or "0",
        stepped_volume=decimal_to_str(res.stepped_volume) or "0",
        suggested_volume=decimal_to_str(res.suggested_volume) or "0",
        actual_risk_amount=decimal_to_str(res.actual_risk_amount) or "0.00",
        actual_risk_percent=decimal_to_str(res.actual_risk_percent) or "0.00",
        pip_value_per_lot=decimal_to_str(res.pip_value_per_lot) or "0.00",
        pip_value_at_volume=decimal_to_str(res.pip_value_at_volume) or "0.00",
        clamped=res.clamped,
        clamp_note=res.clamp_note,
    )


@router.get("/quote", response_model=TradingQuoteResponse)
async def get_trading_quote(
    request: Request,
    replay_id: Annotated[str | None, Query()] = None,
    symbol: Annotated[str | None, Query()] = None,
) -> TradingQuoteResponse:
    """Return current bid/ask/spread/pip specifications for active replay symbol."""
    manager = _get_trading_manager(request)
    rid = manager.resolve_replay_id(replay_id)
    rt = manager.get_runtime(rid)
    try:
        q = rt.get_quote(symbol)
    except EngineError as exc:
        _raise_engine_error(exc.code, exc.message, details=exc.details)

    return TradingQuoteResponse(
        symbol=q.symbol,
        time_utc=q.time_utc,
        bid=decimal_to_str(q.bid),
        ask=decimal_to_str(q.ask),
        spread_price=decimal_to_str(q.spread_price) or "0",
        spread_pips=decimal_to_str(q.spread_pips) or "0",
        pip_value_per_lot=decimal_to_str(q.pip_value_per_lot) or "0.00",
        contract_size=decimal_to_str(q.contract_size) or "1",
        digits=q.digits,
        pip_size=decimal_to_str(q.pip_size) or "0.01",
        tick_size=decimal_to_str(q.tick_size) or "0.01",
        tick_value=decimal_to_str(q.tick_value) or "1",
        lot_min=decimal_to_str(q.lot_min) or "0.01",
        lot_max=decimal_to_str(q.lot_max) or "100",
        lot_step=decimal_to_str(q.lot_step) or "0.01",
        base_currency=q.base_currency,
        quote_currency=q.quote_currency,
        margin_currency=q.margin_currency,
    )
