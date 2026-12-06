"""Tests for the 10 validation checks, quarantine, overlaps, seams, cancel & crash safety."""

from __future__ import annotations

import asyncio
import json
import math
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.core.config import Settings
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository
from app.ingestion.gap_reports import KnownGapAnnotation
from app.ingestion.importer import (
    ImportCancelledError,
    ImportJobManager,
    clean_orphaned_staging_dirs,
)
from app.ingestion.models import ImportFileConfig, ImportJobRequest
from app.ingestion.reconciler import reconcile_symbol_overlaps
from app.instruments.models import AssetClass, Instrument
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.file_provider import FileProvider
from app.validation.engine import (
    BarInputRow,
    StreamingSegmentValidator,
    export_validation_report_csv,
    export_validation_report_json,
)
from app.validation.models import IssueSeverity, IssueType


def _xau_instrument() -> Instrument:
    return Instrument(
        symbol="XAUUSD",
        display_name="Gold vs US Dollar",
        asset_class=AssetClass.METAL,
        digits=2,
        pip_size=0.1,
        tick_size=0.01,
        tick_value=1.0,
        contract_size=100.0,
        lot_min=0.01,
        lot_max=100.0,
        lot_step=0.01,
        base_currency="XAU",
        quote_currency="USD",
        margin_currency="USD",
    )


def _btc_instrument() -> Instrument:
    return Instrument(
        symbol="BTCUSD",
        display_name="Bitcoin vs US Dollar",
        asset_class=AssetClass.CRYPTO,
        digits=2,
        pip_size=1.0,
        tick_size=0.01,
        tick_value=0.01,
        contract_size=1.0,
        lot_min=0.001,
        lot_max=100.0,
        lot_step=0.001,
        base_currency="BTC",
        quote_currency="USD",
        margin_currency="USD",
    )


def _bar(
    idx: int,
    ts: datetime,
    o: float = 1900.0,
    h: float = 1901.0,
    lo: float = 1899.0,
    c: float = 1900.5,
    vol: float | None = 10.0,
    sp: float | None = 0.2,
) -> BarInputRow:
    return BarInputRow(
        row_number=idx,
        raw_time=ts.isoformat(),
        time_utc=ts,
        open=o,
        high=h,
        low=lo,
        close=c,
        volume=vol,
        spread=sp,
    )


