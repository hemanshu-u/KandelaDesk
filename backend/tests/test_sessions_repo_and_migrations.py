"""Step 1 tests: migration 0007, SessionRepository, atomic blobs, templates & debounce."""

from __future__ import annotations

import asyncio
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.core.errors import ConflictError, NotFoundError
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import DEFAULT_MIGRATIONS_DIR, get_applied_versions, run_migrations
from app.providers.base import DataProvider
from app.providers.models import Bar, ProviderCapabilities, ResolutionCoverageSegment
from app.replay import ReplayManager, ReplayPositionRepository, SpeedMode, StepUnit
from app.sessions import (
    SessionEndReason,
    SessionEquityPoint,
    SessionRecord,
    SessionRepository,
    SessionSortField,
    SessionStatus,
    SessionSummary,
    SessionTradeRecord,
)


class _DummyProvider(DataProvider):
    def __init__(self, symbol: str, start: datetime, count: int) -> None:
        self._symbol = symbol
        self._bars = [
            Bar(
                time_utc=start + timedelta(minutes=i),
                open=2000.0 + i * 0.1,
                high=2000.5 + i * 0.1,
                low=1999.5 + i * 0.1,
                close=2000.2 + i * 0.1,
                volume=10.0,
            )
            for i in range(count)
        ]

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
                source_name="dummy",
                symbol=self._symbol,
                native_resolution=Timeframe.M1,
                start_utc=self._bars[0].time_utc,
                end_utc=self._bars[-1].time_utc,
                priority=100,
                row_count=len(self._bars),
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


def _sample_session(
    *,
    sid: str,
    name: str,
    strategy: str,
    symbol: str = "XAUUSD",
    status: SessionStatus = SessionStatus.DRAFT,
    net_pnl: str = "0.00",
    created_offset_m: int = 0,
    opened_offset_m: int | None = None,
) -> SessionRecord:
    base = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
    return SessionRecord(
        id=sid,
        name=name,
        strategy_name=strategy,
        notes=f"Notes for {name}",
        tags=["london", strategy.lower()],
        symbol=symbol,
        timeframe_last_used=Timeframe.H1,
        date_range_start_utc=base,
        date_range_end_utc=base + timedelta(days=30),
        replay_start_utc=base,
        status=status,
        created_at_utc=base + timedelta(minutes=created_offset_m),
        updated_at_utc=base + timedelta(minutes=created_offset_m),
        last_opened_at_utc=(
            base + timedelta(minutes=opened_offset_m) if opened_offset_m is not None else None
        ),
        account_config={"starting_balance": "10000.00", "currency": "USD", "leverage": 100},
        cost_config={},
        risk_config={},
        challenge_config={},
        conversion_rates={},
        summary=SessionSummary(net_pnl=net_pnl),
    )


def test_migration_0007_fresh_upgrade_from_0006_and_idempotency(tmp_path: Path) -> None:
    # 1. Empty DB runs all migrations cleanly and idempotently
    db1 = SQLiteConnectionManager(tmp_path / "fresh.db")
    v1 = run_migrations(db1)
    assert v1 == 11
    assert get_applied_versions(db1) == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    assert run_migrations(db1) == 11

    # 2. Upgrade from schema v6 preserves earlier rows cleanly
    pre_dir = tmp_path / "m_0006"
    pre_dir.mkdir()
    for path in sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql")):
        if not path.name.startswith(("0007_", "0008_", "0009_", "0010_", "0011_")):
            shutil.copy2(path, pre_dir / path.name)

    db2 = SQLiteConnectionManager(tmp_path / "upgrade.db")
    assert run_migrations(db2, migrations_dir=pre_dir) == 6
    with db2.transaction() as conn:
        conn.execute(
            """
            INSERT INTO replay_last_positions (
                symbol, cursor_utc, replay_time_utc, viewed_timeframe,
                native_resolution, speed, speed_mode, step_unit, data_version, updated_at_utc
            ) VALUES (
                'XAUUSD', '2025-01-01T00:00:00Z', '2025-01-01T00:01:00Z', '1H',
                '1m', 1.0, 'bars_per_sec', 'native', 1, '2025-01-01T00:01:00Z'
            );
            """
        )

    assert run_migrations(db2) == 11
    assert get_applied_versions(db2) == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    with db2.connect() as conn:
        row = conn.execute(
            "SELECT symbol FROM replay_last_positions WHERE symbol = 'XAUUSD';"
        ).fetchone()
        assert row is not None


