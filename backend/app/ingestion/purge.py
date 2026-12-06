"""Atomic, rollback-safe purge of all stored market data and cached state for one symbol."""

from __future__ import annotations

import logging
import shutil
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from app.candles.cache import CandleCache
from app.core.errors import BadRequestError
from app.core.paths import KandelaPaths
from app.db.repositories import DataCatalogRepository
from app.market.duckdb_store import DuckDBMarketStore

logger = logging.getLogger("kandeladesk.ingestion.purge")


@dataclass(frozen=True, slots=True)
class SymbolPurgeResult:
    """Audit summary of market files and SQLite records removed for one symbol."""

    symbol: str
    had_any_data: bool
    deleted_parquet_files: int
    deleted_cache_files: int
    deleted_quarantine_files: int
    removed_segments: int
    removed_sources: int
    removed_issues: int
    removed_quarantined_rows: int
    removed_seams: int
    cleared_replay_position: bool
    cleared_chart_prefs: bool
    data_version: int


def _count_files(directory: Path) -> int:
    if not directory.is_dir():
        return 0
    return sum(1 for p in directory.rglob("*") if p.is_file())


def _safe_quarantine_symbol_dir(quarantine_dir: Path, symbol: str) -> Path:
    root = quarantine_dir.resolve()
    target = (quarantine_dir / symbol).resolve()
    if root not in target.parents:
        raise BadRequestError(
            "Symbol quarantine path escaped quarantine directory.",
            details={"symbol": symbol},
        )
    return target


def purge_symbol_market_data(
    symbol: str,
    *,
    paths: KandelaPaths,
    catalog: DataCatalogRepository,
    store: DuckDBMarketStore,
    cache: CandleCache,
    pre_commit_hook: Callable[[], None] | None = None,
) -> SymbolPurgeResult:
    """Atomically remove all market data, caches, and symbol state while keeping `instruments`.

    Filesystem directories (`market/<SYMBOL>`, `cache/candles/<SYMBOL>`, `quarantine/<SYMBOL>`)
    are first moved into a staging rollback directory before executing the single SQLite
    transaction. If any failure occurs before commit completes, all moved directories are
    restored alongside SQLite rollback so storage cannot be left half-purged.
    """
    cleaned = symbol.strip().upper()
    if not cleaned:
        raise BadRequestError("Symbol must not be empty.")

    market_sym_dir = store.symbol_dir(cleaned)
    cache_sym_dir = cache.symbol_dir(cleaned)
    quarantine_sym_dir = _safe_quarantine_symbol_dir(paths.quarantine_dir, cleaned)

    parquet_count = len(store.symbol_all_files(cleaned))
    if parquet_count == 0 and market_sym_dir.exists():
        parquet_count = sum(1 for p in market_sym_dir.rglob("*.parquet") if p.is_file())
    cache_count = _count_files(cache_sym_dir)
    quarantine_count = _count_files(quarantine_sym_dir)

    has_catalog = catalog.has_symbol_state(cleaned)
    has_fs = market_sym_dir.exists() or cache_sym_dir.exists() or quarantine_sym_dir.exists()
    if not has_catalog and not has_fs:
        return SymbolPurgeResult(
            symbol=cleaned,
            had_any_data=False,
            deleted_parquet_files=0,
            deleted_cache_files=0,
            deleted_quarantine_files=0,
            removed_segments=0,
            removed_sources=0,
            removed_issues=0,
            removed_quarantined_rows=0,
            removed_seams=0,
            cleared_replay_position=False,
            cleared_chart_prefs=False,
            data_version=catalog.get_symbol_data_version(cleaned),
        )

    paths.staging_dir.mkdir(parents=True, exist_ok=True)
    rollback_dir = paths.staging_dir / f"purge-{cleaned}-{uuid.uuid4().hex[:8]}"
    rollback_dir.mkdir(parents=True, exist_ok=True)

    moved_dirs: list[tuple[Path, Path]] = []

    def _restore_moved_dirs() -> None:
        for staged, original in reversed(moved_dirs):
            if staged.exists() and not original.exists():
                original.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(staged), str(original))
        shutil.rmtree(rollback_dir, ignore_errors=True)

    try:
        for label, src_dir in (
            ("market", market_sym_dir),
            ("cache", cache_sym_dir),
            ("quarantine", quarantine_sym_dir),
        ):
            if src_dir.exists():
                dst = rollback_dir / label
                shutil.move(str(src_dir), str(dst))
                moved_dirs.append((dst, src_dir))

        db_counts = catalog.purge_symbol_records(
            cleaned,
            pre_commit_hook=pre_commit_hook,
        )
    except Exception:
        logger.exception("Purge failed for %s; restoring filesystem state.", cleaned)
        _restore_moved_dirs()
        raise

    shutil.rmtree(rollback_dir, ignore_errors=True)
    return SymbolPurgeResult(
        symbol=cleaned,
        had_any_data=True,
        deleted_parquet_files=parquet_count,
        deleted_cache_files=cache_count,
        deleted_quarantine_files=quarantine_count,
        removed_segments=int(db_counts["removed_segments"]),
        removed_sources=int(db_counts["removed_sources"]),
        removed_issues=int(db_counts["removed_issues"]),
        removed_quarantined_rows=int(db_counts["removed_quarantined_rows"]),
        removed_seams=int(db_counts["removed_seams"]),
        cleared_replay_position=bool(db_counts["cleared_replay_position"]),
        cleared_chart_prefs=bool(db_counts["cleared_chart_prefs"]),
        data_version=int(db_counts["data_version"]),
    )
