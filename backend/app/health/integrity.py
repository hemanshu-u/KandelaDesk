"""Fast startup integrity verification and safe non-destructive repair operations."""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import json
import logging
import threading
import time
from pathlib import Path
from typing import Any

import pyarrow.parquet as pq

from app.candles.cache import CandleCache
from app.core.paths import KandelaPaths
from app.core.timeframes import Timeframe, format_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.db.repositories import DataCatalogRepository
from app.health.models import (
    IntegrityCheckItem,
    IntegrityIssueItem,
    IntegrityRepairAction,
    IntegrityRepairResponse,
    IntegrityReport,
    IntegrityStatus,
)
from app.market.duckdb_store import DuckDBMarketStore

logger = logging.getLogger("kandeladesk.health.integrity")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _worse_status(current: IntegrityStatus, candidate: IntegrityStatus) -> IntegrityStatus:
    order = {"ok": 0, "warning": 1, "error": 2}
    return candidate if order[candidate] > order[current] else current


class IntegrityService:
    """Runs background startup checks and safe repairs without ever deleting user data."""

    def __init__(
        self,
        paths: KandelaPaths,
        sqlite_mgr: SQLiteConnectionManager,
        duckdb_store: DuckDBMarketStore,
        candle_cache: CandleCache,
        catalog_repo: DataCatalogRepository,
    ) -> None:
        self._paths = paths
        self._sqlite_mgr = sqlite_mgr
        self._duckdb_store = duckdb_store
        self._candle_cache = candle_cache
        self._catalog_repo = catalog_repo
        self._lock = threading.Lock()
        self._async_lock = asyncio.Lock()
        self._latest = IntegrityReport(status="ok", running=False)

    def get_report(self) -> IntegrityReport:
        """Return the latest cached integrity report snapshot."""
        with self._lock:
            return self._latest.model_copy(deep=True)

    async def run_checks_async(self) -> IntegrityReport:
        """Execute integrity verification off the event loop and cache the result."""
        async with self._async_lock:
            with self._lock:
                self._latest = self._latest.model_copy(update={"running": True})
            report = await asyncio.to_thread(self.run_checks)
            return report

    def run_checks(self) -> IntegrityReport:
        """Execute SQLite, session checksum, Parquet readability, and file reference checks."""
        t0 = time.perf_counter()
        checks: list[IntegrityCheckItem] = []
        issues: list[IntegrityIssueItem] = []
        recommended: list[str] = []

        # 1. SQLite PRAGMA integrity_check & foreign_key_check
        sql_status, sql_count, sql_issues = self._check_sqlite()
        checks.append(
            IntegrityCheckItem(
                id="sqlite_integrity",
                label="SQLite Database Integrity",
                status=sql_status,
                checked_count=sql_count,
                issue_count=len(sql_issues),
                summary=(
                    "SQLite PRAGMA integrity_check and foreign keys passed."
                    if sql_status == "ok"
                    else f"{len(sql_issues)} SQLite integrity issue(s) detected."
                ),
            )
        )
        issues.extend(sql_issues)
        if sql_status == "error":
            recommended.extend(["reindex_and_recover", "restore_from_backup"])

        # 2. Session state checksums & inline/blob verification
        sess_status, sess_count, sess_issues = self._check_session_states()
        checks.append(
            IntegrityCheckItem(
                id="session_state_checksums",
                label="Session State Checksums",
                status=sess_status,
                checked_count=sess_count,
                issue_count=len(sess_issues),
                summary=(
                    f"Verified {sess_count} saved session state(s)."
                    if sess_status == "ok"
                    else f"{len(sess_issues)} issue(s) across {sess_count} session state(s)."
                ),
            )
        )
        issues.extend(sess_issues)
        if sess_status != "ok":
            recommended.extend(["reindex_and_recover", "restore_from_backup"])

        # 3. Parquet readability (metadata/footer verification + missing segment files)
        pq_status, pq_count, pq_issues = self._check_parquet_readability()
        checks.append(
            IntegrityCheckItem(
                id="parquet_readability",
                label="Market Parquet Readability",
                status=pq_status,
                checked_count=pq_count,
                issue_count=len(pq_issues),
                summary=(
                    f"Checked {pq_count} Parquet data file(s) with valid headers and schemas."
                    if pq_status == "ok"
                    else f"{len(pq_issues)} Parquet readability or missing-partition issue(s)."
                ),
            )
        )
        issues.extend(pq_issues)
        if pq_status != "ok":
            recommended.extend(["rebuild_candle_cache", "reindex_and_recover"])

        # 4. Missing referenced files (journal screenshots, orphaned cache temps)
        ref_status, ref_count, ref_issues = self._check_referenced_files()
        checks.append(
            IntegrityCheckItem(
                id="referenced_files",
                label="Referenced Workspace Files",
                status=ref_status,
                checked_count=ref_count,
                issue_count=len(ref_issues),
                summary=(
                    f"Verified {ref_count} referenced attachment file(s)."
                    if ref_status == "ok"
                    else f"{len(ref_issues)} missing attachment reference(s) found."
                ),
            )
        )
        issues.extend(ref_issues)
        if ref_status != "ok":
            recommended.append("restore_from_backup")

        overall: IntegrityStatus = "ok"
        for c in checks:
            overall = _worse_status(overall, c.status)

        dedup_rec: list[str] = []
        for act in recommended:
            if act not in dedup_rec:
                dedup_rec.append(act)

        elapsed_ms = max(0, int((time.perf_counter() - t0) * 1000))
        report = IntegrityReport(
            status=overall,
            running=False,
            last_checked_at_utc=format_iso_utc(utc_now()),
            duration_ms=elapsed_ms,
            checks=checks,
            issues=issues,
            recommended_actions=dedup_rec,
        )
        with self._lock:
            self._latest = report
        if overall != "ok":
            logger.warning(
                "Startup integrity check finished with status=%s issues=%d",
                overall,
                len(issues),
            )
        else:
            logger.info("Startup integrity check passed in %d ms.", elapsed_ms)
        return report

    def _check_sqlite(self) -> tuple[IntegrityStatus, int, list[IntegrityIssueItem]]:
        db_path = self._paths.sqlite_path
        if not db_path.is_file():
            return (
                "error",
                0,
                [
                    IntegrityIssueItem(
                        check_id="sqlite_integrity",
                        severity="error",
                        code="sqlite_missing",
                        message="SQLite database file is missing.",
                        target=str(db_path),
                        repair_hint="Restore from a verified backup archive.",
                    )
                ],
            )
        issues: list[IntegrityIssueItem] = []
        checked = 1
        try:
            with self._sqlite_mgr.connect() as conn:
                rows = conn.execute("PRAGMA integrity_check;").fetchall()
                messages = [str(r[0]) for r in rows]
                if messages != ["ok"]:
                    for msg in messages:
                        issues.append(
                            IntegrityIssueItem(
                                check_id="sqlite_integrity",
                                severity="error",
                                code="sqlite_corrupt",
                                message=f"SQLite integrity check failed: {msg}",
                                target=str(db_path),
                                repair_hint="Try Re-index or Restore from Backup.",
                            )
                        )
                fk_rows = conn.execute("PRAGMA foreign_key_check;").fetchall()
                checked += 1
                if fk_rows:
                    issues.append(
                        IntegrityIssueItem(
                            check_id="sqlite_integrity",
                            severity="warning",
                            code="sqlite_fk_mismatch",
                            message=(
                                f"Detected {len(fk_rows)} foreign key mismatch(es) in database."
                            ),
                            target=str(db_path),
                            repair_hint=(
                                "Restore from Backup if workspace records appear inconsistent."
                            ),
                        )
                    )
        except Exception as exc:
            issues.append(
                IntegrityIssueItem(
                    check_id="sqlite_integrity",
                    severity="error",
                    code="sqlite_unreadable",
                    message=f"Could not open SQLite database: {exc}",
                    target=str(db_path),
                    repair_hint="Restore from Backup.",
                )
            )
        status: IntegrityStatus = "ok"
        for it in issues:
            status = _worse_status(status, it.severity)
        return status, checked, issues

    def _check_session_states(self) -> tuple[IntegrityStatus, int, list[IntegrityIssueItem]]:
        if not self._paths.sqlite_path.is_file():
            return "ok", 0, []
        issues: list[IntegrityIssueItem] = []
        checked = 0
        try:
            with self._sqlite_mgr.connect() as conn:
                has_tbl = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_state';"
                ).fetchone()
                if not has_tbl:
                    return "ok", 0, []
                rows = conn.execute(
                    """
                    SELECT s.id, s.name, st.storage_mode, st.replay_state_json,
                           st.runtime_state_json, st.chart_state_json,
                           st.blob_path, st.blob_sha256, st.backup_blob_path, st.backup_sha256
                    FROM sessions s
                    LEFT JOIN session_state st ON s.id = st.session_id;
                    """
                ).fetchall()
        except Exception as exc:
            return (
                "error",
                0,
                [
                    IntegrityIssueItem(
                        check_id="session_state_checksums",
                        severity="error",
                        code="session_query_failed",
                        message=f"Failed to read session_state table: {exc}",
                        target=str(self._paths.sqlite_path),
                    )
                ],
            )

        for row in rows:
            sid = str(row["id"])
            checked += 1
            mode = str(row["storage_mode"] or "inline")
            if mode == "inline":
                for col in ("replay_state_json", "runtime_state_json", "chart_state_json"):
                    raw_val = row[col]
                    if raw_val is None:
                        continue
                    try:
                        json.loads(str(raw_val))
                    except ValueError:
                        issues.append(
                            IntegrityIssueItem(
                                check_id="session_state_checksums",
                                severity="error",
                                code="session_inline_json_invalid",
                                message=f"Session {sid} has unreadable {col}.",
                                target=sid,
                                repair_hint="Re-index/Recover blobs or restore from backup.",
                            )
                        )
                        break
                continue

            # Compressed blob mode
            sess_dir = self._paths.sessions_dir / sid
            blob_rel = str(row["blob_path"] or "")
            expected_sha = str(row["blob_sha256"] or "")
            primary_path = sess_dir / blob_rel if blob_rel else None
            primary_ok = False
            if primary_path is not None and primary_path.is_file():
                try:
                    actual_sha = _sha256_file(primary_path)
                    if expected_sha and actual_sha != expected_sha:
                        issues.append(
                            IntegrityIssueItem(
                                check_id="session_state_checksums",
                                severity="error",
                                code="session_blob_checksum_mismatch",
                                message=(
                                    f"Session {sid} state blob checksum mismatch "
                                    f"({primary_path.name})."
                                ),
                                target=str(primary_path),
                                repair_hint="Run Re-index/Recover to promote verified backup blob.",
                            )
                        )
                    else:
                        with gzip.open(primary_path, "rb") as gz:
                            json.loads(gz.read().decode("utf-8"))
                        primary_ok = True
                except Exception as exc:
                    issues.append(
                        IntegrityIssueItem(
                            check_id="session_state_checksums",
                            severity="error",
                            code="session_blob_unreadable",
                            message=f"Session {sid} state blob unreadable: {exc}",
                            target=str(primary_path),
                            repair_hint="Run Re-index/Recover or restore from backup.",
                        )
                    )
            else:
                issues.append(
                    IntegrityIssueItem(
                        check_id="session_state_checksums",
                        severity="error",
                        code="session_blob_missing",
                        message=f"Session {sid} state blob file is missing.",
                        target=str(primary_path or sess_dir),
                        repair_hint="Run Re-index/Recover or restore from backup.",
                    )
                )

            if not primary_ok:
                backup_rel = str(row["backup_blob_path"] or "")
                backup_sha = str(row["backup_sha256"] or "")
                backup_path = sess_dir / backup_rel if backup_rel else None
                if (
                    backup_path is not None
                    and backup_path.is_file()
                    and (not backup_sha or _sha256_file(backup_path) == backup_sha)
                ):
                    issues[-1].repair_hint = (
                        "Verified backup blob exists — click Re-index / Recover to restore it."
                    )

        status: IntegrityStatus = "ok"
        for it in issues:
            status = _worse_status(status, it.severity)
        return status, checked, issues

    def _check_parquet_readability(self) -> tuple[IntegrityStatus, int, list[IntegrityIssueItem]]:
        issues: list[IntegrityIssueItem] = []
        checked = 0

        # Check every Parquet file under market/
        if self._paths.market_dir.is_dir():
            for pq_file in sorted(self._paths.market_dir.rglob("*.parquet")):
                checked += 1
                try:
                    pf = pq.ParquetFile(pq_file)
                    if pf.metadata is None or pf.metadata.num_columns < 5:
                        raise ValueError("Missing Parquet schema columns")
                except Exception as exc:
                    issues.append(
                        IntegrityIssueItem(
                            check_id="parquet_readability",
                            severity="error",
                            code="parquet_corrupt",
                            message=f"Corrupt or unreadable Parquet file {pq_file.name}: {exc}",
                            target=str(pq_file),
                            repair_hint="Re-import market data file or clear derived caches.",
                        )
                    )

        # Check that catalog segments have backing Parquet partitions on disk
        try:
            with self._sqlite_mgr.connect() as conn:
                has_seg = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_segments';"
                ).fetchone()
                if has_seg:
                    seg_rows = conn.execute(
                        """
                        SELECT DISTINCT symbol, native_resolution
                        FROM data_segments
                        WHERE is_active = 1;
                        """
                    ).fetchall()
                    for seg in seg_rows:
                        sym = str(seg["symbol"])
                        res = str(seg["native_resolution"])
                        try:
                            part_dir = self._duckdb_store.resolution_dir(sym, Timeframe(res))
                        except ValueError:
                            part_dir = self._paths.market_dir / sym / f"timeframe_base={res}"
                        has_files = part_dir.is_dir() and any(part_dir.rglob("*.parquet"))
                        if not has_files:
                            issues.append(
                                IntegrityIssueItem(
                                    check_id="parquet_readability",
                                    severity="warning",
                                    code="missing_market_parquet",
                                    message=(
                                        f"Catalog lists active {sym} ({res}) data, "
                                        "but Parquet files are missing on disk."
                                    ),
                                    target=str(part_dir),
                                    repair_hint="Re-import source data in Data Manager.",
                                )
                            )
        except Exception:
            pass

        status: IntegrityStatus = "ok"
        for it in issues:
            status = _worse_status(status, it.severity)
        return status, checked, issues

    def _check_referenced_files(self) -> tuple[IntegrityStatus, int, list[IntegrityIssueItem]]:
        if not self._paths.sqlite_path.is_file():
            return "ok", 0, []
        issues: list[IntegrityIssueItem] = []
        checked = 0
        try:
            with self._sqlite_mgr.connect() as conn:
                has_j = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='trade_journal';"
                ).fetchone()
                if not has_j:
                    return "ok", 0, []
                rows = conn.execute(
                    """
                    SELECT session_id, position_id, screenshots_json
                    FROM trade_journal
                    WHERE screenshots_json IS NOT NULL AND screenshots_json != '[]';
                    """
                ).fetchall()
            for row in rows:
                sid = str(row["session_id"])
                pid = str(row["position_id"])
                try:
                    refs: list[dict[str, Any]] = json.loads(str(row["screenshots_json"] or "[]"))
                except ValueError:
                    issues.append(
                        IntegrityIssueItem(
                            check_id="referenced_files",
                            severity="warning",
                            code="journal_json_invalid",
                            message=f"Invalid screenshots metadata JSON for position {pid}.",
                            target=sid,
                        )
                    )
                    continue
                for ref in refs:
                    fname = str(ref.get("filename") or "")
                    if not fname:
                        continue
                    checked += 1
                    shot_path = self._paths.sessions_dir / sid / "screenshots" / fname
                    if not shot_path.is_file():
                        issues.append(
                            IntegrityIssueItem(
                                check_id="referenced_files",
                                severity="warning",
                                code="missing_journal_screenshot",
                                message=f"Missing journal screenshot file {fname} (session {sid}).",
                                target=str(shot_path),
                                repair_hint="Restore from a backup containing session attachments.",
                            )
                        )
        except Exception:
            pass

        status: IntegrityStatus = "ok"
        for it in issues:
            status = _worse_status(status, it.severity)
        return status, checked, issues

    def run_repair(self, action: IntegrityRepairAction) -> IntegrityRepairResponse:
        """Execute a safe non-destructive repair operation and re-verify health."""
        if action == "rebuild_candle_cache":
            removed_files = 0
            cache_root = self._candle_cache.cache_root
            if cache_root.is_dir():
                for pq_file in list(cache_root.rglob("*.parquet")):
                    try:
                        pq_file.unlink(missing_ok=True)
                        removed_files += 1
                    except OSError:
                        pass
            self._duckdb_store.close_all()
            self._duckdb_store.clear_metadata_caches()

            report = self.run_checks()
            return IntegrityRepairResponse(
                action=action,
                ok=True,
                summary=(
                    f"Cleared {removed_files} cached candle file(s) and reset DuckDB caches. "
                    "Caches will rebuild automatically on demand."
                ),
                details={"cleared_cache_files": removed_files},
                report=report,
            )

        # reindex_and_recover: checkpoint WAL, REINDEX SQLite, recover missing/corrupt blobs
        recovered_blobs = 0
        reindexed = False
        try:
            with self._sqlite_mgr.connect() as conn:
                conn.execute("PRAGMA wal_checkpoint(PASSIVE);")
                conn.execute("REINDEX;")
                reindexed = True

                rows = conn.execute(
                    """
                    SELECT session_id, storage_mode, blob_path, blob_sha256,
                           backup_blob_path, backup_sha256
                    FROM session_state
                    WHERE storage_mode = 'compressed_blob';
                    """
                ).fetchall()
            for row in rows:
                sid = str(row["session_id"])
                sess_dir = self._paths.sessions_dir / sid
                blob_rel = str(row["blob_path"] or "")
                blob_sha = str(row["blob_sha256"] or "")
                primary_path = sess_dir / blob_rel if blob_rel else None
                primary_bad = (
                    primary_path is None
                    or not primary_path.is_file()
                    or (bool(blob_sha) and _sha256_file(primary_path) != blob_sha)
                )
                if not primary_bad:
                    continue

                backup_rel = str(row["backup_blob_path"] or "")
                backup_sha = str(row["backup_sha256"] or "")
                backup_path = sess_dir / backup_rel if backup_rel else None
                if (
                    backup_path is not None
                    and backup_path.is_file()
                    and (not backup_sha or _sha256_file(backup_path) == backup_sha)
                ):
                    with self._sqlite_mgr.transaction() as wconn:
                        wconn.execute(
                            """
                            UPDATE session_state
                            SET blob_path = ?, blob_sha256 = ?
                            WHERE session_id = ?;
                            """,
                            (backup_rel, backup_sha or _sha256_file(backup_path), sid),
                        )
                    recovered_blobs += 1
        except Exception as exc:
            report = self.run_checks()
            return IntegrityRepairResponse(
                action=action,
                ok=False,
                summary=f"Re-index / recovery hit an error: {exc}",
                details={"reindexed": reindexed, "recovered_blobs": recovered_blobs},
                report=report,
            )

        self._duckdb_store.close_all()
        self._duckdb_store.clear_metadata_caches()

        report = self.run_checks()
        return IntegrityRepairResponse(
            action=action,
            ok=True,
            summary=(
                f"Re-indexed SQLite, reset DuckDB metadata caches, and recovered "
                f"{recovered_blobs} session state blob(s) from verified backups."
            ),
            details={"reindexed": reindexed, "recovered_blobs": recovered_blobs},
            report=report,
        )
