"""Python-side indicator window computation and O(1) incremental replay tail streaming."""

from __future__ import annotations

import json
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from app.candles import CandleService
from app.candles.models import Candle
from app.core.timeframes import Timeframe
from app.indicators.calculators import IndicatorCalculator, IndicatorIncrementalState
from app.indicators.registry import IndicatorRegistry
from app.indicators.repository import IndicatorRepository
from app.indicators.schemas import (
    ChartIndicatorSchema,
    IndicatorComputeItem,
    IndicatorComputeRequest,
    IndicatorComputeResponse,
    IndicatorScopeType,
    IndicatorTickPoint,
)
from app.replay.models import ReplayState, RevealedBar


@dataclass
class _CachedReplayIndicators:
    scope_type: IndicatorScopeType
    session_id: str | None
    symbol: str
    timeframe: Timeframe
    data_version: int
    states: dict[str, tuple[IndicatorCalculator, IndicatorIncrementalState]]


class IndicatorRuntime:
    """Computes aligned historical/replay indicators and maintains O(1) live tail states."""

    def __init__(
        self,
        *,
        repo: IndicatorRepository,
        registry: IndicatorRegistry,
        candle_service: CandleService,
    ) -> None:
        self._repo = repo
        self._registry = registry
        self._candle_service = candle_service
        self._replay_cache: dict[str, _CachedReplayIndicators] = {}
        self._compute_cache: OrderedDict[tuple[object, ...], IndicatorComputeResponse] = (
            OrderedDict()
        )

    def invalidate_replay_cache(self, replay_id: str | None = None) -> None:
        """Clear incremental replay tail cache (e.g., on rewind, seek, or scope stop)."""
        if replay_id is None:
            self._replay_cache.clear()
            self._compute_cache.clear()
        else:
            self._replay_cache.pop(replay_id, None)
            stale_keys = [k for k in self._compute_cache if k[0] == replay_id]
            for key in stale_keys:
                self._compute_cache.pop(key, None)

    async def compute_window(
        self,
        req: IndicatorComputeRequest,
        *,
        min_utc: datetime | None,
        as_of_utc: datetime | None,
    ) -> IndicatorComputeResponse:
        """Compute active visible indicators cleanly across `[warmup + visible]` candles."""
        all_instances = self._repo.list_indicators(
            scope_type=req.scope_type,
            symbol=req.symbol,
            session_id=req.session_id,
        )
        if req.instance_ids is not None:
            wanted = set(req.instance_ids)
            instances = [inst for inst in all_instances if inst.id in wanted]
        else:
            instances = [inst for inst in all_instances if inst.visible]

        if not instances:
            return IndicatorComputeResponse(
                symbol=req.symbol,
                timeframe=req.timeframe,
                data_version=1,
                time=[],
                items=[],
            )

        data_ver = self._candle_service.current_data_version(req.symbol)
        anchor = self._candle_service.current_anchor()
        inst_sig = tuple(
            (
                inst.id,
                inst.indicator_type,
                inst.visible,
                json.dumps(inst.params, sort_keys=True),
                json.dumps(inst.styles, sort_keys=True),
            )
            for inst in instances
        )
        compute_cache_key: tuple[object, ...] = (
            req.replay_id,
            req.scope_type.value,
            req.session_id,
            req.symbol.upper(),
            req.timeframe.value,
            data_ver,
            anchor.cache_key,
            req.from_utc.isoformat() if req.from_utc else None,
            req.to_utc.isoformat() if req.to_utc else None,
            req.before_utc.isoformat() if req.before_utc else None,
            req.limit,
            min_utc.isoformat() if min_utc else None,
            as_of_utc.isoformat() if as_of_utc else None,
            inst_sig,
        )
        cached_resp = self._compute_cache.get(compute_cache_key)
        if cached_resp is not None and not (
            req.replay_id and req.before_utc is None and req.instance_ids is None
        ):
            self._compute_cache.move_to_end(compute_cache_key)
            return cached_resp

        calcs_and_insts: list[tuple[IndicatorCalculator, ChartIndicatorSchema]] = []
        max_warmup = 0
        for inst in instances:
            calc = self._registry.get(inst.indicator_type)
            max_warmup = max(max_warmup, calc.warmup_bars(inst.params))
            calcs_and_insts.append((calc, inst))

        fetch_limit = min(10_000, req.limit + min(1000, max_warmup))
        eff_before = req.before_utc
        if eff_before is None and req.from_utc is None:
            bound = req.to_utc if req.to_utc is not None else as_of_utc
            eff_before = (
                bound + timedelta(microseconds=1)
                if bound is not None
                else datetime(2100, 1, 1, tzinfo=UTC)
            )
        candles = await self._candle_service.get_candles(
            symbol=req.symbol,
            timeframe=req.timeframe,
            from_utc=req.from_utc,
            to_utc=req.to_utc,
            before_utc=eff_before,
            limit=fetch_limit,
            min_utc=min_utc,
            as_of_utc=as_of_utc,
        )

        n = len(candles.time)
        if n == 0:
            items_empty = [
                IndicatorComputeItem(
                    instance=inst,
                    definition=calc.definition,
                    series=calc.init_and_compute(
                        indicator_id=inst.id,
                        times=[],
                        opens=[],
                        highs=[],
                        lows=[],
                        closes=[],
                        volumes=[],
                        forming_last=False,
                        params=inst.params,
                        styles=inst.styles,
                        slice_start=0,
                    )[0],
                )
                for calc, inst in calcs_and_insts
            ]
            return IndicatorComputeResponse(
                symbol=candles.symbol,
                timeframe=candles.timeframe,
                data_version=candles.data_version,
                time=[],
                items=items_empty,
            )

        slice_start = max(0, n - req.limit)
        if req.from_utc is not None:
            from_epoch = int(req.from_utc.astimezone(UTC).timestamp())
            while slice_start < n and candles.time[slice_start] < from_epoch:
                slice_start += 1

        vis_times = candles.time[slice_start:]
        forming_last = bool(candles.forming and candles.forming[-1])

        items: list[IndicatorComputeItem] = []
        inc_states: dict[str, tuple[IndicatorCalculator, IndicatorIncrementalState]] = {}

        for calc, inst in calcs_and_insts:
            series_data, inc_state = calc.init_and_compute(
                indicator_id=inst.id,
                times=candles.time,
                opens=candles.open,
                highs=candles.high,
                lows=candles.low,
                closes=candles.close,
                volumes=candles.volume,
                forming_last=forming_last,
                params=inst.params,
                styles=inst.styles,
                slice_start=slice_start,
            )
            items.append(
                IndicatorComputeItem(
                    instance=inst,
                    definition=calc.definition,
                    series=series_data,
                )
            )
            inc_states[inst.id] = (calc, inc_state)

        # Cache latest incremental cursor state when computing right-edge tail during replay
        if req.replay_id and req.before_utc is None and req.instance_ids is None:
            self._replay_cache[req.replay_id] = _CachedReplayIndicators(
                scope_type=req.scope_type,
                session_id=req.session_id,
                symbol=candles.symbol,
                timeframe=candles.timeframe,
                data_version=candles.data_version,
                states=inc_states,
            )

        resp = IndicatorComputeResponse(
            symbol=candles.symbol,
            timeframe=candles.timeframe,
            data_version=candles.data_version,
            time=vis_times,
            items=items,
        )
        self._compute_cache[compute_cache_key] = resp
        self._compute_cache.move_to_end(compute_cache_key)
        while len(self._compute_cache) > 24:
            self._compute_cache.popitem(last=False)
        return resp

    def step_replay_tick(
        self,
        *,
        replay_id: str,
        state: ReplayState,
        revealed_bars: list[RevealedBar],
        tail: Candle | None,
    ) -> list[IndicatorTickPoint]:
        """Advance cached Python incremental indicator state in O(1) on `replay.tick`."""
        cached = self._replay_cache.get(replay_id)
        if cached is None:
            return []
        if cached.symbol != state.symbol or cached.timeframe != state.viewed_timeframe:
            self._replay_cache.pop(replay_id, None)
            return []

        updates: list[IndicatorTickPoint] = []
        if (
            state.viewed_timeframe == state.native_resolution_at_cursor
            and len(revealed_bars) > 1
        ):
            for rb in revealed_bars:
                b = rb.bar
                t_sec = int(b.time_utc.timestamp())
                for ind_id, (calc, st) in cached.states.items():
                    vals, cols = calc.step_bar(
                        st,
                        time_sec=t_sec,
                        open_px=b.open,
                        high_px=b.high,
                        low_px=b.low,
                        close_px=b.close,
                        volume=b.volume,
                        forming=False,
                    )
                    updates.append(
                        IndicatorTickPoint(
                            indicator_id=ind_id,
                            time=t_sec,
                            values=vals,
                            colors=cols,
                        )
                    )
        elif tail is not None:
            t_sec = int(tail.time_utc.timestamp())
            for ind_id, (calc, st) in cached.states.items():
                vals, cols = calc.step_bar(
                    st,
                    time_sec=t_sec,
                    open_px=tail.open,
                    high_px=tail.high,
                    low_px=tail.low,
                    close_px=tail.close,
                    volume=tail.volume,
                    forming=tail.forming,
                )
                updates.append(
                    IndicatorTickPoint(
                        indicator_id=ind_id,
                        time=t_sec,
                        values=vals,
                        colors=cols,
                    )
                )

        return updates
