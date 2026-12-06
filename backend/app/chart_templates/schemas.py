"""Pydantic v2 contracts for Phase 11 Chart Templates (appearance only)."""

from __future__ import annotations

import re
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.indicators.schemas import ChartIndicatorSchema

_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")


def _validate_optional_hex(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if not _HEX_COLOR_RE.match(cleaned):
        raise ValueError(f"Invalid hex color {value!r}; expected #RRGGBB or #RRGGBBAA.")
    return cleaned


class ChartTemplateScopeType(StrEnum):
    """Target chart scope when applying a saved chart template."""

    SESSION = "session"
    EXPLORER = "explorer"


class ChartTemplateIndicatorSpec(BaseModel):
    """Serializable indicator definition inside a Chart Template (scope-agnostic)."""

    model_config = ConfigDict(extra="forbid")

    indicator_type: str = Field(min_length=1, max_length=64)
    name: str = ""
    params: dict[str, Any] = Field(default_factory=dict)
    styles: dict[str, Any] = Field(default_factory=dict)
    visible: bool = True
    z_order: int = 0


class ChartTemplateColorsSchema(BaseModel):
    """Optional chart candle & surface color overrides (null inherits dark/light UI theme)."""

    model_config = ConfigDict(extra="forbid")

    up_color: str | None = None
    down_color: str | None = None
    wick_up_color: str | None = None
    wick_down_color: str | None = None
    border_up_color: str | None = None
    border_down_color: str | None = None
    background_color: str | None = None
    grid_color: str | None = None

    @field_validator(
        "up_color",
        "down_color",
        "wick_up_color",
        "wick_down_color",
        "border_up_color",
        "border_down_color",
        "background_color",
        "grid_color",
    )
    @classmethod
    def _clean_hex(cls, value: str | None) -> str | None:
        return _validate_optional_hex(value)


class ChartTemplateLegendOptionsSchema(BaseModel):
    """Chart overlay & legend display toggles stored per template."""

    model_config = ConfigDict(extra="forbid")

    show_ohlc_legend: bool = True
    show_indicator_legend: bool = True
    chart_show_trade_lines: bool = True
    chart_trade_label_mode: Literal["money", "pips", "both"] = "both"
    chart_show_trade_markers: bool = True
    chart_show_pending_markers: bool = False
    chart_show_total_pnl_chip: bool = False


class ChartTemplateConfigSchema(BaseModel):
    """Full appearance configuration saved by a Chart Template (zero drawings or trades)."""

    model_config = ConfigDict(extra="forbid")

    scale_mode: Literal["normal", "log", "percent"] = "normal"
    auto_scale: bool = True
    invert_scale: bool = False
    indicators: list[ChartTemplateIndicatorSpec] = Field(default_factory=list, max_length=32)
    colors: ChartTemplateColorsSchema = Field(default_factory=ChartTemplateColorsSchema)
    legend: ChartTemplateLegendOptionsSchema = Field(
        default_factory=ChartTemplateLegendOptionsSchema
    )


class ChartTemplateSchema(BaseModel):
    """Persisted chart appearance template returned over REST."""

    id: str
    schema_version: int = 1
    name: str
    config: ChartTemplateConfigSchema
    is_default: bool = False
    created_at_utc: datetime
    updated_at_utc: datetime


class ChartTemplateCreateRequest(BaseModel):
    """Save a new chart template (`POST /api/v1/chart-templates`)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=80)
    config: ChartTemplateConfigSchema
    is_default: bool = False

    @field_validator("name")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Chart template name must not be empty.")
        return cleaned


class ChartTemplateUpdateRequest(BaseModel):
    """Rename, update config, or toggle default on an existing chart template."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=80)
    config: ChartTemplateConfigSchema | None = None
    is_default: bool | None = None

    @field_validator("name")
    @classmethod
    def _clean_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Chart template name must not be empty.")
        return cleaned


class ChartTemplateListResponse(BaseModel):
    """Ordered list of saved chart templates (default first, then alphabetical)."""

    templates: list[ChartTemplateSchema] = Field(default_factory=list)


class ChartTemplateDeleteResponse(BaseModel):
    """Response confirming deletion of a chart template."""

    template_id: str
    deleted: bool


class ChartTemplateApplyRequest(BaseModel):
    """Apply a saved chart template to any Explorer symbol or writable Session."""

    model_config = ConfigDict(extra="forbid")

    scope_type: ChartTemplateScopeType
    session_id: str | None = None
    symbol: str = Field(min_length=1)

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned:
            raise ValueError("Symbol must not be blank.")
        return cleaned

    @model_validator(mode="after")
    def _validate_scope(self) -> ChartTemplateApplyRequest:
        sid = self.session_id.strip() if self.session_id is not None else None
        if sid == "":
            sid = None
        if self.scope_type == ChartTemplateScopeType.EXPLORER and sid is not None:
            raise ValueError("Explorer scope apply must have session_id=None.")
        if self.scope_type == ChartTemplateScopeType.SESSION and sid is None:
            raise ValueError("Session scope apply requires session_id.")
        self.session_id = sid
        return self


class ChartTemplateApplyResponse(BaseModel):
    """Applied appearance state and recreated scoped indicator instances."""

    template: ChartTemplateSchema
    indicators: list[ChartIndicatorSchema] = Field(default_factory=list)
    scale_mode: Literal["normal", "log", "percent"]
    auto_scale: bool
    invert_scale: bool
    colors: ChartTemplateColorsSchema
    legend: ChartTemplateLegendOptionsSchema
