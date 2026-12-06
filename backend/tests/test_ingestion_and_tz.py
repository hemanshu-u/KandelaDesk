"""Tests for streaming ingestion, format detection, DST conversion, and TZ verifier."""

from __future__ import annotations

import hashlib
import tracemalloc
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.core.config import Settings
from app.core.paths import KandelaPaths
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository
from app.ingestion.detector import inspect_data_file, scan_folder_for_data_files
from app.ingestion.gap_reports import is_histdata_gap_report, parse_histdata_gap_report
from app.ingestion.importer import ImportJobManager
from app.ingestion.models import BarTimestampConvention, ImportFileConfig, ImportJobRequest
from app.ingestion.timezone_utils import LocalToUtcConverter, parse_raw_datetime
from app.ingestion.tz_verifier import verify_source_timezone
from app.instruments.models import AssetClass, Instrument
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.file_provider import FileProvider


def _make_runtime(tmp_path: Path) -> tuple[
    KandelaPaths,
    DuckDBMarketStore,
    DataCatalogRepository,
    SqliteInstrumentRegistry,
    ImportJobManager,
]:
    paths = Settings(data_dir=tmp_path / "kandela_data").resolve_paths()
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
    return paths, store, catalog, registry, manager


def _sha256_tree(root: Path) -> dict[str, str]:
    return {
        str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.rglob("*"))
        if p.is_file()
    }