def test_sessions_repo_crud_filtering_sorting_pagination_and_templates(tmp_path: Path) -> None:
    db = SQLiteConnectionManager(tmp_path / "sessions.db")
    run_migrations(db)
    repo = SessionRepository(db, tmp_path / "sessions")

    repo.create_session(
        _sample_session(
            sid="s1",
            name="ORB Morning #1",
            strategy="ORB",
            symbol="XAUUSD",
            status=SessionStatus.PAUSED,
            net_pnl="150.00",
            created_offset_m=1,
            opened_offset_m=10,
        )
    )
    repo.create_session(
        _sample_session(
            sid="s2",
            name="Pullback Scalp",
            strategy="Pullback",
            symbol="EURUSD",
            status=SessionStatus.ENDED,
            net_pnl="-50.00",
            created_offset_m=2,
            opened_offset_m=20,
        )
    )
    repo.create_session(
        _sample_session(
            sid="s3",
            name="ORB Evening #2",
            strategy="ORB",
            symbol="XAUUSD",
            status=SessionStatus.ARCHIVED,
            net_pnl="900.00",
            created_offset_m=3,
            opened_offset_m=30,
        )
    )

    assert repo.list_distinct_strategies() == ["ORB", "Pullback"]

    items, total, non_arch = repo.list_sessions(sort_by=SessionSortField.NET_PNL, sort_desc=True)
    assert total == 2
    assert len(non_arch) == 2
    assert [i.id for i in items] == ["s1", "s2"]

    page1, total_orb, _ = repo.list_sessions(
        strategy="ORB",
        include_archived=True,
        sort_by=SessionSortField.CREATED,
        sort_desc=False,
        limit=1,
        offset=0,
    )
    assert total_orb == 2
    assert [i.id for i in page1] == ["s1"]

    searched, total_search, _ = repo.list_sessions(search="scalp")
    assert total_search == 1
    assert searched[0].id == "s2"

    renamed = repo.update_metadata("s1", name="ORB Renamed", notes="Updated", tags=["newyork"])
    assert renamed.name == "ORB Renamed"
    assert renamed.tags == ["newyork"]

    # Templates + single default enforcement
    t1 = repo.create_template(
        template_id="tpl1",
        name="Standard 1:100",
        config={"account_config": {"leverage": 100}},
        is_default=True,
    )
    t2 = repo.create_template(
        template_id="tpl2",
        name="Prop Challenge",
        config={"account_config": {"leverage": 30}},
        is_default=True,
    )
    assert repo.get_template_or_raise(t1.id).is_default is False
    assert repo.get_template_or_raise(t2.id).is_default is True

    with pytest.raises(ConflictError):
        repo.create_template(template_id="tpl3", name="prop challenge", config={})

    assert repo.delete_template(t1.id) is True
    assert repo.delete_template(t1.id) is False


