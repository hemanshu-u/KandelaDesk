"""SQLite repository for Phase 7 chart drawings and per-tool default styles."""

from __future__ import annotations

import json
import sqlite3
import uuid
from typing import Any

from app.core.errors import ConflictError, FieldValidationError, NotFoundError, SessionReadOnlyError
from app.core.timeframes import Timeframe, format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.drawings.schemas import (
    REQUIRED_ANCHOR_COUNTS,
    ChartDrawingSchema,
    DrawingAnchorSchema,
    DrawingBatchOpKind,
    DrawingBatchRequest,
    DrawingCreateRequest,
    DrawingScopeType,
    DrawingToolDefaultSchema,
    DrawingToolType,
    DrawingUpdateRequest,
    normalize_anchor_price_str,
)


def _serialize_anchors(anchors: list[DrawingAnchorSchema]) -> str:
    payload = [
        {
            "time_utc": format_iso_utc(anchor.time_utc),
            "price": normalize_anchor_price_str(anchor.price),
        }
        for anchor in anchors
    ]
    return json.dumps(payload, separators=(",", ":"))


def _deserialize_anchors(raw_json: str) -> list[DrawingAnchorSchema]:
    items = json.loads(raw_json or "[]")
    return [
        DrawingAnchorSchema(
            time_utc=parse_iso_utc(str(item["time_utc"])),
            price=str(item["price"]),
        )
        for item in items
    ]