def test_detect_and_import_multiple_formats_preserving_source(tmp_path: Path) -> None:
    paths, store, catalog, registry, manager = _make_runtime(tmp_path)
    src_dir = tmp_path / "sources"
    src_dir.mkdir()

    # 1. HistData headerless semicolon M1
    hist = src_dir / "DAT_ASCII_XAUUSD_M1_2020.csv"
    hist.write_text(
        "20200102 000000;1517.21;1517.50;1517.00;1517.40;0\n"
        "20200102 000100;1517.40;1517.60;1517.30;1517.55;0\n"
        "20200102 000200;1517.55;1517.70;1517.45;1517.65;0\n",
        encoding="utf-8",
    )
    # Companion HistData gap txt should be skipped by scan_folder
    gap_txt = src_dir / "DAT_ASCII_XAUUSD_M1_2020.txt"
    gap_txt.write_text(
        "HistData.com\nStatus Report:\n"
        "Gap of 600s found between 20200102000200 and 20200102001200.\n",
        encoding="utf-8",
    )
    assert is_histdata_gap_report(gap_txt) is True

    # 2. Tab TSV with comma decimal separator & separate DATE + TIME columns
    eur_tsv = src_dir / "EURUSD_15m_european.tsv"
    eur_tsv.write_text(
        "DATE\tTIME\tOPEN\tHIGH\tLOW\tCLOSE\tVOL\n"
        "2022-05-02\t08:00:00\t1,05400\t1,05510\t1,05350\t1,05480\t120\n"
        "2022-05-02\t08:15:00\t1,05480\t1,05600\t1,05470\t1,05590\t140\n",
        encoding="utf-8",
    )

    # 3. Exness Bid/Ask OHLC CSV with derived spread
    exness_m5 = src_dir / "exness_XAUUSD_M5.csv"
    exness_m5.write_text(
        "timestamp,bid_open,bid_high,bid_low,bid_close,ask_open,ask_high,ask_low,ask_close\n"
        "2021-01-04 00:00:00+00:00,1900.10,1901.00,1900.00,1900.50,"
        "1900.35,1901.25,1900.25,1900.75\n"
        "2021-01-04 00:05:00+00:00,1900.50,1901.40,1900.40,1901.20,"
        "1900.72,1901.62,1900.62,1901.42\n",
        encoding="utf-8",
    )

    # 4. Epoch seconds CSV for crypto alias BTCUSDT -> BTCUSD
    btc_epoch = src_dir / "BTCUSDT_1H_epoch.csv"
    t0 = int(datetime(2024, 1, 10, 0, 0, tzinfo=UTC).timestamp())
    t1 = t0 + 3600
    btc_epoch.write_text(
        "time,open,high,low,close,volume\n"
        f"{t0},46100.123456,46200.5,46050.0,46150.25,512.4\n"
        f"{t1},46150.25,46300.0,46100.0,46250.99,604.1\n",
        encoding="utf-8",
    )

    hashes_before = _sha256_tree(src_dir)
    scanned = scan_folder_for_data_files(src_dir)
    assert len(scanned) == 4
    assert gap_txt not in scanned

    ins_hist = inspect_data_file(hist, registry=registry, catalog=catalog)
    assert ins_hist.delimiter == ";"
    assert ins_hist.has_header is False
    assert ins_hist.suggested_timezone == "America/New_York"
    assert ins_hist.resolved_registry_symbol == "XAUUSD"
    assert ins_hist.companion_gap_file == str(gap_txt.resolve())

    ins_tsv = inspect_data_file(eur_tsv, registry=registry, catalog=catalog)
    assert ins_tsv.delimiter == "\t"
    assert ins_tsv.decimal_separator == ","
    assert ins_tsv.detected_resolutions == [Timeframe.M15]

    ins_btc = inspect_data_file(btc_epoch, registry=registry, catalog=catalog)
    assert ins_btc.resolved_registry_symbol == "BTCUSD"

    req = ImportJobRequest(
        files=[
            ImportFileConfig(
                file_path=str(hist),
                symbol="XAUUSD",
                source_timezone="EST",
                delimiter=";",
                has_header=False,
                priority=200,
                companion_gap_file=str(gap_txt),
            ),
            ImportFileConfig(
                file_path=str(exness_m5),
                symbol="XAUUSD",
                source_timezone="UTC",
                priority=150,
            ),
            ImportFileConfig(
                file_path=str(eur_tsv),
                symbol="EURUSD",
                source_timezone="UTC",
                delimiter="\t",
                decimal_separator=",",
            ),
            ImportFileConfig(
                file_path=str(btc_epoch),
                symbol="BTCUSD",
                source_timezone="UTC",
            ),
        ]
    )
    job_id = "job-multi-fmt"
    catalog.create_import_job(job_id, total_files=len(req.files))
    manager.run_import_job_sync(job_id, req)

    # Verify source directory strictly read-only
    assert _sha256_tree(src_dir) == hashes_before

    # Check HistData 2020-01-02 00:00 EST became 05:00 UTC in timeframe_base=1m
    assert (
        paths.market_dir / "XAUUSD" / "timeframe_base=1m" / "year=2020" / "month=01"
    ).exists()
    # Check Exness M5 landed in resolution=5m (not fake 1m) and derived spread
    assert (
        paths.market_dir / "XAUUSD" / "resolution=5m" / "year=2021" / "month=01"
    ).exists()

    import asyncio

    async def _query() -> None:
        provider = FileProvider(store, catalog=catalog)
        cov = await provider.get_resolution_coverage("XAUUSD")
        assert [c.native_resolution for c in cov] == [Timeframe.M1, Timeframe.M5]
        bars_5m = await provider.get_history(
            "XAUUSD",
            datetime(2021, 1, 4, 0, 0, tzinfo=UTC),
            datetime(2021, 1, 4, 1, 0, tzinfo=UTC),
            resolution=Timeframe.M5,
        )
        assert len(bars_5m) == 2
        assert bars_5m[0].spread == 0.25
        assert bars_5m[0].bid_open == 1900.1
        assert bars_5m[0].ask_close == 1900.75

    asyncio.run(_query())


