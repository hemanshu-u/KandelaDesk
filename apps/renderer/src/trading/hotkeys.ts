export type TradingHotkeyAction =
  | 'buy'
  | 'sell'
  | 'focus_lot'
  | 'toggle_panel'
  | 'toggle_dock'
  | 'close_selected'
  | 'close_all';

export interface TradingHotkeyMeta {
  action: TradingHotkeyAction;
  label: string;
  description: string;
}

export const TRADING_HOTKEY_DESCRIPTIONS: readonly TradingHotkeyMeta[] = [
  {
    action: 'buy',
    label: 'Buy Market / Ticket',
    description: 'Place or confirm a Buy order using current ticket lot & SL/TP.',
  },
  {
    action: 'sell',
    label: 'Sell Market / Ticket',
    description: 'Place or confirm a Sell order using current ticket lot & SL/TP.',
  },
  {
    action: 'focus_lot',
    label: 'Focus Lot Field',
    description: 'Open Trade Panel (if closed) and focus the volume/lot input.',
  },
  {
    action: 'toggle_panel',
    label: 'Toggle Trade Panel',
    description: 'Expand or collapse the right-side trading panel.',
  },
  {
    action: 'toggle_dock',
    label: 'Toggle Bottom Dock',
    description: 'Show or hide the Positions/Orders/History/Account dock.',
  },
  {
    action: 'close_selected',
    label: 'Close Selected Position',
    description: 'Close the currently selected open position (or top open position).',
  },
  {
    action: 'close_all',
    label: 'Close All Positions',
    description: 'Prompt for confirmation to flatten all open positions.',
  },
];

export const DEFAULT_TRADING_HOTKEYS: Record<TradingHotkeyAction, string> = {
  buy: 'Shift+B',
  sell: 'Shift+S',
  focus_lot: 'Shift+L',
  toggle_panel: 'Shift+T',
  toggle_dock: 'Shift+D',
  close_selected: 'Shift+X',
  close_all: 'Ctrl+Shift+X',
};

export const RESERVED_REPLAY_HOTKEYS: ReadonlyArray<{ combo: string; label: string }> = [
  { combo: 'Space', label: 'Replay Play / Pause' },
  { combo: 'ArrowLeft', label: 'Replay Step Back 1 Bar' },
  { combo: 'ArrowRight', label: 'Replay Step Forward 1 Bar' },
  { combo: 'Shift+ArrowRight', label: 'Replay Jump to Next Day' },
  { combo: 'ArrowUp', label: 'Replay Increase Speed' },
  { combo: 'ArrowDown', label: 'Replay Decrease Speed' },
  { combo: 'Escape', label: 'Cancel Pick / Pause / Close Modal' },
];

export interface DrawingShortcutMeta {
  id: string;
  combo: string;
  label: string;
}

export const DRAWING_SHORTCUT_DESCRIPTIONS: readonly DrawingShortcutMeta[] = [
  { id: 'trendline', combo: 'Alt+T', label: 'Trendline Tool' },
  { id: 'ray', combo: 'Alt+Y', label: 'Ray Tool' },
  { id: 'horizontal_line', combo: 'Alt+H', label: 'Horizontal Line' },
  { id: 'vertical_line', combo: 'Alt+V', label: 'Vertical Line' },
  { id: 'rectangle', combo: 'Alt+B', label: 'Rectangle' },
  { id: 'parallel_channel', combo: 'Alt+C', label: 'Parallel Channel' },
  { id: 'fib_retracement', combo: 'Alt+F', label: 'Fib Retracement' },
  { id: 'fib_extension', combo: 'Alt+E', label: 'Fib Extension' },
  { id: 'text', combo: 'Alt+N', label: 'Text Annotation' },
  { id: 'arrow', combo: 'Alt+A', label: 'Arrow' },
  { id: 'measure', combo: 'Alt+M', label: 'Measure Ruler (Temporary)' },
  { id: 'magnet', combo: 'Alt+G', label: 'Toggle Magnet (Hold Ctrl/Cmd to invert)' },
  { id: 'undo', combo: 'Ctrl+Z', label: 'Undo Drawing Action' },
  { id: 'redo', combo: 'Ctrl+Y', label: 'Redo Drawing Action' },
  { id: 'copy', combo: 'Ctrl+C', label: 'Copy Selected Drawing(s)' },
  { id: 'paste', combo: 'Ctrl+V', label: 'Paste Drawing(s)' },
  { id: 'delete', combo: 'Delete', label: 'Delete Selected Drawing(s)' },
];

export const INDICATOR_SHORTCUT_DESCRIPTIONS: readonly DrawingShortcutMeta[] = [
  { id: 'open_indicators', combo: 'Alt+I', label: 'Open Indicators Picker' },
];

