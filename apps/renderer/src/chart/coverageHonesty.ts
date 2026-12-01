import type {
  ChartCoverageResponse,
  CoverageSpan,
  DailyCandleAnchor,
  Timeframe,
} from '@trading-astra/shared-types';
import { formatUtcInTimeZone } from '../utils/timezone';
import { ALL_TIMEFRAMES, type ChartBar, type RangeHonestyNotice } from './types';

export interface ParsedJumpDate {
  ok: true;
  isoDate: string;
  ddMmYyyy: string;
  epochStartSec: number;
  epochMidSec: number;
  epochEndSec: number;
}

export interface ParsedJumpDateError {
  ok: false;
  error: string;
}

export type JumpDateParseResult = ParsedJumpDate | ParsedJumpDateError;

const TIMEFRAME_DURATION_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 5 * 60,
  '15m': 15 * 60,
  '30m': 30 * 60,
  '1H': 60 * 60,
  '2H': 2 * 60 * 60,
  '4H': 4 * 60 * 60,
  '1D': 24 * 60 * 60,
  '1W': 7 * 24 * 60 * 60,
  '1M': 30 * 24 * 60 * 60,
};

const RESOLUTION_RANK: Record<Timeframe, number> = {
  '1m': 0,
  '5m': 1,
  '15m': 2,
  '30m': 3,
  '1H': 4,
  '2H': 5,
  '4H': 6,
  '1D': 7,
  '1W': 8,
  '1M': 9,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Parse a user-typed Go-to-Date string unambiguously as DD-MM-YYYY (or DD/MM/YYYY),
 * plus YYYY-MM-DD when synced from an HTML calendar picker.
 */
export function parseJumpDateInput(raw: string): JumpDateParseResult {
  const cleaned = raw.trim();
  if (!cleaned) {
    return { ok: false, error: 'Enter a date in DD-MM-YYYY format (e.g. 01-06-2021).' };
  }

  let day: number;
  let month: number;
  let year: number;

  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(cleaned);
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(cleaned);
  if (dmyMatch) {
    day = Number(dmyMatch[1]);
    month = Number(dmyMatch[2]);
    year = Number(dmyMatch[3]);
  } else if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else {
    return {
      ok: false,
      error: 'Invalid date format. Use DD-MM-YYYY (for example 01-06-2021).',
    };
  }

  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, error: 'Date is out of valid calendar range (DD-MM-YYYY).' };
  }

  const check = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return { ok: false, error: `Invalid calendar date: ${cleaned}. Use DD-MM-YYYY.` };
  }

  const isoDate = `${year}-${pad2(month)}-${pad2(day)}`;
  const ddMmYyyy = `${pad2(day)}-${pad2(month)}-${year}`;
  const epochStartSec = Math.floor(Date.UTC(year, month - 1, day, 0, 0, 0) / 1000);
  const epochMidSec = epochStartSec + 12 * 3600;
  const epochEndSec = epochStartSec + 86_399;

  return {
    ok: true,
    isoDate,
    ddMmYyyy,
    epochStartSec,
    epochMidSec,
    epochEndSec,
  };
}

export interface MergedCoverageSegment {
  label: string;
  resolution: Timeframe;
  startSec: number;
  endSec: number;
  startDisplay: string;
  endDisplay: string;
  startUtc: string;
  endUtc: string;
}

/**
 * Merge adjacent identical-resolution coverage slices while absorbing sub-6h holiday/rollover slivers
 * for display in the Chart Legend coverage popover.
 */