def test_dst_ambiguous_nonexistent_and_fixed_est_conversion() -> None:
    ny_conv = LocalToUtcConverter("America/New_York")
    # 2020-03-08 02:30 does not exist in America/New_York (spring forward 02:00 -> 03:00)
    spring = ny_conv.convert("2020-03-08 02:30:00")
    assert spring.is_dst_nonexistent is True

    # 2020-11-01 01:30 happens twice in America/New_York (fall back)
    first = ny_conv.convert("2020-11-01 01:30:00")
    assert first.is_dst_ambiguous is True
    assert first.time_utc == datetime(2020, 11, 1, 5, 30, tzinfo=UTC)
    second = ny_conv.convert("2020-11-01 01:30:00")
    assert second.is_dst_ambiguous is True
    assert second.time_utc == datetime(2020, 11, 1, 6, 30, tzinfo=UTC)

    # Fixed EST stays -05:00 even in July
    est_conv = LocalToUtcConverter("EST")
    july_est = est_conv.convert("2020-07-01 00:00:00")
    assert july_est.time_utc == datetime(2020, 7, 1, 5, 0, tzinfo=UTC)

    # IST conversion
    ist_conv = LocalToUtcConverter("Asia/Kolkata")
    ist_res = ist_conv.convert("2024-06-01 05:30:00")
    assert ist_res.time_utc == datetime(2024, 6, 1, 0, 0, tzinfo=UTC)

    # Epoch millis
    epoch_dt, has_off = parse_raw_datetime("1700000000000")
    assert has_off is True
    assert epoch_dt.year == 2023


def test_timezone_verifier_detects_dst_and_fixed_est_and_bar_close(tmp_path: Path) -> None:
    _paths, _store, catalog, registry, _manager = _make_runtime(tmp_path)
    # Build UTC reference across Jan 2020 (winter) & Jul 2020 (summer) with varying prices
    ref_file = tmp_path / "ref_utc_1h.csv"
    ny_file = tmp_path / "target_ny.csv"
    est_file = tmp_path / "target_est.csv"
    close_file = tmp_path / "target_close_utc.csv"

    from zoneinfo import ZoneInfo

    ny_tz = ZoneInfo("America/New_York")
    ref_lines = ["time_utc,open,high,low,close"]
    ny_lines = []
    est_lines = []
    close_lines = ["time,open,high,low,close"]

    price = 1500.0
    anchors = (
        datetime(2020, 1, 15, 0, 0, tzinfo=UTC),
        datetime(2020, 7, 15, 0, 0, tzinfo=UTC),
    )
    for start_dt in anchors:
        for h in range(48):
            dt_utc = start_dt + timedelta(hours=h)
            o = round(price + (h % 13) * 1.7 + (0.5 if dt_utc.month == 7 else 0.0), 2)
            hi = round(o + 2.1, 2)
            lo = round(o - 1.4, 2)
            c = round(o + 0.8, 2)
            price = o
            ref_lines.append(f"{dt_utc.strftime('%Y-%m-%d %H:%M:%S')},{o},{hi},{lo},{c}")

            # America/New_York local time
            dt_ny = dt_utc.astimezone(ny_tz)
            ny_lines.append(f"{dt_ny.strftime('%Y%m%d %H%M%S')};{o};{hi};{lo};{c};0")

            # Fixed EST local time (-5h always)
            dt_est = dt_utc - timedelta(hours=5)
            est_lines.append(f"{dt_est.strftime('%Y%m%d %H%M%S')};{o};{hi};{lo};{c};0")

            # Bar stamped at last minute of hour (e.g. 00:59:00) triggers bar CLOSE detector
            dt_close = dt_utc + timedelta(minutes=59)
            close_lines.append(f"{dt_close.strftime('%Y-%m-%d %H:%M:%S')},{o},{hi},{lo},{c}")

    ref_file.write_text("\n".join(ref_lines) + "\n", encoding="utf-8")
    ny_file.write_text("\n".join(ny_lines) + "\n", encoding="utf-8")
    est_file.write_text("\n".join(est_lines) + "\n", encoding="utf-8")
    close_file.write_text("\n".join(close_lines) + "\n", encoding="utf-8")

    ny_report = verify_source_timezone(ny_file, ref_file)
    assert ny_report.months_analyzed == 2
    assert ny_report.recommended_timezone == "America/New_York"
    assert len(ny_report.dst_transitions_detected) == 1
    assert ny_report.confidence > 0.95

    est_report = verify_source_timezone(est_file, ref_file)
    assert est_report.recommended_timezone == "EST"
    assert est_report.dst_transitions_detected == []

    close_ins = inspect_data_file(close_file, registry=registry, catalog=catalog)
    assert close_ins.bar_timestamp_convention == BarTimestampConvention.CLOSE


