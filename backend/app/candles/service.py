"""Headless CandleService operating strictly through DataProvider + CandleCache."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Protocol, runtime_checkable

from app.candles.cache import CandleCache
from app.candles.models import (
    Candle,
    ColumnarCandles,
    SymbolRangeInfo,
    TimeframeCoverageSummary,
)
from app.candles.planner import (
    ResolutionPlan,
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
from app.providers.models import Bar

ALL_CHART_TIMEFRAMES: tuple[Timeframe, ...] = (
    Timeframe.M1,
    Timeframe.M5,
    Timeframe.M15,
    Timeframe.M30,
    Timeframe.H1,
    Timeframe.H2,
    Timeframe.H4,
    Timeframe.D1,
    Timeframe.W1,
    Timeframe.MN1,
)


@runtime_checkable
class DuckDBParquetBackedProvider(Protocol):
    """Structural capability for providers backed directly by `DuckDBMarketStore`."""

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

    async def get_range(self, symbol: str) -> SymbolRangeInfo:
        """Return earliest/latest bar timestamps, native resolutions, and cache version."""
        sym = await self._require_known_symbol(symbol)
        segments = await self._provider.get_resolution_coverage(sym)
        active = [s for s in segments if s.is_active and s.row_count > 0]
        resolutions: list[Timeframe] = []
        seen: set[Timeframe] = set()
        for seg in active:
            if seg.native_resolution not in seen:
                seen.add(seg.native_resolution)
                resolutions.append(seg.native_resolution)
        rng = await self._provider.get_range(sym)
        first_utc, last_utc = rng if rng is not None else (None, None)
        return SymbolRangeInfo(
            symbol=sym,
            first_bar_utc=first_utc,
            last_bar_utc=last_utc,
            available_resolutions=resolutions,
            data_version=self._catalog.get_symbol_data_version(sym),
        )

    async def get_coverage(self, symbol: str) -> list[TimeframeCoverageSummary]:
        """Return availability summaries (`available`/`partial`/`unavailable`) per timeframe."""
        sym = await self._require_known_symbol(symbol)
        segments = await self._provider.get_resolution_coverage(sym)
        return [summarize_timeframe_coverage(segments, tf) for tf in ALL_CHART_TIMEFRAMES]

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
    ) -> ColumnarCandles:
        """Return anchored OHLCV candles with cursor paging and range-honesty flags."""
        if limit < 1 or limit > 10_000:
            raise BadRequestError(
                "limit must be between 1 and 10000.",
                details={"limit": limit},
            )
        from_norm = ensure_utc(from_utc, assume_utc_if_naive=False) if from_utc else None
        to_norm = ensure_utc(to_utc, assume_utc_if_naive=False) if to_utc else None
        before_norm = ensure_utc(before_utc, assume_utc_if_naive=False) if before_utc else None
        if from_norm is not None and to_norm is not None and from_norm > to_norm:
            raise BadRequestError(
                "from must be less than or equal to to.",
                details={"from": from_norm.isoformat(), "to": to_norm.isoformat()},
            )

        sym = await self._require_known_symbol(symbol)
        anchor = self._active_anchor(anchor_override)
        data_version = self._catalog.get_symbol_data_version(sym)
        segments = await self._provider.get_resolution_coverage(sym)
        plan = plan_resolution_coverage(segments, timeframe)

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
                return read_native_1m_window_duckdb(
                    store=self._provider.store,
                    symbol=sym,
                    anchor=anchor,
                    data_version=data_version,
                    spans=plan.spans,
                    unavailable_ranges=plan.unavailable_ranges,
                    slices=plan.slices,
                    from_utc=from_norm,
                    to_utc=to_norm,
                    before_utc=before_norm,
                    limit=limit,
                )

            cache_file = self._cache.cache_path(sym, timeframe, anchor, data_version)
            if force_rebuild or not self._cache.has_cache(sym, timeframe, anchor, data_version):
                self._cache.invalidate_stale_versions(sym, data_version)
                tmp_file = self._cache.temp_write_path(cache_file)
                build_parquet_cache_duckdb(
                    store=self._provider.store,
                    symbol=sym,
                    target_timeframe=timeframe,
                    anchor=anchor,
                    slices=plan.slices,
                    output_parquet=cache_file,
                    tmp_parquet=tmp_file,
                )
                self._cache.commit_temp_file(tmp_file, cache_file)

            return read_columnar_from_parquet_cache(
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
        )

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
            bars = await self._provider.get_history(
                sym,
                slc.start_utc,
                end_inclusive,
                timeframe=slc.native_resolution,
                resolution=slc.native_resolution,
            )
            for b in bars:
                if slc.start_utc <= b.time_utc < slc.end_utc_excl:
                    raw_items.append((b, slc.native_resolution))

        candles: list[Candle] = aggregate_bars_python(
            bars_with_resolution=raw_items,
            target_timeframe=timeframe,
            anchor=anchor,
            avail_start=avail_start,
            avail_end_excl=avail_end_excl,
        )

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
            native_resolution=[c.native_resolution.value for c in selected],
            native_resolution_by_range=plan.spans,
            unavailable_ranges=plan.unavailable_ranges,
        )

    def invalidate_for_anchor_change(self, new_anchor: DailyCandleAnchor) -> int:
        """Delete stale cached Parquet files whose anchor diverges from `new_anchor`."""
        return self._cache.invalidate_anchor_aligned(active_anchor=new_anchor)
