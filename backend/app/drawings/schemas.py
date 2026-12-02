"""Pydantic v2 wire and persistence schemas for Phase 7 `/api/v1/drawings`."""

from __future__ import annotations

import json
import math
from datetime import datetime
from decimal import Decimal, InvalidOperation
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator

from app.core.timeframes import Timeframe, ensure_utc, parse_iso_utc

MAX_DRAWING_PROPS_BYTES = 65_536


class DrawingScopeType(StrEnum):
    """Storage isolation scope for chart drawings."""

    SESSION = "session"
    EXPLORER = "explorer"


class DrawingToolType(StrEnum):
    """Persisted chart drawing tool identifiers (Measure and Cursor are transient)."""

    TRENDLINE = "trendline"
    RAY = "ray"
    HORIZONTAL_LINE = "horizontal_line"
    VERTICAL_LINE = "vertical_line"
    RECTANGLE = "rectangle"
    PARALLEL_CHANNEL = "parallel_channel"
    FIB_RETRACEMENT = "fib_retracement"
    FIB_EXTENSION = "fib_extension"
    TEXT = "text"
    ARROW = "arrow"


REQUIRED_ANCHOR_COUNTS: dict[DrawingToolType, int] = {
    DrawingToolType.TRENDLINE: 2,
    DrawingToolType.RAY: 2,
    DrawingToolType.HORIZONTAL_LINE: 1,
    DrawingToolType.VERTICAL_LINE: 1,
    DrawingToolType.RECTANGLE: 2,
    DrawingToolType.PARALLEL_CHANNEL: 3,
    DrawingToolType.FIB_RETRACEMENT: 2,
    DrawingToolType.FIB_EXTENSION: 3,
    DrawingToolType.TEXT: 1,
    DrawingToolType.ARROW: 2,
}


def _normalize_symbol(symbol: str) -> str:
    cleaned = symbol.strip().upper()
    if not cleaned:
        raise ValueError("symbol must not be blank.")
    return cleaned


def _validate_scope_pair(scope_type: DrawingScopeType, session_id: str | None) -> str | None:
    cleaned_id = session_id.strip() if session_id is not None else None
    if cleaned_id == "":
        cleaned_id = None
    if scope_type == DrawingScopeType.EXPLORER and cleaned_id is not None:
        raise ValueError("Explorer scope drawings must have session_id=None.")
    if scope_type == DrawingScopeType.SESSION and cleaned_id is None:
        raise ValueError("Session scope drawings require a non-empty session_id.")
    return cleaned_id