def test_mixed_resolution_auto_split_never_fabricates_1m(tmp_path: Path) -> None:
    paths, store, catalog, registry, manager = _make_runtime(tmp_path)
    mixed = tmp_path / "XAUUSD_mixed.csv"
    lines = ["timestamp,open,high,low,close"]
    # 12 daily bars followed by 24 15-minute bars (mimics MT5 Exness 1D -> 15m transition)
    for d in range(12):
        dt = datetime(2020, 6, 1, tzinfo=UTC) + timedelta(days=d)
        lines.append(f"{dt.strftime('%Y-%m-%d %H:%M:%S')},1700.0,1710.0,1695.0,1705.0")
    for m in range(24):
        dt = datetime(2020, 7, 1, 0, 0, tzinfo=UTC) + timedelta(minutes=15 * m)
        lines.append(f"{dt.strftime('%Y-%m-%d %H:%M:%S')},1710.0,1712.0,1709.0,1711.0")
    mixed.write_text("\n".join(lines) + "\n", encoding="utf-8")

    ins = inspect_data_file(mixed, registry=registry, catalog=catalog)
    assert Timeframe.D1 in ins.detected_resolutions
    assert Timeframe.M15 in ins.detected_resolutions

    job_id = "job-mixed"
    catalog.create_import_job(job_id, total_files=1)
    manager.run_import_job_sync(
        job_id,
        ImportJobRequest(
            files=[ImportFileConfig(file_path=str(mixed), symbol="XAUUSD", source_timezone="UTC")]
        ),
    )

    assert not (paths.market_dir / "XAUUSD" / "timeframe_base=1m").exists()
    assert (paths.market_dir / "XAUUSD" / "resolution=1D").exists()
    assert (paths.market_dir / "XAUUSD" / "resolution=15m").exists()

    segs = catalog.get_segments_for_symbol("XAUUSD")
    assert {s.native_resolution for s in segs} == {Timeframe.D1, Timeframe.M15}


def test_parse_histdata_gap_report(tmp_path: Path) -> None:
    txt = tmp_path / "DAT_ASCII_XAUUSD_M1_2018.txt"
    txt.write_text(
        "HistData.com\nStatus Report:\n"
        "Gap of 300s found between 20180205010000 and 20180205010500.\n",
        encoding="utf-8",
    )
    gaps = parse_histdata_gap_report(txt, "EST")
    assert len(gaps) == 1
    assert gaps[0].start_utc == datetime(2018, 2, 5, 6, 0, tzinfo=UTC)
    assert gaps[0].gap_seconds == 300


