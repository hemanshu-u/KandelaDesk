"""High-level candle orchestration service (cache-aside + DataProvider abstraction)."""

from __future__ import annotations

import asyncio
import threading
from collections import OrderedDict
from datetime import datetime, timedelta
from pathlib import Path
from typing import Protocol, runtime_checkable

from app.candles.alignment import get_bucket_bounds
from app.candles.cache import CandleCache
from app.candles.models import (
    Candle,
    ColumnarCandles,
    CoverageSpan,
    SymbolRangeInfo,
    TimeframeCoverageSummary,
    UnavailableRange,
)
from app.candles.planner import (
    PlannedSourceSlice,
    ResolutionPlan,
    native_step_seconds,
    plan_finest_native_slices,
    plan_resolution_coverage,
    summarize_timeframe_coverage,
)
from app.candles.resampler import (
    aggregate_bars_python,
    build_parquet_cache_duckdb,
    read_columnar_from_parquet_cache,
    read_native_1m_window_duckdb,
)
from app.core.anchors import DailyCandleAnchor
from app.core.errors import BadRequestError, NotFoundError
from app.core.timeframes import Timeframe, ensure_utc
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.base import DataProvider
from app.providers.models import Bar, ResolutionCoverageSegment

ALL_CHART_TIMEFRAMES: tuple[Timeframe, ...] = tuple(Timeframe)


@runtime_checkable
class DuckDBParquetBackedProvider(Protocol):
    """Optional capability exposed by local Parquet/DuckDB provider for fast vector cache."""

    @property
    def store(self) -> DuckDBMarketStore: ...