def test_validation_checks_quarantine_and_classification() -> None:
    known_gap = KnownGapAnnotation(
        start_utc=datetime(2021, 1, 5, 10, 0, tzinfo=UTC),
        end_utc=datetime(2021, 1, 5, 10, 15, tzinfo=UTC),
        gap_seconds=900,
        source_file="gap.txt",
    )
    v = StreamingSegmentValidator(
        instrument=_xau_instrument(),
        native_resolution=Timeframe.M1,
        known_gaps=[known_gap],
        mixed_resolution=True,
    )

    t0 = datetime(2021, 1, 5, 0, 0, tzinfo=UTC)
    valid_rows = [
        v.process_row(_bar(1, t0, vol=0.0, sp=0.0)),
        # Duplicate exact (valid ignored silently or dedup) -> ignored
        v.process_row(_bar(2, t0, vol=0.0, sp=0.0)),
        # Conflicting duplicate OHLC (valid OHLC envelope, different close) -> quarantined
        v.process_row(_bar(3, t0, h=2000.0, c=1999.0, vol=0.0, sp=0.0)),
        # Out of order -> quarantined
        v.process_row(_bar(4, t0 - timedelta(minutes=1))),
        # Invalid OHLC high < low -> quarantined
        v.process_row(_bar(5, t0 + timedelta(minutes=1), o=1900.0, h=1895.0, lo=1899.0, c=1900.0)),
        # Invalid negative price -> quarantined
        v.process_row(_bar(6, t0 + timedelta(minutes=2), o=-10.0, h=10.0, lo=-10.0, c=5.0)),
        # NaN price -> quarantined
        v.process_row(_bar(7, t0 + timedelta(minutes=3), o=math.nan)),
        # Negative spread -> quarantined
        v.process_row(_bar(8, t0 + timedelta(minutes=4), sp=-0.5)),
    ]
    assert sum(1 for r in valid_rows if r) == 1

    # Feed 25 normal bars so median outlier baseline warms up, then inject flat streak + outlier
    cur = t0 + timedelta(minutes=1)
    for k in range(25):
        res = v.process_row(
            _bar(
                10 + k,
                cur + timedelta(minutes=k),
                o=1900.0 + k * 0.01,
                h=1900.2 + k * 0.01,
                lo=1899.8 + k * 0.01,
                c=1900.1 + k * 0.01,
                vol=0.0,
                sp=0.0 if k < 5 else 0.25,
            )
        )
        assert res is True

    # 10 zero-range candles starting at cur+25m
    for k in range(10):
        v.process_row(
            _bar(
                40 + k,
                cur + timedelta(minutes=25 + k),
                o=1901.0,
                h=1901.0,
                lo=1901.0,
                c=1901.0,
                vol=0.0,
                sp=0.25,
            )
        )

    # Known source gap match: 2021-01-05 10:00 -> 10:15
    v.process_row(_bar(60, datetime(2021, 1, 5, 10, 0, tzinfo=UTC), vol=0.0, sp=0.25))
    v.process_row(_bar(61, datetime(2021, 1, 5, 10, 15, tzinfo=UTC), vol=0.0, sp=0.25))

    # Price jump outlier (> 1.5% move and > 15x median) - kept, never deleted!
    outlier_bar = v.process_row(
        _bar(
            62,
            datetime(2021, 1, 5, 10, 16, tzinfo=UTC),
            o=1900.0,
            h=1960.0,
            lo=1899.0,
            c=1955.0,
            vol=0.0,
            sp=150.0,  # implausible spread > 5% of close
        )
    )
    assert outlier_bar is True

    summary = v.finalize()
    assert summary.quarantined_count == 6
    assert summary.has_spread is True
    assert summary.spread_from_utc == cur + timedelta(minutes=5)
    assert summary.has_volume is False

    issue_types = {i.type for i in summary.issues}
    assert IssueType.DUPLICATE_CONFLICT in issue_types
    assert IssueType.OUT_OF_ORDER in issue_types
    assert IssueType.INVALID_OHLC in issue_types
    assert IssueType.INVALID_PRICE in issue_types
    assert IssueType.SPREAD_NEGATIVE in issue_types
    assert IssueType.ZERO_RANGE_STREAK in issue_types
    assert IssueType.GAP_KNOWN_SOURCE in issue_types
    assert IssueType.PRICE_JUMP_OUTLIER in issue_types
    assert IssueType.SPREAD_IMPLAUSIBLE in issue_types
    assert IssueType.SPREAD_PARTIAL_ZERO in issue_types
    assert IssueType.ALL_ZERO_VOLUME in issue_types
    assert IssueType.MIXED_RESOLUTION_SPLIT in issue_types

    # Weekend gaps: expected on XAUUSD (metal), unexplained on BTCUSD (crypto 24/7)
    fri = datetime(2022, 1, 7, 21, 0, tzinfo=UTC)
    sun = datetime(2022, 1, 9, 23, 0, tzinfo=UTC)

    v_xau = StreamingSegmentValidator(instrument=_xau_instrument(), native_resolution=Timeframe.H1)
    v_xau.process_row(_bar(1, fri))
    v_xau.process_row(_bar(2, sun))
    res_xau = v_xau.finalize()
    assert all(i.severity != IssueSeverity.ERROR for i in res_xau.issues)
    assert all(i.type != IssueType.GAP_UNEXPLAINED for i in res_xau.issues)

    v_btc = StreamingSegmentValidator(instrument=_btc_instrument(), native_resolution=Timeframe.H1)
    v_btc.process_row(_bar(1, fri))
    v_btc.process_row(_bar(2, sun))
    res_btc = v_btc.finalize()
    assert any(i.type == IssueType.GAP_UNEXPLAINED for i in res_btc.issues)


