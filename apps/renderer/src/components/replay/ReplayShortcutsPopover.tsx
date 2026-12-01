import { X } from 'lucide-react';

interface ReplayShortcutsPopoverProps {
  open: boolean;
  onClose: () => void;
}

export function ReplayShortcutsPopover({ open, onClose }: ReplayShortcutsPopoverProps) {
  if (!open) return null;

  return (
    <div
      className="replay-shortcuts-popover"
      role="dialog"
      aria-label="Replay keyboard shortcuts"
    >
      <div className="replay-shortcuts-header">
        <span>Replay Shortcuts</span>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close shortcuts"
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <ul className="replay-shortcuts-list">
        <li><kbd>Space</kbd><span>Play / Pause</span></li>
        <li><kbd>&larr;</kbd> / <kbd>&rarr;</kbd><span>Step back / Step forward 1</span></li>
        <li><kbd>Shift</kbd> + <kbd>&larr;</kbd> / <kbd>&rarr;</kbd><span>Step 10 bars</span></li>
        <li><kbd>+</kbd> / <kbd>-</kbd><span>Increase / Decrease speed</span></li>
        <li><kbd>Esc</kbd><span>Cancel pick / Exit replay</span></li>
      </ul>
    </div>
  );
}
