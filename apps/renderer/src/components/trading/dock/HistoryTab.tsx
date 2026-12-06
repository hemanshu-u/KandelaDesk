import {
  ArrowDownRight,
  ArrowDownUp,
  ArrowUpRight,
  BookOpen,
  Columns,
  Download,
  Hand,
  Lock,
  Minus,
  OctagonAlert,
  Target,
  Trophy,
  X,
  Zap,
} from 'lucide-react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import type {
  KandelaDesktopBridge,
  CloseReason,
  PositionSchema,
  TradingHistoryTotalsSchema,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../../api/client';
import { formatReplayClockDisplay } from '../../../replay/replayDateUtils';
import {
  compareDecimalStrings,
  formatLots,
  formatMoney,
  formatPrice,
  formatRMultiple,
  formatSignedPips,
} from '../../../trading/decimalMath';
import type { TradingHistoryQuery, TradingNotice } from '../../../trading/tradingStore';
import { saveTextReport } from '../../../utils/exportDownload';
import {
  handleTableRowArrowNav,
  useColumnWidths,
  type DockColumnDef,
} from './dockUtils';

interface HistoryColMeta extends DockColumnDef {
  sortKey?: string;
  defaultVisible: boolean;
  getCsvValue: (pos: PositionSchema, displayTimezone: string) => string;
}

const HISTORY_COLUMNS: readonly HistoryColMeta[] = [
  {
    id: 'id',
    label: 'ID',
    defaultWidth: 84,
    defaultVisible: true,
    getCsvValue: (pos) => pos.id,
  },
  {
    id: 'open_time',
    label: 'Open Time',
    defaultWidth: 142,
    sortKey: 'open_time',
    defaultVisible: false,
    getCsvValue: (pos, tz) => formatReplayClockDisplay(pos.open_time, tz),
  },
  {
    id: 'close_time',
    label: 'Close Time',
    defaultWidth: 142,
    sortKey: 'close_time',
    defaultVisible: false,
    getCsvValue: (pos, tz) => formatReplayClockDisplay(pos.close_time, tz),
  },
  {
    id: 'side',
    label: 'Side',
    defaultWidth: 72,
    defaultVisible: true,
    getCsvValue: (pos) => pos.side.toUpperCase(),
  },
  {
    id: 'volume',
    label: 'Lots',
    defaultWidth: 68,
    align: 'right',
    sortKey: 'volume',
    defaultVisible: true,
    getCsvValue: (pos) => pos.initial_volume,
  },
  {
    id: 'open_price',
    label: 'Open Px',
    defaultWidth: 88,
    align: 'right',
    defaultVisible: true,
    getCsvValue: (pos) => pos.open_price,
  },
  {
    id: 'close_price',
    label: 'Close Px',
    defaultWidth: 88,
    align: 'right',
    defaultVisible: true,
    getCsvValue: (pos) => pos.close_price ?? '',
  },
  {
    id: 'gross',
    label: 'Gross P&L',
    defaultWidth: 102,
    align: 'right',
    sortKey: 'gross_realized_pnl',
    defaultVisible: false,
    getCsvValue: (pos) => pos.gross_realized_pnl,
  },
  {
    id: 'commission',
    label: 'Comm',
    defaultWidth: 82,
    align: 'right',
    sortKey: 'commission',
    defaultVisible: false,
    getCsvValue: (pos) => pos.commission,
  },
  {
    id: 'swap',
    label: 'Swap',
    defaultWidth: 80,
    align: 'right',
    sortKey: 'swap',
    defaultVisible: false,
    getCsvValue: (pos) => pos.swap,
  },
  {
    id: 'spread_cost',
    label: 'Spread Cost',
    defaultWidth: 92,
    align: 'right',
    defaultVisible: false,
    getCsvValue: (pos) => pos.closed_spread_cost,
  },
  {
    id: 'slippage_cost',
    label: 'Slip Cost',
    defaultWidth: 86,
    align: 'right',
    defaultVisible: false,
    getCsvValue: (pos) => pos.closed_slippage_cost,
  },
  {
    id: 'net',
    label: 'Net P&L',
    defaultWidth: 108,
    align: 'right',
    sortKey: 'net_realized_pnl',
    defaultVisible: true,
    getCsvValue: (pos) => pos.net_realized_pnl,
  },
  {
    id: 'delete',
    label: 'Delete',
    defaultWidth: 64,
    defaultVisible: true,
    getCsvValue: () => '',
  },
  {
    id: 'reason',
    label: 'Close Reason',
    defaultWidth: 110,
    defaultVisible: false,
    getCsvValue: (pos) => pos.close_reason ?? '',
  },
  {
    id: 'pips',
    label: 'Pips',
    defaultWidth: 74,
    align: 'right',
    sortKey: 'pips',
    defaultVisible: false,
    getCsvValue: (pos) => pos.floating_pips ?? '',
  },
  {
    id: 'r_multiple',
    label: 'R Mult',
    defaultWidth: 74,
    align: 'right',
    sortKey: 'r_multiple',
    defaultVisible: false,
    getCsvValue: (pos) => pos.r_multiple ?? '',
  },
  {
    id: 'mae',
    label: 'MAE',
    defaultWidth: 86,
    align: 'right',
    defaultVisible: false,
    getCsvValue: (pos) => pos.mae_money,
  },
  {
    id: 'mfe',
    label: 'MFE',
    defaultWidth: 86,
    align: 'right',
    defaultVisible: false,
    getCsvValue: (pos) => pos.mfe_money,
  },
  {
    id: 'journal',
    label: 'Journal',
    defaultWidth: 74,
    defaultVisible: true,
    getCsvValue: () => '',
  },
];

