"""Tests for Instrument model, JSON presets file, and SqliteInstrumentRegistry."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core.errors import ConflictError
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.instruments import (
    AssetClass,
    Instrument,
    SqliteInstrumentRegistry,
    load_instrument_presets,
)


@pytest.fixture()
def registry(tmp_path: Path) -> SqliteInstrumentRegistry:
    mgr = SQLiteConnectionManager(tmp_path / "db" / "instruments.db")
    run_migrations(mgr)
    return SqliteInstrumentRegistry(mgr)


def test_presets_json_contains_expected_instruments() -> None:
    presets = load_instrument_presets()
    symbols = {p.symbol for p in presets}
    assert {"XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "US30", "NAS100", "BTCUSD"} <= symbols


def test_registry_crud_and_alias_resolution(registry: SqliteInstrumentRegistry) -> None:
    assert registry.list() == []
    assert registry.get("EURUSD") is None

    eurusd = Instrument(
        symbol="EURUSD",
        display_name="Euro vs US Dollar",
        asset_class=AssetClass.FOREX,
        digits=5,
        pip_size=0.0001,
        tick_size=0.00001,
        tick_value=1.0,
        contract_size=100000.0,
        lot_min=0.01,
        lot_max=100.0,
        lot_step=0.01,
        base_currency="EUR",
        quote_currency="USD",
        margin_currency="EUR",
        broker_aliases=["EURUSD.m", "EUR/USD"],
    )
    registry.upsert(eurusd)

    loaded = registry.get("EURUSD")
    assert loaded is not None
    assert loaded.display_name == "Euro vs US Dollar"
    assert loaded.margin_mode.value == "standard"
    assert loaded.broker_aliases == ["EURUSD.m", "EUR/USD"]

    # Case-insensitive canonical and alias resolution
    assert registry.resolve_alias("eurusd") == loaded
    assert registry.resolve_alias("EURUSD.M") == loaded
    assert registry.resolve_alias("eur/usd") == loaded
    assert registry.resolve_alias("UNKNOWN") is None

    # Update replaces alias set cleanly
    updated = eurusd.model_copy(update={"digits": 4, "broker_aliases": ["EURUSD_PRO"]})
    registry.upsert(updated)
    assert registry.resolve_alias("EURUSD.m") is None
    assert registry.resolve_alias("EURUSD_PRO") == updated

    assert registry.delete("EURUSD") is True
    assert registry.delete("EURUSD") is False
    assert registry.get("EURUSD") is None
    assert registry.resolve_alias("EURUSD_PRO") is None


def test_registry_seed_presets_and_alias_conflict(registry: SqliteInstrumentRegistry) -> None:
    seeded = registry.seed_presets()
    assert seeded == 7
    assert registry.seed_presets() == 0

    gold = registry.resolve_alias("XAUUSD.m")
    assert gold is not None
    assert gold.symbol == "XAUUSD"

    custom = Instrument(
        symbol="CUSTOM_GOLD",
        display_name="Custom Gold",
        asset_class=AssetClass.METAL,
        digits=2,
        pip_size=0.1,
        tick_size=0.01,
        tick_value=1.0,
        contract_size=100.0,
        lot_min=0.01,
        lot_max=50.0,
        lot_step=0.01,
        base_currency="XAU",
        quote_currency="USD",
        margin_currency="USD",
        broker_aliases=["XAUUSD.m"],
    )
    with pytest.raises(ConflictError):
        registry.upsert(custom)
