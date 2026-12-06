"""Comprehensive unit tests for the headless Phase 3 ReplayEngine & ReplayWindowStore."""

from __future__ import annotations

import asyncio
import tracemalloc
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.core.anchors import DailyCandleAnchor
from app.core.errors import BadRequestError, ConflictError
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import run_migrations
from app.instruments.models import AssetClass, Instrument
from app.providers.base import BarCallback, DataProvider
from app.providers.models import Bar, ProviderCapabilities, ResolutionCoverageSegment
from app.replay import (
    CheckpointProvider,
    GapKind,
    ReplayEngine,
    ReplayManager,
    ReplayPositionRepository,
    ReplayState,
    ReplayStatus,
    ReplayStepResult,
    SpeedMode,
    StepUnit,
)


def _make_instrument(symbol: str, asset_class: AssetClass = AssetClass.COMMODITY) -> Instrument:
    return Instrument(
        symbol=symbol,
        display_name=symbol,
        asset_class=asset_class,
        digits=2 if asset_class == AssetClass.COMMODITY else 5,
        pip_size=0.1 if asset_class == AssetClass.COMMODITY else 0.0001,
        tick_size=0.01 if asset_class == AssetClass.COMMODITY else 0.00001,
        tick_value=1.0,
        contract_size=100.0,
        lot_min=0.01,
        lot_max=100.0,
        lot_step=0.01,
        base_currency="XAU" if symbol == "XAUUSD" else symbol[:3],
        quote_currency="USD",
        margin_currency="USD",
    )


class InMemoryDataProvider(DataProvider):
    """Lightweight DataProvider serving multiple resolutions without touching Parquet."""

    def __init__(
        self,
        bars_by_res: dict[str, dict[Timeframe, list[Bar]]],
        *,
        segments_by_symbol: dict[str, list[ResolutionCoverageSegment]] | None = None,
    ) -> None:
        self._bars = bars_by_res
        self._segments = segments_by_symbol

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(supported_timeframes=list(Timeframe))

    async def get_symbols(self) -> list[str]:
        return sorted(self._bars.keys())

    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
        *,
        resolution: Timeframe | None = None,
    ) -> list[Bar]:
        res = resolution or timeframe
        bars = self._bars.get(symbol, {}).get(res, [])
        return [b for b in bars if start_utc <= b.time_utc <= end_utc]

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        all_bars = [b for bars in self._bars.get(symbol, {}).values() for b in bars]
        if not all_bars:
            return None
        return min(b.time_utc for b in all_bars), max(b.time_utc for b in all_bars)

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        if self._segments is not None and symbol in self._segments:
            return self._segments[symbol]
        out: list[ResolutionCoverageSegment] = []
        for res, bars in self._bars.get(symbol, {}).items():
            if not bars:
                continue
            out.append(
                ResolutionCoverageSegment(
                    segment_id=f"seg_{symbol}_{res.value}",
                    symbol=symbol,
                    native_resolution=res,
                    start_utc=bars[0].time_utc,
                    end_utc=bars[-1].time_utc,
                    row_count=len(bars),
                    source_id="mem",
                    source_name="Memory",
                    priority=100,
                    quality_score=100.0,
                    is_active=True,
                )
            )
        return out

    async def subscribe_live(self, symbol: str, callback: BarCallback) -> None:
        _ = (symbol, callback)

    async def unsubscribe_live(self, symbol: str) -> None:
        _ = symbol


