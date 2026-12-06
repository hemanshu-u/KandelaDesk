import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Edit3,
  Link2,
  X,
} from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import type {
  OrderSchema,
  TradingQuoteResponse,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../../../api/client';
import { formatReplayClockDisplay } from '../../../replay/replayDateUtils';
import { formatLots, formatPrice, parseDecimal } from '../../../trading/decimalMath';
import type { TradingNotice } from '../../../trading/tradingStore';
import { BulkConfirmModal } from './dockTypes';
import {
  handleTableRowArrowNav,
  useColumnWidths,
  type BulkConfirmRequest,
  type DockColumnDef,
} from './dockUtils';

const ORDER_COLUMNS: readonly DockColumnDef[] = [
  { id: 'select', label: '', defaultWidth: 32 },
  { id: 'id', label: 'ID', defaultWidth: 88 },
  { id: 'type', label: 'Type', defaultWidth: 86 },
  { id: 'side', label: 'Side', defaultWidth: 72 },
  { id: 'lots', label: 'Lots', defaultWidth: 70, align: 'right' },
  { id: 'prices', label: 'Trigger / Price', defaultWidth: 132, align: 'right' },
  { id: 'sl', label: 'SL', defaultWidth: 86, align: 'right' },
  { id: 'tp', label: 'TP', defaultWidth: 86, align: 'right' },
  { id: 'tif', label: 'TIF / Expiry', defaultWidth: 152 },
  { id: 'status', label: 'Status', defaultWidth: 86 },
  { id: 'created', label: 'Created Time', defaultWidth: 144 },
  { id: 'oco', label: 'OCO Group', defaultWidth: 96 },
  { id: 'actions', label: 'Actions', defaultWidth: 142 },
];

interface OrderRowProps {
  order: OrderSchema;
  checked: boolean;
  digits: number;
  lotStep: string;
  displayTimezone: string;
  disabled: boolean;
  busy: boolean;
  onToggleSelect: (id: string) => void;
  onModifyClick: (ord: OrderSchema) => void;
  onCancelClick: (id: string) => void;
}

const OrderRow = memo(function OrderRow({
  order,
  checked,
  digits,
  lotStep,
  displayTimezone,
  disabled,
  busy,
  onToggleSelect,
  onModifyClick,
  onCancelClick,
}: OrderRowProps) {
  const isBuy = order.side === 'buy';
  const priceDisplay =
    order.type === 'stop_limit'
      ? `${formatPrice(order.stop_price, digits)} → ${formatPrice(order.limit_price, digits)}`
      : formatPrice(order.price ?? order.stop_price, digits);

  return (
    <tr tabIndex={0} onKeyDown={handleTableRowArrowNav}>
      <td>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled || Boolean(order.oco_group_id)}
          aria-label={`Select order ${order.id} for OCO`}
          onChange={() => onToggleSelect(order.id)}
        />
      </td>
      <td className="tabular">{order.id}</td>
      <td>{order.type.replace('_', '-').toUpperCase()}</td>
      <td>
        <span className={`side-pill side-${order.side}`}>
          {isBuy ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
          <span>{isBuy ? 'BUY' : 'SELL'}</span>
        </span>
      </td>
      <td className="num tabular">{formatLots(order.volume, lotStep)}</td>
      <td className="num tabular">{priceDisplay}</td>
      <td className="num tabular">{order.sl ? formatPrice(order.sl, digits) : '—'}</td>
      <td className="num tabular">{order.tp ? formatPrice(order.tp, digits) : '—'}</td>
      <td className="tabular">
        {order.time_in_force.toUpperCase()}
        {order.expire_time ? ` · ${formatReplayClockDisplay(order.expire_time, displayTimezone)}` : ''}
      </td>
      <td>
        <span className="badge">{order.status}</span>
      </td>
      <td className="tabular">{formatReplayClockDisplay(order.created_time, displayTimezone)}</td>
      <td>
        {order.oco_group_id ? (
          <span
            className="trade-chip chip-accent"
            title={`Linked OCO group ${order.oco_group_id}${order.oco_cancel_on_manual_cancel ? ' (cancel siblings on manual cancel)' : ''}`}
          >
            <Link2 size={10} /> {order.oco_group_id}
          </span>
        ) : (
          '—'
        )}
      </td>
      <td>
        <div className="row-actions">
          <button
            type="button"
            className="btn-xs"
            disabled={disabled || busy}
            onClick={() => onModifyClick(order)}
          >
            <Edit3 size={11} /> Modify
          </button>
          <button
            type="button"
            className="btn-xs btn-sell-soft"
            disabled={disabled || busy}
            onClick={() => onCancelClick(order.id)}
          >
            <X size={11} /> Cancel
          </button>
        </div>
      </td>
    </tr>
  );
});

interface OrdersTabProps {
  apiClient: KandelaApiClient | null;
  replayId: string | null;
  orders: readonly OrderSchema[];
  loading: boolean;
  error: { code: string; message: string } | null;
  quote: TradingQuoteResponse | null;
  disabled: boolean;
  displayTimezone: string;
  storedWidths: Record<string, Record<string, number>>;
  onResizeColumn: (tableKey: string, columnKey: string, widthPx: number) => void;
  onMutationState: (state: TradingStateResponse, toast?: Omit<TradingNotice, 'id'>) => void;
  onActionError: (err: unknown, title?: string) => void;
}

export function OrdersTab({
  apiClient,
  replayId,
  orders,
  loading,
  error,
  quote,
  disabled,
  displayTimezone,
  storedWidths,
  onResizeColumn,
  onMutationState,
  onActionError,
}: OrdersTabProps) {
  const digits = quote?.digits ?? 2;
  const lotStep = quote?.lot_step ?? '0.01';

  const { getWidth, startColumnResize, totalMinWidth } = useColumnWidths(
    'orders',
    ORDER_COLUMNS,
    storedWidths,
    onResizeColumn,
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [ocoCancelSibling, setOcoCancelSibling] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirmRequest | null>(null);

  const [modOrder, setModOrder] = useState<OrderSchema | null>(null);
  const [modPrice, setModPrice] = useState('');
  const [modStop, setModStop] = useState('');
  const [modLimit, setModLimit] = useState('');
  const [modSl, setModSl] = useState('');
  const [modTp, setModTp] = useState('');
  const [modError, setModError] = useState<string | null>(null);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const validOcoSelection = useMemo(
    () =>
      selectedIds.filter((id) =>
        orders.some((o) => o.id === id && o.status === 'pending' && !o.oco_group_id),
      ),
    [selectedIds, orders],
  );

  const handleLinkOco = async () => {
    if (!apiClient || !replayId || validOcoSelection.length < 2) return;
    setBulkBusy(true);
    try {
      const res = await apiClient.linkTradingOrdersOco({
        replay_id: replayId,
        order_ids: validOcoSelection,
        cancel_on_manual_cancel: ocoCancelSibling,
      });
      setSelectedIds([]);
      onMutationState(res.state, {
        dedupeKey: `ord-oco-${validOcoSelection.join(',')}`,
        severity: 'info',
        title: 'Orders Linked as OCO',
        detail: `Linked ${validOcoSelection.join(', ')}`,
      });
    } catch (err) {
      onActionError(err, 'OCO Link Failed');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleCancelOrder = useCallback(
    async (id: string) => {
      if (!apiClient || !replayId || busyId) return;
      setBusyId(id);
      try {
        const res = await apiClient.cancelTradingOrder(id, replayId);
        onMutationState(res.state, {
          dedupeKey: `ord-cancel-${id}`,
          severity: 'info',
          title: 'Order Cancelled',
          detail: `Cancelled order ${id}.`,
        });
      } catch (err) {
        onActionError(err, 'Cancel Order Failed');
      } finally {
        setBusyId(null);
      }
    },
    [apiClient, replayId, busyId, onMutationState, onActionError],
  );

  const handleCancelAllClick = () => {
    setBulkConfirm({
      title: 'Cancel All Pending Orders?',
      message: `This will cancel all ${orders.length} resting pending order${orders.length === 1 ? '' : 's'}.`,
      confirmLabel: 'Cancel All Orders',
      danger: true,
      onConfirm: async () => {
        if (!apiClient || !replayId) return;
        setBulkBusy(true);
        try {
          const res = await apiClient.cancelAllTradingOrders({ replay_id: replayId });
          setBulkConfirm(null);
          setSelectedIds([]);
          onMutationState(res.state, {
            dedupeKey: 'ord-cancel-all',
            severity: 'info',
            title: 'Pending Orders Cancelled',
            detail: `Cancelled ${res.order_ids?.length ?? 0} order(s).`,
          });
        } catch (err) {
          setBulkConfirm(null);
          onActionError(err, 'Cancel All Failed');
        } finally {
          setBulkBusy(false);
        }
      },
    });
  };

  const submitModifyOrder = async () => {
    if (!apiClient || !replayId || !modOrder) return;
    if (modSl.trim() && !parseDecimal(modSl)) {
      setModError('Invalid SL price.');
      return;
    }
    if (modTp.trim() && !parseDecimal(modTp)) {
      setModError('Invalid TP price.');
      return;
    }
    setBusyId(modOrder.id);
    setModError(null);
    try {
      const res = await apiClient.modifyTradingOrder(modOrder.id, {
        replay_id: replayId,
        price:
          modOrder.type !== 'stop_limit' && modPrice.trim() ? modPrice.trim() : undefined,
        stop_price:
          modOrder.type === 'stop_limit' && modStop.trim() ? modStop.trim() : undefined,
        limit_price:
          modOrder.type === 'stop_limit' && modLimit.trim() ? modLimit.trim() : undefined,
        sl: modSl.trim() || undefined,
        tp: modTp.trim() || undefined,
        clear_sl: modOrder.sl !== null && modSl.trim() === '',
        clear_tp: modOrder.tp !== null && modTp.trim() === '',
      });
      setModOrder(null);
      onMutationState(res.state, {
        dedupeKey: `ord-mod-${modOrder.id}`,
        severity: 'info',
        title: 'Order Modified',
        detail: `${modOrder.id} updated cleanly.`,
      });
    } catch (err) {
      setModError(err instanceof KandelaApiError ? `[${err.code}] ${err.message}` : 'Modify failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="dock-tab-panel">
      <div className="dock-toolbar">
        <span className="dock-toolbar-meta tabular">
          Pending Orders: <strong>{orders.length}</strong>
        </span>
        <div className="dock-toolbar-actions">
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={ocoCancelSibling}
              disabled={disabled}
              onChange={(e) => setOcoCancelSibling(e.target.checked)}
            />
            <span>OCO cancel sibling</span>
          </label>
          <button
            type="button"
            className="btn btn-compact"
            disabled={disabled || bulkBusy || validOcoSelection.length < 2}
            onClick={() => void handleLinkOco()}
          >
            <Link2 size={12} /> Link OCO ({validOcoSelection.length})
          </button>
          <button
            type="button"
            className="btn btn-compact btn-sell"
            disabled={disabled || bulkBusy || orders.length === 0}
            onClick={handleCancelAllClick}
          >
            Cancel All ({orders.length})
          </button>
        </div>
      </div>

      {error && (
        <div className="dock-inline-banner banner-error">
          <strong>{error.code}:</strong> {error.message}
        </div>
      )}

      {modOrder && (
        <div className="dock-inline-editor">
          <span>
            Modify <strong>{modOrder.id}</strong>:
          </span>
          {modOrder.type === 'stop_limit' ? (
            <>
              <input
                type="text"
                className="ticket-input tabular"
                style={{ width: 82 }}
                value={modStop}
                placeholder="Stop Px"
                aria-label="Modify Stop Price"
                onChange={(e) => setModStop(e.target.value)}
              />
              <input
                type="text"
                className="ticket-input tabular"
                style={{ width: 82 }}
                value={modLimit}
                placeholder="Limit Px"
                aria-label="Modify Limit Price"
                onChange={(e) => setModLimit(e.target.value)}
              />
            </>
          ) : (
            <input
              type="text"
              className="ticket-input tabular"
              style={{ width: 84 }}
              value={modPrice}
              placeholder="Price"
              aria-label="Modify Order Price"
              onChange={(e) => setModPrice(e.target.value)}
            />
          )}
          <input
            type="text"
            className="ticket-input tabular"
            style={{ width: 78 }}
            value={modSl}
            placeholder="SL"
            aria-label="Modify Order SL"
            onChange={(e) => setModSl(e.target.value)}
          />
          <input
            type="text"
            className="ticket-input tabular"
            style={{ width: 78 }}
            value={modTp}
            placeholder="TP"
            aria-label="Modify Order TP"
            onChange={(e) => setModTp(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-compact"
            disabled={busyId === modOrder.id}
            onClick={() => void submitModifyOrder()}
          >
            <Check size={12} /> Save
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setModOrder(null)}
          >
            Cancel
          </button>
          {modError && <span className="ticket-inline-error">{modError}</span>}
        </div>
      )}

      {loading && orders.length === 0 ? (
        <div className="dock-state-empty">Loading pending orders...</div>
      ) : orders.length === 0 ? (
        <div className="dock-state-empty">No resting pending orders.</div>
      ) : (
        <div className="dock-table-scroll">
          <table className="dock-table" style={{ minWidth: totalMinWidth }}>
            <thead>
              <tr>
                {ORDER_COLUMNS.map((col) => {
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
              {orders.map((ord) => (
                <OrderRow
                  key={ord.id}
                  order={ord}
                  checked={selectedIds.includes(ord.id)}
                  digits={digits}
                  lotStep={lotStep}
                  displayTimezone={displayTimezone}
                  disabled={disabled}
                  busy={busyId === ord.id}
                  onToggleSelect={toggleSelect}
                  onModifyClick={(target) => {
                    setModOrder(target);
                    setModPrice(target.price ?? target.stop_price ?? '');
                    setModStop(target.stop_price ?? '');
                    setModLimit(target.limit_price ?? '');
                    setModSl(target.sl ?? '');
                    setModTp(target.tp ?? '');
                    setModError(null);
                  }}
                  onCancelClick={(id) => void handleCancelOrder(id)}
                />
              ))}
            </tbody>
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
