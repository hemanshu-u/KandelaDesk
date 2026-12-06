"""Pydantic models for file inspection, timezone verification, and import jobs."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field

from app.core.timeframes import Timeframe


class TimestampFormat(StrEnum):
    """Supported timestamp encodings during raw file import."""

    AUTO = "auto"
    HISTDATA_COMPACT = "histdata_compact"   # YYYYMMDD HHMMSS
    ISO_8601 = "iso_8601"                   # YYYY-MM-DD HH:MM:SS[+ZZ:ZZ]
    DATE_TIME_SPLIT = "date_time_split"     # Separate date & time columns
    EPOCH_SECONDS = "epoch_seconds"
    EPOCH_MILLIS = "epoch_millis"


class BarTimestampConvention(StrEnum):
    """Whether source timestamps represent bar OPEN time or bar CLOSE time."""

    OPEN = "open"
    CLOSE = "close"


class ColumnMapping(BaseModel):
    """Maps source file column names or 0-based positional indices (`col_0`) to KandelaDesk fields."""

    time_column: str | None = None
    date_column: str | None = None
    time_only_column: str | None = None
    open_column: str | None = None
    high_column: str | None = None
    low_column: str | None = None
    close_column: str | None = None
    volume_column: str | None = None
    spread_column: str | None = None
    bid_open_column: str | None = None
    bid_high_column: str | None = None
    bid_low_column: str | None = None
    bid_close_column: str | None = None
    ask_open_column: str | None = None
    ask_high_column: str | None = None
    ask_low_column: str | None = None
    ask_close_column: str | None = None


class PreviewRow(BaseModel):
    """Single raw vs parsed row shown in import preview before execution."""

    row_number: int
    raw_time: str
    parsed_utc: datetime | None = None
    open: float | None = None
    high: float | None = None
    low: float | None = None
    close: float | None = None
    volume: float | None = None
    spread: float | None = None
    parse_error: str | None = None


class DetectedSegmentPreview(BaseModel):
    """Preview of a contiguous resolution regime discovered in a file."""

    resolution: Timeframe
    approx_start_row: int
    approx_end_row: int
    sample_start_raw: str
    sample_end_raw: str


class FileInspectionResult(BaseModel):
    """Auto-detected file structure, mapping, timezone hint, and head/tail previews."""

    file_path: str
    file_name: str
    file_size_bytes: int
    file_hash: str
    file_format: str
    delimiter: str
    decimal_separator: str
    has_header: bool
    columns: list[str]
    timestamp_format: TimestampFormat
    has_explicit_offset: bool
    column_mapping: ColumnMapping
    detected_resolutions: list[Timeframe]
    segment_previews: list[DetectedSegmentPreview] = Field(default_factory=list)
    bar_timestamp_convention: BarTimestampConvention = BarTimestampConvention.OPEN
    convention_reason: str = ""
    suggested_symbol: str | None = None
    resolved_registry_symbol: str | None = None
    suggested_timezone: str = "UTC"
    companion_gap_file: str | None = None
    estimated_rows: int = 0
    already_imported: bool = False
    preview_head: list[PreviewRow] = Field(default_factory=list)
    preview_tail: list[PreviewRow] = Field(default_factory=list)


class MonthlyTimezoneMatch(BaseModel):
    """Month-by-month alignment result comparing a target file against a UTC reference."""

    month: str
    overlap_bars: int
    detected_offset_minutes: int
    detected_offset_label: str
    mean_abs_error: float
    correlation_score: float
    is_dst_shift_from_prev: bool = False


class TimezoneVerificationReport(BaseModel):
    """Full overlap verification report recommending the best source timezone."""

    target_file: str
    reference_file: str
    months_analyzed: int
    recommended_timezone: str
    recommended_bar_convention: BarTimestampConvention = BarTimestampConvention.OPEN
    confidence: float = Field(ge=0.0, le=1.0)
    dst_transitions_detected: list[str] = Field(default_factory=list)
    monthly_results: list[MonthlyTimezoneMatch] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class ImportFileConfig(BaseModel):
    """Per-file parameters submitted to start an import job."""

    file_path: str
    symbol: str
    source_name: str | None = None
    source_timezone: str = "UTC"
    delimiter: str = ","
    decimal_separator: str = "."
    has_header: bool = True
    timestamp_format: TimestampFormat = TimestampFormat.AUTO
    column_mapping: ColumnMapping | None = None
    bar_timestamp_convention: BarTimestampConvention = BarTimestampConvention.OPEN
    priority: int = 100
    overwrite_existing: bool = False
    companion_gap_file: str | None = None
    spread_unit: str | None = None


class ImportJobRequest(BaseModel):
    """Batch or single-file import job payload."""

    files: list[ImportFileConfig] = Field(min_length=1)


class ImportJobSummary(BaseModel):
    """Status snapshot for a background import job."""

    id: str
    status: str
    progress: float
    stage: str
    total_files: int
    processed_files: int
    started_at: str
    finished_at: str | None = None
    error: str | None = None
    report: dict[str, Any] | None = None
