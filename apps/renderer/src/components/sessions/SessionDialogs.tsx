import { AlertTriangle, Copy, ShieldAlert, Trash2, Trophy, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  AccountStateSchema,
  SessionDuplicateRequest,
  SessionRecord,
  SessionSummary,
  TradingHistoryTotalsSchema,
} from '@trading-astra/shared-types';
import {
  parseDisplayDateTimeToUtcIso,
  utcIsoToDisplayDateTimeInput,
} from '../../replay/replayDateUtils';
import { compareDecimalStrings, formatMoney } from '../../trading/decimalMath';

interface DuplicateSessionModalProps {
  session: SessionRecord;
  displayTimezone: string;
  busy: boolean;
  error: string | null;
  onConfirm: (payload: SessionDuplicateRequest) => Promise<void>;
  onClose: () => void;
}

export function DuplicateSessionModal({
  session,
  displayTimezone,
  busy,
  error,
  onConfirm,
  onClose,
}: DuplicateSessionModalProps) {
  const [name, setName] = useState(`${session.name} (copy)`);
  const [strategyName, setStrategyName] = useState(session.strategy_name);
  const [copyPeriod, setCopyPeriod] = useState(true);
  const [copyDrawings, setCopyDrawings] = useState(true);
  const [copyIndicators, setCopyIndicators] = useState(true);
  const [copyChartTemplate, setCopyChartTemplate] = useState(true);
  const [copyAlerts, setCopyAlerts] = useState(true);
  const [copyJournal, setCopyJournal] = useState(true);
  const [copyJournalScreenshots, setCopyJournalScreenshots] = useState(false);
  const [startText, setStartText] = useState(() =>
    utcIsoToDisplayDateTimeInput(session.date_range_start_utc, displayTimezone),
  );
  const [endText, setEndText] = useState(() =>
    utcIsoToDisplayDateTimeInput(session.date_range_end_utc, displayTimezone),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setLocalError('Session name is required.');
      return;
    }
    if (!strategyName.trim()) {
      setLocalError('Strategy name is required.');
      return;
    }
    if (!copyPeriod) {
      const sParsed = parseDisplayDateTimeToUtcIso(startText, displayTimezone);
      const eParsed = parseDisplayDateTimeToUtcIso(endText, displayTimezone);
      if (!sParsed.ok) {
        setLocalError(sParsed.error);
        return;
      }
      if (!eParsed.ok) {
        setLocalError(eParsed.error);
        return;
      }
      setLocalError(null);
      await onConfirm({
        name: name.trim(),
        strategy_name: strategyName.trim(),
        copy_period: false,
        copy_drawings: copyDrawings,
        copy_indicators: copyIndicators,
        copy_chart_template: copyChartTemplate,
        copy_alerts: copyAlerts,
        copy_journal: copyJournal,
        copy_journal_screenshots: copyJournal && copyJournalScreenshots,
        date_range_start_utc: sParsed.isoUtc,
        date_range_end_utc: eParsed.isoUtc,
        replay_start_utc: sParsed.isoUtc,
      });
      return;
    }
    setLocalError(null);
    await onConfirm({
      name: name.trim(),
      strategy_name: strategyName.trim(),
      copy_period: true,
      copy_drawings: copyDrawings,
      copy_indicators: copyIndicators,
      copy_chart_template: copyChartTemplate,
      copy_alerts: copyAlerts,
      copy_journal: copyJournal,
      copy_journal_screenshots: copyJournal && copyJournalScreenshots,
    });
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Duplicate Session">
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className="modal-title-row">
            <Copy size={16} aria-hidden="true" />
            <h2>Duplicate Session</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="modal-body form-stack">
          <p className="muted-copy">
            Copies all account, leverage, and realism/risk settings into a fresh draft without
            existing trades or state.
          </p>
          <label className="field-label">
            <span>New session name</span>
            <input
              type="text"
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className="field-label">
            <span>Strategy name</span>
            <input
              type="text"
              className="text-input"
              value={strategyName}
              onChange={(e) => setStrategyName(e.target.value)}
              required
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={copyPeriod}
              onChange={(e) => setCopyPeriod(e.target.checked)}
            />
            <span>Keep the same historical date range ({session.symbol})</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={copyDrawings}
              onChange={(e) => setCopyDrawings(e.target.checked)}
            />
            <span>Copy chart drawings</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={copyIndicators}
              onChange={(e) => setCopyIndicators(e.target.checked)}
            />
            <span>Copy chart indicators</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={copyChartTemplate}
              onChange={(e) => setCopyChartTemplate(e.target.checked)}
            />
            <span>Copy chart appearance &amp; template</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={copyAlerts}
              onChange={(e) => setCopyAlerts(e.target.checked)}
            />
            <span>Copy price &amp; indicator alerts</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={copyJournal}
              onChange={(e) => setCopyJournal(e.target.checked)}
            />
            <span>Copy trade journal notes &amp; session review</span>
          </label>
          {copyJournal && (
            <label className="checkbox-row" style={{ paddingLeft: 20 }}>
              <input
                type="checkbox"
                checked={copyJournalScreenshots}
                onChange={(e) => setCopyJournalScreenshots(e.target.checked)}
              />
              <span>Also copy trade screenshots</span>
            </label>
          )}
          {!copyPeriod && (
            <div className="form-grid-2">
              <label className="field-label">
                <span>Start ({displayTimezone})</span>
                <input
                  type="text"
                  className="text-input"
                  value={startText}
                  onChange={(e) => setStartText(e.target.value)}
                  placeholder="DD-MM-YYYY HH:MM"
                />
              </label>
              <label className="field-label">
                <span>End ({displayTimezone})</span>
                <input
                  type="text"
                  className="text-input"
                  value={endText}
                  onChange={(e) => setEndText(e.target.value)}
                  placeholder="DD-MM-YYYY HH:MM"
                />
              </label>
            </div>
          )}
          {(localError || error) && (
            <div className="banner banner-error">{localError || error}</div>
          )}
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Creating...' : 'Create Copy'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface DeleteSessionModalProps {
  session: SessionRecord;
  busy: boolean;
  error: string | null;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function DeleteSessionModal({
  session,
  busy,
  error,
  onConfirm,
  onClose,
}: DeleteSessionModalProps) {
  const [typed, setTyped] = useState('');
  const confirmed = typed.trim() === session.name.trim() || typed.trim() === 'DELETE';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!confirmed) return;
    await onConfirm();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Delete Session">
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className="modal-title-row modal-title-danger">
            <Trash2 size={16} aria-hidden="true" />
            <h2>Delete Session Permanently</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="modal-body form-stack">
          <p className="muted-copy">
            This permanently deletes <strong>{session.name}</strong> along with all saved replay
            checkpoints, trades, and equity samples. Type <code>{session.name}</code> or{' '}
            <code>DELETE</code> to confirm.
          </p>
          <input
            type="text"
            className="text-input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={session.name}
            aria-label="Typed delete confirmation"
            autoFocus
          />
          {error && <div className="banner banner-error">{error}</div>}
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-danger"
              disabled={!confirmed || busy}
            >
              {busy ? 'Deleting...' : 'Delete Permanently'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface SessionResultsModalProps {
  session: SessionRecord;
  summary: SessionSummary;
  onViewReadOnly: () => void;
  onDuplicate: () => void;
  onBackToDashboard: () => void;
  onClose?: () => void;
}

export function SessionResultsModal({
  session,
  summary,
  onViewReadOnly,
  onDuplicate,
  onBackToDashboard,
  onClose,
}: SessionResultsModalProps) {
  const currency = String((session.account_config as { currency?: string }).currency ?? 'USD');
  const netNum = Number(summary.net_pnl ?? '0');

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Session Results">
      <div className="modal-card modal-card-md">
        <div className="modal-header">
          <div className="modal-title-row">
            <Trophy size={17} aria-hidden="true" />
            <h2>Session Results — {session.name}</h2>
          </div>
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="modal-body form-stack">
          <div className="results-reason-row">
            <span className="session-chip session-chip-strategy">{session.strategy_name}</span>
            <span className="session-chip session-chip-symbol">{session.symbol}</span>
            <span className="badge badge-accent">
              End reason: {session.end_reason ?? 'manual'}
            </span>
          </div>

          <div className="results-kpi-grid">
            <div className="kpi-box">
              <div className="metric-label">Net P&amp;L</div>
              <div className={`kpi-big ${netNum >= 0 ? 'pnl-pos' : 'pnl-neg'}`}>
                {netNum > 0 ? '+' : ''}
                {summary.net_pnl} {currency} ({summary.return_percent}%)
              </div>
            </div>
            <div className="kpi-box">
              <div className="metric-label">Trades / Win Rate</div>
              <div className="kpi-big">
                {summary.total_trades} trades · {summary.win_rate_percent}%
              </div>
            </div>
            <div className="kpi-box">
              <div className="metric-label">Profit Factor</div>
              <div className="kpi-big">{summary.profit_factor ?? '—'}</div>
            </div>
            <div className="kpi-box">
              <div className="metric-label">Max Drawdown</div>
              <div className="kpi-big pnl-neg">
                {summary.max_drawdown_money} {currency} ({summary.max_drawdown_percent}%)
              </div>
            </div>
            <div className="kpi-box">
              <div className="metric-label">Total Costs</div>
              <div className="kpi-big">
                {summary.total_costs} {currency}
              </div>
            </div>
            <div className="kpi-box">
              <div className="metric-label">Best / Worst Trade</div>
              <div className="kpi-big">
                {summary.best_trade_net ?? '—'} / {summary.worst_trade_net ?? '—'}
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onViewReadOnly}>
              View Session (Read-Only)
            </button>
            <button type="button" className="btn" onClick={onDuplicate}>
              <Copy size={14} aria-hidden="true" />
              <span>Duplicate</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={onBackToDashboard}>
              Back to Dashboard
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DialogAccountSnapshot({
  account,
  historyTotals,
}: {
  account: AccountStateSchema | null | undefined;
  historyTotals?: TradingHistoryTotalsSchema | null;
}) {
  if (!account) return null;
  const ccy = account.currency || 'USD';
  const floatPos = compareDecimalStrings(account.floating_pnl, '0') >= 0;
  const netRealized = historyTotals?.net_realized_pnl ?? account.realized_pnl;
  const netPos = compareDecimalStrings(netRealized, '0') >= 0;
  return (
    <div className="dialog-account-snapshot" aria-label="Account snapshot">
      <div className="dialog-snap-cell">
        <span>Balance</span>
        <strong>{formatMoney(account.balance, ccy)}</strong>
      </div>
      <div className="dialog-snap-cell">
        <span>Equity</span>
        <strong>{formatMoney(account.equity, ccy)}</strong>
      </div>
      <div className="dialog-snap-cell">
        <span>Floating P&amp;L</span>
        <strong className={floatPos ? 'pnl-pos' : 'pnl-neg'}>
          {formatMoney(account.floating_pnl, ccy, { signed: true })}
        </strong>
      </div>
      <div className="dialog-snap-cell">
        <span>Net Realized</span>
        <strong className={netPos ? 'pnl-pos' : 'pnl-neg'}>
          {formatMoney(netRealized, ccy, { signed: true })}
        </strong>
      </div>
    </div>
  );
}

interface EndOfRangeDialogProps {
  sessionName: string;
  openTradesCount: number;
  account?: AccountStateSchema | null;
  historyTotals?: TradingHistoryTotalsSchema | null;
  busy: boolean;
  onFinishSession: (closeOpenPositions: boolean) => Promise<void>;
  onStepBack: () => void;
}

export function EndOfRangeDialog({
  sessionName,
  openTradesCount,
  account,
  historyTotals,
  busy,
  onFinishSession,
  onStepBack,
}: EndOfRangeDialogProps) {
  const [closeOpen, setCloseOpen] = useState(true);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Reached End of Session Range"
    >
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className="modal-title-row">
            <AlertTriangle size={16} aria-hidden="true" />
            <h2>Reached End of Range</h2>
          </div>
        </div>
        <div className="modal-body form-stack">
          <p className="muted-copy">
            <strong>{sessionName}</strong> reached the end of its configured historical range.
          </p>
          <DialogAccountSnapshot account={account} historyTotals={historyTotals} />
          {openTradesCount > 0 && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={closeOpen}
                onChange={(e) => setCloseOpen(e.target.checked)}
              />
              <span>
                Close {openTradesCount} open position{openTradesCount === 1 ? '' : 's'} at the final
                price
              </span>
            </label>
          )}
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onStepBack} disabled={busy}>
              Step Back &amp; Keep Trading
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void onFinishSession(closeOpen)}
              disabled={busy}
            >
              {busy ? 'Finishing...' : 'Finish Session'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface EndSessionConfirmModalProps {
  sessionName: string;
  openPositionsCount: number;
  pendingOrdersCount: number;
  account?: AccountStateSchema | null;
  historyTotals?: TradingHistoryTotalsSchema | null;
  busy: boolean;
  onConfirm: (opts: { closeOpenPositions: boolean; cancelPendingOrders: boolean }) => Promise<void>;
  onClose: () => void;
}

export function EndSessionConfirmModal({
  sessionName,
  openPositionsCount,
  pendingOrdersCount,
  account,
  historyTotals,
  busy,
  onConfirm,
  onClose,
}: EndSessionConfirmModalProps) {
  const [closeOpen, setCloseOpen] = useState(true);
  const [cancelPending, setCancelPending] = useState(true);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="End Backtest Session"
    >
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className="modal-title-row">
            <AlertTriangle size={16} aria-hidden="true" />
            <h2>End Session</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body form-stack">
          <p className="muted-copy">
            Ending <strong>{sessionName}</strong> finalizes its summary and locks it in
            Read-Only mode (you can still open and scrub its chart anytime, or duplicate its setup).
          </p>
          <DialogAccountSnapshot account={account} historyTotals={historyTotals} />
          {openPositionsCount > 0 && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={closeOpen}
                onChange={(e) => setCloseOpen(e.target.checked)}
              />
              <span>
                Close {openPositionsCount} open position{openPositionsCount === 1 ? '' : 's'} at
                current bar price
              </span>
            </label>
          )}
          {pendingOrdersCount > 0 && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={cancelPending}
                onChange={(e) => setCancelPending(e.target.checked)}
              />
              <span>
                Cancel {pendingOrdersCount} pending order{pendingOrdersCount === 1 ? '' : 's'}
              </span>
            </label>
          )}
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void onConfirm({
                  closeOpenPositions: closeOpen,
                  cancelPendingOrders: cancelPending,
                })
              }
            >
              {busy ? 'Finalizing...' : 'End Session & View Results'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ChallengeResultModalProps {
  sessionName: string;
  status: 'passed' | 'failed';
  reason: string | null;
  account?: AccountStateSchema | null;
  historyTotals?: TradingHistoryTotalsSchema | null;
  onEndSession: () => void;
  onDismiss: () => void;
}

export function ChallengeResultModal({
  sessionName,
  status,
  reason,
  account,
  historyTotals,
  onEndSession,
  onDismiss,
}: ChallengeResultModalProps) {
  const passed = status === 'passed';
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={passed ? 'Challenge Passed' : 'Challenge Failed'}
    >
      <div className="modal-card modal-card-sm">
        <div className="modal-header">
          <div className={`modal-title-row ${passed ? '' : 'modal-title-danger'}`}>
            {passed ? <Trophy size={17} aria-hidden="true" /> : <ShieldAlert size={17} aria-hidden="true" />}
            <h2>{passed ? 'Challenge Target Reached!' : 'Challenge Failed'}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onDismiss} aria-label="Close challenge notice">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body form-stack">
          <p className="muted-copy">
            <strong>{sessionName}</strong>:{' '}
            {reason ||
              (passed
                ? 'Your simulated challenge account met all required targets.'
                : 'A challenge drawdown or daily loss limit was breached; trading is now locked.')}
          </p>
          <DialogAccountSnapshot account={account} historyTotals={historyTotals} />
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onDismiss}>
              Inspect Chart &amp; History
            </button>
            <button type="button" className="btn btn-primary" onClick={onEndSession}>
              Review &amp; End Session
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
