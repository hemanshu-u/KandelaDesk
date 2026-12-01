"""Step 3 tests: SessionManager roundtrip, isolation, auto-finish & 1-year latency."""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.candles import CandleCache, CandleService
from app.core.errors import ConflictError, SessionReadOnlyError
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.instruments.registry import SqliteInstrumentRegistry
from app.providers.base import DataProvider
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)
from app.replay import ReplayManager, ReplayPositionRepository
from app.sessions import SessionEndReason, SessionManager, SessionRepository, SessionStatus
from app.sessions.schemas import SessionCreateRequest
from app.trading import TradingManager
from app.trading.models import TradingCommandType
from app.trading.schemas import ChallengeConfigInput


class _SyntheticSeriesProvider(DataProvider):
    def __init__(self, symbol: str, start: datetime, count: int) -> None:
        self._symbol = symbol
        self._start = start
        self._count = count
        self._deleted = False

    async def get_symbols(self) -> list[str]:
        return [] if self._deleted else [self._symbol]

    def _bar_at(self, idx: int) -> Bar:
        px = 2000.0 + (idx % 200) * 0.25
        return Bar(
            time_utc=self._start + timedelta(minutes=idx),
            open=px,
            high=px + 1.5,
            low=px - 1.5,
            close=px + 0.5,
            volume=10.0,
        )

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
        if self._deleted or symbol != self._symbol:
            return []
        s_idx = max(0, int((start_utc - self._start).total_seconds() // 60))
        e_idx = min(self._count - 1, int((end_utc - self._start).total_seconds() // 60))
        if s_idx > e_idx:
            return []
        return [self._bar_at(i) for i in range(s_idx, e_idx + 1)]

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        if self._deleted or symbol != self._symbol or self._count <= 0:
            return None
        return (self._start, self._start + timedelta(minutes=self._count - 1))

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        if self._deleted or symbol != self._symbol or self._count <= 0:
            return []
        end_utc = self._start + timedelta(minutes=self._count - 1)
        return [
            ResolutionCoverageSegment(
                segment_id="seg1",
                source_id="src1",
                source_name="synth",
                symbol=self._symbol,
                native_resolution=Timeframe.M1,
                start_utc=self._start,
                end_utc=end_utc,
                priority=100,
                row_count=self._count,
                quality_score=100.0,
                is_active=True,
            )
        ]

    async def subscribe_live(self, symbol: str, callback: object) -> None:
        _ = (symbol, callback)

    async def unsubscribe_live(self, symbol: str) -> None:
        _ = symbol

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(supports_live=False)


def _build_stack(
    tmp_path: Path,
    provider: _SyntheticSeriesProvider,
    *,
    start: datetime,
    bar_count: int,
    autosave_interval: float = 0.25,
) -> tuple[
    SQLiteConnectionManager,
    DataCatalogRepository,
    SessionRepository,
    ReplayManager,
    TradingManager,
    SessionManager,
]:
    db = SQLiteConnectionManager(tmp_path / "db.sqlite")
    run_migrations(db)
    registry = SqliteInstrumentRegistry(db)
    registry.seed_presets()
    catalog = DataCatalogRepository(db)
    catalog.create_import_job("job1", total_files=1)
    catalog.insert_source(
        source_id="src1",
        name="synth",
        file_path="synth.csv",
        file_hash="hash1",
        imported_at=start.isoformat().replace("+00:00", "Z"),
        importer_version="1.0.0",
        original_timezone="UTC",
        priority=100,
        row_count=bar_count,
        status="active",
    )
    catalog.insert_segment(
        segment_id="seg1",
        source_id="src1",
        symbol="XAUUSD",
        native_resolution=Timeframe.M1,
        start_utc=start,
        end_utc=start + timedelta(minutes=bar_count - 1),
        row_count=bar_count,
        quality_breakdown=QualityBreakdown(
            integrity_score=35.0,
            completeness_score=30.0,
            consistency_score=20.0,
            richness_score=15.0,
            total_score=100.0,
        ),
        has_spread=False,
        spread_from_utc=None,
        has_volume=True,
    )
    settings_repo = SettingsRepository(db)
    candle_service = CandleService(
        provider=provider,
        catalog=catalog,
        settings_repo=settings_repo,
        registry=registry,
        cache=CandleCache(tmp_path / "cache"),
    )
    pos_repo = ReplayPositionRepository(db)
    rm = ReplayManager(
        provider,
        pos_repo,
        instrument_getter=registry.get,
        data_version_getter=catalog.get_symbol_data_version,
        position_persist_debounce_seconds=1.0,
    )
    tm = TradingManager(replay_manager=rm, instrument_getter=registry.get)
    sess_repo = SessionRepository(db, tmp_path / "sessions")
    sm = SessionManager(
        repo=sess_repo,
        provider=provider,
        catalog=catalog,
        settings_repo=settings_repo,
        registry=registry,
        candle_service=candle_service,
        replay_manager=rm,
        trading_manager=tm,
        autosave_interval_seconds=autosave_interval,
    )
    return db, catalog, sess_repo, rm, tm, sm


def test_open_trade_rewind_save_restart_and_straight_line_parity(tmp_path: Path) -> None:
    async def scenario() -> None:
        start = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
        provider = _SyntheticSeriesProvider("XAUUSD", start, 300)
        db, _, repo, rm1, tm1, sm1 = _build_stack(tmp_path, provider, start=start, bar_count=300)

        rec, warnings = await sm1.create_session(
            SessionCreateRequest(
                name="ORB Alpha",
                strategy_name="ORB",
                symbol="XAUUSD",
                date_range_start_utc=start,
                date_range_end_utc=start + timedelta(minutes=250),
                replay_start_utc=start + timedelta(minutes=20),
                timeframe=Timeframe.M1,
                starting_balance="20000.00",
            )
        )
        assert warnings  # < 7 days warning

        _, ro, _, eng1, rt1, _ = await sm1.open_session(rec.id)
        assert ro is False

        # Market order at m=20 + Limit order + advance 25 bars + Option A rewind 5 bars + advance 10
        await rt1.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "1.00"},
        )
        await eng1.step_forward(10)
        await rt1.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "limit",
                "volume": "0.50",
                "price": "2050.00",
            },
        )
        await eng1.step_forward(15)
        await eng1.step_back(5)
        await eng1.step_forward(10)
        await sm1.save_session(rec.id)

        expected_cursor = eng1.snapshot().cursor_utc
        expected_acct = rt1.engine.get_account_state().to_dict()
        expected_open_len = len(rt1.engine.get_open_positions())
        expected_pending_len = len(rt1.engine.get_pending_orders())
        expected_events_len = len(rt1.get_events())
        await sm1.shutdown()

        # Simulate app restart with brand-new manager instances reading same DB/dir
        registry2 = SqliteInstrumentRegistry(db)
        catalog2 = DataCatalogRepository(db)
        settings2 = SettingsRepository(db)
        candle2 = CandleService(
            provider=provider,
            catalog=catalog2,
            settings_repo=settings2,
            registry=registry2,
            cache=CandleCache(tmp_path / "cache"),
        )
        rm2 = ReplayManager(provider, ReplayPositionRepository(db), instrument_getter=registry2.get)
        tm2 = TradingManager(replay_manager=rm2, instrument_getter=registry2.get)
        sm2 = SessionManager(
            repo=repo,
            provider=provider,
            catalog=catalog2,
            settings_repo=settings2,
            registry=registry2,
            candle_service=candle2,
            replay_manager=rm2,
            trading_manager=tm2,
        )

        resumed_rec, resumed_ro, _, eng2, rt2, _ = await sm2.open_session(rec.id)
        assert resumed_ro is False
        assert resumed_rec.status == SessionStatus.ACTIVE
        assert eng2.snapshot().cursor_utc == expected_cursor
        assert rt2.engine.get_account_state().to_dict() == expected_acct
        assert len(rt2.engine.get_open_positions()) == expected_open_len
        assert len(rt2.engine.get_pending_orders()) == expected_pending_len
        assert len(rt2.get_events()) == expected_events_len

        # Rewind & forward after resume stays identical to saved straight-line trajectory
        await eng2.step_back(3)
        await eng2.step_forward(3)
        assert eng2.snapshot().cursor_utc == expected_cursor
        assert rt2.engine.get_account_state().to_dict() == expected_acct
        await sm2.shutdown()

    asyncio.run(scenario())


