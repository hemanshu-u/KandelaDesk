"""DuckDB connection management and Parquet glob querying over `market/`."""

from __future__ import annotations

import glob
import os
import shutil
import threading
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pyarrow as pa

from app.core.errors import BadRequestError, StorageError
from app.core.timeframes import Timeframe, ensure_utc

if TYPE_CHECKING:
    import duckdb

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
        self._market_root_abs = os.path.abspath(str(market_dir))
        self._conn_lock = threading.Lock()
        self._thread_conns: dict[int, duckdb.DuckDBPyConnection] = {}
        self._schema_lock = threading.Lock()
        self._schema_cache: OrderedDict[
            tuple[str, int, int], tuple[str, ...]
        ] = OrderedDict()
        self._partition_layout_lock = threading.Lock()
        self._partition_layout_cache: OrderedDict[str, tuple[int, bool]] = OrderedDict()
        self._latest_close_lock = threading.Lock()
        self._latest_close_cache: OrderedDict[
            tuple[str, str, int], tuple[float, datetime] | None
        ] = OrderedDict()
        self._health_verified = False

    @property
    def market_dir(self) -> Path:
        """Return the root `market/` directory."""
        return self._market_dir

    def close_all(self) -> None:
        """Close all thread-local in-memory DuckDB connections held by this store."""
        self._health_verified = False
        with self._conn_lock:
            conns = list(self._thread_conns.values())
            self._thread_conns.clear()
        for conn in conns:
            with suppress(Exception):
                conn.close()

    def clear_metadata_caches(self) -> None:
        """Clear in-memory Parquet schema, partition layout, and latest-close caches."""
        with self._schema_lock:
            self._schema_cache.clear()
        with self._partition_layout_lock:
            self._partition_layout_cache.clear()
        with self._latest_close_lock:
            self._latest_close_cache.clear()

    @contextmanager
    def connect(self) -> Iterator[duckdb.DuckDBPyConnection]:
        """Yield a UTC-configured child cursor over the thread's pooled DuckDB connection."""
        import duckdb

        tid = threading.get_ident()
        with self._conn_lock:
            base_conn = self._thread_conns.get(tid)
        if base_conn is None:
            try:
                base_conn = duckdb.connect(database=":memory:")
                base_conn.execute("SET TimeZone = 'UTC';")
                with self._conn_lock:
                    self._thread_conns[tid] = base_conn
            except duckdb.Error as exc:
                if base_conn is not None:
                    with suppress(Exception):
                        base_conn.close()
                raise StorageError(
                    f"DuckDB error: {exc}",
                    details={"market_dir": str(self._market_dir)},
                ) from exc

        cursor: duckdb.DuckDBPyConnection | None = None
        try:
            # Child cursors isolate unfinished fetchone()/relation streams and temp state per call.
            cursor = base_conn.cursor()
            cursor.execute("SET TimeZone = 'UTC';")
            yield cursor
        except duckdb.Error as exc:
            with self._conn_lock:
                self._thread_conns.pop(tid, None)
            if cursor is not None:
                with suppress(Exception):
                    cursor.close()
                cursor = None
            with suppress(Exception):
                base_conn.close()
            raise StorageError(
                f"DuckDB error: {exc}",
                details={"market_dir": str(self._market_dir)},
            ) from exc
        finally:
            if cursor is not None:
                with suppress(Exception):
                    cursor.close()

    def health_check(self) -> bool:
        """Return True if DuckDB initializes and executes a trivial UTC query."""
        if self._health_verified and self._market_dir.exists():
            return True
        try:
            with self.connect() as conn:
                rows = conn.execute("SELECT 1;").fetchall()
                ok = bool(rows and rows[0][0] == 1)
                if ok:
                    self._health_verified = True
                return ok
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
        self.close_all()
        sym_dir = self._market_dir / cleaned
        if sym_dir.exists():
            shutil.rmtree(sym_dir)
        with self._latest_close_lock:
            for key in [k for k in self._latest_close_cache if k[0] == cleaned]:
                self._latest_close_cache.pop(key, None)
        with self._partition_layout_lock:
            self._partition_layout_cache.clear()
        with self._schema_lock:
            self._schema_cache.clear()

    def _validate_safe_paths(self, matched_paths: list[str], source_label: str) -> list[str]:
        market_root = self._market_root_abs
        resolved_root: Path | None = None
        safe_files: list[str] = []
        for raw in matched_paths:
            abs_path = os.path.abspath(raw)
            try:
                common = os.path.commonpath([market_root, abs_path])
            except ValueError as exc:
                raise BadRequestError(
                    "Parquet glob matched file outside market directory.",
                    details={"glob": source_label},
                ) from exc
            if common != market_root:
                raise BadRequestError(
                    "Parquet glob matched file outside market directory.",
                    details={"glob": source_label},
                )
            p = Path(abs_path)
            if p.is_symlink():
                if resolved_root is None:
                    resolved_root = self._market_dir.resolve()
                real = p.resolve()
                if resolved_root not in real.parents or not real.is_file():
                    raise BadRequestError(
                        "Parquet glob matched file outside market directory.",
                        details={"glob": source_label},
                    )
                safe_files.append(real.as_posix())
            else:
                safe_files.append(p.as_posix())
        return safe_files

    def _has_only_ym_partitions(self, res_dir: Path) -> bool:
        if not res_dir.is_dir():
            return False
        try:
            dir_mtime_ns = res_dir.stat().st_mtime_ns
        except OSError:
            return False
        cache_key = str(res_dir)
        with self._partition_layout_lock:
            cached = self._partition_layout_cache.get(cache_key)
            if cached is not None and cached[0] == dir_mtime_ns:
                self._partition_layout_cache.move_to_end(cache_key)
                return cached[1]
        only_ym = True
        try:
            with os.scandir(res_dir) as it:
                for entry in it:
                    if not entry.is_dir() or not entry.name.startswith("year="):
                        only_ym = False
                        break
        except OSError:
            only_ym = False
        with self._partition_layout_lock:
            self._partition_layout_cache[cache_key] = (dir_mtime_ns, only_ym)
            while len(self._partition_layout_cache) > 128:
                self._partition_layout_cache.popitem(last=False)
        return only_ym

    def resolve_window_files(
        self,
        symbol: str,
        resolution: Timeframe,
        start_utc: datetime | None = None,
        end_utc: datetime | None = None,
    ) -> list[str]:
        """Resolve only `year=YYYY/month=MM` Parquet files overlapping `[start_utc, end_utc]`."""
        if start_utc is None or end_utc is None:
            return self.resolve_glob_files(self.symbol_resolution_glob(symbol, resolution))
        start = ensure_utc(start_utc, assume_utc_if_naive=False)
        end = ensure_utc(end_utc, assume_utc_if_naive=False)
        if end < start:
            return []
        res_dir = self.resolution_dir(symbol, resolution)
        if not res_dir.exists() or not self._has_only_ym_partitions(res_dir):
            return self.resolve_glob_files(self.symbol_resolution_glob(symbol, resolution))

        months_span = (end.year - start.year) * 12 + (end.month - start.month) + 1
        if months_span > 24:
            return self.resolve_glob_files(self.symbol_resolution_glob(symbol, resolution))

        raw_matches: list[str] = []
        y, m = start.year, start.month
        for _ in range(months_span):
            m_dir = res_dir / f"year={y:04d}" / f"month={m:02d}"
            if m_dir.is_dir():
                try:
                    with os.scandir(m_dir) as it:
                        for entry in it:
                            if (
                                entry.name.startswith("part-")
                                and entry.name.endswith(".parquet")
                                and entry.is_file()
                            ):
                                raw_matches.append(entry.path)
                except OSError:
                    pass
            m += 1
            if m > 12:
                y += 1
                m = 1
        raw_matches.sort()
        return self._validate_safe_paths(
            raw_matches,
            self.symbol_resolution_glob(symbol, resolution),
        )

    def resolve_glob_files(self, relative_or_absolute_glob: str) -> list[str]:
        """Expand a Parquet glob inside `market_dir` safely, returning sorted POSIX paths."""
        candidate = Path(relative_or_absolute_glob)
        full_pattern = (
            candidate if candidate.is_absolute() else (self._market_dir / candidate)
        )
        matched = sorted(glob.glob(str(full_pattern), recursive=True))
        file_paths = [p for p in matched if os.path.isfile(p)]
        return self._validate_safe_paths(file_paths, relative_or_absolute_glob)

    def describe_parquet_columns(self, files: list[str]) -> set[str]:
        """Return union of column names using stat-validated PyArrow schema footers."""
        if not files:
            return set()
        import pyarrow.parquet as pq

        union_cols: set[str] = set()
        uncached_files: list[str] = []
        for path in files:
            try:
                st = os.stat(path)
                s_key = (path, st.st_mtime_ns, st.st_size)
            except OSError:
                uncached_files.append(path)
                continue
            with self._schema_lock:
                cached = self._schema_cache.get(s_key)
                if cached is not None:
                    self._schema_cache.move_to_end(s_key)
                    union_cols.update(cached)
                    continue
            try:
                names = tuple(pq.read_schema(path).names)
            except Exception:
                uncached_files.append(path)
                continue
            union_cols.update(names)
            with self._schema_lock:
                self._schema_cache[s_key] = names
                self._schema_cache.move_to_end(s_key)
                while len(self._schema_cache) > 512:
                    self._schema_cache.popitem(last=False)

        if uncached_files:
            with self.connect() as conn:
                rows = conn.execute(
                    "DESCRIBE SELECT * FROM read_parquet(?, hive_partitioning = true, "
                    "union_by_name = true);",
                    [uncached_files],
                ).fetchall()
            union_cols.update(str(r[0]) for r in rows)
        return union_cols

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
