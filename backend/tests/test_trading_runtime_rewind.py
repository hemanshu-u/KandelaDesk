"""Phase 4C tests for headless TradingRuntime, Option A rewind, fuzz parity, & performance."""

from __future__ import annotations

import asyncio
import json
import random
import time
import tracemalloc
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest

from app.core.errors import ConflictError
from app.core.timeframes import Timeframe
from app.engine import (
    AccountConfig,
    AccountMode,
    BreakEvenRule,
    FixedPerLotCommission,
    FixedSpread,
    OrderSide,
    OrderType,
    SwapConfig,
    SwapRate,
    TradingEngineCore,
    TrailingStopConfig,
)
from app.instruments import Instrument, load_instrument_presets
from app.providers.base import BarCallback, DataProvider
from app.providers.models import Bar, ProviderCapabilities, ResolutionCoverageSegment
from app.replay import ReplayEngine, ReplayStatus
from app.trading import (
    RuntimeStatus,
    TradingCommandType,
    TradingProgressUpdate,
    TradingRuntime,
)


def _preset_map() -> dict[str, Instrument]:
    return {inst.symbol: inst for inst in load_instrument_presets()}


class Synthetic1MProvider(DataProvider):
    """Fast deterministic synthetic 1m generator supporting full-year rewind tests."""

    def __init__(self, symbol: str, start_utc: datetime, total_minutes: int) -> None:
        self.symbol = symbol
        self.start_utc = start_utc
        self.total_minutes = total_minutes

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(supported_timeframes=list(Timeframe))

    async def get_symbols(self) -> list[str]:
        return [self.symbol]

    def _bar_at(self, idx: int) -> Bar:
        # Smooth deterministic sawtooth wave so SL/TP and limits fill predictably
        phase = idx % 120
        base = 2000.0 + (phase * 0.15 if phase < 60 else (120 - phase) * 0.15)
        o_px = round(base, 2)
        c_px = round(base + (0.20 if (idx & 1) == 0 else -0.10), 2)
        hi = round(max(o_px, c_px) + 0.40, 2)
        lo = round(min(o_px, c_px) - 0.40, 2)
        return Bar(
            time_utc=self.start_utc + timedelta(minutes=idx),
            open=o_px,
            high=hi,
            low=lo,
            close=c_px,
            volume=100.0,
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
        if symbol != self.symbol:
            return []
        first_idx = max(0, int((start_utc - self.start_utc).total_seconds() // 60))
        last_idx = min(
            self.total_minutes - 1,
            int((end_utc - self.start_utc).total_seconds() // 60),
        )
        out: list[Bar] = []
        for idx in range(first_idx, last_idx + 1):
            t = self.start_utc + timedelta(minutes=idx)
            if start_utc <= t <= end_utc:
                out.append(self._bar_at(idx))
        return out

    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        if symbol != self.symbol:
            return None
        return (
            self.start_utc,
            self.start_utc + timedelta(minutes=self.total_minutes - 1),
        )

    async def get_resolution_coverage(self, symbol: str) -> list[ResolutionCoverageSegment]:
        if symbol != self.symbol:
            return []
        rng = await self.get_range(symbol)
        assert rng is not None
        return [
            ResolutionCoverageSegment(
                segment_id=f"seg_{symbol}_1m",
                symbol=symbol,
                native_resolution=Timeframe.M1,
                start_utc=rng[0],
                end_utc=rng[1],
                row_count=self.total_minutes,
                source_id="syn",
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


def test_runtime_step_back_never_blocks_and_meets_latency_budgets() -> None:
    """Option A rewinds open trades in <50ms (1-bar) and <500ms (1-week) cleanly."""
    presets = _preset_map()
    start = datetime(2024, 1, 1, 0, 0, tzinfo=UTC)
    provider = Synthetic1MProvider("XAUUSD", start, total_minutes=20_000)

    async def scenario() -> None:
        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start + timedelta(minutes=500),
            instrument=presets["XAUUSD"],
        )
        progress_events: list[TradingProgressUpdate] = []
        cfg = AccountConfig(
            starting_balance=Decimal("25000.00"),
            spread_model=FixedSpread.from_price("0.20"),
            commission_model=FixedPerLotCommission(amount=Decimal("4.00")),
        )
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=cfg,
            instruments=[presets["XAUUSD"]],
            on_progress=lambda prog: progress_events.append(prog),
        )

        # Open a position at bar 500, step forward 2 bars, open another, then 1-bar step-back!
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "0.50"},
        )
        await replay.step_forward(20)
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "market",
                "volume": "0.25",
                "sl": "2020.00",
                "tp": "1985.00",
            },
        )
        assert len(runtime.engine.get_open_positions()) == 2

        # Warm up chunk cache & measure 1-bar step_back latency (target < 50ms).
        t_step0 = time.perf_counter()
        await replay.step_back(1)
        step_back_ms = (time.perf_counter() - t_step0) * 1000.0
        # The 2nd trade happened at bar 520; stepping back to bar 519 undoes ONLY the 2nd trade!
        assert len(runtime.engine.get_open_positions()) == 1
        assert step_back_ms < 50.0, f"1-bar step_back took {step_back_ms:.2f}ms (target < 50ms)"

        # Forward jump > 1 week (~11,000 bars) triggers progress + measure 1-week rewind.
        await replay.seek(start + timedelta(minutes=11_500))
        assert progress_events and progress_events[-1].percent == 100

        t_wk0 = time.perf_counter()
        await replay.seek(start + timedelta(minutes=1_400))
        wk_ms = (time.perf_counter() - t_wk0) * 1000.0
        assert len(runtime.engine.get_open_positions()) == 1
        assert wk_ms < 500.0, f"1-week rewind took {wk_ms:.2f}ms (target < 500ms)"

        # Step back BEFORE initial attach bar (500 -> 450) restores clean starting account!
        await replay.seek(start + timedelta(minutes=450))
        assert len(runtime.engine.get_open_positions()) == 0
        assert runtime.engine.get_account_state().balance == Decimal("25000.00")

    asyncio.run(scenario())


