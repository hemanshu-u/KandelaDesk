"""SQLite CRUD repository for Phase 9 persistent alert rules and trigger events."""

from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime
from decimal import Decimal

from app.alerts.engine import format_decimal_clean, parse_decimal_safe
from app.alerts.schemas import (
    AlertCreateRequest,
    AlertEventsAckRequest,
    AlertEventSchema,
    AlertListResponse,
    AlertPriceField,
    AlertRuleSchema,
    AlertScopeType,
    AlertSoundCue,
    AlertSourceKind,
    AlertTargetKind,
    AlertTriggerMode,
    AlertUpdateRequest,
    normalize_alert_symbol,
)
from app.core.contracts import AlertConditionType
from app.core.errors import FieldValidationError, NotFoundError, SessionReadOnlyError
from app.core.timeframes import ensure_utc, format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager


def _validate_hex_color(raw: str | None, fallback: str = "#f59e0b") -> str:
    if raw is None or not raw.strip():
        return fallback
    cleaned = raw.strip().lower()
    if not (cleaned.startswith("#") and len(cleaned) in (4, 7)):
        raise FieldValidationError(
            f"Invalid alert color {raw!r}: expected hex color such as #f59e0b.",
            details={"field": "color"},
        )
    return cleaned


def _format_default_rule_name(
    *,
    symbol: str,
    source_kind: AlertSourceKind,
    source_field: AlertPriceField,
    source_label: str,
    condition: AlertConditionType,
    target_kind: AlertTargetKind,
    threshold_str: str,
    target_label: str,
) -> str:
    src = (
        f"{symbol} ({source_field.value})"
        if source_kind == AlertSourceKind.PRICE
        else source_label
    )
    cond_txt = {
        AlertConditionType.CROSS_ABOVE: "Crossing Up",
        AlertConditionType.CROSS_BELOW: "Crossing Down",
        AlertConditionType.CROSSING: "Crossing",
        AlertConditionType.GREATER_THAN: ">",
        AlertConditionType.LESS_THAN: "<",
    }[condition]
    tgt = threshold_str if target_kind == AlertTargetKind.VALUE else target_label
    return f"{src} {cond_txt} {tgt}"