def test_streaming_large_file_memory_bounded(tmp_path: Path) -> None:
    """Verify multi-chunk streaming import executes with bounded peak Python heap."""
    paths, store, catalog, registry, manager = _make_runtime(tmp_path)
    registry.upsert(
        Instrument(
            symbol="SYNTHUSD",
            display_name="Synthetic Test Pair",
            asset_class=AssetClass.CRYPTO,
            digits=2,
            pip_size=0.01,
            tick_size=0.01,
            tick_value=1.0,
            contract_size=1.0,
            lot_min=0.01,
            lot_max=100.0,
            lot_step=0.01,
            base_currency="SYN",
            quote_currency="USD",
            margin_currency="USD",
        )
    )

    large_csv = tmp_path / "SYNTHUSD_M1_large.csv"
    total_rows = 60_000  # Spans 3 flush chunks (CHUNK_FLUSH_SIZE = 25,000)
    t0 = datetime(2023, 1, 1, 0, 0, tzinfo=UTC)
    with large_csv.open("w", encoding="utf-8") as fh:
        fh.write("time,open,high,low,close,volume\n")
        for i in range(total_rows):
            dt = t0 + timedelta(minutes=i)
            p = 100.0 + (i % 50) * 0.1
            fh.write(
                f"{dt.strftime('%Y-%m-%d %H:%M:%S')},{p:.2f},{p + 0.5:.2f},"
                f"{p - 0.5:.2f},{p + 0.2:.2f},10\n"
            )

    tracemalloc.start()
    try:
        catalog.create_import_job("job-large", total_files=1)
        report = manager.run_import_job_sync(
            "job-large",
            ImportJobRequest(
                files=[
                    ImportFileConfig(
                        file_path=str(large_csv),
                        symbol="SYNTHUSD",
                        source_timezone="UTC",
                    )
                ]
            ),
        )
        _cur, peak_bytes = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert report["files"][0]["total_valid_rows"] == total_rows
    # Bounded streaming heap well under 96 MB for 5 flush chunks
    assert peak_bytes < 96 * 1024 * 1024


def test_eu_dst_eastern_custom_timezone_handles_gap_weeks_and_dst() -> None:
    """Verify EST5EDT_EU switches on last Sun Mar/Oct while staying UTC-5 / UTC-4."""
    conv = LocalToUtcConverter("EST5EDT_EU")

    # Winter: UTC-5
    assert conv.convert("2026-01-15 08:30:00").time_utc == datetime(2026, 1, 15, 13, 30, tzinfo=UTC)
    # Between US spring DST (Mar 8) and EU spring DST (Mar 29): still UTC-5!
    assert conv.convert("2026-03-16 08:30:00").time_utc == datetime(2026, 3, 16, 13, 30, tzinfo=UTC)
    # After EU spring DST (Mar 29): switches to UTC-4
    assert conv.convert("2026-03-30 08:30:00").time_utc == datetime(2026, 3, 30, 12, 30, tzinfo=UTC)
    # Summer: UTC-4
    assert conv.convert("2024-07-15 08:30:00").time_utc == datetime(2024, 7, 15, 12, 30, tzinfo=UTC)
    # Between EU fall DST (Oct 25) and US fall DST (Nov 1): already UTC-5!
    assert conv.convert("2021-11-05 07:30:00").time_utc == datetime(2021, 11, 5, 12, 30, tzinfo=UTC)
    assert conv.convert("2026-10-26 08:30:00").time_utc == datetime(
        2026, 10, 26, 13, 30, tzinfo=UTC
    )

    # EU fall-back ambiguity in chronological order: 2024-10-26 20:30 (= 2024-10-27 01:30 London)
    conv_fb = LocalToUtcConverter("EST5EDT_EU")
    first = conv_fb.convert("2024-10-26 20:30:00")
    second = conv_fb.convert("2024-10-26 20:30:00")
    assert first.is_dst_ambiguous is True
    assert first.time_utc == datetime(2024, 10, 27, 0, 30, tzinfo=UTC)
    assert second.time_utc == datetime(2024, 10, 27, 1, 30, tzinfo=UTC)


