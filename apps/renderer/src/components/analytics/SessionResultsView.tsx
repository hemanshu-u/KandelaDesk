import {
  ArrowLeft,
  BarChart2,
  BookOpen,
  Copy,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  FileText,
  GitCompare,
  Layers,
  Receipt,
  RefreshCw,
  Search,
  Star,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  AnalyticsSettingsSchema,
  KandelaDesktopBridge,
  BreakdownBucket,
  JournalListResponse,
  JournalTagSuggestionsResponse,
  PositionSchema,
  SessionAnalyticsResponse,
  SessionDetailResponse,
  SessionRecord,
  TradeJournalEntry,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../../api/client';
import { formatMoney } from '../../trading/decimalMath';
import { saveTextReport } from '../../utils/exportDownload';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';
import { formatUtcInTimeZone } from '../../utils/timezone';
import {
  AnalyticsEquityDrawdownChart,
  CanvasBarChart,
  CanvasRollingLineChart,
  MonthlyReturnsGrid,
  type BarDatum,
  type ChartSnapshotHandle,
} from './AnalyticsCanvasCharts';
import { MarkdownLitePreview } from './MarkdownLitePreview';
import { buildPdfReportHtml } from './printReportHtml';
import { TradeJournalDrawer } from './TradeJournalDrawer';

export type ResultsTabId = 'overview' | 'trades' | 'breakdowns' | 'journal' | 'costs';

interface NormalizedTradeRow {
  positionId: string;
  symbol: string;
  side: string;
  volume: string;
  openTimeUtc: string;
  closeTimeUtc: string;
  openPrice: string;
  closePrice: string;
  grossPnl: string;
  commission: string;
  swap: string;
  spreadCost: string;
  slippageCost: string;
  netPnl: string;
  closeReason: string;
  rMultiple: string | null;
  maeMoney: string | null;
  mfeMoney: string | null;
  ambiguous: boolean;
  asPositionSchema: PositionSchema;
}

function formatDurationHuman(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
}

export interface SessionResultsViewProps {
  sessionId: string;
  apiClient: KandelaApiClient;
  bridge?: KandelaDesktopBridge;
  displayTimezone: string;
  uiTheme: 'dark' | 'light';
  activeReplayId?: string | null;
  isActiveSessionInChart?: boolean;
  onBack: () => void;
  onOpenChart?: (sessionId: string) => void;
  onDuplicate?: (session: SessionRecord) => void;
  onCompareSession?: (sessionId: string, strategyName: string) => void;
  onNotify: (variant: 'info' | 'warning' | 'error', title: string, detail?: string) => void;
}

export function SessionResultsView({
  sessionId,
  apiClient,
  bridge,
  displayTimezone,
  uiTheme,
  activeReplayId = null,
  isActiveSessionInChart = false,
  onBack,
  onOpenChart,
  onDuplicate,
  onCompareSession,
  onNotify,
}: SessionResultsViewProps) {
  const [activeTab, setActiveTab] = useState<ResultsTabId>('overview');
  const [unitMode, setUnitMode] = useState<'money' | 'percent'>('money');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sessionDetail, setSessionDetail] = useState<SessionDetailResponse | null>(null);
  const [analytics, setAnalytics] = useState<SessionAnalyticsResponse | null>(null);
  const [trades, setTrades] = useState<NormalizedTradeRow[]>([]);
  const [journalData, setJournalData] = useState<JournalListResponse>({
    session_id: sessionId,
    entries: [],
    review: null,
    hidden_count: 0,
  });
  const [suggestions, setSuggestions] = useState<JournalTagSuggestionsResponse>({
    tags: [],
    setups: [],
    emotions: [],
  });
  const [analyticsSettings, setAnalyticsSettings] = useState<AnalyticsSettingsSchema>({
    session_windows: [],
    mistakes_checklist: [],
    risk_free_rate_annual: '0',
  });

  // Filters shared between Trades and Journal tabs
  const [filterSearch, setFilterSearch] = useState('');
  const [filterResult, setFilterResult] = useState<'all' | 'win' | 'loss' | 'breakeven'>('all');
  const [filterTag, setFilterTag] = useState<string>('all');
  const [filterEmotion, setFilterEmotion] = useState<string>('all');
  const [filterSide, setFilterSide] = useState<'all' | 'buy' | 'sell'>('all');
  const [sortCol, setSortCol] = useState<'close' | 'net' | 'r' | 'lots'>('close');
  const [sortDesc, setSortDesc] = useState(true);
  const [highlightedPositionId, setHighlightedPositionId] = useState<string | null>(null);

  // Selected journal drawer + screenshot cache
  const [journalTargetId, setJournalTargetId] = useState<string | null>(null);
  const [shotDataUrls, setShotDataUrls] = useState<Record<string, string>>({});

  // Session review form state
  const [reviewNote, setReviewNote] = useState('');
  const [reviewRating, setReviewRating] = useState<number | null>(null);
  const [reviewTagsStr, setReviewTagsStr] = useState('');
  const [savingReview, setSavingReview] = useState(false);

  // Period sub-tab & PDF options
  const [periodView, setPeriodView] = useState<'daily' | 'weekly' | 'monthly' | 'grid'>('grid');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [pdfIncludeJournal, setPdfIncludeJournal] = useState(true);
  const [pdfIncludeShots, setPdfIncludeShots] = useState(true);
  const [exportBusy, setExportBusy] = useState(false);

  const eqChartSnapRef = useRef<ChartSnapshotHandle | null>(null);
  const distChartSnapRef = useRef<ChartSnapshotHandle | null>(null);

  const loadAll = useCallback(async () => {
    await Promise.resolve();
    setLoading(true);
    setError(null);
    try {
      const [detailRes, analyticsRes, journalRes, suggRes, cfgRes] = await Promise.all([
        apiClient.getSessionDetail(sessionId),
        apiClient.getSessionAnalytics(sessionId, 800),
        apiClient.listSessionJournal(sessionId),
        apiClient.getJournalTagSuggestions(),
        apiClient.getAnalyticsSettings(),
      ]);

      let normalizedTrades: NormalizedTradeRow[] = [];
      if (isActiveSessionInChart && activeReplayId) {
        const liveHist = await apiClient.getTradingHistory({
          replayId: activeReplayId,
          limit: 5000,
          includeOrders: false,
        });
        normalizedTrades = (liveHist.closed_positions ?? []).map((pos) => ({
          positionId: pos.id,
          symbol: pos.symbol,
          side: pos.side,
          volume: pos.initial_volume,
          openTimeUtc: pos.open_time,
          closeTimeUtc: pos.close_time ?? pos.open_time,
          openPrice: pos.open_price,
          closePrice: pos.close_price ?? pos.open_price,
          grossPnl: pos.gross_realized_pnl,
          commission: pos.commission,
          swap: pos.swap,
          spreadCost: pos.closed_spread_cost ?? '0.00',
          slippageCost: pos.closed_slippage_cost ?? '0.00',
          netPnl: pos.net_realized_pnl,
          closeReason: pos.close_reason ?? 'manual',
          rMultiple: pos.r_multiple ?? null,
          maeMoney: pos.mae_money ?? null,
          mfeMoney: pos.mfe_money ?? null,
          ambiguous: Boolean(pos.ambiguous),
          asPositionSchema: pos,
        }));
      } else {
        normalizedTrades = (detailRes.trades ?? []).map((tr) => ({
          positionId: tr.position_id,
          symbol: tr.symbol,
          side: tr.side,
          volume: tr.volume,
          openTimeUtc: tr.open_time_utc,
          closeTimeUtc: tr.close_time_utc,
          openPrice: tr.open_price,
          closePrice: tr.close_price,
          grossPnl: tr.gross_pnl,
          commission: tr.commission,
          swap: tr.swap,
          spreadCost: tr.spread_cost ?? '0.00',
          slippageCost: tr.slippage_cost ?? '0.00',
          netPnl: tr.net_pnl,
          closeReason: tr.close_reason,
          rMultiple: tr.r_multiple ?? null,
          maeMoney: tr.mae_money ?? null,
          mfeMoney: tr.mfe_money ?? null,
          ambiguous: Boolean(tr.ambiguous),
          asPositionSchema: {
            id: tr.position_id,
            symbol: tr.symbol,
            side: tr.side === 'sell' ? 'sell' : 'buy',
            status: 'closed',
            initial_volume: tr.volume,
            volume: tr.volume,
            open_price: tr.open_price,
            close_price: tr.close_price,
            open_time: tr.open_time_utc,
            close_time: tr.close_time_utc,
            sl: null,
            tp: null,
            commission: tr.commission,
            swap: tr.swap,
            gross_realized_pnl: tr.gross_pnl,
            net_realized_pnl: tr.net_pnl,
            floating_pnl: '0.00',
            close_reason: tr.close_reason as PositionSchema['close_reason'],
            r_multiple: tr.r_multiple ?? null,
            mae_money: tr.mae_money ?? null,
            mfe_money: tr.mfe_money ?? null,
            ambiguous: Boolean(tr.ambiguous),
            closed_spread_cost: tr.spread_cost ?? '0.00',
            closed_slippage_cost: tr.slippage_cost ?? '0.00',
          } as PositionSchema,
        }));
      }

      setSessionDetail(detailRes);
      setAnalytics(analyticsRes);
      setTrades(normalizedTrades);
      setJournalData(journalRes);
      setSuggestions(suggRes);
      setAnalyticsSettings(cfgRes);
      setReviewNote(journalRes.review?.note ?? '');
      setReviewRating(journalRes.review?.rating ?? null);
      setReviewTagsStr((journalRes.review?.tags ?? []).join(', '));
    } catch (err) {
      setError(
        err instanceof KandelaApiError || err instanceof Error
          ? err.message
          : 'Failed to load session results.',
      );
    } finally {
      setLoading(false);
    }
  }, [activeReplayId, apiClient, isActiveSessionInChart, sessionId]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void loadAll();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  // Fetch journal screenshot previews lazily
  useEffect(() => {
    const entries = journalData.entries ?? [];
    if (entries.length === 0) return;
    let cancelled = false;
    for (const entry of entries) {
      for (const shot of entry.screenshots ?? []) {
        if (shotDataUrls[shot.id]) continue;
        void apiClient
          .fetchScreenshotDataUrl(sessionId, entry.position_id, shot.id)
          .then((url) => {
            if (!cancelled) {
              setShotDataUrls((prev) => ({ ...prev, [shot.id]: url }));
            }
          })
          .catch(() => {
            // ignore missing image
          });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [apiClient, journalData.entries, sessionId, shotDataUrls]);

  const entryMap = useMemo(
    () => new Map((journalData.entries ?? []).map((e) => [e.position_id, e])),
    [journalData.entries],
  );

  const distinctTags = useMemo(() => {
    const s = new Set<string>();
    (journalData.entries ?? []).forEach((e) => (e.tags ?? []).forEach((t) => s.add(t)));
    return Array.from(s).sort();
  }, [journalData.entries]);

  const distinctEmotions = useMemo(() => {
    const s = new Set<string>();
    (journalData.entries ?? []).forEach((e) => {
      if (e.emotion) s.add(e.emotion);
    });
    return Array.from(s).sort();
  }, [journalData.entries]);

  const filteredTrades = useMemo(() => {
    const q = filterSearch.trim().toLowerCase();
    const out = trades.filter((t) => {
      const net = Number(t.netPnl);
      if (filterResult === 'win' && !(net > 0)) return false;
      if (filterResult === 'loss' && !(net < 0)) return false;
      if (filterResult === 'breakeven' && net !== 0) return false;
      if (filterSide !== 'all' && t.side !== filterSide) return false;
      const j = entryMap.get(t.positionId);
      if (filterTag !== 'all' && (!j || !(j.tags ?? []).includes(filterTag))) return false;
      if (filterEmotion !== 'all' && (!j || j.emotion !== filterEmotion)) return false;
      if (q) {
        const hay = [
          t.positionId,
          t.symbol,
          t.closeReason,
          j?.note ?? '',
          j?.setup_label ?? '',
          j?.emotion ?? '',
          ...(j?.tags ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      let cmp: number;
      if (sortCol === 'net') {
        cmp = Number(a.netPnl) - Number(b.netPnl);
      } else if (sortCol === 'r') {
        cmp = Number(a.rMultiple ?? -999999) - Number(b.rMultiple ?? -999999);
      } else if (sortCol === 'lots') {
        cmp = Number(a.volume) - Number(b.volume);
      } else {
        cmp = a.closeTimeUtc.localeCompare(b.closeTimeUtc);
      }
      return sortDesc ? -cmp : cmp;
    });
    return out;
  }, [
    entryMap,
    filterEmotion,
    filterResult,
    filterSearch,
    filterSide,
    filterTag,
    sortCol,
    sortDesc,
    trades,
  ]);

  const handleMarkerClick = useCallback((positionId: string) => {
    setHighlightedPositionId(positionId);
    setActiveTab('trades');
  }, []);

  const handleSaveSessionReview = async (e: FormEvent) => {
    e.preventDefault();
    setSavingReview(true);
    try {
      const parsedTags = reviewTagsStr
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const saved = await apiClient.upsertSessionReview(sessionId, {
        note: reviewNote,
        rating: reviewRating,
        clear_rating: reviewRating === null,
        tags: parsedTags,
      });
      setJournalData((prev) => ({ ...prev, review: saved }));
      onNotify('info', 'Review saved', 'Session review updated.');
    } catch (err) {
      onNotify('error', 'Failed to save review', err instanceof Error ? err.message : String(err));
    } finally {
      setSavingReview(false);
    }
  };

  const handleExportTradesCsv = async () => {
    setExportBusy(true);
    setExportMenuOpen(false);
    try {
      const csvText = await apiClient.exportSessionTradesCsv(sessionId);
      const name = `${(sessionDetail?.session.name ?? sessionId).replace(/\s+/g, '_')}_trades.csv`;
      const saved = await saveTextReport(bridge, name, csvText, 'csv');
      if (saved.ok && !saved.exportsCopyPath) {
        await apiClient.copyExportToAppFolder({ filename: name, content_text: csvText });
      }
      if (saved.ok) {
        onNotify('info', 'Trades CSV exported', saved.path ?? name);
      }
    } catch (err) {
      onNotify('error', 'CSV export failed', err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportEquityCsv = async () => {
    setExportBusy(true);
    setExportMenuOpen(false);
    try {
      const csvText = await apiClient.exportSessionEquityCsv(sessionId);
      const name = `${(sessionDetail?.session.name ?? sessionId).replace(/\s+/g, '_')}_equity.csv`;
      const saved = await saveTextReport(bridge, name, csvText, 'csv');
      if (saved.ok && !saved.exportsCopyPath) {
        await apiClient.copyExportToAppFolder({ filename: name, content_text: csvText });
      }
      if (saved.ok) {
        onNotify('info', 'Equity CSV exported', saved.path ?? name);
      }
    } catch (err) {
      onNotify('error', 'Equity export failed', err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportResultsJson = async () => {
    setExportBusy(true);
    setExportMenuOpen(false);
    try {
      const jsonText = await apiClient.exportSessionResultsJson(sessionId);
      const name = `${(sessionDetail?.session.name ?? sessionId).replace(/\s+/g, '_')}_results.json`;
      const saved = await saveTextReport(bridge, name, jsonText, 'json');
      if (saved.ok && !saved.exportsCopyPath) {
        await apiClient.copyExportToAppFolder({ filename: name, content_text: jsonText });
      }
      if (saved.ok) {
        onNotify('info', 'Results JSON exported', saved.path ?? name);
      }
    } catch (err) {
      onNotify('error', 'JSON export failed', err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportPdf = async () => {
    if (!analytics) return;
    setExportBusy(true);
    setExportMenuOpen(false);
    try {
      const shotUrlMap = new Map<string, string>();
      if (pdfIncludeJournal && pdfIncludeShots) {
        for (const entry of journalData.entries ?? []) {
          for (const s of entry.screenshots ?? []) {
            const url =
              shotDataUrls[s.id] ??
              (await apiClient.fetchScreenshotDataUrl(sessionId, entry.position_id, s.id));
            shotUrlMap.set(s.id, url);
          }
        }
      }
      const html = buildPdfReportHtml({
        analytics,
        trades: trades.map((t) => t.asPositionSchema),
        journalEntries: journalData.entries ?? [],
        review: journalData.review ?? null,
        includeJournalNotes: pdfIncludeJournal,
        includeScreenshots: pdfIncludeShots,
        screenshotDataUrls: shotUrlMap,
        equityChartDataUrl: eqChartSnapRef.current?.captureDataUrl() ?? null,
        breakdownChartDataUrl: distChartSnapRef.current?.captureDataUrl() ?? null,
        displayTimezone,
      });
      const pdfName = `${(sessionDetail?.session.name ?? sessionId).replace(/\s+/g, '_')}_report.pdf`;
      if (bridge && typeof bridge.exportPdfReport === 'function') {
        const res = await bridge.exportPdfReport(pdfName, html);
        if (res.ok) {
          onNotify('info', 'PDF Report Exported', res.path ?? pdfName);
        } else if (res.error) {
          onNotify('error', 'PDF export failed', res.error);
        }
      } else {
        // Fallback when opened outside Electron
        await saveTextReport(bridge, pdfName.replace('.pdf', '.html'), html, 'json');
      }
    } catch (err) {
      onNotify('error', 'PDF export failed', err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  if (loading && !analytics) {
    return (
      <div className="page-container">
        <div className="empty-state-box">Loading session analytics...</div>
      </div>
    );
  }

  if (error || !analytics || !sessionDetail) {
    return (
      <div className="page-container">
        <button type="button" className="btn btn-sm" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>Back</span>
        </button>
        <div className="banner banner-error" style={{ marginTop: 12 }}>
          {error ?? 'Unable to load analytics.'}
        </div>
      </div>
    );
  }

  const sess = sessionDetail.session;
  const s = analytics.summary;
  const r = analytics.risk;
  const currency = analytics.currency || s.currency || 'USD';
  const startBal = Number(s.starting_balance) || 1;
  const fmtSignedVal = (moneyStr: string, pctOverride?: string | null): string => {
    if (unitMode === 'percent') {
      if (pctOverride !== undefined && pctOverride !== null) {
        const n = Number(pctOverride);
        return `${n > 0 ? '+' : ''}${pctOverride}%`;
      }
      const pct = (Number(moneyStr) * 100) / startBal;
      return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
    }
    return formatMoney(moneyStr, currency, { signed: true });
  };

  const toBarData = (buckets: readonly BreakdownBucket[]): BarDatum[] =>
    buckets.map((b) => ({
      key: b.key,
      label: b.label,
      value:
        unitMode === 'percent'
          ? (Number(b.net_pnl) * 100) / startBal
          : Number(b.net_pnl),
      subLabel: `${b.trades} trades · ${b.win_rate_percent}% WR · PF ${b.profit_factor_display}`,
    }));

  const targetJournalTrade = journalTargetId
    ? trades.find((t) => t.positionId === journalTargetId)?.asPositionSchema ?? null
    : null;
  const targetJournalEntry = journalTargetId ? entryMap.get(journalTargetId) ?? null : null;

  return (
    <div className="page-container results-page" data-testid="session-results-page">
      <header className="results-header">
        <div className="results-header-left">
          <button type="button" className="btn btn-sm" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back</span>
          </button>
          <div>
            <div className="results-title-line">
              <h1>{sess.name}</h1>
              <span className="session-chip session-chip-strategy">{sess.strategy_name}</span>
              <span className="session-chip session-chip-symbol">{sess.symbol}</span>
              {isSyntheticSymbolLabel(sess.symbol) && (
                <span className="badge badge-warn" data-testid="results-synthetic-notice">
                  {SYNTHETIC_SAMPLE_NOTICE}
                </span>
              )}
              <span className={`badge ${analytics.read_only ? 'badge-accent' : 'badge-ok'}`}>
                {analytics.read_only ? 'Ended · Read-Only' : analytics.is_live ? 'Live · Rewind-Adjusted' : sess.status}
              </span>
            </div>
            <div className="muted-copy results-period-line">
              {formatUtcInTimeZone(sess.date_range_start_utc, displayTimezone, { includeSeconds: false })} →{' '}
              {formatUtcInTimeZone(sess.date_range_end_utc, displayTimezone, { includeSeconds: false })}{' '}
              ({displayTimezone})
            </div>
          </div>
        </div>

        <div className="results-header-actions">
          <div className="unit-toggle-group" role="group" aria-label="Display units">
            <button
              type="button"
              className={`btn btn-sm ${unitMode === 'money' ? 'btn-primary' : ''}`}
              onClick={() => setUnitMode('money')}
            >
              $ {currency}
            </button>
            <button
              type="button"
              className={`btn btn-sm ${unitMode === 'percent' ? 'btn-primary' : ''}`}
              onClick={() => setUnitMode('percent')}
            >
              % Return
            </button>
          </div>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void loadAll()}
            title="Refresh analytics"
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>

          {onOpenChart && (
            <button type="button" className="btn btn-sm" onClick={() => onOpenChart(sess.id)}>
              <Eye size={14} aria-hidden="true" />
              <span>{analytics.read_only ? 'View Chart' : 'Resume Chart'}</span>
            </button>
          )}

          {onDuplicate && (
            <button type="button" className="btn btn-sm" onClick={() => onDuplicate(sess)}>
              <Copy size={14} aria-hidden="true" />
              <span>Duplicate</span>
            </button>
          )}

          {onCompareSession && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onCompareSession(sess.id, sess.strategy_name)}
            >
              <GitCompare size={14} aria-hidden="true" />
              <span>Compare</span>
            </button>
          )}

          <div className="export-dropdown-wrap">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={exportBusy}
              onClick={() => setExportMenuOpen((p) => !p)}
              aria-expanded={exportMenuOpen}
            >
              <Download size={14} aria-hidden="true" />
              <span>{exportBusy ? 'Exporting...' : 'Export'}</span>
            </button>
            {exportMenuOpen && (
              <div className="export-menu-popover" role="menu" aria-label="Export options">
                <label className="checkbox-row export-opt-check">
                  <input
                    type="checkbox"
                    checked={pdfIncludeJournal}
                    onChange={(e) => setPdfIncludeJournal(e.target.checked)}
                  />
                  <span>PDF: include journal notes</span>
                </label>
                <label className="checkbox-row export-opt-check">
                  <input
                    type="checkbox"
                    checked={pdfIncludeShots}
                    disabled={!pdfIncludeJournal}
                    onChange={(e) => setPdfIncludeShots(e.target.checked)}
                  />
                  <span>PDF: include screenshots</span>
                </label>
                <div className="export-menu-sep" />
                <button
                  type="button"
                  className="export-menu-item"
                  onClick={() => void handleExportPdf()}
                >
                  <FileText size={14} aria-hidden="true" />
                  <span>Export PDF Report</span>
                </button>
                <button
                  type="button"
                  className="export-menu-item"
                  onClick={() => void handleExportTradesCsv()}
                >
                  <FileSpreadsheet size={14} aria-hidden="true" />
                  <span>CSV: All Closed Trades ({s.total_trades})</span>
                </button>
                <button
                  type="button"
                  className="export-menu-item"
                  onClick={() => void handleExportEquityCsv()}
                >
                  <FileSpreadsheet size={14} aria-hidden="true" />
                  <span>CSV: Equity Curve</span>
                </button>
                <button
                  type="button"
                  className="export-menu-item"
                  onClick={() => void handleExportResultsJson()}
                >
                  <FileJson size={14} aria-hidden="true" />
                  <span>JSON: Full Results</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <nav className="results-tabs-bar" aria-label="Results sections">
        {(
          [
            ['overview', 'Overview', BarChart2],
            ['trades', `Trades (${trades.length})`, Layers],
            ['breakdowns', 'Breakdowns', BarChart2],
            ['journal', `Journal (${(journalData.entries ?? []).length})`, BookOpen],
            ['costs', 'Costs & Execution', Receipt],
          ] as const
        ).map(([tabId, label, Icon]) => (
          <button
            key={tabId}
            type="button"
            className={`results-tab-btn ${activeTab === tabId ? 'active' : ''}`}
            onClick={() => setActiveTab(tabId)}
          >
            <Icon size={14} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {activeTab === 'overview' && (
        <div className="results-tab-body">
          <section className="results-stat-grid tabular" aria-label="Key Performance Statistics">
            <div className="kpi-card">
              <div className="metric-label">Net P&amp;L</div>
              <div className={`kpi-value ${Number(s.net_pnl) >= 0 ? 'pnl-pos' : 'pnl-neg'}`}>
                {fmtSignedVal(s.net_pnl, s.return_percent)}
              </div>
              <div className="kpi-sub">
                Gross: {formatMoney(s.gross_pnl, currency, { signed: true })} · Bal: {s.final_balance}
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">Trades &amp; Win Rate</div>
              <div className="kpi-value">
                {s.total_trades} · {s.win_rate_percent}%
              </div>
              <div className="kpi-sub">
                {s.winning_trades}W / {s.losing_trades}L / {s.breakeven_trades}BE ·{' '}
                {s.open_trades_count} open
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">Profit Factor / Payoff</div>
              <div className="kpi-value">
                {s.profit_factor_display} · {s.payoff_ratio_display}
              </div>
              <div className="kpi-sub">
                Avg W {s.avg_win ?? '—'} / Avg L {s.avg_loss ?? '—'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">Expectancy &amp; R</div>
              <div className={`kpi-value ${Number(s.expectancy_money) >= 0 ? 'pnl-pos' : 'pnl-neg'}`}>
                {formatMoney(s.expectancy_money, currency, { signed: true })} ·{' '}
                {s.expectancy_r ? `${s.expectancy_r}R` : 'n/a'}
              </div>
              <div className="kpi-sub">
                Best {s.best_r ?? 'n/a'}R / Worst {s.worst_r ?? 'n/a'}R ({s.r_trades_count} w/ SL)
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">Max Drawdown</div>
              <div className="kpi-value pnl-neg">
                {unitMode === 'percent'
                  ? `-${r.max_drawdown_percent}%`
                  : `-${r.max_drawdown_money} ${currency}`}
              </div>
              <div className="kpi-sub">
                Dur: {formatDurationHuman(r.max_drawdown_duration_seconds)} ·{' '}
                {r.is_recovered
                  ? `Recov: ${formatDurationHuman(r.max_drawdown_recovery_seconds ?? 0)}`
                  : 'Unrecovered'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">
                Sharpe / Sortino{' '}
                {r.sharpe_sortino_approximate && (
                  <span className="badge badge-warn" title={r.sharpe_sortino_note ?? ''}>
                    Approx
                  </span>
                )}
              </div>
              <div className="kpi-value">
                {r.sharpe_display} / {r.sortino_display}
              </div>
              <div className="kpi-sub" title={r.sharpe_sortino_method}>
                {r.sharpe_sortino_note ?? `${r.sharpe_sortino_days} days`}
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">Streaks &amp; Extremes</div>
              <div className="kpi-value">
                +{s.max_consecutive_wins}W / -{s.max_consecutive_losses}L
              </div>
              <div className="kpi-sub">
                Best {s.best_trade_net ?? '—'} · Worst {s.worst_trade_net ?? '—'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="metric-label">Hold Time &amp; Exposure</div>
              <div className="kpi-value">
                {formatDurationHuman(s.avg_hold_seconds)} · {s.exposure_percent}%
              </div>
              <div className="kpi-sub">
                In market: {formatDurationHuman(s.time_in_market_seconds)} · Amb:{' '}
                {s.ambiguous_fill_count}
              </div>
            </div>
          </section>

          <section className="card">
            <AnalyticsEquityDrawdownChart
              ref={eqChartSnapRef}
              points={analytics.series.equity_curve ?? []}
              markers={analytics.series.trade_markers ?? []}
              unitMode={unitMode}
              currency={currency}
              uiTheme={uiTheme}
              displayTimezone={displayTimezone}
              onSelectTrade={handleMarkerClick}
            />
          </section>

          <section className="analytics-two-col">
            <div className="card">
              <h3 className="card-title">Long vs Short Split</h3>
              <table className="analytics-mini-table tabular">
                <thead>
                  <tr>
                    <th>Side</th>
                    <th>Trades</th>
                    <th>Win Rate</th>
                    <th>PF</th>
                    <th>Expectancy</th>
                    <th>Net P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ['Long', s.long_split],
                      ['Short', s.short_split],
                    ] as const
                  ).map(([lbl, sp]) => (
                    <tr key={lbl}>
                      <td><strong>{lbl}</strong></td>
                      <td>{sp?.trades ?? 0}</td>
                      <td>{sp?.win_rate_percent ?? '0.00'}%</td>
                      <td>{sp?.profit_factor_display ?? 'n/a'}</td>
                      <td>{sp?.expectancy_money ?? '0.00'}</td>
                      <td className={Number(sp?.net_pnl ?? '0') >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                        {fmtSignedVal(sp?.net_pnl ?? '0.00')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 className="card-title" style={{ marginTop: 14 }}>
                MAE / MFE &amp; Daily Extremes
              </h3>
              <div className="mae-mfe-summary-grid tabular">
                <div>
                  <span className="metric-label">Avg / Max MAE</span>
                  <div>
                    {s.mae_mfe?.avg_mae_money ?? '—'} / {s.mae_mfe?.max_mae_money ?? '—'}
                  </div>
                </div>
                <div>
                  <span className="metric-label">Avg / Max MFE</span>
                  <div>
                    {s.mae_mfe?.avg_mfe_money ?? '—'} / {s.mae_mfe?.max_mfe_money ?? '—'}
                  </div>
                </div>
                <div>
                  <span className="metric-label">Best Day</span>
                  <div className="pnl-pos">
                    {r.best_day_date ? `${r.best_day_date} (${r.best_day_pnl})` : '—'}
                  </div>
                </div>
                <div>
                  <span className="metric-label">Worst Day</span>
                  <div className="pnl-neg">
                    {r.worst_day_date ? `${r.worst_day_date} (${r.worst_day_pnl})` : '—'}
                  </div>
                </div>
              </div>
            </div>

            <CanvasBarChart
              ref={distChartSnapRef}
              title="Trade P&L Distribution"
              uiTheme={uiTheme}
              unitSuffix={unitMode === 'percent' ? '%' : ''}
              data={(analytics.series.pnl_distribution ?? []).map((bin) => ({
                key: bin.label,
                label: bin.bin_start,
                value: bin.count,
                subLabel: `${bin.winners}W / ${bin.losers}L`,
              }))}
            />
          </section>

          <section className="analytics-two-col">
            <CanvasRollingLineChart
              title="Rolling Win Rate (%)"
              uiTheme={uiTheme}
              unitSuffix="%"
              strokeColor="#10b981"
              points={(analytics.series.rolling_metrics ?? []).map((pt) => ({
                label: `#${pt.trade_index}`,
                value: Number(pt.win_rate_percent),
              }))}
            />
            <CanvasRollingLineChart
              title={`Rolling Expectancy (${currency})`}
              uiTheme={uiTheme}
              strokeColor="#3b82f6"
              points={(analytics.series.rolling_metrics ?? []).map((pt) => ({
                label: `#${pt.trade_index}`,
                value: Number(pt.expectancy_money),
              }))}
            />
          </section>

          <section className="card">
            <div className="period-header-row">
              <h3 className="card-title">Periodic P&amp;L ({displayTimezone})</h3>
              <div className="unit-toggle-group">
                {(['grid', 'daily', 'weekly', 'monthly'] as const).map((pv) => (
                  <button
                    key={pv}
                    type="button"
                    className={`btn btn-xs ${periodView === pv ? 'btn-primary' : ''}`}
                    onClick={() => setPeriodView(pv)}
                  >
                    {pv === 'grid' ? 'Monthly Grid' : pv.charAt(0).toUpperCase() + pv.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {periodView === 'grid' ? (
              <MonthlyReturnsGrid
                rows={analytics.series.monthly_grid ?? []}
                unitMode={unitMode}
                currency={currency}
              />
            ) : (
              <div className="period-table-scroll">
                <table className="analytics-mini-table tabular">
                  <thead>
                    <tr>
                      <th>Period</th>
                      <th>Trades</th>
                      <th>Net P&amp;L</th>
                      <th>Return %</th>
                      <th>End Equity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      (periodView === 'daily'
                        ? analytics.series.daily_pnl
                        : periodView === 'weekly'
                          ? analytics.series.weekly_pnl
                          : analytics.series.monthly_pnl) ?? []
                    ).map((row) => (
                      <tr key={row.period}>
                        <td>{row.period}</td>
                        <td>{row.trades}</td>
                        <td className={Number(row.net_pnl) >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                          {row.net_pnl} {currency}
                        </td>
                        <td className={Number(row.return_percent) >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                          {row.return_percent}%
                        </td>
                        <td>{row.equity_end}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'trades' && (
        <div className="results-tab-body">
          <div className="results-filter-bar card">
            <div className="search-input-wrap">
              <Search size={14} aria-hidden="true" />
              <input
                type="text"
                className="search-input"
                value={filterSearch}
                onChange={(e) => setFilterSearch(e.target.value)}
                placeholder="Search ID, setup, notes, tags..."
              />
            </div>
            <select
              className="select-input select-input-sm"
              aria-label="Filter result"
              value={filterResult}
              onChange={(e) => setFilterResult(e.target.value as typeof filterResult)}
            >
              <option value="all">All Results</option>
              <option value="win">Winners</option>
              <option value="loss">Losers</option>
              <option value="breakeven">Breakeven</option>
            </select>
            <select
              className="select-input select-input-sm"
              aria-label="Filter side"
              value={filterSide}
              onChange={(e) => setFilterSide(e.target.value as typeof filterSide)}
            >
              <option value="all">All Sides</option>
              <option value="buy">Buy</option>
              <option value="sell">Sell</option>
            </select>
            <select
              className="select-input select-input-sm"
              aria-label="Filter tag"
              value={filterTag}
              onChange={(e) => setFilterTag(e.target.value)}
            >
              <option value="all">All Tags</option>
              {distinctTags.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </select>
            <select
              className="select-input select-input-sm"
              aria-label="Filter emotion"
              value={filterEmotion}
              onChange={(e) => setFilterEmotion(e.target.value)}
            >
              <option value="all">All Emotions</option>
              {distinctEmotions.map((em) => (
                <option key={em} value={em}>
                  {em}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleExportTradesCsv()}
            >
              <Download size={13} aria-hidden="true" />
              <span>Export All CSV</span>
            </button>
          </div>

          <div className="card results-trades-card">
            {filteredTrades.length === 0 ? (
              <div className="empty-state-box">No closed trades match current filters.</div>
            ) : (
              <table className="analytics-trades-table tabular">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Side</th>
                    <th onClick={() => { setSortCol('lots'); setSortDesc((p) => !p); }} className="sortable">
                      Lots
                    </th>
                    <th>Open ({displayTimezone})</th>
                    <th onClick={() => { setSortCol('close'); setSortDesc((p) => !p); }} className="sortable">
                      Close ({displayTimezone})
                    </th>
                    <th>Open Px</th>
                    <th>Close Px</th>
                    <th>Reason</th>
                    <th onClick={() => { setSortCol('r'); setSortDesc((p) => !p); }} className="sortable">
                      R
                    </th>
                    <th onClick={() => { setSortCol('net'); setSortDesc((p) => !p); }} className="sortable">
                      Net P&amp;L
                    </th>
                    <th>Journal</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTrades.map((t) => {
                    const j = entryMap.get(t.positionId);
                    const isHi = highlightedPositionId === t.positionId;
                    return (
                      <tr
                        key={t.positionId}
                        className={isHi ? 'row-highlighted' : ''}
                      >
                        <td>
                          {t.positionId}
                          {t.ambiguous && (
                            <span className="badge badge-warn" title="Ambiguous intrabar fill" style={{ marginLeft: 4 }}>
                              Amb
                            </span>
                          )}
                        </td>
                        <td className={t.side === 'buy' ? 'pnl-pos' : 'pnl-neg'}>
                          {t.side.toUpperCase()}
                        </td>
                        <td>{t.volume}</td>
                        <td>
                          {formatUtcInTimeZone(t.openTimeUtc, displayTimezone, { includeSeconds: false })}
                        </td>
                        <td>
                          {formatUtcInTimeZone(t.closeTimeUtc, displayTimezone, { includeSeconds: false })}
                        </td>
                        <td>{t.openPrice}</td>
                        <td>{t.closePrice}</td>
                        <td>{t.closeReason}</td>
                        <td>{t.rMultiple ?? '—'}</td>
                        <td className={Number(t.netPnl) >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                          {fmtSignedVal(t.netPnl)}
                        </td>
                        <td>
                          <button
                            type="button"
                            className={`btn btn-xs ${j ? 'btn-active-outline' : ''}`}
                            onClick={() => setJournalTargetId(t.positionId)}
                          >
                            <BookOpen size={12} aria-hidden="true" />
                            <span>
                              {j
                                ? (j.tags ?? []).length > 0
                                  ? `#${(j.tags ?? [])[0]}`
                                  : 'Annotated'
                                : 'Add Note'}
                            </span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {activeTab === 'breakdowns' && (
        <div className="results-tab-body">
          {s.total_trades === 0 ? (
            <div className="empty-state-box">No closed trades yet to break down.</div>
          ) : (
            <>
              <div className="analytics-two-col">
                <CanvasBarChart
                  title={`By Hour (${displayTimezone})`}
                  data={toBarData(analytics.breakdowns.by_hour ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title={`By Weekday (${displayTimezone})`}
                  data={toBarData(analytics.breakdowns.by_weekday ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title="By Trading Session (UTC Windows)"
                  data={toBarData(analytics.breakdowns.by_trading_session ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title="By Month"
                  data={toBarData(analytics.breakdowns.by_month ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title="By Close Reason"
                  data={toBarData(analytics.breakdowns.by_close_reason ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title="By Lot Size Bucket"
                  data={toBarData(analytics.breakdowns.by_lot_bucket ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title="By Holding Duration"
                  data={toBarData(analytics.breakdowns.by_holding_bucket ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
                <CanvasBarChart
                  title="By Trade Side"
                  data={toBarData(analytics.breakdowns.by_side ?? [])}
                  unitSuffix={unitMode === 'percent' ? '%' : ` ${currency}`}
                  uiTheme={uiTheme}
                />
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'journal' && (
        <div className="results-tab-body">
          <form onSubmit={(e) => void handleSaveSessionReview(e)} className="card form-stack">
            <div className="journal-note-header">
              <h3 className="card-title">Session-Level Review</h3>
              <div className="star-rating-row" role="group" aria-label="Session overall rating">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className={`icon-btn star-btn ${(reviewRating ?? 0) >= star ? 'active' : ''}`}
                    aria-label={`Session rate ${star} out of 5`}
                    onClick={() => setReviewRating((prev) => (prev === star ? null : star))}
                  >
                    <Star
                      size={16}
                      fill={(reviewRating ?? 0) >= star ? 'currentColor' : 'none'}
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>
            <div className="form-grid-2">
              <label className="field-label">
                <span>Session Review Notes (editable even when ended)</span>
                <textarea
                  className="text-input journal-textarea"
                  rows={3}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Summarize key lessons, rule adherence, and regime fit..."
                />
              </label>
              <label className="field-label">
                <span>Session Tags (comma separated)</span>
                <input
                  type="text"
                  className="text-input"
                  value={reviewTagsStr}
                  onChange={(e) => setReviewTagsStr(e.target.value)}
                  placeholder="trending, disciplined, london"
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={savingReview}
                  style={{ marginTop: 8, alignSelf: 'flex-start' }}
                >
                  {savingReview ? 'Saving...' : 'Save Session Review'}
                </button>
              </label>
            </div>
          </form>

          <div className="results-filter-bar card">
            <div className="search-input-wrap">
              <Search size={14} aria-hidden="true" />
              <input
                type="text"
                className="search-input"
                value={filterSearch}
                onChange={(e) => setFilterSearch(e.target.value)}
                placeholder="Filter trade journals..."
              />
            </div>
            <select
              className="select-input select-input-sm"
              aria-label="Journal result filter"
              value={filterResult}
              onChange={(e) => setFilterResult(e.target.value as typeof filterResult)}
            >
              <option value="all">All Results</option>
              <option value="win">Winners</option>
              <option value="loss">Losers</option>
            </select>
            <select
              className="select-input select-input-sm"
              aria-label="Journal tag filter"
              value={filterTag}
              onChange={(e) => setFilterTag(e.target.value)}
            >
              <option value="all">All Tags</option>
              {distinctTags.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </select>
            <select
              className="select-input select-input-sm"
              aria-label="Journal emotion filter"
              value={filterEmotion}
              onChange={(e) => setFilterEmotion(e.target.value)}
            >
              <option value="all">All Emotions</option>
              {distinctEmotions.map((em) => (
                <option key={em} value={em}>
                  {em}
                </option>
              ))}
            </select>
          </div>

          <div className="journal-cards-list">
            {filteredTrades.length === 0 ? (
              <div className="empty-state-box">No trades found for current journal filters.</div>
            ) : (
              filteredTrades.map((t) => {
                const j: TradeJournalEntry | undefined = entryMap.get(t.positionId);
                return (
                  <div key={t.positionId} className="card journal-feed-card">
                    <div className="journal-feed-head">
                      <div className="results-title-line">
                        <strong>{t.positionId}</strong>
                        <span className={`badge ${t.side === 'buy' ? 'badge-ok' : 'badge-danger'}`}>
                          {t.side.toUpperCase()} {t.volume}
                        </span>
                        <span className={Number(t.netPnl) >= 0 ? 'pnl-pos' : 'pnl-neg'}>
                          {fmtSignedVal(t.netPnl)}
                          {t.rMultiple ? ` (${t.rMultiple}R)` : ''}
                        </span>
                        {j?.setup_label && (
                          <span className="session-chip">{j.setup_label}</span>
                        )}
                        {j?.emotion && <span className="badge badge-neutral">{j.emotion}</span>}
                        {j?.confidence_rating && (
                          <span className="badge badge-accent">{j.confidence_rating}/5★</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setJournalTargetId(t.positionId)}
                      >
                        <BookOpen size={13} aria-hidden="true" />
                        <span>{j ? 'Edit Journal' : 'Annotate Trade'}</span>
                      </button>
                    </div>
                    {j ? (
                      <>
                        {((j.tags ?? []).length > 0 || (j.mistakes ?? []).length > 0) && (
                          <div className="journal-tags-chips" style={{ marginTop: 6 }}>
                            {(j.tags ?? []).map((tg) => (
                              <span key={tg} className="session-tag">
                                #{tg}
                              </span>
                            ))}
                            {(j.mistakes ?? []).map((m) => (
                              <span key={m} className="badge badge-warn">
                                {m}
                              </span>
                            ))}
                          </div>
                        )}
                        <div style={{ marginTop: 8 }}>
                          <MarkdownLitePreview content={j.note} />
                        </div>
                        {(j.screenshots ?? []).length > 0 && (
                          <div className="screenshot-thumb-grid" style={{ marginTop: 8 }}>
                            {(j.screenshots ?? []).map((sh) => (
                              <div key={sh.id} className="screenshot-thumb-card">
                                {shotDataUrls[sh.id] ? (
                                  <img
                                    src={shotDataUrls[sh.id]}
                                    alt={sh.caption || sh.filename}
                                    className="journal-inline-thumb"
                                  />
                                ) : (
                                  <div className="screenshot-thumb-loading">Loading...</div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="muted-copy" style={{ marginTop: 6 }}>
                        No journal entry yet.
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {activeTab === 'costs' && (
        <div className="results-tab-body">
          <div className="results-stat-grid tabular">
            <div className="kpi-card">
              <div className="metric-label">Total Trading Costs</div>
              <div className="kpi-value pnl-neg">
                {s.costs?.total_costs ?? '0.00'} {currency}
              </div>
              <div className="kpi-sub">
                Share of Gross P&amp;L:{' '}
                {s.costs?.share_of_gross_pnl_percent
                  ? `${s.costs.share_of_gross_pnl_percent}%`
                  : 'n/a'}
              </div>
            </div>
            <div className="kpi-card">
              <div className="metric-label">Commission</div>
              <div className="kpi-value">
                {s.costs?.commission ?? '0.00'} {currency}
              </div>
              <div className="kpi-sub">{s.costs?.commission_share_percent ?? '0.00'}% of total costs</div>
            </div>
            <div className="kpi-card">
              <div className="metric-label">Spread &amp; Slippage</div>
              <div className="kpi-value">
                {s.costs?.spread ?? '0.00'} / {s.costs?.slippage ?? '0.00'} {currency}
              </div>
              <div className="kpi-sub">
                Spread {s.costs?.spread_share_percent ?? '0.00'}% · Slip{' '}
                {s.costs?.slippage_share_percent ?? '0.00'}%
              </div>
            </div>
            <div className="kpi-card">
              <div className="metric-label">Net Swap &amp; Ambiguous</div>
              <div className="kpi-value">
                {s.costs?.swap ?? '0.00'} {currency}
              </div>
              <div className="kpi-sub">
                Swap drag {s.costs?.swap_share_percent ?? '0.00'}% · {s.ambiguous_fill_count} ambiguous fills
              </div>
            </div>
          </div>

          <CanvasBarChart
            title={`Cost Components (${currency})`}
            uiTheme={uiTheme}
            unitSuffix={` ${currency}`}
            data={[
              { key: 'commission', label: 'Commission', value: -Math.abs(Number(s.costs?.commission ?? '0')) },
              { key: 'spread', label: 'Spread', value: -Math.abs(Number(s.costs?.spread ?? '0')) },
              { key: 'slippage', label: 'Slippage', value: -Math.abs(Number(s.costs?.slippage ?? '0')) },
              { key: 'swap', label: 'Swap', value: Number(s.costs?.swap ?? '0') },
            ]}
          />
        </div>
      )}

      {journalTargetId && (
        <TradeJournalDrawer
          sessionId={sessionId}
          positionId={journalTargetId}
          trade={targetJournalTrade}
          currency={currency}
          displayTimezone={displayTimezone}
          initialEntry={targetJournalEntry}
          mistakesChecklist={analyticsSettings.mistakes_checklist ?? []}
          suggestions={suggestions}
          apiClient={apiClient}
          bridge={bridge}
          onSaved={(saved) => {
            setJournalData((prev) => {
              const curr = prev.entries ?? [];
              const exists = curr.some((e) => e.position_id === saved.position_id);
              const entries = exists
                ? curr.map((e) => (e.position_id === saved.position_id ? saved : e))
                : [...curr, saved];
              return { ...prev, entries };
            });
          }}
          onDeleted={(pid) => {
            setJournalData((prev) => ({
              ...prev,
              entries: (prev.entries ?? []).filter((e) => e.position_id !== pid),
            }));
          }}
          onClose={() => setJournalTargetId(null)}
        />
      )}
    </div>
  );
}
