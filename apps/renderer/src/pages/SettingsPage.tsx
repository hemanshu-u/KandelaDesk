import type {
  DailyCandleAnchor,
  UpdateDailyCandleAnchorRequest,
} from '@trading-astra/shared-types';
import { AnchorControl } from '../components/AnchorControl';
import {
  COMMON_IANA_TIMEZONES,
  getTimeZoneDisplayLabel,
  listAvailableTimeZones,
} from '../utils/timezone';

interface SettingsPageProps {
  uiTheme: 'dark' | 'light';
  displayTimezone: string;
  dailyCandleAnchor: DailyCandleAnchor;
  onChangeUiTheme: (theme: 'dark' | 'light') => void;
  onChangeDisplayTimezone: (tz: string) => void;
  onToggleUtc: () => void;
  onChangeDailyAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
}

export function SettingsPage({
  uiTheme,
  displayTimezone,
  dailyCandleAnchor,
  onChangeUiTheme,
  onChangeDisplayTimezone,
  onToggleUtc,
  onChangeDailyAnchor,
}: SettingsPageProps) {
  const allZones = listAvailableTimeZones();
  const zoneOptions = allZones.includes(displayTimezone)
    ? allZones
    : [displayTimezone, ...COMMON_IANA_TIMEZONES];
  const isUtc = displayTimezone === 'UTC' || displayTimezone === 'Etc/UTC';

  return (
    <div className="stack-md">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Configure application theme, global display timezone, and daily candle boundaries.
          </p>
        </div>
        <span className="badge badge-ok">Persisted in SQLite</span>
      </div>

      <section className="card">
        <h2 className="card-title">Appearance Theme</h2>
        <div className="actions-row">
          <button
            type="button"
            className={`btn ${uiTheme === 'dark' ? 'btn-primary' : ''}`}
            onClick={() => onChangeUiTheme('dark')}
          >
            Dark Theme
          </button>
          <button
            type="button"
            className={`btn ${uiTheme === 'light' ? 'btn-primary' : ''}`}
            onClick={() => onChangeUiTheme('light')}
          >
            Light Theme
          </button>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title">Display Timezone</h2>
        <p className="muted-note" style={{ marginBottom: 10 }}>
          All timestamps remain UTC internally; this zone controls every table, crosshair, and chart
          axis label.
        </p>
        <div className="actions-row" style={{ flexWrap: 'wrap' }}>
          <button type="button" className={`btn ${isUtc ? 'btn-primary' : ''}`} onClick={onToggleUtc}>
            {isUtc ? 'Switch back to local TZ' : 'One-Click UTC Toggle'}
          </button>
          <select
            aria-label="Global display timezone setting"
            className="chart-select"
            value={displayTimezone}
            onChange={(e) => onChangeDisplayTimezone(e.target.value)}
          >
            {zoneOptions.map((tz) => (
              <option key={tz} value={tz}>
                {getTimeZoneDisplayLabel(tz)}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title">Daily Candle Anchor</h2>
        <p className="muted-note" style={{ marginBottom: 10 }}>
          Controls daily, weekly, monthly, and anchor-aligned intraday boundaries using DST-aware IANA
          timezones. Default NY 17:00 matches standard forex/gold settlement.
        </p>
        <AnchorControl value={dailyCandleAnchor} onChange={onChangeDailyAnchor} />
      </section>

      <section className="card">
        <h2 className="card-title">Open-Source Library Attribution</h2>
        <ul className="muted-note" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
          <li>
            <strong>TradingView Lightweight Charts™ (v5.3.0)</strong> — Apache-2.0 License.
            Interactive HTML5 canvas financial charts.
          </li>
          <li>
            <strong>DuckDB &amp; Apache Arrow / PyArrow</strong> — MIT &amp; Apache-2.0 Licenses.
            Embedded vectorized analytical SQL and Parquet storage.
          </li>
          <li>
            <strong>FastAPI, Pydantic, Electron, React, Vite</strong> — MIT Licenses.
          </li>
          <li>
            <strong>Lucide React (lucide-react)</strong> — ISC License. Original vector workspace icons.
          </li>
        </ul>
      </section>
    </div>
  );
}