class DrawingRepository:
    """SQLite persistence layer for chart drawings and user tool style defaults."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    @staticmethod
    def _row_to_drawing(row: sqlite3.Row) -> ChartDrawingSchema:
        return ChartDrawingSchema(
            id=str(row["id"]),
            schema_version=int(row["schema_version"]),
            scope_type=DrawingScopeType(str(row["scope_type"])),
            session_id=str(row["session_id"]) if row["session_id"] is not None else None,
            symbol=str(row["symbol"]),
            tool_type=DrawingToolType(str(row["tool_type"])),
            name=str(row["name"] or ""),
            anchors=_deserialize_anchors(str(row["anchors_json"])),
            props=dict(json.loads(str(row["props_json"] or "{}"))),
            visible_timeframes=[
                Timeframe(str(tf)) for tf in json.loads(str(row["visible_timeframes_json"] or "[]"))
            ],
            z_order=int(row["z_order"]),
            locked=bool(int(row["locked"])),
            hidden=bool(int(row["hidden"])),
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
    def _next_z_order(
        conn: sqlite3.Connection,
        *,
        scope_type: DrawingScopeType,
        session_id: str | None,
        symbol: str,
    ) -> int:
        if scope_type == DrawingScopeType.SESSION:
            row = conn.execute(
                """
                SELECT COALESCE(MAX(z_order), -1) AS max_z
                FROM chart_drawings
                WHERE scope_type = 'session' AND session_id = ? AND symbol = ?;
                """,
                (session_id, symbol),
            ).fetchone()
        else:
            row = conn.execute(
                """
                SELECT COALESCE(MAX(z_order), -1) AS max_z
                FROM chart_drawings
                WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?;
                """,
                (symbol,),
            ).fetchone()
        return int(row["max_z"]) + 1 if row is not None else 0

    def _list_scope_conn(
        self,
        conn: sqlite3.Connection,
        *,
        scope_type: DrawingScopeType,
        session_id: str | None,
        symbol: str,
    ) -> list[ChartDrawingSchema]:
        norm_symbol = symbol.strip().upper()
        if scope_type == DrawingScopeType.SESSION:
            if not session_id:
                raise FieldValidationError("session_id is required when scope_type='session'.")
            rows = conn.execute(
                """
                SELECT * FROM chart_drawings
                WHERE scope_type = 'session' AND session_id = ? AND symbol = ?
                ORDER BY z_order ASC, created_at_utc ASC, id ASC;
                """,
                (session_id, norm_symbol),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM chart_drawings
                WHERE scope_type = 'explorer' AND session_id IS NULL AND symbol = ?
                ORDER BY z_order ASC, created_at_utc ASC, id ASC;
                """,
                (norm_symbol,),
            ).fetchall()
        return [self._row_to_drawing(r) for r in rows]

    def list_drawings(
        self,
        *,
        scope_type: DrawingScopeType,
        symbol: str,
        session_id: str | None = None,
    ) -> list[ChartDrawingSchema]:
        """List all persisted drawings for a symbol inside Explorer or a session."""
        if scope_type == DrawingScopeType.EXPLORER and session_id:
            raise FieldValidationError("session_id must not be set when scope_type='explorer'.")
        with self._conn_mgr.connect() as conn:
            return self._list_scope_conn(
                conn,
                scope_type=scope_type,
                session_id=session_id,
                symbol=symbol,
            )

    def get_drawing_or_raise(self, drawing_id: str) -> ChartDrawingSchema:
        """Fetch a single drawing or raise NotFoundError."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM chart_drawings WHERE id = ?;",
                (drawing_id,),
            ).fetchone()
            if row is None:
                raise NotFoundError(f"Drawing {drawing_id!r} not found.")
            return self._row_to_drawing(row)

    def _insert_drawing_conn(
        self,
        conn: sqlite3.Connection,
        req: DrawingCreateRequest,
        *,
        now_str: str,
    ) -> ChartDrawingSchema:
        if req.scope_type == DrawingScopeType.SESSION and req.session_id is not None:
            self._assert_session_writable(conn, req.session_id)

        drawing_id = req.id or str(uuid.uuid4())
        z_order = (
            req.z_order
            if req.z_order is not None
            else self._next_z_order(
                conn,
                scope_type=req.scope_type,
                session_id=req.session_id,
                symbol=req.symbol,
            )
        )
        conn.execute(
            """
            INSERT INTO chart_drawings (
                id, schema_version, scope_type, session_id, symbol, tool_type,
                name, anchors_json, props_json, visible_timeframes_json,
                z_order, locked, hidden, created_at_utc, updated_at_utc
            ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
            """,
            (
                drawing_id,
                req.scope_type.value,
                req.session_id,
                req.symbol,
                req.tool_type.value,
                req.name,
                _serialize_anchors(req.anchors),
                json.dumps(req.props, separators=(",", ":")),
                json.dumps([tf.value for tf in req.visible_timeframes]),
                z_order,
                1 if req.locked else 0,
                1 if req.hidden else 0,
                now_str,
                now_str,
            ),
        )
        row = conn.execute("SELECT * FROM chart_drawings WHERE id = ?;", (drawing_id,)).fetchone()
        assert row is not None
        return self._row_to_drawing(row)

    def _update_drawing_conn(
        self,
        conn: sqlite3.Connection,
        drawing_id: str,
        req: DrawingUpdateRequest,
        *,
        now_str: str,
    ) -> ChartDrawingSchema:
        existing_row = conn.execute(
            "SELECT * FROM chart_drawings WHERE id = ?;",
            (drawing_id,),
        ).fetchone()
        if existing_row is None:
            raise NotFoundError(f"Drawing {drawing_id!r} not found.")
        existing = self._row_to_drawing(existing_row)

        if existing.scope_type == DrawingScopeType.SESSION and existing.session_id is not None:
            self._assert_session_writable(conn, existing.session_id)

        will_be_locked = existing.locked if req.locked is None else req.locked
        if existing.locked and will_be_locked and (
            req.anchors is not None or req.props is not None or req.name is not None
        ):
            raise ConflictError(
                "Drawing is locked; unlock before editing anchors, style, or name.",
                api_code="drawing_locked",
                details={"drawing_id": drawing_id},
            )

        next_anchors = existing.anchors
        if req.anchors is not None:
            expected_count = REQUIRED_ANCHOR_COUNTS[existing.tool_type]
            if len(req.anchors) != expected_count:
                raise FieldValidationError(
                    f"Tool {existing.tool_type.value!r} requires {expected_count} anchor(s), "
                    f"got {len(req.anchors)}."
                )
            next_anchors = req.anchors

        next_name = existing.name if req.name is None else req.name
        next_props = existing.props if req.props is None else req.props
        next_tfs = (
            existing.visible_timeframes
            if req.visible_timeframes is None
            else req.visible_timeframes
        )
        next_z = existing.z_order if req.z_order is None else req.z_order
        next_hidden = existing.hidden if req.hidden is None else req.hidden

        conn.execute(
            """
            UPDATE chart_drawings
            SET name = ?,
                anchors_json = ?,
                props_json = ?,
                visible_timeframes_json = ?,
                z_order = ?,
                locked = ?,
                hidden = ?,
                updated_at_utc = ?
            WHERE id = ?;
            """,
            (
                next_name,
                _serialize_anchors(next_anchors),
                json.dumps(next_props, separators=(",", ":")),
                json.dumps([tf.value for tf in next_tfs]),
                next_z,
                1 if will_be_locked else 0,
                1 if next_hidden else 0,
                now_str,
                drawing_id,
            ),
        )
        updated_row = conn.execute(
            "SELECT * FROM chart_drawings WHERE id = ?;",
            (drawing_id,),
        ).fetchone()
        assert updated_row is not None
        return self._row_to_drawing(updated_row)

    def create_drawing(self, req: DrawingCreateRequest) -> ChartDrawingSchema:
        """Create and persist a new drawing object."""
        now_str = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            if req.id is not None:
                dup = conn.execute(
                    "SELECT 1 FROM chart_drawings WHERE id = ?;",
                    (req.id,),
                ).fetchone()
                if dup is not None:
                    raise ConflictError(f"Drawing {req.id!r} already exists.")
            return self._insert_drawing_conn(conn, req, now_str=now_str)

    def update_drawing(self, drawing_id: str, req: DrawingUpdateRequest) -> ChartDrawingSchema:
        """Update an existing drawing's geometry, style, visibility, lock state, or z-order."""
        now_str = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            return self._update_drawing_conn(conn, drawing_id, req, now_str=now_str)

    def delete_drawing(self, drawing_id: str) -> bool:
        """Delete a drawing by ID unless its parent session is read-only."""
        with self._conn_mgr.transaction() as conn:
            row = conn.execute(
                "SELECT scope_type, session_id FROM chart_drawings WHERE id = ?;",
                (drawing_id,),
            ).fetchone()
            if row is None:
                return False
            if str(row["scope_type"]) == DrawingScopeType.SESSION.value and row["session_id"]:
                self._assert_session_writable(conn, str(row["session_id"]))
            cur = conn.execute("DELETE FROM chart_drawings WHERE id = ?;", (drawing_id,))
            return cur.rowcount > 0

    def clear_scope(
        self,
        *,
        scope_type: DrawingScopeType,
        symbol: str,
        session_id: str | None = None,
        include_locked: bool = True,
    ) -> int:
        """Remove all drawings in the given symbol+scope (honoring ended-session lock)."""
        norm_symbol = symbol.strip().upper()
        with self._conn_mgr.transaction() as conn:
            if scope_type == DrawingScopeType.SESSION:
                if not session_id:
                    raise FieldValidationError("session_id is required when scope_type='session'.")
                self._assert_session_writable(conn, session_id)
                where = "scope_type = 'session' AND session_id = ? AND symbol = ?"
                params: list[Any] = [session_id, norm_symbol]
            else:
                where = "scope_type = 'explorer' AND session_id IS NULL AND symbol = ?"
                params = [norm_symbol]
            if not include_locked:
                where += " AND locked = 0"
            cur = conn.execute(f"DELETE FROM chart_drawings WHERE {where};", params)
            return int(cur.rowcount)

    def batch_mutate(self, req: DrawingBatchRequest) -> tuple[list[ChartDrawingSchema], list[str]]:
        """Apply multiple upsert/update/delete operations and z-order reindex atomically."""
        now_str = format_iso_utc(utc_now())
        deleted_ids: list[str] = []

        with self._conn_mgr.transaction() as conn:
            if req.scope_type == DrawingScopeType.SESSION and req.session_id is not None:
                self._assert_session_writable(conn, req.session_id)

            for item in req.ops:
                if item.op == DrawingBatchOpKind.UPSERT and item.create is not None:
                    create_req = item.create
                    if (
                        create_req.scope_type != req.scope_type
                        or create_req.session_id != req.session_id
                        or create_req.symbol != req.symbol
                    ):
                        raise FieldValidationError(
                            "Batch upsert item scope/symbol must match batch envelope."
                        )
                    existing = None
                    if create_req.id is not None:
                        existing = conn.execute(
                            "SELECT * FROM chart_drawings WHERE id = ?;",
                            (create_req.id,),
                        ).fetchone()
                    if existing is not None:
                        existing_model = self._row_to_drawing(existing)
                        if (
                            existing_model.scope_type != req.scope_type
                            or existing_model.session_id != req.session_id
                            or existing_model.symbol != req.symbol
                        ):
                            raise ConflictError(
                                f"Drawing {create_req.id!r} belongs to another scope or symbol."
                            )
                        if existing_model.tool_type != create_req.tool_type:
                            raise FieldValidationError(
                                f"Cannot change tool_type on existing drawing {create_req.id!r}."
                            )
                        update_payload = DrawingUpdateRequest(
                            name=create_req.name,
                            anchors=create_req.anchors,
                            props=create_req.props,
                            visible_timeframes=create_req.visible_timeframes,
                            z_order=create_req.z_order,
                            locked=create_req.locked,
                            hidden=create_req.hidden,
                        )
                        self._update_drawing_conn(
                            conn, existing_model.id, update_payload, now_str=now_str
                        )
                    else:
                        self._insert_drawing_conn(conn, create_req, now_str=now_str)
                elif (
                    item.op == DrawingBatchOpKind.UPDATE
                    and item.drawing_id is not None
                    and item.update is not None
                ):
                    row = conn.execute(
                        "SELECT scope_type, session_id, symbol FROM chart_drawings WHERE id = ?;",
                        (item.drawing_id,),
                    ).fetchone()
                    if row is None:
                        raise NotFoundError(f"Drawing {item.drawing_id!r} not found.")
                    if (
                        str(row["scope_type"]) != req.scope_type.value
                        or row["session_id"] != req.session_id
                        or str(row["symbol"]) != req.symbol
                    ):
                        raise ConflictError(
                            f"Drawing {item.drawing_id!r} does not belong to target scope/symbol."
                        )
                    self._update_drawing_conn(
                        conn, item.drawing_id, item.update, now_str=now_str
                    )
                elif item.op == DrawingBatchOpKind.DELETE and item.drawing_id is not None:
                    row = conn.execute(
                        "SELECT scope_type, session_id, symbol FROM chart_drawings WHERE id = ?;",
                        (item.drawing_id,),
                    ).fetchone()
                    if row is None:
                        continue
                    if (
                        str(row["scope_type"]) != req.scope_type.value
                        or row["session_id"] != req.session_id
                        or str(row["symbol"]) != req.symbol
                    ):
                        raise ConflictError(
                            f"Drawing {item.drawing_id!r} does not belong to target scope/symbol."
                        )
                    conn.execute("DELETE FROM chart_drawings WHERE id = ?;", (item.drawing_id,))
                    deleted_ids.append(item.drawing_id)

            if req.ordered_ids is not None:
                current = self._list_scope_conn(
                    conn,
                    scope_type=req.scope_type,
                    session_id=req.session_id,
                    symbol=req.symbol,
                )
                current_ids = [d.id for d in current]
                ordered_set = {did: idx for idx, did in enumerate(req.ordered_ids)}
                # Assign contiguous z-orders matching requested order first, then any untouched IDs.
                reordered = sorted(
                    current_ids,
                    key=lambda did: (
                        (0, ordered_set[did])
                        if did in ordered_set
                        else (1, current_ids.index(did))
                    ),
                )
                for idx, did in enumerate(reordered):
                    conn.execute(
                        "UPDATE chart_drawings SET z_order = ?, updated_at_utc = ? WHERE id = ?;",
                        (idx, now_str, did),
                    )

            final_rows = self._list_scope_conn(
                conn,
                scope_type=req.scope_type,
                session_id=req.session_id,
                symbol=req.symbol,
            )
            return final_rows, deleted_ids

    def clone_session_drawings(self, source_session_id: str, target_session_id: str) -> int:
        """Duplicate all drawings belonging to `source_session_id` into `target_session_id`."""
        now_str = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            self._assert_session_writable(conn, target_session_id)
            rows = conn.execute(
                """
                SELECT * FROM chart_drawings
                WHERE scope_type = 'session' AND session_id = ?
                ORDER BY z_order ASC, created_at_utc ASC, id ASC;
                """,
                (source_session_id,),
            ).fetchall()
            copied = 0
            for row in rows:
                conn.execute(
                    """
                    INSERT INTO chart_drawings (
                        id, schema_version, scope_type, session_id, symbol, tool_type,
                        name, anchors_json, props_json, visible_timeframes_json,
                        z_order, locked, hidden, created_at_utc, updated_at_utc
                    ) VALUES (?, ?, 'session', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                    """,
                    (
                        str(uuid.uuid4()),
                        int(row["schema_version"]),
                        target_session_id,
                        str(row["symbol"]),
                        str(row["tool_type"]),
                        str(row["name"] or ""),
                        str(row["anchors_json"]),
                        str(row["props_json"] or "{}"),
                        str(row["visible_timeframes_json"] or "[]"),
                        int(row["z_order"]),
                        int(row["locked"]),
                        int(row["hidden"]),
                        now_str,
                        now_str,
                    ),
                )
                copied += 1
            return copied

    def get_tool_defaults(self) -> dict[str, dict[str, Any]]:
        """Return all persisted per-tool default style props."""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT tool_type, props_json FROM drawing_tool_defaults ORDER BY tool_type ASC;"
            ).fetchall()
            return {
                str(row["tool_type"]): dict(json.loads(str(row["props_json"] or "{}")))
                for row in rows
            }

    def upsert_tool_default(
        self, tool_type: DrawingToolType, props: dict[str, Any]
    ) -> DrawingToolDefaultSchema:
        """Save or replace default style props for a drawing tool type."""
        now_dt = utc_now()
        now_str = format_iso_utc(now_dt)
        serialized = json.dumps(props, separators=(",", ":"))
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO drawing_tool_defaults (tool_type, props_json, updated_at_utc)
                VALUES (?, ?, ?)
                ON CONFLICT(tool_type) DO UPDATE SET
                    props_json = excluded.props_json,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (tool_type.value, serialized, now_str),
            )
        return DrawingToolDefaultSchema(
            tool_type=tool_type,
            props=props,
            updated_at_utc=now_dt,
        )
