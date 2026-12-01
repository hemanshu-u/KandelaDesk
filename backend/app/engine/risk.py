"""Headless risk limits and prop-style challenge evaluation configs for Phase 4B."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Any, Protocol, runtime_checkable

from app.core.anchors import DailyCandleAnchor, parse_daily_candle_anchor
from app.engine.errors import EngineConfigError, EngineErrorCode
from app.engine.models import (
    ZERO,
    AccountState,
    DecimalLike,
    Position,
    coerce_decimal,
    decimal_to_str,
    optional_decimal_from_dict,
)

_HUNDRED = Decimal("100")


class DailyLossBasis(StrEnum):
    """Reference metric for daily loss limits."""

    BALANCE = "balance"
    EQUITY = "equity"
    PERCENT = "percent"


class DrawdownMode(StrEnum):
    """Reference watermark mode for maximum total drawdown limits."""

    STATIC = "static"
    TRAILING = "trailing"


class BreachResponse(StrEnum):
    """Action taken when a hard risk rule is breached."""

    BLOCK_NEW_ORDERS = "block_new_orders"
    CLOSE_ALL_AND_LOCK = "close_all_and_lock"


class ChallengeLockAction(StrEnum):
    """Action on open positions when a challenge ends."""

    CLOSE_ALL = "close_all"
    FREEZE = "freeze"


@runtime_checkable
class ConsistencyRuleHook(Protocol):
    """Optional pluggable hook evaluated alongside challenge pass criteria."""

    @property
    def name(self) -> str:
        """Identifier name for serialization / diagnostics."""
        ...

    def check_passed(
        self,
        *,
        state: AccountState,
        closed_positions: list[Position],
        daily_pnls: dict[date, Decimal],
    ) -> bool:
        """Return True if consistency requirements are satisfied."""
        ...

    def to_dict(self) -> dict[str, Any]:
        """Serialize hook configuration cleanly."""
        ...


@dataclass(frozen=True, slots=True)
class MaxSingleDayProfitShareHook:
    """Built-in consistency hook capping any single day's share of total positive profit."""

    max_share_percent: Decimal
    name: str = "max_single_day_share"

    def __post_init__(self) -> None:
        pct = coerce_decimal(
            self.max_share_percent, field_name="consistency.max_share_percent"
        )
        if pct <= ZERO or pct > _HUNDRED:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"consistency.max_share_percent must be in (0, 100], got {pct}.",
            )
        object.__setattr__(self, "max_share_percent", pct)

    def check_passed(
        self,
        *,
        state: AccountState,
        closed_positions: list[Position],
        daily_pnls: dict[date, Decimal],
    ) -> bool:
        """Return True when no single trading day accounts for > max_share_percent of net profit."""
        total_profit = state.equity - (
            state.balance - state.net_realized_pnl
        )  # equity - starting_balance
        if total_profit <= ZERO:
            return False
        limit = (total_profit * self.max_share_percent) / _HUNDRED
        return all(day_pnl <= limit for day_pnl in daily_pnls.values())

    def to_dict(self) -> dict[str, Any]:
        """Serialize MaxSingleDayProfitShareHook."""
        return {
            "type": self.name,
            "max_share_percent": decimal_to_str(self.max_share_percent),
        }


def consistency_hook_from_dict(payload: dict[str, Any] | None) -> ConsistencyRuleHook | None:
    """Reconstruct built-in ConsistencyRuleHook from serialized dict."""
    if payload is None:
        return None
    kind = str(payload.get("type", "")).lower()
    if kind == "max_single_day_share":
        return MaxSingleDayProfitShareHook(
            max_share_percent=coerce_decimal(
                payload["max_share_percent"], field_name="consistency.max_share_percent"
            )
        )
    raise EngineConfigError(
        EngineErrorCode.SERIALIZATION_ERROR,
        f"Unknown consistency hook type: {kind!r}",
    )


def _positive_optional(raw: DecimalLike | None, *, field_name: str) -> Decimal | None:
    if raw is None:
        return None
    val = coerce_decimal(raw, field_name=field_name)
    if val <= ZERO:
        raise EngineConfigError(
            EngineErrorCode.INVALID_CONFIG,
            f"{field_name} must be positive, got {val}.",
        )
    return val