class SyntheticYearProvider(DataProvider):
    """Generates >350k deterministic 1m bars on-demand per requested chunk without holding all."""

    def __init__(self, symbol: str, start_utc: datetime, total_minutes: int) -> None:
        self._symbol = symbol
        self._start = start_utc
        self._total = total_minutes
        self._end = start_utc + timedelta(minutes=total_minutes - 1)
        self.history_calls = 0

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(supported_timeframes=[Timeframe.M1])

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
        self.history_calls += 1
        first_min = max(0, int((start_utc - self._start).total_seconds() // 60))
        if self._start + timedelta(minutes=first_min) < start_utc:
            first_min += 1
        last_min = min(self._total - 1, int((end_utc - self._start).total_seconds() // 60))
        if last_min < first_min:
            return []
        bars: list[Bar] = []
        for idx in range(first_min, last_min + 1):
            t = self._start + timedelta(minutes=idx)
            px = 2000.0 + (idx % 500) * 0.1
            bars.append(
                Bar(
                    time_utc=t,
                    open=px,
                    high=px + 0.5,
                    low=px - 0.5,
                    close=px + 0.1,
                    volume=10.0,
                )
            )
        return bars

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        return (self._start, self._end) if symbol == self._symbol else None

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        if symbol != self._symbol:
            return []
        return [
            ResolutionCoverageSegment(
                segment_id="seg_year_1m",
                symbol=symbol,
                native_resolution=Timeframe.M1,
                start_utc=self._start,
                end_utc=self._end,
                row_count=self._total,
                source_id="synth",
                source_name="Synthetic",
                priority=100,
                quality_score=100.0,
                is_active=True,
            )
        ]

    async def subscribe_live(self, symbol: str, callback: BarCallback) -> None:
        _ = (symbol, callback)

    async def unsubscribe_live(self, symbol: str) -> None:
        _ = symbol


def _make_bars(
    start: datetime,
    count: int,
    step: timedelta,
    base_price: float = 2000.0,
) -> list[Bar]:
    bars: list[Bar] = []
    for i in range(count):
        px = base_price + i * 0.25
        bars.append(
            Bar(
                time_utc=start + step * i,
                open=px,
                high=px + 0.5,
                low=px - 0.5,
                close=px + 0.1,
                volume=100.0,
            )
        )
    return bars


def test_step_forward_back_symmetry_and_seek() -> None:
    async def scenario() -> None:
        start = datetime(2024, 6, 3, 12, 0, tzinfo=UTC)
        bars_before_gap = _make_bars(start, 5, timedelta(minutes=1))
        # 20-minute missing data gap after 12:04 -> next bar at 12:25
        bars_after_gap = _make_bars(
            datetime(2024, 6, 3, 12, 25, tzinfo=UTC), 5, timedelta(minutes=1)
        )
        provider = InMemoryDataProvider(
            {"EURUSD": {Timeframe.M1: bars_before_gap + bars_after_gap}}
        )
        engine = await ReplayEngine.create(
            provider,
            "EURUSD",
            start_utc=start,
            instrument=_make_instrument("EURUSD", AssetClass.FOREX),
        )

        assert engine.snapshot().cursor_utc == start
        assert engine.snapshot().replay_time_utc == start + timedelta(minutes=1)

        res1 = await engine.step_forward(3)
        assert len(res1.revealed_bars) == 3
        assert engine.snapshot().cursor_utc == start + timedelta(minutes=3)

        # Step across 12:04 -> 12:25 missing-data gap cleanly
        await engine.step_forward(1)
        assert engine.snapshot().cursor_utc == datetime(2024, 6, 3, 12, 4, tzinfo=UTC)
        gap_step = await engine.step_forward(1)
        assert engine.snapshot().cursor_utc == datetime(2024, 6, 3, 12, 25, tzinfo=UTC)
        assert gap_step.state.last_gap is not None
        assert gap_step.state.last_gap.kind == GapKind.DATA_GAP

        # Reverse steps restore exact earlier cursor
        await engine.step_back(2)
        assert engine.snapshot().cursor_utc == start + timedelta(minutes=3)
        await engine.step_back(3)
        assert engine.snapshot().cursor_utc == start

        # Seek inside gap snaps deterministically to next valid bar with SnapNotice
        seek_res = await engine.seek(datetime(2024, 6, 3, 12, 10, tzinfo=UTC))
        assert seek_res.state.cursor_utc == datetime(2024, 6, 3, 12, 25, tzinfo=UTC)
        assert seek_res.state.snap_notice is not None

    asyncio.run(scenario())


def test_resolution_transition_1m_to_5m_without_fabrication() -> None:
    async def scenario() -> None:
        t1m_start = datetime(2026, 11, 13, 21, 55, tzinfo=UTC)
        bars_1m = _make_bars(t1m_start, 5, timedelta(minutes=1), base_price=2600.0)
        t5m_start = datetime(2026, 11, 13, 22, 0, tzinfo=UTC)
        bars_5m = _make_bars(t5m_start, 4, timedelta(minutes=5), base_price=2610.0)
        provider = InMemoryDataProvider(
            {"XAUUSD": {Timeframe.M1: bars_1m, Timeframe.M5: bars_5m}}
        )
        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=datetime(2026, 11, 13, 21, 58, tzinfo=UTC),
            viewed_timeframe=Timeframe.M1,
            instrument=_make_instrument("XAUUSD"),
        )
        assert engine.snapshot().native_resolution_at_cursor == Timeframe.M1

        # Advance to 21:59 (still 1m)
        await engine.step_forward(1)
        assert engine.snapshot().native_resolution_at_cursor == Timeframe.M1

        # Next step crosses 2026-11-13T22:00Z into native 5m cleanly without synthesizing 1m
        crossed = await engine.step_forward(1)
        assert crossed.state.cursor_utc == t5m_start
        assert crossed.state.replay_time_utc == t5m_start + timedelta(minutes=5)
        assert crossed.state.native_resolution_at_cursor == Timeframe.M5
        assert crossed.state.viewed_timeframe == Timeframe.M5
        assert any(ev.event_type == "resolution_changed" for ev in crossed.events)

    asyncio.run(scenario())


def test_timeframe_step_handles_ny_dst_23h_and_25h_daily_candles() -> None:
    async def scenario() -> None:
        # Spring-forward in America/New_York: 2024-03-10 02:00 EST -> EDT.
        # Daily buckets anchored at 17:00 NY:
        #   2024-03-08 Fri: [2024-03-08 22:00Z, 2024-03-09 22:00Z)
        #   Weekend Sun 2024-03-10 opens [2024-03-10 21:00Z .. 2024-03-11 21:00Z) (Sat->Sun 23h)
        #   Fall-back 2024-11-03: 17:00 EDT (21:00Z) -> 17:00 EST (22:00Z) = 25h bucket!
        spring_fri = _make_bars(datetime(2024, 3, 8, 21, 0, tzinfo=UTC), 2, timedelta(hours=1))
        spring_sun = _make_bars(datetime(2024, 3, 10, 22, 0, tzinfo=UTC), 3, timedelta(hours=1))
        # Nov 2 2024 17:00 EDT = Nov 2 21:00Z -> Nov 3 17:00 EST = Nov 3 22:00Z (25h day!)
        fall_bars = _make_bars(datetime(2024, 11, 2, 21, 0, tzinfo=UTC), 28, timedelta(hours=1))

        provider = InMemoryDataProvider(
            {"XAUUSD": {Timeframe.H1: spring_fri + spring_sun + fall_bars}}
        )
        anchor = DailyCandleAnchor(tz="America/New_York", time="17:00")

        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=datetime(2024, 3, 8, 21, 0, tzinfo=UTC),
            viewed_timeframe=Timeframe.D1,
            step_unit=StepUnit.TIMEFRAME,
            anchor=anchor,
            instrument=_make_instrument("XAUUSD"),
        )
        # Step 1 completes the NY 17:00 rollover day at 2024-03-08 21:00Z -> next bar 22:00Z
        #Wait: 2024-03-08 21:00Z is in [Mar 7 22:00Z, Mar 8 22:00Z), 22:00Z opens next D1 bucket.
        step0 = await engine.step_forward(1)
        assert step0.state.cursor_utc == datetime(2024, 3, 8, 22, 0, tzinfo=UTC)

        # Step 2 skips Sat/Sun closure (23h weekend boundary) into Sunday-Monday D1 close
        step1 = await engine.step_forward(1)
        assert step1.state.cursor_utc == datetime(2024, 3, 11, 0, 0, tzinfo=UTC)
        assert step1.state.last_gap is not None
        assert step1.state.last_gap.kind == GapKind.WEEKEND

        # Seek to start of 25-hour fall-back day [2024-11-02 21:00Z, 2024-11-03 22:00Z)
        await engine.seek(datetime(2024, 11, 2, 21, 0, tzinfo=UTC))
        fall_step = await engine.step_forward(1)
        # Last bar closing <= 2024-11-03 22:00Z opens at 21:00Z (full 25h candle)
        assert fall_step.state.replay_time_utc == datetime(2024, 11, 3, 22, 0, tzinfo=UTC)
        assert fall_step.state.cursor_utc == datetime(2024, 11, 3, 21, 0, tzinfo=UTC)

        # Reverse 1 D1 candle steps cleanly back before the 25h bucket
        rev = await engine.step_back(1)
        assert rev.state.cursor_utc == datetime(2024, 3, 11, 0, 0, tzinfo=UTC)

    asyncio.run(scenario())


def test_holiday_gap_classification_and_next_day_open() -> None:
    async def scenario() -> None:
        anchor = DailyCandleAnchor(tz="America/New_York", time="17:00")
        xmas_eve = _make_bars(datetime(2023, 12, 24, 22, 0, tzinfo=UTC), 3, timedelta(hours=1))
        # Skip Dec 25 Christmas holiday -> Dec 26 23:00Z
        post_xmas = _make_bars(datetime(2023, 12, 26, 23, 0, tzinfo=UTC), 3, timedelta(hours=1))
        provider = InMemoryDataProvider({"XAUUSD": {Timeframe.H1: xmas_eve + post_xmas}})
        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=xmas_eve[0].time_utc,
            anchor=anchor,
            instrument=_make_instrument("XAUUSD"),
        )
        nxt = await engine.next_day_open()
        assert nxt.state.cursor_utc == post_xmas[0].time_utc
        assert nxt.state.last_gap is not None
        assert nxt.state.last_gap.kind == GapKind.HOLIDAY

    asyncio.run(scenario())


def test_end_of_data_transitions_to_ended_and_recovers_on_step_back() -> None:
    async def scenario() -> None:
        start = datetime(2025, 1, 2, 0, 0, tzinfo=UTC)
        bars = _make_bars(start, 3, timedelta(minutes=1))
        provider = InMemoryDataProvider({"BTCUSD": {Timeframe.M1: bars}})
        engine = await ReplayEngine.create(
            provider,
            "BTCUSD",
            start_utc=start,
            instrument=_make_instrument("BTCUSD", AssetClass.CRYPTO),
        )

        stepped = await engine.step_forward(2)
        assert stepped.state.status == ReplayStatus.ENDED
        assert any(ev.event_type == "ended" for ev in stepped.events)

        rewound = await engine.step_back(1)
        assert rewound.state.status == ReplayStatus.PAUSED
        assert rewound.state.cursor_utc == start + timedelta(minutes=1)

    asyncio.run(scenario())


def test_simulated_clock_300_bars_per_sec_batched_under_30hz_lossless() -> None:
    async def scenario() -> None:
        start = datetime(2025, 2, 3, 0, 0, tzinfo=UTC)
        bars = _make_bars(start, 350, timedelta(minutes=1))
        provider = InMemoryDataProvider({"XAUUSD": {Timeframe.M1: bars}})

        sim_now = 0.0
        ticks: list[ReplayStepResult] = []
        states: list[ReplayState] = []

        def fake_clock() -> float:
            return sim_now

        async def fake_sleep(seconds: float) -> None:
            nonlocal sim_now
            sim_now += seconds
            await asyncio.sleep(0)

        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start,
            speed=300.0,
            speed_mode=SpeedMode.BARS_PER_SEC,
            monotonic_clock=fake_clock,
            sleep_fn=fake_sleep,
            on_tick=ticks.append,
            on_state=states.append,
        )

        await engine.play()
        for _ in range(45):
            await asyncio.sleep(0)
            if engine.snapshot().status == ReplayStatus.ENDED:
                break

        await engine.pause()
        assert sim_now <= 1.25
        assert len(ticks) <= 36  # <= ~30 Hz batched ticks
        revealed_times = [b.bar.time_utc for t in ticks for b in t.revealed_bars]
        assert revealed_times == [b.time_utc for b in bars[1:]]
        seqs = [t.state.seq for t in ticks]
        assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)

    asyncio.run(scenario())


