"""Pydantic schemas and compact internal dataclasses for Phase 10 Analytics."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator


def validate_hhmm(value: str, field_name: str) -> str:
    """Validate strict 24-hour `HH:MM` clock strings (`00:00`..`23:59`)."""
    cleaned = value.strip()
    parts = cleaned.split(":")
    if len(parts) != 2 or len(parts[0]) != 2 or len(parts[1]) != 2:
        raise ValueError(f"{field_name} must use HH:MM format, got {value!r}.")
    try:
        hour = int(parts[0])
        minute = int(parts[1])
    except ValueError as exc:
        raise ValueError(f"{field_name} must use numeric HH:MM format, got {value!r}.") from exc
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError(f"{field_name} out of range (00:00..23:59), got {value!r}.")
    return cleaned


class SessionWindowConfig(BaseModel):
    """Configurable UTC trading session window (`[start_utc, end_utc)`)."""

    name: str
    start_utc: str
    end_utc: str

    @field_validator("name")
    @classmethod
    def _clean_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Session window name must not be empty.")
        return cleaned

    @field_validator("start_utc")
    @classmethod
    def _clean_start(cls, v: str) -> str:
        return validate_hhmm(v, "start_utc")

    @field_validator("end_utc")
    @classmethod
    def _clean_end(cls, v: str) -> str:
        return validate_hhmm(v, "end_utc")


class AnalyticsSettingsSchema(BaseModel):
    """Persisted analytics configuration (UTC session windows & journal mistakes checklist)."""

    session_windows: list[SessionWindowConfig] = Field(default_factory=list)
    mistakes_checklist: list[str] = Field(default_factory=list)
    risk_free_rate_annual: str = "0"


class UpdateAnalyticsSettingsRequest(BaseModel):
    """Partial or full update to persisted analytics settings."""

    session_windows: list[SessionWindowConfig] | None = None
    mistakes_checklist: list[str] | None = None
    risk_free_rate_annual: str | None = None


class SideSplitStats(BaseModel):
    """Side-specific performance split (`long` or `short`)."""

    trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    breakeven_trades: int = 0
    win_rate_percent: str = "0.00"
    net_pnl: str = "0.00"
    gross_pnl: str = "0.00"
    profit_factor: str | None = None
    profit_factor_display: str = "n/a"
    expectancy_money: str = "0.00"
    avg_r: str | None = None


class CostsBreakdown(BaseModel):
    """Cost decomposition and share relative to gross P&L / gross profit."""

    commission: str = "0.00"
    swap: str = "0.00"
    spread: str = "0.00"
    slippage: str = "0.00"
    total_costs: str = "0.00"
    gross_pnl: str = "0.00"
    gross_profit: str = "0.00"
    share_of_gross_pnl_percent: str | None = None
    share_of_gross_profit_percent: str | None = None
    commission_share_percent: str = "0.00"
    swap_share_percent: str = "0.00"
    spread_share_percent: str = "0.00"
    slippage_share_percent: str = "0.00"


class MaeMfeStats(BaseModel):
    """Maximum Adverse/Favorable Excursion summary across closed trades."""

    trades_with_excursion: int = 0
    avg_mae_money: str | None = None
    max_mae_money: str | None = None
    avg_mfe_money: str | None = None
    max_mfe_money: str | None = None
    avg_mae_winners: str | None = None
    avg_mae_losers: str | None = None
    avg_mfe_winners: str | None = None
    avg_mfe_losers: str | None = None


class RiskMetrics(BaseModel):
    """Drawdown depth/duration/recovery, Sharpe/Sortino & best/worst trading day."""

    max_drawdown_money: str = "0.00"
    max_drawdown_percent: str = "0.00"
    max_drawdown_peak_utc: datetime | None = None
    max_drawdown_trough_utc: datetime | None = None
    max_drawdown_recovery_utc: datetime | None = None
    max_drawdown_duration_seconds: int = 0
    max_drawdown_recovery_seconds: int | None = None
    longest_drawdown_duration_seconds: int = 0
    is_recovered: bool = True
    sharpe_ratio: str | None = None
    sortino_ratio: str | None = None
    sharpe_display: str = "n/a"
    sortino_display: str = "n/a"
    sharpe_sortino_method: str = (
        "daily_simple_returns_sample_ddof1_annualized_sqrt252"
    )
    sharpe_sortino_days: int = 0
    sharpe_sortino_approximate: bool = True
    sharpe_sortino_note: str | None = None
    best_day_date: str | None = None
    best_day_pnl: str | None = None
    best_day_return_percent: str | None = None
    worst_day_date: str | None = None
    worst_day_pnl: str | None = None
    worst_day_return_percent: str | None = None


class AnalyticsSummary(BaseModel):
    """Headline statistical metrics computed strictly in Python `Decimal`."""

    starting_balance: str = "0.00"
    final_balance: str = "0.00"
    final_equity: str = "0.00"
    currency: str = "USD"
    net_pnl: str = "0.00"
    gross_pnl: str = "0.00"
    return_percent: str = "0.00"
    total_trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    breakeven_trades: int = 0
    open_trades_count: int = 0
    win_rate_percent: str = "0.00"
    profit_factor: str | None = None
    profit_factor_display: str = "n/a"
    profit_factor_infinite: bool = False
    expectancy_money: str = "0.00"
    expectancy_r: str | None = None
    avg_win: str | None = None
    avg_loss: str | None = None
    payoff_ratio: str | None = None
    payoff_ratio_display: str = "n/a"
    avg_r: str | None = None
    best_r: str | None = None
    worst_r: str | None = None
    r_trades_count: int = 0
    best_trade_net: str | None = None
    best_trade_position_id: str | None = None
    worst_trade_net: str | None = None
    worst_trade_position_id: str | None = None
    max_consecutive_wins: int = 0
    max_consecutive_losses: int = 0
    avg_hold_seconds: int = 0
    min_hold_seconds: int = 0
    max_hold_seconds: int = 0
    time_in_market_seconds: int = 0
    total_elapsed_seconds: int = 0
    exposure_percent: str = "0.00"
    long_split: SideSplitStats = Field(default_factory=SideSplitStats)
    short_split: SideSplitStats = Field(default_factory=SideSplitStats)
    costs: CostsBreakdown = Field(default_factory=CostsBreakdown)
    mae_mfe: MaeMfeStats = Field(default_factory=MaeMfeStats)
    ambiguous_fill_count: int = 0


class BreakdownBucket(BaseModel):
    """Uniform metric row for hour, weekday, month, session, side, reason, lot, hold."""

    key: str
    label: str
    trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    win_rate_percent: str = "0.00"
    net_pnl: str = "0.00"
    gross_pnl: str = "0.00"
    profit_factor: str | None = None
    profit_factor_display: str = "n/a"
    expectancy_money: str = "0.00"


class AnalyticsBreakdowns(BaseModel):
    """All eight dimensional performance breakdowns."""

    by_hour: list[BreakdownBucket] = Field(default_factory=list)
    by_weekday: list[BreakdownBucket] = Field(default_factory=list)
    by_month: list[BreakdownBucket] = Field(default_factory=list)
    by_trading_session: list[BreakdownBucket] = Field(default_factory=list)
    by_side: list[BreakdownBucket] = Field(default_factory=list)
    by_close_reason: list[BreakdownBucket] = Field(default_factory=list)
    by_lot_bucket: list[BreakdownBucket] = Field(default_factory=list)
    by_holding_bucket: list[BreakdownBucket] = Field(default_factory=list)


class EquityCurveChartPoint(BaseModel):
    """Time-aligned equity, balance & drawdown sample (downsampled when long)."""

    time_utc: datetime
    time_sec: int
    balance: str
    equity: str
    return_percent: str
    drawdown_money: str
    drawdown_percent: str


class AnalyticsTradeMarker(BaseModel):
    """Clickable equity-curve marker mapping directly to a closed position."""

    position_id: str
    open_time_utc: datetime
    close_time_utc: datetime
    time_sec: int
    side: str
    volume: str
    net_pnl: str
    return_percent: str
    r_multiple: str | None = None
    close_reason: str


class RollingStatPoint(BaseModel):
    """Rolling win-rate and expectancy sample over consecutive closed trades."""

    trade_index: int
    close_time_utc: datetime
    window_size: int
    win_rate_percent: str
    expectancy_money: str
    expectancy_r: str | None = None


class PnlDistributionBin(BaseModel):
    """Histogram bucket of closed-trade net P&L."""

    bin_start: str
    bin_end: str
    label: str
    count: int = 0
    winners: int = 0
    losers: int = 0


class PeriodPnlRow(BaseModel):
    """Daily, weekly, or monthly realized & equity P&L summary row."""

    period: str
    net_pnl: str
    return_percent: str
    trades: int = 0
    equity_end: str = "0.00"


class MonthlyGridCell(BaseModel):
    """Single month cell inside a year row of the monthly returns heatmap."""

    month: int
    net_pnl: str | None = None
    return_percent: str | None = None
    trades: int = 0


class MonthlyGridYearRow(BaseModel):
    """Calendar year row holding months 1..12 and YTD totals."""

    year: int
    months: list[MonthlyGridCell] = Field(default_factory=list)
    ytd_pnl: str = "0.00"
    ytd_return_percent: str = "0.00"
    trades: int = 0


class AnalyticsSeries(BaseModel):
    """Chart-ready time series and histograms."""

    equity_curve: list[EquityCurveChartPoint] = Field(default_factory=list)
    trade_markers: list[AnalyticsTradeMarker] = Field(default_factory=list)
    rolling_metrics: list[RollingStatPoint] = Field(default_factory=list)
    pnl_distribution: list[PnlDistributionBin] = Field(default_factory=list)
    daily_pnl: list[PeriodPnlRow] = Field(default_factory=list)
    weekly_pnl: list[PeriodPnlRow] = Field(default_factory=list)
    monthly_pnl: list[PeriodPnlRow] = Field(default_factory=list)
    monthly_grid: list[MonthlyGridYearRow] = Field(default_factory=list)
    equity_downsampled: bool = False
    equity_total_points: int = 0


class JournalCountsSummary(BaseModel):
    """Quick journal coverage counters attached to a session analytics response."""

    annotated_trades: int = 0
    hidden_entries: int = 0
    has_review: bool = False
    review_rating: int | None = None


class SessionAnalyticsResponse(BaseModel):
    """Complete headless analytics report for one session, strategy, or all sessions."""

    scope: Literal["session", "strategy", "all"] = "session"
    session_id: str | None = None
    session_name: str | None = None
    strategy_name: str | None = None
    symbol: str | None = None
    currency: str = "USD"
    status: str | None = None
    read_only: bool = False
    is_live: bool = False
    history_version: int = 0
    display_timezone: str = "Asia/Kolkata"
    period_start_utc: datetime | None = None
    period_end_utc: datetime | None = None
    cursor_utc: datetime | None = None
    computed_at_utc: datetime
    cache_hit: bool = False
    summary: AnalyticsSummary
    risk: RiskMetrics
    breakdowns: AnalyticsBreakdowns
    series: AnalyticsSeries
    journal_summary: JournalCountsSummary = Field(default_factory=JournalCountsSummary)


class StrategyAggregateRow(BaseModel):
    """Per-strategy rollup row for the Dashboard Strategies view."""

    strategy_name: str
    sessions_count: int = 0
    ended_sessions_count: int = 0
    total_trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    win_rate_percent: str = "0.00"
    net_pnl: str = "0.00"
    gross_pnl: str = "0.00"
    profit_factor: str | None = None
    profit_factor_display: str = "n/a"
    avg_drawdown_percent: str = "0.00"
    avg_drawdown_money: str = "0.00"
    max_drawdown_percent: str = "0.00"
    symbols: list[str] = Field(default_factory=list)
    session_ids: list[str] = Field(default_factory=list)


class StrategyListAnalyticsResponse(BaseModel):
    """All strategies rollup alongside global portfolio totals."""

    strategies: list[StrategyAggregateRow] = Field(default_factory=list)
    all_sessions_summary: AnalyticsSummary
    all_sessions_risk: RiskMetrics
    display_timezone: str = "Asia/Kolkata"


class CompareMetricCell(BaseModel):
    """One session's metric value inside a comparison row."""

    session_id: str
    value: str
    is_best: bool = False
    is_worst: bool = False