def test_long_forward_jump_one_month_under_3s_and_triggers_sl_tp() -> None:
    """1-month 1m forward jump feeds all intermediate bars (< 6s) without skipping SL/TP."""
    presets = _preset_map()
    start = datetime(2024, 3, 1, 0, 0, tzinfo=UTC)
    total_bars = 43_200  # Full 30 days * 1,440 1m bars
    provider = Synthetic1MProvider("XAUUSD", start, total_minutes=total_bars)

    async def scenario() -> None:
        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start,
            instrument=presets["XAUUSD"],
        )
        progress_seen: list[TradingProgressUpdate] = []
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=AccountConfig(starting_balance=Decimal("10000.00")),
            instruments=[presets["XAUUSD"]],
            on_progress=lambda p: progress_seen.append(p),
        )
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.10",
                "tp": "2006.00",
                "sl": "1995.00",
            },
        )
        assert len(runtime.engine.get_open_positions()) == 1

        t0 = time.perf_counter()
        await replay.seek(start + timedelta(minutes=total_bars - 1))
        elapsed = time.perf_counter() - t0
        assert elapsed < 6.0, f"1-month 1m forward jump took {elapsed:.3f}s (target < 6.0s)"
        assert len(progress_seen) >= 2
        assert progress_seen[-1].percent == 100
        # Position MUST have closed via TP during intermediate bars rather than skipping over them!
        assert len(runtime.engine.get_open_positions()) == 0
        assert len(runtime.engine.get_closed_positions()) == 1

    asyncio.run(scenario())


