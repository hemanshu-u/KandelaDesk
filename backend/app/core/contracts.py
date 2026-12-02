"""Placeholder contracts for later phases (AlertRule lives here until Phase 9)."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Protocol, runtime_checkable

from pydantic import BaseModel, Field


class AlertConditionType(StrEnum):
    """Supported alert evaluation conditions (Phase 9 implementation)."""

    CROSS_ABOVE = "cross_above"
    CROSS_BELOW = "cross_below"
    CROSSING = "crossing"
    GREATER_THAN = "greater_than"
    LESS_THAN = "less_than"


class AlertRule(BaseModel):
    """Contract describing a price or indicator alert rule (implemented in Phase 9)."""

    rule_id: str
    symbol: str
    condition: AlertConditionType
    threshold: float
    enabled: bool = True
    once_per_bar: bool = True
    message: str = ""
    created_at_utc: datetime | None = Field(default=None)


@runtime_checkable
class AlertEvaluator(Protocol):
    """Boundary interface for evaluating alert rules against market bars (Phase 9)."""

    def evaluate(self, rule: AlertRule, price: float, bar_time_utc: datetime) -> bool:
        """Return True if the alert condition triggers for the given price and UTC bar time."""
        ...
