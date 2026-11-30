/**
 * DST-aware Lightweight Charts horizontal time axis and crosshair label formatting.
 * Inputs remain UTC epoch seconds; display timezone is applied strictly for rendering.
 */

import { TickMarkType, type Time } from 'lightweight-charts';
import { getShortZoneCode, isValidIanaTimeZone } from './timezone';

function safeZone(tz: string): string {
  return isValidIanaTimeZone(tz) ? tz : 'UTC';
}

export function extractUtcEpochSeconds(time: Time | number): number | null {
  if (typeof time === 'number' && Number.isFinite(time)) {
    return time;
  }
  if (typeof time === 'string') {
    const ms = Date.parse(time);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  if (typeof time === 'object' && time !== null && 'year' in time && 'month' in time && 'day' in time) {
    const ms = Date.UTC(time.year, time.month - 1, time.day);
    return Math.floor(ms / 1000);
  }
  return null;
}

function getDateParts(epochSec: number, tz: string): Record<string, string> {
  const date = new Date(epochSec * 1000);
  const zone = safeZone(tz);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const out: Record<string, string> = {};
  for (const part of parts) {
    out[part.type] = part.value;
  }
  if (out.hour === '24') {
    out.hour = '00';
  }
  return out;
}

export function formatChartTick(
  time: Time | number,
  tickMarkType: TickMarkType,
  displayTimezone: string,
): string {
  const epochSec = extractUtcEpochSeconds(time);
  if (epochSec === null) {
    return '';
  }
  const p = getDateParts(epochSec, displayTimezone);
  const year = p.year ?? '0000';
  const month = p.month ?? '';
  const day = p.day ?? '00';
  const hh = p.hour ?? '00';
  const mm = p.minute ?? '00';
  const ss = p.second ?? '00';

  switch (tickMarkType) {
    case TickMarkType.Year:
      return year;
    case TickMarkType.Month:
      return `${month} '${year.slice(-2)}`;
    case TickMarkType.DayOfMonth:
      return `${day} ${month}`;
    case TickMarkType.TimeWithSeconds:
      return `${hh}:${mm}:${ss}`;
    case TickMarkType.Time:
    default:
      return `${hh}:${mm}`;
  }
}

export function formatCrosshairTime(time: Time | number, displayTimezone: string): string {
  const epochSec = extractUtcEpochSeconds(time);
  if (epochSec === null) {
    return '';
  }
  const date = new Date(epochSec * 1000);
  const zone = safeZone(displayTimezone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const byType: Record<string, string> = {};
  for (const part of parts) {
    byType[part.type] = part.value;
  }
  const hh = byType.hour === '24' ? '00' : (byType.hour ?? '00');
  const code = getShortZoneCode(zone, date);
  return `${byType.year ?? '0000'}-${byType.month ?? '00'}-${byType.day ?? '00'} ${hh}:${byType.minute ?? '00'} ${code}`;
}
