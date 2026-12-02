"""Pydantic schemas and StrEnums for Phase 9 Alerts (`/api/v1/alerts` & `alert.*` WS)."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel, Field, field_validator

from app.core.contracts import AlertConditionType


class AlertScopeType(StrEnum):
    """Persistence isolation scope matching drawings and indicators."""

    SESSION = "session"
    EXPLORER = "explorer"


class AlertSourceKind(StrEnum):
    """Whether an alert monitors candle price or an indicator output series."""

    PRICE = "price"
    INDICATOR = "indicator"


class AlertTargetKind(StrEnum):
    """Whether the trigger comparison target is a fixed threshold or another indicator line."""

    VALUE = "value"
    INDICATOR = "indicator"


class AlertPriceField(StrEnum):
    """Candle OHLC source extracted for price-based alerts."""

    CLOSE = "close"
    OPEN = "open"
    HIGH = "high"
    LOW = "low"
    HL2 = "hl2"
    HLC3 = "hlc3"
    OHLC4 = "ohlc4"


class AlertTriggerMode(StrEnum):
    """Evaluation firing cadence per bar and across triggers."""

    ONCE_ONLY = "once_only"
    ONCE_PER_BAR = "once_per_bar"
    ONCE_PER_BAR_CLOSE = "once_per_bar_close"


class AlertSoundCue(StrEnum):
    """Available Web Audio alert tone cues."""

    ALERT_PING = "alert_ping"
    ALERT_CHIME = "alert_chime"
    ALERT_URGENT = "alert_urgent"


def normalize_alert_symbol(raw: str) -> str:
    """Normalize symbol identifiers consistently across alert persistence and lookups."""
    cleaned = raw.strip().upper()
    if not cleaned:
        raise ValueError("symbol must not be empty.")
    return cleaned


class AlertRuleSchema(BaseModel):
    """Persisted alert rule stored in SQLite (`alert_rules`)."""

    id: str
    schema_version: int = 1
    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str
    name: str
    source_kind: AlertSourceKind = AlertSourceKind.PRICE
    source_field: AlertPriceField = AlertPriceField.CLOSE
    source_indicator_id: str | None = None
    source_output_key: str = ""
    condition: AlertConditionType
    target_kind: AlertTargetKind = AlertTargetKind.VALUE
    threshold: str = "0"
    target_indicator_id: str | None = None
    target_output_key: str = ""
    timeframe: str = "current"
    trigger_mode: AlertTriggerMode = AlertTriggerMode.ONCE_ONLY
    enabled: bool = True
    triggered_count: int = 0
    last_triggered_at_utc: datetime | None = None
    last_triggered_bar_utc: datetime | None = None
    message: str = ""
    sound_enabled: bool = True
    sound_cue: AlertSoundCue = AlertSoundCue.ALERT_PING
    desktop_notification: bool = True
    popup_toast: bool = True
    color: str = "#f59e0b"
    expires_at_utc: datetime | None = None
    created_at_utc: datetime
    updated_at_utc: datetime


class AlertEventSchema(BaseModel):
    """One recorded trigger firing in `alert_events` and streamed over `alert.triggered`."""

    id: str
    rule_id: str | None = None
    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str
    timeframe: str
    rule_name: str
    condition: AlertConditionType
    source_label: str
    target_label: str
    trigger_price: str
    source_value: str
    target_value: str
    bar_time_utc: datetime
    triggered_at_utc: datetime
    message: str = ""
    acknowledged: bool = False


class AlertListResponse(BaseModel):
    """Combined scoped alert rules and recent trigger history."""

    rules: list[AlertRuleSchema] = Field(default_factory=list)
    events: list[AlertEventSchema] = Field(default_factory=list)
    unacknowledged_count: int = 0


class AlertCreateRequest(BaseModel):
    """Create a new persistent alert rule for a session or Explorer symbol."""

    id: str | None = None
    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str = Field(min_length=1)
    name: str | None = None
    source_kind: AlertSourceKind = AlertSourceKind.PRICE
    source_field: AlertPriceField = AlertPriceField.CLOSE
    source_indicator_id: str | None = None
    source_output_key: str = ""
    condition: AlertConditionType = AlertConditionType.CROSS_ABOVE
    target_kind: AlertTargetKind = AlertTargetKind.VALUE
    threshold: str | float | int = "0"
    target_indicator_id: str | None = None
    target_output_key: str = ""
    timeframe: str = "current"
    trigger_mode: AlertTriggerMode = AlertTriggerMode.ONCE_ONLY
    enabled: bool = True
    message: str = ""
    sound_enabled: bool = True
    sound_cue: AlertSoundCue = AlertSoundCue.ALERT_PING
    desktop_notification: bool = True
    popup_toast: bool = True
    color: str = "#f59e0b"
    expires_at_utc: datetime | None = None
    seed_price: str | float | None = None

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, v: str) -> str:
        return normalize_alert_symbol(v)


class AlertUpdateRequest(BaseModel):
    """Patch alert rule configuration, threshold (e.g. chart drag), enabled/re-arm, or notes."""

    name: str | None = None
    condition: AlertConditionType | None = None
    threshold: str | float | int | None = None
    source_kind: AlertSourceKind | None = None
    source_field: AlertPriceField | None = None
    source_indicator_id: str | None = None
    source_output_key: str | None = None
    target_kind: AlertTargetKind | None = None
    target_indicator_id: str | None = None
    target_output_key: str | None = None
    timeframe: str | None = None
    trigger_mode: AlertTriggerMode | None = None
    enabled: bool | None = None
    message: str | None = None
    sound_enabled: bool | None = None
    sound_cue: AlertSoundCue | None = None
    desktop_notification: bool | None = None
    popup_toast: bool | None = None
    color: str | None = None
    expires_at_utc: datetime | None = None
    clear_expiration: bool = False
    seed_price: str | float | None = None


class AlertDeleteResponse(BaseModel):
    """Response confirming rule deletion."""

    id: str
    deleted: bool


class AlertEventsAckRequest(BaseModel):
    """Mark all or specified alert events acknowledged or clear log."""

    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str = Field(min_length=1)
    event_ids: list[str] | None = None
    clear_all: bool = False

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, v: str) -> str:
        return normalize_alert_symbol(v)


class AlertEventsAckResponse(BaseModel):
    """Updated unacknowledged count after ack/clear."""

    acknowledged_count: int
    unacknowledged_count: int
    cleared: bool = False


class AlertEvaluateRequest(BaseModel):
    """Explicit evaluation request useful for deterministic checks or live bar pushes."""

    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str = Field(min_length=1)
    timeframe: str = "1m"
    bar_time_utc: datetime
    open: float
    high: float
    low: float
    close: float
    forming: bool = False
    indicator_values: dict[str, dict[str, float | None]] = Field(default_factory=dict)

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, v: str) -> str:
        return normalize_alert_symbol(v)


class AlertEvaluateResponse(BaseModel):
    """Result of explicit bar evaluation."""

    triggered: list[AlertEventSchema] = Field(default_factory=list)


class WsAlertTriggeredPayload(BaseModel):
    """Payload broadcast on `alert.triggered` whenever an alert fires."""

    seq: int = 0
    replay_id: str | None = None
    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str
    event: AlertEventSchema
    updated_rule: AlertRuleSchema


class WsAlertStatePayload(BaseModel):
    """Payload broadcast on `alert.state` (e.g. rewind pruning or rule sync)."""

    scope_type: AlertScopeType
    session_id: str | None = None
    symbol: str
    rules: list[AlertRuleSchema] = Field(default_factory=list)
    events: list[AlertEventSchema] = Field(default_factory=list)
    unacknowledged_count: int = 0
    reason: str = "sync"
