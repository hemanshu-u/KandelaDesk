import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import {
  aggregatePositionsForOverlay,
  buildTradeMarkersForSeries,
  formatPositionPnlLabel,
  layoutRightEdgeTags,
  type OverlayTagBracketHandle,
  type OverlayTagInput,
} from '../../trading/chartOverlayMath';
import { formatLots, formatMoney, formatPrice, parseDecimal } from '../../trading/decimalMath';
import type {
  HitRect,
  OverlayHitResult,
  PositionToolScreenRect,
  TradingOverlaySnapshot,
} from './overlayTypes';

interface RenderedLineHitItem {
  id: string;
  ownerId: string;
  ownerKind: 'position' | 'order' | 'draft';
  field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop';
  priceStr: string;
  priceNum: number;
  y: number;
  draggable: boolean;
  selectablePositionId?: string;
}

interface RenderedToolHandleHit {
  id: string;
  field: 'entry' | 'sl' | 'tp';
  priceStr: string;
  priceNum: number;
  y: number;
  x1: number;
  x2: number;
}

interface RenderedMarkerHit {
  id: string;
  x: number;
  y: number;
  marker: ReturnType<typeof buildTradeMarkersForSeries>['markers'][number];
}

interface InternalHitTable {
  closeButtons: Array<{ positionId: string; rect: HitRect }>;
  cancelButtons: Array<{ orderId: string; rect: HitRect }>;
  bracketHandles: Array<{
    id: string;
    ownerId: string;
    ownerKind: 'position' | 'order';
    field: 'sl' | 'tp';
    priceStr: string;
    priceNum: number;
    rect: HitRect;
  }>;
  offscreenButtons: Array<{ id: string; priceNum: number; rect: HitRect }>;
  tagBodies: Array<{
    id: string;
    ownerId: string;
    ownerKind: 'position' | 'order' | 'draft';
    field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop';
    priceStr: string;
    priceNum: number;
    draggable: boolean;
    selectablePositionId?: string;
    rect: HitRect;
  }>;
  lines: RenderedLineHitItem[];
  toolHandles: RenderedToolHandleHit[];
  markers: RenderedMarkerHit[];
}

function createEmptyHits(): InternalHitTable {
  return {
    closeButtons: [],
    cancelButtons: [],
    bracketHandles: [],
    offscreenButtons: [],
    tagBodies: [],
    lines: [],
    toolHandles: [],
    markers: [],
  };
}

