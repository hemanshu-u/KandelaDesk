"""Parquet candle cache keyed by `(symbol, timeframe, anchor, data_version)`."""

from __future__ import annotations

import logging
import os
import uuid
from pathlib import Path

import duckdb

from app.candles.alignment import ANCHOR_ALIGNED_TIMEFRAMES
from app.core.anchors import DailyCandleAnchor
from app.core.errors import BadRequestError
from app.core.timeframes import Timeframe

logger = logging.getLogger("trading_astra.candles.cache")


class CandleCache:
    """Manages versioned, anchor-keyed Parquet candle caches under `cache/candles/`."""

    def __init__(self, cache_root: Path) -> None:
        self._cache_root = cache_root
        self._cache_root.mkdir(parents=True, exist_ok=True)

    @property
    def cache_root(self) -> Path:
        """Return root `cache/candles` directory."""
        return self._cache_root

    def _safe_symbol(self, symbol: str) -> str:
        cleaned = symbol.strip().upper()
        if not cleaned or any(sep in cleaned for sep in ("/", "\\", "..")):
            raise BadRequestError(
                f"Invalid symbol for candle cache: {symbol!r}.",
                details={"symbol": symbol},
            )
        target = (self._cache_root / cleaned).resolve()
        root = self._cache_root.resolve()
        if root not in target.parents:
            raise BadRequestError("Symbol cache path escaped cache directory.")
        return cleaned

    def symbol_dir(self, symbol: str) -> Path:
        """Return resolved directory `cache/candles/<SYMBOL>`."""
        return self._cache_root / self._safe_symbol(symbol)

    def cache_path(
        self,
        symbol: str,
        timeframe: Timeframe,
        anchor: DailyCandleAnchor,
        data_version: int,
    ) -> Path:
        """Build OS-case-safe cache path for `(symbol, timeframe, anchor, data_version)`."""
        sym_dir = self.symbol_dir(symbol)
        # Use enum name (e.g. `m1` vs `mn1`) so `1m` and `1M` never collide on Windows NTFS
        tf_slug = timeframe.name.lower()
        fname = f"{tf_slug}_{anchor.cache_key}_v{data_version}.parquet"
        return sym_dir / fname

    def has_cache(
        self,
        symbol: str,
        timeframe: Timeframe,
        anchor: DailyCandleAnchor,
        data_version: int,
    ) -> bool:
        """Return True if a valid non-empty cache file exists for this exact key."""
        path = self.cache_path(symbol, timeframe, anchor, data_version)
        return path.is_file() and path.stat().st_size > 0

    def temp_write_path(self, final_path: Path) -> Path:
        """Return an atomic staging path in the same directory as `final_path`."""
        final_path.parent.mkdir(parents=True, exist_ok=True)
        return final_path.parent / f".tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}.{final_path.name}"

    @staticmethod
    def commit_temp_file(tmp_path: Path, final_path: Path) -> None:
        """Atomically promote a completed Parquet cache file into place."""
        os.replace(tmp_path, final_path)

    def invalidate_symbol(self, symbol: str) -> int:
        """Delete all cached candle Parquet files for `symbol`."""
        sym_dir = self.symbol_dir(symbol)
        if not sym_dir.exists():
            return 0
        removed = 0
        for file_path in sym_dir.glob("*.parquet"):
            try:
                file_path.unlink()
                removed += 1
            except OSError as exc:
                logger.warning("Failed to remove stale cache %s: %s", file_path, exc)
        return removed

    def invalidate_stale_versions(self, symbol: str, current_version: int) -> int:
        """Remove cached files for `symbol` whose `_v<N>` differs from `current_version`."""
        sym_dir = self.symbol_dir(symbol)
        if not sym_dir.exists():
            return 0
        expected_suffix = f"_v{current_version}.parquet"
        removed = 0
        for file_path in sym_dir.glob("*.parquet"):
            if not file_path.name.endswith(expected_suffix):
                try:
                    file_path.unlink()
                    removed += 1
                except OSError as exc:
                    logger.warning("Failed to remove old-version cache %s: %s", file_path, exc)
        return removed

    def invalidate_anchor_aligned(self, *, active_anchor: DailyCandleAnchor | None = None) -> int:
        """Remove cached Parquet files for D/W/M and anchor-aligned intraday timeframes."""
        if not self._cache_root.exists():
            return 0
        aligned_prefixes = tuple(f"{tf.name.lower()}_" for tf in ANCHOR_ALIGNED_TIMEFRAMES)
        active_token = f"_{active_anchor.cache_key}_" if active_anchor is not None else None
        removed = 0
        for file_path in self._cache_root.glob("*/*.parquet"):
            if not file_path.name.startswith(aligned_prefixes):
                continue
            if active_token is not None and active_token in file_path.name:
                continue
            try:
                file_path.unlink()
                removed += 1
            except OSError as exc:
                logger.warning("Failed to remove invalidated anchor cache %s: %s", file_path, exc)
        return removed

    @staticmethod
    def ensure_duckdb_compatible(path: Path) -> bool:
        """Quick check that a Parquet cache file is readable by DuckDB."""
        if not path.is_file():
            return False
        conn = duckdb.connect(database=":memory:")
        try:
            conn.execute("SET TimeZone = 'UTC';")
            conn.execute("SELECT COUNT(*) FROM read_parquet(?);", [path.as_posix()]).fetchone()
            return True
        except duckdb.Error:
            return False
        finally:
            conn.close()
