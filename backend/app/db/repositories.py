"""SQLite repositories for application settings and Data Manager catalog state."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.core.anchors import (
    DailyCandleAnchor,
    default_daily_candle_anchor,
    parse_daily_candle_anchor,
)
from app.core.constants import (
    DEFAULT_DAILY_CANDLE_ANCHOR,
    DEFAULT_DISPLAY_TIMEZONE,
    DEFAULT_TRADING_HOTKEYS,
    DEFAULT_UI_THEME,
    RESERVED_REPLAY_HOTKEYS,
    SETTING_DAILY_CANDLE_ANCHOR,
    SETTING_DISPLAY_TIMEZONE,
    SETTING_TRADING_SETTINGS,
    SETTING_UI_THEME,
    SETTING_WORKSPACE_PREFS,
)
from app.core.errors import BadRequestError, NotFoundError
from app.core.timeframes import Timeframe, format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.providers.models import QualityBreakdown, ResolutionCoverageSegment


class SettingsRepository:
    """Manages key/value settings persisted in SQLite `settings`."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    def get(self, key: str, default: str | None = None) -> str | None:
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key = ?;",
                (key,),
            ).fetchone()
            return str(row["value"]) if row is not None else default

    def set(self, key: str, value: str) -> None:
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at_utc)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (key, value, now),
            )

    def get_all(self) -> dict[str, str]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings ORDER BY key ASC;").fetchall()
            return {str(r["key"]): str(r["value"]) for r in rows}

    def get_display_timezone(self) -> str:
        val = self.get(SETTING_DISPLAY_TIMEZONE, DEFAULT_DISPLAY_TIMEZONE)
        return val or DEFAULT_DISPLAY_TIMEZONE

    def set_display_timezone(self, timezone_name: str) -> str:
        cleaned = timezone_name.strip()
        if not cleaned:
            raise BadRequestError("Display timezone must not be empty.")
        try:
            ZoneInfo(cleaned)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise BadRequestError(
                f"Invalid IANA timezone: {timezone_name!r}.",
                details={"timezone": timezone_name},
            ) from exc
        self.set(SETTING_DISPLAY_TIMEZONE, cleaned)
        return cleaned

    def get_daily_candle_anchor(self) -> DailyCandleAnchor:
        raw = self.get(SETTING_DAILY_CANDLE_ANCHOR, DEFAULT_DAILY_CANDLE_ANCHOR)
        if raw is None:
            return default_daily_candle_anchor()
        return parse_daily_candle_anchor(raw)

    def set_daily_candle_anchor(self, anchor: DailyCandleAnchor) -> DailyCandleAnchor:
        validated = DailyCandleAnchor(tz=anchor.tz, time=anchor.time)
        self.set(SETTING_DAILY_CANDLE_ANCHOR, validated.to_storage_json())
        return validated

    def get_ui_theme(self) -> Literal["dark", "light"]:
        raw = (self.get(SETTING_UI_THEME, DEFAULT_UI_THEME) or DEFAULT_UI_THEME).strip().lower()
        return "light" if raw == "light" else "dark"

    def set_ui_theme(self, theme: str) -> Literal["dark", "light"]:
        normalized = theme.strip().lower()
        if normalized not in ("dark", "light"):
            raise BadRequestError(
                f"Invalid UI theme {theme!r}. Expected 'dark' or 'light'.",
                details={"theme": theme},
            )
        self.set(SETTING_UI_THEME, normalized)
        return "light" if normalized == "light" else "dark"

    def get_trading_settings(self) -> dict[str, Any]:
        defaults: dict[str, Any] = {
            "one_click_trading": False,
            "confirm_order_ticket": True,
            "default_lot": "0.01",
            "default_trade_panel_open": True,
            "default_bottom_dock_open": False,
            "sound_on_fill": False,
            "sound_on_sl_tp": False,
            "sound_on_stop_out": False,
            "sound_volume": 0.6,
            "alert_sound_enabled": True,
            "alert_desktop_enabled": True,
            "hotkeys": dict(DEFAULT_TRADING_HOTKEYS),
            "chart_show_trade_lines": True,
            "chart_trade_label_mode": "both",
            "chart_show_trade_markers": True,
            "chart_show_pending_markers": False,
            "chart_show_total_pnl_chip": False,
        }
        raw = self.get(SETTING_TRADING_SETTINGS)
        if not raw:
            return defaults
        try:
            parsed = json.loads(raw)
        except ValueError:
            return defaults
        if not isinstance(parsed, dict):
            return defaults
        hotkeys = dict(DEFAULT_TRADING_HOTKEYS)
        if isinstance(parsed.get("hotkeys"), dict):
            for k in DEFAULT_TRADING_HOTKEYS:
                val = parsed["hotkeys"].get(k)
                if isinstance(val, str) and val.strip():
                    hotkeys[k] = val.strip()
        try:
            vol = float(parsed.get("sound_volume", 0.6))
        except (TypeError, ValueError):
            vol = 0.6
        vol = max(0.0, min(1.0, vol))
        lot_str = str(parsed.get("default_lot", "0.01")).strip() or "0.01"
        try:
            if Decimal(lot_str) <= Decimal("0"):
                lot_str = "0.01"
        except InvalidOperation:
            lot_str = "0.01"
        label_mode_raw = str(parsed.get("chart_trade_label_mode", "both")).strip().lower()
        label_mode = label_mode_raw if label_mode_raw in ("money", "pips", "both") else "both"
        return {
            "one_click_trading": bool(parsed.get("one_click_trading", False)),
            "confirm_order_ticket": bool(parsed.get("confirm_order_ticket", True)),
            "default_lot": lot_str,
            "default_trade_panel_open": bool(parsed.get("default_trade_panel_open", True)),
            "default_bottom_dock_open": bool(parsed.get("default_bottom_dock_open", False)),
            "sound_on_fill": bool(parsed.get("sound_on_fill", False)),
            "sound_on_sl_tp": bool(parsed.get("sound_on_sl_tp", False)),
            "sound_on_stop_out": bool(parsed.get("sound_on_stop_out", False)),
            "sound_volume": vol,
            "alert_sound_enabled": bool(parsed.get("alert_sound_enabled", True)),
            "alert_desktop_enabled": bool(parsed.get("alert_desktop_enabled", True)),
            "hotkeys": hotkeys,
            "chart_show_trade_lines": bool(parsed.get("chart_show_trade_lines", True)),
            "chart_trade_label_mode": label_mode,
            "chart_show_trade_markers": bool(parsed.get("chart_show_trade_markers", True)),
            "chart_show_pending_markers": bool(parsed.get("chart_show_pending_markers", False)),
            "chart_show_total_pnl_chip": bool(parsed.get("chart_show_total_pnl_chip", False)),
        }

    def set_trading_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        current = self.get_trading_settings()
        merged = dict(current)
        for key in (
            "one_click_trading",
            "confirm_order_ticket",
            "default_trade_panel_open",
            "default_bottom_dock_open",
            "sound_on_fill",
            "sound_on_sl_tp",
            "sound_on_stop_out",
            "alert_sound_enabled",
            "alert_desktop_enabled",
            "chart_show_trade_lines",
            "chart_show_trade_markers",
            "chart_show_pending_markers",
            "chart_show_total_pnl_chip",
        ):
            if key in updates and updates[key] is not None:
                merged[key] = bool(updates[key])

        if "chart_trade_label_mode" in updates and updates["chart_trade_label_mode"] is not None:
            mode_val = str(updates["chart_trade_label_mode"]).strip().lower()
            if mode_val not in ("money", "pips", "both"):
                raise BadRequestError(
                    (
                        f"Invalid chart_trade_label_mode {mode_val!r}. "
                        f"Expected 'money', 'pips', or 'both'."
                    ),
                    details={"chart_trade_label_mode": mode_val},
                )
            merged["chart_trade_label_mode"] = mode_val

        if "default_lot" in updates and updates["default_lot"] is not None:
            lot_raw = str(updates["default_lot"]).strip()
            try:
                lot_dec = Decimal(lot_raw)
            except InvalidOperation as exc:
                raise BadRequestError(
                    f"Invalid default_lot {lot_raw!r}. Expected positive decimal.",
                    details={"default_lot": lot_raw},
                ) from exc
            if lot_dec <= Decimal("0") or not lot_dec.is_finite():
                raise BadRequestError(
                    f"default_lot must be positive, got {lot_raw!r}.",
                    details={"default_lot": lot_raw},
                )
            merged["default_lot"] = lot_raw

        if "sound_volume" in updates and updates["sound_volume"] is not None:
            try:
                vol = float(updates["sound_volume"])
            except (TypeError, ValueError) as exc:
                raise BadRequestError("Invalid sound_volume.") from exc
            if vol < 0.0 or vol > 1.0:
                raise BadRequestError(
                    f"sound_volume must be in [0.0, 1.0], got {vol}.",
                    details={"sound_volume": vol},
                )
            merged["sound_volume"] = round(vol, 3)

        if "hotkeys" in updates and updates["hotkeys"] is not None:
            next_hotkeys = dict(current["hotkeys"])
            incoming = updates["hotkeys"]
            if not isinstance(incoming, dict):
                raise BadRequestError("hotkeys must be an object.")
            for action_name, combo in incoming.items():
                if action_name not in DEFAULT_TRADING_HOTKEYS:
                    raise BadRequestError(
                        f"Unknown trading hotkey action: {action_name!r}.",
                        details={"action": action_name},
                    )
                if not isinstance(combo, str):
                    raise BadRequestError(f"Invalid hotkey for {action_name!r}.")
                cleaned_combo = combo.strip()
                if cleaned_combo in RESERVED_REPLAY_HOTKEYS:
                    raise BadRequestError(
                        f"Hotkey {cleaned_combo!r} conflicts with a reserved replay shortcut.",
                        details={"action": action_name, "combo": cleaned_combo},
                    )
                next_hotkeys[action_name] = cleaned_combo
            seen_combos: dict[str, str] = {}
            for act, combo in next_hotkeys.items():
                if not combo:
                    continue
                low = combo.lower()
                if low in seen_combos:
                    raise BadRequestError(
                        f"Hotkey {combo!r} conflicts between {seen_combos[low]} and {act}.",
                        details={"combo": combo, "actions": [seen_combos[low], act]},
                    )
                seen_combos[low] = act
            merged["hotkeys"] = next_hotkeys

        self.set(SETTING_TRADING_SETTINGS, json.dumps(merged, separators=(",", ":")))
        return merged

    def get_workspace_preferences(self) -> dict[str, Any]:
        """Return persisted workspace/UI/feature preferences dictionary."""
        raw = self.get(SETTING_WORKSPACE_PREFS)
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        return dict(parsed) if isinstance(parsed, dict) else {}

    def set_workspace_preferences(self, updates: dict[str, Any]) -> dict[str, Any]:
        """Merge partial workspace preferences into SQLite `settings` table."""
        current = self.get_workspace_preferences()
        merged = dict(current)
        if updates.get("clear_history_visible_columns"):
            merged["history_visible_columns"] = None
        for key, value in updates.items():
            if key == "clear_history_visible_columns":
                continue
            if value is not None:
                merged[key] = value
        self.set(SETTING_WORKSPACE_PREFS, json.dumps(merged, separators=(",", ":")))
        return merged

    def get_chart_symbol_prefs(self, symbol: str) -> dict[str, Any] | None:
        cleaned = symbol.strip().upper()
        if not cleaned:
            return None
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                """
                SELECT *
                FROM chart_symbol_prefs
                WHERE symbol = ?;
                """,
                (cleaned,),
            ).fetchone()
            if row is None:
                return None
            cols = set(row.keys())
            raw_app = row["appearance_json"] if "appearance_json" in cols else "{}"
            try:
                app_dict = dict(json.loads(str(raw_app or "{}")))
            except ValueError:
                app_dict = {}
            return {
                "symbol": str(row["symbol"]),
                "timeframe": str(row["timeframe"]),
                "visible_from_utc": row["visible_from_utc"],
                "visible_to_utc": row["visible_to_utc"],
                "scale_mode": str(row["scale_mode"]),
                "auto_scale": bool(row["auto_scale"]) if "auto_scale" in cols else True,
                "invert_scale": bool(row["invert_scale"]),
                "appearance": app_dict,
                "updated_at_utc": str(row["updated_at_utc"]),
            }

    def set_chart_symbol_prefs(
        self,
        *,
        symbol: str,
        timeframe: str,
        visible_from_utc: str | None = None,
        visible_to_utc: str | None = None,
        scale_mode: str = "normal",
        auto_scale: bool = True,
        invert_scale: bool = False,
        appearance: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cleaned = symbol.strip().upper()
        if not cleaned:
            raise BadRequestError("Symbol must not be empty.")
        valid_tf = Timeframe(timeframe.strip()).value
        valid_scale = scale_mode.strip().lower()
        if valid_scale not in ("normal", "log", "percent"):
            raise BadRequestError(
                f"Invalid scale_mode {scale_mode!r}. Expected normal, log, or percent.",
                details={"scale_mode": scale_mode},
            )
        now = format_iso_utc(utc_now())
        existing = self.get_chart_symbol_prefs(cleaned)
        merged_appearance = (
            dict(appearance)
            if appearance is not None
            else dict(existing.get("appearance") or {})
            if existing is not None
            else {}
        )
        appearance_json = json.dumps(merged_appearance, separators=(",", ":"))
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO chart_symbol_prefs (
                    symbol, timeframe, visible_from_utc, visible_to_utc,
                    scale_mode, auto_scale, invert_scale, appearance_json, updated_at_utc
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    timeframe = excluded.timeframe,
                    visible_from_utc = excluded.visible_from_utc,
                    visible_to_utc = excluded.visible_to_utc,
                    scale_mode = excluded.scale_mode,
                    auto_scale = excluded.auto_scale,
                    invert_scale = excluded.invert_scale,
                    appearance_json = excluded.appearance_json,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (
                    cleaned,
                    valid_tf,
                    visible_from_utc,
                    visible_to_utc,
                    valid_scale,
                    1 if auto_scale else 0,
                    1 if invert_scale else 0,
                    appearance_json,
                    now,
                ),
            )
        return {
            "symbol": cleaned,
            "timeframe": valid_tf,
            "visible_from_utc": visible_from_utc,
            "visible_to_utc": visible_to_utc,
            "scale_mode": valid_scale,
            "auto_scale": auto_scale,
            "invert_scale": invert_scale,
            "appearance": merged_appearance,
            "updated_at_utc": now,
        }


class DataCatalogRepository:
    """SQLite persistence for imported data sources, segments, jobs, issues, quarantine, seams."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    # ------------------------------------------------------------------
    # Import Jobs
    # ------------------------------------------------------------------

    def create_import_job(self, job_id: str, *, total_files: int = 1) -> None:
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO import_jobs (
                    id, status, progress, stage, total_files, processed_files, started_at
                ) VALUES (?, 'pending', 0.0, 'queued', ?, 0, ?);
                """,
                (job_id, total_files, now),
            )

    def update_import_job(
        self,
        job_id: str,
        *,
        status: str | None = None,
        progress: float | None = None,
        stage: str | None = None,
        processed_files: int | None = None,
        finished_at: str | None = None,
        error: str | None = None,
        report: dict[str, Any] | None = None,
    ) -> None:
        updates: list[str] = []
        params: list[Any] = []
        if status is not None:
            updates.append("status = ?")
            params.append(status)
        if progress is not None:
            updates.append("progress = ?")
            params.append(float(progress))
        if stage is not None:
            updates.append("stage = ?")
            params.append(stage)
        if processed_files is not None:
            updates.append("processed_files = ?")
            params.append(int(processed_files))
        if finished_at is not None:
            updates.append("finished_at = ?")
            params.append(finished_at)
        if error is not None:
            updates.append("error = ?")
            params.append(error)
        if report is not None:
            updates.append("report_json = ?")
            params.append(json.dumps(report))
        if not updates:
            return
        params.append(job_id)
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                f"UPDATE import_jobs SET {', '.join(updates)} WHERE id = ?;",
                params,
            )

    def get_import_job(self, job_id: str) -> dict[str, Any] | None:
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM import_jobs WHERE id = ?;",
                (job_id,),
            ).fetchone()
            if row is None:
                return None
            return self._job_row_to_dict(row)

    def list_import_jobs(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM import_jobs ORDER BY started_at DESC LIMIT ?;",
                (limit,),
            ).fetchall()
            return [self._job_row_to_dict(r) for r in rows]

    @staticmethod
    def _job_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        report_raw = row["report_json"]
        return {
            "id": str(row["id"]),
            "status": str(row["status"]),
            "progress": float(row["progress"]),
            "stage": str(row["stage"]),
            "total_files": int(row["total_files"]),
            "processed_files": int(row["processed_files"]),
            "started_at": str(row["started_at"]),
            "finished_at": str(row["finished_at"]) if row["finished_at"] is not None else None,
            "error": str(row["error"]) if row["error"] is not None else None,
            "report": json.loads(report_raw) if report_raw else None,
        }

    # ------------------------------------------------------------------
    # Sources & Segments
    # ------------------------------------------------------------------

    def find_sources_by_hash(self, file_hash: str) -> list[dict[str, Any]]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM data_sources WHERE file_hash = ? AND status = 'completed';",
                (file_hash,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_source(self, source_id: str) -> dict[str, Any] | None:
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM data_sources WHERE id = ?;",
                (source_id,),
            ).fetchone()
            return dict(row) if row is not None else None

    def list_sources_for_symbol(self, symbol: str) -> list[dict[str, Any]]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                """
                SELECT DISTINCT ds.*
                FROM data_sources ds
                JOIN data_segments seg ON seg.source_id = ds.id
                WHERE seg.symbol = ?
                ORDER BY ds.priority DESC, ds.imported_at DESC;
                """,
                (symbol,),
            ).fetchall()
            return [dict(r) for r in rows]

    def insert_source(
        self,
        *,
        source_id: str,
        name: str,
        file_path: str,
        file_hash: str,
        imported_at: str,
        importer_version: str,
        original_timezone: str,
        priority: int,
        row_count: int,
        status: str,
        spread_unit: str | None = None,
        notes: str | None = None,
    ) -> None:
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO data_sources (
                    id, name, file_path, file_hash, imported_at, importer_version,
                    original_timezone, priority, row_count, status, spread_unit, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                (
                    source_id,
                    name,
                    file_path,
                    file_hash,
                    imported_at,
                    importer_version,
                    original_timezone,
                    priority,
                    row_count,
                    status,
                    spread_unit,
                    notes,
                ),
            )

    def update_source_priority(self, source_id: str, priority: int) -> list[str]:
        """Update source priority and return impacted symbols."""
        with self._conn_mgr.transaction() as conn:
            existing = conn.execute(
                "SELECT id FROM data_sources WHERE id = ?;",
                (source_id,),
            ).fetchone()
            if existing is None:
                raise NotFoundError(
                    f"Data source {source_id!r} not found.",
                    details={"source_id": source_id},
                )
            conn.execute(
                "UPDATE data_sources SET priority = ? WHERE id = ?;",
                (priority, source_id),
            )
            sym_rows = conn.execute(
                "SELECT DISTINCT symbol FROM data_segments WHERE source_id = ?;",
                (source_id,),
            ).fetchall()
            return [str(r["symbol"]) for r in sym_rows]

    def insert_segment(
        self,
        *,
        segment_id: str,
        symbol: str,
        native_resolution: Timeframe,
        start_utc: datetime,
        end_utc: datetime,
        row_count: int,
        source_id: str,
        quality_breakdown: QualityBreakdown,
        has_spread: bool,
        spread_from_utc: datetime | None,
        has_volume: bool,
        is_active: bool = True,
        notes: str | None = None,
    ) -> None:
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO data_segments (
                    id, symbol, native_resolution, start_utc, end_utc, row_count,
                    source_id, quality_score, quality_breakdown_json, has_spread,
                    spread_from_utc, has_volume, is_active, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                (
                    segment_id,
                    symbol,
                    native_resolution.value,
                    format_iso_utc(start_utc),
                    format_iso_utc(end_utc),
                    row_count,
                    source_id,
                    quality_breakdown.total_score,
                    quality_breakdown.model_dump_json(),
                    1 if has_spread else 0,
                    format_iso_utc(spread_from_utc) if spread_from_utc else None,
                    1 if has_volume else 0,
                    1 if is_active else 0,
                    notes,
                ),
            )

    def update_segment_validation(
        self,
        *,
        segment_id: str,
        quality_breakdown: QualityBreakdown,
        has_spread: bool,
        spread_from_utc: datetime | None,
        has_volume: bool,
        notes: str | None = None,
    ) -> None:
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                UPDATE data_segments
                SET quality_score = ?,
                    quality_breakdown_json = ?,
                    has_spread = ?,
                    spread_from_utc = ?,
                    has_volume = ?,
                    notes = COALESCE(?, notes)
                WHERE id = ?;
                """,
                (
                    quality_breakdown.total_score,
                    quality_breakdown.model_dump_json(),
                    1 if has_spread else 0,
                    format_iso_utc(spread_from_utc) if spread_from_utc else None,
                    1 if has_volume else 0,
                    notes,
                    segment_id,
                ),
            )

    def update_segment_active_state(self, segment_id: str, is_active: bool) -> None:
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                "UPDATE data_segments SET is_active = ? WHERE id = ?;",
                (1 if is_active else 0, segment_id),
            )

    def get_segments_for_symbol(self, symbol: str) -> list[ResolutionCoverageSegment]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                """
                SELECT seg.*, ds.name AS source_name, ds.priority AS source_priority
                FROM data_segments seg
                JOIN data_sources ds ON ds.id = seg.source_id
                WHERE seg.symbol = ?
                ORDER BY seg.start_utc ASC, ds.priority DESC;
                """,
                (symbol,),
            ).fetchall()
            return [self._row_to_coverage_segment(r) for r in rows]

    @staticmethod
    def _row_to_coverage_segment(row: sqlite3.Row) -> ResolutionCoverageSegment:
        breakdown = QualityBreakdown.model_validate_json(str(row["quality_breakdown_json"]))
        spread_from_raw = row["spread_from_utc"]
        return ResolutionCoverageSegment(
            segment_id=str(row["id"]),
            symbol=str(row["symbol"]),
            native_resolution=Timeframe(str(row["native_resolution"])),
            start_utc=parse_iso_utc(str(row["start_utc"])),
            end_utc=parse_iso_utc(str(row["end_utc"])),
            row_count=int(row["row_count"]),
            source_id=str(row["source_id"]),
            source_name=str(row["source_name"]),
            priority=int(row["source_priority"]),
            quality_score=float(row["quality_score"]),
            quality_breakdown=breakdown,
            has_spread=bool(int(row["has_spread"])),
            spread_from_utc=parse_iso_utc(str(spread_from_raw)) if spread_from_raw else None,
            has_volume=bool(int(row["has_volume"])),
            is_active=bool(int(row["is_active"])),
            notes=str(row["notes"]) if row["notes"] is not None else None,
        )

    def has_data_for_symbol(self, symbol: str) -> bool:
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM data_segments WHERE symbol = ? LIMIT 1;",
                (symbol,),
            ).fetchone()
            return row is not None

    def list_symbols_with_data(self) -> list[str]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT DISTINCT symbol FROM data_segments ORDER BY symbol ASC;"
            ).fetchall()
            return [str(r["symbol"]) for r in rows]

    # ------------------------------------------------------------------
    # Issues, Quarantine & Seams
    # ------------------------------------------------------------------

    def add_validation_issues(
        self,
        *,
        job_id: str,
        source_id: str | None,
        symbol: str,
        issues: list[dict[str, Any]],
    ) -> None:
        if not issues:
            return
        with self._conn_mgr.transaction() as conn:
            conn.executemany(
                """
                INSERT INTO validation_issues (
                    job_id, source_id, symbol, severity, type,
                    start_utc, end_utc, count, details_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                [
                    (
                        job_id,
                        source_id,
                        symbol,
                        str(issue["severity"]),
                        str(issue["type"]),
                        issue.get("start_utc"),
                        issue.get("end_utc"),
                        int(issue.get("count", 1)),
                        json.dumps(issue.get("details", {})),
                    )
                    for issue in issues
                ],
            )

    def clear_issues_for_symbol(self, symbol: str) -> None:
        with self._conn_mgr.transaction() as conn:
            conn.execute("DELETE FROM validation_issues WHERE symbol = ?;", (symbol,))

    def list_issues(
        self,
        *,
        symbol: str | None = None,
        job_id: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if symbol:
            clauses.append("symbol = ?")
            params.append(symbol)
        if job_id:
            clauses.append("job_id = ?")
            params.append(job_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM validation_issues {where} ORDER BY id ASC;",
                params,
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "job_id": str(r["job_id"]),
                    "source_id": str(r["source_id"]) if r["source_id"] is not None else None,
                    "symbol": str(r["symbol"]),
                    "severity": str(r["severity"]),
                    "type": str(r["type"]),
                    "start_utc": str(r["start_utc"]) if r["start_utc"] is not None else None,
                    "end_utc": str(r["end_utc"]) if r["end_utc"] is not None else None,
                    "count": int(r["count"]),
                    "details": json.loads(str(r["details_json"])),
                }
                for r in rows
            ]

    def add_quarantined_rows(
        self,
        *,
        job_id: str,
        source_id: str | None,
        symbol: str,
        rows: list[dict[str, Any]],
    ) -> None:
        if not rows:
            return
        with self._conn_mgr.transaction() as conn:
            conn.executemany(
                """
                INSERT INTO quarantined_rows (
                    job_id, source_id, symbol, row_number, raw_time, time_utc, reason, raw_row_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
                """,
                [
                    (
                        job_id,
                        source_id,
                        symbol,
                        r.get("row_number"),
                        r.get("raw_time"),
                        r.get("time_utc"),
                        str(r["reason"]),
                        json.dumps(r.get("raw_row", {})),
                    )
                    for r in rows
                ],
            )

    def list_quarantined_rows(
        self,
        *,
        symbol: str | None = None,
        job_id: str | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if symbol:
            clauses.append("symbol = ?")
            params.append(symbol)
        if job_id:
            clauses.append("job_id = ?")
            params.append(job_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM quarantined_rows {where} ORDER BY id ASC LIMIT ?;",
                params,
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "job_id": str(r["job_id"]),
                    "source_id": str(r["source_id"]) if r["source_id"] is not None else None,
                    "symbol": str(r["symbol"]),
                    "row_number": int(r["row_number"]) if r["row_number"] is not None else None,
                    "raw_time": str(r["raw_time"]) if r["raw_time"] is not None else None,
                    "time_utc": str(r["time_utc"]) if r["time_utc"] is not None else None,
                    "reason": str(r["reason"]),
                    "raw_row": json.loads(str(r["raw_row_json"])),
                }
                for r in rows
            ]

    def count_quarantined_rows(
        self,
        *,
        symbol: str | None = None,
        job_id: str | None = None,
    ) -> int:
        clauses: list[str] = []
        params: list[Any] = []
        if symbol:
            clauses.append("symbol = ?")
            params.append(symbol)
        if job_id:
            clauses.append("job_id = ?")
            params.append(job_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM quarantined_rows {where};",
                params,
            ).fetchone()
            return int(row["cnt"]) if row else 0

    def replace_seams_for_symbol(self, symbol: str, seams: list[dict[str, Any]]) -> None:
        with self._conn_mgr.transaction() as conn:
            conn.execute("DELETE FROM source_seams WHERE symbol = ?;", (symbol,))
            if not seams:
                return
            conn.executemany(
                """
                INSERT INTO source_seams (
                    id, symbol, left_source_id, right_source_id,
                    left_resolution, right_resolution, seam_time_utc,
                    overlap_start_utc, overlap_end_utc, overlap_bars,
                    max_price_diff, mean_abs_price_diff, gap_seconds, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                [
                    (
                        str(s["id"]),
                        symbol,
                        str(s["left_source_id"]),
                        str(s["right_source_id"]),
                        str(s["left_resolution"]),
                        str(s["right_resolution"]),
                        str(s["seam_time_utc"]),
                        s.get("overlap_start_utc"),
                        s.get("overlap_end_utc"),
                        int(s.get("overlap_bars", 0)),
                        s.get("max_price_diff"),
                        s.get("mean_abs_price_diff"),
                        s.get("gap_seconds"),
                        s.get("notes"),
                    )
                    for s in seams
                ],
            )

    def list_seams_for_symbol(self, symbol: str) -> list[dict[str, Any]]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM source_seams WHERE symbol = ? ORDER BY seam_time_utc ASC;",
                (symbol,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_symbol_data_version(self, symbol: str) -> int:
        """Return monotonic market-data cache version for `symbol` (defaults to 1)."""
        cleaned = symbol.strip().upper()
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT version FROM symbol_data_versions WHERE symbol = ?;",
                (cleaned,),
            ).fetchone()
            return int(row["version"]) if row is not None else 1

    def bump_symbol_data_version(self, symbol: str) -> int:
        """Increment and return `symbol`'s data version so stale candle caches invalidate."""
        cleaned = symbol.strip().upper()
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO symbol_data_versions (symbol, version, updated_at_utc)
                VALUES (?, 2, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    version = symbol_data_versions.version + 1,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (cleaned, now),
            )
            row = conn.execute(
                "SELECT version FROM symbol_data_versions WHERE symbol = ?;",
                (cleaned,),
            ).fetchone()
            return int(row["version"]) if row is not None else 2

    def has_symbol_state(self, symbol: str) -> bool:
        """Return True if any SQLite market/replay/chart state exists for `symbol`."""
        cleaned = symbol.strip().upper()
        with self._conn_mgr.connect() as conn:
            for table in (
                "data_segments",
                "validation_issues",
                "quarantined_rows",
                "source_seams",
                "replay_last_positions",
                "chart_symbol_prefs",
            ):
                row = conn.execute(
                    f"SELECT 1 FROM {table} WHERE symbol = ? LIMIT 1;",
                    (cleaned,),
                ).fetchone()
                if row is not None:
                    return True
        return False

    def purge_symbol_records(
        self,
        symbol: str,
        *,
        pre_commit_hook: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        """Atomically purge all SQLite market/cache/replay metadata for `symbol`."""
        cleaned = symbol.strip().upper()
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            seg_sources = conn.execute(
                "SELECT DISTINCT source_id FROM data_segments WHERE symbol = ?;",
                (cleaned,),
            ).fetchall()
            issue_sources = conn.execute(
                "SELECT DISTINCT source_id FROM validation_issues "
                "WHERE symbol = ? AND source_id IS NOT NULL;",
                (cleaned,),
            ).fetchall()
            q_sources = conn.execute(
                "SELECT DISTINCT source_id FROM quarantined_rows "
                "WHERE symbol = ? AND source_id IS NOT NULL;",
                (cleaned,),
            ).fetchall()
            candidate_source_ids = sorted(
                {str(r["source_id"]) for r in (*seg_sources, *issue_sources, *q_sources)}
            )

            removed_seams = conn.execute(
                "DELETE FROM source_seams WHERE symbol = ?;",
                (cleaned,),
            ).rowcount
            removed_issues = conn.execute(
                "DELETE FROM validation_issues WHERE symbol = ?;",
                (cleaned,),
            ).rowcount
            removed_quarantined = conn.execute(
                "DELETE FROM quarantined_rows WHERE symbol = ?;",
                (cleaned,),
            ).rowcount
            removed_segments = conn.execute(
                "DELETE FROM data_segments WHERE symbol = ?;",
                (cleaned,),
            ).rowcount
            cleared_replay = (
                conn.execute(
                    "DELETE FROM replay_last_positions WHERE symbol = ?;",
                    (cleaned,),
                ).rowcount
                > 0
            )
            cleared_prefs = (
                conn.execute(
                    "DELETE FROM chart_symbol_prefs WHERE symbol = ?;",
                    (cleaned,),
                ).rowcount
                > 0
            )

            removed_sources = 0
            for sid in candidate_source_ids:
                still_used = conn.execute(
                    "SELECT 1 FROM data_segments WHERE source_id = ? LIMIT 1;",
                    (sid,),
                ).fetchone()
                if still_used is None:
                    removed_sources += conn.execute(
                        "DELETE FROM data_sources WHERE id = ?;",
                        (sid,),
                    ).rowcount

            conn.execute(
                """
                INSERT INTO symbol_data_versions (symbol, version, updated_at_utc)
                VALUES (?, 2, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    version = symbol_data_versions.version + 1,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (cleaned, now),
            )
            ver_row = conn.execute(
                "SELECT version FROM symbol_data_versions WHERE symbol = ?;",
                (cleaned,),
            ).fetchone()
            new_version = int(ver_row["version"]) if ver_row is not None else 2

            if pre_commit_hook is not None:
                pre_commit_hook()

        return {
            "removed_seams": max(0, removed_seams),
            "removed_issues": max(0, removed_issues),
            "removed_quarantined_rows": max(0, removed_quarantined),
            "removed_segments": max(0, removed_segments),
            "removed_sources": max(0, removed_sources),
            "cleared_replay_position": cleared_replay,
            "cleared_chart_prefs": cleared_prefs,
            "data_version": new_version,
        }

    def delete_symbol_catalog(self, symbol: str) -> None:
        """Remove all catalog rows for `symbol`, bump data version, and prune orphaned sources."""
        self.purge_symbol_records(symbol)