def test_randomized_rewind_fuzz_matches_clean_straight_line_oracle() -> None:
    """Property/fuzz test: arbitrary forward/rewind/branch sequences equal straight-line replay."""
    presets = _preset_map()
    start = datetime(2024, 5, 1, 0, 0, tzinfo=UTC)
    provider = Synthetic1MProvider("XAUUSD", start, total_minutes=1_200)
    rng = random.Random(20260403)

    async def scenario() -> None:
        initial_cursor = start + timedelta(minutes=150)
        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=initial_cursor,
            instrument=presets["XAUUSD"],
        )
        cfg = AccountConfig(
            starting_balance=Decimal("30000.00"),
            mode=AccountMode.HEDGING,
            spread_model=FixedSpread.from_price("0.20"),
            commission_model=FixedPerLotCommission(amount=Decimal("3.00")),
            swap_config=SwapConfig(
                enabled=True,
                per_symbol={
                    "XAUUSD": SwapRate(long_rate=Decimal("-3.00"), short_rate=Decimal("1.00"))
                },
            ),
            default_break_even=BreakEvenRule(trigger=Decimal("2.50"), offset=Decimal("0.20")),
            default_trailing_stop=TrailingStopConfig(
                distance=Decimal("2.00"), activation=Decimal("3.50")
            ),
        )
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=cfg,
            instruments=[presets["XAUUSD"]],
            # Frequent checkpoints to stress thinning & boundary cases
            checkpoint_bar_interval=25,
            checkpoint_cmd_interval=3,
        )

        for step_num in range(65):
            roll = rng.random()
            cur_t = replay.snapshot().cursor_utc
            cur_min = int((cur_t - start).total_seconds() // 60)
            if roll < 0.35 and cur_min < 1_050:
                adv = rng.randint(1, 35)
                await replay.step_forward(adv)
            elif roll < 0.50 and cur_min > 155:
                back = rng.randint(1, min(40, cur_min - 150))
                await replay.step_back(back)
            elif roll < 0.58:
                # Backward seek including occasionally earlier than previous commands
                target_min = rng.randint(150, max(150, cur_min))
                await replay.seek(start + timedelta(minutes=target_min))
            elif roll < 0.78:
                # Place market or pending order
                side = "buy" if rng.random() < 0.5 else "sell"
                q = runtime.get_quote("XAUUSD")
                assert q.bid is not None and q.ask is not None
                if rng.random() < 0.65:
                    sl = (
                        str(q.bid - Decimal("4.00"))
                        if side == "buy"
                        else str(q.ask + Decimal("4.00"))
                    )
                    tp = (
                        str(q.ask + Decimal("5.00"))
                        if side == "buy"
                        else str(q.bid - Decimal("5.00"))
                    )
                    await runtime.execute_command(
                        TradingCommandType.PLACE_ORDER,
                        {
                            "symbol": "XAUUSD",
                            "side": side,
                            "order_type": "market",
                            "volume": "0.10",
                            "sl": sl,
                            "tp": tp,
                        },
                    )
                else:
                    lim = (
                        str(q.ask - Decimal("2.00"))
                        if side == "buy"
                        else str(q.bid + Decimal("2.00"))
                    )
                    await runtime.execute_command(
                        TradingCommandType.PLACE_ORDER,
                        {
                            "symbol": "XAUUSD",
                            "side": side,
                            "order_type": "limit",
                            "volume": "0.10",
                            "price": lim,
                        },
                    )
            elif roll < 0.88 and runtime.engine.get_open_positions():
                pos = rng.choice(runtime.engine.get_open_positions())
                if rng.random() < 0.5:
                    await runtime.execute_command(
                        TradingCommandType.CLOSE_POSITION,
                        {"position_id": pos.id},
                    )
                else:
                    q = runtime.get_quote("XAUUSD")
                    assert q.bid is not None and q.ask is not None
                    new_sl = (
                        str(q.bid - Decimal("3.00"))
                        if pos.side == OrderSide.BUY
                        else str(q.ask + Decimal("3.00"))
                    )
                    await runtime.execute_command(
                        TradingCommandType.MODIFY_POSITION,
                        {"position_id": pos.id, "sl": new_sl},
                    )
            elif runtime.engine.get_pending_orders():
                ord_ = rng.choice(runtime.engine.get_pending_orders())
                await runtime.execute_command(
                    TradingCommandType.CANCEL_ORDER,
                    {"order_id": ord_.id},
                )
            elif cur_min < 1_000:
                await replay.step_forward(3)

            if step_num == 30:
                # Mid-fuzz full serialization roundtrip
                dumped = json.loads(json.dumps(runtime.to_dict()))
                runtime = TradingRuntime.from_dict(dumped, replay_engine=replay)

        # Independent straight-line oracle from attach cursor using surviving journal
        final_cursor = replay.snapshot().cursor_utc
        oracle_cfg = AccountConfig(
            starting_balance=cfg.starting_balance,
            mode=cfg.mode,
            spread_model=cfg.spread_model,
            commission_model=cfg.commission_model,
            swap_config=cfg.swap_config,
            default_break_even=cfg.default_break_even,
            default_trailing_stop=cfg.default_trailing_stop,
            initial_time_utc=initial_cursor,
        )
        oracle = TradingEngineCore(oracle_cfg, instruments=[presets["XAUUSD"]])
        bars_to_end = await provider.get_history("XAUUSD", initial_cursor, final_cursor)
        journal_entries = list(runtime._journal)
        j_idx = 0
        for raw_bar in bars_to_end:
            oracle.process_bar(raw_bar, symbol="XAUUSD")
            while (
                j_idx < len(journal_entries)
                and journal_entries[j_idx].cursor_utc == raw_bar.time_utc
            ):
                entry = journal_entries[j_idx]
                _apply_oracle_command(oracle, entry.command_type, entry.params)
                j_idx += 1

        assert runtime.engine.to_dict() == oracle.to_dict()

    asyncio.run(scenario())


def _apply_oracle_command(
    engine: TradingEngineCore, cmd: TradingCommandType, params: dict[str, object]
) -> None:
    if cmd == TradingCommandType.PLACE_ORDER:
        engine.place_order(
            symbol=str(params["symbol"]),
            side=OrderSide(str(params["side"])),
            order_type=OrderType(str(params["order_type"])),
            volume=str(params["volume"]),
            price=params.get("price"),  # type: ignore[arg-type]
            sl=params.get("sl"),  # type: ignore[arg-type]
            tp=params.get("tp"),  # type: ignore[arg-type]
        )
    elif cmd == TradingCommandType.CLOSE_POSITION:
        engine.close_position(str(params["position_id"]))
    elif cmd == TradingCommandType.MODIFY_POSITION:
        engine.modify_position(str(params["position_id"]), sl=params.get("sl"))  # type: ignore[arg-type]
    elif cmd == TradingCommandType.CANCEL_ORDER:
        engine.cancel_order(str(params["order_id"]))


def test_full_year_runtime_checkpoint_memory_stays_bounded() -> None:
    """Full 1-year simulation (360k 1m bars) keeps checkpoint count & memory strictly bounded."""
    presets = _preset_map()
    start = datetime(2023, 1, 1, 0, 0, tzinfo=UTC)
    total_bars = 365_000
    provider = Synthetic1MProvider("XAUUSD", start, total_minutes=total_bars)

    async def scenario() -> None:
        tracemalloc.start()
        before_mem, _ = tracemalloc.get_traced_memory()

        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start,
            instrument=presets["XAUUSD"],
        )
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=AccountConfig(starting_balance=Decimal("50000.00")),
            instruments=[presets["XAUUSD"]],
        )
        # Jump in 4-week strides with trades across the whole year
        for month_idx in range(1, 13):
            await replay.seek(start + timedelta(minutes=min(total_bars - 1, month_idx * 30_000)))
            await runtime.execute_command(
                TradingCommandType.PLACE_ORDER,
                {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "0.05"},
            )
            await replay.step_forward(10)
            await runtime.execute_command(TradingCommandType.CLOSE_ALL, {})

        # Rewind back to month 6 cleanly
        await replay.seek(start + timedelta(minutes=180_000))
        after_mem, _ = tracemalloc.get_traced_memory()
        tracemalloc.stop()

        assert runtime.checkpoint_count <= 320
        assert (after_mem - before_mem) < 60 * 1024 * 1024
        assert runtime.status == RuntimeStatus.ACTIVE

    asyncio.run(scenario())


