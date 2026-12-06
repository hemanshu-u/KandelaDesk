"""SQLite persistence repository for Phase 8 chart indicators."""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Sequence
from typing import Any

from app.core.errors import FieldValidationError, NotFoundError, SessionReadOnlyError
from app.core.timeframes import parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.indicators.registry import DEFAULT_INDICATOR_REGISTRY, IndicatorRegistry
from app.indicators.schemas import (
    ChartIndicatorSchema,
    IndicatorCreateRequest,
    IndicatorScopeType,
    IndicatorUpdateRequest,
    normalize_indicator_symbol,
)


class IndicatorRepository:
    """SQLite CRUD repository for persisted session and Explorer indicators."""

    def __init__(
        self,
        conn_mgr: SQLiteConnectionManager,
        registry: IndicatorRegistry | None = None,
    ) -> None:
        self._conn_mgr = conn_mgr
        self._registry = registry or DEFAULT_INDICATOR_REGISTRY

    @staticmethod
    def _scope_key(
        scope_type: IndicatorScopeType, session_id: str | None, symbol: str
    ) -> str:
        norm_sym = normalize_indicator_symbol(symbol)
        if scope_type == IndicatorScopeType.SESSION:
            return f"session:{session_id}:{norm_sym}"
        return f"explorer:{norm_sym}"

    @staticmethod
    def _row_to_indicator(row: sqlite3.Row) -> ChartIndicatorSchema:
        return ChartIndicatorSchema(
            id=str(row["id"]),
            schema_version=int(row["schema_version"]),
            scope_type=IndicatorScopeType(str(row["scope_type"])),
            session_id=str(row["session_id"]) if row["session_id"] is not None else None,
            symbol=str(row["symbol"]),
            indicator_type=str(row["indicator_type"]),
            name=str(row["name"] or ""),
            params=dict(json.loads(str(row["params_json"] or "{}"))),
            styles=dict(json.loads(str(row["styles_json"] or "{}"))),
            visible=bool(int(row["visible"])),
            z_order=int(row["z_order"]),
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    @staticmethod
    def _assert_session_writable(conn: sqlite3.Connection, session_id: str) -> None:
        row = conn.execute(
            "SELECT status FROM sessions WHERE id = ?;",
            (session_id,),
        ).fetchone()
        if row is None:
            raise NotFoundError(f"Session {session_id!r} not found.")
        if str(row["status"]) == "ended":
            raise SessionReadOnlyError(session_id=session_id)

    @staticmethod
    def _mark_scope_initialized(
        conn: sqlite3.Connection,
        *,
        scope_type: IndicatorScopeType,
        session_id: str | None,
        symbol: str,
        now_iso: str,
    ) -> None:
        key = IndicatorRepository._scope_key(scope_type, session_id, symbol)
        conn.execute(
            """
            INSERT OR IGNORE INTO indicator_scope_init (scope_key, initialized_at_utc)
            VALUES (?, ?);
            """,
            (key, now_iso),
        )

    def _list_scope_conn(
        self,
        conn: sqlite3.Connection,
        *,
        scope_type: IndicatorScopeType,
        symbol: str,
        session_id: str | None,
    ) -> list[ChartIndicatorSchema]:
        norm_sym = normalize_indicator_symbol(symbol)
        if scope_type == IndicatorScopeType.SESSION:
            rows = conn.execute(
                """
                SELECT * FROM chart_indicators
                WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                ORDER BY z_order ASC, created_at_utc ASC;
                """,
                (session_id, norm_sym),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM chart_indicators
                WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                ORDER BY z_order ASC, created_at_utc ASC;
                """,
                (norm_sym,),
            ).fetchall()
        return [self._row_to_indicator(r) for r in rows]

    def list_indicators(
        self,
        *,
        scope_type: IndicatorScopeType,
        symbol: str,
        session_id: str | None = None,
        seed_default_volume: bool = True,
    ) -> list[ChartIndicatorSchema]:
        """List saved indicators for a scope, seeding Volume once per uninitialized scope."""
        norm_sym = normalize_indicator_symbol(symbol)
        if scope_type == IndicatorScopeType.SESSION and not (session_id and session_id.strip()):
            raise FieldValidationError(
                "session_id is required for session scope.", details={"field": "session_id"}
            )
        if scope_type == IndicatorScopeType.EXPLORER and session_id is not None:
            raise FieldValidationError(
                "session_id must be omitted for explorer scope.", details={"field": "session_id"}
            )
        clean_sid = session_id.strip() if session_id else None
        key = self._scope_key(scope_type, clean_sid, norm_sym)

        with self._conn_mgr.transaction() as conn:
            existing = self._list_scope_conn(
                conn, scope_type=scope_type, symbol=norm_sym, session_id=clean_sid
            )
            init_row = conn.execute(
                "SELECT scope_key FROM indicator_scope_init WHERE scope_key = ?;",
                (key,),
            ).fetchone()

            if seed_default_volume and init_row is None and not existing:
                session_ok = True
                if scope_type == IndicatorScopeType.SESSION and clean_sid is not None:
                    s_row = conn.execute(
                        "SELECT status FROM sessions WHERE id = ?;", (clean_sid,)
                    ).fetchone()
                    session_ok = s_row is not None and str(s_row["status"]) != "ended"

                now_iso = utc_now().isoformat().replace("+00:00", "Z")
                self._mark_scope_initialized(
                    conn,
                    scope_type=scope_type,
                    session_id=clean_sid,
                    symbol=norm_sym,
                    now_iso=now_iso,
                )
                if session_ok:
                    seed_specs: list[
                        tuple[str, dict[str, Any], dict[str, Any], str, bool, int]
                    ] = []
                    has_tpl_table = conn.execute(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='chart_templates';"
                    ).fetchone()
                    tpl_row = (
                        conn.execute(
                            """
                            SELECT config_json FROM chart_templates
                            WHERE is_default = 1
                            ORDER BY updated_at_utc DESC
                            LIMIT 1;
                            """
                        ).fetchone()
                        if has_tpl_table is not None
                        else None
                    )
                    if tpl_row is not None:
                        tpl_cfg = json.loads(str(tpl_row["config_json"] or "{}"))
                        raw_inds = tpl_cfg.get("indicators", [])
                        if isinstance(raw_inds, list):
                            for idx, raw_spec in enumerate(raw_inds):
                                if not isinstance(raw_spec, dict):
                                    continue
                                itype = str(raw_spec.get("indicator_type") or "").strip()
                                if not itype:
                                    continue
                                try:
                                    calc = self._registry.get(itype)
                                except KeyError:
                                    continue
                                params, styles, auto_name = calc.normalize_params_and_styles(
                                    dict(raw_spec.get("params") or {}),
                                    dict(raw_spec.get("styles") or {}),
                                    str(raw_spec.get("name") or ""),
                                )
                                seed_specs.append(
                                    (
                                        calc.definition.indicator_type,
                                        params,
                                        styles,
                                        auto_name,
                                        bool(raw_spec.get("visible", True)),
                                        int(raw_spec.get("z_order", idx)),
                                    )
                                )
                    else:
                        calc = self._registry.get("volume")
                        params, styles, name = calc.normalize_params_and_styles({}, {})
                        seed_specs.append(
                            ("volume", params, styles, name, True, 0)
                        )

                    for itype, params, styles, name, vis, z_ord in seed_specs:
                        ind_id = f"ind_{uuid.uuid4().hex[:12]}"
                        conn.execute(
                            """
                            INSERT INTO chart_indicators (
                                id, schema_version, scope_type, session_id, symbol,
                                indicator_type, name, params_json, styles_json,
                                visible, z_order, created_at_utc, updated_at_utc
                            ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                            """,
                            (
                                ind_id,
                                scope_type.value,
                                clean_sid,
                                norm_sym,
                                itype,
                                name,
                                json.dumps(params, separators=(",", ":")),
                                json.dumps(styles, separators=(",", ":")),
                                1 if vis else 0,
                                z_ord,
                                now_iso,
                                now_iso,
                            ),
                        )
                    existing = self._list_scope_conn(
                        conn, scope_type=scope_type, symbol=norm_sym, session_id=clean_sid
                    )
            elif init_row is None:
                now_iso = utc_now().isoformat().replace("+00:00", "Z")
                self._mark_scope_initialized(
                    conn,
                    scope_type=scope_type,
                    session_id=clean_sid,
                    symbol=norm_sym,
                    now_iso=now_iso,
                )

            return existing

    def create_indicator(self, payload: IndicatorCreateRequest) -> ChartIndicatorSchema:
        """Persist a new validated indicator instance into SQLite."""
        calc = self._registry.get(payload.indicator_type)
        params, styles, name = calc.normalize_params_and_styles(
            payload.params, payload.styles, payload.name
        )
        now_iso = utc_now().isoformat().replace("+00:00", "Z")
        ind_id = (payload.id or "").strip() or f"ind_{uuid.uuid4().hex[:12]}"

        with self._conn_mgr.transaction() as conn:
            if payload.scope_type == IndicatorScopeType.SESSION:
                assert payload.session_id is not None
                self._assert_session_writable(conn, payload.session_id)

            self._mark_scope_initialized(
                conn,
                scope_type=payload.scope_type,
                session_id=payload.session_id,
                symbol=payload.symbol,
                now_iso=now_iso,
            )

            max_row = (
                conn.execute(
                    """
                    SELECT COALESCE(MAX(z_order), -1) AS max_z FROM chart_indicators
                    WHERE scope_type = 'session' AND session_id = ? AND symbol = ?;
                    """,
                    (payload.session_id, payload.symbol),
                ).fetchone()
                if payload.scope_type == IndicatorScopeType.SESSION
                else conn.execute(
                    """
                    SELECT COALESCE(MAX(z_order), -1) AS max_z FROM chart_indicators
                    WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?;
                    """,
                    (payload.symbol,),
                ).fetchone()
            )
            next_z = int(max_row["max_z"]) + 1 if max_row is not None else 0

            conn.execute(
                """
                INSERT INTO chart_indicators (
                    id, schema_version, scope_type, session_id, symbol,
                    indicator_type, name, params_json, styles_json,
                    visible, z_order, created_at_utc, updated_at_utc
                ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                (
                    ind_id,
                    payload.scope_type.value,
                    payload.session_id,
                    payload.symbol,
                    calc.definition.indicator_type,
                    name,
                    json.dumps(params, separators=(",", ":")),
                    json.dumps(styles, separators=(",", ":")),
                    1 if payload.visible else 0,
                    next_z,
                    now_iso,
                    now_iso,
                ),
            )
            row = conn.execute(
                "SELECT * FROM chart_indicators WHERE id = ?;", (ind_id,)
            ).fetchone()
            assert row is not None
            return self._row_to_indicator(row)

    def update_indicator(
        self, indicator_id: str, payload: IndicatorUpdateRequest
    ) -> ChartIndicatorSchema:
        """Update indicator parameters, styles, visibility, z-order, or name."""
        with self._conn_mgr.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM chart_indicators WHERE id = ?;", (indicator_id,)
            ).fetchone()
            if row is None:
                raise NotFoundError(f"Indicator {indicator_id!r} not found.")
            existing = self._row_to_indicator(row)
            if existing.scope_type == IndicatorScopeType.SESSION and existing.session_id:
                self._assert_session_writable(conn, existing.session_id)

            calc = self._registry.get(existing.indicator_type)
            old_auto_label = calc.format_display_label(existing.params, existing.styles)
            merged_params = (
                {**existing.params, **payload.params}
                if payload.params is not None
                else dict(existing.params)
            )
            merged_styles = (
                {**existing.styles, **payload.styles}
                if payload.styles is not None
                else dict(existing.styles)
            )
            norm_params, norm_styles, new_auto_label = calc.normalize_params_and_styles(
                merged_params, merged_styles
            )

            if payload.name is not None and payload.name.strip():
                next_name = payload.name.strip()
            elif existing.name == old_auto_label or not existing.name.strip():
                next_name = new_auto_label
            else:
                next_name = existing.name

            next_visible = existing.visible if payload.visible is None else bool(payload.visible)
            next_z = existing.z_order if payload.z_order is None else int(payload.z_order)
            now_iso = utc_now().isoformat().replace("+00:00", "Z")

            conn.execute(
                """
                UPDATE chart_indicators
                SET name = ?, params_json = ?, styles_json = ?, visible = ?, z_order = ?,
                    updated_at_utc = ?
                WHERE id = ?;
                """,
                (
                    next_name,
                    json.dumps(norm_params, separators=(",", ":")),
                    json.dumps(norm_styles, separators=(",", ":")),
                    1 if next_visible else 0,
                    next_z,
                    now_iso,
                    indicator_id,
                ),
            )
            updated = conn.execute(
                "SELECT * FROM chart_indicators WHERE id = ?;", (indicator_id,)
            ).fetchone()
            assert updated is not None
            return self._row_to_indicator(updated)

    def delete_indicator(self, indicator_id: str) -> bool:
        """Delete one indicator instance by ID."""
        with self._conn_mgr.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM chart_indicators WHERE id = ?;", (indicator_id,)
            ).fetchone()
            if row is None:
                return False
            existing = self._row_to_indicator(row)
            if existing.scope_type == IndicatorScopeType.SESSION and existing.session_id:
                self._assert_session_writable(conn, existing.session_id)
            cur = conn.execute("DELETE FROM chart_indicators WHERE id = ?;", (indicator_id,))
            return cur.rowcount > 0

    def clone_session_indicators(self, source_session_id: str, target_session_id: str) -> int:
        """Copy all indicators from one session into a duplicated target session."""
        return len(self.clone_session_indicators_with_map(source_session_id, target_session_id))

    def clone_session_indicators_with_map(
        self, source_session_id: str, target_session_id: str
    ) -> dict[str, str]:
        """Copy session indicators and return `{source_id: target_id}` mapping."""
        now_iso = utc_now().isoformat().replace("+00:00", "Z")
        with self._conn_mgr.transaction() as conn:
            src_meta = conn.execute(
                "SELECT symbol FROM sessions WHERE id = ?;", (source_session_id,)
            ).fetchone()
            if src_meta is not None:
                self._mark_scope_initialized(
                    conn,
                    scope_type=IndicatorScopeType.SESSION,
                    session_id=target_session_id,
                    symbol=str(src_meta["symbol"]),
                    now_iso=now_iso,
                )

            rows = conn.execute(
                """
                SELECT * FROM chart_indicators
                WHERE scope_type = 'session' AND session_id = ?
                ORDER BY z_order ASC, created_at_utc ASC;
                """,
                (source_session_id,),
            ).fetchall()
            id_map: dict[str, str] = {}
            for r in rows:
                old_id = str(r["id"])
                new_id = f"ind_{uuid.uuid4().hex[:12]}"
                conn.execute(
                    """
                    INSERT INTO chart_indicators (
                        id, schema_version, scope_type, session_id, symbol,
                        indicator_type, name, params_json, styles_json,
                        visible, z_order, created_at_utc, updated_at_utc
                    ) VALUES (?, ?, 'session', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                    """,
                    (
                        new_id,
                        int(r["schema_version"]),
                        target_session_id,
                        str(r["symbol"]),
                        str(r["indicator_type"]),
                        str(r["name"]),
                        str(r["params_json"]),
                        str(r["styles_json"]),
                        int(r["visible"]),
                        int(r["z_order"]),
                        now_iso,
                        now_iso,
                    ),
                )
                id_map[old_id] = new_id
            return id_map

    def replace_scope_indicators(
        self,
        *,
        scope_type: IndicatorScopeType,
        session_id: str | None,
        symbol: str,
        specs: Sequence[tuple[str, str, dict[str, Any], dict[str, Any], bool, int]],
    ) -> list[ChartIndicatorSchema]:
        """Atomically replace all indicators in a scope (used when applying Chart Templates)."""
        norm_sym = normalize_indicator_symbol(symbol)
        clean_sid = session_id.strip() if session_id is not None else None
        if clean_sid == "":
            clean_sid = None
        if scope_type == IndicatorScopeType.SESSION and clean_sid is None:
            raise FieldValidationError(
                "session_id is required for session scope.", details={"field": "session_id"}
            )
        if scope_type == IndicatorScopeType.EXPLORER and clean_sid is not None:
            raise FieldValidationError(
                "session_id must be omitted for explorer scope.", details={"field": "session_id"}
            )

        normalized: list[tuple[str, str, dict[str, Any], dict[str, Any], bool, int]] = []
        for idx, (itype, name, params, styles, visible, z_order) in enumerate(specs):
            calc = self._registry.get(itype)
            norm_p, norm_s, norm_n = calc.normalize_params_and_styles(params, styles, name)
            normalized.append(
                (
                    calc.definition.indicator_type,
                    norm_n,
                    norm_p,
                    norm_s,
                    bool(visible),
                    int(z_order if z_order is not None else idx),
                )
            )

        now_iso = utc_now().isoformat().replace("+00:00", "Z")
        with self._conn_mgr.transaction() as conn:
            if scope_type == IndicatorScopeType.SESSION:
                assert clean_sid is not None
                self._assert_session_writable(conn, clean_sid)
                conn.execute(
                    """
                    DELETE FROM chart_indicators
                    WHERE scope_type = 'session' AND session_id = ? AND symbol = ?;
                    """,
                    (clean_sid, norm_sym),
                )
            else:
                conn.execute(
                    """
                    DELETE FROM chart_indicators
                    WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?;
                    """,
                    (norm_sym,),
                )

            self._mark_scope_initialized(
                conn,
                scope_type=scope_type,
                session_id=clean_sid,
                symbol=norm_sym,
                now_iso=now_iso,
            )

            for itype, norm_n, norm_p, norm_s, vis, z_ord in normalized:
                ind_id = f"ind_{uuid.uuid4().hex[:12]}"
                conn.execute(
                    """
                    INSERT INTO chart_indicators (
                        id, schema_version, scope_type, session_id, symbol,
                        indicator_type, name, params_json, styles_json,
                        visible, z_order, created_at_utc, updated_at_utc
                    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                    """,
                    (
                        ind_id,
                        scope_type.value,
                        clean_sid,
                        norm_sym,
                        itype,
                        norm_n,
                        json.dumps(norm_p, separators=(",", ":")),
                        json.dumps(norm_s, separators=(",", ":")),
                        1 if vis else 0,
                        z_ord,
                        now_iso,
                        now_iso,
                    ),
                )

            return self._list_scope_conn(
                conn, scope_type=scope_type, symbol=norm_sym, session_id=clean_sid
            )