class CandleService:
    """DataProvider-backed service delivering anchored, range-honest chart candles and coverage."""

    def __init__(
        self,
        *,
        provider: DataProvider,
        catalog: DataCatalogRepository,
        settings_repo: SettingsRepository,
        registry: SqliteInstrumentRegistry,
        cache: CandleCache,
    ) -> None:
        self._provider = provider
        self._catalog = catalog
        self._settings_repo = settings_repo
        self._registry = registry
        self._cache = cache
        self._cache_build_lock = threading.Lock()
        self._mem_lock = threading.Lock()
        self._candles_mem_cache: OrderedDict[tuple[object, ...], ColumnarCandles] = OrderedDict()
        self._range_mem_cache: OrderedDict[tuple[object, ...], SymbolRangeInfo] = OrderedDict()
        self._coverage_mem_cache: OrderedDict[
            tuple[object, ...], list[TimeframeCoverageSummary]
        ] = OrderedDict()

    def current_anchor(self, override: DailyCandleAnchor | None = None) -> DailyCandleAnchor:
        """Return currently active daily candle anchor."""
        return self._active_anchor(override)

    def current_data_version(self, symbol: str) -> int:
        """Return catalog `data_version` for normalized symbol string."""
        cleaned = symbol.strip().upper()
        return self._catalog.get_symbol_data_version(cleaned) if cleaned else 1

    def clear_memory_caches(self) -> None:
        """Clear bounded in-memory candle/range/coverage LRU caches."""
        with self._mem_lock:
            self._candles_mem_cache.clear()
            self._range_mem_cache.clear()
            self._coverage_mem_cache.clear()

    async def _require_known_symbol(self, symbol: str) -> str:
        cleaned = symbol.strip().upper()
        if not cleaned:
            raise BadRequestError("Symbol must not be empty.")
        inst = self._registry.get(cleaned)
        if inst is not None:
            return inst.symbol
        known = await self._provider.get_symbols()
        for sym in known:
            if sym.upper() == cleaned:
                return sym
        raise NotFoundError(
            f"Instrument {symbol!r} not found.",
            details={"symbol": symbol},
        )

    def _active_anchor(self, override: DailyCandleAnchor | None = None) -> DailyCandleAnchor:
        if override is not None:
            return override
        return self._settings_repo.get_daily_candle_anchor()

    async def get_range(
        self,
        symbol: str,
        *,
        as_of_utc: datetime | None = None,
        min_utc: datetime | None = None,
    ) -> SymbolRangeInfo:
        """Return earliest/latest revealed bar timestamps, resolutions, and cache version."""
        sym = await self._require_known_symbol(symbol)
        as_of_norm = ensure_utc(as_of_utc, assume_utc_if_naive=False) if as_of_utc else None
        min_norm = ensure_utc(min_utc, assume_utc_if_naive=False) if min_utc else None
        data_version = self._catalog.get_symbol_data_version(sym)
        segments = await self._provider.get_resolution_coverage(sym)
        active = [s for s in segments if s.is_active and s.row_count > 0]
        seg_sig = tuple(
            (s.segment_id, s.native_resolution.value, s.row_count, s.start_utc, s.end_utc)
            for s in active
        )
        range_key: tuple[object, ...] = (sym, data_version, as_of_norm, min_norm, seg_sig)
        with self._mem_lock:
            cached_rng = self._range_mem_cache.get(range_key)
            if cached_rng is not None:
                self._range_mem_cache.move_to_end(range_key)
                return cached_rng

        result: SymbolRangeInfo
        if as_of_norm is None and min_norm is None:
            resolutions: list[Timeframe] = []
            seen: set[Timeframe] = set()
            for seg in active:
                if seg.native_resolution not in seen:
                    seen.add(seg.native_resolution)
                    resolutions.append(seg.native_resolution)
            rng = await self._provider.get_range(sym)
            first_utc, last_utc = rng if rng is not None else (None, None)
            result = SymbolRangeInfo(
                symbol=sym,
                first_bar_utc=first_utc,
                last_bar_utc=last_utc,
                available_resolutions=resolutions,
                data_version=data_version,
            )
        else:
            slices = plan_finest_native_slices(active, as_of_utc=as_of_norm, min_utc=min_norm)
            if not slices:
                result = SymbolRangeInfo(
                    symbol=sym,
                    first_bar_utc=None,
                    last_bar_utc=None,
                    available_resolutions=[],
                    data_version=data_version,
                )
            else:
                resolutions = []
                seen = set()
                for seg in active:
                    step_s = native_step_seconds(seg.native_resolution)
                    seg_end = seg.end_utc + timedelta(seconds=step_s)
                    if min_norm is not None and seg_end <= min_norm:
                        continue
                    if (
                        as_of_norm is None
                        or seg.start_utc + timedelta(seconds=step_s) <= as_of_norm
                    ) and (seg.native_resolution not in seen):
                        seen.add(seg.native_resolution)
                        resolutions.append(seg.native_resolution)

                first_utc = (
                    await self._find_first_revealed_open_utc(sym, slices)
                    if min_norm is not None
                    else slices[0].start_utc
                )
                last_utc = await self._find_last_revealed_open_utc(sym, slices)
                if first_utc is None or last_utc is None or first_utc > last_utc:
                    result = SymbolRangeInfo(
                        symbol=sym,
                        first_bar_utc=None,
                        last_bar_utc=None,
                        available_resolutions=[],
                        data_version=data_version,
                    )
                else:
                    result = SymbolRangeInfo(
                        symbol=sym,
                        first_bar_utc=first_utc,
                        last_bar_utc=last_utc,
                        available_resolutions=resolutions,
                        data_version=data_version,
                    )

        with self._mem_lock:
            self._range_mem_cache[range_key] = result
            self._range_mem_cache.move_to_end(range_key)
            while len(self._range_mem_cache) > 64:
                self._range_mem_cache.popitem(last=False)
        return result

    async def _find_first_revealed_open_utc(
        self,
        symbol: str,
        slices: list[PlannedSourceSlice],
    ) -> datetime | None:
        edge_getter = getattr(self._provider, "get_edge_bar_time", None)
        for slc in slices:
            step_s = native_step_seconds(slc.native_resolution)
            max_open = slc.end_utc_excl - timedelta(seconds=step_s)
            if max_open < slc.start_utc:
                continue
            if edge_getter is not None:
                found = await edge_getter(
                    symbol,
                    slc.start_utc,
                    max_open,
                    resolution=slc.native_resolution,
                    find_latest=False,
                )
                if isinstance(found, datetime) and slc.start_utc <= found <= max_open:
                    return found
                continue
            window_days = 7 if step_s <= 3600 else 60
            probe_end = min(max_open, slc.start_utc + timedelta(days=window_days))
            bars = await self._provider.get_history(
                symbol,
                slc.start_utc,
                probe_end,
                resolution=slc.native_resolution,
            )
            valid = [b for b in bars if slc.start_utc <= b.time_utc <= max_open]
            if valid:
                return valid[0].time_utc
            if probe_end < max_open:
                bars = await self._provider.get_history(
                    symbol,
                    slc.start_utc,
                    max_open,
                    resolution=slc.native_resolution,
                )
                valid = [b for b in bars if slc.start_utc <= b.time_utc <= max_open]
                if valid:
                    return valid[0].time_utc
        return None

    async def _find_last_revealed_open_utc(
        self,
        symbol: str,
        slices: list[PlannedSourceSlice],
    ) -> datetime | None:
        edge_getter = getattr(self._provider, "get_edge_bar_time", None)
        for slc in reversed(slices):
            step_s = native_step_seconds(slc.native_resolution)
            max_open = slc.end_utc_excl - timedelta(seconds=step_s)
            if max_open < slc.start_utc:
                continue
            if edge_getter is not None:
                found = await edge_getter(
                    symbol,
                    slc.start_utc,
                    max_open,
                    resolution=slc.native_resolution,
                    find_latest=True,
                )
                if isinstance(found, datetime) and slc.start_utc <= found <= max_open:
                    return found
                continue
            window_days = 7 if step_s <= 3600 else 60
            probe_start = max(slc.start_utc, max_open - timedelta(days=window_days))
            bars = await self._provider.get_history(
                symbol,
                probe_start,
                max_open,
                resolution=slc.native_resolution,
            )
            valid = [b for b in bars if slc.start_utc <= b.time_utc <= max_open]
            if valid:
                return valid[-1].time_utc
            # Rare extended closure fallback across the whole slice
            if probe_start > slc.start_utc:
                bars = await self._provider.get_history(
                    symbol,
                    slc.start_utc,
                    max_open,
                    resolution=slc.native_resolution,
                )
                valid = [b for b in bars if slc.start_utc <= b.time_utc <= max_open]
                if valid:
                    return valid[-1].time_utc
        return None

    async def get_coverage(
        self,
        symbol: str,
        *,
        as_of_utc: datetime | None = None,
        min_utc: datetime | None = None,
    ) -> list[TimeframeCoverageSummary]:
        """Return availability summaries (`available`/`partial`/`unavailable`) per timeframe."""
        sym = await self._require_known_symbol(symbol)
        as_of_norm = ensure_utc(as_of_utc, assume_utc_if_naive=False) if as_of_utc else None
        min_norm = ensure_utc(min_utc, assume_utc_if_naive=False) if min_utc else None
        segments = await self._provider.get_resolution_coverage(sym)
        data_version = self._catalog.get_symbol_data_version(sym)
        seg_sig = tuple(
            (s.segment_id, s.native_resolution.value, s.row_count, s.start_utc, s.end_utc)
            for s in segments
        )
        cov_key: tuple[object, ...] = (sym, data_version, as_of_norm, min_norm, seg_sig)
        with self._mem_lock:
            cached_cov = self._coverage_mem_cache.get(cov_key)
            if cached_cov is not None:
                self._coverage_mem_cache.move_to_end(cov_key)
                return list(cached_cov)

        summaries = [
            summarize_timeframe_coverage(
                segments, tf, as_of_utc=as_of_norm, min_utc=min_norm
            )
            for tf in ALL_CHART_TIMEFRAMES
        ]
        with self._mem_lock:
            self._coverage_mem_cache[cov_key] = summaries
            self._coverage_mem_cache.move_to_end(cov_key)
            while len(self._coverage_mem_cache) > 64:
                self._coverage_mem_cache.popitem(last=False)
        return list(summaries)

    async def get_candles(
        self,
        *,
        symbol: str,
        timeframe: Timeframe,
        from_utc: datetime | None = None,
        to_utc: datetime | None = None,
        before_utc: datetime | None = None,
        limit: int = 2000,
        anchor_override: DailyCandleAnchor | None = None,
        force_rebuild: bool = False,
        as_of_utc: datetime | None = None,
        min_utc: datetime | None = None,
    ) -> ColumnarCandles:
        """Return anchored OHLCV candles with strict zero-look-ahead and optional bounds."""
        if limit < 1 or limit > 10_000:
            raise BadRequestError(
                "limit must be between 1 and 10000.",
                details={"limit": limit},
            )
        from_norm = ensure_utc(from_utc, assume_utc_if_naive=False) if from_utc else None
        to_norm = ensure_utc(to_utc, assume_utc_if_naive=False) if to_utc else None
        before_norm = ensure_utc(before_utc, assume_utc_if_naive=False) if before_utc else None
        as_of_norm = ensure_utc(as_of_utc, assume_utc_if_naive=False) if as_of_utc else None
        min_norm = ensure_utc(min_utc, assume_utc_if_naive=False) if min_utc else None
        if from_norm is not None and to_norm is not None and from_norm > to_norm:
            raise BadRequestError(
                "from must be less than or equal to to.",
                details={"from": from_norm.isoformat(), "to": to_norm.isoformat()},
            )

        sym = await self._require_known_symbol(symbol)
        anchor = self._active_anchor(anchor_override)
        data_version = self._catalog.get_symbol_data_version(sym)
        segments = await self._provider.get_resolution_coverage(sym)
        seg_sig = tuple(
            (s.segment_id, s.native_resolution.value, s.row_count, s.start_utc, s.end_utc)
            for s in segments
        )
        candles_key: tuple[object, ...] = (
            sym,
            timeframe.value,
            anchor.cache_key,
            data_version,
            seg_sig,
            from_norm,
            to_norm,
            before_norm,
            limit,
            as_of_norm,
            min_norm,
        )
        if not force_rebuild:
            with self._mem_lock:
                cached = self._candles_mem_cache.get(candles_key)
                if cached is not None:
                    self._candles_mem_cache.move_to_end(candles_key)
                    return cached

        result = await self._compute_candles_uncached(
            sym=sym,
            timeframe=timeframe,
            anchor=anchor,
            data_version=data_version,
            segments=segments,
            from_norm=from_norm,
            to_norm=to_norm,
            before_norm=before_norm,
            limit=limit,
            force_rebuild=force_rebuild,
            as_of_norm=as_of_norm,
            min_norm=min_norm,
        )
        with self._mem_lock:
            self._candles_mem_cache[candles_key] = result
            self._candles_mem_cache.move_to_end(candles_key)
            while len(self._candles_mem_cache) > 32:
                self._candles_mem_cache.popitem(last=False)
        return result

    async def _compute_candles_uncached(
        self,
        *,
        sym: str,
        timeframe: Timeframe,
        anchor: DailyCandleAnchor,
        data_version: int,
        segments: list[ResolutionCoverageSegment],
        from_norm: datetime | None,
        to_norm: datetime | None,
        before_norm: datetime | None,
        limit: int,
        force_rebuild: bool,
        as_of_norm: datetime | None,
        min_norm: datetime | None,
    ) -> ColumnarCandles:
        plan = plan_resolution_coverage(
            segments, timeframe, as_of_utc=as_of_norm, min_utc=min_norm
        )

        if min_norm is not None:
            from_norm = max(from_norm, min_norm) if from_norm is not None else min_norm
            if (to_norm is not None and to_norm < min_norm) or (
                before_norm is not None and before_norm <= min_norm
            ):
                return ColumnarCandles(
                    symbol=sym,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    count=0,
                    has_more_left=False,
                    native_resolution_by_range=plan.spans,
                    unavailable_ranges=plan.unavailable_ranges,
                )

        if not plan.slices:
            return ColumnarCandles(
                symbol=sym,
                timeframe=timeframe,
                anchor=anchor,
                data_version=data_version,
                count=0,
                has_more_left=False,
                native_resolution_by_range=plan.spans,
                unavailable_ranges=plan.unavailable_ranges,
            )

        # Fast Parquet-backed SQL aggregation + disk cache path
        if isinstance(self._provider, DuckDBParquetBackedProvider):
            if timeframe == Timeframe.M1 and all(
                slc.native_resolution == Timeframe.M1 for slc in plan.slices
            ):
                eff_to = to_norm
                if as_of_norm is not None:
                    max_open = as_of_norm - timedelta(seconds=60)
                    eff_to = min(eff_to, max_open) if eff_to is not None else max_open
                    if from_norm is not None and from_norm > eff_to:
                        return ColumnarCandles(
                            symbol=sym,
                            timeframe=timeframe,
                            anchor=anchor,
                            data_version=data_version,
                            count=0,
                            has_more_left=False,
                            native_resolution_by_range=plan.spans,
                            unavailable_ranges=plan.unavailable_ranges,
                        )
                return await asyncio.to_thread(
                    read_native_1m_window_duckdb,
                    store=self._provider.store,
                    symbol=sym,
                    anchor=anchor,
                    data_version=data_version,
                    spans=plan.spans,
                    unavailable_ranges=plan.unavailable_ranges,
                    slices=plan.slices,
                    from_utc=from_norm,
                    to_utc=eff_to,
                    before_utc=before_norm,
                    limit=limit,
                )

            cache_file = self._cache.cache_path(sym, timeframe, anchor, data_version)
            if force_rebuild or not self._cache.has_cache(sym, timeframe, anchor, data_version):
                # Always cache ONLY full canonical history without replay/forming cutoff.
                full_plan = (
                    plan
                    if as_of_norm is None
                    else plan_resolution_coverage(segments, timeframe, as_of_utc=None)
                )
                await asyncio.to_thread(
                    self._ensure_cache_file_sync,
                    provider_store=self._provider.store,
                    cache_file=cache_file,
                    sym=sym,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    slices=full_plan.slices,
                    force_rebuild=force_rebuild,
                    include_volume=any(seg.has_volume for seg in segments),
                    include_spread=any(seg.has_spread for seg in segments),
                )

            if as_of_norm is None:
                return await asyncio.to_thread(
                    read_columnar_from_parquet_cache,
                    cache_path=cache_file,
                    symbol=sym,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    spans=plan.spans,
                    unavailable_ranges=plan.unavailable_ranges,
                    from_utc=from_norm,
                    to_utc=to_norm,
                    before_utc=before_norm,
                    limit=limit,
                )

            return await self._get_candles_duckdb_as_of(
                cache_file=cache_file,
                sym=sym,
                timeframe=timeframe,
                anchor=anchor,
                data_version=data_version,
                plan=plan,
                as_of_utc=as_of_norm,
                from_utc=from_norm,
                to_utc=to_norm,
                before_utc=before_norm,
                limit=limit,
            )

        # Generic DataProvider fallback path (future MT5 live adapter / test providers)
        return await self._compute_via_generic_provider(
            sym=sym,
            timeframe=timeframe,
            anchor=anchor,
            data_version=data_version,
            plan=plan,
            from_utc=from_norm,
            to_utc=to_norm,
            before_utc=before_norm,
            limit=limit,
            as_of_utc=as_of_norm,
        )

    async def _get_candles_duckdb_as_of(
        self,
        *,
        cache_file: Path,
        sym: str,
        timeframe: Timeframe,
        anchor: DailyCandleAnchor,
        data_version: int,
        plan: ResolutionPlan,
        as_of_utc: datetime,
        from_utc: datetime | None,
        to_utc: datetime | None,
        before_utc: datetime | None,
        limit: int,
    ) -> ColumnarCandles:
        """Read closed historical buckets from Parquet cache and build live forming tail."""
        cache_path = cache_file
        curr_b_open, _ = get_bucket_bounds(
            as_of_utc - timedelta(microseconds=1),
            timeframe,
            anchor,
        )

        # If caller explicitly queried strictly prior to the current boundary bucket, serve cache.
        if (before_utc is not None and before_utc <= curr_b_open) or (
            to_utc is not None and to_utc < curr_b_open
        ):
            return await asyncio.to_thread(
                read_columnar_from_parquet_cache,
                cache_path=cache_path,
                symbol=sym,
                timeframe=timeframe,
                anchor=anchor,
                data_version=data_version,
                spans=plan.spans,
                unavailable_ranges=plan.unavailable_ranges,
                from_utc=from_utc,
                to_utc=to_utc,
                before_utc=before_utc,
                limit=limit,
            )

        # Build the boundary/forming candle strictly from revealed bars `[curr_b_open, as_of_utc)`.
        avail_start = min(s.start_utc for s in plan.slices)
        avail_end_excl = max(s.end_utc_excl for s in plan.slices)
        raw_tail_items: list[tuple[Bar, Timeframe]] = []
        for slc in plan.slices:
            if slc.end_utc_excl <= curr_b_open:
                continue
            q_start = max(slc.start_utc, curr_b_open)
            q_end = slc.end_utc_excl - timedelta(microseconds=1)
            if q_end < q_start:
                continue
            step_delta = timedelta(seconds=native_step_seconds(slc.native_resolution))
            bars = await self._provider.get_history(
                sym,
                q_start,
                q_end,
                timeframe=slc.native_resolution,
                resolution=slc.native_resolution,
            )
            for b in bars:
                if (
                    q_start <= b.time_utc < slc.end_utc_excl
                    and (b.time_utc + step_delta) <= as_of_utc
                ):
                    raw_tail_items.append((b, slc.native_resolution))

        tail_candles = aggregate_bars_python(
            bars_with_resolution=raw_tail_items,
            target_timeframe=timeframe,
            anchor=anchor,
            avail_start=avail_start,
            avail_end_excl=avail_end_excl,
        )
        filtered_tail: list[Candle] = []
        for c in tail_candles:
            _, c_close = get_bucket_bounds(c.time_utc, timeframe, anchor)
            if c.time_utc < curr_b_open:
                continue
            if (from_utc is not None and c.time_utc < from_utc) or (
                to_utc is not None and c.time_utc > to_utc
            ) or (before_utc is not None and c.time_utc >= before_utc):
                continue
            filtered_tail.append(c.model_copy(update={"forming": c_close > as_of_utc}))

        order_desc = before_utc is not None or from_utc is None
        if order_desc:
            tail_len = len(filtered_tail)
            if tail_len >= limit:
                selected_tail = filtered_tail[-limit:]
                earlier_probe = await asyncio.to_thread(
                    read_columnar_from_parquet_cache,
                    cache_path=cache_path,
                    symbol=sym,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    spans=plan.spans,
                    unavailable_ranges=plan.unavailable_ranges,
                    from_utc=from_utc,
                    to_utc=to_utc,
                    before_utc=curr_b_open,
                    limit=1,
                )
                return _merge_prefix_and_tail(
                    prefix=None,
                    tail=selected_tail,
                    symbol=sym,
                    timeframe=timeframe,
                    anchor=anchor,
                    data_version=data_version,
                    has_more_left=earlier_probe.count > 0 or len(filtered_tail) > limit,
                    spans=plan.spans,
                    unavailable_ranges=plan.unavailable_ranges,
                )
            cache_before = (
                min(before_utc, curr_b_open) if before_utc is not None else curr_b_open
            )
            prefix = await asyncio.to_thread(
                read_columnar_from_parquet_cache,
                cache_path=cache_path,
                symbol=sym,
                timeframe=timeframe,
                anchor=anchor,
                data_version=data_version,
                spans=plan.spans,
                unavailable_ranges=plan.unavailable_ranges,
                from_utc=from_utc,
                to_utc=to_utc,
                before_utc=cache_before,
                limit=limit - tail_len,
            )
            return _merge_prefix_and_tail(
                prefix=prefix,
                tail=filtered_tail,
                symbol=sym,
                timeframe=timeframe,
                anchor=anchor,
                data_version=data_version,
                has_more_left=prefix.has_more_left,
                spans=plan.spans,
                unavailable_ranges=plan.unavailable_ranges,
            )

        # Ascending query (`from_utc is not None` and `before_utc is None`)
        cache_to = (
            min(to_utc, curr_b_open - timedelta(microseconds=1))
            if to_utc is not None
            else (curr_b_open - timedelta(microseconds=1))
        )
        prefix = await asyncio.to_thread(
            read_columnar_from_parquet_cache,
            cache_path=cache_path,
            symbol=sym,
            timeframe=timeframe,
            anchor=anchor,
            data_version=data_version,
            spans=plan.spans,
            unavailable_ranges=plan.unavailable_ranges,
            from_utc=from_utc,
            to_utc=cache_to,
            before_utc=None,
            limit=limit,
        )
        rem = limit - prefix.count
        tail_slice = filtered_tail[:rem] if rem > 0 else []
        has_more_left = prefix.has_more_left or (
            prefix.count == 0
            and bool(tail_slice)
            and from_utc is not None
            and avail_start < from_utc
        )
        return _merge_prefix_and_tail(
            prefix=prefix,
            tail=tail_slice,
            symbol=sym,
            timeframe=timeframe,
            anchor=anchor,
            data_version=data_version,
            has_more_left=has_more_left,
            spans=plan.spans,
            unavailable_ranges=plan.unavailable_ranges,
        )

    def _ensure_cache_file_sync(
        self,
        *,
        provider_store: DuckDBMarketStore,
        cache_file: Path,
        sym: str,
        timeframe: Timeframe,
        anchor: DailyCandleAnchor,
        data_version: int,
        slices: list[PlannedSourceSlice],
        force_rebuild: bool,
        include_volume: bool,
        include_spread: bool,
    ) -> None:
        with self._cache_build_lock:
            if not force_rebuild and self._cache.has_cache(sym, timeframe, anchor, data_version):
                return
            self._cache.invalidate_stale_versions(sym, data_version)
            tmp_file = self._cache.temp_write_path(cache_file)
            build_parquet_cache_duckdb(
                store=provider_store,
                symbol=sym,
                target_timeframe=timeframe,
                anchor=anchor,
                slices=slices,
                output_parquet=cache_file,
                tmp_parquet=tmp_file,
                include_volume=include_volume,
                include_spread=include_spread,
            )
            self._cache.commit_temp_file(tmp_file, cache_file)

    async def _compute_via_generic_provider(
        self,
        *,
        sym: str,
        timeframe: Timeframe,
        anchor: DailyCandleAnchor,
        data_version: int,
        plan: ResolutionPlan,
        from_utc: datetime | None,
        to_utc: datetime | None,
        before_utc: datetime | None,
        limit: int,
        as_of_utc: datetime | None = None,
    ) -> ColumnarCandles:
        slices = plan.slices
        avail_start = min(s.start_utc for s in slices)
        avail_end_excl = max(s.end_utc_excl for s in slices)

        raw_items: list[tuple[Bar, Timeframe]] = []
        for slc in slices:
            if before_utc is not None and slc.start_utc >= before_utc:
                continue
            if to_utc is not None and slc.start_utc > to_utc + timedelta(days=32):
                continue
            if from_utc is not None and slc.end_utc_excl <= from_utc - timedelta(days=32):
                continue
            end_inclusive = slc.end_utc_excl - timedelta(microseconds=1)
            step_delta = timedelta(seconds=native_step_seconds(slc.native_resolution))
            bars = await self._provider.get_history(
                sym,
                slc.start_utc,
                end_inclusive,
                timeframe=slc.native_resolution,
                resolution=slc.native_resolution,
            )
            for b in bars:
                if not (slc.start_utc <= b.time_utc < slc.end_utc_excl):
                    continue
                if as_of_utc is not None and (b.time_utc + step_delta) > as_of_utc:
                    continue
                raw_items.append((b, slc.native_resolution))

        candles: list[Candle] = aggregate_bars_python(
            bars_with_resolution=raw_items,
            target_timeframe=timeframe,
            anchor=anchor,
            avail_start=avail_start,
            avail_end_excl=avail_end_excl,
        )
        if as_of_utc is not None:
            annotated: list[Candle] = []
            for c in candles:
                _, b_close = get_bucket_bounds(c.time_utc, timeframe, anchor)
                annotated.append(c.model_copy(update={"forming": b_close > as_of_utc}))
            candles = annotated

        # Filter requested range/cursor
        filtered = [
            c
            for c in candles
            if (from_utc is None or c.time_utc >= from_utc)
            and (to_utc is None or c.time_utc <= to_utc)
            and (before_utc is None or c.time_utc < before_utc)
        ]

        order_desc = before_utc is not None or (from_utc is None and to_utc is None)
        if order_desc:
            has_more_left = len(filtered) > limit
            selected = filtered[-limit:]
        else:
            selected = filtered[:limit]
            has_more_left = bool(
                candles and selected and selected[0].time_utc > candles[0].time_utc
            )

        return ColumnarCandles(
            symbol=sym,
            timeframe=timeframe,
            anchor=anchor,
            data_version=data_version,
            count=len(selected),
            has_more_left=has_more_left,
            time=[int(c.time_utc.timestamp()) for c in selected],
            open=[c.open for c in selected],
            high=[c.high for c in selected],
            low=[c.low for c in selected],
            close=[c.close for c in selected],
            volume=[c.volume for c in selected],
            spread=[c.spread for c in selected],
            spread_max=[c.spread_max for c in selected],
            partial=[c.partial for c in selected],
            anchor_mismatch=[c.anchor_mismatch for c in selected],
            forming=[c.forming for c in selected],
            native_resolution=[c.native_resolution.value for c in selected],
            native_resolution_by_range=plan.spans,
            unavailable_ranges=plan.unavailable_ranges,
        )

    def invalidate_for_anchor_change(self, new_anchor: DailyCandleAnchor) -> int:
        """Delete stale cached Parquet files whose anchor diverges from `new_anchor`."""
        self.clear_memory_caches()
        return self._cache.invalidate_anchor_aligned(active_anchor=new_anchor)