@dataclass(frozen=True, slots=True)
class RiskConfig:
    """Hard account risk limits checked pre-trade and on every bar progression."""

    max_open_positions: int | None = None
    max_lot_per_order: Decimal | None = None
    max_total_lots: Decimal | None = None
    max_daily_loss: Decimal | None = None
    daily_loss_basis: DailyLossBasis = DailyLossBasis.EQUITY
    max_total_drawdown: Decimal | None = None
    total_drawdown_is_percent: bool = False
    drawdown_mode: DrawdownMode = DrawdownMode.STATIC
    breach_response: BreachResponse = BreachResponse.CLOSE_ALL_AND_LOCK
    daily_anchor: DailyCandleAnchor | None = None

    def __post_init__(self) -> None:
        if self.max_open_positions is not None and int(self.max_open_positions) < 1:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"max_open_positions must be >= 1, got {self.max_open_positions}.",
            )
        if self.max_open_positions is not None:
            object.__setattr__(self, "max_open_positions", int(self.max_open_positions))
        object.__setattr__(
            self,
            "max_lot_per_order",
            _positive_optional(self.max_lot_per_order, field_name="risk.max_lot_per_order"),
        )
        object.__setattr__(
            self,
            "max_total_lots",
            _positive_optional(self.max_total_lots, field_name="risk.max_total_lots"),
        )
        basis = DailyLossBasis(self.daily_loss_basis)
        object.__setattr__(self, "daily_loss_basis", basis)
        daily_val = _positive_optional(self.max_daily_loss, field_name="risk.max_daily_loss")
        if daily_val is not None and basis == DailyLossBasis.PERCENT and daily_val > _HUNDRED:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Percent max_daily_loss must be <= 100, got {daily_val}.",
            )
        object.__setattr__(self, "max_daily_loss", daily_val)

        dd_val = _positive_optional(
            self.max_total_drawdown, field_name="risk.max_total_drawdown"
        )
        if dd_val is not None and self.total_drawdown_is_percent and dd_val > _HUNDRED:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Percent max_total_drawdown must be <= 100, got {dd_val}.",
            )
        object.__setattr__(self, "max_total_drawdown", dd_val)
        object.__setattr__(self, "drawdown_mode", DrawdownMode(self.drawdown_mode))
        object.__setattr__(self, "breach_response", BreachResponse(self.breach_response))

    def to_dict(self) -> dict[str, Any]:
        """Serialize RiskConfig cleanly."""
        return {
            "max_open_positions": self.max_open_positions,
            "max_lot_per_order": decimal_to_str(self.max_lot_per_order),
            "max_total_lots": decimal_to_str(self.max_total_lots),
            "max_daily_loss": decimal_to_str(self.max_daily_loss),
            "daily_loss_basis": self.daily_loss_basis.value,
            "max_total_drawdown": decimal_to_str(self.max_total_drawdown),
            "total_drawdown_is_percent": self.total_drawdown_is_percent,
            "drawdown_mode": self.drawdown_mode.value,
            "breach_response": self.breach_response.value,
            "daily_anchor": (
                {"tz": self.daily_anchor.tz, "time": self.daily_anchor.time}
                if self.daily_anchor
                else None
            ),
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> RiskConfig:
        """Reconstruct RiskConfig from dict."""
        raw_anchor = payload.get("daily_anchor")
        return cls(
            max_open_positions=payload.get("max_open_positions"),
            max_lot_per_order=optional_decimal_from_dict(
                payload.get("max_lot_per_order"), field_name="risk.max_lot_per_order"
            ),
            max_total_lots=optional_decimal_from_dict(
                payload.get("max_total_lots"), field_name="risk.max_total_lots"
            ),
            max_daily_loss=optional_decimal_from_dict(
                payload.get("max_daily_loss"), field_name="risk.max_daily_loss"
            ),
            daily_loss_basis=DailyLossBasis(
                str(payload.get("daily_loss_basis", DailyLossBasis.EQUITY.value))
            ),
            max_total_drawdown=optional_decimal_from_dict(
                payload.get("max_total_drawdown"), field_name="risk.max_total_drawdown"
            ),
            total_drawdown_is_percent=bool(payload.get("total_drawdown_is_percent", False)),
            drawdown_mode=DrawdownMode(
                str(payload.get("drawdown_mode", DrawdownMode.STATIC.value))
            ),
            breach_response=BreachResponse(
                str(payload.get("breach_response", BreachResponse.CLOSE_ALL_AND_LOCK.value))
            ),
            daily_anchor=parse_daily_candle_anchor(raw_anchor) if raw_anchor else None,
        )


@dataclass(frozen=True, slots=True)
class ChallengeConfig:
    """Prop-firm style challenge evaluation configuration (off/disabled by default)."""

    enabled: bool = True
    profit_target: Decimal | None = None
    profit_target_is_percent: bool = False
    max_daily_loss: Decimal | None = None
    daily_loss_basis: DailyLossBasis = DailyLossBasis.EQUITY
    max_total_loss: Decimal | None = None
    total_loss_is_percent: bool = False
    min_trading_days: int = 0
    time_limit_days: int | None = None
    breach_position_action: ChallengeLockAction = ChallengeLockAction.CLOSE_ALL
    consistency_hook: ConsistencyRuleHook | None = None
    daily_anchor: DailyCandleAnchor | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "profit_target",
            _positive_optional(self.profit_target, field_name="challenge.profit_target"),
        )
        basis = DailyLossBasis(self.daily_loss_basis)
        object.__setattr__(self, "daily_loss_basis", basis)
        daily_val = _positive_optional(
            self.max_daily_loss, field_name="challenge.max_daily_loss"
        )
        if daily_val is not None and basis == DailyLossBasis.PERCENT and daily_val > _HUNDRED:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Percent challenge max_daily_loss must be <= 100, got {daily_val}.",
            )
        object.__setattr__(self, "max_daily_loss", daily_val)
        total_val = _positive_optional(
            self.max_total_loss, field_name="challenge.max_total_loss"
        )
        if total_val is not None and self.total_loss_is_percent and total_val > _HUNDRED:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"Percent challenge max_total_loss must be <= 100, got {total_val}.",
            )
        object.__setattr__(self, "max_total_loss", total_val)
        if int(self.min_trading_days) < 0:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"min_trading_days must be >= 0, got {self.min_trading_days}.",
            )
        object.__setattr__(self, "min_trading_days", int(self.min_trading_days))
        if self.time_limit_days is not None and int(self.time_limit_days) < 1:
            raise EngineConfigError(
                EngineErrorCode.INVALID_CONFIG,
                f"time_limit_days must be >= 1, got {self.time_limit_days}.",
            )
        if self.time_limit_days is not None:
            object.__setattr__(self, "time_limit_days", int(self.time_limit_days))
        object.__setattr__(
            self, "breach_position_action", ChallengeLockAction(self.breach_position_action)
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize ChallengeConfig cleanly."""
        return {
            "enabled": self.enabled,
            "profit_target": decimal_to_str(self.profit_target),
            "profit_target_is_percent": self.profit_target_is_percent,
            "max_daily_loss": decimal_to_str(self.max_daily_loss),
            "daily_loss_basis": self.daily_loss_basis.value,
            "max_total_loss": decimal_to_str(self.max_total_loss),
            "total_loss_is_percent": self.total_loss_is_percent,
            "min_trading_days": self.min_trading_days,
            "time_limit_days": self.time_limit_days,
            "breach_position_action": self.breach_position_action.value,
            "consistency_hook": (
                self.consistency_hook.to_dict() if self.consistency_hook is not None else None
            ),
            "daily_anchor": (
                {"tz": self.daily_anchor.tz, "time": self.daily_anchor.time}
                if self.daily_anchor
                else None
            ),
        }

    @classmethod
    def from_dict(
        cls,
        payload: dict[str, Any],
        *,
        consistency_hook: ConsistencyRuleHook | None = None,
    ) -> ChallengeConfig:
        """Reconstruct ChallengeConfig from dict."""
        raw_anchor = payload.get("daily_anchor")
        resolved_hook = (
            consistency_hook
            if consistency_hook is not None
            else consistency_hook_from_dict(payload.get("consistency_hook"))
        )
        return cls(
            enabled=bool(payload.get("enabled", True)),
            profit_target=optional_decimal_from_dict(
                payload.get("profit_target"), field_name="challenge.profit_target"
            ),
            profit_target_is_percent=bool(payload.get("profit_target_is_percent", False)),
            max_daily_loss=optional_decimal_from_dict(
                payload.get("max_daily_loss"), field_name="challenge.max_daily_loss"
            ),
            daily_loss_basis=DailyLossBasis(
                str(payload.get("daily_loss_basis", DailyLossBasis.EQUITY.value))
            ),
            max_total_loss=optional_decimal_from_dict(
                payload.get("max_total_loss"), field_name="challenge.max_total_loss"
            ),
            total_loss_is_percent=bool(payload.get("total_loss_is_percent", False)),
            min_trading_days=int(payload.get("min_trading_days", 0)),
            time_limit_days=payload.get("time_limit_days"),
            breach_position_action=ChallengeLockAction(
                str(payload.get("breach_position_action", ChallengeLockAction.CLOSE_ALL.value))
            ),
            consistency_hook=resolved_hook,
            daily_anchor=parse_daily_candle_anchor(raw_anchor) if raw_anchor else None,
        )