class AlertRepository:
    """SQLite persistence layer for `alert_rules` and `alert_events`."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    @staticmethod
    def _validate_scope(scope_type: AlertScopeType, session_id: str | None) -> str | None:
        if scope_type == AlertScopeType.SESSION:
            if not session_id or not session_id.strip():
                raise FieldValidationError(
                    "session_id is required for session alert scope.",
                    details={"field": "session_id"},
                )
            return session_id.strip()
        if session_id is not None and session_id.strip():
            raise FieldValidationError(
                "session_id must be omitted for explorer alert scope.",
                details={"field": "session_id"},
            )
        return None

    @staticmethod
    def _assert_session_writable(conn: sqlite3.Connection, session_id: str) -> None:
        row = conn.execute(
            "SELECT status FROM sessions WHERE id = ?;", (session_id,)
        ).fetchone()
        if row is None:
            raise NotFoundError(f"Session {session_id!r} not found.")
        if str(row["status"]) == "ended":
            raise SessionReadOnlyError(session_id=session_id)

    @staticmethod
    def _lookup_indicator_name(conn: sqlite3.Connection, indicator_id: str | None) -> str | None:
        if not indicator_id:
            return None
        row = conn.execute(
            "SELECT name, indicator_type FROM chart_indicators WHERE id = ?;",
            (indicator_id,),
        ).fetchone()
        if row is None:
            return None
        name = str(row["name"] or "").strip()
        return name or str(row["indicator_type"]).upper()

    @staticmethod
    def _row_to_rule(row: sqlite3.Row) -> AlertRuleSchema:
        last_trig = (
            parse_iso_utc(str(row["last_triggered_at_utc"]))
            if row["last_triggered_at_utc"] is not None
            else None
        )
        last_bar = (
            parse_iso_utc(str(row["last_triggered_bar_utc"]))
            if row["last_triggered_bar_utc"] is not None
            else None
        )
        expires = (
            parse_iso_utc(str(row["expires_at_utc"]))
            if row["expires_at_utc"] is not None
            else None
        )
        return AlertRuleSchema(
            id=str(row["id"]),
            schema_version=int(row["schema_version"]),
            scope_type=AlertScopeType(str(row["scope_type"])),
            session_id=str(row["session_id"]) if row["session_id"] is not None else None,
            symbol=str(row["symbol"]),
            name=str(row["name"] or ""),
            source_kind=AlertSourceKind(str(row["source_kind"])),
            source_field=AlertPriceField(str(row["source_field"] or "close")),
            source_indicator_id=(
                str(row["source_indicator_id"])
                if row["source_indicator_id"] is not None
                else None
            ),
            source_output_key=str(row["source_output_key"] or ""),
            condition=AlertConditionType(str(row["condition"])),
            target_kind=AlertTargetKind(str(row["target_kind"])),
            threshold=str(row["threshold"] or "0"),
            target_indicator_id=(
                str(row["target_indicator_id"])
                if row["target_indicator_id"] is not None
                else None
            ),
            target_output_key=str(row["target_output_key"] or ""),
            timeframe=str(row["timeframe"] or "current"),
            trigger_mode=AlertTriggerMode(str(row["trigger_mode"])),
            enabled=bool(int(row["enabled"])),
            triggered_count=int(row["triggered_count"] or 0),
            last_triggered_at_utc=last_trig,
            last_triggered_bar_utc=last_bar,
            message=str(row["message"] or ""),
            sound_enabled=bool(int(row["sound_enabled"])),
            sound_cue=AlertSoundCue(str(row["sound_cue"] or "alert_ping")),
            desktop_notification=bool(int(row["desktop_notification"])),
            popup_toast=bool(int(row["popup_toast"])),
            color=str(row["color"] or "#f59e0b"),
            expires_at_utc=expires,
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    @staticmethod
    def _row_to_event(row: sqlite3.Row) -> AlertEventSchema:
        return AlertEventSchema(
            id=str(row["id"]),
            rule_id=str(row["rule_id"]) if row["rule_id"] is not None else None,
            scope_type=AlertScopeType(str(row["scope_type"])),
            session_id=str(row["session_id"]) if row["session_id"] is not None else None,
            symbol=str(row["symbol"]),
            timeframe=str(row["timeframe"] or "1m"),
            rule_name=str(row["rule_name"] or ""),
            condition=AlertConditionType(str(row["condition"])),
            source_label=str(row["source_label"] or ""),
            target_label=str(row["target_label"] or ""),
            trigger_price=str(row["trigger_price"] or "0"),
            source_value=str(row["source_value"] or "0"),
            target_value=str(row["target_value"] or "0"),
            bar_time_utc=parse_iso_utc(str(row["bar_time_utc"])),
            triggered_at_utc=parse_iso_utc(str(row["triggered_at_utc"])),
            message=str(row["message"] or ""),
            acknowledged=bool(int(row["acknowledged"])),
        )

    def _list_rules_conn(
        self,
        conn: sqlite3.Connection,
        *,
        scope_type: AlertScopeType,
        session_id: str | None,
        symbol: str,
    ) -> list[AlertRuleSchema]:
        norm_sym = normalize_alert_symbol(symbol)
        if scope_type == AlertScopeType.SESSION:
            rows = conn.execute(
                """
                SELECT * FROM alert_rules
                WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                ORDER BY created_at_utc ASC;
                """,
                (session_id, norm_sym),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM alert_rules
                WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                ORDER BY created_at_utc ASC;
                """,
                (norm_sym,),
            ).fetchall()
        return [self._row_to_rule(r) for r in rows]

    def _list_events_conn(
        self,
        conn: sqlite3.Connection,
        *,
        scope_type: AlertScopeType,
        session_id: str | None,
        symbol: str,
        limit: int = 200,
    ) -> tuple[list[AlertEventSchema], int]:
        norm_sym = normalize_alert_symbol(symbol)
        if scope_type == AlertScopeType.SESSION:
            rows = conn.execute(
                """
                SELECT * FROM alert_events
                WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                ORDER BY triggered_at_utc DESC
                LIMIT ?;
                """,
                (session_id, norm_sym, limit),
            ).fetchall()
            unread_row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM alert_events
                WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                  AND acknowledged = 0;
                """,
                (session_id, norm_sym),
            ).fetchone()
        else:
            rows = conn.execute(
                """
                SELECT * FROM alert_events
                WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                ORDER BY triggered_at_utc DESC
                LIMIT ?;
                """,
                (norm_sym, limit),
            ).fetchall()
            unread_row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM alert_events
                WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                  AND acknowledged = 0;
                """,
                (norm_sym,),
            ).fetchone()
        unacked = int(unread_row["c"]) if unread_row is not None else 0
        return ([self._row_to_event(r) for r in rows], unacked)

    def list_alerts(
        self,
        *,
        scope_type: AlertScopeType,
        symbol: str,
        session_id: str | None = None,
        events_limit: int = 200,
    ) -> AlertListResponse:
        """List all persisted alert rules and recent trigger log entries for a scope."""
        clean_sid = self._validate_scope(scope_type, session_id)
        norm_sym = normalize_alert_symbol(symbol)
        with self._conn_mgr.connect() as conn:
            rules = self._list_rules_conn(
                conn, scope_type=scope_type, session_id=clean_sid, symbol=norm_sym
            )
            events, unacked = self._list_events_conn(
                conn,
                scope_type=scope_type,
                session_id=clean_sid,
                symbol=norm_sym,
                limit=events_limit,
            )
            return AlertListResponse(rules=rules, events=events, unacknowledged_count=unacked)

    def get_rule(self, rule_id: str) -> AlertRuleSchema:
        """Fetch one alert rule by ID or raise `NotFoundError`."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM alert_rules WHERE id = ?;", (rule_id,)
            ).fetchone()
            if row is None:
                raise NotFoundError(f"Alert rule {rule_id!r} not found.")
            return self._row_to_rule(row)

    def create_rule(self, payload: AlertCreateRequest) -> AlertRuleSchema:
        """Validate, normalize, and persist a new alert rule."""
        clean_sid = self._validate_scope(payload.scope_type, payload.session_id)
        norm_sym = normalize_alert_symbol(payload.symbol)
        dec_thresh = parse_decimal_safe(payload.threshold)
        if payload.target_kind == AlertTargetKind.VALUE and dec_thresh is None:
            raise FieldValidationError(
                f"Invalid threshold {payload.threshold!r}.", details={"field": "threshold"}
            )
        threshold_str = format_decimal_clean(dec_thresh if dec_thresh is not None else Decimal("0"))
        color = _validate_hex_color(payload.color)
        exp_iso = (
            format_iso_utc(ensure_utc(payload.expires_at_utc, assume_utc_if_naive=False))
            if payload.expires_at_utc is not None
            else None
        )
        now_iso = format_iso_utc(utc_now())
        rule_id = (payload.id or "").strip() or f"alrt_{uuid.uuid4().hex[:12]}"

        with self._conn_mgr.transaction() as conn:
            if payload.scope_type == AlertScopeType.SESSION:
                assert clean_sid is not None
                self._assert_session_writable(conn, clean_sid)

            src_label = payload.source_field.value
            if payload.source_kind == AlertSourceKind.INDICATOR:
                if not payload.source_indicator_id:
                    raise FieldValidationError(
                        "source_indicator_id is required for indicator alert source.",
                        details={"field": "source_indicator_id"},
                    )
                found_src = self._lookup_indicator_name(conn, payload.source_indicator_id)
                if found_src is None:
                    raise FieldValidationError(
                        f"Source indicator {payload.source_indicator_id!r} not found.",
                        details={"field": "source_indicator_id"},
                    )
                src_label = (
                    f"{found_src} ({payload.source_output_key})"
                    if payload.source_output_key
                    else found_src
                )

            tgt_label = threshold_str
            if payload.target_kind == AlertTargetKind.INDICATOR:
                if not payload.target_indicator_id:
                    raise FieldValidationError(
                        "target_indicator_id is required when targeting another indicator.",
                        details={"field": "target_indicator_id"},
                    )
                found_tgt = self._lookup_indicator_name(conn, payload.target_indicator_id)
                if found_tgt is None:
                    raise FieldValidationError(
                        f"Target indicator {payload.target_indicator_id!r} not found.",
                        details={"field": "target_indicator_id"},
                    )
                tgt_label = (
                    f"{found_tgt} ({payload.target_output_key})"
                    if payload.target_output_key
                    else found_tgt
                )

            rule_name = (
                payload.name.strip()
                if payload.name is not None and payload.name.strip()
                else _format_default_rule_name(
                    symbol=norm_sym,
                    source_kind=payload.source_kind,
                    source_field=payload.source_field,
                    source_label=src_label,
                    condition=payload.condition,
                    target_kind=payload.target_kind,
                    threshold_str=threshold_str,
                    target_label=tgt_label,
                )
            )
            default_msg = payload.message.strip() or rule_name

            conn.execute(
                """
                INSERT INTO alert_rules (
                    id, schema_version, scope_type, session_id, symbol, name,
                    source_kind, source_field, source_indicator_id, source_output_key,
                    condition, target_kind, threshold, target_indicator_id, target_output_key,
                    timeframe, trigger_mode, enabled, triggered_count,
                    last_triggered_at_utc, last_triggered_bar_utc,
                    message, sound_enabled, sound_cue, desktop_notification, popup_toast,
                    color, expires_at_utc, created_at_utc, updated_at_utc
                ) VALUES (
                    ?, 1, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, 0,
                    NULL, NULL,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?
                );
                """,
                (
                    rule_id,
                    payload.scope_type.value,
                    clean_sid,
                    norm_sym,
                    rule_name,
                    payload.source_kind.value,
                    payload.source_field.value,
                    payload.source_indicator_id
                    if payload.source_kind == AlertSourceKind.INDICATOR
                    else None,
                    payload.source_output_key
                    if payload.source_kind == AlertSourceKind.INDICATOR
                    else "",
                    payload.condition.value,
                    payload.target_kind.value,
                    threshold_str,
                    payload.target_indicator_id
                    if payload.target_kind == AlertTargetKind.INDICATOR
                    else None,
                    payload.target_output_key
                    if payload.target_kind == AlertTargetKind.INDICATOR
                    else "",
                    (payload.timeframe or "current").strip() or "current",
                    payload.trigger_mode.value,
                    1 if payload.enabled else 0,
                    default_msg,
                    1 if payload.sound_enabled else 0,
                    payload.sound_cue.value,
                    1 if payload.desktop_notification else 0,
                    1 if payload.popup_toast else 0,
                    color,
                    exp_iso,
                    now_iso,
                    now_iso,
                ),
            )
            row = conn.execute("SELECT * FROM alert_rules WHERE id = ?;", (rule_id,)).fetchone()
            assert row is not None
            return self._row_to_rule(row)

    def update_rule(self, rule_id: str, payload: AlertUpdateRequest) -> AlertRuleSchema:
        """Update alert fields, price threshold, enable/re-arm status, or delivery preferences."""
        with self._conn_mgr.transaction() as conn:
            row = conn.execute("SELECT * FROM alert_rules WHERE id = ?;", (rule_id,)).fetchone()
            if row is None:
                raise NotFoundError(f"Alert rule {rule_id!r} not found.")
            existing = self._row_to_rule(row)
            if existing.scope_type == AlertScopeType.SESSION and existing.session_id:
                self._assert_session_writable(conn, existing.session_id)

            next_source_kind = payload.source_kind or existing.source_kind
            next_source_field = payload.source_field or existing.source_field
            next_src_ind = (
                payload.source_indicator_id
                if payload.source_indicator_id is not None
                else existing.source_indicator_id
            )
            next_src_out = (
                payload.source_output_key
                if payload.source_output_key is not None
                else existing.source_output_key
            )
            next_target_kind = payload.target_kind or existing.target_kind
            next_tgt_ind = (
                payload.target_indicator_id
                if payload.target_indicator_id is not None
                else existing.target_indicator_id
            )
            next_tgt_out = (
                payload.target_output_key
                if payload.target_output_key is not None
                else existing.target_output_key
            )
            next_cond = payload.condition or existing.condition
            next_mode = payload.trigger_mode or existing.trigger_mode
            next_tf = (
                payload.timeframe.strip()
                if payload.timeframe is not None and payload.timeframe.strip()
                else existing.timeframe
            )

            next_threshold = existing.threshold
            if payload.threshold is not None:
                dec = parse_decimal_safe(payload.threshold)
                if dec is None:
                    raise FieldValidationError(
                        f"Invalid threshold {payload.threshold!r}.",
                        details={"field": "threshold"},
                    )
                next_threshold = format_decimal_clean(dec)

            if next_source_kind == AlertSourceKind.INDICATOR:
                if not next_src_ind or self._lookup_indicator_name(conn, next_src_ind) is None:
                    raise FieldValidationError(
                        "Valid source_indicator_id is required.",
                        details={"field": "source_indicator_id"},
                    )
            else:
                next_src_ind = None
                next_src_out = ""

            if next_target_kind == AlertTargetKind.INDICATOR:
                if not next_tgt_ind or self._lookup_indicator_name(conn, next_tgt_ind) is None:
                    raise FieldValidationError(
                        "Valid target_indicator_id is required.",
                        details={"field": "target_indicator_id"},
                    )
            else:
                next_tgt_ind = None
                next_tgt_out = ""

            src_name = self._lookup_indicator_name(conn, next_src_ind) or ""
            tgt_name = self._lookup_indicator_name(conn, next_tgt_ind) or ""
            old_src_name = self._lookup_indicator_name(conn, existing.source_indicator_id) or ""
            old_tgt_name = self._lookup_indicator_name(conn, existing.target_indicator_id) or ""

            old_auto_name = _format_default_rule_name(
                symbol=existing.symbol,
                source_kind=existing.source_kind,
                source_field=existing.source_field,
                source_label=old_src_name,
                condition=existing.condition,
                target_kind=existing.target_kind,
                threshold_str=existing.threshold,
                target_label=old_tgt_name,
            )
            new_auto_name = _format_default_rule_name(
                symbol=existing.symbol,
                source_kind=next_source_kind,
                source_field=next_source_field,
                source_label=src_name,
                condition=next_cond,
                target_kind=next_target_kind,
                threshold_str=next_threshold,
                target_label=tgt_name,
            )
            if payload.name is not None and payload.name.strip():
                next_name = payload.name.strip()
            elif existing.name == old_auto_name or not existing.name.strip():
                next_name = new_auto_name
            else:
                next_name = existing.name

            if payload.message is not None:
                next_msg = payload.message.strip() or next_name
            elif existing.message == old_auto_name or not existing.message.strip():
                next_msg = next_name
            else:
                next_msg = existing.message

            next_enabled = existing.enabled if payload.enabled is None else bool(payload.enabled)
            next_sound = (
                existing.sound_enabled
                if payload.sound_enabled is None
                else bool(payload.sound_enabled)
            )
            next_cue = payload.sound_cue or existing.sound_cue
            next_desktop = (
                existing.desktop_notification
                if payload.desktop_notification is None
                else bool(payload.desktop_notification)
            )
            next_popup = (
                existing.popup_toast if payload.popup_toast is None else bool(payload.popup_toast)
            )
            next_color = (
                _validate_hex_color(payload.color, existing.color)
                if payload.color is not None
                else existing.color
            )
            if payload.clear_expiration:
                next_exp_iso = None
            elif payload.expires_at_utc is not None:
                next_exp_iso = format_iso_utc(
                    ensure_utc(payload.expires_at_utc, assume_utc_if_naive=False)
                )
            elif existing.expires_at_utc is not None:
                next_exp_iso = format_iso_utc(existing.expires_at_utc)
            else:
                next_exp_iso = None

            now_iso = format_iso_utc(utc_now())
            conn.execute(
                """
                UPDATE alert_rules
                SET name = ?, source_kind = ?, source_field = ?, source_indicator_id = ?,
                    source_output_key = ?, condition = ?, target_kind = ?, threshold = ?,
                    target_indicator_id = ?, target_output_key = ?, timeframe = ?,
                    trigger_mode = ?, enabled = ?, message = ?, sound_enabled = ?,
                    sound_cue = ?, desktop_notification = ?, popup_toast = ?, color = ?,
                    expires_at_utc = ?, updated_at_utc = ?
                WHERE id = ?;
                """,
                (
                    next_name,
                    next_source_kind.value,
                    next_source_field.value,
                    next_src_ind,
                    next_src_out,
                    next_cond.value,
                    next_target_kind.value,
                    next_threshold,
                    next_tgt_ind,
                    next_tgt_out,
                    next_tf,
                    next_mode.value,
                    1 if next_enabled else 0,
                    next_msg,
                    1 if next_sound else 0,
                    next_cue.value,
                    1 if next_desktop else 0,
                    1 if next_popup else 0,
                    next_color,
                    next_exp_iso,
                    now_iso,
                    rule_id,
                ),
            )
            updated = conn.execute(
                "SELECT * FROM alert_rules WHERE id = ?;", (rule_id,)
            ).fetchone()
            assert updated is not None
            return self._row_to_rule(updated)

    def delete_rule(self, rule_id: str) -> AlertRuleSchema | None:
        """Delete one alert rule by ID (returning previous record if deleted)."""
        with self._conn_mgr.transaction() as conn:
            row = conn.execute("SELECT * FROM alert_rules WHERE id = ?;", (rule_id,)).fetchone()
            if row is None:
                return None
            existing = self._row_to_rule(row)
            if existing.scope_type == AlertScopeType.SESSION and existing.session_id:
                self._assert_session_writable(conn, existing.session_id)
            conn.execute("DELETE FROM alert_rules WHERE id = ?;", (rule_id,))
            return existing

    def record_trigger(
        self,
        *,
        rule: AlertRuleSchema,
        timeframe: str,
        bar_time_utc: datetime,
        trigger_price: str,
        source_value: str,
        target_value: str,
    ) -> tuple[AlertEventSchema, AlertRuleSchema]:
        """Persist a fired alert event and update rule trigger count / once-only lock."""
        now_dt = utc_now()
        now_iso = format_iso_utc(now_dt)
        bar_iso = format_iso_utc(ensure_utc(bar_time_utc, assume_utc_if_naive=False))
        event_id = f"aevt_{uuid.uuid4().hex[:12]}"
        next_enabled = rule.enabled and rule.trigger_mode != AlertTriggerMode.ONCE_ONLY

        with self._conn_mgr.transaction() as conn:
            src_label = (
                f"{rule.symbol} ({rule.source_field.value})"
                if rule.source_kind == AlertSourceKind.PRICE
                else (self._lookup_indicator_name(conn, rule.source_indicator_id) or "Indicator")
            )
            tgt_label = (
                rule.threshold
                if rule.target_kind == AlertTargetKind.VALUE
                else (self._lookup_indicator_name(conn, rule.target_indicator_id) or "Indicator")
            )

            conn.execute(
                """
                UPDATE alert_rules
                SET enabled = ?, triggered_count = triggered_count + 1,
                    last_triggered_at_utc = ?, last_triggered_bar_utc = ?,
                    updated_at_utc = ?
                WHERE id = ?;
                """,
                (1 if next_enabled else 0, now_iso, bar_iso, now_iso, rule.id),
            )
            conn.execute(
                """
                INSERT INTO alert_events (
                    id, rule_id, scope_type, session_id, symbol, timeframe,
                    rule_name, condition, source_label, target_label,
                    trigger_price, source_value, target_value,
                    bar_time_utc, triggered_at_utc, message, acknowledged
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0);
                """,
                (
                    event_id,
                    rule.id,
                    rule.scope_type.value,
                    rule.session_id,
                    rule.symbol,
                    timeframe,
                    rule.name,
                    rule.condition.value,
                    src_label,
                    tgt_label,
                    trigger_price,
                    source_value,
                    target_value,
                    bar_iso,
                    now_iso,
                    rule.message or rule.name,
                ),
            )
            rule_row = conn.execute(
                "SELECT * FROM alert_rules WHERE id = ?;", (rule.id,)
            ).fetchone()
            evt_row = conn.execute(
                "SELECT * FROM alert_events WHERE id = ?;", (event_id,)
            ).fetchone()
            assert rule_row is not None and evt_row is not None
            return (self._row_to_event(evt_row), self._row_to_rule(rule_row))

    def disable_expired_rules(self, rule_ids: list[str]) -> list[AlertRuleSchema]:
        """Mark expired rules disabled in SQLite."""
        if not rule_ids:
            return []
        now_iso = format_iso_utc(utc_now())
        updated: list[AlertRuleSchema] = []
        with self._conn_mgr.transaction() as conn:
            for rid in rule_ids:
                conn.execute(
                    "UPDATE alert_rules SET enabled = 0, updated_at_utc = ? WHERE id = ?;",
                    (now_iso, rid),
                )
                row = conn.execute("SELECT * FROM alert_rules WHERE id = ?;", (rid,)).fetchone()
                if row is not None:
                    updated.append(self._row_to_rule(row))
        return updated

    def acknowledge_or_clear_events(self, payload: AlertEventsAckRequest) -> tuple[int, int]:
        """Acknowledge all/specified events or clear log; returns `(changed, unacked_left)`."""
        clean_sid = self._validate_scope(payload.scope_type, payload.session_id)
        norm_sym = normalize_alert_symbol(payload.symbol)
        with self._conn_mgr.transaction() as conn:
            if payload.scope_type == AlertScopeType.SESSION:
                assert clean_sid is not None
                self._assert_session_writable(conn, clean_sid)

            where_clause = (
                "scope_type = 'session' AND session_id = ? AND symbol = ?"
                if payload.scope_type == AlertScopeType.SESSION
                else "scope_type = 'explorer' AND session_id IS NULL AND symbol = ?"
            )
            params: list[object] = (
                [clean_sid, norm_sym]
                if payload.scope_type == AlertScopeType.SESSION
                else [norm_sym]
            )

            if payload.clear_all:
                cur = conn.execute(
                    f"DELETE FROM alert_events WHERE {where_clause};",
                    tuple(params),
                )
                return (int(cur.rowcount or 0), 0)

            if payload.event_ids:
                placeholders = ",".join("?" for _ in payload.event_ids)
                cur = conn.execute(
                    f"UPDATE alert_events SET acknowledged = 1 "
                    f"WHERE {where_clause} AND id IN ({placeholders});",
                    tuple(params) + tuple(payload.event_ids),
                )
            else:
                cur = conn.execute(
                    f"UPDATE alert_events SET acknowledged = 1 WHERE {where_clause};",
                    tuple(params),
                )
            changed = int(cur.rowcount or 0)
            left_row = conn.execute(
                f"SELECT COUNT(*) AS c FROM alert_events "
                f"WHERE {where_clause} AND acknowledged = 0;",
                tuple(params),
            ).fetchone()
            unacked = int(left_row["c"]) if left_row is not None else 0
            return (changed, unacked)

    def prune_replay_events_after(
        self,
        *,
        scope_type: AlertScopeType,
        session_id: str | None,
        symbol: str,
        replay_time_utc: datetime,
    ) -> int:
        """Delete future trigger logs past `replay_time_utc` on rewind/seek and re-arm rules."""
        norm_sym = normalize_alert_symbol(symbol)
        cutoff_iso = format_iso_utc(ensure_utc(replay_time_utc, assume_utc_if_naive=False))
        now_iso = format_iso_utc(utc_now())

        with self._conn_mgr.transaction() as conn:
            if scope_type == AlertScopeType.SESSION:
                cur = conn.execute(
                    """
                    DELETE FROM alert_events
                    WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                      AND bar_time_utc >= ?;
                    """,
                    (session_id, norm_sym, cutoff_iso),
                )
                affected_rules = conn.execute(
                    """
                    SELECT id, trigger_mode, triggered_count FROM alert_rules
                    WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                      AND last_triggered_bar_utc IS NOT NULL AND last_triggered_bar_utc >= ?;
                    """,
                    (session_id, norm_sym, cutoff_iso),
                ).fetchall()
            else:
                cur = conn.execute(
                    """
                    DELETE FROM alert_events
                    WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                      AND bar_time_utc >= ?;
                    """,
                    (norm_sym, cutoff_iso),
                )
                affected_rules = conn.execute(
                    """
                    SELECT id, trigger_mode, triggered_count FROM alert_rules
                    WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                      AND last_triggered_bar_utc IS NOT NULL AND last_triggered_bar_utc >= ?;
                    """,
                    (norm_sym, cutoff_iso),
                ).fetchall()

            for r in affected_rules:
                rid = str(r["id"])
                evt_stats = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt, MAX(triggered_at_utc) AS last_at,
                           MAX(bar_time_utc) AS last_bar
                    FROM alert_events WHERE rule_id = ?;
                    """,
                    (rid,),
                ).fetchone()
                new_cnt = int(evt_stats["cnt"]) if evt_stats is not None else 0
                last_at = str(evt_stats["last_at"]) if evt_stats and evt_stats["last_at"] else None
                last_bar = (
                    str(evt_stats["last_bar"]) if evt_stats and evt_stats["last_bar"] else None
                )
                # Re-arm once_only rules whose only triggers occurred in the undone future stretch
                should_rearm = str(r["trigger_mode"]) == "once_only" and new_cnt == 0
                if should_rearm:
                    conn.execute(
                        """
                        UPDATE alert_rules
                        SET enabled = 1, triggered_count = ?,
                            last_triggered_at_utc = ?, last_triggered_bar_utc = ?,
                            updated_at_utc = ?
                        WHERE id = ?;
                        """,
                        (new_cnt, last_at, last_bar, now_iso, rid),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE alert_rules
                        SET triggered_count = ?,
                            last_triggered_at_utc = ?, last_triggered_bar_utc = ?,
                            updated_at_utc = ?
                        WHERE id = ?;
                        """,
                        (new_cnt, last_at, last_bar, now_iso, rid),
                    )

            return int(cur.rowcount or 0)

    def clone_session_alerts(
        self,
        source_session_id: str,
        target_session_id: str,
        indicator_id_map: dict[str, str] | None = None,
    ) -> int:
        """Clone alert rules into a duplicated draft session, remapping indicator IDs cleanly."""
        now_iso = format_iso_utc(utc_now())
        ind_map = indicator_id_map or {}
        with self._conn_mgr.transaction() as conn:
            rows = conn.execute(
                """
                SELECT * FROM alert_rules
                WHERE scope_type = 'session' AND session_id = ?
                ORDER BY created_at_utc ASC;
                """,
                (source_session_id,),
            ).fetchall()
            copied = 0
            for r in rows:
                src_ind = (
                    str(r["source_indicator_id"])
                    if r["source_indicator_id"] is not None
                    else None
                )
                tgt_ind = (
                    str(r["target_indicator_id"])
                    if r["target_indicator_id"] is not None
                    else None
                )
                # Skip indicator alerts referencing indicators not copied into target session
                if str(r["source_kind"]) == "indicator":
                    if not src_ind or src_ind not in ind_map:
                        continue
                    src_ind = ind_map[src_ind]
                if str(r["target_kind"]) == "indicator":
                    if not tgt_ind or tgt_ind not in ind_map:
                        continue
                    tgt_ind = ind_map[tgt_ind]

                new_id = f"alrt_{uuid.uuid4().hex[:12]}"
                conn.execute(
                    """
                    INSERT INTO alert_rules (
                        id, schema_version, scope_type, session_id, symbol, name,
                        source_kind, source_field, source_indicator_id, source_output_key,
                        condition, target_kind, threshold, target_indicator_id, target_output_key,
                        timeframe, trigger_mode, enabled, triggered_count,
                        last_triggered_at_utc, last_triggered_bar_utc,
                        message, sound_enabled, sound_cue, desktop_notification, popup_toast,
                        color, expires_at_utc, created_at_utc, updated_at_utc
                    ) VALUES (
                        ?, ?, 'session', ?, ?, ?,
                        ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, 1, 0,
                        NULL, NULL,
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?
                    );
                    """,
                    (
                        new_id,
                        int(r["schema_version"]),
                        target_session_id,
                        str(r["symbol"]),
                        str(r["name"]),
                        str(r["source_kind"]),
                        str(r["source_field"]),
                        src_ind,
                        str(r["source_output_key"]),
                        str(r["condition"]),
                        str(r["target_kind"]),
                        str(r["threshold"]),
                        tgt_ind,
                        str(r["target_output_key"]),
                        str(r["timeframe"]),
                        str(r["trigger_mode"]),
                        str(r["message"]),
                        int(r["sound_enabled"]),
                        str(r["sound_cue"]),
                        int(r["desktop_notification"]),
                        int(r["popup_toast"]),
                        str(r["color"]),
                        r["expires_at_utc"],
                        now_iso,
                        now_iso,
                    ),
                )
                copied += 1
            return copied