def _merge_prefix_and_tail(
    *,
    prefix: ColumnarCandles | None,
    tail: list[Candle],
    symbol: str,
    timeframe: Timeframe,
    anchor: DailyCandleAnchor,
    data_version: int,
    has_more_left: bool,
    spans: list[CoverageSpan],
    unavailable_ranges: list[UnavailableRange],
) -> ColumnarCandles:
    typed_spans = spans
    typed_unavail = unavailable_ranges
    time_vals = list(prefix.time) if prefix else []
    open_vals = list(prefix.open) if prefix else []
    high_vals = list(prefix.high) if prefix else []
    low_vals = list(prefix.low) if prefix else []
    close_vals = list(prefix.close) if prefix else []
    volume_vals: list[float | None] = list(prefix.volume) if prefix else []
    spread_vals: list[float | None] = list(prefix.spread) if prefix else []
    spread_max_vals: list[float | None] = list(prefix.spread_max) if prefix else []
    partial_vals = list(prefix.partial) if prefix else []
    anchor_vals = list(prefix.anchor_mismatch) if prefix else []
    forming_vals = list(prefix.forming) if prefix else []
    native_vals = list(prefix.native_resolution) if prefix else []

    for c in tail:
        time_vals.append(int(c.time_utc.timestamp()))
        open_vals.append(c.open)
        high_vals.append(c.high)
        low_vals.append(c.low)
        close_vals.append(c.close)
        volume_vals.append(c.volume)
        spread_vals.append(c.spread)
        spread_max_vals.append(c.spread_max)
        partial_vals.append(c.partial)
        anchor_vals.append(c.anchor_mismatch)
        forming_vals.append(c.forming)
        native_vals.append(c.native_resolution.value)

    return ColumnarCandles(
        symbol=symbol,
        timeframe=timeframe,
        anchor=anchor,
        data_version=data_version,
        count=len(time_vals),
        has_more_left=has_more_left,
        time=time_vals,
        open=open_vals,
        high=high_vals,
        low=low_vals,
        close=close_vals,
        volume=volume_vals,
        spread=spread_vals,
        spread_max=spread_max_vals,
        partial=partial_vals,
        anchor_mismatch=anchor_vals,
        forming=forming_vals,
        native_resolution=native_vals,
        native_resolution_by_range=typed_spans,
        unavailable_ranges=typed_unavail,
    )