export function buildMergedCoverageSegments(
  coverage: ChartCoverageResponse | null,
  displayTimezone: string,
  minSliverSec = 6 * 3600,
): MergedCoverageSegment[] {
  if (!coverage) return [];

  let minSec = Infinity;
  let maxSec = -Infinity;
  for (const tfSummary of coverage.timeframes) {
    for (const sp of tfSummary.spans ?? []) {
      const s = parseIsoSec(sp.start_utc);
      const e = parseIsoSec(sp.end_utc);
      if (s < minSec) minSec = s;
      if (e > maxSec) maxSec = e;
    }
    if ((tfSummary.spans ?? []).length === 0 && tfSummary.available_from_utc && tfSummary.available_to_utc) {
      const s = parseIsoSec(tfSummary.available_from_utc);
      const e = parseIsoSec(tfSummary.available_to_utc);
      if (s < minSec) minSec = s;
      if (e > maxSec) maxSec = e;
    }
  }
  if (!Number.isFinite(minSec) || !Number.isFinite(maxSec) || maxSec <= minSec) {
    return [];
  }

  const rawSlices = getFinestCoverageSlicesInWindow(coverage, minSec, maxSec);
  if (rawSlices.length === 0) return [];

  // Hide micro-slivers < minSliverSec unless they represent the only data slice in the entire coverage
  const nonSlivers = rawSlices.filter((slc) => slc.endSec - slc.startSec >= minSliverSec);
  const filtered = nonSlivers.length > 0 ? nonSlivers : rawSlices;

  const merged: NativeSpanSlice[] = [];
  for (const slc of filtered) {
    const prev = merged[merged.length - 1];
    if (prev && prev.resolution === slc.resolution) {
      prev.endSec = Math.max(prev.endSec, slc.endSec);
    } else {
      merged.push({ ...slc });
    }
  }

  return merged.map((slc) => {
    const durationSec = slc.endSec - slc.startSec;
    const ONE_DAY_SEC = 86_400;
    const effStartSec = durationSec >= 7 * ONE_DAY_SEC ? slc.startSec + ONE_DAY_SEC : slc.startSec;
    const effEndSec =
      durationSec >= 7 * ONE_DAY_SEC
        ? slc.endSec - ONE_DAY_SEC
        : Math.max(slc.startSec, slc.endSec - 1);
    const startYear = epochYearInTimezone(effStartSec, displayTimezone);
    const endYear = epochYearInTimezone(effEndSec, displayTimezone);
    const yearSpan = startYear === endYear ? `${startYear}` : `${startYear}-${endYear}`;
    return {
      label: `${yearSpan}: Native ${slc.resolution}`,
      resolution: slc.resolution,
      startSec: slc.startSec,
      endSec: slc.endSec,
      startDisplay: formatUtcInTimeZone(slc.startSec * 1000, displayTimezone, { includeSeconds: false }),
      endDisplay: formatUtcInTimeZone(slc.endSec * 1000, displayTimezone, { includeSeconds: false }),
      startUtc: formatUtcInTimeZone(slc.startSec * 1000, 'UTC', { includeSeconds: false }),
      endUtc: formatUtcInTimeZone(slc.endSec * 1000, 'UTC', { includeSeconds: false }),
    };
  });
}

export function isMixedResolutionCoverage(coverage: ChartCoverageResponse | null): boolean {
  if (!coverage) return false;
  const resolutions = new Set<Timeframe>();
  for (const tf of coverage.timeframes) {
    for (const sp of tf.spans ?? []) {
      if (sp.status === 'available' && sp.native_resolution) {
        resolutions.add(sp.native_resolution);
      }
    }
    if ((tf.spans ?? []).length === 0 && tf.status === 'unavailable') {
      return true;
    }
    if ((tf.unavailable_ranges ?? []).length > 0) {
      return true;
    }
  }
  return resolutions.size > 1;
}

