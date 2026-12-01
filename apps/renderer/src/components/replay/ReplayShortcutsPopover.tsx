interface ReplayShortcutsPopoverProps {
  onClose: () => void;
}

const SHORTCUT_ITEMS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: 'Space', label: 'Play / Pause' },
  { keys: '←', label: 'Step back 1 unit' },
  { keys: '→', label: 'Step forward 1 unit' },
  { keys: 'Shift + →', label: 'Jump to next day open' },
  { keys: '↑ / ↓', label: 'Increase / decrease speed' },
  { keys: 'Esc', label: 'Cancel pick mode or pause' },
];

export function ReplayShortcutsPopover({ onClose }: ReplayShortcutsPopoverProps) {
  return (
    <div className="replay-shortcuts-popover" role="dialog" aria-label="Replay keyboard shortcuts">
      <div className="replay-shortcuts-header">
        <span>Replay Shortcuts</span>
        <button type="button" className="btn btn-compact" onClick={onClose}>
          Close
        </button>
      </div>
      <ul className="replay-shortcuts-list">
        {SHORTCUT_ITEMS.map((item) => (
          <li key={item.keys}>
            <kbd>{item.keys}</kbd>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