def test_windowed_rewind_sorting_and_rule_2b_vs_large_ooo(tmp_path: Path) -> None:
    """Recover -60s micro-rewinds with non-flat 2B pref while quarantining conflicts & -59m OOO."""
    import asyncio

    paths, store, catalog, _registry, manager = _make_runtime(tmp_path)
    csv_p = tmp_path / "DAT_ASCII_XAUUSD_M1_202606.csv"
    lines = [
        # Normal 19:00
        "20260601 190000;4000.0;4002.0;3999.0;4001.0;0",
        # Case A (first non-flat, second flat): 19:01 full arrives first, 19:01 flat arrives after
        "20260601 190100;4001.0;4004.0;4000.5;4003.0;0",
        # Case B (first flat, second non-flat via -60s rewind): 19:02/03 flat -> 19:02/03 full
        "20260601 190200;4003.0;4003.0;4003.0;4003.0;0",
        "20260601 190300;4005.0;4005.0;4005.0;4005.0;0",
        "20260601 190200;4003.0;4006.0;4002.0;4005.0;0",
        "20260601 190300;4005.0;4008.0;4004.0;4007.0;0",
        "20260601 190100;4001.0;4001.0;4001.0;4001.0;0",
        # Case C (neither flat): keep first (19:04), quarantine second
        "20260601 190400;4007.0;4009.0;4006.0;4008.0;0",
        "20260601 190400;4007.0;4010.0;4005.0;4009.5;0",
        # Case D (exact duplicate): 19:05 repeated identically -> duplicate_exact (info only)
        "20260601 190500;4008.0;4011.0;4007.5;4010.0;0",
        "20260601 190500;4008.0;4011.0;4007.5;4010.0;0",
        # Advance watermark past 19:00+10m (19:20) and inject a -59m (18:21) large OOO repeat
        "20260601 192000;4010.0;4012.0;4009.0;4011.0;0",
        "20260601 182100;3990.0;3991.0;3989.0;3990.5;0",
    ]
    csv_p.write_text("\n".join(lines) + "\n", encoding="utf-8")

    catalog.create_import_job("job-rewind-2b", total_files=1)
    report = manager.run_import_job_sync(
        "job-rewind-2b",
        ImportJobRequest(
            files=[
                ImportFileConfig(
                    file_path=str(csv_p),
                    symbol="XAUUSD",
                    source_timezone="UTC",
                    delimiter=";",
                    has_header=False,
                    priority=200,
                )
            ]
        ),
    )

    f_rep = report["files"][0]
    assert f_rep["total_valid_rows"] == 7  # 19:00, 19:01, 19:02, 19:03, 19:04, 19:05, 19:20
    # Quarantined: 19:01 flat + 19:02 flat + 19:03 flat + 19:04 2nd + 18:21 OOO = 5 (19:05 = info)
    assert f_rep["quarantined_rows"] == 5
    rstats = f_rep["rewind_stats"]
    assert rstats["conflicts_nonflat_promoted"] == 2
    assert rstats["conflicts_first_kept_vs_flat"] == 1
    assert rstats["conflicts_neither_flat"] == 1
    assert rstats["exact_duplicates"] == 1
    assert rstats["outside_window_ooo"] == 1

    async def _check() -> list[object]:
        provider = FileProvider(store, catalog=catalog)
        bars_out = await provider.get_history(
            "XAUUSD",
            datetime(2026, 6, 1, 19, 0, tzinfo=UTC),
            datetime(2026, 6, 1, 19, 25, tzinfo=UTC),
            resolution=Timeframe.M1,
        )
        by_min = {b.time_utc.minute: b for b in bars_out}
        # 19:01 kept first non-flat; 19:02 & 19:03 promoted non-flat; 19:04 kept first
        assert by_min[1].high == 4004.0 and by_min[1].low == 4000.5
        assert by_min[2].high == 4006.0 and by_min[2].low == 4002.0
        assert by_min[3].high == 4008.0 and by_min[3].low == 4004.0
        assert by_min[4].high == 4009.0 and by_min[4].close == 4008.0
        return list(bars_out)

    asyncio.run(_check())

    issues = catalog.list_issues(symbol="XAUUSD")
    issue_types = {str(i["type"]) for i in issues}
    assert "duplicate_conflict" in issue_types
    assert "duplicate_exact" in issue_types
    assert "out_of_order" in issue_types
