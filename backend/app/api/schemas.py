"""Pydantic request and response schemas for Trading Astra REST endpoints."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.candles.models import TimeframeCoverageSummary
from app.core.anchors import DailyCandleAnchor
from app.core.timeframes import Timeframe
from app.ingestion.models import (
    FileInspectionResult,
    ImportJobSummary,
)
from app.instruments.models import Instrument
from app.providers.models import ResolutionCoverageSegment


class DbStatus(BaseModel):
    """Health status for embedded SQLite and DuckDB stores."""

    sqlite: str
    duckdb: str
    sqlite_schema_version: int


class HealthResponse(BaseModel):
    """Payload returned by `GET /api/v1/health`."""

    status: str
    app_version: str
    backend_version: str
    uptime_seconds: float
    db_status: DbStatus
    data_dir: str


class SystemInfoResponse(BaseModel):
    """Payload returned by `GET /api/v1/system/info`."""

    os: str
    os_version: str
    architecture: str
    python_version: str
    data_dir: str
    db_dir: str
    market_dir: str
    logs_dir: str
    pid: int


class ShutdownResponse(BaseModel):
    """Payload returned by `POST /api/v1/system/shutdown`."""

    status: str


class AppSettingsResponse(BaseModel):
    """Persisted display/application settings returned by `/api/v1/settings`."""

    display_timezone: str
    daily_candle_anchor: DailyCandleAnchor
    daily_candle_anchor_label: str
    ui_theme: Literal["dark", "light"] = "dark"
    values: dict[str, str] = Field(default_factory=dict)


class UpdateDisplayTimezoneRequest(BaseModel):
    """Payload for updating the app-wide IANA display timezone."""

    display_timezone: str = Field(min_length=1)


class InstrumentItemResponse(BaseModel):
    """Instrument paired with whether imported market data currently exists for it."""

    instrument: Instrument
    has_data: bool


class InstrumentListResponse(BaseModel):
    """Registered instruments plus available built-in JSON presets."""

    instruments: list[InstrumentItemResponse]
    presets: list[Instrument]


class AddPresetRequest(BaseModel):
    """Request to register an instrument from built-in presets."""

    symbol: str = Field(min_length=1)


class DeleteInstrumentResponse(BaseModel):
    """Confirmation payload after deleting an unused instrument."""

    symbol: str
    deleted: bool


class ScanFolderRequest(BaseModel):
    """Request to discover importable market files in a folder (read-only)."""

    folder_path: str = Field(min_length=1)


class ScanFolderFileItem(BaseModel):
    """Single importable file discovered while scanning a source directory."""

    file_path: str
    file_name: str
    file_size_bytes: int


class ScanFolderResponse(BaseModel):
    """Discovered data files returned by `/api/v1/data/scan-folder`."""

    folder_path: str
    files: list[ScanFolderFileItem]
    count: int


class InspectFilesRequest(BaseModel):
    """Request to inspect one or more source files without modifying them."""

    file_paths: list[str] = Field(min_length=1)


class InspectFilesResponse(BaseModel):
    """Auto-detected file metadata and head/tail previews."""

    inspections: list[FileInspectionResult]


class VerifyTimezoneRequest(BaseModel):
    """Request to compare a target source file against a known-UTC reference."""

    target_file: str = Field(min_length=1)
    reference_file: str = Field(min_length=1)


class StartImportResponse(BaseModel):
    """Acknowledgement returned when an import job starts in the background."""

    job_id: str
    status: str


class CancelImportResponse(BaseModel):
    """Result of requesting cancellation of a running import job."""

    job_id: str
    cancelled: bool


class ImportJobListResponse(BaseModel):
    """List of recorded import and revalidation jobs."""

    jobs: list[ImportJobSummary]


class DataSourceSummary(BaseModel):
    """Persisted metadata for an imported source file."""

    id: str
    name: str
    file_path: str
    file_hash: str
    imported_at: str
    importer_version: str
    original_timezone: str
    priority: int
    row_count: int
    status: str
    spread_unit: str | None = None
    notes: str | None = None


class SourceSeamSummary(BaseModel):
    """Recorded transition/overlap metrics where adjacent sources meet."""

    id: str
    symbol: str
    left_source_id: str
    right_source_id: str
    left_resolution: str
    right_resolution: str
    seam_time_utc: str
    overlap_start_utc: str | None = None
    overlap_end_utc: str | None = None
    overlap_bars: int = 0
    max_price_diff: float | None = None
    mean_abs_price_diff: float | None = None
    gap_seconds: int | None = None
    notes: str | None = None


class ValidationIssueItem(BaseModel):
    """Persisted validation issue row."""

    id: int
    job_id: str
    source_id: str | None = None
    symbol: str
    severity: str
    type: str
    start_utc: str | None = None
    end_utc: str | None = None
    count: int
    details: dict[str, Any] = Field(default_factory=dict)


class QuarantinedRowItem(BaseModel):
    """Persisted rejected row sample preserved for user inspection."""

    id: int
    job_id: str
    source_id: str | None = None
    symbol: str
    row_number: int | None = None
    raw_time: str | None = None
    time_utc: str | None = None
    reason: str
    raw_row: dict[str, Any] = Field(default_factory=dict)


class SymbolLibrarySummary(BaseModel):
    """Rollup metrics for a symbol in the Data Library."""

    symbol: str
    instrument: Instrument | None = None
    resolutions: list[str]
    start_utc: str | None = None
    end_utc: str | None = None
    total_rows: int
    segment_count: int
    overall_quality_score: float
    has_spread: bool
    spread_from_utc: str | None = None
    has_volume: bool
    issue_counts: dict[str, int] = Field(default_factory=dict)
    quarantined_count: int = 0
    seam_count: int = 0
    segments: list[ResolutionCoverageSegment] = Field(default_factory=list)


class DataLibraryListResponse(BaseModel):
    """All symbols with imported historical data."""

    symbols: list[SymbolLibrarySummary]


class SymbolLibraryDetailResponse(BaseModel):
    """Full Data Library diagnostic view for a single symbol."""

    summary: SymbolLibrarySummary
    sources: list[DataSourceSummary]
    segments: list[ResolutionCoverageSegment]
    seams: list[SourceSeamSummary]
    issues: list[ValidationIssueItem]
    quarantined_rows: list[QuarantinedRowItem]
    quarantined_total: int


class UpdateSourcePriorityRequest(BaseModel):
    """Request to update a source's overlap precedence priority."""

    priority: int = Field(ge=0, le=10_000)


