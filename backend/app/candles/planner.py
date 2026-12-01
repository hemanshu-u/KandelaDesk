"""Finest-native-resolution coverage planning without data fabrication."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from app.candles.alignment import RESOLUTION_RANK, can_resample
from app.candles.models import CoverageSpan, TimeframeCoverageSummary, UnavailableRange
from app.core.timeframes import Timeframe
from app.providers.models import ResolutionCoverageSegment


def native_step_seconds(tf: Timeframe) -> int:
    """Return the nominal width in seconds covered by one bar of `tf`."""
    if tf.duration_seconds is not None:
        return tf.duration_seconds
    return 30 * 24 * 60 * 60


@dataclass(frozen=True, slots=True)
class PlannedSourceSlice:
    """Disjoint half-open interval `[start_utc, end_utc_excl)` served by `native_resolution`."""

    start_utc: datetime
    end_utc_excl: datetime
    native_resolution: Timeframe
    source_id: str | None = None


@dataclass(frozen=True, slots=True)
class ResolutionPlan:
    """Complete plan over a symbol's active segments for a requested chart timeframe."""

    timeframe: Timeframe
    slices: list[PlannedSourceSlice]
    spans: list[CoverageSpan]
    unavailable_ranges: list[UnavailableRange]
    available_from_utc: datetime | None
    available_to_utc: datetime | None


