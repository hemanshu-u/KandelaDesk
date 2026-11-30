"""Data models for the unified DataProvider interface."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.core.timeframes import Timeframe, ensure_utc


class ProviderCapabilities(BaseModel):
    """Declares optional capabilities supported by a DataProvider implementation."""

    supports_live: bool = False
    supports_ticks: bool = False
    supports_spread: bool = True
    supported_timeframes: list[Timeframe] = Field(default_factory=lambda: [Timeframe.M1])


class Bar(BaseModel):
    """Single OHLCV market bar normalized to UTC."""

    time_utc: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float = Field(ge=0.0)
    spread: float | None = Field(default=None, ge=0.0)
    source: str | None = None

    @field_validator("time_utc")
    @classmethod
    def require_utc_timestamp(cls, value: datetime) -> datetime:
        """Require timezone-aware timestamps and normalize to UTC."""
        return ensure_utc(value, assume_utc_if_naive=False)
