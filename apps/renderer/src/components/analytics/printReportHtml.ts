import type {
  PositionSchema,
  SessionAnalyticsResponse,
  SessionReviewRecord,
  TradeJournalEntry,
} from '@kandeladesk/shared-types';
import { formatUtcInTimeZone } from '../../utils/timezone';

function escapeHtml(raw: string | null | undefined): string {
  const s = String(raw ?? '');
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface BuildPdfReportHtmlParams {
  analytics: SessionAnalyticsResponse;
  trades: readonly PositionSchema[];
  journalEntries: readonly TradeJournalEntry[];
  review: SessionReviewRecord | null;
  includeJournalNotes: boolean;
  includeScreenshots: boolean;
  screenshotDataUrls: ReadonlyMap<string, string>;
  equityChartDataUrl: string | null;
  breakdownChartDataUrl: string | null;
  displayTimezone: string;
}

export function buildPdfReportHtml(params: BuildPdfReportHtmlParams): string {
  const {
    analytics,
    trades,
    journalEntries,
    review,
    includeJournalNotes,
    includeScreenshots,
    screenshotDataUrls,
    equityChartDataUrl,
    breakdownChartDataUrl,
    displayTimezone,
  } = params;
  const { summary: s, risk: r } = analytics;
  const currency = analytics.currency || s.currency || 'USD';
  const entryMap = new Map(journalEntries.map((e) => [e.position_id, e]));

  const statRows = [
    ['Net P&L', `${s.net_pnl} ${currency} (${s.return_percent}%)`],
    ['Gross P&L', `${s.gross_pnl} ${currency}`],
    ['Total Trades', `${s.total_trades} (${s.winning_trades}W / ${s.losing_trades}L / ${s.breakeven_trades}BE)`],
    ['Win Rate', `${s.win_rate_percent}%`],
    ['Profit Factor', s.profit_factor_display],
    ['Expectancy', `${s.expectancy_money} ${currency} / ${s.expectancy_r ?? 'n/a'} R`],
    ['Payoff Ratio', s.payoff_ratio_display],
    ['Avg Win / Loss', `${s.avg_win ?? 'n/a'} / ${s.avg_loss ?? 'n/a'}`],
    ['Max Drawdown', `${r.max_drawdown_money} ${currency} (${r.max_drawdown_percent}%)`],
    [
      'Sharpe / Sortino',
      `${r.sharpe_display} / ${r.sortino_display}${r.sharpe_sortino_approximate ? ' (Approx)' : ''}`,
    ],
    ['Exposure / Avg Hold', `${s.exposure_percent}% (${Math.round(s.avg_hold_seconds / 60)}m avg)`],
    ['Total Costs', `${s.costs?.total_costs ?? '0.00'} ${currency} (${s.costs?.share_of_gross_pnl_percent ?? 'n/a'}% of gross)`],
  ];

  const tradesHtml = trades
    .map((tr) => {
      const openDisp = formatUtcInTimeZone(tr.open_time, displayTimezone, { includeSeconds: false });
      const closeDisp = formatUtcInTimeZone(tr.close_time ?? tr.open_time, displayTimezone, {
        includeSeconds: false,
      });
      const net = Number(tr.net_realized_pnl);
      const cls = net >= 0 ? 'pos' : 'neg';
      return `<tr>
        <td>${escapeHtml(tr.id)}</td>
        <td>${escapeHtml(tr.side.toUpperCase())}</td>
        <td>${escapeHtml(tr.initial_volume)}</td>
        <td>${escapeHtml(openDisp)}</td>
        <td>${escapeHtml(closeDisp)}</td>
        <td>${escapeHtml(tr.open_price)}</td>
        <td>${escapeHtml(tr.close_price ?? '')}</td>
        <td>${escapeHtml(tr.close_reason ?? 'manual')}</td>
        <td class="${cls}">${escapeHtml(tr.net_realized_pnl)}</td>
        <td>${escapeHtml(tr.r_multiple ?? '—')}</td>
      </tr>`;
    })
    .join('');

  const journalHtml = includeJournalNotes
    ? journalEntries
        .map((j) => {
          const trade = trades.find((t) => t.id === j.position_id);
          const shots = j.screenshots ?? [];
          const tags = j.tags ?? [];
          const mistakes = j.mistakes ?? [];
          const shotsHtml = includeScreenshots
            ? shots
                .map((shot) => {
                  const dataUrl = screenshotDataUrls.get(shot.id);
                  if (!dataUrl) return '';
                  return `<figure class="shot-card">
                    <img src="${dataUrl}" alt="${escapeHtml(shot.caption || shot.filename)}" />
                    <figcaption>${escapeHtml(shot.caption || shot.filename)}</figcaption>
                  </figure>`;
                })
                .join('')
            : '';
          return `<div class="journal-card">
            <div class="journal-card-head">
              <strong>Position ${escapeHtml(j.position_id)}</strong>
              <span>${trade ? `${escapeHtml(trade.side.toUpperCase())} ${escapeHtml(trade.initial_volume)} lots · ${escapeHtml(trade.net_realized_pnl)} ${escapeHtml(currency)}` : ''}</span>
            </div>
            <div class="journal-meta">
              ${j.setup_label ? `<span>Setup: <b>${escapeHtml(j.setup_label)}</b></span>` : ''}
              ${j.emotion ? `<span>Emotion: <b>${escapeHtml(j.emotion)}</b></span>` : ''}
              ${j.confidence_rating ? `<span>Confidence: <b>${j.confidence_rating}/5</b></span>` : ''}
              ${tags.length > 0 ? `<span>Tags: ${tags.map((t) => `#${escapeHtml(t)}`).join(' ')}</span>` : ''}
              ${mistakes.length > 0 ? `<span>Mistakes: ${mistakes.map((m) => escapeHtml(m)).join(', ')}</span>` : ''}
            </div>
            ${j.note ? `<p class="journal-note">${escapeHtml(j.note)}</p>` : ''}
            ${shotsHtml ? `<div class="shots-row">${shotsHtml}</div>` : ''}
          </div>`;
        })
        .join('')
    : '';

  const periodStr =
    analytics.period_start_utc && analytics.period_end_utc
      ? `${formatUtcInTimeZone(analytics.period_start_utc, displayTimezone)} → ${formatUtcInTimeZone(
          analytics.period_end_utc,
          displayTimezone,
        )}`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>KandelaDesk Report — ${escapeHtml(analytics.session_name ?? analytics.strategy_name ?? 'Session')}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: "Plus Jakarta Sans Variable", "Inter", Arial, sans-serif;
    font-variant-numeric: tabular-nums;
    background: #ffffff;
    color: #171622;
    font-size: 11px;
    line-height: 1.45;
  }
  .header {
    border-bottom: 2px solid #0f172a;
    padding-bottom: 10px;
    margin-bottom: 14px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
  }
  .header h1 { margin: 0 0 3px; font-size: 18px; }
  .sub { color: #475569; font-size: 10px; }
  h2 {
    margin: 14px 0 8px;
    font-size: 13px;
    border-bottom: 1px solid #cbd5e1;
    padding-bottom: 3px;
    page-break-after: avoid;
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .kpi-card {
    border: 1px solid #cbd5e1;
    border-radius: 5px;
    padding: 7px 9px;
    background: #f8fafc;
  }
  .kpi-label { color: #475569; font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi-val { font-weight: 700; font-size: 12px; margin-top: 2px; }
  .chart-box { margin: 10px 0; border: 1px solid #cbd5e1; border-radius: 5px; padding: 8px; background: #ffffff; page-break-inside: avoid; }
  .chart-box img { width: 100%; height: auto; display: block; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 10px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 4px 6px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; color: #334155; }
  .pos { color: #059669; font-weight: 600; }
  .neg { color: #dc2626; font-weight: 600; }
  .review-box { border: 1px solid #cbd5e1; background: #f8fafc; border-radius: 5px; padding: 8px 10px; margin-bottom: 10px; }
  .journal-card { border: 1px solid #cbd5e1; border-radius: 5px; padding: 8px 10px; margin-bottom: 8px; page-break-inside: avoid; }
  .journal-card-head { display: flex; justify-content: space-between; margin-bottom: 4px; }
  .journal-meta { display: flex; flex-wrap: wrap; gap: 10px; color: #475569; font-size: 10px; margin-bottom: 4px; }
  .journal-note { margin: 4px 0 0; white-space: pre-wrap; }
  .shots-row { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 6px; }
  .shot-card { margin: 0; border: 1px solid #e2e8f0; border-radius: 4px; padding: 4px; }
  .shot-card img { width: 100%; height: auto; display: block; }
  .shot-card figcaption { font-size: 9px; color: #64748b; margin-top: 2px; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${escapeHtml(analytics.session_name ?? analytics.strategy_name ?? 'Session Report')}</h1>
      <div class="sub">
        Strategy: <strong>${escapeHtml(analytics.strategy_name ?? '—')}</strong> ·
        Symbol: <strong>${escapeHtml(analytics.symbol ?? '—')}</strong> ·
        Status: ${escapeHtml(analytics.status ?? '—')} ·
        Timezone: ${escapeHtml(displayTimezone)}
      </div>
      ${periodStr ? `<div class="sub">Period: ${escapeHtml(periodStr)}</div>` : ''}
    </div>
    <div class="sub">KandelaDesk Report</div>
  </div>

  <h2>Performance Summary</h2>
  <div class="kpi-grid">
    ${statRows
      .map(
        ([lbl, val]) => `<div class="kpi-card">
          <div class="kpi-label">${escapeHtml(lbl)}</div>
          <div class="kpi-val">${escapeHtml(val)}</div>
        </div>`,
      )
      .join('')}
  </div>

  ${
    equityChartDataUrl
      ? `<h2>Equity Curve</h2><div class="chart-box"><img src="${equityChartDataUrl}" alt="Equity Curve" /></div>`
      : ''
  }
  ${
    breakdownChartDataUrl
      ? `<h2>Performance Breakdown</h2><div class="chart-box"><img src="${breakdownChartDataUrl}" alt="Breakdown Chart" /></div>`
      : ''
  }

  ${
    review && (review.note || review.rating)
      ? `<h2>Session Review</h2>
      <div class="review-box">
        <div><strong>Rating:</strong> ${review.rating ? `${review.rating} / 5` : 'Unrated'}</div>
        ${review.note ? `<p style="white-space:pre-wrap;margin:4px 0 0;">${escapeHtml(review.note)}</p>` : ''}
      </div>`
      : ''
  }

  <h2>Closed Trades (${trades.length})</h2>
  ${
    trades.length === 0
      ? '<p class="sub">No closed trades recorded.</p>'
      : `<table>
          <thead>
            <tr>
              <th>ID</th><th>Side</th><th>Lots</th><th>Open</th><th>Close</th>
              <th>Entry</th><th>Exit</th><th>Reason</th><th>Net P&amp;L</th><th>R</th>
            </tr>
          </thead>
          <tbody>${tradesHtml}</tbody>
        </table>`
  }

  ${
    includeJournalNotes && entryMap.size > 0
      ? `<h2>Trade Journal Annotations (${journalEntries.length})</h2>${journalHtml}`
      : ''
  }
</body>
</html>`;
}
