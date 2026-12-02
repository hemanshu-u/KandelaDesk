import Decimal from 'decimal.js';
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  Edit3,
  Info,
  Minus,
  Scissors,
  Shield,
  Sliders,
  X,
} from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import type {
  DistanceUnit,
  PositionSchema,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@trading-astra/shared-types';
import { AstraApiError, type AstraApiClient } from '../../../api/client';
import { formatReplayClockDisplay } from '../../../replay/replayDateUtils';
import {
  compareDecimalStrings,
  formatLots,
  formatMoney,
  formatPrice,
  formatRMultiple,
  formatSignedPips,
  parseDecimal,
  stepDecimals,
  sumDecimalStrings,
  validateLotInput,
} from '../../../trading/decimalMath';
import type { TradingNotice } from '../../../trading/tradingStore';
import { BulkConfirmModal } from './dockTypes';
import {
  handleTableRowArrowNav,
  useColumnWidths,
  type BulkConfirmRequest,
  type DockColumnDef,
} from './dockUtils';

const POSITION_COLUMNS: readonly DockColumnDef[] = [
  { id: 'id', label: 'ID', defaultWidth: 88 },
  { id: 'side', label: 'Side', defaultWidth: 72 },
  { id: 'lots', label: 'Lots', defaultWidth: 70, align: 'right' },
  { id: 'entry', label: 'Entry', defaultWidth: 96, align: 'right' },
  { id: 'sl', label: 'SL', defaultWidth: 112, align: 'right' },
  { id: 'tp', label: 'TP', defaultWidth: 112, align: 'right' },
  { id: 'current', label: 'Current', defaultWidth: 88, align: 'right' },
  { id: 'pnl', label: 'Floating P&L', defaultWidth: 118, align: 'right' },
  { id: 'pips', label: 'Pips', defaultWidth: 76, align: 'right' },
  { id: 'r', label: 'R Mult', defaultWidth: 76, align: 'right' },
  { id: 'swap', label: 'Swap', defaultWidth: 82, align: 'right' },
  { id: 'comm', label: 'Comm', defaultWidth: 82, align: 'right' },
  { id: 'open_time', label: 'Open Time', defaultWidth: 144 },
  { id: 'tag', label: 'Tag', defaultWidth: 92 },
  { id: 'actions', label: 'Actions', defaultWidth: 224 },
];

interface PositionRowProps {
  pos: PositionSchema;
  selected: boolean;
  isNetting: boolean;
  currency: string;
  digits: number;
  lotStep: string;
  displayTimezone: string;
  disabled: boolean;
  busy: boolean;
  editingField: 'sl' | 'tp' | null;
  editDraft: string;
  editError: string | null;
  partialOpen: boolean;
  trailOpen: boolean;
  onSelect: (id: string) => void;
  onStartEdit: (id: string, field: 'sl' | 'tp', currentVal: string | null | undefined) => void;
  onChangeEditDraft: (val: string) => void;
  onCommitEdit: (id: string, field: 'sl' | 'tp') => void;
  onCancelEdit: () => void;
  onClose: (id: string) => void;
  onOpenPartial: (pos: PositionSchema) => void;
  onReverse: (id: string) => void;
  onBreakEven: (id: string) => void;
  onOpenTrail: (pos: PositionSchema) => void;
}

const PositionRow = memo(function PositionRow({
  pos,
  selected,
  isNetting,
  currency,
  digits,
  lotStep,
  displayTimezone,
  disabled,
  busy,
  editingField,
  editDraft,
  editError,
  partialOpen,
  trailOpen,
  onSelect,
  onStartEdit,
  onChangeEditDraft,
  onCommitEdit,
  onCancelEdit,
  onClose,
  onOpenPartial,
  onReverse,
  onBreakEven,
  onOpenTrail,
}: PositionRowProps) {
  const isBuy = pos.side === 'buy';
  const pnlCmp = compareDecimalStrings(pos.floating_pnl, '0');
  const pnlTone = pnlCmp > 0 ? 'pos' : pnlCmp < 0 ? 'neg' : 'flat';

  return (
    <tr
      tabIndex={0}
      className={selected ? 'dock-row-selected' : undefined}
      onClick={() => onSelect(pos.id)}
      onKeyDown={handleTableRowArrowNav}
    >
      <td className="tabular">{pos.id}</td>
      <td>
        <span className={`side-pill side-${pos.side}`}>
          {isBuy ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
          <span>{isBuy ? 'BUY' : 'SELL'}</span>
        </span>
      </td>
      <td className="num tabular">{formatLots(pos.volume, lotStep)}</td>
      <td className="num tabular">
        <span>{formatPrice(pos.open_price, digits)}</span>
        {isNetting && (
          <span
            className="netting-badge"
            title="Netting mode: single aggregated position per symbol using weighted-average entry price across fills."
          >
            <Info size={10} aria-hidden="true" /> Avg
          </span>
        )}
      </td>

      {/* Inline Editable SL */}
      <td className="num tabular">
        {editingField === 'sl' ? (
          <div className="inline-edit-cell" onClick={(e) => e.stopPropagation()}>
            <input
              type="text"
              className="inline-edit-input tabular"
              autoFocus
              value={editDraft}
              aria-label={`Edit SL for ${pos.id}`}
              onChange={(e) => onChangeEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onCommitEdit(pos.id, 'sl');
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelEdit();
                }
              }}
            />
            {editError && <div className="inline-cell-err">{editError}</div>}
          </div>
        ) : (
          <button
            type="button"
            className="cell-edit-trigger tabular"
            disabled={disabled}
            title={disabled ? 'Read-only' : 'Edit Stop Loss (Enter saves)'}
            onClick={(e) => {
              e.stopPropagation();
              onStartEdit(pos.id, 'sl', pos.sl);
            }}
          >
            <span>{pos.sl ? formatPrice(pos.sl, digits) : '—'}</span>
            {!disabled && <Edit3 size={10} aria-hidden="true" />}
          </button>
        )}
      </td>

      {/* Inline Editable TP */}
      <td className="num tabular">
        {editingField === 'tp' ? (
          <div className="inline-edit-cell" onClick={(e) => e.stopPropagation()}>
            <input
              type="text"
              className="inline-edit-input tabular"
              autoFocus
              value={editDraft}
              aria-label={`Edit TP for ${pos.id}`}
              onChange={(e) => onChangeEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onCommitEdit(pos.id, 'tp');
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelEdit();
                }
              }}
            />
            {editError && <div className="inline-cell-err">{editError}</div>}
          </div>
        ) : (
          <button
            type="button"
            className="cell-edit-trigger tabular"
            disabled={disabled}
            title={disabled ? 'Read-only' : 'Edit Take Profit (Enter saves)'}
            onClick={(e) => {
              e.stopPropagation();
              onStartEdit(pos.id, 'tp', pos.tp);
            }}
          >
            <span>{pos.tp ? formatPrice(pos.tp, digits) : '—'}</span>
            {!disabled && <Edit3 size={10} aria-hidden="true" />}
          </button>
        )}
      </td>

      <td className="num tabular">{formatPrice(pos.current_price, digits)}</td>
      <td className={`num tabular pnl-${pnlTone}`}>
        <span className="pnl-inline">
          {pnlCmp === 0 && <Minus size={10} aria-hidden="true" />}
          {formatMoney(pos.floating_pnl, currency, { signed: true })}
        </span>
      </td>
      <td className="num tabular">{formatSignedPips(pos.floating_pips)}</td>
      <td className="num tabular">{formatRMultiple(pos.r_multiple)}</td>
      <td className="num tabular">{formatMoney(pos.swap, currency, { signed: true })}</td>
      <td className="num tabular">{formatMoney(pos.commission, currency)}</td>
      <td className="tabular">{formatReplayClockDisplay(pos.open_time, displayTimezone)}</td>
      <td>{pos.tag || '—'}</td>
      <td>
        <div className="row-actions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="btn-xs btn-sell-soft"
            disabled={disabled || busy}
            onClick={() => onClose(pos.id)}
            title="Close position"
          >
            <X size={11} aria-hidden="true" />
            <span>Close</span>
          </button>
          <button
            type="button"
            className={`btn-xs ${partialOpen ? 'active' : ''}`}
            disabled={disabled || busy}
            onClick={() => onOpenPartial(pos)}
            title="Partial close (lots or %)"
          >
            <Scissors size={11} aria-hidden="true" />
            <span>Part</span>
          </button>
          <button
            type="button"
            className="btn-xs"
            disabled={disabled || busy}
            onClick={() => onReverse(pos.id)}
            title="Reverse position"
          >
            <ArrowLeftRight size={11} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn-xs"
            disabled={disabled || busy}
            onClick={() => onBreakEven(pos.id)}
            title="Move SL to Break-Even"
          >
            <Shield size={11} aria-hidden="true" />
            <span>BE</span>
          </button>
          <button
            type="button"
            className={`btn-xs ${pos.trailing_stop || trailOpen ? 'active' : ''}`}
            disabled={disabled || busy}
            onClick={() => onOpenTrail(pos)}
            title="Configure Trailing Stop"
          >
            <Sliders size={11} aria-hidden="true" />
          </button>
        </div>
      </td>
    </tr>
  );
});

