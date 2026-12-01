"""Unit tests for Phase 4A engine Decimal math, conversion, margin, and logs."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from app.engine.contracts import OrderSide
from app.engine.conversion import FixedRateProvider
from app.engine.errors import EngineConfigError, EngineError, EngineErrorCode
from app.engine.events import EquityRecorder, EventLog
from app.engine.margin import StandardMarginModel, get_margin_model
from app.engine.models import (
    AccountConfig,
    EventType,
    InstrumentSpec,
    coerce_decimal,
)
from app.engine.pricing import (
    ZeroSpread,
    calculate_raw_pnl_quote,
    is_valid_lot,
    pip_value_quote,
    price_to_pips,
    price_to_ticks,
    quantize_lot,
    quantize_price,
)
from app.instruments import AssetClass, Instrument, MarginMode, load_instrument_presets


def _presets_map() -> dict[str, InstrumentSpec]:
    return {
        inst.symbol: InstrumentSpec.from_instrument(inst)
        for inst in load_instrument_presets()
    }


def test_decimal_quantization_and_zero_float_tails() -> None:
    specs = _presets_map()
    xau = specs["XAUUSD"]
    eur = specs["EURUSD"]

    assert coerce_decimal(0.1) + coerce_decimal(0.2) == Decimal("0.3")
    assert quantize_price(Decimal("2000.125"), xau) == Decimal("2000.13")
    assert quantize_price(Decimal("1.10005"), eur) == Decimal("1.10005")
    assert quantize_lot(Decimal("0.014"), xau) == Decimal("0.01")
    assert quantize_lot(Decimal("0.016"), xau) == Decimal("0.02")

    assert is_valid_lot(Decimal("0.01"), xau) is True
    assert is_valid_lot(Decimal("0.015"), xau) is False
    assert is_valid_lot(Decimal("0.005"), xau) is False
    assert is_valid_lot(xau.lot_max + xau.lot_step, xau) is False

    spread = ZeroSpread()
    assert spread.get_spread(xau, Decimal("2000.129")) == Decimal("0")
    assert spread.get_bid_ask(xau, Decimal("2000.125")) == (
        Decimal("2000.13"),
        Decimal("2000.13"),
    )


def test_pnl_and_pip_tick_helpers_across_presets() -> None:
    specs = _presets_map()
    cfg_usd = AccountConfig(starting_balance=Decimal("10000"), currency="USD")
    xau = specs["XAUUSD"]
    eur = specs["EURUSD"]
    jpy = specs["USDJPY"]

    # XAUUSD 1 lot long 2000 -> 2010 = +$1,000.00
    xau_1lot = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("2000.00"),
        exit_price=Decimal("2010.00"),
        volume=Decimal("1.00"),
        contract_size=xau.contract_size,
    )
    assert cfg_usd.quantize_money(xau_1lot) == Decimal("1000.00")

    # XAUUSD 0.01 lot long 2000 -> 2010 = +$10.00
    xau_micro = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("2000.00"),
        exit_price=Decimal("2010.00"),
        volume=Decimal("0.01"),
        contract_size=xau.contract_size,
    )
    assert cfg_usd.quantize_money(xau_micro) == Decimal("10.00")

    # XAUUSD short 2010 -> 2000 = +$1,000.00, losing short 2000 -> 2010 = -$1,000.00
    assert (
        cfg_usd.quantize_money(
            calculate_raw_pnl_quote(
                side=OrderSide.SELL,
                open_price=Decimal("2010.00"),
                exit_price=Decimal("2000.00"),
                volume=Decimal("1.00"),
                contract_size=xau.contract_size,
            )
        )
        == Decimal("1000.00")
    )
    assert (
        cfg_usd.quantize_money(
            calculate_raw_pnl_quote(
                side=OrderSide.SELL,
                open_price=Decimal("2000.00"),
                exit_price=Decimal("2010.00"),
                volume=Decimal("1.00"),
                contract_size=xau.contract_size,
            )
        )
        == Decimal("-1000.00")
    )

    # EURUSD 1 lot +10 pips = +$100.00
    eur_pnl = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("1.10000"),
        exit_price=Decimal("1.10100"),
        volume=Decimal("1.00"),
        contract_size=eur.contract_size,
    )
    assert cfg_usd.quantize_money(eur_pnl) == Decimal("100.00")
    assert price_to_pips(Decimal("0.00100"), eur) == Decimal("10")
    assert price_to_ticks(Decimal("0.00100"), eur) == Decimal("100")
    assert pip_value_quote(Decimal("1.00"), eur) == Decimal("10.0000")

    # USDJPY 1 lot +100 pips (150.00 -> 151.00) = 100,000 JPY = $666.67 at USDJPY=150
    jpy_raw = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("150.000"),
        exit_price=Decimal("151.000"),
        volume=Decimal("1.00"),
        contract_size=jpy.contract_size,
    )
    assert jpy_raw == Decimal("100000.000")
    assert price_to_pips(Decimal("1.000"), jpy) == Decimal("100")


def test_fixed_rate_conversion_inverse_triangulation_and_missing_error() -> None:
    cfg_usd = AccountConfig(starting_balance=Decimal("10000"), currency="USD")
    provider = FixedRateProvider({"USDJPY": "150", "EUR/USD": "1.10"})

    assert provider.has_rate("USD", "USD") is True
    assert provider.has_rate("JPY", "USD") is True
    assert provider.has_rate("USD", "JPY") is True
    assert provider.has_rate("JPY", "EUR") is True
    assert provider.has_rate("CHF", "USD") is False

    # Exact rational inverse division: 15000 / 150 == 100.00 exact (no .999999 tail)
    assert provider.convert(Decimal("15000"), "JPY", "USD") == Decimal("100")
    assert cfg_usd.quantize_money(provider.convert(Decimal("100000"), "JPY", "USD")) == Decimal(
        "666.67"
    )

    # 2-hop triangulation JPY -> USD -> EUR
    converted_eur = provider.convert(Decimal("100000"), "JPY", "EUR")
    assert cfg_usd.quantize_money(converted_eur) == Decimal("606.06")

    # Missing currency fails explicitly, never guesses
    with pytest.raises(EngineError) as exc_info:
        provider.convert(Decimal("100"), "CHF", "USD")
    assert exc_info.value.code == EngineErrorCode.MISSING_CONVERSION_RATE

    # Roundtrip serialization
    restored = FixedRateProvider.from_dict(provider.to_dict())
    assert restored.convert(Decimal("15000"), "JPY", "USD") == Decimal("100")


def test_standard_margin_across_leverages_and_currencies() -> None:
    specs = _presets_map()
    xau = specs["XAUUSD"]
    eur = specs["EURUSD"]
    jpy = specs["USDJPY"]
    model = get_margin_model(MarginMode.STANDARD)
    assert isinstance(model, StandardMarginModel)

    converter = FixedRateProvider({"USDJPY": "150"})
    cfg = AccountConfig(starting_balance=Decimal("50000"), currency="USD")

    for leverage, expected_xau in (
        (1, Decimal("200000.00")),
        (100, Decimal("2000.00")),
        (500, Decimal("400.00")),
        (5000, Decimal("40.00")),
    ):
        margin = model.required_margin_account(
            spec=xau,
            side=OrderSide.BUY,
            volume=Decimal("1.00"),
            price=Decimal("2000.00"),
            leverage=leverage,
            account_currency="USD",
            converter=converter,
        )
        assert cfg.quantize_money(margin) == expected_xau

    eur_margin = model.required_margin_account(
        spec=eur,
        side=OrderSide.BUY,
        volume=Decimal("1.00"),
        price=Decimal("1.10000"),
        leverage=100,
        account_currency="USD",
        converter=converter,
    )
    assert cfg.quantize_money(eur_margin) == Decimal("1100.00")

    jpy_margin = model.required_margin_account(
        spec=jpy,
        side=OrderSide.BUY,
        volume=Decimal("1.00"),
        price=Decimal("150.000"),
        leverage=100,
        account_currency="USD",
        converter=converter,
    )
    assert cfg.quantize_money(jpy_margin) == Decimal("1000.00")

    # Instrument specs work dynamically for any custom asset without symbol hardcoding
    custom_spec = InstrumentSpec.from_instrument(
        Instrument(
            symbol="COFFEE_TEST",
            display_name="Arabica Coffee Future",
            asset_class=AssetClass.COMMODITY,
            digits=2,
            pip_size=0.05,
            tick_size=0.05,
            tick_value=18.75,
            contract_size=37500.0,
            lot_min=1.0,
            lot_max=10.0,
            lot_step=1.0,
            base_currency="KC",
            quote_currency="USD",
            margin_currency="USD",
        )
    )
    custom_pnl = calculate_raw_pnl_quote(
        side=OrderSide.BUY,
        open_price=Decimal("2.00"),
        exit_price=Decimal("2.05"),
        volume=Decimal("1"),
        contract_size=custom_spec.contract_size,
    )
    assert cfg.quantize_money(custom_pnl) == Decimal("1875.00")


def test_account_config_validation_and_logs() -> None:
    with pytest.raises(EngineConfigError):
        AccountConfig(starting_balance=Decimal("0"))
    with pytest.raises(EngineConfigError):
        AccountConfig(starting_balance=Decimal("-100"))
    with pytest.raises(EngineConfigError):
        AccountConfig(starting_balance=Decimal("1000"), leverage=0)
    with pytest.raises(EngineConfigError):
        AccountConfig(starting_balance=Decimal("1000"), leverage=5001)
    with pytest.raises(EngineConfigError):
        FixedRateProvider({"USD/USD": "1.0"})
    with pytest.raises(EngineConfigError):
        FixedRateProvider({"EURUSD": "-1.1"})

    t0 = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
    log = EventLog()
    ev1 = log.append(time_utc=t0, event_type=EventType.ORDER_PLACED, payload={"id": "ord-1"})
    ev2 = log.append(
        time_utc=t0 + timedelta(minutes=1),
        event_type=EventType.ORDER_FILLED,
        payload={"id": "ord-1"},
    )
    assert ev1.seq == 1
    assert ev2.seq == 2
    assert [e.seq for e in log.since(1)] == [2]
    assert EventLog.from_dict(log.to_dict()).to_dict() == log.to_dict()

    recorder = EquityRecorder(sample_interval_seconds=3600)
    assert recorder.maybe_record(
        time_utc=t0,
        balance=Decimal("10000.00"),
        equity=Decimal("10000.00"),
        floating_pnl=Decimal("0.00"),
        used_margin=Decimal("0.00"),
    )
    # Within interval and unforced -> skipped
    assert not recorder.maybe_record(
        time_utc=t0 + timedelta(minutes=30),
        balance=Decimal("10000.00"),
        equity=Decimal("10050.00"),
        floating_pnl=Decimal("50.00"),
        used_margin=Decimal("500.00"),
    )
    # Forced at same timestamp replaces last point cleanly
    assert recorder.maybe_record(
        time_utc=t0,
        balance=Decimal("10100.00"),
        equity=Decimal("10100.00"),
        floating_pnl=Decimal("0.00"),
        used_margin=Decimal("0.00"),
        force=True,
    )
    assert len(recorder.points) == 1
    assert recorder.points[0].balance == Decimal("10100.00")
    assert EquityRecorder.from_dict(recorder.to_dict()).to_dict() == recorder.to_dict()
