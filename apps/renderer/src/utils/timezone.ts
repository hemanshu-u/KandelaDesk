/**
 * Display timezone helpers.
 * All internal timestamps remain UTC; formatting occurs strictly at display time.
 */

export const DEFAULT_DISPLAY_TIMEZONE = 'Asia/Kolkata';

export const COMMON_IANA_TIMEZONES: readonly string[] = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Australia/Sydney',
  'Pacific/Auckland',
];

export function listAvailableTimeZones(): string[] {
  const intlWithSupported = Intl as typeof Intl & {
    supportedValuesOf?: (key: string) => string[];
  };
  const supported =
    typeof intlWithSupported.supportedValuesOf === 'function'
      ? intlWithSupported.supportedValuesOf('timeZone')
      : [];
  const merged = new Set<string>([...COMMON_IANA_TIMEZONES, ...supported]);
  return Array.from(merged);
}

const tzValidityCache = new Map<string, boolean>();
const offsetFormatterCache = new Map<string, Intl.DateTimeFormat>();
const shortZoneFormatterCache = new Map<string, Intl.DateTimeFormat>();
const utcPartsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getUtcPartsFormatter(tz: string): Intl.DateTimeFormat {
  let formatter = utcPartsFormatterCache.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    utcPartsFormatterCache.set(tz, formatter);
  }
  return formatter;
}

export function isValidIanaTimeZone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  const cached = tzValidityCache.get(trimmed);
  if (cached !== undefined) return cached;
  // Reject bare numeric offsets such as "+05:30" or "UTC+05:30" unless supported as canonical Etc/ or IANA name
  if (/^[+-]\d{2}:?\d{2}$/.test(trimmed) || /^UTC[+-]/i.test(trimmed)) {
    tzValidityCache.set(trimmed, false);
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    tzValidityCache.set(trimmed, true);
    return true;
  } catch {
    tzValidityCache.set(trimmed, false);
    return false;
  }
}

export function getUtcOffsetLabel(tz: string, atDate: Date = new Date()): string {
  if (tz === 'UTC' || tz === 'Etc/UTC') {
    return 'UTC+00:00';
  }
  if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') {
    return 'UTC+05:30';
  }
  try {
    let formatter = offsetFormatterCache.get(tz);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        timeZoneName: 'longOffset',
      });
      offsetFormatterCache.set(tz, formatter);
    }
    const parts = formatter.formatToParts(atDate);
    const zonePart = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    if (zonePart === 'GMT' || zonePart === 'UTC') {
      return 'UTC+00:00';
    }
    if (zonePart.startsWith('GMT')) {
      return `UTC${zonePart.slice(3)}`;
    }
    return zonePart;
  } catch {
    return 'UTC+00:00';
  }
}

export function getShortZoneCode(tz: string, atDate: Date = new Date()): string {
  if (tz === 'UTC' || tz === 'Etc/UTC') return 'UTC';
  if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'IST';
  try {
    let formatter = shortZoneFormatterCache.get(tz);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        timeZoneName: 'short',
      });
      shortZoneFormatterCache.set(tz, formatter);
    }
    const parts = formatter.formatToParts(atDate);
    const shortVal = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (shortVal && !shortVal.startsWith('GMT')) {
      return shortVal;
    }
    return tz.split('/').pop() ?? tz;
  } catch {
    return tz;
  }
}

export function getTimeZoneDisplayLabel(tz: string, atDate: Date = new Date()): string {
  if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') {
    return 'IST UTC+05:30';
  }
  if (tz === 'UTC' || tz === 'Etc/UTC') {
    return 'UTC UTC+00:00';
  }
  const shortCode = getShortZoneCode(tz, atDate);
  const offset = getUtcOffsetLabel(tz, atDate);
  return `${tz} (${shortCode} ${offset})`;
}

export function formatUtcInTimeZone(
  value: string | number | Date | null | undefined,
  tz: string,
  options?: { includeSeconds?: boolean; includeZone?: boolean },
): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  const includeSeconds = options?.includeSeconds ?? true;
  const includeZone = options?.includeZone ?? true;
  const safeTz = isValidIanaTimeZone(tz) ? tz : 'UTC';

  const parts = getUtcPartsFormatter(safeTz).formatToParts(date);

  const byType: Record<string, string> = {};
  for (const part of parts) {
    byType[part.type] = part.value;
  }

  const hh = byType.hour === '24' ? '00' : (byType.hour ?? '00');
  const timePart = includeSeconds
    ? `${hh}:${byType.minute ?? '00'}:${byType.second ?? '00'}`
    : `${hh}:${byType.minute ?? '00'}`;
  const base = `${byType.year ?? '0000'}-${byType.month ?? '00'}-${byType.day ?? '00'} ${timePart}`;
  if (!includeZone) {
    return base;
  }
  return `${base} ${getShortZoneCode(safeTz, date)}`;
}

export function formatDualTimestamp(
  value: string | number | Date | null | undefined,
  displayTz: string,
): { display: string; utc: string } {
  return {
    display: formatUtcInTimeZone(value, displayTz),
    utc: formatUtcInTimeZone(value, 'UTC'),
  };
}
