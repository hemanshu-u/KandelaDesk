"""DuckDB connection management and Parquet glob querying over `market/`."""

from __future__ import annotations

import glob
import shutil
import threading
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import duckdb
import pyarrow as pa

from app.core.errors import BadRequestError, StorageError
from app.core.timeframes import Timeframe, ensure_utc

PARQUET_ARROW_SCHEMA = pa.schema(
    [
        pa.field("time_utc", pa.timestamp("us", tz="UTC")),
        pa.field("open", pa.float64()),
        pa.field("high", pa.float64()),
        pa.field("low", pa.float64()),
        pa.field("close", pa.float64()),
        pa.field("volume", pa.float64()),
        pa.field("spread", pa.float64()),
        pa.field("bid_open", pa.float64()),
        pa.field("bid_high", pa.float64()),
        pa.field("bid_low", pa.float64()),
        pa.field("bid_close", pa.float64()),
        pa.field("ask_open", pa.float64()),
        pa.field("ask_high", pa.float64()),
        pa.field("ask_low", pa.float64()),
        pa.field("ask_close", pa.float64()),
        pa.field("source_id", pa.string()),
        pa.field("is_active", pa.bool_()),
    ]
)

_TIMEFRAME_BY_VALUE: dict[str, Timeframe] = {tf.value: tf for tf in Timeframe}