def _validate_props_dict(props: dict[str, Any]) -> dict[str, Any]:
    def _check_finite(val: Any) -> None:
        if isinstance(val, float) and not math.isfinite(val):
            raise ValueError("props must not contain NaN or Infinity.")
        if isinstance(val, dict):
            for nested in val.values():
                _check_finite(nested)
        elif isinstance(val, list):
            for item in val:
                _check_finite(item)

    _check_finite(props)
    encoded = json.dumps(props, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_DRAWING_PROPS_BYTES:
        raise ValueError(
            f"props JSON size ({len(encoded)} bytes) exceeds {MAX_DRAWING_PROPS_BYTES} bytes."
        )
    return props


def _dedupe_timeframes(tfs: list[Timeframe]) -> list[Timeframe]:
    seen: set[Timeframe] = set()
    ordered: list[Timeframe] = []
    for tf in tfs:
        if tf not in seen:
            seen.add(tf)
            ordered.append(tf)
    return ordered


def normalize_anchor_price_str(value: Any) -> str:
    """Validate a Decimal string price anchor, rejecting floats, booleans, and non-finite inputs."""
    if isinstance(value, (bool, float)):
        raise ValueError("Anchor price must be a Decimal string (not float or bool).")
    if isinstance(value, Decimal):
        dec = value
    elif isinstance(value, int):
        dec = Decimal(value)
    elif isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Anchor price must not be blank.")
        try:
            dec = Decimal(cleaned)
        except InvalidOperation as exc:
            raise ValueError(f"Anchor price is not a valid decimal: {value!r}") from exc
    else:
        raise ValueError(f"Unsupported anchor price type: {type(value).__name__}")

    if not dec.is_finite():
        raise ValueError(f"Anchor price must be finite, got {value!r}.")
    return format(dec, "f")


class DrawingAnchorSchema(BaseModel):
    """Time-price chart coordinate independent of pixels, bar indexes, and timeframes."""

    time_utc: datetime
    price: str

    @field_validator("time_utc", mode="before")
    @classmethod
    def _validate_time_utc(cls, value: Any) -> datetime:
        if isinstance(value, str):
            return parse_iso_utc(value)
        if isinstance(value, datetime):
            return ensure_utc(value, assume_utc_if_naive=False)
        raise ValueError("time_utc must be an ISO-8601 UTC timestamp string or aware datetime.")

    @field_validator("price", mode="before")
    @classmethod
    def _validate_price(cls, value: Any) -> str:
        return normalize_anchor_price_str(value)


class ChartDrawingSchema(BaseModel):
    """Canonical persisted chart drawing object."""

    id: str
    schema_version: int = 1
    scope_type: DrawingScopeType
    session_id: str | None = None
    symbol: str
    tool_type: DrawingToolType
    name: str = ""
    anchors: list[DrawingAnchorSchema]
    props: dict[str, Any] = Field(default_factory=dict)
    visible_timeframes: list[Timeframe] = Field(default_factory=list)
    z_order: int = 0
    locked: bool = False
    hidden: bool = False
    created_at_utc: datetime
    updated_at_utc: datetime


class DrawingCreateRequest(BaseModel):
    """Create a persisted drawing annotation inside a session or Explorer scope."""

    id: str | None = None
    scope_type: DrawingScopeType
    session_id: str | None = None
    symbol: str
    tool_type: DrawingToolType
    name: str = ""
    anchors: list[DrawingAnchorSchema]
    props: dict[str, Any] = Field(default_factory=dict)
    visible_timeframes: list[Timeframe] = Field(default_factory=list)
    z_order: int | None = None
    locked: bool = False
    hidden: bool = False

    @field_validator("id")
    @classmethod
    def _validate_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned or len(cleaned) > 128:
            raise ValueError("Drawing id must be 1..128 non-blank characters.")
        return cleaned

    @field_validator("symbol")
    @classmethod
    def _validate_symbol(cls, value: str) -> str:
        return _normalize_symbol(value)

    @field_validator("props")
    @classmethod
    def _validate_props(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_props_dict(value)

    @field_validator("visible_timeframes")
    @classmethod
    def _validate_tfs(cls, value: list[Timeframe]) -> list[Timeframe]:
        return _dedupe_timeframes(value)

    @model_validator(mode="after")
    def _validate_consistency(self) -> DrawingCreateRequest:
        self.session_id = _validate_scope_pair(self.scope_type, self.session_id)
        expected_anchors = REQUIRED_ANCHOR_COUNTS[self.tool_type]
        if len(self.anchors) != expected_anchors:
            raise ValueError(
                f"Tool {self.tool_type.value!r} requires exactly {expected_anchors} "
                f"anchor(s), got {len(self.anchors)}."
            )
        return self


class DrawingUpdateRequest(BaseModel):
    """Patch drawing anchors, appearance props, visibility, lock state, name, or z-order."""

    name: str | None = None
    anchors: list[DrawingAnchorSchema] | None = None
    props: dict[str, Any] | None = None
    visible_timeframes: list[Timeframe] | None = None
    z_order: int | None = None
    locked: bool | None = None
    hidden: bool | None = None

    @field_validator("props")
    @classmethod
    def _validate_props(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        return _validate_props_dict(value)

    @field_validator("visible_timeframes")
    @classmethod
    def _validate_tfs(cls, value: list[Timeframe] | None) -> list[Timeframe] | None:
        if value is None:
            return None
        return _dedupe_timeframes(value)


class DrawingBatchOpKind(StrEnum):
    """Supported operations within `/api/v1/drawings/batch`."""

    UPSERT = "upsert"
    UPDATE = "update"
    DELETE = "delete"


class DrawingBatchItem(BaseModel):
    """Single mutation item in a batch drawing sync transaction."""

    op: DrawingBatchOpKind
    drawing_id: str | None = None
    create: DrawingCreateRequest | None = None
    update: DrawingUpdateRequest | None = None

    @model_validator(mode="after")
    def _validate_item(self) -> DrawingBatchItem:
        if self.op == DrawingBatchOpKind.UPSERT and self.create is None:
            raise ValueError("Batch 'upsert' operation requires 'create'.")
        if self.op == DrawingBatchOpKind.UPDATE and (
            not self.drawing_id or self.update is None
        ):
            raise ValueError("Batch 'update' operation requires 'drawing_id' and 'update'.")
        if self.op == DrawingBatchOpKind.DELETE and not self.drawing_id:
            raise ValueError("Batch 'delete' operation requires 'drawing_id'.")
        return self


class DrawingBatchRequest(BaseModel):
    """Atomic multi-drawing upsert/update/delete/reorder payload scoped to session or Explorer."""

    scope_type: DrawingScopeType
    session_id: str | None = None
    symbol: str
    ops: list[DrawingBatchItem] = Field(default_factory=list)
    ordered_ids: list[str] | None = None

    @field_validator("symbol")
    @classmethod
    def _validate_symbol(cls, value: str) -> str:
        return _normalize_symbol(value)

    @model_validator(mode="after")
    def _validate_scope(self) -> DrawingBatchRequest:
        self.session_id = _validate_scope_pair(self.scope_type, self.session_id)
        return self


class DrawingListResponse(BaseModel):
    """Response for GET `/api/v1/drawings`."""

    drawings: list[ChartDrawingSchema]
    tool_defaults: dict[str, dict[str, Any]] = Field(default_factory=dict)


class DrawingBatchResponse(BaseModel):
    """Response after atomic `/api/v1/drawings/batch` transaction."""

    drawings: list[ChartDrawingSchema]
    deleted_ids: list[str] = Field(default_factory=list)


class DrawingDeleteResponse(BaseModel):
    """Response for DELETE `/api/v1/drawings/{drawing_id}`."""

    id: str
    deleted: bool


class DrawingClearScopeResponse(BaseModel):
    """Response for DELETE `/api/v1/drawings` scope clear."""

    deleted_count: int


class DrawingToolDefaultSchema(BaseModel):
    """Persisted per-tool default style settings."""

    tool_type: DrawingToolType
    props: dict[str, Any] = Field(default_factory=dict)
    updated_at_utc: datetime


class UpdateDrawingToolDefaultRequest(BaseModel):
    """Save default props for a drawing tool type."""

    props: dict[str, Any]

    @field_validator("props")
    @classmethod
    def _validate_props(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_props_dict(value)


class DrawingToolDefaultsResponse(BaseModel):
    """Response returning saved defaults keyed by DrawingToolType."""

    defaults: dict[str, dict[str, Any]] = Field(default_factory=dict)