export function isoDateToDdMmYyyy(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function epochSecToDdMmYyyy(epochSec: number, displayTimezone: string): string {
  const formatted = formatUtcInTimeZone(epochSec * 1000, displayTimezone, {
    includeSeconds: false,
    includeZone: false,
  });
  const datePart = formatted.split(' ')[0];
  return datePart ? isoDateToDdMmYyyy(datePart) : '';
}

export function computeCenteredJumpWindow(
  centerSec: number,
  timeframe: Timeframe,
): { fromSec: number; toSec: number; centerSec: number } {
  const barSec = TIMEFRAME_DURATION_SECONDS[timeframe];
  // Cap half-width so total bars inside [fromSec, toSec] stay safely under backend limit=2000
  const halfBars = timeframe === '1m' ? 850 : 380;
  const halfSpanSec = Math.max(12 * 3600, halfBars * barSec);
  return {
    fromSec: Math.max(0, centerSec - halfSpanSec),
    toSec: centerSec + halfSpanSec,
    centerSec,
  };
}

export interface NativeSpanSlice {
  startSec: number;
  endSec: number;
  resolution: Timeframe;
}

function parseIsoSec(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/**
 * Partition `[windowFromSec, windowToSec]` into contiguous non-overlapping segments choosing
 * the finest stored native resolution from `/coverage` for every instant inside that window.
 */
export function getFinestCoverageSlicesInWindow(
  coverage: ChartCoverageResponse,
  windowFromSec: number,
  windowToSec: number,
): NativeSpanSlice[] {
  if (windowToSec <= windowFromSec) {
    return [];
  }

  const rawAvailable: Array<NativeSpanSlice & { rank: number }> = [];
  for (const tfSummary of coverage.timeframes) {
    for (const span of tfSummary.spans ?? ([] as CoverageSpan[])) {
      if (span.status !== 'available' || !span.native_resolution) {
        continue;
      }
      const sStart = parseIsoSec(span.start_utc);
      const sEnd = parseIsoSec(span.end_utc);
      const clipStart = Math.max(windowFromSec, sStart);
      const clipEnd = Math.min(windowToSec, sEnd);
      if (clipEnd <= clipStart) {
        continue;
      }
      rawAvailable.push({
        startSec: clipStart,
        endSec: clipEnd,
        resolution: span.native_resolution,
        rank: RESOLUTION_RANK[span.native_resolution],
      });
    }
  }

  // Fallback for sparse coverage responses that omit detailed spans (e.g. unit test mocks)
  if (rawAvailable.length === 0) {
    for (const tfSummary of coverage.timeframes) {
      if (
        tfSummary.status !== 'unavailable' &&
        tfSummary.available_from_utc &&
        tfSummary.available_to_utc
      ) {
        const res = tfSummary.finest_native_resolutions?.[0] ?? tfSummary.timeframe;
        const clipStart = Math.max(windowFromSec, parseIsoSec(tfSummary.available_from_utc));
        const clipEnd = Math.min(windowToSec, parseIsoSec(tfSummary.available_to_utc));
        if (clipEnd > clipStart) {
          rawAvailable.push({
            startSec: clipStart,
            endSec: clipEnd,
            resolution: res,
            rank: RESOLUTION_RANK[res],
          });
        }
      }
      for (const gap of tfSummary.unavailable_ranges ?? []) {
        if (!gap.finest_available_resolution) continue;
        const clipStart = Math.max(windowFromSec, parseIsoSec(gap.start_utc));
        const clipEnd = Math.min(windowToSec, parseIsoSec(gap.end_utc));
        if (clipEnd > clipStart) {
          rawAvailable.push({
            startSec: clipStart,
            endSec: clipEnd,
            resolution: gap.finest_available_resolution,
            rank: RESOLUTION_RANK[gap.finest_available_resolution],
          });
        }
      }
    }
  }

  if (rawAvailable.length === 0) {
    return [];
  }

  const pointsSet = new Set<number>([windowFromSec, windowToSec]);
  for (const item of rawAvailable) {
    pointsSet.add(item.startSec);
    pointsSet.add(item.endSec);
  }
  const points = Array.from(pointsSet).sort((a, b) => a - b);

  const result: NativeSpanSlice[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const segStart = points[i];
    const segEnd = points[i + 1];
    if (segStart === undefined || segEnd === undefined || segEnd <= segStart) {
      continue;
    }
    const mid = (segStart + segEnd) / 2;
    let best: (NativeSpanSlice & { rank: number }) | null = null;
    for (const item of rawAvailable) {
      if (item.startSec <= mid && mid <= item.endSec) {
        if (!best || item.rank < best.rank) {
          best = item;
        }
      }
    }
    if (!best) continue;

    const prev = result[result.length - 1];
    if (prev && prev.resolution === best.resolution && segStart <= prev.endSec) {
      prev.endSec = Math.max(prev.endSec, segEnd);
    } else {
      result.push({
        startSec: segStart,
        endSec: segEnd,
        resolution: best.resolution,
      });
    }
  }
  return result;
}

export function getFinestResolutionInWindow(
  coverage: ChartCoverageResponse,
  windowFromSec: number,
  windowToSec: number,
): { finestResolution: Timeframe | null; slices: NativeSpanSlice[] } {
  const slices = getFinestCoverageSlicesInWindow(coverage, windowFromSec, windowToSec);
  let finestResolution: Timeframe | null = null;
  for (const slc of slices) {
    if (
      finestResolution === null ||
      RESOLUTION_RANK[slc.resolution] < RESOLUTION_RANK[finestResolution]
    ) {
      finestResolution = slc.resolution;
    }
  }
  return { finestResolution, slices };
}

export function getTimeframeStatusInWindow(
  coverage: ChartCoverageResponse,
  timeframe: Timeframe,
  windowFromSec: number | null,
  windowToSec: number | null,
): 'available' | 'partial' | 'unavailable' {
  const tfCov = coverage.timeframes.find((t) => t.timeframe === timeframe);
  if (!tfCov) return 'unavailable';
  if (windowFromSec === null || windowToSec === null || windowToSec <= windowFromSec) {
    return tfCov.status;
  }

  const spans = tfCov.spans ?? [];
  if (spans.length === 0) {
    return tfCov.status;
  }

  let hasAvailInWindow = false;
  let hasUnavailInWindow = false;
  for (const sp of spans) {
    const sStart = parseIsoSec(sp.start_utc);
    const sEnd = parseIsoSec(sp.end_utc);
    if (sEnd <= windowFromSec || sStart >= windowToSec) {
      continue;
    }
    if (sp.status === 'available') {
      hasAvailInWindow = true;
    } else if (sp.status === 'unavailable') {
      hasUnavailInWindow = true;
    }
  }

  if (!hasAvailInWindow && hasUnavailInWindow) {
    return 'unavailable';
  }
  if (hasUnavailInWindow) {
    return 'partial';
  }
  if (!hasAvailInWindow) {
    const unavailHit = (tfCov.unavailable_ranges ?? []).some((u) => {
      const uStart = parseIsoSec(u.start_utc);
      const uEnd = parseIsoSec(u.end_utc);
      return uEnd > windowFromSec && uStart < windowToSec;
    });
    if (unavailHit) return 'unavailable';
    if (tfCov.status === 'unavailable') return 'unavailable';
  }
  return 'available';
}

export interface CoverageEraChip {
  label: string;
  resolution: Timeframe;
  startSec: number;
  endSec: number;
  tooltip: string;
}

function epochYearInTimezone(epochSec: number, displayTimezone: string): number {
  const formatted = formatUtcInTimeZone(epochSec * 1000, displayTimezone, {
    includeSeconds: false,
    includeZone: false,
  });
  const year = Number(formatted.slice(0, 4));
  return Number.isFinite(year) ? year : new Date(epochSec * 1000).getUTCFullYear();
}

/**
 * Build compact coverage era pills (e.g. `2016-2020: 1m`, `2021: 1H`, `2021-2026: 15m`, `2026: 5m`)
 * dynamically from `/coverage` spans without hardcoded symbol logic.
 */
export function buildCoverageEraChips(
  coverage: ChartCoverageResponse | null,
  displayTimezone: string,
): CoverageEraChip[] {
  if (!coverage) return [];

  let minSec = Infinity;
  let maxSec = -Infinity;
  for (const tfSummary of coverage.timeframes) {
    for (const sp of tfSummary.spans ?? []) {
      const s = parseIsoSec(sp.start_utc);
      const e = parseIsoSec(sp.end_utc);
      if (s < minSec) minSec = s;
      if (e > maxSec) maxSec = e;
    }
  }
  if (!Number.isFinite(minSec) || !Number.isFinite(maxSec) || maxSec <= minSec) {
    return [];
  }

  const slices = getFinestCoverageSlicesInWindow(coverage, minSec, maxSec);
  if (slices.length === 0) return [];

  // Collapse short (< 5-day) holiday seams between adjacent identical-resolution slices
  const collapsed: NativeSpanSlice[] = [];
  const FIVE_DAYS_SEC = 5 * 86_400;
  for (const slc of slices) {
    const prev = collapsed[collapsed.length - 1];
    if (
      prev &&
      prev.resolution === slc.resolution &&
      slc.startSec - prev.endSec <= FIVE_DAYS_SEC
    ) {
      prev.endSec = Math.max(prev.endSec, slc.endSec);
    } else {
      collapsed.push({ ...slc });
    }
  }

  return collapsed.map((slc) => {
    const durationSec = slc.endSec - slc.startSec;
    // Ignore < 24h session boundary spillover across New Year's on multi-week slices
    const ONE_DAY_SEC = 86_400;
    const effStartSec = durationSec >= 7 * ONE_DAY_SEC ? slc.startSec + ONE_DAY_SEC : slc.startSec;
    const effEndSec =
      durationSec >= 7 * ONE_DAY_SEC
        ? slc.endSec - ONE_DAY_SEC
        : Math.max(slc.startSec, slc.endSec - 1);
    const startYear = epochYearInTimezone(effStartSec, displayTimezone);
    const endYear = epochYearInTimezone(effEndSec, displayTimezone);
    const yearSpan = startYear === endYear ? `${startYear}` : `${startYear}-${endYear}`;
    const startLabel = formatUtcInTimeZone(slc.startSec * 1000, displayTimezone, {
      includeSeconds: false,
    });
    const endLabel = formatUtcInTimeZone(slc.endSec * 1000, displayTimezone, {
      includeSeconds: false,
    });
    return {
      label: `${yearSpan}: ${slc.resolution}`,
      resolution: slc.resolution,
      startSec: slc.startSec,
      endSec: slc.endSec,
      tooltip: `Finest native resolution ${slc.resolution} from ${startLabel} to ${endLabel}`,
    };
  });
}

function formatWindowRangeLabel(fromSec: number, toSec: number, displayTimezone: string): string {
  const fromStr = formatUtcInTimeZone(fromSec * 1000, displayTimezone, { includeSeconds: false });
  const toStr = formatUtcInTimeZone(toSec * 1000, displayTimezone, { includeSeconds: false });
  return `${fromStr} to ${toStr}`;
}

export function buildVisibleRangeHonestyNotice(params: {
  timeframe: Timeframe;
  bars: ChartBar[];
  coverage: ChartCoverageResponse | null;
  anchor: DailyCandleAnchor;
  displayTimezone: string;
  visibleRangeSec: { from: number; to: number } | null;
}): RangeHonestyNotice | null {
  const { timeframe, bars, coverage, anchor, displayTimezone, visibleRangeSec } = params;

  const firstBarTime = bars[0]?.time;
  const lastBarTime = bars[bars.length - 1]?.time;
  const effFrom = visibleRangeSec?.from ?? firstBarTime;
  const effTo = visibleRangeSec?.to ?? lastBarTime;

  if (coverage && effFrom !== undefined && effTo !== undefined && effTo > effFrom) {
    const viewStatus = getTimeframeStatusInWindow(coverage, timeframe, effFrom, effTo);
    if (viewStatus === 'unavailable' || (bars.length === 0 && viewStatus !== 'available')) {
      const { finestResolution, slices } = getFinestResolutionInWindow(coverage, effFrom, effTo);
      const visibleLabel = formatWindowRangeLabel(effFrom, effTo, displayTimezone);

      if (slices.length > 0 && finestResolution !== null) {
        const uniqueRes = Array.from(new Set(slices.map((s) => s.resolution)));
        const breakdown =
          slices.length > 1
            ? ` Sub-ranges: ${slices
                .map(
                  (s) =>
                    `${formatWindowRangeLabel(s.startSec, s.endSec, displayTimezone)} (${s.resolution})`,
                )
                .join('; ')}.`
            : '';
        const resText =
          uniqueRes.length > 1 ? uniqueRes.join(' / ') : finestResolution;
        return {
          severity: 'warn',
          title: `${timeframe} candles are unavailable in ${visibleLabel}`,
          detail: `Finest stored native resolution in this visible range is ${resText} (${timeframe} is never fabricated).${breakdown}`,
          suggestedTimeframe: finestResolution !== timeframe ? finestResolution : undefined,
        };
      }

      // Requested date lies completely outside stored symbol history
      return {
        severity: 'warn',
        title: `No stored market data in ${visibleLabel}`,
        detail: `${coverage.symbol} has no imported bars inside this date range.`,
      };
    }

    if (viewStatus === 'partial') {
      const { finestResolution, slices } = getFinestResolutionInWindow(coverage, effFrom, effTo);
      const tfCov = coverage.timeframes.find((t) => t.timeframe === timeframe);
      const nearbyGap = (tfCov?.unavailable_ranges ?? []).find((gap) => {
        const gStart = parseIsoSec(gap.start_utc);
        const gEnd = parseIsoSec(gap.end_utc);
        return gEnd >= effFrom && gStart <= effTo + 3600;
      });
      const visibleLabel = formatWindowRangeLabel(effFrom, effTo, displayTimezone);
      const subParts = slices
        .map(
          (s) =>
            `${formatWindowRangeLabel(s.startSec, s.endSec, displayTimezone)}: ${s.resolution}`,
        )
        .join('; ');
      const sliceFallback =
        finestResolution &&
        RESOLUTION_RANK[finestResolution] > RESOLUTION_RANK[timeframe]
          ? finestResolution
          : slices.find((s) => RESOLUTION_RANK[s.resolution] > RESOLUTION_RANK[timeframe])?.resolution;
      const fallback = sliceFallback ?? nearbyGap?.finest_available_resolution ?? undefined;
      const detail = subParts
        ? `Part of this visible window only has coarser native data (${subParts}). Missing sub-ranges are not fabricated.`
        : (nearbyGap?.reason ??
          `Some sub-ranges inside this visible window only have coarser native data (${fallback ?? 'coarser'}).`);
      return {
        severity: 'warn',
        title: `${timeframe} is partial in ${visibleLabel}`,
        detail,
        suggestedTimeframe: fallback && fallback !== timeframe ? fallback : undefined,
      };
    }
  }

  // Fallback check if coverage isn't loaded yet when bars contain anchor_mismatch
  const hasMismatch = bars.some((b) => b.anchorMismatch);
  if (hasMismatch) {
    return {
      severity: 'info',
      title: `Source bars cannot align cleanly to ${anchor.tz} ${anchor.time}`,
      detail:
        'Some candles in this window were built solely from coarse UTC-aligned native bars and are flagged anchor_mismatch.',
    };
  }

  const tfGlobalIndex = ALL_TIMEFRAMES.indexOf(timeframe);
  if (coverage && bars.length === 0 && tfGlobalIndex >= 0) {
    const tfCov = coverage.timeframes.find((t) => t.timeframe === timeframe);
    const firstGap = tfCov?.unavailable_ranges?.[0];
    if (firstGap) {
      return {
        severity: 'warn',
        title: `${timeframe} candles are unavailable in parts of history`,
        detail: firstGap.reason,
        suggestedTimeframe: firstGap.finest_available_resolution ?? undefined,
      };
    }
  }

  return null;
}
