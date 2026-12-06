"""Tests for automated NFP release timestamp alignment proof (fixture + real-data mode)."""

from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from app.core.config import Settings
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository
from app.ingestion.importer import ImportJobManager
from app.ingestion.models import ImportFileConfig, ImportJobRequest
from app.ingestion.nfp_verifier import format_nfp_report_table, verify_nfp_releases
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore


def _write_synthetic_nfp_csv(
    csv_path: Path,
    *,
    dates: list[datetime],
    inject_est_error_month: int | None = None,
) -> None:
    """Write 1m CSV bars centered on NFP dates converted cleanly via America/New_York."""
    ny = ZoneInfo("America/New_York")
    lines: list[str] = []
    for base_utc_day in dates:
        for minute_offset in range(12 * 60, 14 * 60):
            ts_utc = base_utc_day + timedelta(minutes=minute_offset)
            # Normal 1m bar range is ~0.50; NFP 08:30 America/New_York bar spikes to $12.00
            local_dt = ts_utc.astimezone(ny)
            if inject_est_error_month and ts_utc.month == inject_est_error_month:
                # Simulate buggy fixed EST (-5h) instead of EDT (-4h): 08:30 local shifts +60m later
                is_spike = local_dt.hour == 9 and local_dt.minute == 30
            else:
                is_spike = local_dt.hour == 8 and local_dt.minute == 30
            hi = 1512.0 if is_spike else 1500.5
            lo = 1500.0
            lines.append(
                f"{local_dt.strftime('%Y%m%d %H%M%S')};1500.1;{hi:.2f};{lo:.2f};1500.4;0"
            )
    csv_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def test_nfp_proof_synthetic_fixture_passes_winter_and_summer(tmp_path: Path) -> None:
    paths = Settings(data_dir=tmp_path / "kandela_nfp").resolve_paths()
    paths.ensure_exists()
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    manager = ImportJobManager(paths=paths, store=store, catalog=catalog, registry=registry)

    # All 12 NFP months of 2020 spanning EST (winter) and EDT (summer)
    from app.ingestion.nfp_verifier import list_nfp_release_dates

    nfp_2020 = [
        datetime(d.year, d.month, d.day, 0, 0, tzinfo=UTC)
        for d in list_nfp_release_dates(2020, 2020)
    ]
    good_csv = tmp_path / "SYNTH_XAUUSD_M1_2020.csv"
    _write_synthetic_nfp_csv(good_csv, dates=nfp_2020)

    catalog.create_import_job("job-nfp-good", total_files=1)
    manager.run_import_job_sync(
        "job-nfp-good",
        ImportJobRequest(
            files=[
                ImportFileConfig(
                    file_path=str(good_csv),
                    symbol="XAUUSD",
                    source_timezone="America/New_York",
                    delimiter=";",
                    has_header=False,
                )
            ]
        ),
    )

    report = verify_nfp_releases(store, symbol="XAUUSD", start_year=2020, end_year=2020)
    assert report.total_releases == 12
    assert report.passed_count == 12
    assert report.failed_count == 0
    assert report.pass_rate == 100.0
    assert report.results[1].expected_utc.hour == 13  # Feb (EST)
    assert report.results[6].expected_utc.hour == 12  # Jul (EDT)


def test_nfp_proof_detects_summer_timezone_offset_error(tmp_path: Path) -> None:
    paths = Settings(data_dir=tmp_path / "kandela_nfp_bad").resolve_paths()
    paths.ensure_exists()
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    manager = ImportJobManager(paths=paths, store=store, catalog=catalog, registry=registry)

    from app.ingestion.nfp_verifier import list_nfp_release_dates

    nfp_2020 = [
        datetime(d.year, d.month, d.day, 0, 0, tzinfo=UTC)
        for d in list_nfp_release_dates(2020, 2020)
    ]
    bad_csv = tmp_path / "SYNTH_XAUUSD_BAD_JUL_2020.csv"
    _write_synthetic_nfp_csv(bad_csv, dates=nfp_2020, inject_est_error_month=7)

    catalog.create_import_job("job-nfp-bad", total_files=1)
    manager.run_import_job_sync(
        "job-nfp-bad",
        ImportJobRequest(
            files=[
                ImportFileConfig(
                    file_path=str(bad_csv),
                    symbol="XAUUSD",
                    source_timezone="America/New_York",
                    delimiter=";",
                    has_header=False,
                )
            ]
        ),
    )

    report = verify_nfp_releases(store, symbol="XAUUSD", start_year=2020, end_year=2020)
    assert report.passed_count == 11
    assert report.failed_count == 1
    jul_res = next(r for r in report.results if r.month == 7)
    assert jul_res.passed is False
    assert jul_res.detected_offset_minutes == 60


def test_nfp_release_schedule_2021_2026_bls_exceptions() -> None:
    from datetime import date

    from app.ingestion.nfp_verifier import list_nfp_release_dates

    dates_21_26 = list_nfp_release_dates(2021, 2026, max_date=date(2026, 11, 13))
    assert len(dates_21_26) == 70  # 2021-2026 thru Nov 2026 minus Oct 2025 BLS shutdown
    assert date(2025, 10, 3) not in dates_21_26
    assert date(2025, 11, 20) in dates_21_26
    assert date(2026, 2, 11) in dates_21_26
    assert date(2026, 7, 2) in dates_21_26


def test_nfp_proof_real_data_mode(request: pytest.FixtureRequest) -> None:
    """Real-data NFP alignment check across 2016-2020 (enabled via `--real-data`)."""
    run_real = bool(request.config.getoption("--real-data")) or (
        os.environ.get("KANDELA_NFP_REAL_DATA") == "1"
        or os.environ.get("ASTRA_NFP_REAL_DATA") == "1"
    )
    if not run_real:
        pytest.skip(
            "Real-data NFP proof runs under `--real-data` or KANDELA_NFP_REAL_DATA=1."
        )

    paths = Settings().resolve_paths()
    store = DuckDBMarketStore(paths.market_dir)
    assert store.resolve_glob_files(store.symbol_resolution_glob("XAUUSD", Timeframe.M1)), (
        "XAUUSD 1m Parquet partitions not found in configured data_dir."
    )

    report = verify_nfp_releases(store, symbol="XAUUSD", start_year=2016, end_year=2020)
    table = format_nfp_report_table(report)
    dst_hour_errors = [
        r for r in report.results if r.detected_offset_minutes in (-60, 60)
    ]
    assert report.pass_rate >= 80.0, (
        f"Real-data NFP alignment pass rate {report.pass_rate:.2f}% below 80.0%:\n{table}"
    )
    assert not dst_hour_errors, (
        f"Real-data NFP alignment had {len(dst_hour_errors)} DST-hour (+/-60m) errors:\n{table}"
    )