def test_single_open_session_isolation_data_version_missing_and_auto_finish(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        start = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
        provider = _SyntheticSeriesProvider("XAUUSD", start, 200)
        db, catalog, _, rm, tm, sm = _build_stack(tmp_path, provider, start=start, bar_count=200)

        s1, _ = await sm.create_session(
            SessionCreateRequest(
                name="Session 1",
                strategy_name="StratA",
                symbol="XAUUSD",
                date_range_start_utc=start,
                date_range_end_utc=start + timedelta(minutes=150),
                starting_balance="10000.00",
                wipeout_floor="9990.00",
            )
        )
        s2, _ = await sm.create_session(
            SessionCreateRequest(
                name="Session 2",
                strategy_name="StratB",
                symbol="XAUUSD",
                date_range_start_utc=start,
                date_range_end_utc=start + timedelta(minutes=150),
                starting_balance="10000.00",
                challenge=ChallengeConfigInput(enabled=True, profit_target="10.00"),
            )
        )

        # Open S1, step forward, check isolation rejects wrong replay_id & explorer start
        _, _, _, eng1, _, _ = await sm.open_session(s1.id)
        await eng1.step_forward(5)
        with pytest.raises(ConflictError) as exc_stale:
            sm.ensure_replay_allowed("rpl_wrong")
        assert exc_stale.value.api_code == "STALE_SESSION_REPLAY_ID"
        with pytest.raises(ConflictError) as exc_act:
            sm.ensure_explorer_replay_start_allowed()
        assert exc_act.value.api_code == "SESSION_ACTIVE"

        # Opening S2 automatically saves & closes S1 cleanly
        _, _, _, eng2, rt2, _ = await sm.open_session(s2.id)
        assert sm.active_session_id == s2.id
        assert db is not None
        assert sm.get_session_detail(s1.id)[0].status == SessionStatus.PAUSED

        # Profit target hit -> automatically finishes S2 into ENDED + CHALLENGE_PASSED + read-only
        finished_reasons: list[SessionEndReason] = []
        sm.set_callbacks(
            on_session_finished=lambda _s, reason, _sum: finished_reasons.append(reason)
        )
        await rt2.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "1.00"},
        )
        # Advance enough bars for price climb to hit >= +10.00 unrealized/realized or close
        await rt2.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "1.00",
                "tp": str(2000.50 + 0.50),
            },
        )
        await eng2.step_forward(4)
        await sm.handle_replay_state(eng2.snapshot())

        s2_after = sm.get_session_detail(s2.id)[0]
        if s2_after.status != SessionStatus.ENDED:
            # Close explicitly if bar path hadn't touched TP, or test manual wipeout check
            await rt2.execute_command(
                TradingCommandType.CLOSE_POSITION,
                {"position_id": rt2.engine.get_open_positions()[0].id},
            )
            await eng2.step_forward(2)
            await sm.handle_trading_mutation(eng2.snapshot().replay_id)
            s2_after = sm.get_session_detail(s2.id)[0]

        assert s2_after.status == SessionStatus.ENDED
        assert s2_after.end_reason == SessionEndReason.CHALLENGE_PASSED
        assert sm.active_read_only is True
        with pytest.raises(SessionReadOnlyError):
            await sm.save_session(s2.id)

        # Duplicate ended session -> fresh draft with same settings, zero trades
        dup, _ = await sm.duplicate_session(s2.id)
        assert dup.status == SessionStatus.DRAFT
        assert dup.name == "Session 2 (copy)"
        assert dup.summary.total_trades == 0

        # Bump data_version -> reopening s1 warns loudly but preserves session cleanly
        catalog.bump_symbol_data_version("XAUUSD")
        _, _, open_warnings, _, _, _ = await sm.open_session(s1.id)
        assert any(w.code == "DATA_VERSION_CHANGED" for w in open_warnings)

        # Missing symbol data -> fails cleanly WITHOUT destroying s1!
        await sm.close_active_session()
        provider._deleted = True
        with pytest.raises(ConflictError) as exc_miss:
            await sm.open_session(s1.id)
        assert exc_miss.value.api_code == "SESSION_DATA_MISSING"
        assert sm.get_session_detail(s1.id)[0].id == s1.id

        # Restore provider -> archive/unarchive & delete cleans files
        provider._deleted = False
        arch = await sm.archive_session(s1.id)
        assert arch.status == SessionStatus.ARCHIVED
        unarch = await sm.unarchive_session(s1.id)
        assert unarch.status == SessionStatus.PAUSED
        assert await sm.delete_session(s1.id) is True

        _ = (rm, tm)
        await sm.shutdown()

    asyncio.run(scenario())