export const ALERT_SHORTCUT_DESCRIPTIONS: readonly DrawingShortcutMeta[] = [
  { id: 'open_alerts', combo: 'Alt+Shift+A', label: 'Create / Manage Alerts' },
];

function normalizeKeyToken(rawKey: string, code?: string): string | null {
  if (rawKey === ' ' || rawKey === 'Spacebar' || code === 'Space') return 'Space';
  if (rawKey === 'Control' || rawKey === 'Shift' || rawKey === 'Alt' || rawKey === 'Meta') {
    return null;
  }
  if (
    rawKey === 'ArrowLeft' ||
    rawKey === 'ArrowRight' ||
    rawKey === 'ArrowUp' ||
    rawKey === 'ArrowDown' ||
    rawKey === 'Escape' ||
    rawKey === 'Enter' ||
    rawKey === 'Tab'
  ) {
    return rawKey;
  }
  if (/^F\d{1,2}$/i.test(rawKey)) {
    return rawKey.toUpperCase();
  }
  if (rawKey.length === 1) {
    return rawKey.toUpperCase();
  }
  return rawKey;
}

/** Convert a KeyboardEvent into canonical shortcut string (e.g. `Ctrl+Shift+X`), or null if modifier-only. */
export function keyboardEventToCombo(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string | null {
  const baseKey = normalizeKeyToken(e.key, e.code);
  if (!baseKey) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(baseKey);
  return parts.join('+');
}

/** Normalize user-stored combo strings so `ctrl + shift + b` compares consistently. */
export function normalizeHotkeyCombo(combo: string | null | undefined): string {
  if (!combo) return '';
  const tokens = combo
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  let ctrl = false;
  let alt = false;
  let shift = false;
  let mainKey = '';
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta') {
      ctrl = true;
    } else if (lower === 'alt' || lower === 'option') {
      alt = true;
    } else if (lower === 'shift') {
      shift = true;
    } else {
      mainKey = normalizeKeyToken(tok) ?? tok;
    }
  }
  if (!mainKey) return '';
  const out: string[] = [];
  if (ctrl) out.push('Ctrl');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(mainKey);
  return out.join('+');
}

/** Check whether a KeyboardEvent matches a configured shortcut combo. */
export function matchesHotkeyCombo(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  configuredCombo: string | null | undefined,
): boolean {
  const norm = normalizeHotkeyCombo(configuredCombo);
  if (!norm) return false;
  const pressed = keyboardEventToCombo(e);
  return pressed !== null && pressed.toLowerCase() === norm.toLowerCase();
}

/** Detect collisions with reserved replay keys or sibling trading actions. */
export function findHotkeyConflict(
  action: TradingHotkeyAction,
  candidateCombo: string,
  allHotkeys: Record<string, string>,
): string | null {
  const norm = normalizeHotkeyCombo(candidateCombo);
  if (!norm) return null;
  const reserved = RESERVED_REPLAY_HOTKEYS.find(
    (item) => normalizeHotkeyCombo(item.combo).toLowerCase() === norm.toLowerCase(),
  );
  if (reserved) {
    return `Conflicts with reserved shortcut: ${reserved.label} (${reserved.combo})`;
  }
  const drawingCollision = DRAWING_SHORTCUT_DESCRIPTIONS.find(
    (item) => normalizeHotkeyCombo(item.combo).toLowerCase() === norm.toLowerCase(),
  );
  if (drawingCollision) {
    return `Conflicts with drawing shortcut: ${drawingCollision.label} (${drawingCollision.combo})`;
  }
  const indicatorCollision = INDICATOR_SHORTCUT_DESCRIPTIONS.find(
    (item) => normalizeHotkeyCombo(item.combo).toLowerCase() === norm.toLowerCase(),
  );
  if (indicatorCollision) {
    return `Conflicts with indicator shortcut: ${indicatorCollision.label} (${indicatorCollision.combo})`;
  }
  const alertCollision = ALERT_SHORTCUT_DESCRIPTIONS.find(
    (item) => normalizeHotkeyCombo(item.combo).toLowerCase() === norm.toLowerCase(),
  );
  if (alertCollision) {
    return `Conflicts with alert shortcut: ${alertCollision.label} (${alertCollision.combo})`;
  }
  for (const meta of TRADING_HOTKEY_DESCRIPTIONS) {
    if (meta.action === action) continue;
    const existing = normalizeHotkeyCombo(allHotkeys[meta.action]);
    if (existing && existing.toLowerCase() === norm.toLowerCase()) {
      return `Conflicts with "${meta.label}"`;
    }
  }
  return null;
}

/** Return true while focus is inside an interactive input/textarea/select/contenteditable control. */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  const role = target.getAttribute('role');
  return role === 'textbox' || role === 'spinbutton';
}