def test_atomic_compressed_blob_failover_and_delete_cleanup(tmp_path: Path) -> None:
    db = SQLiteConnectionManager(tmp_path / "blobs.db")
    run_migrations(db)
    # Threshold=0 exercises compressed blob path directly
    repo = SessionRepository(db, tmp_path / "sessions", blob_threshold_bytes=0)

    s = _sample_session(sid="blob_1", name="Blob Test", strategy="Swing")
    repo.create_session(s)
    t0 = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)

    trade1 = SessionTradeRecord(
        id="blob_1:pos_1",
        session_id="blob_1",
        position_id="pos_1",
        symbol="XAUUSD",
        side="buy",
        volume="1.00",
        open_time_utc=t0,
        close_time_utc=t0 + timedelta(minutes=15),
        open_price="2000.00",
        close_price="2005.00",
        gross_pnl="500.00",
        commission="0.00",
        swap="0.00",
        net_pnl="500.00",
        close_reason="tp",
        r_multiple="2.00",
        mae_money="-50.00",
        mfe_money="520.00",
    )

    b1 = repo.save_state(
        session_id="blob_1",
        replay_state={"cursor": "v1"},
        runtime_state={"seq": 1},
        chart_state={"timeframe": "1H"},
        summary=SessionSummary(net_pnl="500.00", total_trades=1),
        trades=[trade1],
        equity_points=[
            SessionEquityPoint(time_utc=t0, balance="10000.00", equity="10000.00"),
            SessionEquityPoint(
                time_utc=t0 + timedelta(minutes=15), balance="10500.00", equity="10500.00"
            ),
        ],
    )
    assert b1.state_version == 1
    assert b1.storage_mode == "compressed_blob"
    assert len(repo.list_trades("blob_1")) == 1

    # Save v2 with Option A rewind having cleared trade1
    b2 = repo.save_state(
        session_id="blob_1",
        replay_state={"cursor": "v2"},
        runtime_state={"seq": 2},
        chart_state={"timeframe": "15m"},
        summary=SessionSummary(net_pnl="0.00", total_trades=0),
        trades=[],
        equity_points=[SessionEquityPoint(time_utc=t0, balance="10000.00", equity="10000.00")],
        end_reason_override=SessionEndReason.MANUAL,
    )
    assert b2.state_version == 2
    assert repo.list_trades("blob_1") == []

    # Simulate stray incomplete .tmp write left by a crash during a v3 attempt
    stray_tmp = tmp_path / "sessions" / "blob_1" / ".state_v3.json.gz.9999.tmp"
    stray_tmp.write_bytes(b"partial corrupt bytes")
    loaded = repo.load_state("blob_1")
    assert loaded is not None
    assert loaded.state_version == 2
    assert loaded.recovered_from_backup is False

    # Corrupt primary state_v2.json.gz on disk -> seamless backup failover to v1
    v2_path = tmp_path / "sessions" / "blob_1" / "state_v2.json.gz"
    v2_path.write_bytes(b"corrupted gzip payload")
    recovered = repo.load_state("blob_1")
    assert recovered is not None
    assert recovered.recovered_from_backup is True
    assert recovered.replay_state == {"cursor": "v1"}
    assert recovered.state_version == 1

    # Deleting session removes SQLite rows and files cleanly
    assert repo.delete_session("blob_1") is True
    assert not (tmp_path / "sessions" / "blob_1").exists()
    with pytest.raises(NotFoundError):
        repo.get_session_or_raise("blob_1")


def test_replay_manager_debounces_position_writes_and_isolates_sessions(tmp_path: Path) -> None:
    async def scenario() -> None:
        db = SQLiteConnectionManager(tmp_path / "debounce.db")
        run_migrations(db)
        pos_repo = ReplayPositionRepository(db)
        start = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
        provider = _DummyProvider("XAUUSD", start, 50)
        manager = ReplayManager(
            provider,
            pos_repo,
            position_persist_debounce_seconds=1.5,
        )

        # 1. Explorer mode debounces step_forward SQLite writes off the hot path
        eng = await manager.start_session(
            "XAUUSD",
            start_utc=start,
            viewed_timeframe=Timeframe.M1,
            speed=1.0,
            speed_mode=SpeedMode.BARS_PER_SEC,
            step_unit=StepUnit.NATIVE,
        )
        initial_writes = manager.position_write_count
        assert initial_writes == 1  # start_session records opening cursor

        for _ in range(20):
            await eng.step_forward(1)

        # Hot path performed ZERO synchronous SQLite upserts while stepping rapidly
        assert manager.position_write_count == initial_writes

        # Stop/shutdown flushes the exact latest cursor immediately
        await manager.stop_session(eng.snapshot().replay_id)
        assert manager.position_write_count == initial_writes + 1
        saved = manager.get_last_position("XAUUSD")
        assert saved is not None
        assert saved.cursor_utc == start + timedelta(minutes=20)

        # 2. Session-mounted engine never overwrites Explorer last position
        from app.replay import ReplayEngine

        session_engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start + timedelta(minutes=30),
        )
        await manager.attach_session_engine(session_engine, persist_explorer_position=False)
        await session_engine.step_forward(5)
        await manager.shutdown()

        explorer_pos = manager.get_last_position("XAUUSD")
        assert explorer_pos is not None
        assert explorer_pos.cursor_utc == start + timedelta(minutes=20)

    asyncio.run(scenario())
