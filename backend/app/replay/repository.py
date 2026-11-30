"""SQLite persistence for remembering each symbol's last replay position."""

from __future__ import annotations

import sqlite3

from app.core.timeframes import Timeframe, format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.replay.contracts import SpeedMode, StepUnit
from app.replay.models import ReplayLastPosition


class ReplayPositionRepository:
    """Reads and writes per-symbol last replay cursors in SQLite."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    @staticmethod
    def _row_to_position(row: sqlite3.Row) -> ReplayLastPosition:
        return ReplayLastPosition(
            symbol=str(row["symbol"]),
            cursor_utc=parse_iso_utc(str(row["cursor_utc"])),
            replay_time_utc=parse_iso_utc(str(row["replay_time_utc"])),
            viewed_timeframe=Timeframe(str(row["viewed_timeframe"])),
            native_resolution=Timeframe(str(row["native_resolution"])),
            speed=float(row["speed"]),
            speed_mode=SpeedMode(str(row["speed_mode"])),
            step_unit=StepUnit(str(row["step_unit"])),
            data_version=int(row["data_version"]),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    def get(self, symbol: str) -> ReplayLastPosition | None:
        """Return the last saved replay position for `symbol`, if one exists."""
        normalized = symbol.strip().upper()
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                """
                SELECT symbol, cursor_utc, replay_time_utc, viewed_timeframe,
                       native_resolution, speed, speed_mode, step_unit,
                       data_version, updated_at_utc
                FROM replay_last_positions
                WHERE symbol = ?;
                """,
                (normalized,),
            ).fetchone()
        if row is None:
            return None
        return self._row_to_position(row)

    def upsert(self, position: ReplayLastPosition) -> ReplayLastPosition:
        """Insert or update the last saved replay position for `position.symbol`."""
        now_utc = utc_now()
        stored = position.model_copy(
            update={
                "symbol": position.symbol.strip().upper(),
                "updated_at_utc": now_utc,
            }
        )
        with self._conn_mgr.transaction() as conn:
            conn.execute(
                """
                INSERT INTO replay_last_positions (
                    symbol, cursor_utc, replay_time_utc, viewed_timeframe,
                    native_resolution, speed, speed_mode, step_unit,
                    data_version, updated_at_utc
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    cursor_utc = excluded.cursor_utc,
                    replay_time_utc = excluded.replay_time_utc,
                    viewed_timeframe = excluded.viewed_timeframe,
                    native_resolution = excluded.native_resolution,
                    speed = excluded.speed,
                    speed_mode = excluded.speed_mode,
                    step_unit = excluded.step_unit,
                    data_version = excluded.data_version,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (
                    stored.symbol,
                    format_iso_utc(stored.cursor_utc),
                    format_iso_utc(stored.replay_time_utc),
                    stored.viewed_timeframe.value,
                    stored.native_resolution.value,
                    stored.speed,
                    stored.speed_mode.value,
                    stored.step_unit.value,
                    stored.data_version,
                    format_iso_utc(stored.updated_at_utc),
                ),
            )
        return stored

    def delete(self, symbol: str) -> bool:
        """Delete the stored replay position for `symbol`, returning True if removed."""
        normalized = symbol.strip().upper()
        with self._conn_mgr.transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM replay_last_positions WHERE symbol = ?;",
                (normalized,),
            )
        return cursor.rowcount > 0