class CompareMetricRow(BaseModel):
    """One statistic compared side-by-side across selected sessions."""

    metric_key: str
    label: str
    higher_is_better: bool = True
    cells: list[CompareMetricCell] = Field(default_factory=list)


class CompareSessionCurve(BaseModel):
    """Normalized equity curve and metadata for a single compared session."""

    session_id: str
    session_name: str
    strategy_name: str
    symbol: str
    currency: str
    status: str
    normalized_points: list[EquityCurveChartPoint] = Field(default_factory=list)


class CompareSessionsResponse(BaseModel):
    """Multi-session overlay comparison payload."""

    sessions: list[CompareSessionCurve] = Field(default_factory=list)
    comparison_rows: list[CompareMetricRow] = Field(default_factory=list)
    display_timezone: str = "Asia/Kolkata"


class CompareSessionsRequest(BaseModel):
    """Compare either 2+ explicit session IDs or all sessions of one strategy."""

    session_ids: list[str] | None = None
    strategy_name: str | None = None


class ExportCopyRequest(BaseModel):
    """Save a copy of an exported CSV/JSON/PDF artifact into `%APPDATA%/TradingAstra/exports`."""

    filename: str
    content_base64: str | None = None
    content_text: str | None = None


class ExportCopyResponse(BaseModel):
    """Result returned after saving an export copy into the app's exports directory."""

    ok: bool = True
    filename: str
    path: str
    size_bytes: int


# ------------------------------------------------------------------
# Fast internal Decimal records (avoid Pydantic overhead inside 10k loops)
# ------------------------------------------------------------------
@dataclass(frozen=True, slots=True)
class FastTrade:
    """Compact Decimal representation of a single closed trade."""

    position_id: str
    symbol: str
    side: str
    volume: Decimal
    open_time_utc: datetime
    close_time_utc: datetime
    open_price: Decimal
    close_price: Decimal
    gross_pnl: Decimal
    commission: Decimal
    swap: Decimal
    spread_cost: Decimal
    slippage_cost: Decimal
    net_pnl: Decimal
    close_reason: str
    r_multiple: Decimal | None
    mae_money: Decimal | None
    mfe_money: Decimal | None
    ambiguous: bool = False


@dataclass(frozen=True, slots=True)
class FastEquityPoint:
    """Compact Decimal representation of one equity curve point."""

    time_utc: datetime
    balance: Decimal
    equity: Decimal


@dataclass(frozen=True, slots=True)
class FastOpenInterval:
    """Open position `[open_time_utc, cursor_utc]` for accurate live exposure calc."""

    open_time_utc: datetime
    end_time_utc: datetime
