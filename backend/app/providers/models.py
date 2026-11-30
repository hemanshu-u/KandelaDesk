"""Data models for the unified DataProvider interface and resolution coverage."""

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
    """Single OHLCV market bar normalized to UTC (bar OPEN time)."""

    time_utc: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float | None = Field(default=None, ge=0.0)
    spread: float | None = Field(default=None, ge=0.0)
    bid_open: float | None = None
    bid_high: float | None = None
    bid_low: float | None = None
    bid_close: float | None = None
    ask_open: float | None = None
    ask_high: float | None = None
    ask_low: float | None = None
    ask_close: float | None = None
    source_id: str | None = None
    source: str | None = None

    @field_validator("time_utc")
    @classmethod
    def require_utc_timestamp(cls, value: datetime) -> datetime:
        """Require timezone-aware timestamps and normalize to UTC."""
        return ensure_utc(value, assume_utc_if_naive=False)


class QualityBreakdown(BaseModel):
    """Transparent 0-100 quality score breakdown per segment or symbol."""

    integrity_score: float = Field(ge=0.0, le=35.0)
    completeness_score: float = Field(ge=0.0, le=30.0)
    consistency_score: float = Field(ge=0.0, le=20.0)
    richness_score: float = Field(ge=0.0, le=15.0)
    total_score: float = Field(ge=0.0, le=100.0)
    deductions: list[str] = Field(default_factory=list)


class ResolutionCoverageSegment(BaseModel):
    """Describes native resolution availability and quality for a date segment."""

    segment_id: str
    symbol: str
    native_resolution: Timeframe
    start_utc: datetime
    end_utc: datetime
    row_count: int = Field(ge=0)
    source_id: str
    source_name: str
    priority: int = 100
    quality_score: float = Field(ge=0.0, le=100.0)
    quality_breakdown: QualityBreakdown | None = None
    has_spread: bool = False
    spread_from_utc: datetime | None = None
    has_volume: bool = False
    is_active: bool = True
    notes: str | None = None

    @field_validator("start_utc", "end_utc")
    @classmethod
    def require_bounds_utc(cls, value: datetime) -> datetime:
        """Ensure segment boundaries are UTC timezone-aware."""
        return ensure_utc(value, assume_utc_if_naive=False)

    @field_validator("spread_from_utc")
    @classmethod
    def require_spread_utc(cls, value: datetime | None) -> datetime | None:
        """Ensure optional spread availability timestamp is UTC timezone-aware."""
        if value is None:
            return None
        return ensure_utc(value, assume_utc_if_naive=False)
