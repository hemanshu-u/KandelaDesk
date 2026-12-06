"""Deterministic, seeded synthetic 1m market dataset generator (`SAMPLE_XAUUSD`)."""

from __future__ import annotations

import hashlib
import math
import os
import random
import shutil
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from app.candles import CandleCache
from app.core.paths import KandelaPaths
from app.core.timeframes import Timeframe, format_iso_utc, utc_now
from app.db.repositories import DataCatalogRepository
from app.ingestion.purge import purge_symbol_market_data
from app.ingestion.reconciler import compute_and_store_seams, reconcile_symbol_overlaps
from app.instruments.models import AssetClass, Instrument, MarginMode, TradingHoursHint
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.validation.engine import BarInputRow, StreamingSegmentValidator

SAMPLE_SYMBOL = "SAMPLE_XAUUSD"
SAMPLE_IMPORTER_VERSION = "synthetic-sample-1.0"
SAMPLE_SOURCE_NAME = "Built-in Synthetic Sample Generator (Synthetic, not real prices)"
SAMPLE_DISPLAY_NAME = "Sample Gold vs USD (Synthetic, not real prices)"
SAMPLE_NOTICE = "Synthetic, not real prices"
SAMPLE_SEED = 20260112
SAMPLE_START_UTC = datetime(2025, 1, 1, 23, 0, tzinfo=UTC)
SAMPLE_END_UTC = datetime(2025, 3, 31, 21, 59, tzinfo=UTC)


def build_sample_instrument() -> Instrument:
    """Return the `Instrument` specification for the synthetic `SAMPLE_XAUUSD` dataset."""
    return Instrument(
        symbol=SAMPLE_SYMBOL,
        display_name=SAMPLE_DISPLAY_NAME,
        asset_class=AssetClass.METAL,
        digits=2,
        pip_size=0.1,
        tick_size=0.01,
        tick_value=1.0,
        contract_size=100.0,
        lot_min=0.01,
        lot_max=100.0,
        lot_step=0.01,
        base_currency="XAU",
        quote_currency="USD",
        margin_currency="USD",
        margin_mode=MarginMode.STANDARD,
        trading_hours=TradingHoursHint(
            timezone="UTC",
            sessions=["Sun 23:00 - Fri 22:00 (daily break 22:00-23:00 UTC)"],
            notes="Deterministic synthetic sample data — synthetic, not real prices.",
        ),
        broker_aliases=[],
    )


def _is_sample_trading_minute(dt: datetime) -> bool:
    """Follow standard 23/5 gold-style hours (skip Sat, Sun <23Z, Fri >=22Z, and 22Z break)."""
    wd = dt.weekday()  # Mon=0 .. Sun=6
    hr = dt.hour
    if wd == 5:  # Saturday closed
        return False
    if wd == 6:  # Sunday opens at 23:00 UTC
        return hr >= 23
    if wd == 4 and hr >= 22:  # Friday closes at 22:00 UTC
        return False
    return hr != 22


def generate_synthetic_sample_bars(
    *,
    start_utc: datetime = SAMPLE_START_UTC,
    end_utc: datetime = SAMPLE_END_UTC,
    seed: int = SAMPLE_SEED,
    digits: int = 2,
) -> list[BarInputRow]:
    """Generate deterministic, seeded synthetic 1m OHLCV bars (`synthetic, not real prices`)."""
    rng = random.Random(seed)
    bars: list[BarInputRow] = []
    price = 2642.50
    drift = 0.004
    regime_vol = 0.42
    minute_step = timedelta(minutes=1)
    scale = 10**digits

    cursor = start_utc
    idx = 0
    while cursor <= end_utc:
        if _is_sample_trading_minute(cursor):
            if idx % 1440 == 0:
                drift = rng.uniform(-0.012, 0.015)
                regime_vol = rng.uniform(0.32, 0.72)

            hour = cursor.hour
            # Higher volatility during London/NY overlap, calmer during Asian hours.
            if 12 <= hour <= 17:
                session_mult = 1.45
            elif 7 <= hour <= 11 or 18 <= hour <= 20:
                session_mult = 1.1
            else:
                session_mult = 0.65

            # Slow macro cycle + mean reversion around 2720 keep prices realistic.
            cycle = 0.015 * math.sin(idx / 950.0) + 0.008 * math.cos(idx / 310.0)
            reversion = (2720.0 - price) * 0.00018
            sigma = regime_vol * session_mult
            delta = drift + cycle + reversion + rng.gauss(0.0, sigma)

            open_px = round(max(100.0, price), digits)
            close_px = round(max(100.0, open_px + delta), digits)
            wick_up = abs(rng.gauss(0.0, sigma * 0.68))
            wick_dn = abs(rng.gauss(0.0, sigma * 0.68))
            high_px = round(max(open_px, close_px) + wick_up, digits)
            low_px = round(max(100.0, min(open_px, close_px) - wick_dn), digits)
            # Guarantee exact tick quantization without floating point artifacts.
            open_px = int(round(open_px * scale)) / scale
            close_px = int(round(close_px * scale)) / scale
            high_px = max(open_px, close_px, int(round(high_px * scale)) / scale)
            low_px = min(open_px, close_px, int(round(low_px * scale)) / scale)

            vol_base = 85.0 * session_mult + abs(close_px - open_px) * 90.0
            volume = float(max(5, int(round(vol_base + rng.uniform(5.0, 95.0)))))

            bars.append(
                BarInputRow(
                    row_number=idx + 1,
                    raw_time=format_iso_utc(cursor),
                    time_utc=cursor,
                    open=open_px,
                    high=high_px,
                    low=low_px,
                    close=close_px,
                    volume=volume,
                    spread=None,
                )
            )
            price = close_px
            idx += 1
        cursor += minute_step
    return bars


