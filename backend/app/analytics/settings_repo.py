"""SQLite repository for analytics session windows, mistakes checklist, and RF rate."""

from __future__ import annotations

import json
from decimal import Decimal, InvalidOperation

from app.analytics.models import AnalyticsSettingsSchema, SessionWindowConfig
from app.core.errors import BadRequestError
from app.core.timeframes import format_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager

DEFAULT_SESSION_WINDOWS: tuple[dict[str, str], ...] = (
    {"name": "Asia", "start_utc": "00:00", "end_utc": "07:00"},
    {"name": "London", "start_utc": "07:00", "end_utc": "13:00"},
    {"name": "New York", "start_utc": "13:00", "end_utc": "21:00"},
)

DEFAULT_MISTAKES_CHECKLIST: tuple[str, ...] = (
    "FOMO Entry",
    "Moved SL Wider",
    "Early Exit",
    "Over-Leveraged",
    "Revenge Trade",
    "Ignored Plan",
)


class AnalyticsSettingsRepository:
    """Reads and updates the singleton `analytics_settings` configuration row."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    def get_settings(self) -> AnalyticsSettingsSchema:
        """Return active analytics settings with safe defaults."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM analytics_settings WHERE id = 1;"
            ).fetchone()
        if row is None:
            return AnalyticsSettingsSchema(
                session_windows=[SessionWindowConfig(**w) for w in DEFAULT_SESSION_WINDOWS],
                mistakes_checklist=list(DEFAULT_MISTAKES_CHECKLIST),
                risk_free_rate_annual="0",
            )
        windows_raw = json.loads(str(row["session_windows_json"] or "[]"))
        windows = [SessionWindowConfig.model_validate(w) for w in windows_raw]
        mistakes_raw = json.loads(str(row["mistakes_checklist_json"] or "[]"))
        mistakes = [str(m).strip() for m in mistakes_raw if str(m).strip()]
        rf = str(row["risk_free_rate_annual"] or "0")
        return AnalyticsSettingsSchema(
            session_windows=windows,
            mistakes_checklist=mistakes,
            risk_free_rate_annual=rf,
        )

    def update_settings(
        self,
        *,
        session_windows: list[SessionWindowConfig] | None = None,
        mistakes_checklist: list[str] | None = None,
        risk_free_rate_annual: str | None = None,
    ) -> AnalyticsSettingsSchema:
        """Validate and persist updated analytics configuration."""
        cur = self.get_settings()

        next_windows = cur.session_windows
        if session_windows is not None:
            seen_names: set[str] = set()
            validated_windows: list[SessionWindowConfig] = []
            for win in session_windows:
                key = win.name.lower()
                if key in seen_names:
                    raise BadRequestError(
                        f"Duplicate session window name {win.name!r}.",
                        details={"name": win.name},
                    )
                seen_names.add(key)
                validated_windows.append(win)
            if not validated_windows:
                raise BadRequestError("At least one UTC trading session window is required.")
            next_windows = validated_windows

        next_mistakes = cur.mistakes_checklist
        if mistakes_checklist is not None:
            seen_m: set[str] = set()
            cleaned_m: list[str] = []
            for item in mistakes_checklist:
                c = item.strip()
                if c and c.lower() not in seen_m:
                    seen_m.add(c.lower())
                    cleaned_m.append(c)
            next_mistakes = cleaned_m

        next_rf = cur.risk_free_rate_annual
        if risk_free_rate_annual is not None:
            cleaned_rf = risk_free_rate_annual.strip() or "0"
            try:
                rf_dec = Decimal(cleaned_rf)
            except InvalidOperation as exc:
                raise BadRequestError(
                    f"Invalid risk_free_rate_annual {risk_free_rate_annual!r}."
                ) from exc
            if rf_dec < Decimal("0") or rf_dec > Decimal("1"):
                raise BadRequestError(
                    "risk_free_rate_annual must be between 0 and 1 (e.g. 0.04 for 4%)."
                )
            next_rf = str(rf_dec)

        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO analytics_settings (
                    id, session_windows_json, mistakes_checklist_json,
                    risk_free_rate_annual, updated_at_utc
                )
                VALUES (1, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    session_windows_json = excluded.session_windows_json,
                    mistakes_checklist_json = excluded.mistakes_checklist_json,
                    risk_free_rate_annual = excluded.risk_free_rate_annual,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (
                    json.dumps([w.model_dump(mode="json") for w in next_windows]),
                    json.dumps(next_mistakes),
                    next_rf,
                    now,
                ),
            )
        return self.get_settings()

    def reset_settings(self) -> AnalyticsSettingsSchema:
        """Restore default analytics session windows, mistakes checklist, and RF rate."""
        return self.update_settings(
            session_windows=[SessionWindowConfig(**w) for w in DEFAULT_SESSION_WINDOWS],
            mistakes_checklist=list(DEFAULT_MISTAKES_CHECKLIST),
            risk_free_rate_annual="0",
        )