const DEFAULT_HISTORY_COLUMNS = HISTORY_COLUMNS.filter((c) => c.defaultVisible);

const ROW_HEIGHT_PX = 29;
const VIRTUAL_OVERSCAN = 8;

function CloseReasonBadge({ reason }: { reason: CloseReason | null | undefined }) {
  if (!reason) return <span>—</span>;
  const Icon =
    reason === 'tp'
      ? Target
      : reason === 'sl'
        ? OctagonAlert
        : reason === 'stop_out'
          ? Zap
          : reason === 'risk_rule'
            ? Lock
            : reason === 'challenge'
              ? Trophy
              : Hand;
  const cls =
    reason === 'tp'
      ? 'reason-ok'
      : reason === 'sl' || reason === 'stop_out' || reason === 'risk_rule'
        ? 'reason-err'
        : 'reason-neutral';
  return (
    <span className={`reason-badge ${cls}`}>
      <Icon size={11} aria-hidden="true" />
      <span>{reason.replace('_', ' ')}</span>
    </span>
  );
}

function escapeCsvCell(raw: string): string {
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

interface HistoryRowProps {
  pos: PositionSchema;
  visibleCols: readonly HistoryColMeta[];
  currency: string;
  digits: number;
  lotStep: string;
  displayTimezone: string;
  canDelete: boolean;
  deleting: boolean;
  onDeleteTrade?: (pos: PositionSchema) => void;
  onOpenJournal?: (pos: PositionSchema) => void;
}

const HistoryRow = memo(function HistoryRow({
  pos,
  visibleCols,
  currency,
  digits,
  lotStep,
  displayTimezone,
  canDelete,
  deleting,
  onDeleteTrade,
  onOpenJournal,
}: HistoryRowProps) {
  const isBuy = pos.side === 'buy';
  const netCmp = compareDecimalStrings(pos.net_realized_pnl, '0');
  const netTone = netCmp > 0 ? 'pos' : netCmp < 0 ? 'neg' : 'flat';

  return (
    <tr tabIndex={0} style={{ height: ROW_HEIGHT_PX }} onKeyDown={handleTableRowArrowNav}>
      {visibleCols.map((col) => {
        switch (col.id) {
          case 'id':
            return (
              <td key={col.id} className="tabular">
                {pos.id}
              </td>
            );
          case 'open_time':
            return (
              <td key={col.id} className="tabular">
                {formatReplayClockDisplay(pos.open_time, displayTimezone)}
              </td>
            );
          case 'close_time':
            return (
              <td key={col.id} className="tabular">
                {formatReplayClockDisplay(pos.close_time, displayTimezone)}
              </td>
            );
          case 'side':
            return (
              <td key={col.id}>
                <span className={`side-pill side-${pos.side}`}>
                  {isBuy ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
                  <span>{isBuy ? 'BUY' : 'SELL'}</span>
                </span>
              </td>
            );
          case 'volume':
            return (
              <td key={col.id} className="num tabular">
                {formatLots(pos.initial_volume, lotStep)}
              </td>
            );
          case 'open_price':
            return (
              <td key={col.id} className="num tabular">
                {formatPrice(pos.open_price, digits)}
              </td>
            );
          case 'close_price':
            return (
              <td key={col.id} className="num tabular">
                {formatPrice(pos.close_price, digits)}
              </td>
            );
          case 'gross':
            return (
              <td key={col.id} className="num tabular">
                {formatMoney(pos.gross_realized_pnl, currency, { signed: true })}
              </td>
            );
          case 'commission':
            return (
              <td key={col.id} className="num tabular">
                {formatMoney(pos.commission, currency)}
              </td>
            );
          case 'swap':
            return (
              <td key={col.id} className="num tabular">
                {formatMoney(pos.swap, currency, { signed: true })}
              </td>
            );
          case 'spread_cost':
            return (
              <td key={col.id} className="num tabular">
                {formatMoney(pos.closed_spread_cost, currency)}
              </td>
            );
          case 'slippage_cost':
            return (
              <td key={col.id} className="num tabular">
                {formatMoney(pos.closed_slippage_cost, currency)}
              </td>
            );
          case 'net':
            return (
              <td key={col.id} className={`num tabular pnl-${netTone}`}>
                <span className="pnl-inline">
                  {netCmp === 0 && <Minus size={10} aria-hidden="true" />}
                  {formatMoney(pos.net_realized_pnl, currency, { signed: true })}
                </span>
              </td>
            );
          case 'delete':
            return (
              <td key={col.id}>
                <button
                  type="button"
                  className="btn-xs btn-sell-soft"
                  disabled={!canDelete || deleting}
                  onClick={() => onDeleteTrade?.(pos)}
                  title={
                    canDelete
                      ? `Delete closed trade ${pos.id} from history`
                      : 'Deleting trades is unavailable in read-only or inactive sessions'
                  }
                  aria-label={`Delete closed trade ${pos.id}`}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </td>
            );
          case 'reason':
            return (
              <td key={col.id}>
                <CloseReasonBadge reason={pos.close_reason} />
              </td>
            );
          case 'pips':
            return (
              <td key={col.id} className="num tabular">
                {formatSignedPips(pos.floating_pips)}
              </td>
            );
          case 'r_multiple':
            return (
              <td key={col.id} className="num tabular">
                {formatRMultiple(pos.r_multiple)}
              </td>
            );
          case 'mae':
            return (
              <td key={col.id} className="num tabular pnl-neg">
                {formatMoney(pos.mae_money, currency, { signed: true })}
              </td>
            );
          case 'mfe':
            return (
              <td key={col.id} className="num tabular pnl-pos">
                {formatMoney(pos.mfe_money, currency, { signed: true })}
              </td>
            );
          case 'journal':
            return (
              <td key={col.id}>
                {onOpenJournal && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => onOpenJournal(pos)}
                    title="Edit Trade Journal Note & Screenshots"
                    aria-label={`Journal closed trade ${pos.id}`}
                  >
                    <BookOpen size={11} aria-hidden="true" />
                    <span>Note</span>
                  </button>
                )}
              </td>
            );
          default:
            return <td key={col.id}>—</td>;
        }
      })}
    </tr>
  );
});