def test_data_version_change_pauses_and_emits_data_changed() -> None:
    async def scenario() -> None:
        start = datetime(2025, 5, 1, 0, 0, tzinfo=UTC)
        bars = _make_bars(start, 20, timedelta(minutes=1))
        provider = InMemoryDataProvider({"XAUUSD": {Timeframe.M1: bars}})
        version_box = [1]
        events_seen: list[str] = []

        async def fast_sleep(_: float) -> None:
            await asyncio.sleep(0)

        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start,
            speed=10.0,
            data_version=1,
            data_version_getter=lambda: version_box[0],
            sleep_fn=fast_sleep,
            on_event=lambda _, ev: events_seen.append(ev.event_type),
        )
        await engine.play()
        version_box[0] = 2
        changed = await engine.check_data_version()
        assert changed is True
        assert engine.snapshot().status == ReplayStatus.PAUSED
        assert engine.snapshot().data_version == 2
        assert "data_changed" in events_seen

    asyncio.run(scenario())


def test_checkpoint_provider_blocks_rewind_and_persistence_roundtrip(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        class ActiveTradeCheckpoint(CheckpointProvider):
            def has_open_orders_or_positions(self, replay_id: str) -> bool:
                _ = replay_id
                return True

            def create_snapshot(
                self, replay_id: str, replay_time_utc: datetime
            ) -> dict[str, object]:
                return {"replay_id": replay_id, "time": replay_time_utc.isoformat(), "open": 1}

            def restore_snapshot(self, replay_id: str, snapshot: dict[str, object]) -> None:
                _ = (replay_id, snapshot)

        db_mgr = SQLiteConnectionManager(tmp_path / "kandela_replay.db")
        run_migrations(db_mgr)
        pos_repo = ReplayPositionRepository(db_mgr)

        start = datetime(2025, 3, 1, 0, 0, tzinfo=UTC)
        bars = _make_bars(start, 10, timedelta(minutes=1))
        provider = InMemoryDataProvider({"XAUUSD": {Timeframe.M1: bars}})

        manager = ReplayManager(
            provider,
            pos_repo,
            checkpoint_provider=ActiveTradeCheckpoint(),
        )
        engine = await manager.start_session("XAUUSD", start_utc=start + timedelta(minutes=5))

        # Forward step works even with open positions
        await engine.step_forward(2)
        assert engine.snapshot().cursor_utc == start + timedelta(minutes=7)

        # Backward step / backward seek are forbidden with ConflictError
        with pytest.raises(ConflictError):
            await engine.step_back(1)
        with pytest.raises(ConflictError):
            await engine.seek(start)

        # Invalid speed preset fails clearly
        with pytest.raises(BadRequestError):
            await engine.set_speed(42.0)

        # to_dict / from_dict round-trip + SQLite last position restore
        saved_dict = engine.to_dict()
        rehydrated = await ReplayEngine.from_dict(saved_dict, provider)
        assert rehydrated.snapshot().cursor_utc == start + timedelta(minutes=7)
        assert rehydrated.snapshot().seq == engine.snapshot().seq

        await manager.shutdown()
        last_pos = manager.get_last_position("XAUUSD")
        assert last_pos is not None
        assert last_pos.cursor_utc == start + timedelta(minutes=7)

    asyncio.run(scenario())


def test_full_year_over_350k_bars_stays_memory_bounded() -> None:
    async def scenario() -> None:
        total_minutes = 370_000  # ~257 days of continuous 1m bars (>350,000 bars)
        start = datetime(2023, 1, 1, 0, 0, tzinfo=UTC)
        provider = SyntheticYearProvider("XAUUSD", start, total_minutes)

        tracemalloc.start()
        before_current, _ = tracemalloc.get_traced_memory()
        engine = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start,
            max_chunks=6,
            max_bars=25_000,
        )
        # Walk across the entire synthetic year in 5,000-minute seeks & local steps
        for offset in range(0, total_minutes - 10, 5_000):
            await engine.seek(start + timedelta(minutes=offset))
            await engine.step_forward(5)

        current_after, peak_after = tracemalloc.get_traced_memory()
        tracemalloc.stop()

        assert engine.store.cached_chunk_count <= 6
        assert engine.store.cached_bar_count <= 25_000
        assert (current_after - before_current) < 25 * 1024 * 1024
        assert (peak_after - before_current) < 40 * 1024 * 1024
        assert provider.history_calls < 200

    asyncio.run(scenario())
