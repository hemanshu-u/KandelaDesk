import {
  Bell,
  ChevronRight,
  Copy,
  Eraser,
  LayoutTemplate,
  PlusCircle,
  RotateCcw,
  Settings,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChartTemplateSchema, OrderSide, OrderType } from '@trading-astra/shared-types';
import type { RightClickOrderAction } from '../../trading/chartOverlayMath';

interface ChartOrderContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  symbol: string;
  priceLabel: string;
  actions: readonly RightClickOrderAction[];
  onSelectAction: (side: OrderSide, orderType: OrderType) => void;
  onSelectAlert?: (priceStr: string) => void;
  onResetView?: () => void;
  onCopyPrice?: (priceStr: string) => void;
  onOpenOrderTicketAtPrice?: (priceStr: string) => void;
  canPlaceOrderTicket?: boolean;
  chartTemplates?: readonly ChartTemplateSchema[];
  activeTemplateId?: string | null;
  templatesReadOnly?: boolean;
  onApplyChartTemplate?: (templateId: string) => Promise<void> | void;
  drawingCount?: number;
  drawingsReadOnly?: boolean;
  onRemoveAllDrawings?: () => void;
  indicatorCount?: number;
  indicatorsReadOnly?: boolean;
  onRemoveAllIndicators?: () => void;
  onOpenSettings?: () => void;
  onClose: () => void;
}

