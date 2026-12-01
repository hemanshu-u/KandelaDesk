"""Bounded-memory sliding window bar store over the unified DataProvider."""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import OrderedDict
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime, timedelta

from app.candles.alignment import RESOLUTION_RANK, get_bucket_bounds
from app.candles.planner import PlannedSourceSlice, native_step_seconds, plan_finest_native_slices
from app.core.anchors import DailyCandleAnchor
from app.core.errors import BadRequestError
from app.core.timeframes import Timeframe, ensure_utc, to_utc_ms
from app.providers.base import DataProvider
from app.providers.models import Bar
from app.replay.models import RevealedBar, SnapNotice

_CHUNK_SPAN_BY_RES: dict[Timeframe, timedelta] = {
    Timeframe.M1: timedelta(days=1),
    Timeframe.M5: timedelta(days=7),
    Timeframe.M15: timedelta(days=30),
    Timeframe.M30: timedelta(days=60),
    Timeframe.H1: timedelta(days=120),
    Timeframe.H2: timedelta(days=180),
    Timeframe.H4: timedelta(days=365),
    Timeframe.D1: timedelta(days=3650),
    Timeframe.W1: timedelta(days=3650),
    Timeframe.MN1: timedelta(days=3650),
}


@dataclass(frozen=True, slots=True)
class ChunkMeta:
    """Lightweight descriptor for one bounded native-resolution chunk."""

    chunk_id: int
    slice_index: int
    native_resolution: Timeframe
    start_utc: datetime
    end_utc_excl: datetime


@dataclass(frozen=True, slots=True)
class LoadedChunk:
    """In-memory cached chunk containing ordered revealed bars and epoch-ms index."""

    meta: ChunkMeta
    bars: tuple[RevealedBar, ...]
    open_times_ms: tuple[int, ...]


@dataclass(frozen=True, slots=True)
class BarPos:
    """Exact deterministic position inside the ordered chunk index."""

    chunk_id: int
    bar_index: int


def bar_close_utc(
    open_utc: datetime,
    native_resolution: Timeframe,
    anchor: DailyCandleAnchor,
) -> datetime:
    """Compute the exact UTC close instant of a native bar opening at `open_utc`."""
    if native_resolution.fixed_duration is not None:
        return open_utc + native_resolution.fixed_duration
    _, close_utc = get_bucket_bounds(open_utc, native_resolution, anchor)
    return close_utc


def _partition_slices_into_chunks(slices: list[PlannedSourceSlice]) -> list[ChunkMeta]:
    chunks: list[ChunkMeta] = []
    chunk_id = 0
    for slice_index, s in enumerate(slices):
        span = _CHUNK_SPAN_BY_RES.get(s.native_resolution, timedelta(days=30))
        cur = s.start_utc
        while cur < s.end_utc_excl:
            nxt = min(cur + span, s.end_utc_excl)
            chunks.append(
                ChunkMeta(
                    chunk_id=chunk_id,
                    slice_index=slice_index,
                    native_resolution=s.native_resolution,
                    start_utc=cur,
                    end_utc_excl=nxt,
                )
            )
            chunk_id += 1
            cur = nxt
    return chunks


