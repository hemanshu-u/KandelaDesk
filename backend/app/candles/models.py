"""Headless Candle Engine models and columnar response structures."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.core.anchors import DailyCandleAnchor
from app.core.timeframes import Timeframe

TimeframeAvailabilityStatus = Literal["available", "partial", "unavailable"]


class CoverageSpan(BaseModel):
    """Contiguous time span describing which native resolution supplies `timeframe`."""

    start_utc: datetime
    end_utc: datetime
    status: TimeframeAvailabilityStatus
    native_resolution: Timeframe | None = None
    source_id: str | None = None
    notes: str | None = None


class UnavailableRange(BaseModel):
    """Explicit gap/window where `timeframe` cannot be constructed without fabrication."""

    start_utc: datetime
    end_utc: datetime
    reason: str
    finest_available_resolution: Timeframe | None = None


class TimeframeCoverageSummary(BaseModel):
    """Availability summary for one symbol and one chart timeframe."""

    timeframe: Timeframe
    status: TimeframeAvailabilityStatus
    available_from_utc: datetime | None = None
    available_to_utc: datetime | None = None
    finest_native_resolutions: list[Timeframe] = Field(default_factory=list)
    unavailable_ranges: list[UnavailableRange] = Field(default_factory=list)
    spans: list[CoverageSpan] = Field(default_factory=list)


class SymbolRangeInfo(BaseModel):
    """Earliest and latest available candle timestamps plus overall symbol metadata."""

    symbol: str
    first_bar_utc: datetime | None = None
    last_bar_utc: datetime | None = None
    available_resolutions: list[Timeframe] = Field(default_factory=list)
    data_version: int = 1


class Candle(BaseModel):
    """Single aggregated or native OHLCV candle normalized to UTC open time."""

    time_utc: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float | None = None
    spread: float | None = None
    spread_max: float | None = None
    native_resolution: Timeframe
    partial: bool = False
    anchor_mismatch: bool = False
    forming: bool = False


class ColumnarCandles(BaseModel):
    """Compact columnar OHLCV candle window with coverage and range-honesty metadata."""

    symbol: str
    timeframe: Timeframe
    anchor: DailyCandleAnchor
    data_version: int
    count: int
    has_more_left: bool = False
    time: list[int] = Field(default_factory=list)
    open: list[float] = Field(default_factory=list)
    high: list[float] = Field(default_factory=list)
    low: list[float] = Field(default_factory=list)
    close: list[float] = Field(default_factory=list)
    volume: list[float | None] = Field(default_factory=list)
    spread: list[float | None] = Field(default_factory=list)
    spread_max: list[float | None] = Field(default_factory=list)
    partial: list[bool] = Field(default_factory=list)
    anchor_mismatch: list[bool] = Field(default_factory=list)
    forming: list[bool] = Field(default_factory=list)
    native_resolution: list[str] = Field(default_factory=list)
    native_resolution_by_range: list[CoverageSpan] = Field(default_factory=list)
    unavailable_ranges: list[UnavailableRange] = Field(default_factory=list)
