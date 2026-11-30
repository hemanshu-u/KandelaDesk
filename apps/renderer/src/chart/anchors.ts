import type { DailyCandleAnchor } from '@trading-astra/shared-types';

export interface AnchorPresetOption {
  name: string;
  anchor: DailyCandleAnchor;
}

export const ANCHOR_PRESETS: readonly AnchorPresetOption[] = [
  { name: 'NY 17:00', anchor: { tz: 'America/New_York', time: '17:00' } },
  { name: 'UTC 00:00', anchor: { tz: 'UTC', time: '00:00' } },
  { name: 'IST 00:00', anchor: { tz: 'Asia/Kolkata', time: '00:00' } },
];

export function formatAnchorLabel(anchor: DailyCandleAnchor): string {
  const matched = ANCHOR_PRESETS.find(
    (p) => p.anchor.tz === anchor.tz && p.anchor.time === anchor.time,
  );
  return matched ? matched.name : `${anchor.tz} ${anchor.time}`;
}
