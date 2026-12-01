"""Headless Phase 5 backtest session management & persistence."""

from app.sessions.manager import SessionManager
from app.sessions.models import (
    SessionChartState,
    SessionEndReason,
    SessionEquityPoint,
    SessionRecord,
    SessionSortField,
    SessionStateBundle,
    SessionStatus,
    SessionSummary,
    SessionTemplateRecord,
    SessionTradeRecord,
)
from app.sessions.repository import DEFAULT_BLOB_THRESHOLD_BYTES, SessionRepository
from app.sessions.summary import (
    build_session_chart_state,
    compute_session_summary,
    downsample_equity_curve,
    extract_closed_trades,
)
from app.sessions.validation import (
    SessionValidationWarning,
    ValidatedSessionCreation,
    inspect_range_warnings,
    validate_session_create,
)

__all__ = [
    "DEFAULT_BLOB_THRESHOLD_BYTES",
    "SessionChartState",
    "SessionEndReason",
    "SessionEquityPoint",
    "SessionManager",
    "SessionRecord",
    "SessionRepository",
    "SessionSortField",
    "SessionStateBundle",
    "SessionStatus",
    "SessionSummary",
    "SessionTemplateRecord",
    "SessionTradeRecord",
    "SessionValidationWarning",
    "ValidatedSessionCreation",
    "build_session_chart_state",
    "compute_session_summary",
    "downsample_equity_curve",
    "extract_closed_trades",
    "inspect_range_warnings",
    "validate_session_create",
]
