"""TradingEngine contract shared across manual replay, strategies, and live/paper modes."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Protocol, runtime_checkable

from pydantic import BaseModel, Field


class OrderSide(StrEnum):
    """Trade direction."""

    BUY = "buy"
    SELL = "sell"


class OrderType(StrEnum):
    """Supported order execution types."""

    MARKET = "market"
    LIMIT = "limit"
    STOP = "stop"
    STOP_LIMIT = "stop_limit"


class OrderRequest(BaseModel):
    """Instrument-agnostic order ticket submitted to the trading engine (Phase 4)."""

    symbol: str
    side: OrderSide
    order_type: OrderType
    lots: float = Field(gt=0.0)
    limit_price: float | None = None
    stop_price: float | None = None
    stop_loss: float | None = None
    take_profit: float | None = None
    comment: str = ""


class PositionSnapshot(BaseModel):
    """Open position representation returned by the trading engine."""

    position_id: str
    symbol: str
    side: OrderSide
    lots: float
    entry_price: float
    opened_at_utc: datetime
    stop_loss: float | None = None
    take_profit: float | None = None
    unrealized_pnl: float = 0.0


class AccountSnapshot(BaseModel):
    """Account balance, equity, margin, and currency snapshot."""

    account_currency: str
    balance: float
    equity: float
    used_margin: float
    free_margin: float
    updated_at_utc: datetime


@runtime_checkable
class TradingEngine(Protocol):
    """Unified order and account execution contract (implemented in Phase 4)."""

    def get_account(self) -> AccountSnapshot:
        """Return current simulated account metrics."""
        ...

    def get_positions(self) -> list[PositionSnapshot]:
        """Return all open positions."""
        ...

    def place_order(self, order: OrderRequest, execution_time_utc: datetime) -> str:
        """Validate and submit an order, returning its engine-assigned order/position ID."""
        ...

    def close_position(self, position_id: str, execution_time_utc: datetime) -> None:
        """Close an open position at the active mark price."""
        ...