function pointInRect(x: number, y: number, r: HitRect, pad = 2): boolean {
  return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

interface Palette {
  buy: string;
  sell: string;
  sl: string;
  tp: string;
  pending: string;
  draft: string;
  hint: string;
  invalid: string;
  tagBg: string;
  tagBgSelected: string;
  tagBorder: string;
  tagText: string;
  closeBg: string;
  winFill: string;
  lossFill: string;
  markerText: string;
}

function resolvePalette(theme: 'dark' | 'light'): Palette {
  if (theme === 'light') {
    return {
      buy: '#15803d',
      sell: '#dc2626',
      sl: '#e11d48',
      tp: '#059669',
      pending: '#7c3aed',
      draft: '#ec4899',
      hint: '#6e6a85',
      invalid: '#dc2626',
      tagBg: 'rgba(255, 255, 255, 0.96)',
      tagBgSelected: 'rgba(237, 233, 254, 0.98)',
      tagBorder: '#dcd9e8',
      tagText: '#171622',
      closeBg: 'rgba(15, 23, 42, 0.08)',
      winFill: 'rgba(22, 163, 74, 0.14)',
      lossFill: 'rgba(220, 38, 38, 0.13)',
      markerText: '#0f172a',
    };
  }
  return {
    buy: '#22c55e',
    sell: '#ef4444',
    sl: '#fb7185',
    tp: '#34d399',
    pending: '#c084fc',
    draft: '#f472b6',
    hint: '#a19eb4',
    invalid: '#f87171',
    tagBg: 'rgba(17, 17, 24, 0.96)',
    tagBgSelected: 'rgba(88, 28, 135, 0.94)',
    tagBorder: '#37344a',
    tagText: '#f1eff7',
    closeBg: 'rgba(255, 255, 255, 0.10)',
    winFill: 'rgba(34, 197, 94, 0.14)',
    lossFill: 'rgba(239, 68, 68, 0.14)',
    markerText: '#e2e8f0',
  };
}

function buildMissingBracketHandles(params: {
  enabled: boolean;
  ownerId: string;
  ownerKind: 'position' | 'order';
  idPrefix: string;
  entryPriceStr: string;
  hasSl: boolean;
  hasTp: boolean;
  draggingSl: boolean;
  draggingTp: boolean;
  tpColor: string;
  slColor: string;
}): OverlayTagBracketHandle[] {
  if (!params.enabled) return [];
  const price = Number(params.entryPriceStr);
  if (!Number.isFinite(price)) return [];
  const handles: OverlayTagBracketHandle[] = [];
  if (!params.hasTp && !params.draggingTp) {
    handles.push({
      id: `${params.idPrefix}-add-tp`,
      ownerId: params.ownerId,
      ownerKind: params.ownerKind,
      field: 'tp',
      text: 'TP',
      priceStr: params.entryPriceStr,
      price,
      color: params.tpColor,
    });
  }
  if (!params.hasSl && !params.draggingSl) {
    handles.push({
      id: `${params.idPrefix}-add-sl`,
      ownerId: params.ownerId,
      ownerKind: params.ownerKind,
      field: 'sl',
      text: 'SL',
      priceStr: params.entryPriceStr,
      price,
      color: params.slColor,
    });
  }
  return handles;
}

class OverlayPaneView implements IPrimitivePaneView {
  private readonly owner: TradingChartOverlayPrimitive;

  constructor(owner: TradingChartOverlayPrimitive) {
    this.owner = owner;
  }

  zOrder(): 'top' {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer | null {
    return this.owner.getRenderer();
  }
}

export class TradingChartOverlayPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdateFn: (() => void) | null = null;
  private state: TradingOverlaySnapshot | null = null;
  private hits: InternalHitTable = createEmptyHits();
  private readonly view: OverlayPaneView;
  private readonly paneViewsArr: readonly IPrimitivePaneView[];
  private cachedBuiltMarkers: {
    closedPositions: TradingOverlaySnapshot['closedPositions'];
    openPosSig: string;
    historyOrders: TradingOverlaySnapshot['historyOrders'];
    timeframe: string;
    showTradeMarkers: boolean;
    showPendingMarkers: boolean;
    digits: number;
    lotStep: string;
    currency: string;
    barsFirstTime: number | null;
    barsLastTime: number | null;
    barsLen: number;
    result: ReturnType<typeof buildTradeMarkersForSeries>;
  } | null = null;

  constructor() {
    this.view = new OverlayPaneView(this);
    this.paneViewsArr = [this.view];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdateFn = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdateFn = null;
    this.hits = createEmptyHits();
    this.cachedBuiltMarkers = null;
  }

  setState(next: TradingOverlaySnapshot | null): void {
    this.state = next;
    this.requestUpdateFn?.();
  }

  priceToY(price: number): number | null {
    if (!this.series || !Number.isFinite(price)) return null;
    const y = this.series.priceToCoordinate(price);
    return typeof y === 'number' && Number.isFinite(y) ? y : null;
  }

  yToPrice(y: number): number | null {
    if (!this.series || !Number.isFinite(y)) return null;
    const p = this.series.coordinateToPrice(y);
    return typeof p === 'number' && Number.isFinite(p) ? Number(p) : null;
  }

  private resolveCachedTradeMarkers(snap: TradingOverlaySnapshot): ReturnType<typeof buildTradeMarkersForSeries> {
    const bars = snap.hoveredBarTimes;
    const first = bars[0];
    const last = bars[bars.length - 1];
    const barsFirstTime = first ? ('timeSec' in first ? first.timeSec : first.time) : null;
    const barsLastTime = last ? ('timeSec' in last ? last.timeSec : last.time) : null;
    const openPosSig =
      snap.openPositions.length === 0
        ? ''
        : snap.openPositions.map((p) => `${p.id}:${p.volume}`).join('|');

    const prev = this.cachedBuiltMarkers;
    const barsOnlyGrewForward =
      prev !== null &&
      prev.barsFirstTime === barsFirstTime &&
      bars.length >= prev.barsLen &&
      (barsLastTime ?? 0) >= (prev.barsLastTime ?? 0);
    if (
      prev &&
      barsOnlyGrewForward &&
      prev.closedPositions === snap.closedPositions &&
      prev.openPosSig === openPosSig &&
      prev.historyOrders === snap.historyOrders &&
      prev.timeframe === snap.timeframe &&
      prev.showTradeMarkers === snap.showTradeMarkers &&
      prev.showPendingMarkers === snap.showPendingMarkers &&
      prev.digits === snap.digits &&
      prev.lotStep === snap.lotStep &&
      prev.currency === snap.currency
    ) {
      return prev.result;
    }

    const result = buildTradeMarkersForSeries({
      bars: snap.hoveredBarTimes,
      timeframe: snap.timeframe,
      closedPositions: snap.closedPositions,
      openPositions: snap.openPositions,
      orders: snap.historyOrders,
      cursorUtc: snap.cursorUtc,
      showTradeMarkers: snap.showTradeMarkers,
      showPendingMarkers: snap.showPendingMarkers,
      digits: snap.digits,
      lotStep: snap.lotStep,
      currency: snap.currency,
    });
    this.cachedBuiltMarkers = {
      closedPositions: snap.closedPositions,
      openPosSig,
      historyOrders: snap.historyOrders,
      timeframe: snap.timeframe,
      showTradeMarkers: snap.showTradeMarkers,
      showPendingMarkers: snap.showPendingMarkers,
      digits: snap.digits,
      lotStep: snap.lotStep,
      currency: snap.currency,
      barsFirstTime,
      barsLastTime,
      barsLen: bars.length,
      result,
    };
    return result;
  }

  updateAllViews(): void {
    // Live conversion runs directly inside draw() using latest scale & data.
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.paneViewsArr;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const hit = this.hitTestOverlay(x, y);
    if (!hit) return null;
    return {
      cursorStyle: hit.cursor,
      zOrder: 'top',
      hitTestPriority: hit.type === 'drag-line' ? 1 : 2,
      externalId: 'id' in hit ? hit.id : hit.type,
    };
  }

  hitTestOverlay(x: number, y: number): OverlayHitResult | null {
    const hits = this.hits;

    for (const off of hits.offscreenButtons) {
      if (pointInRect(x, y, off.rect, 2)) {
        return {
          type: 'scroll-to-price',
          id: off.id,
          priceNum: off.priceNum,
          cursor: 'pointer',
          rect: off.rect,
        };
      }
    }

    for (const btn of hits.closeButtons) {
      if (pointInRect(x, y, btn.rect, 2)) {
        return {
          type: 'close-position',
          positionId: btn.positionId,
          cursor: 'pointer',
          rect: btn.rect,
        };
      }
    }

    for (const btn of hits.cancelButtons) {
      if (pointInRect(x, y, btn.rect, 2)) {
        return {
          type: 'cancel-order',
          orderId: btn.orderId,
          cursor: 'pointer',
          rect: btn.rect,
        };
      }
    }

    for (const bh of hits.bracketHandles) {
      if (pointInRect(x, y, bh.rect, 2)) {
        return {
          type: 'drag-line',
          id: bh.id,
          ownerId: bh.ownerId,
          ownerKind: bh.ownerKind,
          field: bh.field,
          priceStr: bh.priceStr,
          priceNum: bh.priceNum,
          cursor: 'ns-resize',
        };
      }
    }

    for (const handle of hits.toolHandles) {
      if (x >= handle.x1 - 6 && x <= handle.x2 + 6 && Math.abs(y - handle.y) <= 8) {
        return {
          type: 'drag-tool-handle',
          id: handle.id,
          field: handle.field,
          priceStr: handle.priceStr,
          priceNum: handle.priceNum,
          cursor: 'ns-resize',
        };
      }
    }

    for (const tag of hits.tagBodies) {
      if (pointInRect(x, y, tag.rect, 2)) {
        if (tag.draggable) {
          return {
            type: 'drag-line',
            id: tag.id,
            ownerId: tag.ownerId,
            ownerKind: tag.ownerKind,
            field: tag.field,
            priceStr: tag.priceStr,
            priceNum: tag.priceNum,
            cursor: 'ns-resize',
          };
        }
        if (tag.selectablePositionId) {
          return {
            type: 'select-position',
            id: tag.id,
            positionId: tag.selectablePositionId,
            cursor: 'pointer',
            rect: tag.rect,
          };
        }
      }
    }

    for (const line of hits.lines) {
      if (Math.abs(y - line.y) <= 8) {
        if (line.draggable) {
          return {
            type: 'drag-line',
            id: line.id,
            ownerId: line.ownerId,
            ownerKind: line.ownerKind,
            field: line.field,
            priceStr: line.priceStr,
            priceNum: line.priceNum,
            cursor: 'ns-resize',
          };
        }
        if (line.selectablePositionId) {
          return {
            type: 'select-position',
            id: line.id,
            positionId: line.selectablePositionId,
            cursor: 'pointer',
            rect: { x: 0, y: line.y - 6, w: 9999, h: 12 },
          };
        }
      }
    }

    for (const mk of hits.markers) {
      const dx = x - mk.x;
      const dy = y - mk.y;
      if (dx * dx + dy * dy <= 144) {
        return {
          type: 'hover-marker',
          id: mk.id,
          marker: mk.marker,
          x: mk.x,
          y: mk.y,
          cursor: 'pointer',
        };
      }
    }

    return null;
  }

  getRenderer(): IPrimitivePaneRenderer | null {
    const snap = this.state;
    if (!snap || !snap.enabled || !this.series || !this.chart) return null;
    return {
      draw: (target: CanvasRenderingTarget2D) => {
        this.drawOverlay(target, snap);
      },
    };
  }

  private drawOverlay(target: CanvasRenderingTarget2D, snap: TradingOverlaySnapshot): void {
    const series = this.series;
    const chart = this.chart;
    if (!series || !chart) return;

    target.useBitmapCoordinateSpace(({ context, mediaSize, horizontalPixelRatio, verticalPixelRatio }) => {
      const nextHits = createEmptyHits();
      const plotWidth = mediaSize.width;
      const plotHeight = mediaSize.height;
      if (plotWidth < 40 || plotHeight < 40) {
        this.hits = nextHits;
        return;
      }

      const pal = resolvePalette(snap.theme);
      context.save();
      context.scale(horizontalPixelRatio, verticalPixelRatio);
      context.font = '600 11px "Plus Jakarta Sans Variable", system-ui, sans-serif';
      context.textBaseline = 'middle';

      const timeScale = chart.timeScale();
      const drag = snap.activeDrag;

      // 1. Position Planning Tool box (Risk / Reward shaded zones + handles)
      let toolScreenRect: PositionToolScreenRect | null = null;
      if (snap.positionTool) {
        const pt = snap.positionTool;
        const entryPx = Number(
          drag && drag.ownerKind === 'tool' && drag.field === 'entry'
            ? drag.currentPriceNum
            : Number(pt.entryPriceStr),
        );
        const slPx = Number(
          drag && drag.ownerKind === 'tool' && drag.field === 'sl'
            ? drag.currentPriceNum
            : Number(pt.slPriceStr),
        );
        const tpPx = Number(
          drag && drag.ownerKind === 'tool' && drag.field === 'tp'
            ? drag.currentPriceNum
            : Number(pt.tpPriceStr),
        );
        const yEntry = series.priceToCoordinate(entryPx);
        const ySl = series.priceToCoordinate(slPx);
        const yTp = series.priceToCoordinate(tpPx);
        const xRaw = timeScale.timeToCoordinate(pt.anchorTimeSec as UTCTimestamp);
        const x1 =
          typeof xRaw === 'number' && Number.isFinite(xRaw)
            ? Math.max(24, Math.min(plotWidth - 190, xRaw))
            : Math.max(24, plotWidth * 0.35);
        const boxW = Math.min(260, Math.max(150, plotWidth - x1 - 40));
        const x2 = x1 + boxW;

        if (yEntry !== null && ySl !== null && yTp !== null) {
          toolScreenRect = {
            x1,
            x2,
            entryY: yEntry,
            slY: ySl,
            tpY: yTp,
            plotHeight,
          };

          // Profit zone
          const tpTop = Math.min(yEntry, yTp);
          const tpH = Math.max(2, Math.abs(yTp - yEntry));
          context.fillStyle = pal.winFill;
          context.fillRect(x1, tpTop, boxW, tpH);

          // Risk zone
          const slTop = Math.min(yEntry, ySl);
          const slH = Math.max(2, Math.abs(ySl - yEntry));
          context.fillStyle = pt.valid ? pal.lossFill : 'rgba(239, 68, 68, 0.28)';
          context.fillRect(x1, slTop, boxW, slH);

          const drawHandleRow = (
            field: 'entry' | 'sl' | 'tp',
            yPos: number,
            color: string,
            priceStr: string,
            caption: string,
          ) => {
            context.strokeStyle = color;
            context.lineWidth = snap.hoveredTargetId === `tool-${field}` ? 2.5 : 1.75;
            context.setLineDash(field === 'entry' ? [] : [5, 4]);
            context.beginPath();
            context.moveTo(x1, yPos);
            context.lineTo(x2, yPos);
            context.stroke();
            context.setLineDash([]);

            // Circular drag grip handles
            for (const gx of [x1, x2]) {
              context.fillStyle = color;
              context.beginPath();
              context.arc(gx, yPos, 4.5, 0, Math.PI * 2);
              context.fill();
              context.strokeStyle = '#ffffff';
              context.lineWidth = 1;
              context.stroke();
            }

            // Inline metric caption on the box edge
            context.font = '600 10.5px "Plus Jakarta Sans Variable", system-ui, sans-serif';
            const textW = context.measureText(caption).width + 12;
            const pillY = Math.max(12, Math.min(plotHeight - 12, yPos));
            drawRoundedRectPath(context, x1 + 8, pillY - 9, textW, 18, 4);
            context.fillStyle = pal.tagBg;
            context.fill();
            context.strokeStyle = color;
            context.lineWidth = 1;
            context.stroke();
            context.fillStyle = pal.tagText;
            context.fillText(caption, x1 + 14, pillY + 0.5);

            nextHits.toolHandles.push({
              id: `tool-${field}`,
              field,
              priceStr,
              priceNum: Number(priceStr),
              y: yPos,
              x1,
              x2,
            });
          };

          const tpCap = `TP ${formatPrice(pt.tpPriceStr, snap.digits)}${
            pt.pnlAtTp ? ` · ${formatMoney(pt.pnlAtTp, pt.accountCurrency, { signed: true })}` : ''
          }${pt.rrRatio ? ` · ${pt.rrRatio}R` : ''}`;
          const slCap = `SL ${formatPrice(pt.slPriceStr, snap.digits)}${
            pt.pnlAtSl ? ` · ${formatMoney(pt.pnlAtSl, pt.accountCurrency, { signed: true })}` : ''
          }`;
          const entCap = `${pt.side === 'buy' ? 'LONG' : 'SHORT'} ${formatLots(
            pt.suggestedVolume,
            snap.lotStep,
          )} @ ${formatPrice(pt.entryPriceStr, snap.digits)}`;

          drawHandleRow('tp', yTp, pal.tp, pt.tpPriceStr, tpCap);
          drawHandleRow('sl', ySl, pt.valid ? pal.sl : pal.invalid, pt.slPriceStr, slCap);
          drawHandleRow(
            'entry',
            yEntry,
            pt.side === 'buy' ? pal.buy : pal.sell,
            pt.entryPriceStr,
            entCap,
          );
        }
      }
      snap.onPositionToolLayout?.(toolScreenRect);

      // 2. Historical & open-entry trade markers + connectors
      if (snap.showTradeMarkers || snap.showPendingMarkers) {
        const built = this.resolveCachedTradeMarkers(snap);

        for (const conn of built.connectors) {
          const x1 = timeScale.timeToCoordinate(conn.entryTimeSec as UTCTimestamp);
          const x2 = timeScale.timeToCoordinate(conn.exitTimeSec as UTCTimestamp);
          const y1 = series.priceToCoordinate(conn.entryPrice);
          const y2 = series.priceToCoordinate(conn.exitPrice);
          if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
          context.save();
          context.strokeStyle = conn.positive
            ? 'rgba(34, 197, 94, 0.58)'
            : 'rgba(239, 68, 68, 0.58)';
          context.lineWidth = 1.25;
          context.setLineDash([4, 3]);
          context.beginPath();
          context.moveTo(x1, y1);
          context.lineTo(x2, y2);
          context.stroke();
          context.restore();
        }

        for (const mk of built.markers) {
          const mx = timeScale.timeToCoordinate(mk.timeSec as UTCTimestamp);
          const my = series.priceToCoordinate(mk.price);
          if (mx === null || my === null) continue;
          if (mx < -20 || mx > plotWidth + 20 || my < -20 || my > plotHeight + 20) continue;

          if (mk.kind === 'entry') {
            const up = mk.side === 'buy';
            const fill = up ? pal.buy : pal.sell;
            const offsetY = up ? my + 12 : my - 12;
            context.fillStyle = fill;
            context.beginPath();
            if (up) {
              context.moveTo(mx, offsetY - 6);
              context.lineTo(mx - 5, offsetY + 4);
              context.lineTo(mx + 5, offsetY + 4);
            } else {
              context.moveTo(mx, offsetY + 6);
              context.lineTo(mx - 5, offsetY - 4);
              context.lineTo(mx + 5, offsetY - 4);
            }
            context.closePath();
            context.fill();
            nextHits.markers.push({ id: mk.id, x: mx, y: offsetY, marker: mk });
          } else if (mk.kind === 'exit') {
            const col = mk.positive ? pal.buy : pal.sell;
            context.fillStyle = col;
            context.beginPath();
            context.arc(mx, my, 4.5, 0, Math.PI * 2);
            context.fill();
            context.strokeStyle = pal.tagBg;
            context.lineWidth = 1.5;
            context.stroke();

            if (mk.netPnlStr) {
              context.font = '600 10px "Plus Jakarta Sans Variable", system-ui, sans-serif';
              const badge = mk.netPnlStr;
              const tw = context.measureText(badge).width + 8;
              const bx = Math.min(plotWidth - tw - 6, mx + 7);
              const by = Math.max(10, Math.min(plotHeight - 10, my));
              drawRoundedRectPath(context, bx, by - 8, tw, 16, 4);
              context.fillStyle = pal.tagBg;
              context.fill();
              context.strokeStyle = col;
              context.lineWidth = 1;
              context.stroke();
              context.fillStyle = col;
              context.fillText(badge, bx + 4, by + 0.5);
            }
            nextHits.markers.push({ id: mk.id, x: mx, y: my, marker: mk });
          } else {
            context.fillStyle = pal.pending;
            context.beginPath();
            context.arc(mx, my, 3.5, 0, Math.PI * 2);
            context.fill();
            nextHits.markers.push({ id: mk.id, x: mx, y: my, marker: mk });
          }
        }
      }

      // 3. Open Positions, Pending Orders, Ticket Draft Preview & Stacked Right-Edge Tags
      if (snap.showTradeLines) {
        const tagInputs: OverlayTagInput[] = [];
        const lineSpecs: Array<{
          id: string;
          ownerId: string;
          ownerKind: 'position' | 'order' | 'draft';
          field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop' | 'be' | 'trailing';
          y: number;
          price: number;
          priceStr: string;
          color: string;
          dash: number[];
          width: number;
          draggable: boolean;
          selectablePositionId?: string;
        }> = [];

        const pushLevel = (params: {
          id: string;
          ownerId: string;
          ownerKind: 'position' | 'order' | 'draft';
          field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop' | 'be' | 'trailing';
          priceStr: string;
          color: string;
          dash: number[];
          width: number;
          draggable: boolean;
          selectablePositionId?: string;
          tag?: Omit<OverlayTagInput, 'id' | 'desiredY' | 'height' | 'price'> | null;
        }) => {
          const isBeingDragged =
            drag !== null &&
            drag.ownerKind === params.ownerKind &&
            drag.ownerId === params.ownerId &&
            drag.field === params.field;
          const effPriceStr = isBeingDragged ? drag.currentPriceStr : params.priceStr;
          const effNum = Number(effPriceStr);
          if (!Number.isFinite(effNum)) return;
          const y = series.priceToCoordinate(effNum);
          if (y === null) return;
          const effColor = isBeingDragged && !drag.valid ? pal.invalid : params.color;
          const hovered = snap.hoveredTargetId === params.id || isBeingDragged;

          lineSpecs.push({
            id: params.id,
            ownerId: params.ownerId,
            ownerKind: params.ownerKind,
            field: params.field,
            y,
            price: effNum,
            priceStr: effPriceStr,
            color: effColor,
            dash: isBeingDragged ? [6, 3] : params.dash,
            width: hovered ? Math.max(2, params.width + 0.75) : params.width,
            draggable: params.draggable && !snap.readOnly && !snap.disabled,
            selectablePositionId: params.selectablePositionId,
          });

          if (params.tag) {
            tagInputs.push({
              ...params.tag,
              id: params.id,
              desiredY: y,
              height: 20,
              price: effNum,
              label: isBeingDragged
                ? `${params.tag.dragPrefix ?? params.tag.label.split(' ')[0] ?? ''} ${formatPrice(effPriceStr, snap.digits)}${drag.badgeText ? ` · ${drag.badgeText}` : ''}`
                : params.tag.label,
              borderColor: effColor,
              draggable: params.tag.draggable && !snap.readOnly && !snap.disabled,
            });
          }
        };

        const aggregated = aggregatePositionsForOverlay(
          snap.openPositions,
          snap.rules?.account_mode === 'netting' ? 'netting' : 'hedging',
          snap.digits,
          snap.lotStep,
        );

        for (const pos of aggregated) {
          const isSelected = snap.selectedPositionId === pos.representativePositionId;
          const isPositive = (parseDecimal(pos.floatingPnlStr)?.cmp(0) ?? 0) >= 0;
          const entryCol = pos.side === 'buy' ? pal.buy : pal.sell;
          const pnlLabel = formatPositionPnlLabel({
            floatingPnl: pos.floatingPnlStr,
            floatingPips: pos.floatingPipsStr,
            currency: snap.currency,
            mode: snap.labelMode,
          });
          const netPrefix = pos.memberIds.length > 1 ? 'NET ' : '';
          const pnlArrow = isPositive ? '▲' : '▼';
          const canManageBrackets = !snap.readOnly && !snap.disabled && pos.memberIds.length === 1;
          const draggingThisPosSl =
            drag !== null &&
            drag.ownerKind === 'position' &&
            drag.ownerId === pos.representativePositionId &&
            drag.field === 'sl' &&
            (Boolean(pos.slStr) || drag.currentPriceStr !== drag.originalPriceStr);
          const draggingThisPosTp =
            drag !== null &&
            drag.ownerKind === 'position' &&
            drag.ownerId === pos.representativePositionId &&
            drag.field === 'tp' &&
            (Boolean(pos.tpStr) || drag.currentPriceStr !== drag.originalPriceStr);

          pushLevel({
            id: `pos-entry-${pos.id}`,
            ownerId: pos.representativePositionId,
            ownerKind: 'position',
            field: 'entry',
            priceStr: pos.openPriceStr,
            color: entryCol,
            dash: [],
            width: isSelected ? 2 : 1.5,
            draggable: false,
            selectablePositionId: pos.representativePositionId,
            tag: {
              priority: isSelected ? 25 : 20,
              kind: 'pos-entry',
              label: `${netPrefix}${pos.side.toUpperCase()} ${pos.volumeStr} · ${pnlArrow} ${pnlLabel}`,
              bgColor: isSelected ? pal.tagBgSelected : pal.tagBg,
              textColor: isPositive ? pal.buy : pal.sell,
              borderColor: entryCol,
              closable: !snap.readOnly && !snap.disabled,
              draggable: false,
              bracketHandles: buildMissingBracketHandles({
                enabled: canManageBrackets,
                ownerId: pos.representativePositionId,
                ownerKind: 'position',
                idPrefix: `pos-${pos.id}`,
                entryPriceStr: pos.openPriceStr,
                hasSl: Boolean(pos.slStr),
                hasTp: Boolean(pos.tpStr),
                draggingSl: draggingThisPosSl,
                draggingTp: draggingThisPosTp,
                tpColor: pal.tp,
                slColor: pal.sl,
              }),
            },
          });

          const metricKey = `pos:${pos.representativePositionId}|${pos.slStr ?? ''}|${pos.tpStr ?? ''}|${pos.volumeStr}`;
          const metrics = snap.levelMetricsByKey?.[metricKey];
          const activeSlStr = pos.slStr ?? (draggingThisPosSl ? drag.currentPriceStr : null);
          const activeTpStr = pos.tpStr ?? (draggingThisPosTp ? drag.currentPriceStr : null);

          if (activeSlStr) {
            const slParts = [`SL ${formatPrice(activeSlStr, snap.digits)}`];
            if (metrics?.pnlAtSl && !draggingThisPosSl) {
              slParts.push(formatMoney(metrics.pnlAtSl, snap.currency, { signed: true }));
            }
            if (metrics?.rrRatio && !draggingThisPosSl) {
              slParts.push('-1R');
            }
            pushLevel({
              id: `pos-sl-${pos.id}`,
              ownerId: pos.representativePositionId,
              ownerKind: 'position',
              field: 'sl',
              priceStr: activeSlStr,
              color: pal.sl,
              dash: [5, 4],
              width: 1.25,
              draggable: pos.memberIds.length === 1,
              tag: {
                priority: 12,
                kind: 'pos-sl',
                label: slParts.join(' · '),
                bgColor: pal.tagBg,
                textColor: pal.sl,
                borderColor: pal.sl,
                closable: false,
                draggable: pos.memberIds.length === 1,
              },
            });
          }

          if (activeTpStr) {
            const tpParts = [`TP ${formatPrice(activeTpStr, snap.digits)}`];
            if (metrics?.pnlAtTp && !draggingThisPosTp) {
              tpParts.push(formatMoney(metrics.pnlAtTp, snap.currency, { signed: true }));
            }
            if (metrics?.rrRatio && !draggingThisPosTp) {
              tpParts.push(`+${metrics.rrRatio}R`);
            }
            pushLevel({
              id: `pos-tp-${pos.id}`,
              ownerId: pos.representativePositionId,
              ownerKind: 'position',
              field: 'tp',
              priceStr: activeTpStr,
              color: pal.tp,
              dash: [5, 4],
              width: 1.25,
              draggable: pos.memberIds.length === 1,
              tag: {
                priority: 12,
                kind: 'pos-tp',
                label: tpParts.join(' · '),
                bgColor: pal.tagBg,
                textColor: pal.tp,
                borderColor: pal.tp,
                closable: false,
                draggable: pos.memberIds.length === 1,
              },
            });
          }

          if (pos.breakEvenPriceStr) {
            pushLevel({
              id: `pos-be-${pos.id}`,
              ownerId: pos.representativePositionId,
              ownerKind: 'position',
              field: 'be',
              priceStr: pos.breakEvenPriceStr,
              color: pal.hint,
              dash: [2, 3],
              width: 1,
              draggable: false,
              tag: null,
            });
          }
          if (pos.trailingPriceStr) {
            pushLevel({
              id: `pos-tr-${pos.id}`,
              ownerId: pos.representativePositionId,
              ownerKind: 'position',
              field: 'trailing',
              priceStr: pos.trailingPriceStr,
              color: pal.hint,
              dash: [2, 3],
              width: 1,
              draggable: false,
              tag: null,
            });
          }
        }

        // Pending Orders
        for (const ord of snap.pendingOrders) {
          const trigStr =
            ord.type === 'stop_limit'
              ? (ord.stop_triggered ? ord.limit_price : ord.stop_price) ?? ord.price
              : ord.price;
          if (!trigStr) continue;
          const trigField: 'entry' | 'stop' | 'limit' =
            ord.type === 'stop_limit'
              ? ord.stop_triggered
                ? 'limit'
                : 'stop'
              : 'entry';

          const draggingThisOrdSl =
            drag !== null &&
            drag.ownerKind === 'order' &&
            drag.ownerId === ord.id &&
            drag.field === 'sl' &&
            (Boolean(ord.sl) || drag.currentPriceStr !== drag.originalPriceStr);
          const draggingThisOrdTp =
            drag !== null &&
            drag.ownerKind === 'order' &&
            drag.ownerId === ord.id &&
            drag.field === 'tp' &&
            (Boolean(ord.tp) || drag.currentPriceStr !== drag.originalPriceStr);

          pushLevel({
            id: `ord-entry-${ord.id}`,
            ownerId: ord.id,
            ownerKind: 'order',
            field: trigField,
            priceStr: trigStr,
            color: pal.pending,
            dash: [4, 3],
            width: 1.35,
            draggable: true,
            tag: {
              priority: 15,
              kind: 'ord-entry',
              label: `${ord.side.toUpperCase()} ${ord.type.replace('_', '-').toUpperCase()} ${formatLots(
                ord.volume,
                snap.lotStep,
              )} @ ${formatPrice(trigStr, snap.digits)}`,
              dragPrefix: `${ord.side.toUpperCase()} ${ord.type.replace('_', '-').toUpperCase()}`,
              bgColor: pal.tagBg,
              textColor: pal.pending,
              borderColor: pal.pending,
              closable: !snap.readOnly && !snap.disabled,
              draggable: true,
              bracketHandles: buildMissingBracketHandles({
                enabled: !snap.readOnly && !snap.disabled,
                ownerId: ord.id,
                ownerKind: 'order',
                idPrefix: `ord-${ord.id}`,
                entryPriceStr: trigStr,
                hasSl: Boolean(ord.sl),
                hasTp: Boolean(ord.tp),
                draggingSl: draggingThisOrdSl,
                draggingTp: draggingThisOrdTp,
                tpColor: pal.tp,
                slColor: pal.sl,
              }),
            },
          });

          const ordMetricKey = `ord:${ord.id}|${trigStr}|${ord.sl ?? ''}|${ord.tp ?? ''}|${ord.volume}`;
          const ordMetrics = snap.levelMetricsByKey?.[ordMetricKey];
          const activeOrdSlStr = ord.sl ?? (draggingThisOrdSl ? drag.currentPriceStr : null);
          const activeOrdTpStr = ord.tp ?? (draggingThisOrdTp ? drag.currentPriceStr : null);

          if (activeOrdSlStr) {
            const parts = [`ORD SL ${formatPrice(activeOrdSlStr, snap.digits)}`];
            if (ordMetrics?.pnlAtSl && !draggingThisOrdSl) {
              parts.push(formatMoney(ordMetrics.pnlAtSl, snap.currency, { signed: true }));
            }
            pushLevel({
              id: `ord-sl-${ord.id}`,
              ownerId: ord.id,
              ownerKind: 'order',
              field: 'sl',
              priceStr: activeOrdSlStr,
              color: pal.sl,
              dash: [3, 4],
              width: 1.15,
              draggable: true,
              tag: {
                priority: 8,
                kind: 'ord-sl',
                label: parts.join(' · '),
                dragPrefix: 'ORD SL',
                bgColor: pal.tagBg,
                textColor: pal.sl,
                borderColor: pal.sl,
                closable: false,
                draggable: true,
              },
            });
          }

          if (activeOrdTpStr) {
            const parts = [`ORD TP ${formatPrice(activeOrdTpStr, snap.digits)}`];
            if (ordMetrics?.pnlAtTp && !draggingThisOrdTp) {
              parts.push(formatMoney(ordMetrics.pnlAtTp, snap.currency, { signed: true }));
            }
            pushLevel({
              id: `ord-tp-${ord.id}`,
              ownerId: ord.id,
              ownerKind: 'order',
              field: 'tp',
              priceStr: activeOrdTpStr,
              color: pal.tp,
              dash: [3, 4],
              width: 1.15,
              draggable: true,
              tag: {
                priority: 8,
                kind: 'ord-tp',
                label: parts.join(' · '),
                dragPrefix: 'ORD TP',
                bgColor: pal.tagBg,
                textColor: pal.tp,
                borderColor: pal.tp,
                closable: false,
                draggable: true,
              },
            });
          }
        }

        // Ticket-linked Order Preview (dashed)
        const draft = snap.draftOrder;
        if (draft && draft.active && !snap.readOnly && !snap.disabled) {
          if (draft.orderType !== 'market' && draft.entryPriceStr) {
            pushLevel({
              id: 'draft-entry',
              ownerId: 'draft',
              ownerKind: 'draft',
              field: 'entry',
              priceStr: draft.entryPriceStr,
              color: draft.valid === false ? pal.invalid : pal.draft,
              dash: [6, 4],
              width: 1.35,
              draggable: true,
              tag: {
                priority: 9,
                kind: 'draft',
                label: `PREVIEW ${draft.side.toUpperCase()} ${draft.orderType.toUpperCase()} @ ${formatPrice(
                  draft.entryPriceStr,
                  snap.digits,
                )}`,
                bgColor: pal.tagBg,
                textColor: pal.draft,
                borderColor: pal.draft,
                closable: false,
                draggable: true,
              },
            });
          }
          if (draft.slPriceStr) {
            pushLevel({
              id: 'draft-sl',
              ownerId: 'draft',
              ownerKind: 'draft',
              field: 'sl',
              priceStr: draft.slPriceStr,
              color: pal.sl,
              dash: [4, 4],
              width: 1.15,
              draggable: true,
              tag: {
                priority: 6,
                kind: 'draft',
                label: `PREVIEW SL ${formatPrice(draft.slPriceStr, snap.digits)}${
                  draft.slPnlStr ? ` · ${formatMoney(draft.slPnlStr, snap.currency, { signed: true })}` : ''
                }`,
                bgColor: pal.tagBg,
                textColor: pal.sl,
                borderColor: pal.sl,
                closable: false,
                draggable: true,
              },
            });
          }
          if (draft.tpPriceStr) {
            pushLevel({
              id: 'draft-tp',
              ownerId: 'draft',
              ownerKind: 'draft',
              field: 'tp',
              priceStr: draft.tpPriceStr,
              color: pal.tp,
              dash: [4, 4],
              width: 1.15,
              draggable: true,
              tag: {
                priority: 6,
                kind: 'draft',
                label: `PREVIEW TP ${formatPrice(draft.tpPriceStr, snap.digits)}${
                  draft.tpPnlStr ? ` · ${formatMoney(draft.tpPnlStr, snap.currency, { signed: true })}` : ''
                }`,
                bgColor: pal.tagBg,
                textColor: pal.tp,
                borderColor: pal.tp,
                closable: false,
                draggable: true,
              },
            });
          }
        }

        // Draw horizontal lines across plot (clamped cleanly inside plot bounds)
        for (const ln of lineSpecs) {
          if (ln.y >= 0 && ln.y <= plotHeight) {
            context.save();
            context.strokeStyle = ln.color;
            context.lineWidth = ln.width;
            context.setLineDash(ln.dash);
            context.beginPath();
            context.moveTo(0, ln.y);
            context.lineTo(plotWidth, ln.y);
            context.stroke();
            context.restore();

            if (ln.field !== 'be' && ln.field !== 'trailing') {
              nextHits.lines.push({
                id: ln.id,
                ownerId: ln.ownerId,
                ownerKind: ln.ownerKind,
                field: ln.field,
                priceStr: ln.priceStr,
                priceNum: ln.price,
                y: ln.y,
                draggable: ln.draggable,
                selectablePositionId: ln.selectablePositionId,
              });
            }
          }
        }

        // Lay out non-overlapping right-edge tags & off-screen directional buttons
        const laidOut = layoutRightEdgeTags(tagInputs, {
          plotTop: 4,
          plotBottom: plotHeight - 4,
          gapPx: 4,
        });

        context.font = '600 11px "Plus Jakarta Sans Variable", system-ui, sans-serif';
        for (const tag of laidOut) {
          const textLabel =
            tag.offscreen === 'above'
              ? `▲ ${tag.label}`
              : tag.offscreen === 'below'
                ? `▼ ${tag.label}`
                : tag.label;
          const textW = Math.ceil(context.measureText(textLabel).width);
          const closePad = tag.closable && tag.offscreen === 'none' ? 20 : 0;
          const tagW = textW + 14 + closePad;
          const tagH = tag.height;
          const tagX = Math.max(8, plotWidth - 8 - tagW);
          const tagY = tag.renderedY - tagH / 2;
          const handles = tag.offscreen === 'none' ? tag.bracketHandles ?? [] : [];
          const chipW = 24;
          const chipGap = 4;
          const chipsTotalW = handles.length > 0 ? handles.length * (chipW + chipGap) : 0;
          const groupLeftX = Math.max(4, tagX - chipsTotalW);

          // Subtle leader connector when stacking moved tag vertically off its true line Y
          if (tag.leaderOffset && tag.offscreen === 'none') {
            context.save();
            context.strokeStyle = tag.borderColor;
            context.lineWidth = 1;
            context.setLineDash([2, 2]);
            context.beginPath();
            context.moveTo(groupLeftX - 10, tag.desiredY);
            context.lineTo(groupLeftX, tag.renderedY);
            context.stroke();
            context.restore();
          }

          if (handles.length > 0) {
            let cursorX = tagX - chipGap;
            for (let idx = handles.length - 1; idx >= 0; idx -= 1) {
              const bh = handles[idx];
              if (!bh) continue;
              const chipX = Math.max(4, cursorX - chipW);
              const chipY = tagY;
              drawRoundedRectPath(context, chipX, chipY, chipW, tagH, 4);
              context.fillStyle = pal.tagBg;
              context.fill();
              context.strokeStyle = bh.color;
              context.lineWidth = snap.hoveredTargetId === bh.id ? 1.75 : 1;
              context.stroke();

              const chipTextW = context.measureText(bh.text).width;
              context.fillStyle = bh.color;
              context.fillText(bh.text, chipX + (chipW - chipTextW) / 2, tag.renderedY + 0.5);

              nextHits.bracketHandles.push({
                id: bh.id,
                ownerId: bh.ownerId,
                ownerKind: bh.ownerKind,
                field: bh.field,
                priceStr: bh.priceStr,
                priceNum: bh.price,
                rect: { x: chipX, y: chipY, w: chipW, h: tagH },
              });
              cursorX = chipX - chipGap;
            }
          }

          drawRoundedRectPath(context, tagX, tagY, tagW, tagH, 4);
          context.fillStyle = tag.bgColor;
          context.fill();
          context.strokeStyle = tag.borderColor;
          context.lineWidth = snap.hoveredTargetId === tag.id ? 1.75 : 1;
          context.stroke();

          context.fillStyle = tag.textColor;
          context.fillText(textLabel, tagX + 7, tag.renderedY + 0.5);

          const fullRect: HitRect = { x: tagX, y: tagY, w: tagW, h: tagH };
          if (tag.offscreen !== 'none') {
            nextHits.offscreenButtons.push({
              id: tag.id,
              priceNum: tag.price,
              rect: fullRect,
            });
            continue;
          }

          if (tag.closable) {
            const btnX = tagX + tagW - 18;
            const btnY = tagY + 2;
            const btnS = tagH - 4;
            drawRoundedRectPath(context, btnX, btnY, btnS, btnS, 3);
            context.fillStyle = pal.closeBg;
            context.fill();

            context.strokeStyle = tag.textColor;
            context.lineWidth = 1.4;
            context.beginPath();
            context.moveTo(btnX + 5, btnY + 5);
            context.lineTo(btnX + btnS - 5, btnY + btnS - 5);
            context.moveTo(btnX + btnS - 5, btnY + 5);
            context.lineTo(btnX + 5, btnY + btnS - 5);
            context.stroke();

            const btnRect: HitRect = { x: btnX - 2, y: btnY - 2, w: btnS + 4, h: btnS + 4 };
            const lineMatch = lineSpecs.find((l) => l.id === tag.id);
            if (lineMatch?.ownerKind === 'position') {
              nextHits.closeButtons.push({
                positionId: lineMatch.ownerId,
                rect: btnRect,
              });
            } else if (lineMatch?.ownerKind === 'order') {
              nextHits.cancelButtons.push({
                orderId: lineMatch.ownerId,
                rect: btnRect,
              });
            }
          }

          const matchedLine = lineSpecs.find((l) => l.id === tag.id);
          if (
            matchedLine &&
            matchedLine.field !== 'be' &&
            matchedLine.field !== 'trailing'
          ) {
            nextHits.tagBodies.push({
              id: tag.id,
              ownerId: matchedLine.ownerId,
              ownerKind: matchedLine.ownerKind,
              field: matchedLine.field,
              priceStr: matchedLine.priceStr,
              priceNum: matchedLine.price,
              draggable: tag.draggable,
              selectablePositionId: matchedLine.selectablePositionId,
              rect: {
                x: tagX,
                y: tagY,
                w: tag.closable ? tagW - 20 : tagW,
                h: tagH,
              },
            });
          }
        }
      }

      context.restore();
      this.hits = nextHits;
    });
  }
}