export function ChartOrderContextMenu({
  open,
  x,
  y,
  symbol,
  priceLabel,
  actions,
  onSelectAction,
  onSelectAlert,
  onResetView,
  onCopyPrice,
  onOpenOrderTicketAtPrice,
  canPlaceOrderTicket = false,
  chartTemplates = [],
  activeTemplateId = null,
  templatesReadOnly = false,
  onApplyChartTemplate,
  drawingCount = 0,
  drawingsReadOnly = false,
  onRemoveAllDrawings,
  indicatorCount = 0,
  indicatorsReadOnly = false,
  onRemoveAllIndicators,
  onOpenSettings,
  onClose,
}: ChartOrderContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [templateSubmenuOpen, setTemplateSubmenuOpen] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setTemplateSubmenuOpen(false);
        onClose();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setTemplateSubmenuOpen(false);
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onClose]);

  const effectiveSubmenuOpen = open && templateSubmenuOpen;

  if (!open) return null;

  return (
    <div
      ref={menuRef}
      className="chart-context-menu"
      data-testid="chart-order-context-menu"
      role="menu"
      aria-label={`Chart context menu on ${symbol} at ${priceLabel}`}
      style={{ left: `${x}px`, top: `${y}px` }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="chart-context-head">
        <span>{symbol}</span>
        <span className="tabular">{priceLabel}</span>
      </div>
      <div className="chart-context-items">
        {onResetView && (
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-reset-view"
            className="chart-context-item"
            onClick={() => {
              onResetView();
              onClose();
            }}
          >
            <span className="chart-context-item-left">
              <RotateCcw size={13} aria-hidden="true" />
              <span>Reset chart view</span>
            </span>
            <span className="chart-context-hint mono">Alt+R</span>
          </button>
        )}

        {onCopyPrice && (
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-copy-price"
            className="chart-context-item"
            onClick={() => {
              onCopyPrice(priceLabel);
              onClose();
            }}
          >
            <span className="chart-context-item-left">
              <Copy size={13} aria-hidden="true" />
              <span className="tabular">Copy price {priceLabel}</span>
            </span>
          </button>
        )}

        {(onResetView || onCopyPrice) && actions.length > 0 && (
          <div className="chart-context-sep" role="separator" />
        )}

        {actions.map((action) => {
          const isAlert = action.id === 'set_alert';
          const isBuy = action.side === 'buy';
          return (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              data-testid={`ctx-order-${action.id}`}
              className={`chart-context-item ${isBuy ? 'is-buy' : action.side === 'sell' ? 'is-sell' : ''}`}
              disabled={!action.enabled}
              title={action.disabledReason ?? action.label}
              onClick={() => {
                if (!action.enabled) return;
                if (isAlert) {
                  onSelectAlert?.(priceLabel);
                  onClose();
                } else if (action.side && action.orderType) {
                  onSelectAction(action.side, action.orderType);
                }
              }}
            >
              <span className="chart-context-item-left">
                {isAlert ? (
                  <Bell size={13} aria-hidden="true" />
                ) : isBuy ? (
                  <TrendingUp size={13} aria-hidden="true" />
                ) : (
                  <TrendingDown size={13} aria-hidden="true" />
                )}
                <span>{action.label}</span>
              </span>
              {isAlert ? (
                <span className="chart-context-hint mono">
                  {action.enabled ? 'Alt+Shift+A' : 'Locked'}
                </span>
              ) : (
                !action.enabled &&
                action.disabledReason && <span className="chart-context-hint">Invalid</span>
              )}
            </button>
          );
        })}

        {onOpenOrderTicketAtPrice && (
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-add-order-ticket"
            className="chart-context-item"
            disabled={!canPlaceOrderTicket}
            title={
              canPlaceOrderTicket
                ? `Open order ticket on ${symbol} at ${priceLabel}`
                : 'Open an active session to place orders'
            }
            onClick={() => {
              if (!canPlaceOrderTicket) return;
              onOpenOrderTicketAtPrice(priceLabel);
              onClose();
            }}
          >
            <span className="chart-context-item-left">
              <PlusCircle size={13} aria-hidden="true" />
              <span className="tabular">
                Add order on {symbol} at {priceLabel}...
              </span>
            </span>
            <span className="chart-context-hint mono">Shift+T</span>
          </button>
        )}

        {(onApplyChartTemplate || onRemoveAllDrawings || onRemoveAllIndicators) && (
          <div className="chart-context-sep" role="separator" />
        )}

        {onApplyChartTemplate && (
          <div
            className="chart-context-submenu-wrap"
            onMouseEnter={() => setTemplateSubmenuOpen(true)}
            onMouseLeave={() => setTemplateSubmenuOpen(false)}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={effectiveSubmenuOpen}
              data-testid="ctx-chart-template"
              className="chart-context-item"
              onClick={() => setTemplateSubmenuOpen((v) => !v)}
            >
              <span className="chart-context-item-left">
                <LayoutTemplate size={13} aria-hidden="true" />
                <span>Chart template</span>
              </span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>

            {effectiveSubmenuOpen && (
              <div
                className="chart-context-submenu"
                role="menu"
                aria-label="Apply chart template"
              >
                {chartTemplates.length === 0 ? (
                  <div className="chart-context-empty-sub">No templates saved yet</div>
                ) : (
                  chartTemplates.map((tpl) => {
                    const isActive = tpl.id === activeTemplateId;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        role="menuitem"
                        disabled={templatesReadOnly}
                        className={`chart-context-item ${isActive ? 'is-active' : ''}`}
                        title={
                          templatesReadOnly
                            ? 'Read-only ended session'
                            : `Apply "${tpl.name}"`
                        }
                        onClick={() => {
                          if (templatesReadOnly) return;
                          void onApplyChartTemplate(tpl.id);
                          onClose();
                        }}
                      >
                        <span className="chart-context-item-left">
                          <span>{tpl.name}</span>
                        </span>
                        {tpl.is_default && <span className="chart-context-hint">Default</span>}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        {onRemoveAllDrawings && (
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-remove-all-drawings"
            className="chart-context-item"
            disabled={drawingsReadOnly || drawingCount === 0}
            title={
              drawingsReadOnly
                ? 'Drawings are read-only in ended sessions'
                : drawingCount === 0
                  ? 'No drawings to remove'
                  : `Remove all ${drawingCount} drawing(s)`
            }
            onClick={() => {
              if (drawingsReadOnly || drawingCount === 0) return;
              onRemoveAllDrawings();
              onClose();
            }}
          >
            <span className="chart-context-item-left">
              <Eraser size={13} aria-hidden="true" />
              <span>
                Remove {drawingCount} drawing{drawingCount === 1 ? '' : 's'}
              </span>
            </span>
          </button>
        )}

        {onRemoveAllIndicators && (
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-remove-all-indicators"
            className="chart-context-item"
            disabled={indicatorsReadOnly || indicatorCount === 0}
            title={
              indicatorsReadOnly
                ? 'Indicators are read-only in ended sessions'
                : indicatorCount === 0
                  ? 'No indicators to remove'
                  : `Remove all ${indicatorCount} indicator(s)`
            }
            onClick={() => {
              if (indicatorsReadOnly || indicatorCount === 0) return;
              onRemoveAllIndicators();
              onClose();
            }}
          >
            <span className="chart-context-item-left">
              <Eraser size={13} aria-hidden="true" />
              <span>
                Remove {indicatorCount} indicator{indicatorCount === 1 ? '' : 's'}
              </span>
            </span>
          </button>
        )}

        {onOpenSettings && (
          <>
            <div className="chart-context-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              data-testid="ctx-open-settings"
              className="chart-context-item"
              onClick={() => {
                onOpenSettings();
                onClose();
              }}
            >
              <span className="chart-context-item-left">
                <Settings size={13} aria-hidden="true" />
                <span>Settings...</span>
              </span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
