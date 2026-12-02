"""Pydantic v2 contracts and parameter specs for Phase 8 technical indicators."""

from __future__ import annotations

import json
import math
from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator

from app.core.timeframes import Timeframe

MAX_INDICATOR_JSON_BYTES = 32_768


class IndicatorScopeType(StrEnum):
    """Storage isolation scope for persisted indicators."""

    SESSION = "session"
    EXPLORER = "explorer"


class IndicatorPlacement(StrEnum):
    """Where an indicator renders on the chart."""

    OVERLAY = "overlay"
    PANE = "pane"


class IndicatorParamKind(StrEnum):
    """Supported parameter input types for data-driven indicator forms."""

    INT = "int"
    FLOAT = "float"
    BOOL = "bool"
    SOURCE = "source"
    COLOR = "color"


class IndicatorSourceField(StrEnum):
    """Supported OHLC candle price source transformations."""

    CLOSE = "close"
    OPEN = "open"
    HIGH = "high"
    LOW = "low"
    HL2 = "hl2"
    HLC3 = "hlc3"
    OHLC4 = "ohlc4"


class IndicatorSeriesType(StrEnum):
    """Chart series visualization types supported for indicator outputs."""

    LINE = "line"
    HISTOGRAM = "histogram"


def normalize_indicator_symbol(symbol: str) -> str:
    """Normalize and validate an indicator symbol."""
    cleaned = symbol.strip().upper()
    if not cleaned:
        raise ValueError("symbol must not be blank.")
    return cleaned


def validate_indicator_scope_pair(
    scope_type: IndicatorScopeType, session_id: str | None
) -> str | None:
    """Validate `(scope_type, session_id)` consistency."""
    cleaned_id = session_id.strip() if session_id is not None else None
    if cleaned_id == "":
        cleaned_id = None
    if scope_type == IndicatorScopeType.EXPLORER and cleaned_id is not None:
        raise ValueError("Explorer scope indicators must have session_id=None.")
    if scope_type == IndicatorScopeType.SESSION and cleaned_id is None:
        raise ValueError("Session scope indicators require a non-empty session_id.")
    return cleaned_id


def validate_finite_json_dict(payload: dict[str, Any], label: str) -> dict[str, Any]:
    """Ensure dictionary values are JSON-finite and within safe size limits."""

    def _check(val: Any) -> None:
        if isinstance(val, float) and not math.isfinite(val):
            raise ValueError(f"{label} must not contain NaN or Infinity.")
        if isinstance(val, dict):
            for nested in val.values():
                _check(nested)
        elif isinstance(val, list):
            for item in val:
                _check(item)

    _check(payload)
    encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_INDICATOR_JSON_BYTES:
        raise ValueError(
            f"{label} JSON size ({len(encoded)} bytes) exceeds {MAX_INDICATOR_JSON_BYTES} bytes."
        )
    return payload


class IndicatorParamSpec(BaseModel):
    """Declarative parameter definition rendered automatically by the indicator settings UI."""

    name: str
    label: str
    kind: IndicatorParamKind
    default: Any
    group: str = "inputs"
    min_val: float | None = None
    max_val: float | None = None
    step: float | None = None
    options: list[str] = Field(default_factory=list)


class IndicatorOutputSpec(BaseModel):
    """Declarative series output specification for an indicator definition."""

    key: str
    label: str
    series_type: IndicatorSeriesType
    default_color: str
    line_width: int = 2
    pane_height_default: int = 96


class IndicatorGuideLineSpec(BaseModel):
    """Optional horizontal reference guide line drawn in a sub-pane (e.g., RSI 70/50/30)."""

    value: float
    label: str
    color: str = "#64748b"
    dashed: bool = True
    param_key: str | None = None


class IndicatorDefinitionSchema(BaseModel):
    """Catalog metadata describing a registered built-in (or future Phase 14) indicator."""

    indicator_type: str
    name: str
    short_name: str
    category: str
    description: str = ""
    placement: IndicatorPlacement
    params_schema: list[IndicatorParamSpec] = Field(default_factory=list)
    outputs_schema: list[IndicatorOutputSpec] = Field(default_factory=list)
    guide_lines: list[IndicatorGuideLineSpec] = Field(default_factory=list)
    price_scale_min: float | None = None
    price_scale_max: float | None = None


class IndicatorCatalogResponse(BaseModel):
    """List of available indicator definitions registered in the backend."""

    indicators: list[IndicatorDefinitionSchema] = Field(default_factory=list)


