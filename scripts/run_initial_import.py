"""Repeatable HistData-only XAUUSD M1 import profile for KandelaDesk (Phase 3.1).

Reads strictly in read-only mode from `<repo>/data` (relative to project root;
independent of parent Desktop folder name, verified by SHA-256 hashes before and
after execution) and imports:
  - XAUUSD 2016-2018: HistData M1 (`America/New_York`, bar open time, priority 200, native 1m)
  - XAUUSD 2019-2026-11: HistData M1 (`EST5EDT_EU`, EU-DST UTC-5/-4, bar open, priority 200)

Exness XAUUSD sources are retired. `EURUSD` and `BTCUSD` remain untouched in the
user catalog without re-importing from the retired archive directory.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
import uuid
from pathlib import Path
from typing import Any

# Ensure `backend/app` is importable when invoked from repo root
REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import Settings
from app.core.timeframes import ensure_utc, format_iso_utc
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository
from app.ingestion.detector import inspect_data_file, scan_folder_for_data_files
from app.ingestion.importer import ImportJobManager
from app.ingestion.models import ImportFileConfig, ImportJobRequest
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.file_provider import FileProvider

DEFAULT_SOURCE_DIR = REPO_ROOT / "data"
DEFAULT_BASELINE_PATH = REPO_ROOT / "docs" / "source_hashes_baseline.json"
DEFAULT_PRIORITY = 200


def compute_source_hashes(source_dir: Path) -> dict[str, dict[str, Any]]:
    """Return `{relative_path: {'sha256', 'size_bytes'}}` for every file under `source_dir`."""
    out: dict[str, dict[str, Any]] = {}
    for p in sorted(source_dir.rglob("*")):
        if p.is_file():
            data = p.read_bytes()
            out[str(p.relative_to(source_dir))] = {
                "sha256": hashlib.sha256(data).hexdigest(),
                "size_bytes": len(data),
            }
    return out


def build_histdata_profile(source_dir: Path) -> list[tuple[Path, str, str, int]]:
    """Build deterministic `(csv_path, symbol, timezone, priority)` import targets."""
    targets: list[tuple[Path, str, str, int]] = []
    for yr in range(2016, 2019):
        csv_p = (
            source_dir
            / f"HISTDATA_COM_ASCII_XAUUSD_M1{yr}"
            / f"DAT_ASCII_XAUUSD_M1_{yr}.csv"
        )
        targets.append((csv_p, "XAUUSD", "America/New_York", DEFAULT_PRIORITY))

    for yr in range(2019, 2026):
        csv_p = (
            source_dir
            / f"HISTDATA_COM_ASCII_XAUUSD_M1{yr}"
            / f"DAT_ASCII_XAUUSD_M1_{yr}.csv"
        )
        targets.append((csv_p, "XAUUSD", "EST5EDT_EU", DEFAULT_PRIORITY))

    for mo in range(1, 12):
        ym = f"2026{mo:02d}"
        csv_p = (
            source_dir
            / "HISTDATA_COM_ASCII_XAUUSD_M12026"
            / f"HISTDATA_COM_ASCII_XAUUSD_M1{ym}"
            / f"DAT_ASCII_XAUUSD_M1_{ym}.csv"
        )
        targets.append((csv_p, "XAUUSD", "EST5EDT_EU", DEFAULT_PRIORITY))

    return targets


def _portable_source_dir_label(source_dir: Path) -> str:
    try:
        return source_dir.resolve().relative_to(REPO_ROOT.resolve()).as_posix()
    except ValueError:
        return source_dir.as_posix()


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run KandelaDesk HistData-only XAUUSD M1 import profile."
    )
    parser.add_argument(
        "--source-dir",
        type=Path,
        default=DEFAULT_SOURCE_DIR,
        help="Read-only HistData M1 CSV directory (default: repo data/).",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for KandelaDesk app data directory (defaults to APPDATA).",
    )
    parser.add_argument(
        "--update-baseline",
        action="store_true",
        help=(
            "Update active entries in docs/source_hashes_baseline.json "
            "preserving archived_sources."
        ),
    )
    args = parser.parse_args()

    source_dir: Path = args.source_dir.expanduser().resolve()
    if not source_dir.is_dir():
        print(f"ERROR: Source directory does not exist: {source_dir}", file=sys.stderr)
        return 1

    print("[1/5] Computing pre-import SHA-256 inventory (read-only guarantee)...")
    hashes_before = compute_source_hashes(source_dir)
    all_files = scan_folder_for_data_files(source_dir)
    print(
        f"      Total files in folder: {len(hashes_before)} "
        f"(importable market files: {len(all_files)})"
    )

    profile_targets = build_histdata_profile(source_dir)
    for path, *_ in profile_targets:
        if not path.is_file():
            print(f"ERROR: Expected HistData CSV missing: {path}", file=sys.stderr)
            return 1

    print(
        "[2/5] Initializing storage, migrations, and Instrument Registry "
        "(America/New_York for 2016-2018; EST5EDT_EU for 2019-2026-11)..."
    )
    settings = (
        Settings(data_dir=args.data_dir)
        if args.data_dir is not None
        else Settings()
    )
    paths = settings.resolve_paths()
    paths.ensure_exists()

    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    manager = ImportJobManager(
        paths=paths,
        store=store,
        catalog=catalog,
        registry=registry,
    )

    import_configs: list[ImportFileConfig] = []
    skipped_already_imported: list[str] = []
    imported_paths_set: set[Path] = set()
    for path, raw_sym, tz_name, prio in profile_targets:
        imported_paths_set.add(path.resolve())
        resolved_inst = registry.resolve_alias(raw_sym)
        if resolved_inst is None:
            print(f"ERROR: Could not resolve symbol/alias {raw_sym!r}", file=sys.stderr)
            return 1
        ins = inspect_data_file(path, registry=registry, catalog=catalog)
        if ins.already_imported:
            skipped_already_imported.append(path.name)
            continue
        import_configs.append(
            ImportFileConfig(
                file_path=str(path),
                symbol=resolved_inst.symbol,
                source_name=path.name,
                source_timezone=tz_name,
                delimiter=ins.delimiter,
                decimal_separator=ins.decimal_separator,
                has_header=ins.has_header,
                timestamp_format=ins.timestamp_format,
                column_mapping=ins.column_mapping,
                bar_timestamp_convention=ins.bar_timestamp_convention,
                priority=prio,
                companion_gap_file=ins.companion_gap_file,
            )
        )

    print(
        f"[3/5] Running HistData M1 import for {len(import_configs)} file(s) "
        f"(already imported: {len(skipped_already_imported)})..."
    )
    if import_configs:
        job_id = f"initial-{uuid.uuid4().hex[:10]}"
        catalog.create_import_job(job_id, total_files=len(import_configs))
        job_report = manager.run_import_job_sync(job_id, ImportJobRequest(files=import_configs))
    else:
        job_report = {"job_id": None, "files": [], "impacted_symbols": []}

    print("[4/5] Verifying source hashes unchanged (strict read-only check)...")
    hashes_after = compute_source_hashes(source_dir)
    if hashes_before != hashes_after:
        print("CRITICAL ERROR: Source directory hashes changed!", file=sys.stderr)
        return 2
    print(f"      READ-ONLY VERIFIED: All {len(hashes_after)} source file SHA-256 hashes match.")
    if args.update_baseline:
        existing_baseline: dict[str, Any] = {}
        if DEFAULT_BASELINE_PATH.is_file():
            existing_baseline = json.loads(DEFAULT_BASELINE_PATH.read_text(encoding="utf-8"))
        out_baseline: dict[str, Any] = {
            "source_dir": _portable_source_dir_label(source_dir),
            "total_files": len(hashes_after),
            "files": hashes_after,
        }
        if "archived_sources" in existing_baseline:
            out_baseline["archived_sources"] = existing_baseline["archived_sources"]
        DEFAULT_BASELINE_PATH.write_text(
            json.dumps(out_baseline, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"      Updated baseline hash manifest: {DEFAULT_BASELINE_PATH}")

    print("[5/5] Summarizing catalog coverage and validating single-source XAUUSD...")
    provider = FileProvider(store, catalog=catalog)
    imported_symbols = catalog.list_symbols_with_data()
    skipped_files = [
        str(p.relative_to(source_dir))
        for p in sorted(all_files)
        if p.resolve() not in imported_paths_set
    ]

    summary_payload: dict[str, Any] = {
        "data_dir": str(paths.data_dir),
        "source_dir": str(source_dir),
        "source_file_count": len(hashes_after),
        "source_hashes_verified_unchanged": True,
        "timezone_policy": {
            "2016_2018": "America/New_York",
            "2019_2026": "EST5EDT_EU",
        },
        "job_report": job_report,
        "skipped_already_imported_count": len(skipped_already_imported),
        "skipped_already_imported": skipped_already_imported,
        "symbols": {},
        "skipped_files_count": len(skipped_files),
        "skipped_files": skipped_files,
    }

    async def _collect_provider_stats() -> None:
        for sym in imported_symbols:
            cov = await provider.get_resolution_coverage(sym)
            resolutions = sorted(
                {c.native_resolution.value for c in cov},
                key=lambda v: ("1m", "5m", "15m", "30m", "1H", "4H", "1D").index(v)
                if v in ("1m", "5m", "15m", "30m", "1H", "4H", "1D")
                else 99,
            )
            seams = catalog.list_seams_for_symbol(sym)
            issues = catalog.list_issues(symbol=sym)
            quarantined = catalog.count_quarantined_rows(symbol=sym)
            yearly_rows: list[dict[str, Any]] = []
            for res_tf in store.list_symbol_resolutions(sym):
                files = store.resolve_glob_files(store.symbol_resolution_glob(sym, res_tf))
                if not files:
                    continue
                with store.connect() as conn:
                    rows = conn.execute(
                        """
                        SELECT CAST(EXTRACT(YEAR FROM time_utc) AS INTEGER) AS yr,
                               SUM(CASE WHEN is_active THEN 1 ELSE 0 END) AS active_rows,
                               SUM(CASE WHEN NOT is_active THEN 1 ELSE 0 END) AS inactive_rows,
                               MIN(time_utc) AS min_utc,
                               MAX(time_utc) AS max_utc
                        FROM read_parquet(?, union_by_name = true)
                        GROUP BY yr
                        ORDER BY yr ASC;
                        """,
                        [files],
                    ).fetchall()
                for yr, active_cnt, inactive_cnt, min_dt, max_dt in rows:
                    yearly_rows.append(
                        {
                            "year": int(yr),
                            "resolution": res_tf.value,
                            "active_rows": int(active_cnt),
                            "inactive_rows": int(inactive_cnt),
                            "start_utc": format_iso_utc(
                                ensure_utc(min_dt, assume_utc_if_naive=True)
                            ),
                            "end_utc": format_iso_utc(
                                ensure_utc(max_dt, assume_utc_if_naive=True)
                            ),
                        }
                    )
            summary_payload["symbols"][sym] = {
                "native_resolutions": resolutions,
                "segment_count": len(cov),
                "total_rows": sum(c.row_count for c in cov),
                "start_utc": format_iso_utc(min(c.start_utc for c in cov)) if cov else None,
                "end_utc": format_iso_utc(max(c.end_utc for c in cov)) if cov else None,
                "segments": [c.model_dump(mode="json") for c in cov],
                "coverage_per_year": yearly_rows,
                "seams": seams,
                "issue_count": len(issues),
                "quarantined_count": quarantined,
            }

    asyncio.run(_collect_provider_stats())

    xau_info = summary_payload["symbols"]["XAUUSD"]
    assert xau_info["native_resolutions"] == ["1m"], xau_info["native_resolutions"]
    assert all(not seg["has_spread"] for seg in xau_info["segments"]), "XAUUSD spread must be NULL"
    if "EURUSD" in summary_payload["symbols"]:
        assert summary_payload["symbols"]["EURUSD"]["native_resolutions"] == ["1H"]
    if "BTCUSD" in summary_payload["symbols"]:
        assert summary_payload["symbols"]["BTCUSD"]["native_resolutions"] == ["15m"]

    out_path = paths.logs_dir / "initial_import_summary.json"
    out_path.write_text(json.dumps(summary_payload, indent=2), encoding="utf-8")

    print("\n=== HISTDATA-ONLY IMPORT SUMMARY ===")
    for sym, info in summary_payload["symbols"].items():
        print(
            f"  {sym}: resolutions={info['native_resolutions']}, "
            f"rows={info['total_rows']:,}, range={info['start_utc']} .. {info['end_utc']}, "
            f"seams={len(info['seams'])}, quarantined={info['quarantined_count']}"
        )
        for seg in info["segments"]:
            print(
                f"    - [{seg['native_resolution']}] {seg['source_name']}: "
                f"{seg['row_count']:,} rows, {seg['start_utc']}..{seg['end_utc']}, "
                f"score={seg['quality_score']}, spread={seg['has_spread']}, "
                f"vol={seg['has_volume']}, active={seg['is_active']}"
            )
        print("    Coverage per year (active / inactive):")
        for yr_row in info["coverage_per_year"]:
            print(
                f"      * {yr_row['year']} [{yr_row['resolution']}]: "
                f"active={yr_row['active_rows']:,}, "
                f"inactive={yr_row['inactive_rows']:,} "
                f"({yr_row['start_utc']} .. {yr_row['end_utc']})"
            )
    print(f"Summary saved to: {out_path}")
    print(f"Skipped non-profile source files ({len(skipped_files)}): {skipped_files}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