def get_sample_dataset_status(catalog: DataCatalogRepository) -> dict[str, Any]:
    """Return whether `SAMPLE_XAUUSD` synthetic data is currently loaded and its coverage."""
    segments = catalog.get_segments_for_symbol(SAMPLE_SYMBOL)
    active = [s for s in segments if s.is_active] or segments
    if not active:
        return {
            "loaded": False,
            "symbol": SAMPLE_SYMBOL,
            "label": SAMPLE_NOTICE,
            "row_count": 0,
            "start_utc": None,
            "end_utc": None,
        }
    return {
        "loaded": True,
        "symbol": SAMPLE_SYMBOL,
        "label": SAMPLE_NOTICE,
        "row_count": sum(s.row_count for s in active),
        "start_utc": format_iso_utc(min(s.start_utc for s in active)),
        "end_utc": format_iso_utc(max(s.end_utc for s in active)),
    }


def load_synthetic_sample_dataset(
    *,
    paths: KandelaPaths,
    store: DuckDBMarketStore,
    catalog: DataCatalogRepository,
    registry: SqliteInstrumentRegistry,
    cache: CandleCache | None = None,
    seed: int = SAMPLE_SEED,
) -> dict[str, Any]:
    """Generate and import `SAMPLE_XAUUSD` (`synthetic, not real prices`) idempotently."""
    instrument = build_sample_instrument()
    registry.upsert(instrument)

    existing = get_sample_dataset_status(catalog)
    if existing["loaded"]:
        return existing

    bars = generate_synthetic_sample_bars(seed=seed, digits=instrument.digits)
    if not bars:
        raise RuntimeError("Synthetic sample generator produced 0 bars.")

    job_id = f"sample-{uuid.uuid4().hex[:12]}"
    source_id = f"src-{uuid.uuid4().hex[:12]}"
    catalog.create_import_job(job_id, total_files=1)

    staging_root = paths.staging_dir / job_id
    staging_root.mkdir(parents=True, exist_ok=True)
    validator = StreamingSegmentValidator(
        instrument=instrument,
        native_resolution=Timeframe.M1,
    )
    monthly_buckets: dict[tuple[int, int], list[BarInputRow]] = {}
    for bar in bars:
        validator.process_row(bar)
        monthly_buckets.setdefault((bar.time_utc.year, bar.time_utc.month), []).append(bar)
    val_result = validator.finalize()

    staged_files: list[tuple[Path, Path]] = []
    try:
        for (year, month), chunk in sorted(monthly_buckets.items()):
            rel = (
                Path(SAMPLE_SYMBOL)
                / "timeframe_base=1m"
                / f"year={year:04d}"
                / f"month={month:02d}"
            )
            staged_path = staging_root / rel / f"part-{source_id}.parquet"
            target_path = paths.market_dir / rel / f"part-{source_id}.parquet"
            staged_path.parent.mkdir(parents=True, exist_ok=True)
            n = len(chunk)
            nulls = pa.array([None] * n, type=pa.float64())
            table = pa.table(
                {
                    "time_utc": pa.array(
                        [r.time_utc for r in chunk], type=pa.timestamp("us", tz="UTC")
                    ),
                    "open": pa.array([r.open for r in chunk], type=pa.float64()),
                    "high": pa.array([r.high for r in chunk], type=pa.float64()),
                    "low": pa.array([r.low for r in chunk], type=pa.float64()),
                    "close": pa.array([r.close for r in chunk], type=pa.float64()),
                    "volume": pa.array([r.volume for r in chunk], type=pa.float64()),
                    "spread": nulls,
                    "bid_open": nulls,
                    "bid_high": nulls,
                    "bid_low": nulls,
                    "bid_close": nulls,
                    "ask_open": nulls,
                    "ask_high": nulls,
                    "ask_low": nulls,
                    "ask_close": nulls,
                    "source_id": pa.array([source_id] * n, type=pa.string()),
                    "is_active": pa.array([True] * n, type=pa.bool_()),
                },
                schema=PARQUET_ARROW_SCHEMA,
            )
            pq.write_table(table, staged_path, compression="snappy")
            staged_files.append((staged_path, target_path))

        for staged_path, target_path in staged_files:
            target_path.parent.mkdir(parents=True, exist_ok=True)
            os.replace(staged_path, target_path)

        now_iso = format_iso_utc(utc_now())
        sample_hash = hashlib.sha256(
            f"{SAMPLE_SYMBOL}:{seed}:{len(bars)}".encode("ascii")
        ).hexdigest()
        catalog.insert_source(
            source_id=source_id,
            name=SAMPLE_SOURCE_NAME,
            file_path=f"builtin://synthetic/{SAMPLE_SYMBOL.lower()}?seed={seed}",
            file_hash=sample_hash,
            imported_at=now_iso,
            importer_version=SAMPLE_IMPORTER_VERSION,
            original_timezone="UTC",
            priority=200,
            row_count=len(bars),
            status="completed",
            spread_unit=None,
            notes="Seeded local synthetic sample dataset — synthetic, not real prices.",
        )
        catalog.insert_segment(
            segment_id=f"seg-{uuid.uuid4().hex[:12]}",
            symbol=SAMPLE_SYMBOL,
            native_resolution=Timeframe.M1,
            start_utc=bars[0].time_utc,
            end_utc=bars[-1].time_utc,
            row_count=len(bars),
            source_id=source_id,
            quality_breakdown=val_result.quality_breakdown,
            has_spread=False,
            spread_from_utc=None,
            has_volume=True,
            is_active=True,
            notes="Generated locally — synthetic, not real prices.",
        )
        reconcile_symbol_overlaps(
            SAMPLE_SYMBOL,
            store=store,
            catalog=catalog,
            staging_root=paths.staging_dir,
        )
        compute_and_store_seams(SAMPLE_SYMBOL, store=store, catalog=catalog)
        catalog.bump_symbol_data_version(SAMPLE_SYMBOL)
        if cache is not None:
            cache.invalidate_symbol(SAMPLE_SYMBOL)

        catalog.update_import_job(
            job_id,
            status="completed",
            progress=1.0,
            stage="completed",
            processed_files=1,
            finished_at=now_iso,
            report={
                "impacted_symbols": [SAMPLE_SYMBOL],
                "synthetic": True,
                "notice": SAMPLE_NOTICE,
                "row_count": len(bars),
            },
        )
    except Exception as exc:
        catalog.update_import_job(
            job_id,
            status="failed",
            stage="failed",
            finished_at=format_iso_utc(utc_now()),
            error=str(exc),
        )
        raise
    finally:
        shutil.rmtree(staging_root, ignore_errors=True)

    return get_sample_dataset_status(catalog)


def remove_synthetic_sample_dataset(
    *,
    paths: KandelaPaths,
    store: DuckDBMarketStore,
    catalog: DataCatalogRepository,
    registry: SqliteInstrumentRegistry,
    cache: CandleCache | None = None,
) -> dict[str, Any]:
    """Remove `SAMPLE_XAUUSD` market files, catalog rows, and unused sample instrument entry."""
    had_segments = catalog.has_data_for_symbol(SAMPLE_SYMBOL)
    resolved_cache = cache if cache is not None else CandleCache(paths.candle_cache_dir)
    purge_res = None
    if had_segments or catalog.has_symbol_state(SAMPLE_SYMBOL):
        purge_res = purge_symbol_market_data(
            SAMPLE_SYMBOL,
            paths=paths,
            catalog=catalog,
            store=store,
            cache=resolved_cache,
        )
    if registry.get(SAMPLE_SYMBOL) is not None and not catalog.has_data_for_symbol(SAMPLE_SYMBOL):
        registry.delete(SAMPLE_SYMBOL)
    return {
        "removed": bool(had_segments or (purge_res is not None and purge_res.had_any_data)),
        "purge_result": purge_res,
    }
