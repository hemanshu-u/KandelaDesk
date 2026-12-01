"""Step 2 tests: session validation, bounded range replay/candles, read-only scrub & summary."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest

from app.candles import CandleCache, CandleService
from app.core.errors import ConflictError, FieldValidationError, SessionReadOnlyError
from app.core.timeframes import Timeframe, format_iso_utc
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.engine import AccountConfig, AccountMode, IntrabarPolicy, MarginPriceBasis
from app.instruments.registry import SqliteInstrumentRegistry
from app.providers.base import DataProvider
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)
from app.replay import ReplayEngine, ReplayManager, ReplayPositionRepository, ReplayStatus
from app.sessions import compute_session_summary, validate_session_create
from app.trading import TradingManager
from app.trading.models import TradingCommandType
from app.trading.schemas import CommissionConfigInput


class _GapProvider(DataProvider):
    def __init__(self, symbol: str, bars: list[Bar]) -> None:
        self._symbol = symbol
        self._bars = sorted(bars, key=lambda b: b.time_utc)

    async def get_symbols(self) -> list[str]:
        return [self._symbol]

    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
        *,
        resolution: Timeframe | None = None,
    ) -> list[Bar]:
        _ = (timeframe, resolution)
        if symbol != self._symbol:
            return []
        return [b for b in self._bars if start_utc <= b.time_utc <= end_utc]

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        if symbol != self._symbol or not self._bars:
            return None
        return (self._bars[0].time_utc, self._bars[-1].time_utc)

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        if symbol != self._symbol or not self._bars:
            return []
        return [
            ResolutionCoverageSegment(
                segment_id="seg1",
                source_id="src1",
                source_name="test",
                symbol=self._symbol,
                native_resolution=Timeframe.M1,
                start_utc=self._bars[0].time_utc,
                end_utc=self._bars[-1].time_utc,
                priority=100,
                row_count=len(self._bars),
                quality_score=95.0,
                is_active=True,
            )
        ]

    async def subscribe_live(self, symbol: str, callback: object) -> None:
        _ = (symbol, callback)

    async def unsubscribe_live(self, symbol: str) -> None:
        _ = symbol

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(supports_live=False)


def _setup_env(tmp_path: Path, bars: list[Bar]) -> tuple[
    SQLiteConnectionManager,
    SqliteInstrumentRegistry,
    DataCatalogRepository,
    _GapProvider,
    CandleService,
]:
    db = SQLiteConnectionManager(tmp_path / "test.db")
    run_migrations(db)
    registry = SqliteInstrumentRegistry(db)
    registry.seed_presets()
    catalog = DataCatalogRepository(db)
    catalog.create_import_job("job1", total_files=1)
    catalog.insert_source(
        source_id="src1",
        name="synthetic.csv",
        file_path="synthetic.csv",
        file_hash="abc",
        imported_at=format_iso_utc(bars[0].time_utc),
        importer_version="1.0.0",
        original_timezone="UTC",
        priority=100,
        row_count=len(bars),
        status="active",
    )
    catalog.insert_segment(
        segment_id="seg1",
        source_id="src1",
        symbol="XAUUSD",
        native_resolution=Timeframe.M1,
        start_utc=bars[0].time_utc,
        end_utc=bars[-1].time_utc,
        row_count=len(bars),
        quality_breakdown=QualityBreakdown(
            integrity_score=35.0,
            completeness_score=30.0,
            consistency_score=20.0,
            richness_score=10.0,
            total_score=95.0,
        ),
        has_spread=False,
        spread_from_utc=None,
        has_volume=True,
    )
    settings_repo = SettingsRepository(db)
    provider = _GapProvider("XAUUSD", bars)
    candle_service = CandleService(
        provider=provider,
        catalog=catalog,
        settings_repo=settings_repo,
        registry=registry,
        cache=CandleCache(tmp_path / "cache"),
    )
    return db, registry, catalog, provider, candle_service


def test_session_validation_positive_warnings_and_field_errors(tmp_path: Path) -> None:
    async def scenario() -> None:
        start = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
        bars = [
            Bar(
                time_utc=start + timedelta(minutes=i),
                open=2000.0 + i * 0.1,
                high=2000.3 + i * 0.1,
                low=1999.8 + i * 0.1,
                close=2000.1 + i * 0.1,
                volume=10.0,
            )
            for i in range(60 * 24 * 3)  # 3 days (triggers SHORT_DATE_RANGE warning)
        ]
        _, registry, catalog, provider, candle_service = _setup_env(tmp_path, bars)
        catalog.add_validation_issues(
            job_id="job1",
            source_id="src1",
            symbol="XAUUSD",
            issues=[
                {
                    "severity": "warn",
                    "type": "gap_suspicious",
                    "start_utc": format_iso_utc(start + timedelta(hours=5)),
                    "end_utc": format_iso_utc(start + timedelta(hours=9)),
                    "count": 240,
                    "details": {"description": "4h missing"},
                }
            ],
        )

        # Positive valid creation in EUR with explicit EUR conversion rate & gap/short warnings
        valid = await validate_session_create(
            registry=registry,
            catalog=catalog,
            provider=provider,
            candle_service=candle_service,
            name="ORB London",
            strategy_name="ORB",
            notes="Test notes",
            tags=["London", "london", "M1"],
            symbol="XAUUSD",
            date_range_start_utc=start,
            date_range_end_utc=start + timedelta(hours=48),
            replay_start_utc=start + timedelta(hours=1),
            timeframe=Timeframe.M5,
            starting_balance="25000.00",
            currency="EUR",
            leverage=200,
            mode=AccountMode.HEDGING,
            intrabar_policy=IntrabarPolicy.PESSIMISTIC,
            margin_price_basis=MarginPriceBasis.OPEN_PRICE,
            conversion_rates={"EUR/USD": "1.10"},
            spread=None,
            commission=None,
            slippage=None,
            swap=None,
            margin_call=None,
            stop_out=None,
            risk=None,
            challenge=None,
            wipeout_floor=None,
        )
        assert valid.tags == ["London", "M1"]
        assert {w.code for w in valid.warnings} == {"SHORT_DATE_RANGE", "CROSSES_DATA_GAPS"}

        # Negative field error cases
        async def _assert_err(field: str, expected_code: str, **overrides: object) -> None:
            kwargs: dict[str, object] = {
                "registry": registry,
                "catalog": catalog,
                "provider": provider,
                "candle_service": candle_service,
                "name": "Test",
                "strategy_name": "Strat",
                "notes": "",
                "tags": [],
                "symbol": "XAUUSD",
                "date_range_start_utc": start,
                "date_range_end_utc": start + timedelta(hours=10),
                "replay_start_utc": start + timedelta(hours=2),
                "timeframe": Timeframe.M1,
                "starting_balance": "10000",
                "currency": "USD",
                "leverage": 100,
                "mode": AccountMode.HEDGING,
                "intrabar_policy": IntrabarPolicy.PESSIMISTIC,
                "margin_price_basis": MarginPriceBasis.OPEN_PRICE,
                "conversion_rates": {},
                "spread": None,
                "commission": None,
                "slippage": None,
                "swap": None,
                "margin_call": None,
                "stop_out": None,
                "risk": None,
                "challenge": None,
                "wipeout_floor": None,
            }
            kwargs.update(overrides)
            with pytest.raises(FieldValidationError) as exc_info:
                await validate_session_create(**kwargs)  # type: ignore[arg-type]
            fe = exc_info.value.details.get("field_errors", {})
            assert field in fe
            assert fe[field]["code"] == expected_code

        await _assert_err("strategy_name", "SESSION_STRATEGY_REQUIRED", strategy_name="   ")
        await _assert_err("symbol", "SESSION_UNKNOWN_SYMBOL", symbol="NOPE")
        await _assert_err("symbol", "SESSION_SYMBOL_NO_DATA", symbol="EURUSD")
        await _assert_err(
            "date_range_end_utc",
            "SESSION_INVALID_DATE_RANGE",
            date_range_start_utc=start + timedelta(hours=5),
            date_range_end_utc=start + timedelta(hours=1),
        )
        await _assert_err(
            "date_range_start_utc",
            "SESSION_RANGE_OUTSIDE_DATA",
            date_range_start_utc=start - timedelta(hours=1),
        )
        await _assert_err(
            "date_range_end_utc",
            "SESSION_RANGE_OUTSIDE_DATA",
            date_range_end_utc=bars[-1].time_utc + timedelta(days=5),
        )
        await _assert_err(
            "replay_start_utc",
            "SESSION_REPLAY_START_OUT_OF_RANGE",
            replay_start_utc=start + timedelta(hours=11),
        )
        await _assert_err("starting_balance", "SESSION_INVALID_BALANCE", starting_balance="-100")
        await _assert_err("leverage", "SESSION_INVALID_LEVERAGE", leverage=9000)
        await _assert_err("currency", "SESSION_INVALID_CURRENCY", currency="US")
        await _assert_err(
            "conversion_rates",
            "SESSION_CONVERSION_RATE_REQUIRED",
            currency="JPY",
            conversion_rates={},
        )
        await _assert_err(
            "conversion_rates",
            "SESSION_INVALID_CONVERSION_RATE",
            currency="JPY",
            conversion_rates={"USD/JPY": "-150"},
        )

    asyncio.run(scenario())


def test_bounded_replay_candle_range_read_only_and_summary(tmp_path: Path) -> None:
    async def scenario() -> None:
        start = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
        bars = [
            Bar(
                time_utc=start + timedelta(minutes=i),
                open=2000.0 + i * 0.5,
                high=2001.0 + i * 0.5,
                low=1999.0 + i * 0.5,
                close=2000.5 + i * 0.5,
                volume=10.0,
            )
            for i in range(60)
        ]
        db, registry, _, provider, candle_service = _setup_env(tmp_path, bars)
        pos_repo = ReplayPositionRepository(db)
        rm = ReplayManager(provider, pos_repo)
        tm = TradingManager(replay_manager=rm, instrument_getter=registry.get)

        range_start = start + timedelta(minutes=10)
        range_end = start + timedelta(minutes=25)
        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=range_start,
            min_time_utc=range_start,
            max_time_utc=range_end,
            bounded_range=True,
        )
        await rm.attach_session_engine(engine, persist_explorer_position=False)
        assert engine.snapshot().range_start_utc == range_start
        assert engine.snapshot().range_end_utc == range_end

        # Cannot step_back or seek before range_start
        with pytest.raises(ConflictError) as exc_b:
            await engine.step_back(1)
        assert exc_b.value.api_code == "session_range_bounded"
        with pytest.raises(ConflictError) as exc_s:
            await engine.seek(start)
        assert exc_s.value.api_code == "session_range_bounded"

        # CandleService enforces min_utc & as_of_utc cleanly
        candles = await candle_service.get_candles(
            symbol="XAUUSD",
            timeframe=Timeframe.M1,
            as_of_utc=engine.snapshot().replay_time_utc,
            min_utc=range_start,
        )
        assert candles.count == 1
        assert candles.time == [int(range_start.timestamp())]

        rng_bounded = await candle_service.get_range(
            "XAUUSD",
            min_utc=range_start,
            as_of_utc=engine.snapshot().replay_time_utc,
        )
        assert rng_bounded.first_bar_utc == range_start
        assert rng_bounded.last_bar_utc == range_start

        # Attach trading runtime with commission, open/close trade & compute summary
        from app.trading.config_builder import build_commission_model

        rt = await tm.attach(
            replay_id=engine.snapshot().replay_id,
            account_config=AccountConfig(
                starting_balance=Decimal("10000.00"),
                currency="USD",
                leverage=100,
                margin_price_basis=MarginPriceBasis.OPEN_PRICE,
                commission_model=build_commission_model(
                    CommissionConfigInput(type="fixed_per_lot", amount="10.00")
                ),
            ),
        )
        place = await rt.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "1.00",
                "sl": "1995.00",
            },
        )
        await engine.step_forward(4)
        pos_id = place.position_id
        assert pos_id is not None
        await rt.execute_command(TradingCommandType.CLOSE_POSITION, {"position_id": pos_id})

        summary, trades, eq_pts = compute_session_summary(
            session_id="sess_test",
            runtime=rt,
            date_range_start_utc=range_start,
            date_range_end_utc=range_end,
        )
        assert summary.total_trades == 1
        assert summary.winning_trades == 1
        assert summary.win_rate_percent == "100.00"
        assert summary.total_commission == "20.00"
        assert Decimal(summary.net_pnl) > Decimal("0.00")
        assert len(trades) == 1
        assert len(eq_pts) >= 1

        # Seek past range_end stops strictly at range_end and transitions to ENDED with ended event
        end_seek = await engine.seek(start + timedelta(minutes=55))
        assert end_seek.state.cursor_utc == range_end
        assert end_seek.state.status == ReplayStatus.ENDED
        assert any(ev.event_type == "ended" for ev in end_seek.events)

        # Read-only session freeze allows scrubbing (seek) while blocking play/step
        engine.set_session_read_only(True)
        with pytest.raises(SessionReadOnlyError):
            await engine.play()
        with pytest.raises(SessionReadOnlyError):
            await engine.step_forward(1)
        with pytest.raises(SessionReadOnlyError):
            await engine.step_back(1)

        scrub = await engine.seek(start + timedelta(minutes=15))
        assert scrub.state.cursor_utc == start + timedelta(minutes=15)
        await rm.shutdown()

    asyncio.run(scenario())