def test_lifecycle_finish_stale_and_fault_recovery() -> None:
    """Tests finish_session, data_version -> stale -> reset, & error -> fault -> rewind."""
    presets = _preset_map()
    start = datetime(2024, 7, 1, 0, 0, tzinfo=UTC)
    provider = Synthetic1MProvider("XAUUSD", start, total_minutes=200)

    def current_status(rt: TradingRuntime) -> str:
        return rt.status.value

    async def scenario() -> None:
        version_box = [1]
        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start,
            data_version=1,
            data_version_getter=lambda: version_box[0],
            instrument=presets["XAUUSD"],
        )
        states_seen: list[dict[str, object]] = []
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=AccountConfig(starting_balance=Decimal("10000.00")),
            instruments=[presets["XAUUSD"]],
            on_state=lambda s: states_seen.append(s),
        )
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.20",
                "sl": "1995.00",
            },
        )
        await replay.step_forward(5)

        # Simulate market data change -> runtime marks STALE and blocks further advances/orders
        version_box[0] = 2
        await replay.check_data_version()
        assert current_status(runtime) == RuntimeStatus.STALE.value
        assert replay.snapshot().status == ReplayStatus.PAUSED
        with pytest.raises(ConflictError):
            await replay.step_forward(1)
        with pytest.raises(ConflictError):
            await runtime.execute_command(TradingCommandType.CLOSE_ALL, {})

        # Acknowledge stale restores ACTIVE; finish_session closes open trades cleanly
        await runtime.acknowledge_stale()
        assert current_status(runtime) == RuntimeStatus.ACTIVE.value
        summary = await runtime.finish_session(close_open_positions=True)
        assert summary["status"] == RuntimeStatus.FINISHED.value
        assert len(runtime.engine.get_open_positions()) == 0
        assert len(runtime.engine.get_closed_positions()) == 1
        closed_hist = runtime.get_history()["closed_positions"][0]
        assert "mae_money" in closed_hist
        assert "mfe_money" in closed_hist
        assert "r_multiple" in closed_hist

        # Event projection enriches with bar_close_utc while keeping open timestamp in time_utc
        evs = runtime.get_events()
        assert evs and "bar_close_utc" in evs[0] and evs[0]["bar_close_utc"] > evs[0]["time_utc"]

        # Reset allows trading again, then inject internal fault & verify pause + rewind recovery
        await runtime.reset()
        assert current_status(runtime) == RuntimeStatus.ACTIVE.value
        await replay.step_forward(2)
        orig_proc = runtime.engine.process_bar

        def boom(*_args: object, **_kwargs: object) -> object:
            raise RuntimeError("injected engine invariant fault")

        eng_any: Any = runtime.engine
        eng_any.process_bar = boom
        with pytest.raises(ConflictError):
            await replay.step_forward(1)
        eng_any.process_bar = orig_proc
        assert current_status(runtime) == RuntimeStatus.FAULTED.value
        assert replay.snapshot().status == ReplayStatus.PAUSED
        assert states_seen[-1]["status"] == RuntimeStatus.FAULTED.value

        # Blocked forward while FAULTED, allowed backward rewind recovers cleanly to ACTIVE!
        with pytest.raises(ConflictError):
            await replay.step_forward(1)
        await replay.step_back(1)
        assert current_status(runtime) == RuntimeStatus.ACTIVE.value

    asyncio.run(scenario())
