"""Domain models for Phase 5 Sessions & Persistence."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field

from app.core.timeframes import Timeframe


class SessionStatus(StrEnum):
    """Lifecycle status persisted on `sessions.status`."""

    DRAFT = "draft"
    ACTIVE = "active"
    PAUSED = "paused"
    ENDED = "ended"
    ARCHIVED = "archived"


class SessionEndReason(StrEnum):
    """Reason a session transitioned into `ended`."""

    MANUAL = "manual"
    END_OF_DATA = "end_of_data"
    CHALLENGE_PASSED = "challenge_passed"
    CHALLENGE_FAILED = "challenge_failed"
    STOP_OUT_WIPEOUT = "stop_out_wipeout"


class SessionSortField(StrEnum):
    """Supported Dashboard sort keys."""

    LAST_OPENED = "last_opened"
    CREATED = "created"
    NET_PNL = "net_pnl"


class SessionEquityPoint(BaseModel):
    """Downsampled timestamped balance/equity sample persisted in `session_equity`."""

    time_utc: datetime
    balance: str
    equity: str


class SessionTradeRecord(BaseModel):
    """Flattened closed trade record stored in `session_trades`."""

    id: str
    session_id: str
    position_id: str
    symbol: str
    side: str
    volume: str
    open_time_utc: datetime
    close_time_utc: datetime
    open_price: str
    close_price: str
    gross_pnl: str
    commission: str
    swap: str
    net_pnl: str
    close_reason: str
    r_multiple: str | None = None
    mae_money: str | None = None
    mfe_money: str | None = None
    spread_cost: str = "0.00"
    slippage_cost: str = "0.00"
    ambiguous: bool = False


class SessionSummary(BaseModel):
    """Running or final financial and progress statistics stored as `summary_json`."""

    net_pnl: str = "0.00"
    return_percent: str = "0.00"
    gross_pnl: str = "0.00"
    total_trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    win_rate_percent: str = "0.00"
    profit_factor: str | None = None
    max_drawdown_money: str = "0.00"
    max_drawdown_percent: str = "0.00"
    best_trade_net: str | None = None
    worst_trade_net: str | None = None
    total_commission: str = "0.00"
    total_swap: str = "0.00"
    total_spread_cost: str = "0.00"
    total_slippage_cost: str = "0.00"
    total_costs: str = "0.00"
    days_simulated: int = 0
    open_trades_count: int = 0
    closed_at_end_count: int = 0
    final_balance: str = "0.00"
    final_equity: str = "0.00"
    progress_percent: float = 0.0
    cursor_utc: datetime | None = None
    equity_sparkline: list[SessionEquityPoint] = Field(default_factory=list)


class SessionChartState(BaseModel):
    """Chart UI snapshot bound to a session."""

    symbol: str
    timeframe: Timeframe = Timeframe.H1
    anchor: dict[str, Any] = Field(default_factory=dict)
    scale_mode: str = "normal"
    auto_scale: bool = True
    invert_scale: bool = False
    visible_from_sec: int | None = None
    visible_to_sec: int | None = None


class SessionRecord(BaseModel):
    """Full persistent metadata row from SQLite `sessions`."""

    id: str
    name: str
    strategy_name: str
    notes: str = ""
    tags: list[str] = Field(default_factory=list)
    symbol: str
    timeframe_last_used: Timeframe = Timeframe.H1
    date_range_start_utc: datetime
    date_range_end_utc: datetime
    replay_start_utc: datetime
    status: SessionStatus = SessionStatus.DRAFT
    pre_archive_status: SessionStatus | None = None
    created_at_utc: datetime
    updated_at_utc: datetime
    last_opened_at_utc: datetime | None = None
    ended_at_utc: datetime | None = None
    end_reason: SessionEndReason | None = None
    account_config: dict[str, Any] = Field(default_factory=dict)
    cost_config: dict[str, Any] = Field(default_factory=dict)
    risk_config: dict[str, Any] = Field(default_factory=dict)
    challenge_config: dict[str, Any] = Field(default_factory=dict)
    conversion_rates: dict[str, str] = Field(default_factory=dict)
    chart_appearance: dict[str, Any] = Field(default_factory=dict)
    schema_version: int = 1
    data_version: int = 1
    summary: SessionSummary = Field(default_factory=SessionSummary)


class SessionStateBundle(BaseModel):
    """Complete serialized checkpoint payload stored in `session_state` or compressed blob."""

    session_id: str
    replay_state: dict[str, Any]
    runtime_state: dict[str, Any]
    chart_state: dict[str, Any]
    saved_at_utc: datetime
    state_version: int = 1
    storage_mode: str = "inline"
    recovered_from_backup: bool = False


class SessionTemplateRecord(BaseModel):
    """Reusable strategy setup preset stored in `session_templates`."""

    id: str
    name: str
    config: dict[str, Any] = Field(default_factory=dict)
    is_default: bool = False
    created_at_utc: datetime
    updated_at_utc: datetime
