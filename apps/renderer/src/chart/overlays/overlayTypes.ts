import type {
  OrderSchema,
  OrderSide,
  OrderType,
  PositionSchema,
  TradingQuoteResponse,
  TradingRulesStateSchema,
} from '@trading-astra/shared-types';
import type {
  ChartTradeLabelMode,
  MappedTradeMarker,
  TimelineBarRef,
} from '../../trading/chartOverlayMath';

export interface TicketDraftOverlayState {
  active: boolean;
  side: OrderSide;
  orderType: OrderType;
  entryPriceStr: string | null;
  stopPriceStr: string | null;
  limitPriceStr: string | null;
  slPriceStr: string | null;
  tpPriceStr: string | null;
  slPnlStr?: string | null;
  tpPnlStr?: string | null;
  rrRatioStr?: string | null;
  valid?: boolean;
}

export interface ActiveLineDragState {
  ownerId: string;
  ownerKind: 'position' | 'order' | 'draft' | 'tool';
  field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop';
  originalPriceStr: string;
  currentPriceStr: string;
  currentPriceNum: number;
  valid: boolean;
  rejectionReason: string | null;
  badgeText: string;
  pipsText: string | null;
  pnlText: string | null;
  rrText: string | null;
  pointerX: number;
  pointerY: number;
}

export interface PositionToolPlacement {
  side: OrderSide;
  orderType: OrderType;
  anchorTimeSec: number;
  entryPriceStr: string;
  slPriceStr: string;
  tpPriceStr: string;
  suggestedVolume: string;
  actualRiskAmount: string;
  actualRiskPercent: string;
  pnlAtSl: string | null;
  pnlAtTp: string | null;
  rrRatio: string | null;
  slPips: string | null;
  tpPips: string | null;
  requiredMargin: string;
  clamped: boolean;
  clampNote: string | null;
  valid: boolean;
  rejectionReason: string | null;
  accountCurrency: string;
}

export interface TradingOverlaySnapshot {
  enabled: boolean;
  readOnly: boolean;
  disabled: boolean;
  theme: 'dark' | 'light';
  symbol: string;
  timeframe: string;
  digits: number;
  lotStep: string;
  currency: string;
  cursorUtc: string | null;
  quote: TradingQuoteResponse | null;
  rules: TradingRulesStateSchema | null;
  openPositions: readonly PositionSchema[];
  pendingOrders: readonly OrderSchema[];
  closedPositions: readonly PositionSchema[];
  historyOrders: readonly OrderSchema[];
  selectedPositionId: string | null;
  showTradeLines: boolean;
  labelMode: ChartTradeLabelMode;
  showTradeMarkers: boolean;
  showPendingMarkers: boolean;
  draftOrder: TicketDraftOverlayState | null;
  positionTool: PositionToolPlacement | null;
  activeDrag: ActiveLineDragState | null;
  hoveredTargetId: string | null;
  hoveredBarTimes: readonly TimelineBarRef[];
  levelMetricsByKey?: Readonly<
    Record<
      string,
      {
        pnlAtSl: string | null;
        pnlAtTp: string | null;
        rrRatio: string | null;
      }
    >
  >;
  onPositionToolLayout?: (rect: PositionToolScreenRect | null) => void;
}

export interface PositionToolScreenRect {
  x1: number;
  x2: number;
  entryY: number;
  slY: number;
  tpY: number;
  plotHeight: number;
}

export type OverlayHitResult =
  | {
      type: 'close-position';
      positionId: string;
      cursor: 'pointer';
      rect: HitRect;
    }
  | {
      type: 'cancel-order';
      orderId: string;
      cursor: 'pointer';
      rect: HitRect;
    }
  | {
      type: 'select-position';
      positionId: string;
      id: string;
      cursor: 'pointer';
      rect: HitRect;
    }
  | {
      type: 'drag-line';
      id: string;
      ownerId: string;
      ownerKind: 'position' | 'order' | 'draft';
      field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop';
      priceStr: string;
      priceNum: number;
      cursor: 'ns-resize';
    }
  | {
      type: 'drag-tool-handle';
      id: string;
      field: 'entry' | 'sl' | 'tp';
      priceStr: string;
      priceNum: number;
      cursor: 'ns-resize';
    }
  | {
      type: 'scroll-to-price';
      id: string;
      priceNum: number;
      cursor: 'pointer';
      rect: HitRect;
    }
  | {
      type: 'hover-marker';
      id: string;
      marker: MappedTradeMarker;
      x: number;
      y: number;
      cursor: 'pointer';
    };

export interface HitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