class DuckDBMarketStore:
    """Manages DuckDB analytical queries over resolution-aware Parquet market directories."""

    def __init__(self, market_dir: Path) -> None:
        self._market_dir = market_dir
        self._latest_close_lock = threading.Lock()
        self._latest_close_cache: OrderedDict[
            tuple[str, str, int], tuple[float, datetime] | None
        ] = OrderedDict()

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

    def _validate_symbol(self, symbol: str) -> str:
        cleaned = symbol.strip()
        if not cleaned or any(sep in cleaned for sep in ("/", "\\", "..")):
            raise BadRequestError(
                f"Invalid symbol path segment: {symbol!r}.",
                details={"symbol": symbol},
            )
        target = (self._market_dir / cleaned).resolve()
        market_root = self._market_dir.resolve()
        if market_root not in target.parents:
            raise BadRequestError(
                "Symbol path escaped market directory.",
                details={"symbol": symbol},
            )
        return cleaned

    def symbol_dir(self, symbol: str) -> Path:
        """Return the validated directory path `market/<SYMBOL>`."""
        cleaned = self._validate_symbol(symbol)
        return self._market_dir / cleaned

    def resolution_dir(self, symbol: str, resolution: Timeframe) -> Path:
        """Return the Parquet root folder for `(symbol, native_resolution)`."""
        base = self.symbol_dir(symbol)
        if resolution == Timeframe.M1:
            return base / "timeframe_base=1m"
        return base / f"resolution={resolution.value}"

    def symbol_1m_glob(self, symbol: str) -> str:
        """Build the canonical Parquet glob path for a symbol's 1m base files."""
        return self.symbol_resolution_glob(symbol, Timeframe.M1)

    def symbol_resolution_glob(self, symbol: str, resolution: Timeframe) -> str:
        """Build the Parquet glob path for `(symbol, native_resolution)`."""
        target_dir = self.resolution_dir(symbol, resolution)
        pattern = target_dir / "year=*" / "month=*" / "part-*.parquet"
        return pattern.as_posix()

    def list_symbol_resolutions(self, symbol: str) -> list[Timeframe]:
        """Return sorted native resolutions that have Parquet files on disk for `symbol`."""
        sym_dir = self.symbol_dir(symbol)
        if not sym_dir.exists():
            return []
        found: list[Timeframe] = []
        if self.resolve_glob_files(self.symbol_resolution_glob(symbol, Timeframe.M1)):
            found.append(Timeframe.M1)
        for child in sorted(sym_dir.iterdir(), key=lambda p: p.name):
            if not child.is_dir() or not child.name.startswith("resolution="):
                continue
            res_name = child.name.split("=", 1)[1]
            tf = _TIMEFRAME_BY_VALUE.get(res_name)
            if tf is not None and self.resolve_glob_files(
                self.symbol_resolution_glob(symbol, tf)
            ):
                found.append(tf)
        return found

    def symbol_all_files(self, symbol: str) -> list[str]:
        """Return every Parquet file across all native resolutions for `symbol`."""
        files: list[str] = []
        for tf in self.list_symbol_resolutions(symbol):
            files.extend(self.resolve_glob_files(self.symbol_resolution_glob(symbol, tf)))
        return sorted(set(files))

    def delete_symbol_files(self, symbol: str) -> None:
        """Delete all Parquet files stored for `symbol` inside `market_dir`."""
        cleaned = self._validate_symbol(symbol)
        sym_dir = self._market_dir / cleaned
        if sym_dir.exists():
            shutil.rmtree(sym_dir)
        with self._latest_close_lock:
            for key in [k for k in self._latest_close_cache if k[0] == cleaned]:
                self._latest_close_cache.pop(key, None)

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

    def describe_parquet_columns(self, files: list[str]) -> set[str]:
        """Return the union of column names present across the supplied Parquet files."""
        if not files:
            return set()
        with self.connect() as conn:
            rows = conn.execute(
                "DESCRIBE SELECT * FROM read_parquet(?, hive_partitioning = true, "
                "union_by_name = true);",
                [files],
            ).fetchall()
        return {str(r[0]) for r in rows}

    def query_parquet_files(
        self,
        files: list[str],
        *,
        columns: str = "*",
        where_sql: str = "",
        params: list[Any] | None = None,
        order_by: str = "",
    ) -> list[dict[str, Any]]:
        """Query an explicit list of validated Parquet files via DuckDB."""
        if not files:
            return []

        sql_parts = [
            f"SELECT {columns}",
            "FROM read_parquet(?, hive_partitioning = true, union_by_name = true)",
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
        return self.query_parquet_files(
            files,
            columns=columns,
            where_sql=where_sql,
            params=params,
            order_by=order_by,
        )

    def get_latest_close(
        self,
        symbol: str,
        native_resolution: Timeframe,
        *,
        data_version: int = 1,
    ) -> tuple[float, datetime] | None:
        """Return `(close, time_utc)` of the latest active bar, scanning only tail files."""
        cleaned = self._validate_symbol(symbol)
        cache_key = (cleaned, native_resolution.value, int(data_version))
        with self._latest_close_lock:
            if cache_key in self._latest_close_cache:
                self._latest_close_cache.move_to_end(cache_key)
                return self._latest_close_cache[cache_key]

        files = self.resolve_glob_files(self.symbol_resolution_glob(cleaned, native_resolution))
        result: tuple[float, datetime] | None = None
        if files:
            cols = self.describe_parquet_columns(files[-2:])
            where_sql = "COALESCE(is_active, TRUE) = TRUE" if "is_active" in cols else ""
            candidate_groups = [files[-2:], files] if len(files) > 2 else [files]
            for candidate in candidate_groups:
                rows = self.query_parquet_files(
                    candidate,
                    columns="time_utc, close",
                    where_sql=where_sql,
                    order_by="time_utc DESC LIMIT 1",
                )
                if (
                    rows
                    and rows[0].get("close") is not None
                    and rows[0].get("time_utc") is not None
                ):
                    raw_dt = rows[0]["time_utc"]
                    if isinstance(raw_dt, datetime):
                        result = (
                            float(rows[0]["close"]),
                            ensure_utc(raw_dt, assume_utc_if_naive=True),
                        )
                        break

        with self._latest_close_lock:
            self._latest_close_cache[cache_key] = result
            self._latest_close_cache.move_to_end(cache_key)
            while len(self._latest_close_cache) > 256:
                self._latest_close_cache.popitem(last=False)
        return result
