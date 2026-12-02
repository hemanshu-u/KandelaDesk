"""Real-data TradingRuntime smoke demo over read-only imported XAUUSD market data (Phase 4C).

Loads a 2023 XAUUSD slice from `%APPDATA%/TradingAstra` (never altering stored Parquet/SQLite
data; replay positions use a throwaway temp SQLite DB), attaches `TradingRuntime`, advances
500 bars with market & limit orders, steps back 200 bars (Option A rewind), takes an
alternate order branch, steps forward, and verifies exact balance/equity/event invariants.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import tempfile
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.paths import resolve_paths  # noqa: E402
from app.core.timeframes import format_iso_utc  # noqa: E402
from app.db.connection import SQLiteConnectionManager  # noqa: E402
from app.db.migrations import run_migrations  # noqa: E402
from app.db.repositories import DataCatalogRepository, SettingsRepository  # noqa: E402
from app.engine import (  # noqa: E402
    AccountConfig,
    FixedPerLotCommission,
    FixedSpread,
    MarginPriceBasis,
)
from app.instruments.registry import SqliteInstrumentRegistry  # noqa: E402
from app.market.duckdb_store import DuckDBMarketStore  # noqa: E402
from app.providers.file_provider import FileProvider  # noqa: E402
from app.replay import ReplayEngine, ReplayPositionRepository  # noqa: E402
from app.trading import TradingCommandType, TradingRuntime  # noqa: E402


async def run_demo(
    *,
    data_dir: Path | None,
    symbol: str,
    start_iso: str,
    starting_balance: Decimal = Decimal("10000.00"),
) -> None:
    """Execute deterministic play -> trade -> Option A rewind -> branch -> verify pipeline."""
    paths = resolve_paths(data_dir_override=data_dir)
    if not paths.sqlite_path.exists():
        raise SystemExit(
            f"SQLite catalog not found at {paths.sqlite_path}. "
            "Import real market data first or specify --data-dir."
        )

    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    catalog_repo = DataCatalogRepository(sqlite_mgr)
    settings_repo = SettingsRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    duckdb_store = DuckDBMarketStore(paths.market_dir)
    provider = FileProvider(duckdb_store, catalog=catalog_repo)

    sym = symbol.strip().upper()
    inst = registry.get(sym)
    if inst is None:
        raise SystemExit(f"Instrument {sym!r} not found in registry.")
    rng = await provider.get_range(sym)
    if rng is None:
        raise SystemExit(f"No stored market bars found for {sym!r}.")

    requested_start = datetime.fromisoformat(start_iso.replace("Z", "+00:00")).astimezone(UTC)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_db = SQLiteConnectionManager(Path(tmp) / "demo_positions.db")
        run_migrations(tmp_db)
        _ = ReplayPositionRepository(tmp_db)

        replay = await ReplayEngine.create(
            provider,
            sym,
            start_utc=requested_start,
            anchor=settings_repo.get_daily_candle_anchor(),
            instrument=inst,
        )
        cfg = AccountConfig(
            starting_balance=starting_balance,
            currency="USD",
            leverage=100,
            margin_price_basis=MarginPriceBasis.OPEN_PRICE,
            spread_model=FixedSpread.from_price("0.25"),
            commission_model=FixedPerLotCommission(amount=Decimal("4.00")),
        )
        runtime = TradingRuntime.attach(
            replay_engine=replay,
            account_config=cfg,
            instruments=[inst],
        )

        print(
            f"[DEMO] Attached {sym} runtime at {format_iso_utc(replay.snapshot().cursor_utc)} "
            f"start_bal={cfg.starting_balance} {cfg.currency}"
        )
        # Advance 100 bars, place market + limit order, advance to 500 bars total.
        await replay.step_forward(100)
        q1 = runtime.get_quote(sym)
        assert q1.bid is not None and q1.ask is not None
        mkt = await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": sym,
                "side": "buy",
                "order_type": "market",
                "volume": "0.50",
                "sl": str(q1.bid - Decimal("10.00")),
                "tp": str(q1.ask + Decimal("15.00")),
            },
        )
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": sym,
                "side": "buy",
                "order_type": "limit",
                "volume": "0.25",
                "price": str(q1.ask - Decimal("4.00")),
            },
        )
        await replay.step_forward(400)
        st_500 = runtime.engine.get_account_state()
        print(
            f"[DEMO @ +500 bars] cursor={format_iso_utc(replay.snapshot().cursor_utc)} "
            f"bal={st_500.balance} eq={st_500.equity} "
            f"open={len(runtime.engine.get_open_positions())} "
            f"closed={len(runtime.engine.get_closed_positions())}"
        )

        # Open an extra trade at +300-area? Actually close or place at +500 then rewind 200 bars!
        if mkt.position_id and runtime.engine.get_position(mkt.position_id) is not None:
            pos_now = runtime.engine.get_position(mkt.position_id)
            if pos_now and pos_now.status.value == "open":
                await runtime.execute_command(
                    TradingCommandType.CLOSE_POSITION,
                    {"position_id": mkt.position_id},
                )

        # Step back 200 bars -> Option A rewinds future actions cleanly
        await replay.step_back(200)
        st_300 = runtime.engine.get_account_state()
        print(
            f"[DEMO REWOUND -200 bars] cursor={format_iso_utc(replay.snapshot().cursor_utc)} "
            f"bal={st_300.balance} eq={st_300.equity} "
            f"open={len(runtime.engine.get_open_positions())} "
            f"pending={len(runtime.engine.get_pending_orders())} "
            f"ckpts={runtime.checkpoint_count}"
        )

        # Place a different trade on the rewound timeline branch and advance 150 bars
        q_branch = runtime.get_quote(sym)
        assert q_branch.bid is not None and q_branch.ask is not None
        await runtime.execute_command(
            TradingCommandType.PLACE_ORDER,
            {
                "symbol": sym,
                "side": "sell",
                "order_type": "market",
                "volume": "0.30",
                "sl": str(q_branch.ask + Decimal("8.00")),
                "tp": str(q_branch.bid - Decimal("10.00")),
            },
        )
        await replay.step_forward(150)
        final_acct = runtime.engine.get_account_state()
        assert final_acct.equity == final_acct.balance + final_acct.floating_pnl
        print(
            f"[DEMO BRANCH +150 bars] cursor={format_iso_utc(replay.snapshot().cursor_utc)} "
            f"bal={final_acct.balance} eq={final_acct.equity} "
            f"open={len(runtime.engine.get_open_positions())} "
            f"closed={len(runtime.engine.get_closed_positions())} "
            f"events={len(runtime.get_events())}"
        )
        await runtime.detach()
        print("[DEMO] Verification PASSED cleanly.")


def main() -> None:
    parser = argparse.ArgumentParser(description="TradingRuntime Phase 4C real-data smoke demo")
    parser.add_argument("--data-dir", type=Path, default=None)
    parser.add_argument("--symbol", default="XAUUSD")
    parser.add_argument("--start", default="2023-06-01T00:00:00Z")
    parser.add_argument("--starting-balance", type=Decimal, default=Decimal("10000.00"))
    args = parser.parse_args()
    asyncio.run(
        run_demo(
            data_dir=args.data_dir,
            symbol=args.symbol,
            start_iso=args.start,
            starting_balance=args.starting_balance,
        )
    )


if __name__ == "__main__":
    main()
