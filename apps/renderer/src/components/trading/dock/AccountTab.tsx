import { ShieldAlert, Trophy } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  AccountStateSchema,
  TradingEventItem,
  TradingRulesStateSchema,
} from '@trading-astra/shared-types';
import { formatReplayClockDisplay } from '../../../replay/replayDateUtils';
import {
  compareDecimalStrings,
  formatMarginLevelPercent,
  formatMoney,
} from '../../../trading/decimalMath';

interface AccountTabProps {
  account: AccountStateSchema | null;
  rules: TradingRulesStateSchema | null;
  events: readonly TradingEventItem[];
  displayTimezone: string;
}

type EventCategoryFilter = 'all' | 'orders' | 'closures' | 'risk' | 'challenge';

function matchesCategory(evType: string, filter: EventCategoryFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'orders') {
    return (
      evType.startsWith('order_') || evType === 'orders_linked'
    );
  }
  if (filter === 'closures') return evType === 'position_closed';
  if (filter === 'risk') {
    return (
      evType.includes('margin') ||
      evType === 'stop_out' ||
      evType.includes('risk')
    );
  }
  if (filter === 'challenge') return evType.startsWith('challenge_');
  return true;
}

export function AccountTab({
  account,
  rules,
  events,
  displayTimezone,
}: AccountTabProps) {
  const [eventFilter, setEventFilter] = useState<EventCategoryFilter>('all');
  const [eventSearch, setEventSearch] = useState('');

  const filteredEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    return [...events]
      .reverse()
      .filter((ev) => {
        if (!matchesCategory(ev.type, eventFilter)) return false;
        if (!q) return true;
        const payloadStr = JSON.stringify(ev.payload ?? {}).toLowerCase();
        return ev.type.toLowerCase().includes(q) || payloadStr.includes(q);
      });
  }, [events, eventFilter, eventSearch]);

  if (!account) {
    return <div className="dock-state-empty">No trading account attached yet.</div>;
  }

  const ccy = account.currency;
  const netCmp = compareDecimalStrings(account.net_realized_pnl, '0');
  const floatCmp = compareDecimalStrings(account.floating_pnl, '0');
  const risk = rules?.risk;
  const challenge = rules?.challenge;

  return (
    <div className="dock-account-layout">
      {/* Account Summary & Full Cost Breakdown */}
      <div className="dock-account-cards">
        <section className="dock-info-card" aria-label="Account snapshot and totals">
          <h4>Account Snapshot &amp; Totals</h4>
          <div className="dock-kv-grid tabular">
            <div><span>Starting Balance</span><strong>{formatMoney(rules?.starting_balance, ccy)}</strong></div>
            <div><span>Balance</span><strong>{formatMoney(account.balance, ccy)}</strong></div>
            <div><span>Equity</span><strong>{formatMoney(account.equity, ccy)}</strong></div>
            <div>
              <span>Floating P&amp;L</span>
              <strong className={floatCmp >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                {formatMoney(account.floating_pnl, ccy, { signed: true })}
              </strong>
            </div>
            <div><span>Used Margin</span><strong>{formatMoney(account.used_margin, ccy)}</strong></div>
            <div><span>Free Margin</span><strong>{formatMoney(account.free_margin, ccy)}</strong></div>
            <div><span>Margin Level</span><strong>{formatMarginLevelPercent(account.margin_level)}</strong></div>
            <div><span>Mode / Leverage</span><strong>{account.mode} · 1:{account.leverage}</strong></div>
            <div><span>Gross Realized</span><strong>{formatMoney(account.gross_realized_pnl, ccy, { signed: true })}</strong></div>
            <div><span>Commission Total</span><strong>{formatMoney(account.commission_total, ccy)}</strong></div>
            <div><span>Swap Total</span><strong>{formatMoney(account.swap_total, ccy, { signed: true })}</strong></div>
            <div><span>Spread Cost Total</span><strong>{formatMoney(account.spread_cost_total, ccy)}</strong></div>
            <div><span>Slippage Cost Total</span><strong>{formatMoney(account.slippage_cost_total, ccy)}</strong></div>
            <div>
              <span>Net Realized</span>
              <strong className={netCmp >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                {formatMoney(account.net_realized_pnl, ccy, { signed: true })}
              </strong>
            </div>
            <div>
              <span>Ambiguous Fills</span>
              <strong className={account.ambiguous_fills > 0 ? 'pnl-warn' : undefined}>
                {account.ambiguous_fills}
              </strong>
            </div>
          </div>
        </section>

        <section className="dock-info-card" aria-label="Risk, Margin Safety and Challenge Status">
          <h4>
            <ShieldAlert size={13} aria-hidden="true" /> Margin Safety &amp; Risk Rules
          </h4>
          <div className="dock-kv-grid tabular">
            <div>
              <span>Margin Call</span>
              <strong>
                {rules?.margin_call_enabled
                  ? `${formatMarginLevelPercent(rules.margin_call_level)} (${account.margin_call_active ? 'ACTIVE' : 'OK'})`
                  : 'Off'}
              </strong>
            </div>
            <div>
              <span>Stop-Out</span>
              <strong>
                {rules?.stop_out_enabled
                  ? `${formatMarginLevelPercent(rules.stop_out_level)} (${rules.stop_out_order ?? 'largest_loss_first'})`
                  : 'Off'}
              </strong>
            </div>
            <div>
              <span>Risk Status</span>
              <strong className={account.risk_locked ? 'pnl-neg' : 'pnl-pos'}>
                {account.risk_locked ? `Locked (${account.risk_lock_reason ?? 'Breached'})` : 'Active'}
              </strong>
            </div>
            {risk?.max_daily_loss && (
              <div>
                <span>Daily Loss ({risk.daily_loss_basis})</span>
                <strong>
                  {risk.daily_loss_used ?? '0.00'} / {risk.max_daily_loss}
                </strong>
              </div>
            )}
            {risk?.max_total_drawdown && (
              <div>
                <span>Drawdown ({risk.drawdown_mode})</span>
                <strong>
                  {risk.drawdown_used ?? '0.00'} / {risk.max_total_drawdown}
                  {risk.total_drawdown_is_percent ? '%' : ` ${ccy}`}
                </strong>
              </div>
            )}
            {risk?.max_open_positions != null && (
              <div>
                <span>Max Open Positions</span>
                <strong>
                  {risk.open_positions_count} / {risk.max_open_positions}
                </strong>
              </div>
            )}
          </div>

          <h4 style={{ marginTop: 8 }}>
            <Trophy size={13} aria-hidden="true" /> Challenge Progress
          </h4>
          {challenge?.enabled ? (
            <div className="dock-kv-grid tabular">
              <div>
                <span>Status</span>
                <strong>{challenge.status.toUpperCase()}</strong>
              </div>
              {challenge.profit_target && (
                <div>
                  <span>Profit Target</span>
                  <strong>
                    {challenge.profit_achieved} / {challenge.profit_target}
                    {challenge.profit_target_is_percent ? '%' : ` ${ccy}`}
                  </strong>
                </div>
              )}
              <div>
                <span>Trading Days</span>
                <strong>
                  {challenge.trading_days_done} / {challenge.min_trading_days} min
                </strong>
              </div>
              {challenge.max_total_loss && (
                <div>
                  <span>Max Loss</span>
                  <strong>
                    {challenge.total_loss_used ?? '0.00'} / {challenge.max_total_loss}
                    {challenge.total_loss_is_percent ? '%' : ` ${ccy}`}
                  </strong>
                </div>
              )}
            </div>
          ) : (
            <div className="trade-muted-note">Challenge evaluation disabled for this session.</div>
          )}
        </section>
      </div>

      {/* Trading Events Log */}
      <section className="dock-events-card" aria-label="Recent trading events log">
        <div className="dock-toolbar">
          <span className="trade-section-title">Trading Events ({filteredEvents.length})</span>
          <div className="dock-toolbar-actions">
            <select
              className="ticket-select-compact"
              aria-label="Filter trading events"
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value as EventCategoryFilter)}
            >
              <option value="all">All Events</option>
              <option value="orders">Orders &amp; Fills</option>
              <option value="closures">Closures</option>
              <option value="risk">Margin &amp; Risk</option>
              <option value="challenge">Challenge</option>
            </select>
            <input
              type="text"
              className="ticket-input"
              style={{ width: 150, height: 22 }}
              placeholder="Search events..."
              aria-label="Search trading events"
              value={eventSearch}
              onChange={(e) => setEventSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="dock-events-list">
          {filteredEvents.length === 0 ? (
            <div className="dock-state-empty">No trading events recorded matching filters.</div>
          ) : (
            filteredEvents.map((ev) => (
              <div key={ev.seq} className="dock-event-row tabular">
                <span className="badge">#{ev.seq}</span>
                <span className="dock-event-time">
                  {formatReplayClockDisplay(ev.bar_close_utc || ev.time_utc, displayTimezone)}
                </span>
                <strong className="dock-event-type">{ev.type}</strong>
                <span className="dock-event-detail">
                  {JSON.stringify(ev.payload ?? {})}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
