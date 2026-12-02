import { formatUtcInTimeZone, getShortZoneCode, isValidIanaTimeZone } from '../utils/timezone';

export interface ParsedDisplayDateTime {
  ok: true;
  isoUtc: string;
}

export interface InvalidDisplayDateTime {
  ok: false;
  error: string;
}

export type ParseDisplayDateTimeResult = ParsedDisplayDateTime | InvalidDisplayDateTime;

const zonedPartsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedPartsFormatter(tz: string): Intl.DateTimeFormat {
  let formatter = zonedPartsFormatterCache.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    zonedPartsFormatterCache.set(tz, formatter);
  }
  return formatter;
}

function getZonedDateParts(
  epochMs: number,
  tz: string,
): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = getZonedPartsFormatter(tz).formatToParts(new Date(epochMs));

  const byType: Record<string, string> = {};
  for (const part of parts) {
    byType[part.type] = part.value;
  }
  const rawHour = Number(byType.hour ?? '0');
  return {
    year: Number(byType.year ?? '1970'),
    month: Number(byType.month ?? '1'),
    day: Number(byType.day ?? '1'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(byType.minute ?? '0'),
  };
}

/**
 * Format an ISO UTC timestamp as `YYYY-MM-DD HH:MM <ZONE>` (e.g. `2024-06-03 18:15 IST`).
 */
export function formatReplayClockDisplay(isoUtc: string | null | undefined, tz: string): string {
  if (!isoUtc) return '—';
  return formatUtcInTimeZone(isoUtc, tz, { includeSeconds: false, includeZone: true });
}

/**
 * Format an ISO UTC timestamp as `DD-MM-YYYY HH:MM` in `tz` for the replay start/jump box.
 */
export function utcIsoToDisplayDateTimeInput(
  isoUtc: string | null | undefined,
  tz: string,
): string {
  if (!isoUtc) return '';
  const ms = Date.parse(isoUtc);
  if (!Number.isFinite(ms)) return '';
  const safeTz = isValidIanaTimeZone(tz) ? tz : 'UTC';
  const p = getZonedDateParts(ms, safeTz);
  const dd = String(p.day).padStart(2, '0');
  const mm = String(p.month).padStart(2, '0');
  const yyyy = String(p.year).padStart(4, '0');
  const hh = String(p.hour).padStart(2, '0');
  const min = String(p.minute).padStart(2, '0');
  return `${dd}-${mm}-${yyyy} ${hh}:${min}`;
}

/**
 * Parse `DD-MM-YYYY` or `DD-MM-YYYY HH:MM` interpreted in `displayTimezone` into ISO UTC (`Z`).
 */
export function parseDisplayDateTimeToUtcIso(
  rawInput: string,
  displayTimezone: string,
): ParseDisplayDateTimeResult {
  const trimmed = rawInput.trim();
  const match = /^(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}):(\d{2}))?$/.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error: 'Enter date & time as DD-MM-YYYY HH:MM (e.g. 03-06-2024 14:30).',
    };
  }

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return { ok: false, error: 'Calendar date or time out of valid range.' };
  }

  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false, error: `Invalid calendar date: ${trimmed}.` };
  }

  const safeTz = isValidIanaTimeZone(displayTimezone) ? displayTimezone : 'UTC';
  if (safeTz === 'UTC' || safeTz === 'Etc/UTC') {
    return { ok: true, isoUtc: probe.toISOString().replace('.000Z', 'Z') };
  }

  const targetLocalAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guessUtcMs = targetLocalAsUtcMs;
  for (let i = 0; i < 3; i += 1) {
    const rendered = getZonedDateParts(guessUtcMs, safeTz);
    const renderedAsUtcMs = Date.UTC(
      rendered.year,
      rendered.month - 1,
      rendered.day,
      rendered.hour,
      rendered.minute,
      0,
    );
    const delta = targetLocalAsUtcMs - renderedAsUtcMs;
    if (delta === 0) break;
    guessUtcMs += delta;
  }

  return {
    ok: true,
    isoUtc: new Date(guessUtcMs).toISOString().replace('.000Z', 'Z'),
  };
}

export function getDisplayZoneShortLabel(tz: string, isoUtc?: string | null): string {
  const dt = isoUtc ? new Date(isoUtc) : new Date();
  const safeTz = isValidIanaTimeZone(tz) ? tz : 'UTC';
  return getShortZoneCode(safeTz, Number.isNaN(dt.getTime()) ? new Date() : dt);
}

/**
 * Format an epoch-seconds timestamp as `Day D Mon 'YY HH:MM` in display timezone
 * for the replay scissors cut-line time-axis pill.
 */
export function formatAxisPickLabel(epochSec: number, tz: string): string {
  if (!Number.isFinite(epochSec)) return '—';
  const safeTz = isValidIanaTimeZone(tz) ? tz : 'UTC';
  const d = new Date(epochSec * 1000);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);

  const byType: Record<string, string> = {};
  for (const part of parts) {
    byType[part.type] = part.value;
  }
  const rawHour = byType.hour ?? '00';
  const hour = rawHour === '24' ? '00' : rawHour;
  const minute = byType.minute ?? '00';
  return `${byType.weekday ?? ''} ${byType.day ?? ''} ${byType.month ?? ''} '${byType.year ?? ''} ${hour}:${minute}`.trim();
}
