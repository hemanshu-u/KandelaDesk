"""Repeatable benchmark for 5,000-bar cold & warm candle queries over real imported data."""

from __future__ import annotations

import argparse
import asyncio
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.candles import CandleCache, CandleService  # noqa: E402
from app.core.paths import resolve_paths  # noqa: E402
from app.core.timeframes import Timeframe  # noqa: E402
from app.db.connection import SQLiteConnectionManager  # noqa: E402
from app.db.repositories import DataCatalogRepository, SettingsRepository  # noqa: E402
from app.instruments.registry import SqliteInstrumentRegistry  # noqa: E402
from app.market.duckdb_store import DuckDBMarketStore  # noqa: E402
from app.providers.file_provider import FileProvider  # noqa: E402

BENCHMARK_TIMEFRAMES: list[tuple[Timeframe, datetime | None]] = [
    (Timeframe.M1, datetime(2020, 12, 31, 23, 59, tzinfo=UTC)),
    (Timeframe.M5, datetime(2020, 12, 31, 23, 59, tzinfo=UTC)),
    (Timeframe.M15, datetime(2020, 12, 31, 23, 59, tzinfo=UTC)),
    (Timeframe.H1, None),
    (Timeframe.H4, None),
    (Timeframe.D1, None),
    (Timeframe.W1, None),
    (Timeframe.MN1, None),
]


async def run_benchmark(*, symbol: str, limit: int, data_dir: Path | None) -> list[dict[str, object]]:
    paths = resolve_paths(data_dir_override=data_dir)
    if not paths.sqlite_path.exists():
        raise SystemExit(f"SQLite DB not found at {paths.sqlite_path}")

    mgr = SQLiteConnectionManager(paths.sqlite_path)
    settings_repo = SettingsRepository(mgr)
    catalog = DataCatalogRepository(mgr)
    registry = SqliteInstrumentRegistry(mgr)
    store = DuckDBMarketStore(paths.market_dir)
    provider = FileProvider(store, catalog=catalog)

    results: list[dict[str, object]] = []
    with tempfile.TemporaryDirectory() as tmp_cache:
        cache = CandleCache(Path(tmp_cache) / "candles")
        service = CandleService(
            provider=provider,
            catalog=catalog,
            settings_repo=settings_repo,
            registry=registry,
            cache=cache,
        )

        for tf, before_dt in BENCHMARK_TIMEFRAMES:
            t0 = time.perf_counter()
            cold = await service.get_candles(
                symbol=symbol,
                timeframe=tf,
                before_utc=before_dt,
                limit=limit,
            )
            cold_ms = (time.perf_counter() - t0) * 1000.0

            t1 = time.perf_counter()
            warm = await service.get_candles(
                symbol=symbol,
                timeframe=tf,
                before_utc=before_dt,
                limit=limit,
            )
            warm_ms = (time.perf_counter() - t1) * 1000.0

            results.append(
                {
                    "timeframe": tf.value,
                    "bars_returned": warm.count,
                    "cold_ms": round(cold_ms, 1),
                    "warm_ms": round(warm_ms, 1),
                    "cache_file_kb": round(
                        cache.cache_path(
                            symbol, tf, warm.anchor, warm.data_version
                        ).stat().st_size
                        / 1024.0,
                        1,
                    )
                    if cache.has_cache(symbol, tf, warm.anchor, warm.data_version)
                    else 0.0,
                }
            )
            assert cold.count == warm.count
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark CandleService cold & warm latency.")
    parser.add_argument("--symbol", default="XAUUSD")
    parser.add_argument("--limit", type=int, default=5000)
    parser.add_argument("--data-dir", type=Path, default=None)
    args = parser.parse_args()

    rows = asyncio.run(run_benchmark(symbol=args.symbol, limit=args.limit, data_dir=args.data_dir))
    print(f"Benchmark ({args.symbol}, limit={args.limit}):")
    print(f"{'TF':<6} {'Bars':>7} {'Cold (ms)':>11} {'Warm (ms)':>11} {'Cache (KB)':>12}")
    print("-" * 52)
    for r in rows:
        print(
            f"{str(r['timeframe']):<6} {int(r['bars_returned']):>7} "
            f"{float(r['cold_ms']):>11.1f} {float(r['warm_ms']):>11.1f} "
            f"{float(r['cache_file_kb']):>12.1f}"
        )


if __name__ == "__main__":
    main()
