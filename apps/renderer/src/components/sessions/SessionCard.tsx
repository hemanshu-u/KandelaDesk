import {
  Archive,
  ArchiveRestore,
  BarChart2,
  Check,
  Copy,
  Eye,
  Pencil,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { SessionRecord } from '@kandeladesk/shared-types';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';
import { formatUtcInTimeZone } from '../../utils/timezone';
import { EquitySparkline } from './EquitySparkline';

interface SessionCardProps {
  session: SessionRecord;
  isOpenSession?: boolean;
  displayTimezone: string;
  busyAction?: string | null;
  onOpen: (session: SessionRecord) => void;
  onViewResults?: (session: SessionRecord) => void;
  onRename: (sessionId: string, newName: string) => Promise<void>;
  onDuplicate: (session: SessionRecord) => void;
  onArchive: (session: SessionRecord) => void;
  onUnarchive: (session: SessionRecord) => void;
  onDelete: (session: SessionRecord) => void;
}

function formatRelativeTime(isoUtc: string | null | undefined): string {
  if (!isoUtc) return 'Never opened';
  const ms = Date.parse(isoUtc);
  if (!Number.isFinite(ms)) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86_400)}d ago`;
}

function statusBadgeClass(status: string, isOpen: boolean): string {
  if (isOpen || status === 'active') return 'badge badge-ok';
  if (status === 'paused') return 'badge badge-warn';
  if (status === 'ended') return 'badge badge-accent';
  if (status === 'archived') return 'badge badge-muted';
  return 'badge badge-neutral';
}

function statusLabel(status: string, isOpen: boolean): string {
  if (isOpen) return 'Open now';
  if (status === 'active') return 'Active';
  if (status === 'paused') return 'Paused';
  if (status === 'ended') return 'Ended · Read-Only';
  if (status === 'archived') return 'Archived';
  return 'Draft';
}

export function SessionCard({
  session,
  isOpenSession = false,
  displayTimezone,
  busyAction = null,
  onOpen,
  onViewResults,
  onRename,
  onDuplicate,
  onArchive,
  onUnarchive,
  onDelete,
}: SessionCardProps) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(session.name);
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);

  const summary = session.summary;
  const currency = String((session.account_config as { currency?: string }).currency ?? 'USD');
  const startBalance = String(
    (session.account_config as { starting_balance?: string }).starting_balance ?? '10000.00',
  );
  const netNum = Number(summary?.net_pnl ?? '0');
  const pnlClass = netNum > 0 ? 'pnl-pos' : netNum < 0 ? 'pnl-neg' : 'pnl-flat';
  const totalTrades = summary?.total_trades ?? 0;
  const openTrades = summary?.open_trades_count ?? 0;
  const progressPct = Math.max(0, Math.min(100, Number(summary?.progress_percent ?? 0)));
  const lastOpenedRef = session.last_opened_at_utc ?? session.created_at_utc;
  const isArchived = session.status === 'archived';
  const isEnded = session.status === 'ended';

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draftName.trim();
    if (!cleaned) {
      setRenameErr('Session name cannot be empty.');
      return;
    }
    setSavingName(true);
    setRenameErr(null);
    try {
      await onRename(session.id, cleaned);
      setEditing(false);
    } catch (err) {
      setRenameErr(err instanceof Error ? err.message : 'Rename failed.');
    } finally {
      setSavingName(false);
    }
  };

  return (
    <article
      className={`session-card ${isOpenSession ? 'session-card-open' : ''}`}
      data-session-id={session.id}
    >
      <div className="session-card-top">
        <div className="session-card-title-block">
          {editing ? (
            <form className="session-rename-form" onSubmit={(e) => void handleRenameSubmit(e)}>
              <input
                type="text"
                className="text-input session-rename-input"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                aria-label="Session name"
                autoFocus
              />
              <button
                type="submit"
                className="icon-btn"
                title="Save name"
                aria-label="Save name"
                disabled={savingName}
              >
                <Check size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Cancel rename"
                aria-label="Cancel rename"
                onClick={() => {
                  setEditing(false);
                  setDraftName(session.name);
                  setRenameErr(null);
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <h3 className="session-card-title" title={session.name}>
              {session.name}
            </h3>
          )}
          {renameErr && <div className="field-error">{renameErr}</div>}

          <div className="session-chip-row">
            <span className="session-chip session-chip-strategy">{session.strategy_name}</span>
            <span className="session-chip session-chip-symbol">{session.symbol}</span>
            {isSyntheticSymbolLabel(session.symbol) && (
              <span className="badge badge-warn">{SYNTHETIC_SAMPLE_NOTICE}</span>
            )}
            <span className={statusBadgeClass(session.status, isOpenSession)}>
              {statusLabel(session.status, isOpenSession)}
            </span>
          </div>
        </div>

        <EquitySparkline
          points={summary?.equity_sparkline ?? []}
          startingBalance={startBalance}
        />
      </div>

      <div className="session-period-row">
        <span>
          {formatUtcInTimeZone(session.date_range_start_utc, displayTimezone, {
            includeSeconds: false,
            includeZone: false,
          })}{' '}
          →{' '}
          {formatUtcInTimeZone(session.date_range_end_utc, displayTimezone, {
            includeSeconds: false,
            includeZone: true,
          })}
        </span>
      </div>

      <div className="session-progress-wrap" aria-label={`Progress ${progressPct.toFixed(1)}%`}>
        <div className="session-progress-track">
          <div className="session-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <span className="session-progress-text">{progressPct.toFixed(0)}%</span>
      </div>

      <div className="session-metrics-grid">
        <div>
          <div className="metric-label">Balance</div>
          <div className="metric-val">
            {summary?.final_balance ?? startBalance} {currency}
          </div>
        </div>
        <div>
          <div className="metric-label">Net P&amp;L</div>
          <div className={`metric-val ${pnlClass}`}>
            {netNum > 0 ? '+' : ''}
            {summary?.net_pnl ?? '0.00'} ({summary?.return_percent ?? '0.00'}%)
          </div>
        </div>
        <div>
          <div className="metric-label">Open / Closed</div>
          <div className="metric-val">
            {openTrades} / {totalTrades}
            {totalTrades > 0 ? ` · ${summary?.win_rate_percent ?? '0.00'}% WR` : ''}
          </div>
        </div>
        <div>
          <div className="metric-label">Last opened</div>
          <div
            className="metric-val"
            title={formatUtcInTimeZone(lastOpenedRef, displayTimezone, { includeSeconds: true })}
          >
            {formatRelativeTime(session.last_opened_at_utc)}
          </div>
        </div>
      </div>

      {(session.tags ?? []).length > 0 && (
        <div className="session-tags-row">
          {(session.tags ?? []).map((tag) => (
            <span key={tag} className="session-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}

      <div className="session-card-actions">
        {!isArchived && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyAction !== null}
            onClick={() => onOpen(session)}
          >
            {isEnded ? <Eye size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            <span>{isEnded ? 'View Chart' : isOpenSession ? 'Resume' : 'Open'}</span>
          </button>
        )}
        {!isArchived && onViewResults && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => onViewResults(session)}
          >
            <BarChart2 size={14} aria-hidden="true" />
            <span>Results</span>
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          title="Duplicate session"
          disabled={busyAction !== null}
          onClick={() => onDuplicate(session)}
        >
          <Copy size={14} aria-hidden="true" />
          <span>Duplicate</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Rename session"
          aria-label={`Rename ${session.name}`}
          disabled={busyAction !== null}
          onClick={() => {
            setDraftName(session.name);
            setEditing(true);
            setRenameErr(null);
          }}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
        {isArchived ? (
          <button
            type="button"
            className="btn btn-sm"
            title="Restore from archive"
            disabled={busyAction !== null}
            onClick={() => onUnarchive(session)}
          >
            <ArchiveRestore size={14} aria-hidden="true" />
            <span>Unarchive</span>
          </button>
        ) : (
          <button
            type="button"
            className="icon-btn"
            title="Archive session"
            aria-label={`Archive ${session.name}`}
            disabled={busyAction !== null}
            onClick={() => onArchive(session)}
          >
            <Archive size={14} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="icon-btn icon-btn-danger"
          title="Delete session"
          aria-label={`Delete ${session.name}`}
          disabled={busyAction !== null}
          onClick={() => onDelete(session)}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}