interface HistoryTabProps {
  bridge?: KandelaDesktopBridge;
  apiClient?: KandelaApiClient | null;
  replayId?: string | null;
  sessionId?: string | null;
  symbol: string;
  closedPositions: readonly PositionSchema[];
  totals: TradingHistoryTotalsSchema | null;
  totalCount: number;
  historyQuery: TradingHistoryQuery;
  loading: boolean;
  error: { code: string; message: string } | null;
  quote: TradingQuoteResponse | null;
  currency: string;
  disabled?: boolean;
  displayTimezone: string;
  visibleColumns: readonly string[] | null;
  storedWidths: Record<string, Record<string, number>>;
  onResizeColumn: (tableKey: string, columnKey: string, widthPx: number) => void;
  onChangeVisibleColumns: (cols: string[] | null) => void;
  onChangeHistoryQuery: (partial: Partial<TradingHistoryQuery>) => void;
  onMutationState?: (state: TradingStateResponse, toast?: Omit<TradingNotice, 'id'>) => void;
  onActionError?: (err: unknown, title?: string) => void;
  onOpenJournal?: (pos: PositionSchema) => void;
}

export function HistoryTab({
  bridge,
  apiClient = null,
  replayId = null,
  sessionId = null,
  symbol,
  closedPositions,
  totals,
  totalCount,
  historyQuery,
  loading,
  error,
  quote,
  currency,
  disabled = false,
  displayTimezone,
  visibleColumns,
  storedWidths,
  onResizeColumn,
  onChangeVisibleColumns,
  onChangeHistoryQuery,
  onMutationState,
  onActionError,
  onOpenJournal,
}: HistoryTabProps) {
  const digits = quote?.digits ?? 2;
  const lotStep = quote?.lot_step ?? '0.01';

  const visibleCols = useMemo(() => {
    if (!visibleColumns || visibleColumns.length === 0) return DEFAULT_HISTORY_COLUMNS;
    const set = new Set(visibleColumns);
    const filtered = HISTORY_COLUMNS.filter((c) => set.has(c.id));
    return filtered.length > 0 ? filtered : DEFAULT_HISTORY_COLUMNS;
  }, [visibleColumns]);

  const { getWidth, startColumnResize, totalMinWidth } = useColumnWidths(
    'history',
    visibleCols,
    storedWidths,
    onResizeColumn,
  );

  const [chooserOpen, setChooserOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(210);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const totalRows = closedPositions.length;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - VIRTUAL_OVERSCAN);
  const visibleRowCapacity = Math.max(8, Math.ceil(viewportHeight / ROW_HEIGHT_PX));
  const endIndex = Math.min(totalRows, startIndex + visibleRowCapacity + VIRTUAL_OVERSCAN * 2);

  const topSpacerHeight = startIndex * ROW_HEIGHT_PX;
  const bottomSpacerHeight = Math.max(0, (totalRows - endIndex) * ROW_HEIGHT_PX);
  const virtualSlice = closedPositions.slice(startIndex, endIndex);

  const handleSort = (sortKey?: string) => {
    if (!sortKey) return;
    if (historyQuery.sortBy === sortKey) {
      onChangeHistoryQuery({ sortDesc: !historyQuery.sortDesc, offset: 0 });
    } else {
      onChangeHistoryQuery({ sortBy: sortKey, sortDesc: true, offset: 0 });
    }
  };

  const handleToggleColumn = (colId: string) => {
    const activeIds = visibleCols.map((c) => c.id);
    if (activeIds.includes(colId)) {
      if (activeIds.length <= 1) return;
      onChangeVisibleColumns(activeIds.filter((id) => id !== colId));
    } else {
      const nextSet = new Set([...activeIds, colId]);
      onChangeVisibleColumns(HISTORY_COLUMNS.filter((c) => nextSet.has(c.id)).map((c) => c.id));
    }
  };

  const handleExportCsv = useCallback(async () => {
    const filename = `trading-history-${(symbol || 'session').toLowerCase()}.csv`;
    if (sessionId && apiClient) {
      const fullCsv = await apiClient.exportSessionTradesCsv(sessionId);
      const saved = await saveTextReport(bridge, filename, fullCsv, 'csv');
      if (saved.ok && !saved.exportsCopyPath) {
        await apiClient.copyExportToAppFolder({ filename, content_text: fullCsv });
      }
      return;
    }
    const isNonCsvCol = (colId: string) => colId === 'journal' || colId === 'delete';
    const headers = HISTORY_COLUMNS.filter((c) => !isNonCsvCol(c.id))
      .map((c) => escapeCsvCell(c.label))
      .join(',');
    const lines = closedPositions.map((pos) =>
      HISTORY_COLUMNS.filter((c) => !isNonCsvCol(c.id))
        .map((col) => escapeCsvCell(col.getCsvValue(pos, displayTimezone)))
        .join(','),
    );
    const csv = [headers, ...lines].join('\n');
    await saveTextReport(bridge, filename, csv, 'csv');
  }, [apiClient, bridge, closedPositions, displayTimezone, sessionId, symbol]);

  const canDelete = Boolean(apiClient && replayId && !disabled);

  const handleDeleteTrade = useCallback(
    async (pos: PositionSchema) => {
      if (!apiClient || !replayId || disabled || deletingId !== null) return;
      setDeletingId(pos.id);
      try {
        const res = await apiClient.deleteClosedTradingPosition(pos.id, replayId);
        onMutationState?.(res.state, {
          dedupeKey: `trd-delete-${pos.id}`,
          severity: 'info',
          title: 'Trade Deleted',
          detail: `Deleted closed trade ${pos.id} from history.`,
        });
      } catch (err) {
        onActionError?.(err, 'Delete Trade Failed');
      } finally {
        setDeletingId((cur) => (cur === pos.id ? null : cur));
      }
    },
    [apiClient, deletingId, disabled, onActionError, onMutationState, replayId],
  );

  const currentPage = Math.floor(historyQuery.offset / historyQuery.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(totalCount / historyQuery.limit));

  return (
    <div className="dock-tab-panel">
      <div className="dock-toolbar">
        <div className="dock-toolbar-filters">
          <select
            className="ticket-select-compact"
            aria-label="Filter outcome"
            value={historyQuery.outcome ?? ''}
            onChange={(e) =>
              onChangeHistoryQuery({
                outcome: (e.target.value || undefined) as 'win' | 'loss' | 'breakeven' | undefined,
                offset: 0,
              })
            }
          >
            <option value="">All Outcomes</option>
            <option value="win">Winners</option>
            <option value="loss">Losers</option>
            <option value="breakeven">Breakeven</option>
          </select>

          <select
            className="ticket-select-compact"
            aria-label="Filter side"
            value={historyQuery.side ?? ''}
            onChange={(e) =>
              onChangeHistoryQuery({
                side: (e.target.value || undefined) as 'buy' | 'sell' | undefined,
                offset: 0,
              })
            }
          >
            <option value="">All Sides</option>
            <option value="buy">Buy</option>
            <option value="sell">Sell</option>
          </select>

          <select
            className="ticket-select-compact"
            aria-label="Filter close reason"
            value={historyQuery.closeReason ?? ''}
            onChange={(e) =>
              onChangeHistoryQuery({
                closeReason: e.target.value || undefined,
                offset: 0,
              })
            }
          >
            <option value="">All Reasons</option>
            <option value="manual">Manual</option>
            <option value="sl">SL</option>
            <option value="tp">TP</option>
            <option value="reverse">Reverse</option>
            <option value="stop_out">Stop-Out</option>
            <option value="risk_rule">Risk Rule</option>
            <option value="challenge">Challenge</option>
          </select>

          <span className="dock-toolbar-meta tabular">
            Total: <strong>{totalCount}</strong>
          </span>
        </div>

        <div className="dock-toolbar-actions">
          {totalCount > historyQuery.limit && (
            <div className="dock-pager tabular">
              <button
                type="button"
                className="btn-xs"
                disabled={historyQuery.offset <= 0}
                onClick={() =>
                  onChangeHistoryQuery({
                    offset: Math.max(0, historyQuery.offset - historyQuery.limit),
                  })
                }
              >
                Prev
              </button>
              <span>
                Pg {currentPage}/{totalPages}
              </span>
              <button
                type="button"
                className="btn-xs"
                disabled={historyQuery.offset + historyQuery.limit >= totalCount}
                onClick={() =>
                  onChangeHistoryQuery({ offset: historyQuery.offset + historyQuery.limit })
                }
              >
                Next
              </button>
            </div>
          )}

          <div className="popover-anchor">
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => setChooserOpen((prev) => !prev)}
            >
              <Columns size={12} /> Columns
            </button>
            {chooserOpen && (
              <div className="dock-col-chooser" role="dialog" aria-label="Choose History Columns">
                {HISTORY_COLUMNS.map((c) => {
                  const checked = visibleCols.some((vc) => vc.id === c.id);
                  return (
                    <label key={c.id} className="checkbox-inline">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleColumn(c.id)}
                      />
                      <span>{c.label}</span>
                    </label>
                  );
                })}
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => onChangeVisibleColumns(null)}
                >
                  Reset Default
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn btn-compact"
            disabled={closedPositions.length === 0}
            onClick={() => void handleExportCsv()}
          >
            <Download size={12} /> Export CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="dock-inline-banner banner-error">
          <strong>{error.code}:</strong> {error.message}
        </div>
      )}

      {loading && closedPositions.length === 0 ? (
        <div className="dock-state-empty">Loading closed trade history...</div>
      ) : closedPositions.length === 0 ? (
        <div className="dock-state-empty">No closed trades match current filters.</div>
      ) : (
        <div
          ref={scrollContainerRef}
          className="dock-table-scroll dock-virtual-scroll"
          onScroll={(e) => {
            const el = e.currentTarget;
            setScrollTop(el.scrollTop);
            if (el.clientHeight > 0 && el.clientHeight !== viewportHeight) {
              setViewportHeight(el.clientHeight);
            }
          }}
        >
          <table className="dock-table" style={{ minWidth: totalMinWidth }}>
            <thead>
              <tr>
                {visibleCols.map((col) => {
                  const w = getWidth(col.id, col.defaultWidth);
                  const activeSort = Boolean(col.sortKey && historyQuery.sortBy === col.sortKey);
                  return (
                    <th
                      key={col.id}
                      style={{ width: w, minWidth: w }}
                      className={col.align === 'right' ? 'num' : undefined}
                    >
                      {col.sortKey ? (
                        <button
                          type="button"
                          className={`th-sort-btn ${activeSort ? 'active' : ''}`}
                          onClick={() => handleSort(col.sortKey)}
                        >
                          <span>{col.label}</span>
                          <ArrowDownUp size={10} aria-hidden="true" />
                        </button>
                      ) : (
                        <span>{col.label}</span>
                      )}
                      <span
                        className="th-resizer"
                        onPointerDown={(e) => startColumnResize(col.id, w, e)}
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {topSpacerHeight > 0 && (
                <tr aria-hidden="true" className="virtual-spacer-row">
                  <td colSpan={visibleCols.length} style={{ height: topSpacerHeight, padding: 0 }} />
                </tr>
              )}
              {virtualSlice.map((pos) => (
                <HistoryRow
                  key={pos.id}
                  pos={pos}
                  visibleCols={visibleCols}
                  currency={currency}
                  digits={digits}
                  lotStep={lotStep}
                  displayTimezone={displayTimezone}
                  canDelete={canDelete}
                  deleting={deletingId === pos.id}
                  onDeleteTrade={(target) => void handleDeleteTrade(target)}
                  onOpenJournal={onOpenJournal}
                />
              ))}
              {bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" className="virtual-spacer-row">
                  <td
                    colSpan={visibleCols.length}
                    style={{ height: bottomSpacerHeight, padding: 0 }}
                  />
                </tr>
              )}
            </tbody>
            {totals && (
              <tfoot>
                <tr className="dock-totals-row">
                  {visibleCols.map((col, idx) => {
                    if (idx === 0) {
                      return <td key={col.id}>Totals ({totals.count})</td>;
                    }
                    switch (col.id) {
                      case 'volume':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatLots(totals.volume, lotStep)}
                          </td>
                        );
                      case 'gross':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatMoney(totals.gross_realized_pnl, currency, { signed: true })}
                          </td>
                        );
                      case 'commission':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatMoney(totals.commission, currency)}
                          </td>
                        );
                      case 'swap':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatMoney(totals.swap, currency, { signed: true })}
                          </td>
                        );
                      case 'spread_cost':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatMoney(totals.spread_cost, currency)}
                          </td>
                        );
                      case 'slippage_cost':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatMoney(totals.slippage_cost, currency)}
                          </td>
                        );
                      case 'net':
                        return (
                          <td
                            key={col.id}
                            className={`num tabular ${compareDecimalStrings(totals.net_realized_pnl, '0') >= 0 ? 'pnl-pos' : 'pnl-neg'}`}
                          >
                            {formatMoney(totals.net_realized_pnl, currency, { signed: true })}
                          </td>
                        );
                      case 'pips':
                        return (
                          <td key={col.id} className="num tabular">
                            {formatSignedPips(totals.pips)}
                          </td>
                        );
                      default:
                        return <td key={col.id} />;
                    }
                  })}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
