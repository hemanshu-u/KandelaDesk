import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_TIMEZONE,
  formatDualTimestamp,
  formatUtcInTimeZone,
  getTimeZoneDisplayLabel,
  isValidIanaTimeZone,
} from '../utils/timezone';

describe('Display Timezone Utilities', () => {
  it('defaults to Asia/Kolkata labeled as IST UTC+05:30', () => {
    expect(DEFAULT_DISPLAY_TIMEZONE).toBe('Asia/Kolkata');
    expect(getTimeZoneDisplayLabel('Asia/Kolkata')).toBe('IST UTC+05:30');
    expect(getTimeZoneDisplayLabel('UTC')).toBe('UTC UTC+00:00');
  });

  it('converts UTC timestamps to IST (+05:30), UTC, and DST-aware New York', () => {
    expect(formatUtcInTimeZone('2024-01-15T00:00:00Z', 'Asia/Kolkata')).toBe(
      '2024-01-15 05:30:00 IST',
    );
    expect(formatUtcInTimeZone('2024-01-15T00:00:00Z', 'UTC')).toBe(
      '2024-01-15 00:00:00 UTC',
    );

    // Winter EST (-5) vs Summer EDT (-4)
    const winter = formatUtcInTimeZone('2024-01-15T15:00:00Z', 'America/New_York');
    const summer = formatUtcInTimeZone('2024-07-15T15:00:00Z', 'America/New_York');
    expect(winter.startsWith('2024-01-15 10:00:00')).toBe(true);
    expect(summer.startsWith('2024-07-15 11:00:00')).toBe(true);

    const dual = formatDualTimestamp('2020-05-01T12:30:00Z', 'Asia/Kolkata');
    expect(dual.display).toBe('2020-05-01 18:00:00 IST');
    expect(dual.utc).toBe('2020-05-01 12:30:00 UTC');
  });

  it('accepts valid IANA zones and rejects raw fixed offsets or unknown names', () => {
    expect(isValidIanaTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidIanaTimeZone('America/New_York')).toBe(true);
    expect(isValidIanaTimeZone('UTC')).toBe(true);
    expect(isValidIanaTimeZone('+05:30')).toBe(false);
    expect(isValidIanaTimeZone('UTC+05:30')).toBe(false);
    expect(isValidIanaTimeZone('Mars/Olympus_Mons')).toBe(false);
  });
});
