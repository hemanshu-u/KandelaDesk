"""Pydantic wire schemas for Phase 5 `/api/v1/sessions` and `/api/v1/session-templates`."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from app.api.schemas import ReplayStateResponse
from app.core.timeframes import Timeframe
from app.engine import AccountMode, IntrabarPolicy, MarginPriceBasis
from app.sessions.models import (
    SessionEndReason,
    SessionEquityPoint,
    SessionRecord,
    SessionSortField,
    SessionStatus,
    SessionSummary,
    SessionTemplateRecord,
    SessionTradeRecord,
)
from app.trading.schemas import (
    ChallengeConfigInput,
    CommissionConfigInput,
    DecimalInput,
    MarginCallConfigInput,
    RiskConfigInput,
    SlippageConfigInput,
    SpreadConfigInput,
    StopOutConfigInput,
    SwapConfigInput,
    TradingStateResponse,
)


class SessionValidationWarningSchema(BaseModel):
    """Non-blocking warning describing short range, gaps, or data changes."""

    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class SessionQuotePreview(BaseModel):
    """Pre-create lot margin & pip value estimate for Wizard Step 5 Review."""

    symbol: str
    entry_price: str
    margin_1_lot: str
    pip_value_1_lot: str
    currency: str
    leverage: int
    conversion_rate_used: str


class SessionRangeCheckRequest(BaseModel):
    """Request for live Wizard range validation, gap warnings, and quote estimate."""

    symbol: str
    date_range_start_utc: datetime
    date_range_end_utc: datetime
    replay_start_utc: datetime | None = None
    currency: str = "USD"
    leverage: int = 100
    conversion_rates: dict[str, DecimalInput] = Field(default_factory=dict)


class SessionRangeCheckResponse(BaseModel):
    """Response for Wizard range coverage/gap inspection and quote preview."""

    symbol: str
    first_bar_utc: datetime | None = None
    last_bar_utc: datetime | None = None
    has_bars_in_range: bool = False
    warnings: list[SessionValidationWarningSchema] = Field(default_factory=list)
    quote_preview: SessionQuotePreview | None = None


class SessionCreateRequest(BaseModel):
    """Create a backtest session cleanly from the New Session Wizard."""

    name: str
    strategy_name: str
    notes: str = ""
    tags: list[str] = Field(default_factory=list)
    symbol: str
    date_range_start_utc: datetime
    date_range_end_utc: datetime
    replay_start_utc: datetime | None = None
    timeframe: Timeframe = Timeframe.H1
    starting_balance: DecimalInput = "10000.00"
    currency: str = "USD"
    leverage: int = 100
    mode: AccountMode = AccountMode.HEDGING
    intrabar_policy: IntrabarPolicy = IntrabarPolicy.PESSIMISTIC
    margin_price_basis: MarginPriceBasis = MarginPriceBasis.OPEN_PRICE
    conversion_rates: dict[str, DecimalInput] = Field(default_factory=dict)
    spread: SpreadConfigInput | None = None
    commission: CommissionConfigInput | None = None
    slippage: SlippageConfigInput | None = None
    swap: SwapConfigInput | None = None
    margin_call: MarginCallConfigInput | None = None
    stop_out: StopOutConfigInput | None = None
    risk: RiskConfigInput | None = None
    challenge: ChallengeConfigInput | None = None
    wipeout_floor: DecimalInput | None = None


class SessionCreateResponse(BaseModel):
    """Created session record + any non-blocking coverage warnings."""

    session: SessionRecord
    warnings: list[SessionValidationWarningSchema] = Field(default_factory=list)


class SessionUpdateRequest(BaseModel):
    """Editable metadata fields on existing sessions (account settings locked)."""

    name: str | None = None
    strategy_name: str | None = None
    notes: str | None = None
    tags: list[str] | None = None


class SessionChartStateUpdateRequest(BaseModel):
    """Persist chart & ticket prefs inside an active session."""

    timeframe: Timeframe | None = None
    scale_mode: str | None = None
    auto_scale: bool | None = None
    invert_scale: bool | None = None
    visible_from_sec: int | None = None
    visible_to_sec: int | None = None
    ticket_prefs: dict[str, Any] | None = None
    colors: dict[str, Any] | None = None
    legend: dict[str, Any] | None = None
    chart_template_id: str | None = None
    chart_template_name: str | None = None
    clear_chart_template: bool | None = None


class SessionEndRequest(BaseModel):
    """Finalize session request (`POST /sessions/{id}/end`)."""

    close_open_positions: bool = True
    cancel_pending_orders: bool = True
    end_reason: SessionEndReason | None = None


class SessionDuplicateRequest(BaseModel):
    """Duplicate session settings cleanly without copying trades/state."""

    name: str | None = None
    strategy_name: str | None = None
    copy_period: bool = True
    copy_drawings: bool = True
    copy_indicators: bool = True
    copy_alerts: bool = True
    copy_chart_template: bool = True
    copy_journal: bool = False
    copy_journal_screenshots: bool = False
    date_range_start_utc: datetime | None = None
    date_range_end_utc: datetime | None = None
    replay_start_utc: datetime | None = None


class SessionDashboardStats(BaseModel):
    """Top-level Dashboard KPI metrics computed across non-archived sessions."""

    total_sessions: int = 0
    active_sessions: int = 0
    paused_sessions: int = 0
    draft_sessions: int = 0
    ended_sessions: int = 0
    total_net_pnl: str = "0.00"
    best_strategy: str | None = None
    best_strategy_net_pnl: str | None = None
    strategies: list[str] = Field(default_factory=list)


class SessionListResponse(BaseModel):
    """Paginated Dashboard session list + KPI summary."""

    items: list[SessionRecord] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0
    sort_by: SessionSortField = SessionSortField.LAST_OPENED
    sort_desc: bool = True
    filter_status: SessionStatus | None = None
    stats: SessionDashboardStats = Field(default_factory=SessionDashboardStats)
    active_session_id: str | None = None


class SessionDetailResponse(BaseModel):
    """Full single session details including trades, equity curve & data staleness."""

    session: SessionRecord
    trades: list[SessionTradeRecord] = Field(default_factory=list)
    equity_curve: list[SessionEquityPoint] = Field(default_factory=list)
    current_data_version: int = 1
    data_version_changed: bool = False


class SessionOpenResponse(BaseModel):
    """State bundle returned upon opening/resuming/inspecting a session."""

    session: SessionRecord
    read_only: bool = False
    warnings: list[SessionValidationWarningSchema] = Field(default_factory=list)
    replay_state: ReplayStateResponse
    trading_state: TradingStateResponse
    chart_state: dict[str, Any] = Field(default_factory=dict)
    saved_at_utc: datetime | None = None
    state_version: int = 1


class SessionSaveResponse(BaseModel):
    """Explicit or debounced save acknowledgement."""

    session: SessionRecord
    saved_at_utc: datetime
    state_version: int
    storage_mode: str = "inline"


class SessionEndResponse(BaseModel):
    """Finalized session record and summary metrics."""

    session: SessionRecord
    summary: SessionSummary
    trades: list[SessionTradeRecord] = Field(default_factory=list)
    equity_curve: list[SessionEquityPoint] = Field(default_factory=list)


class SessionActiveResponse(BaseModel):
    """Currently open active session lookup (`GET /sessions/active`)."""

    active: bool = False
    session: SessionRecord | None = None
    read_only: bool = False
    replay_id: str | None = None
    runtime_id: str | None = None
    saved_at_utc: datetime | None = None
    state_version: int = 0
    chart_state: dict[str, Any] = Field(default_factory=dict)


class SessionDeleteResponse(BaseModel):
    """Delete session response."""

    session_id: str
    deleted: bool


class SessionTemplateCreateRequest(BaseModel):
    """Create a reusable setup template (dates & symbol excluded)."""

    name: str
    config: dict[str, Any] = Field(default_factory=dict)
    is_default: bool = False


class SessionTemplateUpdateRequest(BaseModel):
    """Update template name, config, or default selection."""

    name: str | None = None
    config: dict[str, Any] | None = None
    is_default: bool | None = None


class SessionTemplateListResponse(BaseModel):
    """List all saved session templates."""

    templates: list[SessionTemplateRecord] = Field(default_factory=list)


class SessionTemplateDeleteResponse(BaseModel):
    """Delete template response."""

    template_id: str
    deleted: bool


# WebSocket payload schemas
class WsSessionStatePayload(BaseModel):
    """Broadcast on `session.state` when opened, paused, or saved."""

    session: SessionRecord
    read_only: bool = False
    saved_at_utc: datetime | None = None
    state_version: int = 0


class WsSessionEndOfRangePayload(BaseModel):
    """Broadcast on `session.end_of_range` when replay reaches session range end."""

    session_id: str
    replay_id: str
    cursor_utc: datetime
    open_trades_count: int = 0


class WsSessionFinishedPayload(BaseModel):
    """Broadcast on `session.finished` upon challenge pass/fail, wipeout, or manual finish."""

    session: SessionRecord
    end_reason: SessionEndReason
    summary: SessionSummary
