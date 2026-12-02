import { Check, Edit3, Pause, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { AlertStoreState } from '../../../alerts/types';
import { formatUtcInTimeZone } from '../../../utils/timezone';

interface AlertsTabProps {
  alerts: AlertStoreState;
  displayTimezone: string;
  onCreateAlert: () => void;
  onEditRule: (ruleId: string) => void;
  onSelectRule: (ruleId: string) => void;
  onToggleRule: (ruleId: string) => void;
  onDeleteRule: (ruleId: string) => void;
  onAckAll: (clearAll?: boolean) => void;
}

export function AlertsTab({
  alerts,
  displayTimezone,
  onCreateAlert,
  onEditRule,
  onSelectRule,
  onToggleRule,
  onDeleteRule,
  onAckAll,
}: AlertsTabProps) {
  const [subTab, setSubTab] = useState<'rules' | 'log'>('rules');
  const readOnly = alerts.readOnly;

  return (
    <div className="objects-tab-wrap">
      <div className="objects-toolbar">
        <div className="objects-toolbar-left">
          <button
            type="button"
            className={`btn btn-compact ${subTab === 'rules' ? 'btn-primary' : ''}`}
            onClick={() => setSubTab('rules')}
          >
            Rules ({alerts.rules.length})
          </button>
          <button
            type="button"
            className={`btn btn-compact ${subTab === 'log' ? 'btn-primary' : ''}`}
            onClick={() => setSubTab('log')}
          >
            Log ({alerts.events.length}
            {alerts.unacknowledgedCount > 0 ? ` · ${alerts.unacknowledgedCount}` : ''})
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={readOnly}
            onClick={onCreateAlert}
          >
            <Plus size={12} aria-hidden="true" />
            <span>New Alert</span>
          </button>
        </div>

        <div className="objects-toolbar-right">
          {subTab === 'log' && (
            <>
              <button
                type="button"
                className="btn btn-compact"
                disabled={readOnly || alerts.unacknowledgedCount === 0}
                onClick={() => onAckAll(false)}
              >
                <Check size={12} aria-hidden="true" />
                <span>Mark Read</span>
              </button>
              <button
                type="button"
                className="btn btn-compact"
                disabled={readOnly || alerts.events.length === 0}
                onClick={() => onAckAll(true)}
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>Clear Log</span>
              </button>
            </>
          )}
        </div>
      </div>

      {subTab === 'rules' ? (
        alerts.rules.length === 0 ? (
          <div className="bottom-dock-empty">
            <span>
              No alerts configured for this chart. Use Alerts (Alt+Shift+A) or right-click a price level.
            </span>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="dock-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Condition</th>
                  <th>Target</th>
                  <th>Mode</th>
                  <th>Status</th>
                  <th>Fired</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {alerts.rules.map((r) => (
                  <tr
                    key={r.id}
                    className={alerts.selectedRuleId === r.id ? 'selected-row' : ''}
                    onClick={() => onSelectRule(r.id)}
                  >
                    <td>
                      <span
                        className="indicator-legend-dot"
                        style={{ backgroundColor: r.color || '#f59e0b', marginRight: 6 }}
                      />
                      {r.name}
                    </td>
                    <td>{r.condition.replace(/_/g, ' ')}</td>
                    <td className="tabular">
                      {r.target_kind === 'value' ? r.threshold : 'Indicator'}
                    </td>
                    <td>{r.trigger_mode.replace(/_/g, ' ')}</td>
                    <td>
                      <span className="badge">
                        {r.enabled
                          ? 'Active'
                          : r.triggered_count > 0 && r.trigger_mode === 'once_only'
                            ? 'Triggered'
                            : 'Paused'}
                      </span>
                    </td>
                    <td className="tabular">{r.triggered_count}</td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={readOnly}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleRule(r.id);
                          }}
                          aria-label={r.enabled ? `Dock pause ${r.name}` : `Dock enable ${r.name}`}
                          title={r.enabled ? 'Pause' : 'Enable / Re-arm'}
                        >
                          {r.enabled ? (
                            <Pause size={12} aria-hidden="true" />
                          ) : r.triggered_count > 0 && r.trigger_mode === 'once_only' ? (
                            <RotateCcw size={12} aria-hidden="true" />
                          ) : (
                            <Play size={12} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={readOnly}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditRule(r.id);
                          }}
                          aria-label={`Dock edit ${r.name}`}
                          title="Edit"
                        >
                          <Edit3 size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={readOnly}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteRule(r.id);
                          }}
                          aria-label={`Dock delete ${r.name}`}
                          title="Delete"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : alerts.events.length === 0 ? (
        <div className="bottom-dock-empty">
          <span>No triggered alert events yet.</span>
        </div>
      ) : (
        <div className="table-scroll">
          <table className="dock-table">
            <thead>
              <tr>
                <th>Bar Time</th>
                <th>Rule</th>
                <th>Trigger Px</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {alerts.events.map((ev) => (
                <tr key={ev.id} className={!ev.acknowledged ? 'selected-row' : ''}>
                  <td className="tabular">
                    {formatUtcInTimeZone(ev.bar_time_utc, displayTimezone, { includeSeconds: true })}
                  </td>
                  <td>{ev.rule_name}</td>
                  <td className="tabular">{ev.trigger_price}</td>
                  <td>{ev.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
