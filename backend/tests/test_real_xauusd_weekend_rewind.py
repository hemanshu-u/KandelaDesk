"""Step 0 (Phase 6A): Real-data XAUUSD 2018 & 2025 weekend play + rewind parity test.

Reads imported local XAUUSD 1m bars strictly read-only from configured AppData
when available, skips cleanly on ephemeral CI environments without local data.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest

from app.core.paths import resolve_paths
from app.core.timeframes import Timeframe
from app.db.connection import SQLiteConnectionManager
from app.db.repositories import DataCatalogRepository
from app.engine import (
    AccountConfig,
    FixedPerLotCommission,
    FixedSpread,
    OrderSide,
    OrderType,
    SwapConfig,
    SwapRate,
    TradingEngineCore,
)
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.file_provider import FileProvider
from app.replay import ReplayEngine
from app.trading import TradingCommandType, TradingRuntime


def _apply_oracle_command(
    engine: TradingEngineCore,
    command_type: TradingCommandType,
    params: dict[str, Any],
) -> None:
    if command_type == TradingCommandType.PLACE_ORDER:
        engine.place_order(
            symbol=str(params["symbol"]),
            side=OrderSide(str(params["side"])),
            order_type=OrderType(str(params["order_type"])),
            volume=Decimal(str(params["volume"])),
            price=params.get("price"),
            sl=params.get("sl"),
            tp=params.get("tp"),
        )
    elif command_type == TradingCommandType.MODIFY_POSITION:
        engine.modify_position(
            str(params["position_id"]),
            sl=params.get("sl"),
            tp=params.get("tp"),
        )
    elif command_type == TradingCommandType.CLOSE_POSITION:
        engine.close_position(str(params["position_id"]), volume=params.get("volume"))
    elif command_type == TradingCommandType.CANCEL_ORDER:
        engine.cancel_order(str(params["order_id"]))


@pytest.mark.parametrize(
    ("year", "start_iso", "friday_cutoff_iso", "monday_min_iso"),
    [
        (
            2018,
            "2018-06-08T19:00:00Z",
            "2018-06-09T00:00:00Z",
            "2018-06-10T22:00:00Z",
        ),
        (
            2025,
            "2025-06-06T19:00:00Z",
            "2025-06-07T00:00:00Z",
            "2025-06-08T22:00:00Z",
        ),
    ],
)
def test_real_xauusd_weekend_play_and_rewind_parity(
    year: int,
    start_iso: str,
    friday_cutoff_iso: str,
    monday_min_iso: str,
) -> None:
    """Trading XAUUSD across a weekend and rewinding back matches a straight-line run."""
    paths = resolve_paths()
    if not paths.sqlite_path.exists():
        pytest.skip(
            "Local KandelaDesk/TradingAstra SQLite DB not present; skipping real-data test."
        )

    store = DuckDBMarketStore(paths.market_dir)
    if not store.resolve_glob_files(store.symbol_resolution_glob("XAUUSD", Timeframe.M1)):
        pytest.skip("Local XAUUSD 1m Parquet files not present; skipping real-data test.")

    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    inst = registry.get("XAUUSD")
    if inst is None:
        pytest.skip("XAUUSD instrument missing from local registry.")

    provider = FileProvider(store, catalog=DataCatalogRepository(sqlite_mgr))
    start_utc = datetime.fromisoformat(start_iso.replace("Z", "+00:00")).astimezone(UTC)
    friday_cutoff = datetime.fromisoformat(friday_cutoff_iso.replace("Z", "+00:00")).astimezone(UTC)
    monday_min = datetime.fromisoformat(monday_min_iso.replace("Z", "+00:00")).astimezone(UTC)

    async def scenario() -> None:
        rng = await provider.get_range("XAUUSD")
        if rng is None or rng[0] > start_utc or rng[1] < monday_min:
            pytest.skip(f"Local XAUUSD dataset does not cover {year} weekend test range.")

        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=start_utc,
            instrument=inst,
        )
        cfg = AccountConfig(
            starting_balance=Decimal("10000.00"),
            spread_model=FixedSpread.from_price("0.25"),
            commission_model=FixedPerLotCommission(amount=Decimal("4.00")),
            swap_config=SwapConfig(
                enabled=True,
                per_symbol={
                    "XAUUSD": SwapRate(long_rate=Decimal("-2.50"), short_rate=Decimal("0.80"))
                },
            ),
        )
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=cfg,
            instruments=[inst],
        )
        initial_cursor = replay.snapshot().cursor_utc

        # Friday session before weekend close: open a market trade & pending limit
        await replay.step_forward(40)
        q_fri = runtime.get_quote("XAUUSD")
        assert q_fri.bid is not None and q_fri.ask is not None
        fri_mkt = await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "buy",
                "order_type": "market",
                "volume": "0.20",
                "sl": str(q_fri.bid - Decimal("15.00")),
                "tp": str(q_fri.ask + Decimal("20.00")),
            },
        )
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "limit",
                "volume": "0.15",
                "price": str(q_fri.bid + Decimal("5.00")),
            },
        )
        pre_weekend_cursor = replay.snapshot().cursor_utc
        assert pre_weekend_cursor < friday_cutoff

        # Step forward across the weekend into Sunday/Monday reopen
        await replay.step_forward(200)
        across_cursor = replay.snapshot().cursor_utc
        assert across_cursor >= monday_min

        # Trade after weekend reopen (must be undone after rewind across weekend)
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "market",
                "volume": "0.10",
            },
        )
        await replay.step_forward(30)
        assert len(runtime.engine.get_open_positions()) >= 2

        # Rewind cleanly back across the weekend to Friday
        await replay.step_back(230)
        rewound_cursor = replay.snapshot().cursor_utc
        assert rewound_cursor == pre_weekend_cursor
        assert rewound_cursor < friday_cutoff

        # Post-rewind branch: adjust Friday trade SL and step forward across weekend again
        if fri_mkt.position_id and runtime.engine.get_position(fri_mkt.position_id) is not None:
            q_rewound = runtime.get_quote("XAUUSD")
            assert q_rewound.bid is not None
            await runtime.execute_command(
                TradingCommandType.MODIFY_POSITION,
                {
                    "position_id": fri_mkt.position_id,
                    "sl": str(q_rewound.bid - Decimal("12.00")),
                },
            )
        await replay.step_forward(180)
        final_cursor = replay.snapshot().cursor_utc
        assert final_cursor >= monday_min

        # Independent straight-line oracle over the exact same real 1m bars & surviving journal
        oracle_cfg = AccountConfig(
            starting_balance=cfg.starting_balance,
            spread_model=cfg.spread_model,
            commission_model=cfg.commission_model,
            swap_config=cfg.swap_config,
            initial_time_utc=initial_cursor,
        )
        oracle = TradingEngineCore(oracle_cfg, instruments=[inst])
        bars = await provider.get_history("XAUUSD", initial_cursor, final_cursor)
        assert bars, "Expected non-empty real 1m bars across weekend"
        journal = list(runtime._journal)
        j_idx = 0
        for raw_bar in bars:
            oracle.process_bar(raw_bar, symbol="XAUUSD")
            while j_idx < len(journal) and journal[j_idx].cursor_utc == raw_bar.time_utc:
                entry = journal[j_idx]
                _apply_oracle_command(oracle, entry.command_type, entry.params)
                j_idx += 1

        assert runtime.engine.to_dict() == oracle.to_dict()
        await runtime.detach()

    asyncio.run(scenario())