def _clip_interval_against_covered(
    interval_start: datetime,
    interval_end: datetime,
    covered: list[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    """Subtract sorted merged `covered` intervals from `[interval_start, interval_end)`."""
    remaining: list[tuple[datetime, datetime]] = []
    cursor = interval_start
    for c_start, c_end in covered:
        if c_end <= cursor:
            continue
        if c_start >= interval_end:
            break
        if c_start > cursor:
            remaining.append((cursor, c_start))
        if c_end >= interval_end:
            cursor = interval_end
            break
        cursor = c_end
    if cursor < interval_end:
        remaining.append((cursor, interval_end))
    return remaining


def _merge_intervals(intervals: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    if not intervals:
        return []
    ordered = sorted(intervals, key=lambda pair: (pair[0], pair[1]))
    merged: list[tuple[datetime, datetime]] = [ordered[0]]
    for start, end in ordered[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            if end > prev_end:
                merged[-1] = (prev_start, end)
        else:
            merged.append((start, end))
    return merged


def plan_finest_native_slices(
    segments: list[ResolutionCoverageSegment],
    *,
    eligible_filter: Timeframe | None = None,
    as_of_utc: datetime | None = None,
    min_utc: datetime | None = None,
) -> list[PlannedSourceSlice]:
    """Return chronologically ordered disjoint slices resolved finest-native-first.

    When `as_of_utc` / `min_utc` are supplied, segments and slice intervals are strictly clipped
    to bars opening at `>= min_utc` and closing at `<= as_of_utc`.
    """
    active_segs = [s for s in segments if s.is_active and s.row_count > 0]
    if not active_segs:
        return []

    ranked_segs = sorted(
        active_segs,
        key=lambda s: (RESOLUTION_RANK[s.native_resolution], s.start_utc, -s.priority),
    )

    covered: list[tuple[datetime, datetime]] = []
    chosen_slices: list[PlannedSourceSlice] = []

    for seg in ranked_segs:
        if eligible_filter is not None and not can_resample(seg.native_resolution, eligible_filter):
            continue
        step_s = native_step_seconds(seg.native_resolution)
        seg_start = max(seg.start_utc, min_utc) if min_utc is not None else seg.start_utc
        seg_end_excl = seg.end_utc + timedelta(seconds=step_s)
        if as_of_utc is not None:
            # Reveal bars strictly closing on or before `as_of_utc` (`open + step_s <= as_of_utc`).
            seg_end_excl = min(seg_end_excl, as_of_utc)
            last_valid_open = as_of_utc - timedelta(seconds=step_s)
            if seg_start > last_valid_open:
                continue
        if seg_end_excl <= seg_start:
            continue

        free_parts = _clip_interval_against_covered(seg_start, seg_end_excl, covered)
        for p_start, p_end in free_parts:
            if as_of_utc is not None and (p_end - p_start).total_seconds() < step_s:
                continue
            chosen_slices.append(
                PlannedSourceSlice(
                    start_utc=p_start,
                    end_utc_excl=p_end,
                    native_resolution=seg.native_resolution,
                    source_id=seg.source_id,
                )
            )
            covered.append((p_start, p_end))
        covered = _merge_intervals(covered)

    chosen_slices.sort(key=lambda s: (s.start_utc, s.end_utc_excl))
    return chosen_slices


def plan_resolution_coverage(
    segments: list[ResolutionCoverageSegment],
    target_timeframe: Timeframe,
    *,
    as_of_utc: datetime | None = None,
    min_utc: datetime | None = None,
) -> ResolutionPlan:
    """Resolve active segments into disjoint finest-native slices and honest unavailable gaps."""
    active_segs = [s for s in segments if s.is_active and s.row_count > 0]
    if not active_segs:
        return ResolutionPlan(
            timeframe=target_timeframe,
            slices=[],
            spans=[],
            unavailable_ranges=[],
            available_from_utc=None,
            available_to_utc=None,
        )

    ranked_segs = sorted(
        active_segs,
        key=lambda s: (RESOLUTION_RANK[s.native_resolution], s.start_utc, -s.priority),
    )

    chosen_slices = plan_finest_native_slices(
        active_segs,
        eligible_filter=target_timeframe,
        as_of_utc=as_of_utc,
        min_utc=min_utc,
    )
    covered_eligible = _merge_intervals([(s.start_utc, s.end_utc_excl) for s in chosen_slices])

    # Merge adjacent slices sharing the same native_resolution for cleaner spans/metadata
    spans: list[CoverageSpan] = []
    for slc in chosen_slices:
        if (
            spans
            and spans[-1].status == "available"
            and spans[-1].native_resolution == slc.native_resolution
            and slc.start_utc <= spans[-1].end_utc
        ):
            spans[-1] = CoverageSpan(
                start_utc=spans[-1].start_utc,
                end_utc=max(spans[-1].end_utc, slc.end_utc_excl),
                status="available",
                native_resolution=slc.native_resolution,
                source_id=spans[-1].source_id,
            )
        else:
            spans.append(
                CoverageSpan(
                    start_utc=slc.start_utc,
                    end_utc=slc.end_utc_excl,
                    status="available",
                    native_resolution=slc.native_resolution,
                    source_id=slc.source_id,
                )
            )

    # Identify any range where active data exists ONLY in a resolution too coarse for target
    coarser_only: list[tuple[datetime, datetime, Timeframe]] = []
    for seg in ranked_segs:
        if can_resample(seg.native_resolution, target_timeframe):
            continue
        step_s = native_step_seconds(seg.native_resolution)
        seg_start = max(seg.start_utc, min_utc) if min_utc is not None else seg.start_utc
        seg_end_excl = seg.end_utc + timedelta(seconds=step_s)
        if as_of_utc is not None:
            seg_end_excl = min(seg_end_excl, as_of_utc)
        if seg_end_excl <= seg_start:
            continue
        uncovered = _clip_interval_against_covered(seg_start, seg_end_excl, covered_eligible)
        for u_start, u_end in uncovered:
            if (u_end - u_start).total_seconds() >= step_s:
                coarser_only.append((u_start, u_end, seg.native_resolution))

    unavailable: list[UnavailableRange] = []
    if coarser_only:
        coarser_only.sort(key=lambda item: (item[0], item[1]))
        # Consolidate contiguous/overlapping coarse windows preserving finest coarse resolution
        coarse_slices: list[tuple[datetime, datetime, Timeframe]] = []
        covered_coarse: list[tuple[datetime, datetime]] = []
        for u_start, u_end, u_res in sorted(
            coarser_only, key=lambda x: (RESOLUTION_RANK[x[2]], x[0])
        ):
            rem = _clip_interval_against_covered(u_start, u_end, covered_coarse)
            for rs, re in rem:
                coarse_slices.append((rs, re, u_res))
                covered_coarse.append((rs, re))
            covered_coarse = _merge_intervals(covered_coarse)
        coarse_slices.sort(key=lambda x: x[0])

        for u_start, u_end, finest_res in coarse_slices:
            reason = (
                f"Finest stored resolution in this range is {finest_res.value}; "
                f"{target_timeframe.value} cannot be constructed without fabricating finer bars."
            )
            if (
                unavailable
                and unavailable[-1].finest_available_resolution == finest_res
                and u_start <= unavailable[-1].end_utc + timedelta(hours=1)
            ):
                unavailable[-1] = UnavailableRange(
                    start_utc=unavailable[-1].start_utc,
                    end_utc=max(unavailable[-1].end_utc, u_end),
                    reason=unavailable[-1].reason,
                    finest_available_resolution=finest_res,
                )
            else:
                unavailable.append(
                    UnavailableRange(
                        start_utc=u_start,
                        end_utc=u_end,
                        reason=reason,
                        finest_available_resolution=finest_res,
                    )
                )

    for u in unavailable:
        spans.append(
            CoverageSpan(
                start_utc=u.start_utc,
                end_utc=u.end_utc,
                status="unavailable",
                native_resolution=u.finest_available_resolution,
                notes=u.reason,
            )
        )
    spans.sort(key=lambda sp: (sp.start_utc, sp.end_utc))

    avail_from = chosen_slices[0].start_utc if chosen_slices else None
    avail_to = max((s.end_utc_excl for s in chosen_slices), default=None)
    return ResolutionPlan(
        timeframe=target_timeframe,
        slices=chosen_slices,
        spans=spans,
        unavailable_ranges=unavailable,
        available_from_utc=avail_from,
        available_to_utc=avail_to,
    )


def summarize_timeframe_coverage(
    segments: list[ResolutionCoverageSegment],
    target_timeframe: Timeframe,
    *,
    as_of_utc: datetime | None = None,
    min_utc: datetime | None = None,
) -> TimeframeCoverageSummary:
    """Summarize availability status (`available`/`partial`/`unavailable`) for timeframe."""
    plan = plan_resolution_coverage(
        segments, target_timeframe, as_of_utc=as_of_utc, min_utc=min_utc
    )
    if not plan.slices:
        return TimeframeCoverageSummary(
            timeframe=target_timeframe,
            status="unavailable",
            available_from_utc=None,
            available_to_utc=None,
            finest_native_resolutions=[],
            unavailable_ranges=plan.unavailable_ranges,
            spans=plan.spans,
        )

    finest_used: list[Timeframe] = []
    seen: set[Timeframe] = set()
    for slc in plan.slices:
        if slc.native_resolution not in seen:
            seen.add(slc.native_resolution)
            finest_used.append(slc.native_resolution)

    status: Literal["available", "partial", "unavailable"] = (
        "partial" if plan.unavailable_ranges else "available"
    )
    return TimeframeCoverageSummary(
        timeframe=target_timeframe,
        status=status,
        available_from_utc=plan.available_from_utc,
        available_to_utc=plan.available_to_utc,
        finest_native_resolutions=finest_used,
        unavailable_ranges=plan.unavailable_ranges,
        spans=plan.spans,
    )