class ChartIndicatorSchema(BaseModel):
    """Persisted chart indicator instance scoped to a session or Explorer symbol."""

    id: str
    schema_version: int = 1
    scope_type: IndicatorScopeType
    session_id: str | None = None
    symbol: str
    indicator_type: str
    name: str
    params: dict[str, Any] = Field(default_factory=dict)
    styles: dict[str, Any] = Field(default_factory=dict)
    visible: bool = True
    z_order: int = 0
    created_at_utc: datetime
    updated_at_utc: datetime


class IndicatorListResponse(BaseModel):
    """Response containing persisted indicator instances for a scope."""

    instances: list[ChartIndicatorSchema] = Field(default_factory=list)


class IndicatorCreateRequest(BaseModel):
    """Add a new indicator instance to a session or Explorer chart."""

    id: str | None = None
    scope_type: IndicatorScopeType
    session_id: str | None = None
    symbol: str
    indicator_type: str = Field(min_length=1, max_length=64)
    name: str | None = Field(default=None, max_length=120)
    params: dict[str, Any] = Field(default_factory=dict)
    styles: dict[str, Any] = Field(default_factory=dict)
    visible: bool = True

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, v: str) -> str:
        return normalize_indicator_symbol(v)

    @field_validator("params")
    @classmethod
    def _clean_params(cls, v: dict[str, Any]) -> dict[str, Any]:
        return validate_finite_json_dict(v, "params")

    @field_validator("styles")
    @classmethod
    def _clean_styles(cls, v: dict[str, Any]) -> dict[str, Any]:
        return validate_finite_json_dict(v, "styles")

    @model_validator(mode="after")
    def _validate_scope(self) -> IndicatorCreateRequest:
        self.session_id = validate_indicator_scope_pair(self.scope_type, self.session_id)
        return self


class IndicatorUpdateRequest(BaseModel):
    """Patch parameters, styling, name, visibility, or z-order on an existing indicator."""

    name: str | None = Field(default=None, max_length=120)
    params: dict[str, Any] | None = None
    styles: dict[str, Any] | None = None
    visible: bool | None = None
    z_order: int | None = None

    @field_validator("params")
    @classmethod
    def _clean_params(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        return validate_finite_json_dict(v, "params") if v is not None else None

    @field_validator("styles")
    @classmethod
    def _clean_styles(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        return validate_finite_json_dict(v, "styles") if v is not None else None


class IndicatorDeleteResponse(BaseModel):
    """Acknowledgement of deleting an indicator instance."""

    id: str
    deleted: bool


class IndicatorComputeSeriesData(BaseModel):
    """Computed numeric output arrays aligned to `time` (Unix epoch seconds)."""

    values: dict[str, list[float | None]] = Field(default_factory=dict)
    colors: dict[str, list[str | None]] = Field(default_factory=dict)
    display_label: str = ""
    latest_values: dict[str, float | None] = Field(default_factory=dict)


class IndicatorComputeItem(BaseModel):
    """Single computed indicator bundle returned by `/api/v1/indicators/compute`."""

    instance: ChartIndicatorSchema
    definition: IndicatorDefinitionSchema
    series: IndicatorComputeSeriesData


class IndicatorComputeRequest(BaseModel):
    """Request backend computation of active indicators for a candle window."""

    scope_type: IndicatorScopeType
    session_id: str | None = None
    symbol: str
    timeframe: Timeframe = Timeframe.H1
    from_utc: datetime | None = None
    to_utc: datetime | None = None
    before_utc: datetime | None = None
    limit: int = Field(default=2000, ge=1, le=10_000)
    replay_id: str | None = None
    as_of: str | None = None
    instance_ids: list[str] | None = None

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, v: str) -> str:
        return normalize_indicator_symbol(v)

    @model_validator(mode="after")
    def _validate_scope(self) -> IndicatorComputeRequest:
        self.session_id = validate_indicator_scope_pair(self.scope_type, self.session_id)
        return self


class IndicatorComputeResponse(BaseModel):
    """Time-aligned indicator outputs strictly bounded by cursor / zero look-ahead."""

    symbol: str
    timeframe: Timeframe
    data_version: int
    time: list[int] = Field(default_factory=list)
    items: list[IndicatorComputeItem] = Field(default_factory=list)


class IndicatorTickPoint(BaseModel):
    """Single bar/tail incremental update emitted over WebSocket during replay ticks."""

    indicator_id: str
    time: int
    values: dict[str, float | None] = Field(default_factory=dict)
    colors: dict[str, str | None] = Field(default_factory=dict)
