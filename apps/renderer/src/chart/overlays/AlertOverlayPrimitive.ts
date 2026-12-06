import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { AlertRuleSchema } from '../../alerts/types';
import { formatPrice } from '../../trading/decimalMath';

export interface AlertOverlaySnapshot {
  rules: readonly AlertRuleSchema[];
  selectedRuleId: string | null;
  digits: number;
  theme: 'dark' | 'light';
  readOnly: boolean;
}

export interface AlertHitResult {
  ruleId: string;
  priceNum: number;
  draggable: boolean;
  action: 'line' | 'delete';
}

interface HitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RenderedAlertHit {
  ruleId: string;
  y: number;
  priceNum: number;
  draggable: boolean;
  pillRect: HitRect;
  closeRect: HitRect | null;
}

function drawRoundedRect(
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

function conditionGlyph(cond: AlertRuleSchema['condition']): string {
  switch (cond) {
    case 'cross_above':
      return '↗';
    case 'cross_below':
      return '↘';
    case 'crossing':
      return '⇅';
    case 'greater_than':
      return '>';
    case 'less_than':
      return '<';
    default:
      return '•';
  }
}

class AlertOverlayPaneRenderer implements IPrimitivePaneRenderer {
  private readonly primitive: AlertOverlayPrimitive;

  constructor(primitive: AlertOverlayPrimitive) {
    this.primitive = primitive;
  }

  draw(target: CanvasRenderingTarget2D): void {
    this.primitive.renderToTarget(target);
  }
}

class AlertOverlayPaneView implements IPrimitivePaneView {
  private readonly rendererImpl: AlertOverlayPaneRenderer;

  constructor(primitive: AlertOverlayPrimitive) {
    this.rendererImpl = new AlertOverlayPaneRenderer(primitive);
  }

  zOrder(): 'normal' {
    return 'normal';
  }

  renderer(): IPrimitivePaneRenderer {
    return this.rendererImpl;
  }
}

/**
 * HiDPI Lightweight Charts primitive rendering Price Alert horizontal lines & pill tags.
 */
export class AlertOverlayPrimitive implements ISeriesPrimitive<Time> {
  private attachedParam: SeriesAttachedParameter<Time> | null = null;
  private snapshot: AlertOverlaySnapshot | null = null;
  private transientDrag: { ruleId: string; priceNum: number } | null = null;
  private hoveredDeleteRuleId: string | null = null;
  private hitItems: RenderedAlertHit[] = [];
  private readonly labelCache = new Map<string, { label: string; textW: number }>();
  private labelCacheDigits = -1;
  private readonly view = new AlertOverlayPaneView(this);

  attached(param: SeriesAttachedParameter<Time>): void {
    this.attachedParam = param;
    param.requestUpdate();
  }

  detached(): void {
    this.attachedParam = null;
    this.hitItems = [];
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  updateAllViews(): void {
    // Geometry recomputed dynamically per frame from live priceToCoordinate
  }

  requestUpdate(): void {
    this.attachedParam?.requestUpdate();
  }

  setSnapshot(snap: AlertOverlaySnapshot | null): void {
    this.snapshot = snap;
    this.attachedParam?.requestUpdate();
  }

  setTransientDrag(ruleId: string | null, priceNum: number | null): void {
    if (ruleId && priceNum !== null && Number.isFinite(priceNum)) {
      this.transientDrag = { ruleId, priceNum };
    } else {
      this.transientDrag = null;
    }
    this.attachedParam?.requestUpdate();
  }

  setHoveredDelete(ruleId: string | null): void {
    if (this.hoveredDeleteRuleId === ruleId) return;
    this.hoveredDeleteRuleId = ruleId;
    this.attachedParam?.requestUpdate();
  }

  getChart(): IChartApiBase<Time> | null {
    return this.attachedParam?.chart ?? null;
  }

  getSeries(): ISeriesApi<SeriesType, Time> | null {
    return this.attachedParam?.series ?? null;
  }

  hitTestAlert(x: number, y: number): AlertHitResult | null {
    for (let i = this.hitItems.length - 1; i >= 0; i -= 1) {
      const item = this.hitItems[i];
      if (!item) continue;
      const c = item.closeRect;
      if (c && x >= c.x - 1 && x <= c.x + c.w + 3 && y >= c.y - 4 && y <= c.y + c.h + 4) {
        return {
          ruleId: item.ruleId,
          priceNum: item.priceNum,
          draggable: false,
          action: 'delete',
        };
      }
      const r = item.pillRect;
      if (x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y - 4 && y <= r.y + r.h + 4) {
        return {
          ruleId: item.ruleId,
          priceNum: item.priceNum,
          draggable: item.draggable,
          action: 'line',
        };
      }
    }
    for (let i = this.hitItems.length - 1; i >= 0; i -= 1) {
      const item = this.hitItems[i];
      if (!item) continue;
      if (Math.abs(y - item.y) <= 6) {
        return {
          ruleId: item.ruleId,
          priceNum: item.priceNum,
          draggable: item.draggable,
          action: 'line',
        };
      }
    }
    return null;
  }

  renderToTarget(target: CanvasRenderingTarget2D): void {
    const snap = this.snapshot;
    const series = this.attachedParam?.series;
    this.hitItems = [];
    if (!snap || !series || snap.rules.length === 0) return;

    const priceRules = snap.rules.filter(
      (r) => r.source_kind === 'price' && r.target_kind === 'value',
    );
    if (priceRules.length === 0) return;

    if (this.labelCacheDigits !== snap.digits) {
      this.labelCache.clear();
      this.labelCacheDigits = snap.digits;
    }

    const isDark = snap.theme !== 'light';
    target.useMediaCoordinateSpace((scope) => {
      const ctx = scope.context;
      const width = scope.mediaSize.width;
      const height = scope.mediaSize.height;
      ctx.save();
      ctx.font = '600 10.5px ui-sans-serif, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      const pillBg = isDark ? 'rgba(14, 19, 27, 0.92)' : 'rgba(255, 255, 255, 0.94)';
      const closeStrokeDefault = isDark
        ? 'rgba(226, 232, 240, 0.88)'
        : 'rgba(51, 65, 85, 0.84)';

      for (const rule of priceRules) {
        const isDragging = this.transientDrag?.ruleId === rule.id;
        const parsed = Number(rule.threshold);
        const priceNum = isDragging && this.transientDrag ? this.transientDrag.priceNum : parsed;
        if (!Number.isFinite(priceNum)) continue;

        const coord = series.priceToCoordinate(priceNum);
        if (coord === null || !Number.isFinite(coord) || coord < -16 || coord > height + 16) {
          continue;
        }
        const y = Math.round(coord) + 0.5;
        const isSelected = snap.selectedRuleId === rule.id || isDragging;
        const color = rule.color || '#f59e0b';

        ctx.globalAlpha = rule.enabled ? 0.92 : 0.4;
        ctx.strokeStyle = color;
        ctx.lineWidth = isSelected ? 2 : 1.25;
        ctx.setLineDash(rule.enabled ? [5, 4] : [2, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        ctx.setLineDash([]);

        const cacheKey = `${rule.id}|${rule.enabled ? 1 : 0}|${rule.condition}|${priceNum}`;
        let cachedLabel = this.labelCache.get(cacheKey);
        if (!cachedLabel) {
          const pxText = formatPrice(priceNum.toFixed(snap.digits), snap.digits);
          const glyph = conditionGlyph(rule.condition);
          const label = `${rule.enabled ? '⏰' : '⏸'} ${glyph} ${pxText}`;
          const textW = Math.ceil(ctx.measureText(label).width);
          if (this.labelCache.size >= 256) {
            this.labelCache.clear();
          }
          cachedLabel = { label, textW };
          this.labelCache.set(cacheKey, cachedLabel);
        }
        const { label, textW } = cachedLabel;
        const showDelete = !snap.readOnly;
        const closeW = showDelete ? 18 : 0;
        const pillW = textW + 14 + closeW;
        const pillH = 18;
        const pillX = Math.max(8, width - pillW - 30);
        const pillY = Math.max(4, Math.min(height - pillH - 4, Math.round(y - pillH / 2)));

        ctx.globalAlpha = rule.enabled ? 0.96 : 0.55;
        drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
        ctx.fillStyle = pillBg;
        ctx.fill();

        let closeRect: HitRect | null = null;
        if (showDelete) {
          const divX = pillX + pillW - closeW;
          closeRect = { x: divX, y: pillY, w: closeW, h: pillH };
          const isDeleteHovered = this.hoveredDeleteRuleId === rule.id;

          if (isDeleteHovered) {
            ctx.save();
            drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
            ctx.clip();
            ctx.fillStyle = 'rgba(239, 68, 68, 0.22)';
            ctx.fillRect(divX, pillY, closeW, pillH);
            ctx.restore();
          }

          ctx.strokeStyle = color;
          ctx.globalAlpha = (rule.enabled ? 0.96 : 0.55) * 0.42;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(divX) + 0.5, pillY + 3);
          ctx.lineTo(Math.round(divX) + 0.5, pillY + pillH - 3);
          ctx.stroke();

          const cx = divX + closeW / 2;
          const cy = pillY + pillH / 2;
          ctx.globalAlpha = rule.enabled ? 0.96 : 0.55;
          ctx.strokeStyle = isDeleteHovered ? '#ef4444' : closeStrokeDefault;
          ctx.lineWidth = 1.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(cx - 3, cy - 3);
          ctx.lineTo(cx + 3, cy + 3);
          ctx.moveTo(cx + 3, cy - 3);
          ctx.lineTo(cx - 3, cy + 3);
          ctx.stroke();
        }

        drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.strokeStyle = color;
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.fillText(label, pillX + 7, pillY + pillH / 2 + 0.5);

        this.hitItems.push({
          ruleId: rule.id,
          y: coord,
          priceNum,
          draggable: !snap.readOnly,
          pillRect: { x: pillX, y: pillY, w: pillW, h: pillH },
          closeRect,
        });
      }

      ctx.restore();
    });
  }
}
