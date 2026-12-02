import {
  AlertTriangle,
  Lock,
  Minus,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import { memo } from 'react';
import type { AccountStateSchema, TradingRulesStateSchema } from '@trading-astra/shared-types';
import {
  compareDecimalStrings,
  formatMarginLevelPercent,
  formatMoney,
} from '../../trading/decimalMath';

interface AccountStripProps {
  account: AccountStateSchema | null;
  rules: TradingRulesStateSchema | null;
}

export const AccountStrip = memo(function AccountStrip({ account, rules }: AccountStripProps) {
  if (!account) {
    return (
      <section className="trade-account-strip" aria-label="Account summary">
        <div className="trade-muted-note">Waiting for trading account state...</div>
      </section>
    );
  }

  const pnlCmp = compareDecimalStrings(account.floating_pnl, '0');
  const pnlTone = pnlCmp > 0 ? 'pos' : pnlCmp < 0 ? 'neg' : 'flat';
  const PnlIcon = pnlCmp > 0 ? TrendingUp : pnlCmp < 0 ? TrendingDown : Minus;

  const mcPercent = rules?.margin_call_level
    ? formatMarginLevelPercent(rules.margin_call_level)
    : null;
  const soPercent = rules?.stop_out_level
    ? formatMarginLevelPercent(rules.stop_out_level)
    : null;

  const ch = rules?.challenge;

  return (
    <section className="trade-account-strip" aria-label="Account summary">
      <div className="trade-kpi-grid">
        <div className="trade-kpi-cell">
          <span className="trade-kpi-label">Balance</span>
          <span className="trade-kpi-val tabular">
            {formatMoney(account.balance, account.currency)}
          </span>
        </div>
        <div className="trade-kpi-cell">
          <span className="trade-kpi-label">Equity</span>
          <span className="trade-kpi-val tabular">
            {formatMoney(account.equity, account.currency)}
          </span>
        </div>
        <div className="trade-kpi-cell">
          <span className="trade-kpi-label">Floating P&amp;L</span>
          <span className={`trade-kpi-val tabular pnl-${pnlTone}`}>
            <PnlIcon size={12} strokeWidth={2} aria-hidden="true" />
            <span>{formatMoney(account.floating_pnl, account.currency, { signed: true })}</span>
          </span>
        </div>
        <div className="trade-kpi-cell">
          <span className="trade-kpi-label">Used Margin</span>
          <span className="trade-kpi-val tabular">
            {formatMoney(account.used_margin, account.currency)}
          </span>
        </div>
        <div className="trade-kpi-cell">
          <span className="trade-kpi-label">Free Margin</span>
          <span className="trade-kpi-val tabular">
            {formatMoney(account.free_margin, account.currency)}
          </span>
        </div>
        <div className="trade-kpi-cell">
          <span className="trade-kpi-label">Margin Level</span>
          <span className="trade-kpi-val tabular">
            {formatMarginLevelPercent(account.margin_level)}
          </span>
        </div>
      </div>

      <div className="trade-chip-row">
        {account.margin_call_active && (
          <span
            className="trade-chip chip-warn"
            title={`Margin call active${mcPercent ? ` (< ${mcPercent})` : ''}`}
          >
            <AlertTriangle size={11} aria-hidden="true" />
            <span>Margin Call{mcPercent ? ` ${mcPercent}` : ''}</span>
          </span>
        )}
        {rules?.stop_out_enabled && soPercent && (
          <span
            className="trade-chip chip-neutral"
            title={`Stop-out threshold: ${soPercent} (${rules.stop_out_order ?? 'largest_loss_first'})`}
          >
            <ShieldAlert size={11} aria-hidden="true" />
            <span>SO {soPercent}</span>
          </span>
        )}
        {account.risk_locked && (
          <span
            className="trade-chip chip-error"
            title={account.risk_lock_reason ?? 'Account locked by risk rule'}
          >
            <Lock size={11} aria-hidden="true" />
            <span>Risk Lock{account.risk_lock_reason ? `: ${account.risk_lock_reason}` : ''}</span>
          </span>
        )}
        {ch?.enabled && (
          <span
            className={`trade-chip ${
              account.challenge_status === 'passed'
                ? 'chip-ok'
                : account.challenge_status === 'failed'
                  ? 'chip-error'
                  : 'chip-accent'
            }`}
            title={
              ch.reason ??
              `Target: ${ch.profit_target ?? '—'}${ch.profit_target_is_percent ? '%' : ` ${account.currency}`} · Trading days: ${ch.trading_days_done}/${ch.min_trading_days}`
            }
          >
            <Trophy size={11} aria-hidden="true" />
            <span>
              Challenge {account.challenge_status}
              {ch.profit_target
                ? ` · ${ch.profit_achieved}/${ch.profit_target}${ch.profit_target_is_percent ? '%' : ''}`
                : ''}
            </span>
          </span>
        )}
        <span
          className={`trade-chip ${account.ambiguous_fills > 0 ? 'chip-warn' : 'chip-neutral'}`}
          title={`Ambiguous intrabar SL/TP fills: ${account.ambiguous_fills}. When a 1m bar crosses both SL and TP cleanly without tick order, engine applies the configured intrabar policy (${rules?.account_mode ?? 'hedging'}).`}
        >
          <span>Ambiguous fills: {account.ambiguous_fills}</span>
        </span>
      </div>
    </section>
  );
});
