import { TickMarkType } from 'lightweight-charts';
import { describe, expect, it, vi } from 'vitest';
import { HistoricalCandleFeed } from '../chart/historicalFeed';
import { formatChartTick, formatCrosshairTime } from '../utils/chartTime';

describe('chartTime formatting and HistoricalCandleFeed LRU/dedup', () => {
  it('formats chart axis ticks and crosshair labels DST-aware from UTC epoch seconds', () => {
    // 2024-01-05 13:30:00 UTC (US Winter EST = UTC-5 -> 08:30 EST; IST = 19:00 IST)
    const winterEpoch = Date.UTC(2024, 0, 5, 13, 30, 0) / 1000;
    expect(formatChartTick(winterEpoch, TickMarkType.Time, 'Asia/Kolkata')).toBe('19:00');
    expect(formatChartTick(winterEpoch, TickMarkType.Time, 'UTC')).toBe('13:30');
    expect(formatChartTick(winterEpoch, TickMarkType.Time, 'America/New_York')).toBe('08:30');
    expect(formatCrosshairTime(winterEpoch, 'Asia/Kolkata')).toBe('2024-01-05 19:00 IST');
    expect(formatCrosshairTime(winterEpoch, 'America/New_York')).toBe('2024-01-05 08:30 EST');

    // 2024-07-05 12:30:00 UTC (US Summer EDT = UTC-4 -> 08:30 EDT; IST = 18:00 IST)
    const summerEpoch = Date.UTC(2024, 6, 5, 12, 30, 0) / 1000;
    expect(formatChartTick(summerEpoch, TickMarkType.Time, 'Asia/Kolkata')).toBe('18:00');
    expect(formatChartTick(summerEpoch, TickMarkType.Time, 'America/New_York')).toBe('08:30');
    expect(formatCrosshairTime(summerEpoch, 'America/New_York')).toBe('2024-07-05 08:30 EDT');
    expect(formatChartTick(summerEpoch, TickMarkType.DayOfMonth, 'UTC')).toBe('05 Jul');
    expect(formatChartTick(summerEpoch, TickMarkType.Year, 'UTC')).toBe('2024');
  });

  it('caches pages in LRU memory and deduplicates concurrent identical requests', async () => {
    const getChartCandles = vi.fn().mockImplementation(async () => ({
      symbol: 'XAUUSD',
      timeframe: '1H',
      anchor: { tz: 'America/New_York', time: '17:00' },
      data_version: 1,
      count: 1,
      has_more_left: true,
      time: [1704461400],
      open: [2040.0],
      high: [2045.0],
      low: [2038.0],
      close: [2042.5],
      volume: [120],
      spread: [18],
      spread_max: [20],
      partial: [false],
      anchor_mismatch: [false],
      native_resolution: ['1m'],
      native_resolution_by_range: [],
      unavailable_ranges: [],
    }));

    const feed = new HistoricalCandleFeed({
      apiClient: { getChartCandles },
      symbol: 'XAUUSD',
      timeframe: '1H',
      anchor: { tz: 'America/New_York', time: '17:00' },
      dataVersion: 1,
      sharedCache: HistoricalCandleFeed.createSharedCache(2),
    });

    // Concurrent calls for the same page share one in-flight request
    const [p1, p2] = await Promise.all([
      feed.loadHistory({ limit: 2000 }),
      feed.loadHistory({ limit: 2000 }),
    ]);
    expect(getChartCandles).toHaveBeenCalledTimes(1);
    expect(p1.bars[0]?.nativeResolution).toBe('1m');
    expect(p2.bars.length).toBe(1);

    // Subsequent call hits LRU cache
    await feed.loadHistory({ limit: 2000 });
    expect(getChartCandles).toHaveBeenCalledTimes(1);

    // Evict key with two extra distinct pages (maxEntries=2)
    await feed.loadHistory({ beforeEpochSec: 1704461400, limit: 2000 });
    await feed.loadHistory({ beforeEpochSec: 1704457800, limit: 2000 });
    expect(getChartCandles).toHaveBeenCalledTimes(3);

    // Original initial page was evicted so fetching again makes call #4
    await feed.loadHistory({ limit: 2000 });
    expect(getChartCandles).toHaveBeenCalledTimes(4);
  });
});
