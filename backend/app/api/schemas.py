"""Pydantic request and response schemas for KandelaDesk REST endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.alerts.schemas import AlertEventSchema
from app.analytics.models import AnalyticsSettingsSchema
from app.candles.models import Candle, TimeframeCoverageSummary
from app.core.anchors import DailyCandleAnchor
from app.core.timeframes import Timeframe, ensure_utc
from app.indicators.schemas import IndicatorTickPoint
from app.ingestion.models import (
    FileInspectionResult,
    ImportJobSummary,
)
from app.instruments.models import Instrument
from app.providers.models import ResolutionCoverageSegment
from app.replay.contracts import SpeedMode, StepUnit
from app.replay.models import ReplayEvent, ReplayLastPosition, ReplayState, RevealedBar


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


class TradingSettingsSchema(BaseModel):
    """Persisted Phase 6A/6B trading UX, chart overlay, audio, confirmation, and hotkey prefs."""

    one_click_trading: bool = False
    confirm_order_ticket: bool = True
    default_lot: str = "0.01"
    default_trade_panel_open: bool = True
    default_bottom_dock_open: bool = False
    sound_on_fill: bool = False
    sound_on_sl_tp: bool = False
    sound_on_stop_out: bool = False
    sound_volume: float = Field(default=0.6, ge=0.0, le=1.0)
    alert_sound_enabled: bool = True
    alert_desktop_enabled: bool = True
    hotkeys: dict[str, str] = Field(default_factory=dict)
    chart_show_trade_lines: bool = True
    chart_trade_label_mode: Literal["money", "pips", "both"] = "both"
    chart_show_trade_markers: bool = True
    chart_show_pending_markers: bool = False
    chart_show_total_pnl_chip: bool = False


class UpdateTradingSettingsRequest(BaseModel):
    """Partial update payload for `/api/v1/settings/trading`."""

    one_click_trading: bool | None = None
    confirm_order_ticket: bool | None = None
    default_lot: str | None = None
    default_trade_panel_open: bool | None = None
    default_bottom_dock_open: bool | None = None
    sound_on_fill: bool | None = None
    sound_on_sl_tp: bool | None = None
    sound_on_stop_out: bool | None = None
    sound_volume: float | None = Field(default=None, ge=0.0, le=1.0)
    alert_sound_enabled: bool | None = None
    alert_desktop_enabled: bool | None = None
    hotkeys: dict[str, str] | None = None
    chart_show_trade_lines: bool | None = None
    chart_trade_label_mode: Literal["money", "pips", "both"] | None = None
    chart_show_trade_markers: bool | None = None
    chart_show_pending_markers: bool | None = None
    chart_show_total_pnl_chip: bool | None = None


class WorkspacePreferencesSchema(BaseModel):
    """Unified Phase 11 workspace, UI, replay, drawing, indicator, alert & advanced SQLite prefs."""

    tour_completed: bool = False
    show_empty_state_hints: bool = True
    watchlist_open: bool = True
    default_scale_mode: Literal["normal", "log", "percent"] = "normal"
    default_auto_scale: bool = True
    pinned_timeframes: list[str] = Field(
        default_factory=lambda: ["1m", "5m", "15m", "30m", "1H", "4H", "1D"]
    )
    rail_expanded: bool = False
    trade_panel_width: int = Field(default=320, ge=280, le=420)
    bottom_dock_tab: str = "positions"
    bottom_dock_height: int = Field(default=250, ge=150, le=540)
    column_widths: dict[str, dict[str, int]] = Field(default_factory=dict)
    history_visible_columns: list[str] | None = None
    replay_default_speed: float = Field(default=1.0, ge=0.25, le=200.0)
    replay_default_speed_mode: Literal["bars_per_sec", "sec_per_bar"] = "bars_per_sec"
    replay_default_step_unit: Literal["native", "chart"] = "native"
    replay_auto_follow: bool = True
    wizard_defaults: dict[str, Any] = Field(default_factory=dict)
    drawing_default_magnet: bool = False
    favorite_tools: list[str] = Field(default_factory=list)
    favorites_bar_visible: bool = True
    favorites_bar_pos: dict[str, int] = Field(default_factory=lambda: {"x": 0, "y": 0})
    drawing_style_templates: list[dict[str, Any]] = Field(default_factory=list)
    indicators_show_legend: bool = True
    indicators_default_placement: Literal["auto", "overlay", "pane"] = "auto"
    alert_default_trigger_mode: Literal["once_per_bar_close", "every_tick"] = "once_per_bar_close"
    alert_auto_dismiss_ms: int = Field(default=7000, ge=1000, le=30000)
    auto_capture_on_close: bool = False
    data_default_import_timezone: str = "UTC"
    data_prefer_quarantine: bool = True
    candle_cache_mb_limit: int = Field(default=512, ge=64, le=4096)
    backup_auto_daily: bool = True
    backup_retention_count: int = Field(default=7, ge=1, le=90)
    local_storage_migrated: bool = False
    developer_debug_overlays: bool = False


class UpdateWorkspacePreferencesRequest(BaseModel):
    """Partial update payload for `/api/v1/settings/workspace`."""

    tour_completed: bool | None = None
    show_empty_state_hints: bool | None = None
    watchlist_open: bool | None = None
    default_scale_mode: Literal["normal", "log", "percent"] | None = None
    default_auto_scale: bool | None = None
    pinned_timeframes: list[str] | None = None
    rail_expanded: bool | None = None
    trade_panel_width: int | None = Field(default=None, ge=280, le=420)
    bottom_dock_tab: str | None = None
    bottom_dock_height: int | None = Field(default=None, ge=150, le=540)
    column_widths: dict[str, dict[str, int]] | None = None
    history_visible_columns: list[str] | None = None
    clear_history_visible_columns: bool | None = None
    replay_default_speed: float | None = Field(default=None, ge=0.25, le=200.0)
    replay_default_speed_mode: Literal["bars_per_sec", "sec_per_bar"] | None = None
    replay_default_step_unit: Literal["native", "chart"] | None = None
    replay_auto_follow: bool | None = None
    wizard_defaults: dict[str, Any] | None = None
    drawing_default_magnet: bool | None = None
    favorite_tools: list[str] | None = None
    favorites_bar_visible: bool | None = None
    favorites_bar_pos: dict[str, int] | None = None
    drawing_style_templates: list[dict[str, Any]] | None = None
    indicators_show_legend: bool | None = None
    indicators_default_placement: Literal["auto", "overlay", "pane"] | None = None
    alert_default_trigger_mode: Literal["once_per_bar_close", "every_tick"] | None = None
    alert_auto_dismiss_ms: int | None = Field(default=None, ge=1000, le=30000)
    auto_capture_on_close: bool | None = None
    data_default_import_timezone: str | None = None
    data_prefer_quarantine: bool | None = None
    candle_cache_mb_limit: int | None = Field(default=None, ge=64, le=4096)
    backup_auto_daily: bool | None = None
    backup_retention_count: int | None = Field(default=None, ge=1, le=90)
    local_storage_migrated: bool | None = None
    developer_debug_overlays: bool | None = None


SettingsSectionId = Literal[
    "general",
    "chart",
    "replay",
    "trading",
    "drawings",
    "indicators",
    "alerts",
    "journal_analytics",
    "data",
    "backups",
    "shortcuts",
    "advanced",
]


class ResetSettingsSectionRequest(BaseModel):
    """Reset one organized Settings section back to its default values."""

    section: SettingsSectionId


class AppSettingsResponse(BaseModel):
    """Persisted display/application settings returned by `/api/v1/settings`."""

    display_timezone: str
    daily_candle_anchor: DailyCandleAnchor
    daily_candle_anchor_label: str
    ui_theme: Literal["dark", "light"] = "dark"
    trading: TradingSettingsSchema = Field(default_factory=TradingSettingsSchema)
    analytics: AnalyticsSettingsSchema = Field(default_factory=AnalyticsSettingsSchema)
    workspace: WorkspacePreferencesSchema = Field(default_factory=WorkspacePreferencesSchema)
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
    native_resolution: str | None = None
    start_utc: str | None = None
    end_utc: str | None = None
    total_rows: int
    segment_count: int
    overall_quality_score: float
    last_stored_price: float | None = None
    last_stored_price_utc: str | None = None
    has_spread: bool
    spread_from_utc: str | None = None
    has_volume: bool
    issue_counts: dict[str, int] = Field(default_factory=dict)
    quarantined_count: int = 0
    seam_count: int = 0
    is_synthetic: bool = False
    synthetic_notice: str | None = None
    segments: list[ResolutionCoverageSegment] = Field(default_factory=list)


class WatchlistItemSchema(BaseModel):
    """Explorer watchlist symbol entry with stored price metadata."""

    symbol: str
    display_name: str
    native_resolution: str | None = None
    resolutions: list[str]
    start_utc: str | None = None
    end_utc: str | None = None
    total_rows: int
    overall_quality_score: float
    last_stored_price: float | None = None
    last_stored_price_utc: str | None = None
    price_source: Literal["stored_history"] = "stored_history"
    is_favorite: bool = False
    is_synthetic: bool = False
    synthetic_notice: str | None = None
    digits: int = 2
    asset_class: str = "other"


class WatchlistResponse(BaseModel):
    """Explorer watchlist response including pinned favorites and Phase 13 extension info."""

    items: list[WatchlistItemSchema]
    favorites: list[str] = Field(default_factory=list)
    price_source: Literal["stored_history"] = "stored_history"
    live_feed_extension_point: str = "phase_13_live_quote_provider"


class WatchlistFavoritesUpdateRequest(BaseModel):
    """Persist pinned watchlist favorite symbols."""

    favorites: list[str] = Field(default_factory=list)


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
    deleted_cache_files: int = 0
    deleted_quarantine_files: int = 0
    removed_segments: int = 0
    removed_sources: int = 0
    removed_issues: int = 0
    removed_quarantined_rows: int = 0
    removed_seams: int = 0
    cleared_replay_position: bool = False
    cleared_chart_prefs: bool = False
    data_version: int = 1


class SampleDatasetStatusResponse(BaseModel):
    """Status of the deterministic synthetic `SAMPLE_XAUUSD` dataset."""

    loaded: bool
    symbol: str
    label: str
    row_count: int = 0
    start_utc: str | None = None
    end_utc: str | None = None


class SampleDatasetLoadResponse(BaseModel):
    """Payload returned after loading the synthetic `SAMPLE_XAUUSD` dataset."""

    status: SampleDatasetStatusResponse
    summary: SymbolLibrarySummary


class SampleDatasetDeleteResponse(BaseModel):
    """Payload returned after removing the synthetic `SAMPLE_XAUUSD` dataset."""

    removed: bool
    symbol: str
    delete_result: DeleteSymbolDataResponse | None = None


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
    """Persisted chart viewport and appearance preferences per symbol."""

    symbol: str
    timeframe: Timeframe
    visible_from_utc: str | None = None
    visible_to_utc: str | None = None
    scale_mode: Literal["normal", "log", "percent"] = "normal"
    auto_scale: bool = True
    invert_scale: bool = False
    appearance: dict[str, Any] = Field(default_factory=dict)
    updated_at_utc: str | None = None


class UpdateChartSymbolPrefsRequest(BaseModel):
    """Payload updating remembered chart timeframe/range/scale and appearance preferences."""

    timeframe: Timeframe = Timeframe.H1
    visible_from_utc: str | None = None
    visible_to_utc: str | None = None
    scale_mode: Literal["normal", "log", "percent"] = "normal"
    auto_scale: bool = True
    invert_scale: bool = False
    appearance: dict[str, Any] | None = None


class ChartCoverageResponse(BaseModel):
    """Per-timeframe availability and unavailable gap metadata for `symbol`."""

    symbol: str
    data_version: int
    anchor: DailyCandleAnchor
    timeframes: list[TimeframeCoverageSummary]


class ReplayStartRequest(BaseModel):
    """Payload to start or resume a replay session for an instrument."""

    symbol: str = Field(min_length=1)
    start_utc: datetime | None = None
    resume: bool = False
    viewed_timeframe: Timeframe | None = None
    speed: float | None = Field(default=None, gt=0.0)
    speed_mode: SpeedMode | None = None
    step_unit: StepUnit | None = None

    @field_validator("start_utc")
    @classmethod
    def _require_tz_aware_start(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        return ensure_utc(value, assume_utc_if_naive=False)


class ReplaySessionRef(BaseModel):
    """Session identifier payload for play/pause/stop actions."""

    replay_id: str = Field(min_length=1)


class ReplayStepRequest(BaseModel):
    """Step forward/backward or jump to next trading day's open."""

    replay_id: str = Field(min_length=1)
    direction: Literal["forward", "backward"] = "forward"
    steps: int = Field(default=1, ge=1, le=500)
    unit: StepUnit | None = None
    next_day: bool = False


