"""DuckDB connection management and Parquet glob querying over `market/`."""

from __future__ import annotations

import glob
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import duckdb

from app.core.errors import BadRequestError, StorageError


class DuckDBMarketStore:
    """Manages DuckDB analytical queries over Parquet market data directories."""

    def __init__(self, market_dir: Path) -> None:
        self._market_dir = market_dir

    @property
    def market_dir(self) -> Path:
        """Return the root `market/` directory."""
        return self._market_dir

    @contextmanager
    def connect(self) -> Iterator[duckdb.DuckDBPyConnection]:
        """Yield an in-memory DuckDB connection configured for UTC queries."""
        conn: duckdb.DuckDBPyConnection | None = None
        try:
            conn = duckdb.connect(database=":memory:")
            conn.execute("SET TimeZone = 'UTC';")
            yield conn
        except duckdb.Error as exc:
            raise StorageError(
                f"DuckDB error: {exc}",
                details={"market_dir": str(self._market_dir)},
            ) from exc
        finally:
            if conn is not None:
                conn.close()

    def health_check(self) -> bool:
        """Return True if DuckDB initializes and executes a trivial UTC query."""
        try:
            with self.connect() as conn:
                row = conn.execute("SELECT 1;").fetchone()
                return bool(row and row[0] == 1)
        except Exception:
            return False

    def symbol_1m_glob(self, symbol: str) -> str:
        """Build the canonical Parquet glob path for a symbol's 1m base files."""
        cleaned = symbol.strip()
        if not cleaned or any(sep in cleaned for sep in ("/", "\\", "..")):
            raise BadRequestError(
                f"Invalid symbol path segment: {symbol!r}.",
                details={"symbol": symbol},
            )
        target_dir = (self._market_dir / cleaned / "timeframe_base=1m").resolve()
        market_root = self._market_dir.resolve()
        if market_root not in target_dir.parents:
            raise BadRequestError(
                "Symbol path escaped market directory.",
                details={"symbol": symbol},
            )
        pattern = target_dir / "year=*" / "month=*" / "part-*.parquet"
        return pattern.as_posix()

    def resolve_glob_files(self, relative_or_absolute_glob: str) -> list[str]:
        """Expand a Parquet glob inside `market_dir` safely, returning sorted POSIX paths."""
        candidate = Path(relative_or_absolute_glob)
        full_pattern = (
            candidate if candidate.is_absolute() else (self._market_dir / candidate)
        )
        matched = sorted(
            Path(p).resolve() for p in glob.glob(str(full_pattern), recursive=True)
        )
        market_root = self._market_dir.resolve()
        safe_files: list[str] = []
        for path in matched:
            if not path.is_file():
                continue
            if market_root not in path.parents:
                raise BadRequestError(
                    "Parquet glob matched file outside market directory.",
                    details={"glob": relative_or_absolute_glob},
                )
            safe_files.append(path.as_posix())
        return safe_files

    def query_parquet_glob(
        self,
        glob_pattern: str,
        *,
        columns: str = "*",
        where_sql: str = "",
        params: list[Any] | None = None,
        order_by: str = "",
    ) -> list[dict[str, Any]]:
        """Query Parquet files matching `glob_pattern` inside `market_dir`.

        Returns an empty list cleanly when no Parquet files match the glob.
        """
        files = self.resolve_glob_files(glob_pattern)
        if not files:
            return []

        sql_parts = [
            f"SELECT {columns}",
            "FROM read_parquet(?, hive_partitioning = true)",
        ]
        bind_params: list[Any] = [files]
        if where_sql:
            sql_parts.append(f"WHERE {where_sql}")
            if params:
                bind_params.extend(params)
        if order_by:
            sql_parts.append(f"ORDER BY {order_by}")
        sql = " ".join(sql_parts)

        with self.connect() as conn:
            cursor = conn.execute(sql, bind_params)
            col_names = [desc[0] for desc in (cursor.description or [])]
            rows = cursor.fetchall()
        return [dict(zip(col_names, row, strict=True)) for row in rows]