def test_rounding_idempotency_priority_overlap_seams_and_exports(tmp_path: Path) -> None:
    paths = Settings(data_dir=tmp_path / "kandela").resolve_paths()
    paths.ensure_exists()
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    manager = ImportJobManager(paths=paths, store=store, catalog=catalog, registry=registry)

    src_low = tmp_path / "src_low.csv"
    src_high = tmp_path / "src_high.csv"

    # Source low: 10:00..10:04 with float tail on close (1651.2300000000002 -> 1651.23)
    src_low.write_text(
        "time,open,high,low,close\n"
        "2021-03-01 10:00:00,1650.10,1652.00,1650.00,1651.2300000000002\n"
        "2021-03-01 10:01:00,1651.23,1651.80,1651.00,1651.40\n"
        "2021-03-01 10:02:00,1651.40,1652.00,1651.20,1651.90\n",
        encoding="utf-8",
    )
    # Source high overlaps 10:01 & 10:02 and continues to 10:03 with different closes
    src_high.write_text(
        "time,open,high,low,close\n"
        "2021-03-01 10:01:00,1651.23,1651.85,1651.00,1651.55\n"
        "2021-03-01 10:02:00,1651.55,1652.10,1651.30,1652.05\n"
        "2021-03-01 10:03:00,1652.05,1652.50,1651.90,1652.40\n",
        encoding="utf-8",
    )

    catalog.create_import_job("job-1", total_files=2)
    manager.run_import_job_sync(
        "job-1",
        ImportJobRequest(
            files=[
                ImportFileConfig(
                    file_path=str(src_low),
                    symbol="XAUUSD",
                    source_name="low",
                    source_timezone="UTC",
                    priority=100,
                ),
                ImportFileConfig(
                    file_path=str(src_high),
                    symbol="XAUUSD",
                    source_name="high",
                    source_timezone="UTC",
                    priority=200,
                ),
            ]
        ),
    )

    # Re-importing identical file hash should skip idempotently
    catalog.create_import_job("job-2", total_files=1)
    rep2 = manager.run_import_job_sync(
        "job-2",
        ImportJobRequest(
            files=[ImportFileConfig(file_path=str(src_low), symbol="XAUUSD", source_timezone="UTC")]
        ),
    )
    assert rep2["files"][0]["status"] == "skipped_duplicate"

    async def _fetch_closes() -> list[float]:
        provider = FileProvider(store, catalog=catalog)
        bars = await provider.get_history(
            "XAUUSD",
            datetime(2021, 3, 1, 9, 0, tzinfo=UTC),
            datetime(2021, 3, 1, 11, 0, tzinfo=UTC),
            resolution=Timeframe.M1,
        )
        return [b.close for b in bars]

    # Higher priority (src_high) owns 10:01 & 10:02; src_low still owns 10:00 (rounded 1651.23)
    assert asyncio.run(_fetch_closes()) == [1651.23, 1651.55, 1652.05, 1652.40]

    # Flip src_low priority > src_high without re-importing
    sources = {s["name"]: s["id"] for s in catalog.list_sources_for_symbol("XAUUSD")}
    catalog.update_source_priority(sources["low"], 300)
    reconcile_symbol_overlaps(
        "XAUUSD",
        store=store,
        catalog=catalog,
        staging_root=paths.staging_dir,
    )
    assert asyncio.run(_fetch_closes()) == [1651.23, 1651.40, 1651.90, 1652.40]

    # Seams recorded across src_low and src_high
    seams = catalog.list_seams_for_symbol("XAUUSD")
    assert len(seams) == 1
    assert seams[0]["overlap_bars"] >= 1
    assert seams[0]["max_price_diff"] is not None

    # JSON and CSV report export helpers
    segs = [s.model_dump(mode="json") for s in catalog.get_segments_for_symbol("XAUUSD")]
    issues = catalog.list_issues(symbol="XAUUSD")
    json_out = export_validation_report_json(
        symbol="XAUUSD",
        segments=segs,
        issues=issues,
        seams=seams,
        quarantined_count=0,
    )
    parsed_json = json.loads(json_out)
    assert parsed_json["symbol"] == "XAUUSD"
    csv_out = export_validation_report_csv(issues)
    assert "severity,type,start_utc" in csv_out


def test_cancel_mid_import_and_crash_staging_cleanup(tmp_path: Path) -> None:
    paths = Settings(data_dir=tmp_path / "kandela").resolve_paths()
    paths.ensure_exists()
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    manager = ImportJobManager(paths=paths, store=store, catalog=catalog, registry=registry)

    # Simulate stale crash folder in staging_dir
    orphan = paths.staging_dir / "crashed-job-xyz"
    orphan.mkdir(parents=True)
    (orphan / "partial.parquet").write_bytes(b"corrupt")
    assert clean_orphaned_staging_dirs(paths.staging_dir) == 1
    assert not orphan.exists()

    # Cancel event active before commit -> zero Parquet committed, job cancelled
    csv_p = tmp_path / "cancel_me.csv"
    t0 = datetime(2022, 1, 1, 0, 0, tzinfo=UTC)
    lines = ["time,open,high,low,close"]
    for i in range(1500):
        dt = t0 + timedelta(minutes=i)
        lines.append(f"{dt.isoformat()},1800.0,1801.0,1799.0,1800.5")
    csv_p.write_text("\n".join(lines) + "\n", encoding="utf-8")

    ev = threading.Event()
    ev.set()
    catalog.create_import_job("job-cancel", total_files=1)
    with pytest.raises(ImportCancelledError):
        manager.run_import_job_sync(
            "job-cancel",
            ImportJobRequest(
                files=[
                    ImportFileConfig(
                        file_path=str(csv_p),
                        symbol="XAUUSD",
                        source_timezone="UTC",
                    )
                ]
            ),
            cancel_event=ev,
        )

    assert not (paths.market_dir / "XAUUSD").exists()
    job_rec = catalog.get_import_job("job-cancel")
    assert job_rec is not None
    assert job_rec["status"] == "cancelled"
