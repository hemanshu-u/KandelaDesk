"""Tests for atomic, rollback-safe per-symbol market data purge."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.candles.cache import CandleCache
from app.core.config import Settings
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.ingestion.importer import ImportJobManager
from app.ingestion.models import ImportFileConfig, ImportJobRequest
from app.ingestion.purge import purge_symbol_market_data
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.replay.contracts import SpeedMode, StepUnit
from app.replay.models import ReplayLastPosition
from app.replay.repository import ReplayPositionRepository


def _seed_symbol(
    tmp_path: Path,
    *,
    symbol: str,
    csv_name: str,
    manager: ImportJobManager,
    base_price: float = 2100.0,
) -> Path:
    src = tmp_path / "src"
    src.mkdir(exist_ok=True)
    csv_path = src / csv_name
    csv_path.write_text(
        "time,open,high,low,close,volume\n"
        f"2024-03-04 10:00:00,{base_price:.4f},{base_price + 2:.4f},"
        f"{base_price - 1:.4f},{base_price + 1:.4f},10\n"
        f"2024-03-04 10:01:00,{base_price + 1:.4f},{base_price + 3:.4f},"
        f"{base_price:.4f},{base_price + 2:.4f},15\n"
        f"2024-03-04 10:01:00,{base_price + 1:.4f},{base_price + 5:.4f},"
        f"{base_price:.4f},{base_price + 4:.4f},12\n",
        encoding="utf-8",
    )
    job_id = f"job-{symbol.lower()}"
    manager._catalog.create_import_job(job_id, total_files=1)  # noqa: SLF001
    manager.run_import_job_sync(
        job_id,
        ImportJobRequest(
            files=[
                ImportFileConfig(
                    file_path=str(csv_path),
                    symbol=symbol,
                    source_timezone="UTC",
                    priority=200,
                )
            ]
        ),
    )
    return csv_path


def test_purge_symbol_removes_only_target_and_preserves_instruments_and_peers(
    tmp_path: Path,
) -> None:
    paths = Settings(data_dir=tmp_path / "kandela_data").resolve_paths()
    paths.ensure_exists()
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    settings_repo = SettingsRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    cache = CandleCache(paths.candle_cache_dir)
    replay_repo = ReplayPositionRepository(sqlite_mgr)
    manager = ImportJobManager(paths=paths, store=store, catalog=catalog, registry=registry)

    _seed_symbol(
        tmp_path, symbol="XAUUSD", csv_name="xau.csv", manager=manager, base_price=2100.0
    )
    _seed_symbol(
        tmp_path, symbol="EURUSD", csv_name="eur.csv", manager=manager, base_price=1.085
    )

    # Seed per-symbol cache, quarantine dir, replay position, and chart prefs for BOTH symbols
    for sym in ("XAUUSD", "EURUSD"):
        anchor = settings_repo.get_daily_candle_anchor()
        cpath = cache.cache_path(sym, Timeframe.H1, anchor, catalog.get_symbol_data_version(sym))
        cpath.parent.mkdir(parents=True, exist_ok=True)
        cpath.write_bytes(b"PAR1dummy")

        qdir = paths.quarantine_dir / sym
        qdir.mkdir(parents=True, exist_ok=True)
        (qdir / "sample.json").write_text("{}", encoding="utf-8")

        settings_repo.set_chart_symbol_prefs(symbol=sym, timeframe="1H")
        replay_repo.upsert(
            ReplayLastPosition(
                symbol=sym,
                cursor_utc=datetime(2024, 3, 4, 10, 0, tzinfo=UTC),
                replay_time_utc=datetime(2024, 3, 4, 10, 1, tzinfo=UTC),
                viewed_timeframe=Timeframe.M1,
                native_resolution=Timeframe.M1,
                speed=1.0,
                speed_mode=SpeedMode.BARS_PER_SEC,
                step_unit=StepUnit.NATIVE,
                data_version=catalog.get_symbol_data_version(sym),
                updated_at_utc=datetime(2024, 3, 4, 10, 1, tzinfo=UTC),
            )
        )

    res = purge_symbol_market_data(
        "XAUUSD",
        paths=paths,
        catalog=catalog,
        store=store,
        cache=cache,
    )
    assert res.had_any_data is True
    assert res.deleted_parquet_files >= 1
    assert res.deleted_cache_files == 1
    assert res.deleted_quarantine_files == 1
    assert res.removed_segments >= 1
    assert res.removed_sources == 1
    assert res.removed_quarantined_rows == 1
    assert res.cleared_replay_position is True
    assert res.cleared_chart_prefs is True
    assert res.data_version >= 3

    # XAUUSD disk + catalog artifacts are gone
    assert not store.symbol_dir("XAUUSD").exists()
    assert not cache.symbol_dir("XAUUSD").exists()
    assert not (paths.quarantine_dir / "XAUUSD").exists()
    assert catalog.has_symbol_state("XAUUSD") is False
    assert replay_repo.get("XAUUSD") is None
    assert settings_repo.get_chart_symbol_prefs("XAUUSD") is None

    # XAUUSD instrument registry record & alias preserved
    assert registry.get("XAUUSD") is not None
    assert registry.resolve_alias("GOLD") is not None

    # EURUSD remains completely intact
    assert store.symbol_all_files("EURUSD")
    assert cache.symbol_dir("EURUSD").exists()
    assert (paths.quarantine_dir / "EURUSD" / "sample.json").is_file()
    assert catalog.has_data_for_symbol("EURUSD") is True
    assert replay_repo.get("EURUSD") is not None
    assert settings_repo.get_chart_symbol_prefs("EURUSD") is not None

    # Second purge reports had_any_data=False
    second = purge_symbol_market_data(
        "XAUUSD",
        paths=paths,
        catalog=catalog,
        store=store,
        cache=cache,
    )
    assert second.had_any_data is False


def test_purge_symbol_rolls_back_filesystem_and_sqlite_on_failure(tmp_path: Path) -> None:
    paths = Settings(data_dir=tmp_path / "kandela_data").resolve_paths()
    paths.ensure_exists()
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    run_migrations(sqlite_mgr)
    store = DuckDBMarketStore(paths.market_dir)
    catalog = DataCatalogRepository(sqlite_mgr)
    settings_repo = SettingsRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    cache = CandleCache(paths.candle_cache_dir)
    replay_repo = ReplayPositionRepository(sqlite_mgr)
    manager = ImportJobManager(paths=paths, store=store, catalog=catalog, registry=registry)

    _seed_symbol(tmp_path, symbol="XAUUSD", csv_name="xau.csv", manager=manager)
    cpath = cache.cache_path(
        "XAUUSD",
        Timeframe.H1,
        settings_repo.get_daily_candle_anchor(),
        catalog.get_symbol_data_version("XAUUSD"),
    )
    cpath.parent.mkdir(parents=True, exist_ok=True)
    cpath.write_bytes(b"PAR1dummy")
    settings_repo.set_chart_symbol_prefs(symbol="XAUUSD", timeframe="1H")

    before_files = store.symbol_all_files("XAUUSD")
    before_ver = catalog.get_symbol_data_version("XAUUSD")
    assert len(before_files) >= 1

    def _boom() -> None:
        raise RuntimeError("Simulated SQLite crash before commit")

    with pytest.raises(RuntimeError, match="Simulated SQLite crash"):
        purge_symbol_market_data(
            "XAUUSD",
            paths=paths,
            catalog=catalog,
            store=store,
            cache=cache,
            pre_commit_hook=_boom,
        )

    # Both disk files AND SQLite rows must be restored intact
    assert store.symbol_all_files("XAUUSD") == before_files
    assert cpath.is_file()
    assert catalog.has_data_for_symbol("XAUUSD") is True
    assert settings_repo.get_chart_symbol_prefs("XAUUSD") is not None
    assert catalog.get_symbol_data_version("XAUUSD") == before_ver
    assert replay_repo.get("XAUUSD") is None


def test_delete_library_endpoint_purges_caches_and_returns_404_when_empty(
    client: TestClient,
    auth_headers: dict[str, str],
    tmp_path: Path,
) -> None:
    empty_res = client.delete("/api/v1/data/library/XAUUSD", headers=auth_headers)
    assert empty_res.status_code == 404

    csv_file = tmp_path / "xau_rest.csv"
    csv_file.write_text(
        "time,open,high,low,close,volume\n"
        "2024-03-04 10:00:00,2100.0,2102.0,2099.0,2101.0,10\n"
        "2024-03-04 10:05:00,2101.0,2103.0,2100.0,2102.0,15\n",
        encoding="utf-8",
    )
    job_res = client.post(
        "/api/v1/data/imports",
        headers=auth_headers,
        json={
            "files": [
                {"file_path": str(csv_file), "symbol": "XAUUSD", "source_timezone": "UTC"}
            ]
        },
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["job_id"]
    for _ in range(50):
        st = client.get(f"/api/v1/data/imports/{job_id}", headers=auth_headers)
        if st.json()["status"] == "completed":
            break

    # Trigger chart candle cache creation + chart prefs before deleting
    c_res = client.get("/api/v1/chart/candles?symbol=XAUUSD&timeframe=1H", headers=auth_headers)
    assert c_res.status_code == 200
    p_res = client.put(
        "/api/v1/settings/chart-prefs/XAUUSD",
        headers=auth_headers,
        json={"timeframe": "1H"},
    )
    assert p_res.status_code == 200

    del_res = client.delete("/api/v1/data/library/XAUUSD", headers=auth_headers)
    assert del_res.status_code == 200
    body = del_res.json()
    assert body["symbol"] == "XAUUSD"
    assert body["deleted_parquet_files"] >= 1
    assert body["deleted_cache_files"] >= 1
    assert body["removed_sources"] == 1
    assert body["cleared_chart_prefs"] is True

    assert client.delete("/api/v1/data/library/XAUUSD", headers=auth_headers).status_code == 404