interface PositionsTabProps {
  apiClient: AstraApiClient | null;
  replayId: string | null;
  positions: readonly PositionSchema[];
  loading: boolean;
  error: { code: string; message: string } | null;
  isNetting: boolean;
  selectedPositionId: string | null;
  quote: TradingQuoteResponse | null;
  currency: string;
  disabled: boolean;
  displayTimezone: string;
  storedWidths: Record<string, Record<string, number>>;
  onResizeColumn: (tableKey: string, columnKey: string, widthPx: number) => void;
  onSelectPosition: (id: string) => void;
  onMutationState: (state: TradingStateResponse, toast?: Omit<TradingNotice, 'id'>) => void;
  onActionError: (err: unknown, title?: string) => void;
}

export function PositionsTab({
  apiClient,
  replayId,
  positions,
  loading,
  error,
  isNetting,
  selectedPositionId,
  quote,
  currency,
  disabled,
  displayTimezone,
  storedWidths,
  onResizeColumn,
  onSelectPosition,
  onMutationState,
  onActionError,
}: PositionsTabProps) {
  const digits = quote?.digits ?? 2;
  const lotStep = quote?.lot_step ?? '0.01';
  const limits = useMemo(
    () =>
      quote
        ? { lot_min: quote.lot_min, lot_max: quote.lot_max, lot_step: quote.lot_step }
        : { lot_min: '0.01', lot_max: '100', lot_step: '0.01' },
    [quote],
  );

  const { getWidth, startColumnResize, totalMinWidth } = useColumnWidths(
    'positions',
    POSITION_COLUMNS,
    storedWidths,
    onResizeColumn,
  );

  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirmRequest | null>(null);

  const [editing, setEditing] = useState<{
    id: string;
    field: 'sl' | 'tp';
    draft: string;
    error: string | null;
  } | null>(null);

  const [partialPos, setPartialPos] = useState<PositionSchema | null>(null);
  const [partialMode, setPartialMode] = useState<'lots' | 'percent'>('percent');
  const [partialInput, setPartialInput] = useState('50');
  const [partialErr, setPartialErr] = useState<string | null>(null);

  const [trailPos, setTrailPos] = useState<PositionSchema | null>(null);
  const [trailDist, setTrailDist] = useState('50');
  const [trailAct, setTrailAct] = useState('');
  const [trailStepInput, setTrailStepInput] = useState('');
  const [trailUnit, setTrailUnit] = useState<DistanceUnit>('pips');
  const [trailErr, setTrailErr] = useState<string | null>(null);

  const commitInlineEdit = useCallback(
    async (posId: string, field: 'sl' | 'tp') => {
      if (!apiClient || !replayId || !editing) return;
      const trimmed = editing.draft.trim();
      if (trimmed !== '' && !parseDecimal(trimmed)) {
        setEditing({ ...editing, error: 'Enter valid price or leave blank to clear.' });
        return;
      }
      setBusyId(posId);
      try {
        const res = await apiClient.modifyTradingPosition(posId, {
          replay_id: replayId,
          sl: field === 'sl' && trimmed !== '' ? trimmed : undefined,
          tp: field === 'tp' && trimmed !== '' ? trimmed : undefined,
          clear_sl: field === 'sl' && trimmed === '',
          clear_tp: field === 'tp' && trimmed === '',
          clear_trailing_stop: false,
          clear_break_even: false,
        });
        setEditing(null);
        onMutationState(res.state, {
          dedupeKey: `pos-mod-${posId}`,
          severity: 'info',
          title: 'Position Updated',
          detail: `${posId} ${field.toUpperCase()} ${trimmed ? `set to ${trimmed}` : 'cleared'}.`,
        });
      } catch (err) {
        const msg = err instanceof AstraApiError ? `[${err.code}] ${err.message}` : 'Update failed';
        setEditing({ ...editing, error: msg });
      } finally {
        setBusyId(null);
      }
    },
    [apiClient, replayId, editing, onMutationState],
  );

  const handleClose = useCallback(
    async (id: string) => {
      if (!apiClient || !replayId || busyId) return;
      setBusyId(id);
      try {
        const res = await apiClient.closeTradingPosition(id, { replay_id: replayId });
        onMutationState(res.state, {
          dedupeKey: `pos-close-${id}`,
          severity: 'info',
          title: 'Position Closed',
          detail: `${id} closed${res.realized_pnl ? ` · Net ${res.realized_pnl}` : ''}`,
        });
      } catch (err) {
        onActionError(err, 'Close Position Failed');
      } finally {
        setBusyId(null);
      }
    },
    [apiClient, replayId, busyId, onMutationState, onActionError],
  );

  const handleReverse = useCallback(
    async (id: string) => {
      if (!apiClient || !replayId || busyId) return;
      setBusyId(id);
      try {
        const res = await apiClient.reverseTradingPosition(id, { replay_id: replayId });
        onMutationState(res.state, {
          dedupeKey: `pos-rev-${id}`,
          severity: 'info',
          title: 'Position Reversed',
          detail: `${id} reversed cleanly.`,
        });
      } catch (err) {
        onActionError(err, 'Reverse Failed');
      } finally {
        setBusyId(null);
      }
    },
    [apiClient, replayId, busyId, onMutationState, onActionError],
  );

  const handleBreakEven = useCallback(
    async (id: string) => {
      if (!apiClient || !replayId || busyId) return;
      setBusyId(id);
      try {
        const res = await apiClient.movePositionToBreakEven(id, {
          replay_id: replayId,
          offset: '0',
          offset_unit: 'price',
          account_for_costs: false,
        });
        onMutationState(res.state, {
          dedupeKey: `pos-be-${id}`,
          severity: 'info',
          title: 'Break-Even Set',
          detail: `${id} SL moved to entry price.`,
        });
      } catch (err) {
        onActionError(err, 'Break-Even Failed');
      } finally {
        setBusyId(null);
      }
    },
    [apiClient, replayId, busyId, onMutationState, onActionError],
  );

  const resolvedPartialLots = useMemo(() => {
    if (!partialPos) return null;
    const raw = parseDecimal(partialInput);
    if (!raw || raw.lte(0)) return null;
    if (partialMode === 'lots') {
      return partialInput.trim();
    }
    const stepDec = parseDecimal(limits.lot_step) ?? new Decimal('0.01');
    const minDec = parseDecimal(limits.lot_min) ?? new Decimal('0.01');
    const dp = stepDecimals(limits.lot_step, 2);
    const pctVol = new Decimal(partialPos.volume).times(raw).div(100);
    const steps = pctVol.div(stepDec).floor();
    let snapped = steps.times(stepDec);
    if (snapped.lt(minDec)) snapped = minDec;
    return snapped.toFixed(dp, Decimal.ROUND_HALF_UP);
  }, [partialPos, partialMode, partialInput, limits]);

  const submitPartialClose = async () => {
    if (!apiClient || !replayId || !partialPos || !resolvedPartialLots) {
      setPartialErr('Enter a positive volume or percentage.');
      return;
    }
    const val = validateLotInput(resolvedPartialLots, {
      lot_min: limits.lot_min,
      lot_max: partialPos.volume,
      lot_step: limits.lot_step,
    });
    if (!val.valid) {
      setPartialErr(val.error ?? 'Invalid partial volume.');
      return;
    }
    setBusyId(partialPos.id);
    setPartialErr(null);
    try {
      const res = await apiClient.closeTradingPosition(partialPos.id, {
        replay_id: replayId,
        volume: val.normalized ?? resolvedPartialLots,
      });
      setPartialPos(null);
      onMutationState(res.state, {
        dedupeKey: `pos-part-${partialPos.id}`,
        severity: 'info',
        title: 'Partial Close Filled',
        detail: `Closed ${val.normalized ?? resolvedPartialLots} of ${partialPos.id}.`,
      });
    } catch (err) {
      setPartialErr(err instanceof AstraApiError ? `[${err.code}] ${err.message}` : 'Partial close failed');
    } finally {
      setBusyId(null);
    }
  };

  const submitTrailingUpdate = async (clear: boolean) => {
    if (!apiClient || !replayId || !trailPos) return;
    if (!clear && !parseDecimal(trailDist)?.gt(0)) {
      setTrailErr('Trailing distance must be positive.');
      return;
    }
    setBusyId(trailPos.id);
    setTrailErr(null);
    try {
      const res = await apiClient.modifyTradingPosition(trailPos.id, {
        replay_id: replayId,
        clear_sl: false,
        clear_tp: false,
        clear_trailing_stop: clear,
        clear_break_even: false,
        trailing_stop: clear
          ? undefined
          : {
              distance: trailDist.trim(),
              unit: trailUnit,
              activation: parseDecimal(trailAct)?.gt(0) ? trailAct.trim() : undefined,
              step: parseDecimal(trailStepInput)?.gt(0) ? trailStepInput.trim() : '0',
            },
      });
      setTrailPos(null);
      onMutationState(res.state, {
        dedupeKey: `pos-trail-${trailPos.id}`,
        severity: 'info',
        title: clear ? 'Trailing Stop Removed' : 'Trailing Stop Updated',
        detail: `${trailPos.id} trailing settings saved.`,
      });
    } catch (err) {
      setTrailErr(err instanceof AstraApiError ? `[${err.code}] ${err.message}` : 'Trailing update failed');
    } finally {
      setBusyId(null);
    }
  };

  const requestBulkClose = (filter: 'all' | 'winners' | 'losers') => {
    const label =
      filter === 'all' ? 'All Open Positions' : filter === 'winners' ? 'Winning Positions' : 'Losing Positions';
    const matchingCount =
      filter === 'all'
        ? positions.length
        : positions.filter((p) =>
            filter === 'winners'
              ? compareDecimalStrings(p.floating_pnl, '0') > 0
              : compareDecimalStrings(p.floating_pnl, '0') < 0,
          ).length;
    setBulkConfirm({
      title: `Close ${label}?`,
      message: `This will market-close ${matchingCount} open position${matchingCount === 1 ? '' : 's'} immediately at current bid/ask quotes.`,
      confirmLabel: `Close ${label}`,
      danger: true,
      onConfirm: async () => {
        if (!apiClient || !replayId) return;
        setBulkBusy(true);
        try {
          const res = await apiClient.closeAllTradingPositions({
            replay_id: replayId,
            filter,
          });
          setBulkConfirm(null);
          onMutationState(res.state, {
            dedupeKey: `pos-bulk-${filter}`,
            severity: 'info',
            title: `Closed ${res.position_ids?.length ?? 0} Position(s)`,
            detail: `Filter: ${filter}${res.realized_pnl ? ` · Net ${res.realized_pnl} ${currency}` : ''}`,
          });
        } catch (err) {
          setBulkConfirm(null);
          onActionError(err, 'Bulk Close Failed');
        } finally {
          setBulkBusy(false);
        }
      },
    });
  };

  const totalLots = useMemo(
    () => sumDecimalStrings(positions.map((p) => p.volume), stepDecimals(lotStep, 2)),
    [positions, lotStep],
  );
  const totalPnl = useMemo(
    () => sumDecimalStrings(positions.map((p) => p.floating_pnl), 2),
    [positions],
  );
  const totalPips = useMemo(
    () => sumDecimalStrings(positions.map((p) => p.floating_pips), 1),
    [positions],
  );
  const totalSwap = useMemo(() => sumDecimalStrings(positions.map((p) => p.swap), 2), [positions]);
  const totalComm = useMemo(
    () => sumDecimalStrings(positions.map((p) => p.commission), 2),
    [positions],
  );

  const winnersCount = positions.filter((p) => compareDecimalStrings(p.floating_pnl, '0') > 0).length;
  const losersCount = positions.filter((p) => compareDecimalStrings(p.floating_pnl, '0') < 0).length;

  return (
    <div className="dock-tab-panel">
      <div className="dock-toolbar">
        <span className="dock-toolbar-meta tabular">
          Open: <strong>{positions.length}</strong>
          {isNetting && <span className="badge">Netting Avg Mode</span>}
        </span>
        <div className="dock-toolbar-actions">
          <button
            type="button"
            className="btn btn-compact"
            disabled={disabled || winnersCount === 0}
            onClick={() => requestBulkClose('winners')}
          >
            Close Winners ({winnersCount})
          </button>
          <button
            type="button"
            className="btn btn-compact"
            disabled={disabled || losersCount === 0}
            onClick={() => requestBulkClose('losers')}
          >
            Close Losers ({losersCount})
          </button>
          <button
            type="button"
            className="btn btn-compact btn-sell"
            disabled={disabled || positions.length === 0}
            onClick={() => requestBulkClose('all')}
          >
            Close All ({positions.length})
          </button>
        </div>
      </div>

      {error && (
        <div className="dock-inline-banner banner-error">
          <strong>{error.code}:</strong> {error.message}
        </div>
      )}

      {partialPos && (
        <div className="dock-inline-editor">
          <span>Partial Close <strong>{partialPos.id}</strong> (open {partialPos.volume}):</span>
          <select
            className="ticket-select-compact"
            value={partialMode}
            onChange={(e) => {
              const mode = e.target.value as 'lots' | 'percent';
              setPartialMode(mode);
              setPartialInput(mode === 'percent' ? '50' : limits.lot_min);
            }}
          >
            <option value="percent">% of Pos</option>
            <option value="lots">Lots</option>
          </select>
          <input
            type="text"
            className="ticket-input tabular"
            style={{ width: 76 }}
            value={partialInput}
            aria-label="Partial close amount"
            onChange={(e) => setPartialInput(e.target.value)}
          />
          {partialMode === 'percent' && (
            <div className="rr-presets">
              {['25', '50', '75'].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  className="preset-btn"
                  onClick={() => setPartialInput(pct)}
                >
                  {pct}%
                </button>
              ))}
            </div>
          )}
          <span className="tabular trade-muted-note">
            Close {resolvedPartialLots ?? '—'} lots
          </span>
          <button
            type="button"
            className="btn btn-primary btn-compact"
            disabled={busyId === partialPos.id}
            onClick={() => void submitPartialClose()}
          >
            <Check size={12} /> Execute
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setPartialPos(null)}
          >
            Cancel
          </button>
          {partialErr && <span className="ticket-inline-error">{partialErr}</span>}
        </div>
      )}

      {trailPos && (
        <div className="dock-inline-editor">
          <span>Trailing Stop <strong>{trailPos.id}</strong>:</span>
          <input
            type="text"
            className="ticket-input tabular"
            style={{ width: 64 }}
            value={trailDist}
            placeholder="Dist"
            aria-label="Trailing distance"
            onChange={(e) => setTrailDist(e.target.value)}
          />
          <input
            type="text"
            className="ticket-input tabular"
            style={{ width: 64 }}
            value={trailAct}
            placeholder="Act"
            aria-label="Trailing activation"
            onChange={(e) => setTrailAct(e.target.value)}
          />
          <input
            type="text"
            className="ticket-input tabular"
            style={{ width: 58 }}
            value={trailStepInput}
            placeholder="Step"
            aria-label="Trailing step"
            onChange={(e) => setTrailStepInput(e.target.value)}
          />
          <select
            className="ticket-select-compact"
            value={trailUnit}
            onChange={(e) => setTrailUnit(e.target.value as DistanceUnit)}
          >
            <option value="pips">pips</option>
            <option value="price">price</option>
            <option value="ticks">ticks</option>
            <option value="points">points</option>
          </select>
          <button
            type="button"
            className="btn btn-primary btn-compact"
            onClick={() => void submitTrailingUpdate(false)}
          >
            Save
          </button>
          {trailPos.trailing_stop && (
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => void submitTrailingUpdate(true)}
            >
              Clear Trail
            </button>
          )}
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setTrailPos(null)}
          >
            Cancel
          </button>
          {trailErr && <span className="ticket-inline-error">{trailErr}</span>}
        </div>
      )}

      {loading && positions.length === 0 ? (
        <div className="dock-state-empty">Loading open positions...</div>
      ) : positions.length === 0 ? (
        <div className="dock-state-empty">No open positions in this session.</div>
      ) : (
        <div className="dock-table-scroll">
          <table className="dock-table" style={{ minWidth: totalMinWidth }}>
            <thead>
              <tr>
                {POSITION_COLUMNS.map((col) => {
                  const w = getWidth(col.id, col.defaultWidth);
                  return (
                    <th
                      key={col.id}
                      style={{ width: w, minWidth: w }}
                      className={col.align === 'right' ? 'num' : undefined}
                    >
                      <span>{col.label}</span>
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
              {positions.map((pos) => (
                <PositionRow
                  key={pos.id}
                  pos={pos}
                  selected={selectedPositionId === pos.id}
                  isNetting={isNetting}
                  currency={currency}
                  digits={digits}
                  lotStep={lotStep}
                  displayTimezone={displayTimezone}
                  disabled={disabled}
                  busy={busyId === pos.id}
                  editingField={editing?.id === pos.id ? editing.field : null}
                  editDraft={editing?.id === pos.id ? editing.draft : ''}
                  editError={editing?.id === pos.id ? editing.error : null}
                  partialOpen={partialPos?.id === pos.id}
                  trailOpen={trailPos?.id === pos.id}
                  onSelect={onSelectPosition}
                  onStartEdit={(id, field, val) =>
                    setEditing({ id, field, draft: val ?? '', error: null })
                  }
                  onChangeEditDraft={(val) =>
                    setEditing((prev) => (prev ? { ...prev, draft: val, error: null } : null))
                  }
                  onCommitEdit={(id, field) => void commitInlineEdit(id, field)}
                  onCancelEdit={() => setEditing(null)}
                  onClose={(id) => void handleClose(id)}
                  onOpenPartial={(p) => {
                    setPartialPos(p);
                    setPartialErr(null);
                  }}
                  onReverse={(id) => void handleReverse(id)}
                  onBreakEven={(id) => void handleBreakEven(id)}
                  onOpenTrail={(p) => {
                    setTrailPos(p);
                    setTrailErr(null);
                  }}
                />
              ))}
            </tbody>
            <tfoot>
              <tr className="dock-totals-row">
                <td colSpan={2}>
                  Totals ({positions.length})
                </td>
                <td className="num tabular">{totalLots}</td>
                <td colSpan={4} />
                <td
                  className={`num tabular ${compareDecimalStrings(totalPnl, '0') >= 0 ? 'pnl-pos' : 'pnl-neg'}`}
                >
                  {formatMoney(totalPnl, currency, { signed: true })}
                </td>
                <td className="num tabular">{formatSignedPips(totalPips)}</td>
                <td />
                <td className="num tabular">{formatMoney(totalSwap, currency, { signed: true })}</td>
                <td className="num tabular">{formatMoney(totalComm, currency)}</td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {bulkConfirm && (
        <BulkConfirmModal
          request={bulkConfirm}
          busy={bulkBusy}
          onCancel={() => setBulkConfirm(null)}
        />
      )}
    </div>
  );
}
