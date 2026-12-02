import { Settings, X } from 'lucide-react';
import type { TradingSettingsSchema } from '@trading-astra/shared-types';
import {
  ALERT_SHORTCUT_DESCRIPTIONS,
  DRAWING_SHORTCUT_DESCRIPTIONS,
  INDICATOR_SHORTCUT_DESCRIPTIONS,
  RESERVED_REPLAY_HOTKEYS,
  TRADING_HOTKEY_DESCRIPTIONS,
  resolveTradingHotkeys,
} from '../../trading/hotkeys';

interface TradingShortcutsPopoverProps {
  open: boolean;
  tradingSettings: TradingSettingsSchema;
  onClose: () => void;
  onOpenSettings?: () => void;
}

export function TradingShortcutsPopover({
  open,
  tradingSettings,
  onClose,
  onOpenSettings,
}: TradingShortcutsPopoverProps) {
  if (!open) return null;
  const hotkeys = resolveTradingHotkeys(tradingSettings.hotkeys);

  return (
    <div
      className="trading-shortcuts-popover"
      role="dialog"
      aria-label="Trading keyboard shortcuts"
    >
      <div className="replay-shortcuts-header">
        <span>Trading Shortcuts</span>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close trading shortcuts"
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <ul className="replay-shortcuts-list">
        {TRADING_HOTKEY_DESCRIPTIONS.map((item) => (
          <li key={item.action}>
            <kbd>{hotkeys[item.action]}</kbd>
            <span title={item.description}>{item.label}</span>
          </li>
        ))}
      </ul>

      <div className="trading-shortcuts-section-title">Drawing Tools &amp; Editing</div>
      <ul className="replay-shortcuts-list replay-shortcuts-list-muted">
        {DRAWING_SHORTCUT_DESCRIPTIONS.map((item) => (
          <li key={item.id}>
            <kbd>{item.combo}</kbd>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>

      <div className="trading-shortcuts-section-title">Indicators</div>
      <ul className="replay-shortcuts-list replay-shortcuts-list-muted">
        {INDICATOR_SHORTCUT_DESCRIPTIONS.map((item) => (
          <li key={item.id}>
            <kbd>{item.combo}</kbd>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>

      <div className="trading-shortcuts-section-title">Alerts</div>
      <ul className="replay-shortcuts-list replay-shortcuts-list-muted">
        {ALERT_SHORTCUT_DESCRIPTIONS.map((item) => (
          <li key={item.id}>
            <kbd>{item.combo}</kbd>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>

      <div className="trading-shortcuts-section-title">Reserved Replay Keys</div>
      <ul className="replay-shortcuts-list replay-shortcuts-list-muted">
        {RESERVED_REPLAY_HOTKEYS.map((item) => (
          <li key={item.combo}>
            <kbd>{item.combo}</kbd>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>

      {onOpenSettings && (
        <div className="trading-shortcuts-footer">
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            <Settings size={12} aria-hidden="true" />
            <span>Customize in Settings</span>
          </button>
        </div>
      )}
    </div>
  );
}
