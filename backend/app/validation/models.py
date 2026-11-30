"""Pydantic models for data validation issues, quarantined rows, and quality reports."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field

from app.core.timeframes import Timeframe
from app.providers.models import QualityBreakdown


class IssueSeverity(StrEnum):
    """Validation issue severity levels."""

    INFO = "info"
    WARNING = "warning"
    ERROR = "error"


class IssueType(StrEnum):
    """Canonical validation finding identifiers."""

    DUPLICATE_EXACT = "duplicate_exact"
    DUPLICATE_CONFLICT = "duplicate_conflict"
    OUT_OF_ORDER = "out_of_order"
    INVALID_OHLC = "invalid_ohlc"
    INVALID_PRICE = "invalid_price"
    ZERO_RANGE_STREAK = "zero_range_streak"
    PRICE_JUMP_OUTLIER = "price_jump_outlier"
    EXTREME_RANGE_OUTLIER = "extreme_range_outlier"
    GAP_EXPECTED_WEEKEND = "gap_expected_weekend"
    GAP_EXPECTED_HOLIDAY = "gap_expected_holiday"
    GAP_KNOWN_SOURCE = "gap_known_source"
    GAP_UNEXPLAINED = "gap_unexplained"
    ALL_ZERO_VOLUME = "all_zero_volume"
    MISSING_VOLUME = "missing_volume"
    SPREAD_MISSING = "spread_missing"
    SPREAD_ALL_ZERO = "spread_all_zero"
    SPREAD_PARTIAL_ZERO = "spread_partial_zero"
    SPREAD_NEGATIVE = "spread_negative"
    SPREAD_IMPLAUSIBLE = "spread_implausible"
    MIXED_RESOLUTION_SPLIT = "mixed_resolution_split"
    DST_AMBIGUOUS_TIME = "dst_ambiguous_time"
    DST_NONEXISTENT_TIME = "dst_nonexistent_time"
    SOURCE_SEAM = "source_seam"


class ValidationIssueRecord(BaseModel):
    """Structured issue emitted during import or re-validation."""

    severity: IssueSeverity
    type: IssueType
    start_utc: str | None = None
    end_utc: str | None = None
    count: int = 1
    details: dict[str, Any] = Field(default_factory=dict)


class QuarantinedRowRecord(BaseModel):
    """Row rejected by an `error`-severity check and preserved for inspection."""

    row_number: int | None = None
    raw_time: str | None = None
    time_utc: str | None = None
    reason: str
    raw_row: dict[str, Any] = Field(default_factory=dict)


class SegmentValidationResult(BaseModel):
    """Aggregated validation outcome and quality breakdown for one data segment."""

    symbol: str
    native_resolution: Timeframe
    start_utc: datetime
    end_utc: datetime
    valid_row_count: int
    quarantined_count: int
    has_spread: bool
    spread_from_utc: datetime | None = None
    has_volume: bool
    quality_breakdown: QualityBreakdown
    issues: list[ValidationIssueRecord] = Field(default_factory=list)
    quarantined_rows: list[QuarantinedRowRecord] = Field(default_factory=list)