def test_one_year_session_open_latency_under_two_seconds(tmp_path: Path) -> None:
    async def scenario() -> None:
        total_bars = 370_000
        start = datetime(2024, 1, 1, 0, 0, tzinfo=UTC)
        provider = _SyntheticSeriesProvider("XAUUSD", start, total_bars)
        _, _, _, _, _, sm = _build_stack(tmp_path, provider, start=start, bar_count=total_bars)

        rec, _ = await sm.create_session(
            SessionCreateRequest(
                name="Full Year Session",
                strategy_name="Trend",
                symbol="XAUUSD",
                date_range_start_utc=start,
                date_range_end_utc=start + timedelta(minutes=total_bars - 1),
                replay_start_utc=start + timedelta(days=180),
                starting_balance="50000.00",
            )
        )
        t0 = time.perf_counter()
        _, _, _, eng, rt, _ = await sm.open_session(rec.id)
        cold_open_s = time.perf_counter() - t0

        await rt.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "0.50"},
        )
        await eng.step_forward(100)
        await sm.close_active_session()

        t1 = time.perf_counter()
        _, _, _, _, rt2, _ = await sm.open_session(rec.id)
        restore_open_s = time.perf_counter() - t1

        print(
            f"[LATENCY] 1-year (370k bars) cold_open={cold_open_s:.3f}s, "
            f"restore_open={restore_open_s:.3f}s"
        )
        assert cold_open_s < 2.0
        assert restore_open_s < 2.0
        assert len(rt2.engine.get_open_positions()) == 1
        await sm.shutdown()

    asyncio.run(scenario())
