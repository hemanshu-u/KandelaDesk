"""SQLite & atomic compressed blob repository for Phase 5 backtest sessions."""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import shutil
import sqlite3
from pathlib import Path
from typing import Any

from app.core.errors import ConflictError, NotFoundError, StorageError
from app.core.timeframes import Timeframe, format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.sessions.models import (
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

logger = logging.getLogger("trading_astra.sessions.repo")

DEFAULT_BLOB_THRESHOLD_BYTES = 1_048_576  # 1 MiB uncompressed JSON triggers gzip blob offload


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class SessionRepository:
    """Repository owning sessions, atomic state blobs, closed trades, equity & templates."""

    def __init__(
        self,
        conn_mgr: SQLiteConnectionManager,
        sessions_dir: Path,
        *,
        blob_threshold_bytes: int = DEFAULT_BLOB_THRESHOLD_BYTES,
    ) -> None:
        self._conn_mgr = conn_mgr
        self._sessions_dir = sessions_dir
        self._sessions_dir.mkdir(parents=True, exist_ok=True)
        self._blob_threshold_bytes = max(0, int(blob_threshold_bytes))

    @property
    def sessions_dir(self) -> Path:
        """Directory holding compressed per-session state blobs."""
        return self._sessions_dir

    # ------------------------------------------------------------------
    # Row deserialization helpers
    # ------------------------------------------------------------------
    @staticmethod
    def _row_to_session(row: sqlite3.Row) -> SessionRecord:
        summary_raw = json.loads(str(row["summary_json"] or "{}"))
        return SessionRecord(
            id=str(row["id"]),
            name=str(row["name"]),
            strategy_name=str(row["strategy_name"]),
            notes=str(row["notes"] or ""),
            tags=list(json.loads(str(row["tags_json"] or "[]"))),
            symbol=str(row["symbol"]),
            timeframe_last_used=Timeframe(str(row["timeframe_last_used"])),
            date_range_start_utc=parse_iso_utc(str(row["date_range_start_utc"])),
            date_range_end_utc=parse_iso_utc(str(row["date_range_end_utc"])),
            replay_start_utc=parse_iso_utc(str(row["replay_start_utc"])),
            status=SessionStatus(str(row["status"])),
            pre_archive_status=(
                SessionStatus(str(row["pre_archive_status"]))
                if row["pre_archive_status"]
                else None
            ),
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
            last_opened_at_utc=(
                parse_iso_utc(str(row["last_opened_at_utc"]))
                if row["last_opened_at_utc"]
                else None
            ),
            ended_at_utc=(
                parse_iso_utc(str(row["ended_at_utc"])) if row["ended_at_utc"] else None
            ),
            end_reason=(
                SessionEndReason(str(row["end_reason"])) if row["end_reason"] else None
            ),
            account_config=dict(json.loads(str(row["account_config_json"]))),
            cost_config=dict(json.loads(str(row["cost_config_json"]))),
            risk_config=dict(json.loads(str(row["risk_config_json"]))),
            challenge_config=dict(json.loads(str(row["challenge_config_json"]))),
            conversion_rates={
                str(k): str(v)
                for k, v in dict(json.loads(str(row["conversion_rates_json"]))).items()
            },
            chart_appearance=(
                dict(json.loads(str(row["chart_appearance_json"] or "{}")))
                if "chart_appearance_json" in row.keys()  # noqa: SIM118
                else {}
            ),
            schema_version=int(row["schema_version"]),
            data_version=int(row["data_version"]),
            summary=SessionSummary.model_validate(summary_raw) if summary_raw else SessionSummary(),
        )

    @staticmethod
    def _row_to_template(row: sqlite3.Row) -> SessionTemplateRecord:
        return SessionTemplateRecord(
            id=str(row["id"]),
            name=str(row["name"]),
            config=dict(json.loads(str(row["config_json"]))),
            is_default=bool(int(row["is_default"])),
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    # ------------------------------------------------------------------
    # Sessions CRUD & Filtering
    # ------------------------------------------------------------------
    def create_session(self, session: SessionRecord) -> SessionRecord:
        """Persist a new `SessionRecord` cleanly inside a transaction."""
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO sessions (
                    id, name, strategy_name, notes, tags_json, symbol,
                    timeframe_last_used, date_range_start_utc, date_range_end_utc,
                    replay_start_utc, status, pre_archive_status, created_at_utc,
                    updated_at_utc, last_opened_at_utc, ended_at_utc, end_reason,
                    account_config_json, cost_config_json, risk_config_json,
                    challenge_config_json, conversion_rates_json, chart_appearance_json,
                    schema_version, data_version, summary_json
                )
                VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                );
                """,
                (
                    session.id,
                    session.name,
                    session.strategy_name,
                    session.notes,
                    json.dumps(session.tags),
                    session.symbol.strip().upper(),
                    session.timeframe_last_used.value,
                    format_iso_utc(session.date_range_start_utc),
                    format_iso_utc(session.date_range_end_utc),
                    format_iso_utc(session.replay_start_utc),
                    session.status.value,
                    session.pre_archive_status.value if session.pre_archive_status else None,
                    format_iso_utc(session.created_at_utc),
                    format_iso_utc(session.updated_at_utc),
                    format_iso_utc(session.last_opened_at_utc)
                    if session.last_opened_at_utc
                    else None,
                    format_iso_utc(session.ended_at_utc) if session.ended_at_utc else None,
                    session.end_reason.value if session.end_reason else None,
                    json.dumps(session.account_config),
                    json.dumps(session.cost_config),
                    json.dumps(session.risk_config),
                    json.dumps(session.challenge_config),
                    json.dumps(session.conversion_rates),
                    json.dumps(session.chart_appearance),
                    session.schema_version,
                    session.data_version,
                    session.summary.model_dump_json(),
                ),
            )
        return self.get_session_or_raise(session.id)

    def get_session(self, session_id: str) -> SessionRecord | None:
        """Fetch a single session by ID or return None."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute("SELECT * FROM sessions WHERE id = ?;", (session_id,)).fetchone()
        return self._row_to_session(row) if row is not None else None

    def get_session_or_raise(self, session_id: str) -> SessionRecord:
        """Fetch a session or raise NotFoundError."""
        rec = self.get_session(session_id)
        if rec is None:
            raise NotFoundError(
                f"Session {session_id!r} not found.",
                details={"session_id": session_id},
            )
        return rec

    def list_sessions(
        self,
        *,
        status: SessionStatus | None = None,
        strategy: str | None = None,
        symbol: str | None = None,
        search: str | None = None,
        include_archived: bool = False,
        sort_by: SessionSortField = SessionSortField.LAST_OPENED,
        sort_desc: bool = True,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[SessionRecord], int, list[SessionRecord]]:
        """Query sessions with filtering, sorting, and pagination.

        Returns `(items, total_count, all_non_archived_for_dashboard_stats)`.
        """
        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(status.value)
        elif not include_archived:
            clauses.append("status != ?")
            params.append(SessionStatus.ARCHIVED.value)

        if strategy is not None and strategy.strip():
            clauses.append("LOWER(strategy_name) = LOWER(?)")
            params.append(strategy.strip())
        if symbol is not None and symbol.strip():
            clauses.append("UPPER(symbol) = UPPER(?)")
            params.append(symbol.strip())
        if search is not None and search.strip():
            q = f"%{search.strip().lower()}%"
            clauses.append(
                "(LOWER(name) LIKE ? OR LOWER(strategy_name) LIKE ? "
                "OR LOWER(notes) LIKE ? OR LOWER(tags_json) LIKE ?)"
            )
            params.extend([q, q, q, q])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        direction = "DESC" if sort_desc else "ASC"
        if sort_by == SessionSortField.CREATED:
            order_sql = f"created_at_utc {direction}, id ASC"
        elif sort_by == SessionSortField.NET_PNL:
            order_sql = (
                f"CAST(COALESCE(json_extract(summary_json, '$.net_pnl'), '0') AS REAL) "
                f"{direction}, updated_at_utc DESC"
            )
        else:
            order_sql = (
                f"COALESCE(last_opened_at_utc, updated_at_utc) {direction}, "
                "created_at_utc DESC"
            )

        with self._conn_mgr.connect() as conn:
            count_row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM sessions {where_sql};",
                params,
            ).fetchone()
            total = int(count_row["cnt"]) if count_row else 0
            rows = conn.execute(
                f"SELECT * FROM sessions {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?;",
                [*params, max(1, min(limit, 500)), max(0, offset)],
            ).fetchall()
            stat_rows = conn.execute(
                "SELECT * FROM sessions WHERE status != ? ORDER BY updated_at_utc DESC;",
                (SessionStatus.ARCHIVED.value,),
            ).fetchall()
        return (
            [self._row_to_session(r) for r in rows],
            total,
            [self._row_to_session(r) for r in stat_rows],
        )

    def list_distinct_strategies(self) -> list[str]:
        """Return distinct non-empty strategy names ordered alphabetically for UI autocomplete."""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT DISTINCT strategy_name FROM sessions ORDER BY LOWER(strategy_name) ASC;"
            ).fetchall()
        return [str(r["strategy_name"]) for r in rows if str(r["strategy_name"]).strip()]

    def update_metadata(
        self,
        session_id: str,
        *,
        name: str | None = None,
        strategy_name: str | None = None,
        notes: str | None = None,
        tags: list[str] | None = None,
        timeframe_last_used: Timeframe | None = None,
    ) -> SessionRecord:
        """Update editable session metadata (never account/cost settings)."""
        existing = self.get_session_or_raise(session_id)
        now = format_iso_utc(utc_now())
        new_name = name.strip() if name is not None else existing.name
        new_strategy = (
            strategy_name.strip() if strategy_name is not None else existing.strategy_name
        )
        new_notes = notes if notes is not None else existing.notes
        new_tags = tags if tags is not None else existing.tags
        new_tf = timeframe_last_used or existing.timeframe_last_used
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                UPDATE sessions
                SET name = ?, strategy_name = ?, notes = ?, tags_json = ?,
                    timeframe_last_used = ?, updated_at_utc = ?
                WHERE id = ?;
                """,
                (
                    new_name,
                    new_strategy,
                    new_notes,
                    json.dumps(new_tags),
                    new_tf.value,
                    now,
                    session_id,
                ),
            )
        return self.get_session_or_raise(session_id)

    def update_chart_appearance(self, session_id: str, appearance: dict[str, Any]) -> None:
        """Persist session chart appearance (scale, colors, legend, template attribution)."""
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                UPDATE sessions
                SET chart_appearance_json = ?, updated_at_utc = ?
                WHERE id = ?;
                """,
                (json.dumps(appearance, separators=(",", ":")), now, session_id),
            )

    def update_lifecycle(
        self,
        session_id: str,
        *,
        status: SessionStatus,
        pre_archive_status: SessionStatus | None = None,
        clear_pre_archive: bool = False,
        last_opened_at_utc: bool = False,
        ended_at_utc: bool = False,
        end_reason: SessionEndReason | None = None,
        timeframe_last_used: Timeframe | None = None,
        summary: SessionSummary | None = None,
    ) -> SessionRecord:
        """Atomically update lifecycle columns (`status`, timestamps, `end_reason`, `summary`)."""
        now_dt = utc_now()
        now_str = format_iso_utc(now_dt)
        sets = ["status = ?", "updated_at_utc = ?"]
        params: list[Any] = [status.value, now_str]

        if clear_pre_archive:
            sets.append("pre_archive_status = NULL")
        elif pre_archive_status is not None:
            sets.append("pre_archive_status = ?")
            params.append(pre_archive_status.value)

        if last_opened_at_utc:
            sets.append("last_opened_at_utc = ?")
            params.append(now_str)
        if ended_at_utc:
            sets.append("ended_at_utc = ?")
            params.append(now_str)
        if end_reason is not None:
            sets.append("end_reason = ?")
            params.append(end_reason.value)
        if timeframe_last_used is not None:
            sets.append("timeframe_last_used = ?")
            params.append(timeframe_last_used.value)
        if summary is not None:
            sets.append("summary_json = ?")
            params.append(summary.model_dump_json())

        params.append(session_id)
        with self._conn_mgr.transaction() as conn:
            cursor = conn.execute(
                f"UPDATE sessions SET {', '.join(sets)} WHERE id = ?;",
                params,
            )
            if cursor.rowcount == 0:
                raise NotFoundError(
                    f"Session {session_id!r} not found.",
                    details={"session_id": session_id},
                )
        return self.get_session_or_raise(session_id)

    def delete_session(self, session_id: str) -> bool:
        """Delete session SQLite rows (cascading state/trades/equity) and remove blob folder."""
        with self._conn_mgr.transaction() as conn:
            cursor = conn.execute("DELETE FROM sessions WHERE id = ?;", (session_id,))
            deleted = cursor.rowcount > 0
        session_dir = self._sessions_dir / session_id
        if session_dir.exists():
            shutil.rmtree(session_dir, ignore_errors=True)
        return deleted

    # ------------------------------------------------------------------
    # Atomic Session State, Backup Failover, Trades & Equity Persistence
    # ------------------------------------------------------------------
    def _session_dir(self, session_id: str) -> Path:
        path = self._sessions_dir / session_id
        path.mkdir(parents=True, exist_ok=True)
        return path

    @staticmethod
    def _atomic_write_bytes(target_path: Path, data: bytes) -> None:
        target_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target_path.with_name(f".{target_path.name}.{os.getpid()}.tmp")
        try:
            with open(tmp_path, "wb") as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_path, target_path)
        except Exception:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            raise

    def save_state(
        self,
        *,
        session_id: str,
        replay_state: dict[str, Any],
        runtime_state: dict[str, Any],
        chart_state: dict[str, Any],
        summary: SessionSummary,
        trades: list[SessionTradeRecord],
        equity_points: list[SessionEquityPoint],
        timeframe_last_used: Timeframe | None = None,
        status_override: SessionStatus | None = None,
        end_reason_override: SessionEndReason | None = None,
        ended_at_utc: bool = False,
    ) -> SessionStateBundle:
        """Atomically persist `session_state`, `session_trades`, `session_equity`, and summary.

        For payloads >= `blob_threshold_bytes`, writes versioned compressed `.json.gz` via
        temp-file + fsync + replace before committing SQLite pointers, preserving the prior
        committed generation as verified backup so mid-write crashes or corrupt primaries
        always fail over cleanly.
        """
        replay_json = json.dumps(replay_state, separators=(",", ":"))
        runtime_json = json.dumps(runtime_state, separators=(",", ":"))
        chart_json = json.dumps(chart_state, separators=(",", ":"))
        now_dt = utc_now()
        now_str = format_iso_utc(now_dt)

        with self._conn_mgr.connect() as conn:
            sess_row = conn.execute(
                "SELECT id FROM sessions WHERE id = ?;", (session_id,)
            ).fetchone()
            if sess_row is None:
                raise NotFoundError(
                    f"Session {session_id!r} not found.",
                    details={"session_id": session_id},
                )
            prev_state_row = conn.execute(
                """
                SELECT state_version, blob_path, blob_sha256
                FROM session_state
                WHERE session_id = ?;
                """,
                (session_id,),
            ).fetchone()

        next_version = (int(prev_state_row["state_version"]) + 1) if prev_state_row else 1
        prev_blob_path = (
            str(prev_state_row["blob_path"])
            if (prev_state_row and prev_state_row["blob_path"])
            else None
        )
        prev_blob_sha = (
            str(prev_state_row["blob_sha256"])
            if (prev_state_row and prev_state_row["blob_sha256"])
            else None
        )

        combined_size = len(replay_json) + len(runtime_json) + len(chart_json)
        use_blob = combined_size >= self._blob_threshold_bytes

        storage_mode = "inline"
        stored_replay = replay_json
        stored_runtime = runtime_json
        stored_chart = chart_json
        new_blob_rel: str | None = None
        new_blob_sha: str | None = None
        backup_blob_rel: str | None = prev_blob_path
        backup_blob_sha: str | None = prev_blob_sha

        sess_dir = self._session_dir(session_id)
        if use_blob:
            bundle_bytes = json.dumps(
                {
                    "replay_state": replay_state,
                    "runtime_state": runtime_state,
                    "chart_state": chart_state,
                },
                separators=(",", ":"),
            ).encode("utf-8")
            compressed = gzip.compress(bundle_bytes, compresslevel=6)
            new_blob_sha = _sha256_hex(compressed)
            rel_name = f"state_v{next_version}.json.gz"
            self._atomic_write_bytes(sess_dir / rel_name, compressed)
            new_blob_rel = rel_name
            storage_mode = "compressed_blob"
            stored_replay = "{}"
            stored_runtime = "{}"
            stored_chart = "{}"
            # Keep verified backup when transitioning inline -> compressed blob
            if backup_blob_rel is None and prev_state_row is not None:
                prev_raw = self.load_state(session_id)
                if prev_raw is not None:
                    prev_bytes = json.dumps(
                        {
                            "replay_state": prev_raw.replay_state,
                            "runtime_state": prev_raw.runtime_state,
                            "chart_state": prev_raw.chart_state,
                        },
                        separators=(",", ":"),
                    ).encode("utf-8")
                    prev_gz = gzip.compress(prev_bytes, compresslevel=6)
                    backup_blob_rel = f"state_v{prev_raw.state_version}.json.gz"
                    backup_blob_sha = _sha256_hex(prev_gz)
                    self._atomic_write_bytes(sess_dir / backup_blob_rel, prev_gz)

        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO session_state (
                    session_id, replay_state_json, runtime_state_json, chart_state_json,
                    storage_mode, blob_path, blob_sha256, backup_blob_path, backup_sha256,
                    saved_at_utc, state_version
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    replay_state_json = excluded.replay_state_json,
                    runtime_state_json = excluded.runtime_state_json,
                    chart_state_json = excluded.chart_state_json,
                    storage_mode = excluded.storage_mode,
                    blob_path = excluded.blob_path,
                    blob_sha256 = excluded.blob_sha256,
                    backup_blob_path = excluded.backup_blob_path,
                    backup_sha256 = excluded.backup_sha256,
                    saved_at_utc = excluded.saved_at_utc,
                    state_version = excluded.state_version;
                """,
                (
                    session_id,
                    stored_replay,
                    stored_runtime,
                    stored_chart,
                    storage_mode,
                    new_blob_rel,
                    new_blob_sha,
                    backup_blob_rel,
                    backup_blob_sha,
                    now_str,
                    next_version,
                ),
            )

            conn.execute("DELETE FROM session_trades WHERE session_id = ?;", (session_id,))
            if trades:
                conn.executemany(
                    """
                    INSERT INTO session_trades (
                        id, session_id, position_id, symbol, side, volume,
                        open_time_utc, close_time_utc, open_price, close_price,
                        gross_pnl, commission, swap, net_pnl, close_reason,
                        r_multiple, mae_money, mfe_money,
                        spread_cost, slippage_cost, ambiguous
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                    """,
                    [
                        (
                            t.id,
                            session_id,
                            t.position_id,
                            t.symbol,
                            t.side,
                            t.volume,
                            format_iso_utc(t.open_time_utc),
                            format_iso_utc(t.close_time_utc),
                            t.open_price,
                            t.close_price,
                            t.gross_pnl,
                            t.commission,
                            t.swap,
                            t.net_pnl,
                            t.close_reason,
                            t.r_multiple,
                            t.mae_money,
                            t.mfe_money,
                            t.spread_cost,
                            t.slippage_cost,
                            1 if t.ambiguous else 0,
                        )
                        for t in trades
                    ],
                )

            conn.execute("DELETE FROM session_equity WHERE session_id = ?;", (session_id,))
            if equity_points:
                conn.executemany(
                    """
                    INSERT INTO session_equity (
                        session_id, point_index, time_utc, balance, equity
                    )
                    VALUES (?, ?, ?, ?, ?);
                    """,
                    [
                        (
                            session_id,
                            idx,
                            format_iso_utc(pt.time_utc),
                            pt.balance,
                            pt.equity,
                        )
                        for idx, pt in enumerate(equity_points)
                    ],
                )

            sess_updates = ["summary_json = ?", "updated_at_utc = ?"]
            sess_params: list[Any] = [summary.model_dump_json(), now_str]
            if timeframe_last_used is not None:
                sess_updates.append("timeframe_last_used = ?")
                sess_params.append(timeframe_last_used.value)
            if status_override is not None:
                sess_updates.append("status = ?")
                sess_params.append(status_override.value)
            if end_reason_override is not None:
                sess_updates.append("end_reason = ?")
                sess_params.append(end_reason_override.value)
            if ended_at_utc:
                sess_updates.append("ended_at_utc = ?")
                sess_params.append(now_str)
            sess_params.append(session_id)
            conn.execute(
                f"UPDATE sessions SET {', '.join(sess_updates)} WHERE id = ?;",
                sess_params,
            )

        # Prune stale older blob generations only after SQLite committed cleanly
        if sess_dir.exists():
            keep_names = {n for n in (new_blob_rel, backup_blob_rel) if n}
            for child in sess_dir.iterdir():
                if child.name.endswith(".tmp") or (
                    child.name.startswith("state_v") and child.name not in keep_names
                ):
                    child.unlink(missing_ok=True)

        return SessionStateBundle(
            session_id=session_id,
            replay_state=replay_state,
            runtime_state=runtime_state,
            chart_state=chart_state,
            saved_at_utc=now_dt,
            state_version=next_version,
            storage_mode=storage_mode,
        )

    def _read_verified_blob(
        self, session_id: str, rel_path: str, expected_sha: str | None
    ) -> dict[str, Any]:
        file_path = self._sessions_dir / session_id / rel_path
        if not file_path.exists():
            raise StorageError(f"Session blob missing: {rel_path}")
        raw = file_path.read_bytes()
        if expected_sha and _sha256_hex(raw) != expected_sha:
            raise StorageError(f"Checksum mismatch for session blob: {rel_path}")
        decompressed = gzip.decompress(raw)
        parsed = json.loads(decompressed.decode("utf-8"))
        if not isinstance(parsed, dict):
            raise StorageError(f"Invalid JSON structure in session blob: {rel_path}")
        return parsed

    def load_state(self, session_id: str) -> SessionStateBundle | None:
        """Load persisted `session_state` with SHA-256 verification and backup failover."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM session_state WHERE session_id = ?;",
                (session_id,),
            ).fetchone()
        if row is None:
            return None

        storage_mode = str(row["storage_mode"] or "inline")
        saved_at = parse_iso_utc(str(row["saved_at_utc"]))
        version = int(row["state_version"])

        if storage_mode == "compressed_blob":
            blob_path = str(row["blob_path"] or "")
            blob_sha = str(row["blob_sha256"]) if row["blob_sha256"] else None
            backup_path = str(row["backup_blob_path"]) if row["backup_blob_path"] else None
            backup_sha = str(row["backup_sha256"]) if row["backup_sha256"] else None
            try:
                parsed = self._read_verified_blob(session_id, blob_path, blob_sha)
                return SessionStateBundle(
                    session_id=session_id,
                    replay_state=dict(parsed["replay_state"]),
                    runtime_state=dict(parsed["runtime_state"]),
                    chart_state=dict(parsed["chart_state"]),
                    saved_at_utc=saved_at,
                    state_version=version,
                    storage_mode=storage_mode,
                    recovered_from_backup=False,
                )
            except Exception as primary_exc:
                logger.warning(
                    "Primary blob corrupt or missing for session %s (%s); trying backup.",
                    session_id,
                    primary_exc,
                )
                if backup_path:
                    try:
                        parsed_bak = self._read_verified_blob(session_id, backup_path, backup_sha)
                        return SessionStateBundle(
                            session_id=session_id,
                            replay_state=dict(parsed_bak["replay_state"]),
                            runtime_state=dict(parsed_bak["runtime_state"]),
                            chart_state=dict(parsed_bak["chart_state"]),
                            saved_at_utc=saved_at,
                            state_version=max(1, version - 1),
                            storage_mode=storage_mode,
                            recovered_from_backup=True,
                        )
                    except Exception as bak_exc:
                        raise StorageError(
                            f"Primary and backup blobs failed verification for "
                            f"{session_id}: {bak_exc}",
                            details={"session_id": session_id},
                        ) from bak_exc
                raise StorageError(
                    f"Corrupt primary session state for {session_id} with no backup: "
                    f"{primary_exc}",
                    details={"session_id": session_id},
                ) from primary_exc

        return SessionStateBundle(
            session_id=session_id,
            replay_state=dict(json.loads(str(row["replay_state_json"]))),
            runtime_state=dict(json.loads(str(row["runtime_state_json"]))),
            chart_state=dict(json.loads(str(row["chart_state_json"]))),
            saved_at_utc=saved_at,
            state_version=version,
            storage_mode="inline",
            recovered_from_backup=False,
        )

    def list_trades(self, session_id: str) -> list[SessionTradeRecord]:
        """List all persisted closed trades for `session_id` ordered chronologically."""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM session_trades
                WHERE session_id = ?
                ORDER BY close_time_utc ASC, position_id ASC;
                """,
                (session_id,),
            ).fetchall()
        out: list[SessionTradeRecord] = []
        for r in rows:
            cols = set(r.keys())
            out.append(
                SessionTradeRecord(
                    id=str(r["id"]),
                    session_id=str(r["session_id"]),
                    position_id=str(r["position_id"]),
                    symbol=str(r["symbol"]),
                    side=str(r["side"]),
                    volume=str(r["volume"]),
                    open_time_utc=parse_iso_utc(str(r["open_time_utc"])),
                    close_time_utc=parse_iso_utc(str(r["close_time_utc"])),
                    open_price=str(r["open_price"]),
                    close_price=str(r["close_price"]),
                    gross_pnl=str(r["gross_pnl"]),
                    commission=str(r["commission"]),
                    swap=str(r["swap"]),
                    net_pnl=str(r["net_pnl"]),
                    close_reason=str(r["close_reason"]),
                    r_multiple=str(r["r_multiple"]) if r["r_multiple"] is not None else None,
                    mae_money=str(r["mae_money"]) if r["mae_money"] is not None else None,
                    mfe_money=str(r["mfe_money"]) if r["mfe_money"] is not None else None,
                    spread_cost=(
                        str(r["spread_cost"])
                        if "spread_cost" in cols and r["spread_cost"] is not None
                        else "0.00"
                    ),
                    slippage_cost=(
                        str(r["slippage_cost"])
                        if "slippage_cost" in cols and r["slippage_cost"] is not None
                        else "0.00"
                    ),
                    ambiguous=bool(r["ambiguous"]) if "ambiguous" in cols else False,
                )
            )
        return out

    def list_equity_points(self, session_id: str) -> list[SessionEquityPoint]:
        """List downsampled equity curve samples for `session_id`."""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                """
                SELECT time_utc, balance, equity
                FROM session_equity
                WHERE session_id = ?
                ORDER BY point_index ASC;
                """,
                (session_id,),
            ).fetchall()
        return [
            SessionEquityPoint(
                time_utc=parse_iso_utc(str(r["time_utc"])),
                balance=str(r["balance"]),
                equity=str(r["equity"]),
            )
            for r in rows
        ]

    # ------------------------------------------------------------------
    # Session Templates CRUD + Default Management
    # ------------------------------------------------------------------
    def list_templates(self) -> list[SessionTemplateRecord]:
        """Return all saved session templates ordered with default first."""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM session_templates ORDER BY is_default DESC, LOWER(name) ASC;"
            ).fetchall()
        return [self._row_to_template(r) for r in rows]

    def get_template(self, template_id: str) -> SessionTemplateRecord | None:
        """Return a template by ID, or None."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM session_templates WHERE id = ?;", (template_id,)
            ).fetchone()
        return self._row_to_template(row) if row is not None else None

    def get_template_or_raise(self, template_id: str) -> SessionTemplateRecord:
        """Return a template by ID or raise NotFoundError."""
        tpl = self.get_template(template_id)
        if tpl is None:
            raise NotFoundError(
                f"Session template {template_id!r} not found.",
                details={"template_id": template_id},
            )
        return tpl

    def create_template(
        self,
        *,
        template_id: str,
        name: str,
        config: dict[str, Any],
        is_default: bool = False,
    ) -> SessionTemplateRecord:
        """Persist a new reusable session template cleanly."""
        cleaned = name.strip()
        if not cleaned:
            raise ConflictError("Template name must not be empty.")
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            dup = conn.execute(
                "SELECT id FROM session_templates WHERE LOWER(name) = LOWER(?);",
                (cleaned,),
            ).fetchone()
            if dup is not None:
                raise ConflictError(
                    f"Template name {cleaned!r} already exists.",
                    details={"name": cleaned},
                )
            if is_default:
                conn.execute("UPDATE session_templates SET is_default = 0;")
            conn.execute(
                """
                INSERT INTO session_templates (
                    id, name, config_json, is_default, created_at_utc, updated_at_utc
                )
                VALUES (?, ?, ?, ?, ?, ?);
                """,
                (template_id, cleaned, json.dumps(config), 1 if is_default else 0, now, now),
            )
        return self.get_template_or_raise(template_id)

    def update_template(
        self,
        template_id: str,
        *,
        name: str | None = None,
        config: dict[str, Any] | None = None,
        is_default: bool | None = None,
    ) -> SessionTemplateRecord:
        """Update template fields and optional default flag atomically."""
        existing = self.get_template_or_raise(template_id)
        now = format_iso_utc(utc_now())
        new_name = name.strip() if name is not None else existing.name
        new_config = config if config is not None else existing.config
        new_default = is_default if is_default is not None else existing.is_default
        with self._conn_mgr.transaction() as conn:
            dup = conn.execute(
                "SELECT id FROM session_templates WHERE LOWER(name) = LOWER(?) AND id != ?;",
                (new_name, template_id),
            ).fetchone()
            if dup is not None:
                raise ConflictError(
                    f"Template name {new_name!r} already exists.",
                    details={"name": new_name},
                )
            if new_default:
                conn.execute("UPDATE session_templates SET is_default = 0;")
            conn.execute(
                """
                UPDATE session_templates
                SET name = ?, config_json = ?, is_default = ?, updated_at_utc = ?
                WHERE id = ?;
                """,
                (new_name, json.dumps(new_config), 1 if new_default else 0, now, template_id),
            )
        return self.get_template_or_raise(template_id)

    def delete_template(self, template_id: str) -> bool:
        """Remove a template by ID."""
        with self._conn_mgr.transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM session_templates WHERE id = ?;", (template_id,)
            )
        return cursor.rowcount > 0