/** Merge backend settings map cleanly over safe Phase 6A hotkey defaults. */
export function resolveTradingHotkeys(
  rawHotkeys?: Record<string, string> | null,
): Record<TradingHotkeyAction, string> {
  const resolved: Record<TradingHotkeyAction, string> = { ...DEFAULT_TRADING_HOTKEYS };
  if (!rawHotkeys) return resolved;
  for (const meta of TRADING_HOTKEY_DESCRIPTIONS) {
    const val = rawHotkeys[meta.action];
    if (typeof val === 'string' && val.trim()) {
      resolved[meta.action] = normalizeHotkeyCombo(val);
    }
  }
  return resolved;
}

export type ShortcutAreaId = 'replay' | 'trading' | 'drawings' | 'indicators' | 'alerts';

export interface UnifiedShortcutItem {
  id: string;
  area: ShortcutAreaId;
  areaLabel: string;
  label: string;
  description: string;
  combo: string;
  configurable: boolean;
  action?: TradingHotkeyAction;
}

export interface ShortcutConflictReport {
  combo: string;
  items: UnifiedShortcutItem[];
  message: string;
}

export const SHORTCUT_AREA_LABELS: Record<ShortcutAreaId, string> = {
  replay: 'Replay',
  trading: 'Trading',
  drawings: 'Drawings',
  indicators: 'Indicators',
  alerts: 'Alerts',
};

export function getAllShortcutItems(
  tradingHotkeys?: Record<string, string> | null,
): UnifiedShortcutItem[] {
  const resolvedTrading = resolveTradingHotkeys(tradingHotkeys);
  const items: UnifiedShortcutItem[] = [];

  for (const r of RESERVED_REPLAY_HOTKEYS) {
    items.push({
      id: `replay:${r.combo}`,
      area: 'replay',
      areaLabel: SHORTCUT_AREA_LABELS.replay,
      label: r.label,
      description: 'Fixed Replay control shortcut',
      combo: normalizeHotkeyCombo(r.combo),
      configurable: false,
    });
  }
  items.push({
    id: 'replay:Alt+R',
    area: 'replay',
    areaLabel: SHORTCUT_AREA_LABELS.replay,
    label: 'Reset Chart View',
    description: 'Reset zoom and auto-fit chart scale',
    combo: 'Alt+R',
    configurable: false,
  });

  for (const t of TRADING_HOTKEY_DESCRIPTIONS) {
    items.push({
      id: `trading:${t.action}`,
      area: 'trading',
      areaLabel: SHORTCUT_AREA_LABELS.trading,
      label: t.label,
      description: t.description,
      combo: resolvedTrading[t.action] ?? DEFAULT_TRADING_HOTKEYS[t.action],
      configurable: true,
      action: t.action,
    });
  }

  for (const d of DRAWING_SHORTCUT_DESCRIPTIONS) {
    items.push({
      id: `drawings:${d.id}`,
      area: 'drawings',
      areaLabel: SHORTCUT_AREA_LABELS.drawings,
      label: d.label,
      description: 'Drawing tool or clipboard shortcut',
      combo: normalizeHotkeyCombo(d.combo),
      configurable: false,
    });
  }

  for (const ind of INDICATOR_SHORTCUT_DESCRIPTIONS) {
    items.push({
      id: `indicators:${ind.id}`,
      area: 'indicators',
      areaLabel: SHORTCUT_AREA_LABELS.indicators,
      label: ind.label,
      description: 'Open or browse indicator catalog',
      combo: normalizeHotkeyCombo(ind.combo),
      configurable: false,
    });
  }

  for (const al of ALERT_SHORTCUT_DESCRIPTIONS) {
    items.push({
      id: `alerts:${al.id}`,
      area: 'alerts',
      areaLabel: SHORTCUT_AREA_LABELS.alerts,
      label: al.label,
      description: 'Create or inspect alerts modal',
      combo: normalizeHotkeyCombo(al.combo),
      configurable: false,
    });
  }

  return items;
}

/** Detect duplicate key bindings across ALL shortcut areas (Replay, Trading, Drawings, Indicators, Alerts). */
export function detectAllShortcutConflicts(
  tradingHotkeys?: Record<string, string> | null,
): ShortcutConflictReport[] {
  const all = getAllShortcutItems(tradingHotkeys);
  const byCombo = new Map<string, UnifiedShortcutItem[]>();
  for (const item of all) {
    const key = normalizeHotkeyCombo(item.combo).toLowerCase();
    if (!key) continue;
    const list = byCombo.get(key) ?? [];
    list.push(item);
    byCombo.set(key, list);
  }
  const conflicts: ShortcutConflictReport[] = [];
  for (const group of byCombo.values()) {
    if (group.length > 1) {
      const combo = group[0]?.combo ?? '';
      const labels = group.map((g) => `[${g.areaLabel}] ${g.label}`).join(' vs ');
      conflicts.push({
        combo,
        items: group,
        message: `${combo}: ${labels}`,
      });
    }
  }
  return conflicts;
}