class ReplaySeekRequest(BaseModel):
    """Jump replay cursor deterministically to `target_utc`."""

    replay_id: str = Field(min_length=1)
    target_utc: datetime

    @field_validator("target_utc")
    @classmethod
    def _require_tz_aware_target(cls, value: datetime) -> datetime:
        return ensure_utc(value, assume_utc_if_naive=False)


class ReplaySpeedRequest(BaseModel):
    """Update continuous playback speed preset or `timeframe_per_sec` mode."""

    replay_id: str = Field(min_length=1)
    speed: float = Field(gt=0.0)
    speed_mode: SpeedMode | None = None


class ReplayStepUnitRequest(BaseModel):
    """Switch step granularity (`native` vs `timeframe`) and optional viewed timeframe."""

    replay_id: str = Field(min_length=1)
    step_unit: StepUnit | None = None
    viewed_timeframe: Timeframe | None = None


class ReplayStateResponse(BaseModel):
    """Authoritative replay session state plus aligned tail candle and eligible timeframes."""

    state: ReplayState
    tail_candle: Candle | None = None
    available_timeframes: list[Timeframe] = Field(default_factory=list)


class ReplayStepResponse(BaseModel):
    """Outcome of a step, seek, or next-day operation including revealed bars and events."""

    state: ReplayState
    revealed_bars: list[RevealedBar] = Field(default_factory=list)
    events: list[ReplayEvent] = Field(default_factory=list)
    tail_candle: Candle | None = None
    available_timeframes: list[Timeframe] = Field(default_factory=list)
    indicator_updates: list[IndicatorTickPoint] = Field(default_factory=list)
    alert_events: list[AlertEventSchema] = Field(default_factory=list)


class ReplaySessionSnapshotResponse(BaseModel):
    """Query snapshot for the active replay session (if any) plus saved last position."""

    active: bool
    state: ReplayState | None = None
    tail_candle: Candle | None = None
    available_timeframes: list[Timeframe] = Field(default_factory=list)
    last_position: ReplayLastPosition | None = None


class ReplayLastPositionResponse(BaseModel):
    """Last remembered replay cursor for a symbol."""

    symbol: str
    position: ReplayLastPosition | None = None
