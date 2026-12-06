"""Post-copy data verification & internal path repair for first-launch migration."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sqlite3
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.core.constants import SQLITE_DB_FILENAME
from app.db.connection import SQLiteConnectionManager
from app.sessions.repository import SessionRepository


@dataclass
class MigrationVerifyResult:
    """Structured outcome returned by `verify_migrated_data`."""

    ok: bool
    sqlite_files_verified: list[str] = field(default_factory=list)
    sqlite_hashes: dict[str, str] = field(default_factory=dict)
    session_state_files_verified: list[str] = field(default_factory=list)
    session_state_hashes: dict[str, str] = field(default_factory=dict)
    sessions_checked: int = 0
    sessions_openable: int = 0
    journal_entries_count: int = 0
    drawings_count: int = 0
    templates_count: int = 0
    path_rewrites: list[dict[str, str]] = field(default_factory=list)
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """Serialize verification summary to JSON-safe dict."""
        return {
            "ok": self.ok,
            "sqlite_files_verified": self.sqlite_files_verified,
            "sqlite_hashes": self.sqlite_hashes,
            "session_state_files_verified": self.session_state_files_verified,
            "session_state_hashes": self.session_state_hashes,
            "sessions_checked": self.sessions_checked,
            "sessions_openable": self.sessions_openable,
            "journal_entries_count": self.journal_entries_count,
            "drawings_count": self.drawings_count,
            "templates_count": self.templates_count,
            "path_rewrites": self.path_rewrites,
            "error": self.error,
        }


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _replace_prefix_in_text(
    text: str,
    prefix_pairs: list[tuple[str, str]],
) -> tuple[str, list[tuple[str, str]]]:
    """Rewrite exact stale internal AppData prefixes in text/JSON strings cleanly."""
    updated = text
    applied: list[tuple[str, str]] = []
    for old_prefix, new_prefix in prefix_pairs:
        if not old_prefix or old_prefix == new_prefix:
            continue
        variants = [
            (old_prefix, new_prefix),
            (old_prefix.replace("\\", "/"), new_prefix.replace("\\", "/")),
            (old_prefix.replace("\\", "\\\\"), new_prefix.replace("\\", "\\\\")),
        ]
        for old_v, new_v in variants:
            if old_v in updated:
                updated = updated.replace(old_v, new_v)
                applied.append((old_v, new_v))
    return updated, applied


def _rewrite_broken_internal_paths_in_sqlite(
    db_path: Path,
    prefix_pairs: list[tuple[str, str]],
) -> list[dict[str, str]]:
    """Scan SQLite text columns for stale old-AppData paths and repair if present."""
    if not prefix_pairs:
        return []

    rewrites: list[dict[str, str]] = []
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        tables = [
            str(r["name"])
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';"
            ).fetchall()
        ]
        for table in tables:
            # Keep original external raw-file import provenance untouched outside old AppData;
            # only replace prefixes explicitly pointing into old migrated AppData directories.
            cols = conn.execute(f'PRAGMA table_info("{table}");').fetchall()
            text_cols = [
                str(c["name"])
                for c in cols
                if not c["pk"] and "TEXT" in str(c["type"] or "").upper()
            ]
            pk_cols = [str(c["name"]) for c in cols if c["pk"]]
            if not text_cols:
                continue

            row_selector = ", ".join(f'"{c}"' for c in [*pk_cols, *text_cols])
            where_clauses: list[str] = []
            for old_prefix, _ in prefix_pairs:
                for variant in {
                    old_prefix,
                    old_prefix.replace("\\", "/"),
                    old_prefix.replace("\\", "\\\\"),
                }:
                    for col in text_cols:
                        escaped = variant.replace("'", "''")
                        where_clauses.append(f'instr("{col}", \'{escaped}\') > 0')

            if not where_clauses:
                continue

            rows = conn.execute(
                f'SELECT rowid AS _rid, {row_selector} FROM "{table}" WHERE '
                + " OR ".join(where_clauses)
                + ";"
            ).fetchall()
            for row in rows:
                for col in text_cols:
                    val = row[col]
                    if not isinstance(val, str):
                        continue
                    next_val, applied = _replace_prefix_in_text(val, prefix_pairs)
                    if applied and next_val != val:
                        conn.execute(
                            f'UPDATE "{table}" SET "{col}" = ? WHERE rowid = ?;',
                            (next_val, int(row["_rid"])),
                        )
                        for old_v, new_v in applied:
                            rewrites.append(
                                {
                                    "location": f"{db_path.name}:{table}.{col}",
                                    "old": old_v,
                                    "new": new_v,
                                }
                            )
        conn.commit()
    finally:
        conn.close()
    return rewrites


def _rewrite_paths_in_session_gz_blobs(
    target_db: Path,
    sessions_dir: Path,
    prefix_pairs: list[tuple[str, str]],
) -> list[dict[str, str]]:
    """Scan external `.json.gz` session blobs for stale internal AppData paths and update SHA."""
    if not prefix_pairs or not sessions_dir.is_dir():
        return []

    rewrites: list[dict[str, str]] = []
    conn = sqlite3.connect(target_db)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT session_id, blob_path, backup_blob_path FROM session_state "
            "WHERE storage_mode = 'compressed_blob';"
        ).fetchall()
        for row in rows:
            sid = str(row["session_id"])
            for col_path, col_sha in (
                ("blob_path", "blob_sha256"),
                ("backup_blob_path", "backup_sha256"),
            ):
                rel = row[col_path]
                if not rel:
                    continue
                blob_file = sessions_dir / sid / str(rel)
                if not blob_file.is_file():
                    continue
                raw_json = gzip.decompress(blob_file.read_bytes()).decode("utf-8")
                next_json, applied = _replace_prefix_in_text(raw_json, prefix_pairs)
                if applied and next_json != raw_json:
                    compressed = gzip.compress(next_json.encode("utf-8"), compresslevel=6)
                    blob_file.write_bytes(compressed)
                    new_sha = hashlib.sha256(compressed).hexdigest()
                    conn.execute(
                        f"UPDATE session_state SET {col_sha} = ? WHERE session_id = ?;",
                        (new_sha, sid),
                    )
                    for old_v, new_v in applied:
                        rewrites.append(
                            {
                                "location": f"sessions/{sid}/{rel}",
                                "old": old_v,
                                "new": new_v,
                            }
                        )
        conn.commit()
    except sqlite3.Error:
        return rewrites
    finally:
        conn.close()
    return rewrites


def verify_migrated_data(
    *,
    target_data_dir: Path,
    source_data_dir: Path | None = None,
    old_userdata_dirs: list[Path] | None = None,
    new_userdata_dir: Path | None = None,
    rewrite_paths: bool = True,
) -> MigrationVerifyResult:
    """Verify SQLite integrity, DB/session SHA-256 parity, session openability, and paths."""
    result = MigrationVerifyResult(ok=False)

    if not target_data_dir.is_dir():
        result.error = f"Migrated target directory does not exist: {target_data_dir}"
        return result

    # 1. Verify every SQLite database integrity + source SHA-256 match
    sqlite_candidates = sorted(
        p
        for p in target_data_dir.rglob("*")
        if p.is_file() and p.suffix.lower() in (".db", ".sqlite", ".sqlite3")
    )
    for db_file in sqlite_candidates:
        rel_str = db_file.relative_to(target_data_dir).as_posix()
        target_sha = _sha256_file(db_file)
        if source_data_dir is not None:
            src_db = source_data_dir / rel_str
            if not src_db.is_file():
                result.error = f"Unexpected DB missing in source during check: {rel_str}"
                return result
            src_sha = _sha256_file(src_db)
            if src_sha != target_sha:
                result.error = f"SHA-256 mismatch for SQLite database {rel_str}"
                return result

        try:
            conn = sqlite3.connect(db_file)
            try:
                rows = conn.execute("PRAGMA integrity_check;").fetchall()
            finally:
                conn.close()
        except sqlite3.Error as exc:
            result.error = f"SQLite integrity check failed for {rel_str}: {exc}"
            return result

        if not rows or any(str(r[0]).lower() != "ok" for r in rows):
            result.error = f"SQLite PRAGMA integrity_check failed for {rel_str}: {rows!r}"
            return result

        result.sqlite_files_verified.append(rel_str)
        result.sqlite_hashes[rel_str] = target_sha

    # 2. Verify SHA-256 of every session compressed state file vs source
    sessions_dir = target_data_dir / "sessions"
    if sessions_dir.is_dir():
        gz_files = sorted(p for p in sessions_dir.rglob("*.json.gz") if p.is_file())
        for gz in gz_files:
            rel_str = gz.relative_to(target_data_dir).as_posix()
            target_sha = _sha256_file(gz)
            if source_data_dir is not None:
                src_gz = source_data_dir / rel_str
                if not src_gz.is_file():
                    result.error = f"Missing source session state file: {rel_str}"
                    return result
                if _sha256_file(src_gz) != target_sha:
                    result.error = f"SHA-256 mismatch for session state {rel_str}"
                    return result
            result.session_state_files_verified.append(rel_str)
            result.session_state_hashes[rel_str] = target_sha

    # 3. Check & rewrite broken internal AppData paths only if pointing into old folders
    main_db = target_data_dir / "db" / SQLITE_DB_FILENAME
    if rewrite_paths and source_data_dir is not None:
        prefix_pairs: list[tuple[str, str]] = [
            (str(source_data_dir.resolve()), str(target_data_dir.resolve())),
        ]
        if new_userdata_dir is not None and old_userdata_dirs:
            for old_ud in old_userdata_dirs:
                prefix_pairs.append(
                    (str(old_ud.resolve()), str(new_userdata_dir.resolve()))
                )
        for db_file in sqlite_candidates:
            db_rewrites = _rewrite_broken_internal_paths_in_sqlite(db_file, prefix_pairs)
            if db_rewrites:
                result.path_rewrites.extend(db_rewrites)
                conn_check = sqlite3.connect(db_file)
                try:
                    post_rows = conn_check.execute("PRAGMA integrity_check;").fetchall()
                finally:
                    conn_check.close()
                if not post_rows or any(str(r[0]).lower() != "ok" for r in post_rows):
                    result.error = f"Post-rewrite integrity check failed for {db_file.name}"
                    return result
                rel_str = db_file.relative_to(target_data_dir).as_posix()
                result.sqlite_hashes[rel_str] = _sha256_file(db_file)

        if main_db.is_file():
            blob_rewrites = _rewrite_paths_in_session_gz_blobs(
                main_db,
                sessions_dir,
                prefix_pairs,
            )
            if blob_rewrites:
                result.path_rewrites.extend(blob_rewrites)
                for gz in sorted(p for p in sessions_dir.rglob("*.json.gz") if p.is_file()):
                    rel_str = gz.relative_to(target_data_dir).as_posix()
                    result.session_state_hashes[rel_str] = _sha256_file(gz)

    # 4. Verify every session record and state bundle opens cleanly
    if main_db.is_file():
        try:
            conn_mgr = SQLiteConnectionManager(main_db)
            with conn_mgr.connect() as conn:
                tables = {
                    str(r["name"])
                    for r in conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table';"
                    ).fetchall()
                }
                if "trade_journal" in tables:
                    j_row = conn.execute("SELECT COUNT(*) FROM trade_journal;").fetchone()
                    result.journal_entries_count = int(j_row[0]) if j_row is not None else 0
                if "chart_drawings" in tables:
                    d_row = conn.execute("SELECT COUNT(*) FROM chart_drawings;").fetchone()
                    result.drawings_count = int(d_row[0]) if d_row is not None else 0
                tpl_cnt = 0
                if "session_templates" in tables:
                    s_row = conn.execute("SELECT COUNT(*) FROM session_templates;").fetchone()
                    tpl_cnt += int(s_row[0]) if s_row is not None else 0
                if "chart_templates" in tables:
                    c_row = conn.execute("SELECT COUNT(*) FROM chart_templates;").fetchone()
                    tpl_cnt += int(c_row[0]) if c_row is not None else 0
                result.templates_count = tpl_cnt

            if "sessions" in tables:
                repo = SessionRepository(conn_mgr, sessions_dir)
                offset = 0
                total_sessions = 0
                all_sessions = []
                while True:
                    batch, total_sessions, _all_non_arch = repo.list_sessions(
                        include_archived=True,
                        limit=500,
                        offset=offset,
                    )
                    if not batch:
                        break
                    all_sessions.extend(batch)
                    offset += len(batch)
                    if offset >= total_sessions:
                        break
                result.sessions_checked = len(all_sessions)
                for sess in all_sessions:
                    loaded = repo.get_session(sess.id)
                    if loaded is None:
                        result.error = f"Session {sess.id} could not be reopened from SQLite."
                        return result
                    bundle = repo.load_state(loaded.id)
                    if bundle is not None:
                        if not isinstance(bundle.replay_state, dict) or not isinstance(
                            bundle.runtime_state, dict
                        ):
                            result.error = f"Session {sess.id} state bundle is malformed."
                            return result
                        if bundle.recovered_from_backup:
                            result.error = (
                                f"Session {sess.id} primary state failed checksum check and "
                                "required backup failover."
                            )
                            return result
                    result.sessions_openable += 1
        except Exception as exc:
            result.error = f"Session verification failed: {exc}"
            return result

    result.ok = True
    return result


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint called by Electron pre-launch migrator to verify copied data."""
    parser = argparse.ArgumentParser(description="Verify migrated KandelaDesk data directory.")
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--source", type=Path, default=None)
    parser.add_argument("--new-userdata", type=Path, default=None)
    parser.add_argument("--old-userdata", type=Path, action="append", default=[])
    parser.add_argument("--no-rewrite-paths", action="store_true")
    args = parser.parse_args(argv)

    res = verify_migrated_data(
        target_data_dir=args.target.resolve(),
        source_data_dir=args.source.resolve() if args.source else None,
        old_userdata_dirs=[p.resolve() for p in args.old_userdata],
        new_userdata_dir=args.new_userdata.resolve() if args.new_userdata else None,
        rewrite_paths=not args.no_rewrite_paths,
    )
    print(json.dumps(res.to_dict(), ensure_ascii=True))
    return 0 if res.ok else 1


if __name__ == "__main__":
    sys.exit(main())
