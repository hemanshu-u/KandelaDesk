import {
  ArrowLeft,
  BarChart2,
  Check,
  ChevronDown,
  Flag,
  Pencil,
  Save,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AccountStateSchema, SessionRecord } from '@kandeladesk/shared-types';
import { formatMoney } from '../../trading/decimalMath';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';
import { formatUtcInTimeZone } from '../../utils/timezone';

interface SessionHeaderProps {
  session: SessionRecord;
  account: AccountStateSchema | null;
  readOnly: boolean;
  progressPercent: number;
  saveStatus: 'idle' | 'saving' | 'saved';
  savedAtUtc: string | null;
  displayTimezone: string;
  busyAction: boolean;
  onSaveNow: () => Promise<void>;
  onRename: (newName: string) => Promise<void>;
  onEndSessionClick: () => void;
  onViewResultsClick?: () => void;
  onBackToDashboard: () => Promise<void>;
}

export function SessionHeader({
  session,
  account,
  readOnly,
  progressPercent,
  saveStatus,
  savedAtUtc,
  displayTimezone,
  busyAction,
  onSaveNow,
  onRename,
  onEndSessionClick,
  onViewResultsClick,
  onBackToDashboard,
}: SessionHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(session.name);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (e: MouseEvent) => {
      if (menuWrapRef.current && e.target instanceof Node && !menuWrapRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

  const currency =
    account?.currency ??
    String((session.account_config as { currency?: string }).currency ?? 'USD');
  const rawBalance =
    account?.balance ??
    session.summary?.final_balance ??
    String((session.account_config as { starting_balance?: string }).starting_balance ?? '10000.00');
  const rawEquity =
    account?.equity ?? session.summary?.final_equity ?? rawBalance;
  const balanceStr = formatMoney(rawBalance);
  const equityStr = formatMoney(rawEquity);

  const savedLabel = (() => {
    if (readOnly) return 'Read-only';
    if (saveStatus === 'saving') return 'Saving...';
    if (savedAtUtc) {
      const formatted = formatUtcInTimeZone(savedAtUtc, displayTimezone, {
        includeSeconds: false,
        includeZone: true,
      });
      const parts = formatted.split(' ');
      const timeAndTz = parts.slice(1).join(' ');
      return `Saved ${timeAndTz || formatted}`;
    }
    return 'Saved';
  })();

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draftName.trim();
    if (!cleaned) return;
    await onRename(cleaned);
    setEditingName(false);
  };

  return (
    <>
      <div className="session-header-bar" data-slot="session-header" aria-label="Active session bar">
        <div className="session-header-left">
          <button
            type="button"
            className="btn btn-sm session-header-back-btn"
            disabled={busyAction}
            onClick={() => void onBackToDashboard()}
            title="Back to Dashboard"
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>Back</span>
          </button>
          <span className="session-chip session-chip-strategy">{session.strategy_name}</span>
          {isSyntheticSymbolLabel(session.symbol) && (
            <span className="badge badge-warn" data-testid="session-synthetic-notice">
              {session.symbol} · {SYNTHETIC_SAMPLE_NOTICE}
            </span>
          )}
          {editingName ? (
            <form className="session-rename-form" onSubmit={(e) => void handleRenameSubmit(e)}>
              <input
                type="text"
                className="text-input text-input-sm session-rename-input"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                aria-label="Session title"
                autoFocus
              />
              <button type="submit" className="icon-btn icon-btn-sm" aria-label="Save title">
                <Check size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="Cancel title edit"
                onClick={() => {
                  setEditingName(false);
                  setDraftName(session.name);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <span className="session-header-name" title={session.name}>
              {session.name}
            </span>
          )}
          <span className={`badge ${readOnly ? 'badge-accent' : 'badge-ok'}`}>
            {readOnly ? 'Ended · Read-Only' : 'Active'}
          </span>
          <span className="badge badge-neutral" title="Progress across session range">
            {Math.max(0, Math.min(100, progressPercent)).toFixed(0)}%
          </span>
        </div>

        <div className="session-header-right">
          <div className="session-header-balances" aria-label="Account summary">
            <span>
              Balance: <strong>{balanceStr}</strong> {currency}
            </span>
            <span>
              Equity: <strong>{equityStr}</strong> {currency}
            </span>
          </div>

          <span className="session-save-status" data-testid="session-save-status">
            {savedLabel}
          </span>

          <div className="session-menu-wrap" ref={menuWrapRef}>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Session menu"
              aria-expanded={menuOpen}
              disabled={busyAction}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <span>Session</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>

            {menuOpen && (
              <div className="session-menu-popover" role="menu" aria-label="Session actions">
                {!readOnly && (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      void onSaveNow();
                    }}
                  >
                    <Save size={13} aria-hidden="true" />
                    <span>Save now</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="session-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setDraftName(session.name);
                    setEditingName(true);
                  }}
                >
                  <Pencil size={13} aria-hidden="true" />
                  <span>Rename</span>
                </button>
                {onViewResultsClick && (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onViewResultsClick();
                    }}
                  >
                    <BarChart2 size={13} aria-hidden="true" />
                    <span>View Results</span>
                  </button>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-menu-item session-menu-item-danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onEndSessionClick();
                    }}
                  >
                    <Flag size={13} aria-hidden="true" />
                    <span>End session...</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="session-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    void onBackToDashboard();
                  }}
                >
                  <ArrowLeft size={13} aria-hidden="true" />
                  <span>Back to Dashboard</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {readOnly && (
        <div className="session-readonly-banner" role="status">
          <span>
            Ended Session ({session.end_reason ?? 'manual'}) — Read-Only Inspection: Jump to scrub
            timestamps; playback and order mutations are disabled.
          </span>
          <div className="actions-row">
            {onViewResultsClick && (
              <button type="button" className="btn btn-sm" onClick={onViewResultsClick}>
                Results
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void onBackToDashboard()}
            >
              Back to Dashboard
            </button>
          </div>
        </div>
      )}
    </>
  );
}
