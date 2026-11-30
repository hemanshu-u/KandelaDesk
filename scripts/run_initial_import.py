"""Repeatable initial data import profile for Trading Astra (Phases 1, 1.1, and 1.2).

Reads strictly in read-only mode from `C:\\Users\\hp\\Desktop\\XauUsd bot\\data`
(verified by SHA-256 hashes before and after execution) and imports:
  - XAUUSD: HistData 2016-2020 (priority 200, native 1m, verified America/New_York)
            + HistData 2021-2026-11 (priority 190, native 1m, verified America/New_York)
            + Exness M5 180d (priority 150, native 5m, active after 2026-11-13)
            + MT5 Exness M15/H1/H4 (priority 120/110/100, mixed 1D + intraday split)
            + Exness H1/H4 (priority 95/90, UTC bid/ask gap fill)
  - EURUSD: Yahoo Finance 1h (native 1H only)
  - BTCUSD: Binance BTCUSDT 15m (resolved via broker alias BTCUSDT -> BTCUSD)
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# Ensure `backend/app` is importable when invoked from repo root
REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import Settings  # noqa: E402
from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc  # noqa: E402
from app.db.connection import SQLiteConnectionManager  # noqa: E402
from app.db.migrations import run_migrations  # noqa: E402
from app.db.repositories import DataCatalogRepository  # noqa: E402
from app.ingestion.detector import inspect_data_file, scan_folder_for_data_files  # noqa: E402
from app.ingestion.importer import ImportJobManager  # noqa: E402
from app.ingestion.models import ImportFileConfig, ImportJobRequest  # noqa: E402
from app.ingestion.tz_verifier import verify_source_timezone  # noqa: E402
from app.instruments.registry import SqliteInstrumentRegistry  # noqa: E402
from app.market.duckdb_store import DuckDBMarketStore  # noqa: E402
from app.providers.file_provider import FileProvider  # noqa: E402

DEFAULT_SOURCE_DIR = Path(r"C:\Users\hp\Desktop\XauUsd bot\data")
DEFAULT_BASELINE_PATH = REPO_ROOT / "docs" / "source_hashes_baseline.json"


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


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Trading Astra Phase 1 initial import.")
    parser.add_argument(
        "--source-dir",
        type=Path,
        default=DEFAULT_SOURCE_DIR,
        help="Read-only historical CSV directory.",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for Trading Astra app data directory (defaults to APPDATA).",
    )
    parser.add_argument(
        "--histdata-tz",
        default=None,
        help="Optional override timezone for HistData files (default: use verifier result).",
    )
    parser.add_argument(
        "--update-baseline",
        action="store_true",
        help="Write updated source file SHA-256 manifest to docs/source_hashes_baseline.json.",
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

    print("[2/5] Running Timezone Verification Tool across overlapping months...")
    hist_2020 = source_dir / "HISTDATA_COM_ASCII_XAUUSD_M12020" / "DAT_ASCII_XAUUSD_M1_2020.csv"
    exness_h1 = source_dir / "exness_XAUUSD_H1.csv"
    mt5_h1 = source_dir / "mt5_exness_XAUUSD_H1.csv"

    tz_report_exness = verify_source_timezone(hist_2020, exness_h1)
    tz_report_mt5 = verify_source_timezone(hist_2020, mt5_h1)
    chosen_hist_tz = args.histdata_tz or tz_report_exness.recommended_timezone
    print(
        f"      HistData 2020 vs exness_XAUUSD_H1 -> "
        f"recommended={tz_report_exness.recommended_timezone} "
        f"(confidence={tz_report_exness.confidence}, "
        f"months={tz_report_exness.months_analyzed}, "
        f"dst_shifts={tz_report_exness.dst_transitions_detected})"
    )
    print(
        f"      HistData 2020 vs mt5_exness_XAUUSD_H1 -> "
        f"recommended={tz_report_mt5.recommended_timezone} "
        f"(confidence={tz_report_mt5.confidence}, "
        f"months={tz_report_mt5.months_analyzed}, "
        f"dst_shifts={tz_report_mt5.dst_transitions_detected})"
    )
    print(f"      Selected HistData source timezone: {chosen_hist_tz}")

    print("[3/5] Initializing storage, migrations, and Instrument Registry...")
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

    profile_targets: list[tuple[Path, str, str, int]] = []
    for yr in range(2016, 2021):
        csv_p = (
            source_dir
            / f"HISTDATA_COM_ASCII_XAUUSD_M1{yr}"
            / f"DAT_ASCII_XAUUSD_M1_{yr}.csv"
        )
        profile_targets.append((csv_p, "XAUUSD", chosen_hist_tz, 200))

    for yr in range(2021, 2026):
        csv_p = (
            source_dir
            / f"HISTDATA_COM_ASCII_XAUUSD_M1{yr}"
            / f"DAT_ASCII_XAUUSD_M1_{yr}.csv"
        )
        profile_targets.append((csv_p, "XAUUSD", chosen_hist_tz, 190))

    for mo in range(1, 12):
        ym = f"2026{mo:02d}"
        csv_p = (
            source_dir
            / "HISTDATA_COM_ASCII_XAUUSD_M12026"
            / f"HISTDATA_COM_ASCII_XAUUSD_M1{ym}"
            / f"DAT_ASCII_XAUUSD_M1_{ym}.csv"
        )
        profile_targets.append((csv_p, "XAUUSD", chosen_hist_tz, 190))

    profile_targets.extend(
        [
            (source_dir / "exness_XAUUSD_M5_180d.csv", "XAUUSD", "UTC", 150),
            (source_dir / "mt5_exness_XAUUSD_M15.csv", "XAUUSD", "UTC", 120),
            (source_dir / "mt5_exness_XAUUSD_H1.csv", "XAUUSD", "UTC", 110),
            (source_dir / "mt5_exness_XAUUSD_H4.csv", "XAUUSD", "UTC", 100),
            (source_dir / "exness_XAUUSD_H1.csv", "XAUUSD", "UTC", 95),
            (source_dir / "exness_XAUUSD_H4.csv", "XAUUSD", "UTC", 90),
            (source_dir / "yf_EURUSD_X_1h_730d.csv", "EURUSD", "UTC", 100),
            (source_dir / "BTCUSDT_15m_180d.csv", "BTCUSDT", "UTC", 100),
        ]
    )

    import_configs: list[ImportFileConfig] = []
    skipped_already_imported: list[str] = []
    imported_paths_set: set[Path] = set()
    for path, raw_sym, tz_name, prio in profile_targets:
        if not path.is_file():
            print(f"ERROR: Expected profile file missing: {path}", file=sys.stderr)
            return 1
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
        f"[4/5] Pending new profile files: {len(import_configs)} "
        f"(already imported & preserved untouched: {len(skipped_already_imported)})"
    )
    if import_configs:
        job_id = f"initial-{uuid.uuid4().hex[:10]}"
        catalog.create_import_job(job_id, total_files=len(import_configs))
        job_report = manager.run_import_job_sync(job_id, ImportJobRequest(files=import_configs))
    else:
        job_report = {"job_id": None, "files": [], "impacted_symbols": []}

    print("[5/5] Verifying source hashes unchanged & summarizing catalog coverage...")
    hashes_after = compute_source_hashes(source_dir)
    if hashes_before != hashes_after:
        print("CRITICAL ERROR: Source directory hashes changed!", file=sys.stderr)
        return 2
    print(f"      READ-ONLY VERIFIED: All {len(hashes_after)} source file SHA-256 hashes match.")
    if args.update_baseline:
        DEFAULT_BASELINE_PATH.write_text(
            json.dumps(
                {
                    "source_dir": str(source_dir),
                    "total_files": len(hashes_after),
                    "files": hashes_after,
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        print(f"      Updated baseline hash manifest: {DEFAULT_BASELINE_PATH}")

    provider = FileProvider(store, catalog=catalog)
    imported_symbols = catalog.list_symbols_with_data()
    skipped_files = [
        str(p.relative_to(source_dir))
        for p in sorted(all_files)
        if p.resolve() not in imported_paths_set
    ]

    summary_payload: dict[str, Any] = {
        "data_dir": str(paths.data_dir),
        "source_file_count": len(hashes_after),
        "source_hashes_verified_unchanged": True,
        "timezone_verification": {
            "hist_2020_vs_exness_h1": tz_report_exness.model_dump(mode="json"),
            "hist_2020_vs_mt5_h1": tz_report_mt5.model_dump(mode="json"),
            "applied_histdata_tz": chosen_hist_tz,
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

        # Verify early-2021 sub-daily hole is now filled
        hole_h1 = await provider.get_history(
            "XAUUSD",
            datetime(2021, 1, 1, 0, 0, tzinfo=UTC),
            datetime(2021, 3, 2, 22, 0, tzinfo=UTC),
            resolution=Timeframe.H1,
        )
        hole_h4 = await provider.get_history(
            "XAUUSD",
            datetime(2021, 1, 1, 0, 0, tzinfo=UTC),
            datetime(2021, 3, 2, 22, 0, tzinfo=UTC),
            resolution=Timeframe.H4,
        )
        summary_payload["early_2021_hole_bars"] = {
            "1H": len(hole_h1),
            "4H": len(hole_h4),
        }
        assert len(hole_h1) > 900, f"Expected >900 1H bars in Jan-Feb 2021, got {len(hole_h1)}"
        assert len(hole_h4) > 200, f"Expected >200 4H bars in Jan-Feb 2021, got {len(hole_h4)}"

    asyncio.run(_collect_provider_stats())

    # Assert expected resolution honesty
    assert summary_payload["symbols"]["EURUSD"]["native_resolutions"] == ["1H"]
    assert summary_payload["symbols"]["BTCUSD"]["native_resolutions"] == ["15m"]
    assert "1m" in summary_payload["symbols"]["XAUUSD"]["native_resolutions"]
    assert "5m" in summary_payload["symbols"]["XAUUSD"]["native_resolutions"]
    assert "15m" in summary_payload["symbols"]["XAUUSD"]["native_resolutions"]
    assert "1H" in summary_payload["symbols"]["XAUUSD"]["native_resolutions"]
    assert "4H" in summary_payload["symbols"]["XAUUSD"]["native_resolutions"]

    out_path = paths.logs_dir / "initial_import_summary.json"
    out_path.write_text(json.dumps(summary_payload, indent=2), encoding="utf-8")

    print("\n=== INITIAL IMPORT SUMMARY ===")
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
                f"score={seg['quality_score']}, spread={seg['has_spread']} "
                f"(from={seg['spread_from_utc']}), vol={seg['has_volume']}, "
                f"active={seg['is_active']}"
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