class ReplayWindowStore:
    """LRU-bounded bar reader pulling finest-native slices strictly from DataProvider."""

    def __init__(
        self,
        provider: DataProvider,
        symbol: str,
        *,
        anchor: DailyCandleAnchor | None = None,
        min_time_utc: datetime | None = None,
        max_time_utc: datetime | None = None,
        max_chunks: int = 6,
        max_bars: int = 25_000,
    ) -> None:
        self._provider = provider
        self._symbol = symbol.strip().upper()
        self._anchor = anchor or DailyCandleAnchor()
        self._min_time_utc = (
            ensure_utc(min_time_utc, assume_utc_if_naive=False)
            if min_time_utc is not None
            else None
        )
        self._max_time_utc = (
            ensure_utc(max_time_utc, assume_utc_if_naive=False)
            if max_time_utc is not None
            else None
        )
        self._max_chunks = max(2, max_chunks)
        self._max_bars = max(1_000, max_bars)
        self._slices: list[PlannedSourceSlice] = []
        self._chunks: list[ChunkMeta] = []
        self._chunk_starts_ms: list[int] = []
        self._lru: OrderedDict[int, LoadedChunk] = OrderedDict()
        self._cached_bar_count = 0
        self._first_pos: BarPos | None = None
        self._first_bar: RevealedBar | None = None
        self._last_pos: BarPos | None = None
        self._last_bar: RevealedBar | None = None

    @property
    def min_time_utc(self) -> datetime | None:
        """Optional inclusive lower bar-open bound for session-constrained replay."""
        return self._min_time_utc

    @property
    def max_time_utc(self) -> datetime | None:
        """Optional inclusive upper bar-open bound for session-constrained replay."""
        return self._max_time_utc

    @property
    def symbol(self) -> str:
        """Canonical uppercase symbol served by this store."""
        return self._symbol

    @property
    def anchor(self) -> DailyCandleAnchor:
        """Daily candle anchor used for calendar-duration resolution bounds."""
        return self._anchor

    def set_anchor(self, anchor: DailyCandleAnchor) -> None:
        """Update anchor cleanly without retaining stale close calculations."""
        if anchor != self._anchor:
            self._anchor = anchor
            self._lru.clear()
            self._cached_bar_count = 0

    @property
    def cached_bar_count(self) -> int:
        """Return total number of `RevealedBar` items currently held in LRU RAM."""
        return self._cached_bar_count

    @property
    def cached_chunk_count(self) -> int:
        """Return count of chunks currently loaded in LRU RAM."""
        return len(self._lru)

    @property
    def first_bar(self) -> RevealedBar:
        """Return the earliest available native bar in the dataset."""
        if self._first_bar is None:
            raise BadRequestError(f"ReplayWindowStore not initialized for {self._symbol}.")
        return self._first_bar

    @property
    def last_bar(self) -> RevealedBar:
        """Return the latest available native bar in the dataset."""
        if self._last_bar is None:
            raise BadRequestError(f"ReplayWindowStore not initialized for {self._symbol}.")
        return self._last_bar

    @property
    def first_pos(self) -> BarPos:
        """Return `BarPos` of the earliest available native bar."""
        if self._first_pos is None:
            raise BadRequestError(f"ReplayWindowStore not initialized for {self._symbol}.")
        return self._first_pos

    @property
    def last_pos(self) -> BarPos:
        """Return `BarPos` of the latest available native bar."""
        if self._last_pos is None:
            raise BadRequestError(f"ReplayWindowStore not initialized for {self._symbol}.")
        return self._last_pos

    async def initialize(self) -> None:
        """Build the finest-native chunk map and discover exact first/last bars."""
        await self.refresh()

    async def refresh(self) -> None:
        """Reload coverage segments from DataProvider and clear cached chunks."""
        self._lru.clear()
        self._cached_bar_count = 0
        self._first_pos = None
        self._first_bar = None
        self._last_pos = None
        self._last_bar = None

        segments = await self._provider.get_resolution_coverage(self._symbol)
        raw_slices = plan_finest_native_slices(segments, min_utc=self._min_time_utc)
        if self._max_time_utc is not None:
            clipped: list[PlannedSourceSlice] = []
            for slc in raw_slices:
                if slc.start_utc > self._max_time_utc:
                    continue
                step_s = native_step_seconds(slc.native_resolution)
                cap_excl = self._max_time_utc + timedelta(seconds=step_s)
                end_excl = min(slc.end_utc_excl, cap_excl)
                if end_excl > slc.start_utc:
                    clipped.append(
                        PlannedSourceSlice(
                            start_utc=slc.start_utc,
                            end_utc_excl=end_excl,
                            native_resolution=slc.native_resolution,
                            source_id=slc.source_id,
                        )
                    )
            self._slices = clipped
        else:
            self._slices = raw_slices
        self._chunks = _partition_slices_into_chunks(self._slices)
        self._chunk_starts_ms = [to_utc_ms(c.start_utc) for c in self._chunks]
        if not self._chunks:
            raise BadRequestError(
                f"No active historical market data available for {self._symbol}.",
                details={"symbol": self._symbol},
            )

        first_result = await self._scan_first_bar_from(0)
        last_result = await self._scan_last_bar_from(len(self._chunks) - 1)
        if first_result is None or last_result is None:
            raise BadRequestError(
                f"No historical bars found in DataProvider for {self._symbol}.",
                details={"symbol": self._symbol},
            )
        self._first_pos, self._first_bar = first_result
        self._last_pos, self._last_bar = last_result

    def finest_resolution_at(self, time_utc: datetime) -> Timeframe | None:
        """Return finest native resolution covering `time_utc`, or `None` if in gap."""
        target = ensure_utc(time_utc, assume_utc_if_naive=False)
        for s in self._slices:
            if s.start_utc <= target < s.end_utc_excl:
                return s.native_resolution
        return None

    def available_timeframes_at(self, cursor_utc: datetime) -> list[Timeframe]:
        """Return chart timeframes >= finest native resolution at `cursor_utc`."""
        native_res = self.finest_resolution_at(cursor_utc)
        if native_res is None:
            native_res = self._first_bar.native_resolution if self._first_bar else Timeframe.M1
        native_rank = RESOLUTION_RANK[native_res]
        return [tf for tf in Timeframe if RESOLUTION_RANK[tf] >= native_rank]

    async def ensure_chunk(self, chunk_id: int) -> LoadedChunk:
        """Load chunk `chunk_id` via DataProvider if uncached and enforce LRU caps."""
        if chunk_id < 0 or chunk_id >= len(self._chunks):
            raise IndexError(f"Chunk id {chunk_id} out of bounds.")
        cached = self._lru.get(chunk_id)
        if cached is not None:
            self._lru.move_to_end(chunk_id)
            return cached

        meta = self._chunks[chunk_id]
        query_end = meta.end_utc_excl - timedelta(microseconds=1)
        raw_bars: list[Bar] = await self._provider.get_history(
            self._symbol,
            meta.start_utc,
            query_end,
            resolution=meta.native_resolution,
        )
        revealed: list[RevealedBar] = []
        open_ms: list[int] = []
        last_ms: int | None = None
        for bar in raw_bars:
            if bar.time_utc < meta.start_utc or bar.time_utc >= meta.end_utc_excl:
                continue
            if self._min_time_utc is not None and bar.time_utc < self._min_time_utc:
                continue
            if self._max_time_utc is not None and bar.time_utc > self._max_time_utc:
                continue
            bar_ms = to_utc_ms(bar.time_utc)
            if last_ms is not None and bar_ms <= last_ms:
                continue
            close_utc = bar_close_utc(bar.time_utc, meta.native_resolution, self._anchor)
            revealed.append(
                RevealedBar(
                    bar=bar,
                    native_resolution=meta.native_resolution,
                    close_utc=close_utc,
                )
            )
            open_ms.append(bar_ms)
            last_ms = bar_ms

        loaded = LoadedChunk(
            meta=meta,
            bars=tuple(revealed),
            open_times_ms=tuple(open_ms),
        )
        self._lru[chunk_id] = loaded
        self._lru.move_to_end(chunk_id)
        self._cached_bar_count += len(loaded.bars)
        while (
            len(self._lru) > self._max_chunks or self._cached_bar_count > self._max_bars
        ) and len(self._lru) > 1:
            _, evicted = self._lru.popitem(last=False)
            self._cached_bar_count -= len(evicted.bars)
        return loaded

    async def get_bar(self, pos: BarPos) -> RevealedBar:
        """Fetch a `RevealedBar` at exact `BarPos`."""
        chunk = await self.ensure_chunk(pos.chunk_id)
        return chunk.bars[pos.bar_index]

    async def _scan_first_bar_from(self, start_chunk_id: int) -> tuple[BarPos, RevealedBar] | None:
        for cid in range(max(0, start_chunk_id), len(self._chunks)):
            chunk = await self.ensure_chunk(cid)
            if chunk.bars:
                return BarPos(cid, 0), chunk.bars[0]
        return None

    async def _scan_last_bar_from(self, start_chunk_id: int) -> tuple[BarPos, RevealedBar] | None:
        for cid in range(min(start_chunk_id, len(self._chunks) - 1), -1, -1):
            chunk = await self.ensure_chunk(cid)
            if chunk.bars:
                idx = len(chunk.bars) - 1
                return BarPos(cid, idx), chunk.bars[idx]
        return None

    async def find_bar_at_or_after(self, target_utc: datetime) -> tuple[BarPos, RevealedBar] | None:
        """Find the earliest revealed bar whose open timestamp >= `target_utc`."""
        target = ensure_utc(target_utc, assume_utc_if_naive=False)
        target_ms = to_utc_ms(target)
        cand_cid = max(0, bisect_right(self._chunk_starts_ms, target_ms) - 1)
        for cid in range(cand_cid, len(self._chunks)):
            meta = self._chunks[cid]
            if to_utc_ms(meta.end_utc_excl) <= target_ms:
                continue
            chunk = await self.ensure_chunk(cid)
            if not chunk.bars:
                continue
            idx = bisect_left(chunk.open_times_ms, target_ms)
            if idx < len(chunk.bars):
                return BarPos(cid, idx), chunk.bars[idx]
        return None

    async def find_bar_at_or_before(
        self, target_utc: datetime
    ) -> tuple[BarPos, RevealedBar] | None:
        """Find the latest revealed bar whose open timestamp <= `target_utc`."""
        target = ensure_utc(target_utc, assume_utc_if_naive=False)
        target_ms = to_utc_ms(target)
        if not self._chunks:
            return None
        cand_cid = min(
            len(self._chunks) - 1,
            max(0, bisect_right(self._chunk_starts_ms, target_ms) - 1),
        )
        for cid in range(cand_cid, -1, -1):
            chunk = await self.ensure_chunk(cid)
            if not chunk.bars:
                continue
            idx = bisect_right(chunk.open_times_ms, target_ms) - 1
            if idx >= 0:
                return BarPos(cid, idx), chunk.bars[idx]
        return None

    async def find_last_closing_at_or_before(
        self, close_cutoff_utc: datetime
    ) -> tuple[BarPos, RevealedBar] | None:
        """Find the latest native bar whose close timestamp <= `close_cutoff_utc`."""
        cutoff = ensure_utc(close_cutoff_utc, assume_utc_if_naive=False)
        cutoff_ms = to_utc_ms(cutoff)
        if not self._chunks:
            return None
        cand_cid = min(
            len(self._chunks) - 1,
            max(0, bisect_right(self._chunk_starts_ms, cutoff_ms) - 1),
        )
        for cid in range(cand_cid, -1, -1):
            chunk = await self.ensure_chunk(cid)
            if not chunk.bars:
                continue
            step_s = native_step_seconds(chunk.meta.native_resolution)
            approx_open_ms = cutoff_ms - step_s * 1000
            start_idx = min(
                len(chunk.bars) - 1,
                max(0, bisect_right(chunk.open_times_ms, approx_open_ms)),
            )
            for idx in range(start_idx, -1, -1):
                bar = chunk.bars[idx]
                if bar.close_utc <= cutoff:
                    return BarPos(cid, idx), bar
        return None

    async def snap_to_bar(
        self, target_utc: datetime
    ) -> tuple[BarPos, RevealedBar, SnapNotice | None]:
        """Resolve `target_utc` deterministically to a valid bar, noting any gap snap."""
        target = ensure_utc(target_utc, assume_utc_if_naive=False)
        if target <= self.first_bar.bar.time_utc:
            notice = (
                SnapNotice(
                    requested_utc=target,
                    snapped_utc=self.first_bar.bar.time_utc,
                    reason="Requested time precedes earliest stored bar; snapped to range start.",
                )
                if target < self.first_bar.bar.time_utc
                else None
            )
            return self.first_pos, self.first_bar, notice

        if target >= self.last_bar.bar.time_utc:
            notice = (
                SnapNotice(
                    requested_utc=target,
                    snapped_utc=self.last_bar.bar.time_utc,
                    reason="Requested time exceeds latest stored bar; snapped to range end.",
                )
                if target > self.last_bar.bar.time_utc
                else None
            )
            return self.last_pos, self.last_bar, notice

        le_res = await self.find_bar_at_or_before(target)
        if le_res is not None:
            le_pos, le_bar = le_res
            if le_bar.bar.time_utc == target:
                return le_pos, le_bar, None
            if le_bar.bar.time_utc < target < le_bar.close_utc:
                return (
                    le_pos,
                    le_bar,
                    SnapNotice(
                        requested_utc=target,
                        snapped_utc=le_bar.bar.time_utc,
                        reason=(
                            f"Aligned timestamp to containing {le_bar.native_resolution.value} bar."
                        ),
                    ),
                )

        ge_res = await self.find_bar_at_or_after(target)
        if ge_res is not None:
            ge_pos, ge_bar = ge_res
            return (
                ge_pos,
                ge_bar,
                SnapNotice(
                    requested_utc=target,
                    snapped_utc=ge_bar.bar.time_utc,
                    reason=(
                        "Requested time falls inside a market/data gap; "
                        "snapped to next valid bar."
                    ),
                ),
            )

        assert le_res is not None
        le_pos, le_bar = le_res
        return (
            le_pos,
            le_bar,
            SnapNotice(
                requested_utc=target,
                snapped_utc=le_bar.bar.time_utc,
                reason="Snapped to latest available valid bar.",
            ),
        )

    async def step_next(self, pos: BarPos) -> tuple[BarPos, RevealedBar] | None:
        """Advance exactly one native bar forward, reading ahead when crossing chunk ends."""
        chunk = await self.ensure_chunk(pos.chunk_id)
        nxt_idx = pos.bar_index + 1
        if nxt_idx < len(chunk.bars):
            # Trigger lightweight prefetch of the following chunk near the tail of this chunk.
            if (
                pos.bar_index == max(0, int(len(chunk.bars) * 0.85))
                and pos.chunk_id + 1 < len(self._chunks)
                and (pos.chunk_id + 1) not in self._lru
            ):
                await self.ensure_chunk(pos.chunk_id + 1)
                self._lru.move_to_end(pos.chunk_id)
            return BarPos(pos.chunk_id, nxt_idx), chunk.bars[nxt_idx]
        return await self._scan_first_bar_from(pos.chunk_id + 1)

    async def step_prev(self, pos: BarPos) -> tuple[BarPos, RevealedBar] | None:
        """Rewind exactly one native bar backward."""
        chunk = await self.ensure_chunk(pos.chunk_id)
        prv_idx = pos.bar_index - 1
        if prv_idx >= 0:
            return BarPos(pos.chunk_id, prv_idx), chunk.bars[prv_idx]
        return await self._scan_last_bar_from(pos.chunk_id - 1)

    async def collect_bars_up_to(
        self,
        from_pos: BarPos,
        to_pos: BarPos,
        *,
        limit: int = 5_000,
    ) -> list[RevealedBar]:
        """Collect revealed bars strictly after `from_pos` through `to_pos` inclusive."""
        collected: list[RevealedBar] = []
        cur = from_pos
        while (cur.chunk_id, cur.bar_index) < (to_pos.chunk_id, to_pos.bar_index):
            nxt = await self.step_next(cur)
            if nxt is None:
                break
            cur, bar = nxt
            if len(collected) >= limit:
                break
            collected.append(bar)
        return collected

    async def collect_bars_in_bucket(
        self,
        bucket_open_utc: datetime,
        max_pos: BarPos,
    ) -> list[RevealedBar]:
        """Collect all revealed bars from `bucket_open_utc` up to `max_pos` inclusive."""
        start_res = await self.find_bar_at_or_after(bucket_open_utc)
        if start_res is None:
            return []
        start_pos, first_bar = start_res
        if (start_pos.chunk_id, start_pos.bar_index) > (max_pos.chunk_id, max_pos.bar_index):
            return []
        tail = await self.collect_bars_up_to(start_pos, max_pos, limit=5_000)
        return [first_bar, *tail]

    def estimate_bar_count(self, start_excl: BarPos, end_incl: BarPos) -> int:
        """Estimate bar count strictly in `(start_excl, end_incl]` from chunk metadata."""
        if (start_excl.chunk_id, start_excl.bar_index) >= (end_incl.chunk_id, end_incl.bar_index):
            return 0
        total = 0
        for cid in range(start_excl.chunk_id, end_incl.chunk_id + 1):
            meta = self._chunks[cid]
            step_s = max(1, native_step_seconds(meta.native_resolution))
            est_chunk = max(1, int((meta.end_utc_excl - meta.start_utc).total_seconds() // step_s))
            if cid == start_excl.chunk_id and cid == end_incl.chunk_id:
                total += max(0, end_incl.bar_index - start_excl.bar_index)
            elif cid == start_excl.chunk_id:
                total += max(0, est_chunk - start_excl.bar_index - 1)
            elif cid == end_incl.chunk_id:
                total += end_incl.bar_index + 1
            else:
                total += est_chunk
        return max(1, total)

    async def iter_bar_chunks(
        self,
        start_excl: BarPos,
        end_incl: BarPos,
        *,
        batch_size: int = 2048,
    ) -> AsyncIterator[tuple[RevealedBar, ...]]:
        """Stream revealed bars in `(start_excl, end_incl]` chunk-by-chunk with bounded memory."""
        if (start_excl.chunk_id, start_excl.bar_index) >= (end_incl.chunk_id, end_incl.bar_index):
            return
        step = max(1, batch_size)
        for cid in range(start_excl.chunk_id, end_incl.chunk_id + 1):
            chunk = await self.ensure_chunk(cid)
            if not chunk.bars:
                continue
            lo = (start_excl.bar_index + 1) if cid == start_excl.chunk_id else 0
            hi = (end_incl.bar_index + 1) if cid == end_incl.chunk_id else len(chunk.bars)
            if lo >= hi:
                continue
            pos = lo
            while pos < hi:
                nxt = min(pos + step, hi)
                yield chunk.bars[pos:nxt]
                pos = nxt