class UpdateSourcePriorityResponse(BaseModel):
    """Updated priority and recomputed overlap seams."""

    source_id: str
    priority: int
    impacted_symbols: list[str]
    seams_by_symbol: dict[str, list[SourceSeamSummary]] = Field(default_factory=dict)


class RevalidateSymbolResponse(BaseModel):
    """Result after revalidating all stored segments for a symbol."""

    symbol: str
    revalidated_segments: list[dict[str, Any]]
    detail: SymbolLibraryDetailResponse


class DeleteSymbolDataResponse(BaseModel):
    """Confirmation payload after deleting a symbol's stored market data."""

    symbol: str
    deleted_parquet_files: int


class DailyCandleAnchorPresetItem(BaseModel):
    """Named preset choice for the global daily candle anchor."""

    name: str
    anchor: DailyCandleAnchor


class DailyCandleAnchorSettingsResponse(BaseModel):
    """Current daily candle anchor alongside all built-in presets."""

    anchor: DailyCandleAnchor
    label: str
    presets: list[DailyCandleAnchorPresetItem]


class UpdateDailyCandleAnchorRequest(BaseModel):
    """Payload updating the global daily candle anchor by preset name or custom `{tz, time}`."""

    preset: str | None = None
    tz: str | None = None
    time: str | None = None


class UpdateUiThemeRequest(BaseModel):
    """Payload updating the global UI color theme (`dark` or `light`)."""

    ui_theme: str = Field(min_length=1)


class ChartSymbolPrefsResponse(BaseModel):
    """Persisted chart viewport preferences per symbol."""

    symbol: str
    timeframe: Timeframe
    visible_from_utc: str | None = None
    visible_to_utc: str | None = None
    scale_mode: Literal["normal", "log", "percent"] = "normal"
    invert_scale: bool = False
    updated_at_utc: str | None = None


class UpdateChartSymbolPrefsRequest(BaseModel):
    """Payload updating remembered chart timeframe/range/scale preferences for a symbol."""

    timeframe: Timeframe = Timeframe.H1
    visible_from_utc: str | None = None
    visible_to_utc: str | None = None
    scale_mode: Literal["normal", "log", "percent"] = "normal"
    invert_scale: bool = False


class ChartCoverageResponse(BaseModel):
    """Per-timeframe availability and unavailable gap metadata for `symbol`."""

    symbol: str
    data_version: int
    anchor: DailyCandleAnchor
    timeframes: list[TimeframeCoverageSummary]
