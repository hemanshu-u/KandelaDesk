"""SQLite connection manager enforcing WAL mode, foreign keys, and safe transactions."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from app.core.errors import StorageError


class SQLiteConnectionManager:
    """Manages connections to the Trading Astra application SQLite database."""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._wal_lock = threading.Lock()
        self._wal_initialized = False

    @property
    def db_path(self) -> Path:
        """Return the configured SQLite database file path."""
        return self._db_path

    def _open_connection(self) -> sqlite3.Connection:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(
            self._db_path,
            timeout=5.0,
            isolation_level=None,  # Explicit transaction control
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        if not self._wal_initialized:
            with self._wal_lock:
                if not self._wal_initialized:
                    conn.execute("PRAGMA journal_mode = WAL;")
                    self._wal_initialized = True
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        return conn

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """Yield a configured SQLite connection and close it on exit."""
        conn: sqlite3.Connection | None = None
        try:
            conn = self._open_connection()
            yield conn
        except sqlite3.Error as exc:
            raise StorageError(
                f"SQLite error: {exc}",
                details={"db_path": str(self._db_path)},
            ) from exc
        finally:
            if conn is not None:
                conn.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """Yield a connection wrapped in an atomic `BEGIN ... COMMIT/ROLLBACK` block."""
        with self.connect() as conn:
            conn.execute("BEGIN;")
            try:
                yield conn
            except Exception:
                conn.execute("ROLLBACK;")
                raise
            else:
                conn.execute("COMMIT;")

    def health_check(self) -> tuple[bool, int]:
        """Return `(is_healthy, schema_version)` for `/health` diagnostics."""
        try:
            with self.connect() as conn:
                conn.execute("SELECT 1;").fetchone()
                fk_row = conn.execute("PRAGMA foreign_keys;").fetchone()
                jm_row = conn.execute("PRAGMA journal_mode;").fetchone()
                if not fk_row or int(fk_row[0]) != 1:
                    return False, 0
                if not jm_row or str(jm_row[0]).lower() != "wal":
                    return False, 0

                table_exists = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta';"
                ).fetchone()
                if not table_exists:
                    return True, 0
                row = conn.execute(
                    "SELECT value FROM app_meta WHERE key = 'schema_version';"
                ).fetchone()
                version = int(row["value"]) if row else 0
                return True, version
        except Exception:
            return False, 0
