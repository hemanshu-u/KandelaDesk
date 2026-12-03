import {
  AreaSeries,
  ColorType,
  HistogramSeries,
  LineSeries,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  AnalyticsTradeMarker,
  CompareSessionCurve,
  EquityCurveChartPoint,
  MonthlyGridYearRow,
} from '@trading-astra/shared-types';

export interface ChartSnapshotHandle {
  captureDataUrl: () => string | null;
}

const COMPARE_PALETTE: readonly string[] = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#06b6d4',
];

function dedupeByAscendingTime<T extends { time_sec: number }>(
  points: readonly T[],
): Array<T & { t: UTCTimestamp }> {
  const bySec = new Map<number, T>();
  for (const pt of points) {
    bySec.set(pt.time_sec, pt);
  }
  return Array.from(bySec.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([sec, pt]) => ({ ...pt, t: sec as UTCTimestamp }));
}

function readCssColor(varName: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fallback;
  }
  const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  return v || fallback;
}

export interface AnalyticsEquityDrawdownChartProps {
  points: readonly EquityCurveChartPoint[];
  markers: readonly AnalyticsTradeMarker[];
  unitMode: 'money' | 'percent';
  currency: string;
  uiTheme: 'dark' | 'light';
  displayTimezone: string;
  onSelectTrade?: (positionId: string) => void;
}

export const AnalyticsEquityDrawdownChart = forwardRef<
  ChartSnapshotHandle,
  AnalyticsEquityDrawdownChartProps
>(function AnalyticsEquityDrawdownChart(
  { points, markers, unitMode, currency, uiTheme, displayTimezone, onSelectTrade },
  ref,
) {
  const eqHostRef = useRef<HTMLDivElement | null>(null);
  const ddHostRef = useRef<HTMLDivElement | null>(null);
  const eqChartRef = useRef<IChartApi | null>(null);
  const ddChartRef = useRef<IChartApi | null>(null);
  const onSelectTradeRef = useRef(onSelectTrade);
  useEffect(() => {
    onSelectTradeRef.current = onSelectTrade;
  }, [onSelectTrade]);

  useImperativeHandle(ref, () => ({
    captureDataUrl: () => {
      try {
        const c = eqChartRef.current?.takeScreenshot?.();
        return c ? c.toDataURL('image/png') : null;
      } catch {
        return null;
      }
    },
  }));

  const sortedPoints = useMemo(() => dedupeByAscendingTime(points), [points]);

  useEffect(() => {
    const eqHost = eqHostRef.current;
    const ddHost = ddHostRef.current;
    if (!eqHost || !ddHost) return;

    const bg = uiTheme === 'light' ? '#ffffff' : '#0f1722';
    const textCol = uiTheme === 'light' ? '#334155' : '#94a3b8';
    const gridCol = uiTheme === 'light' ? 'rgba(148, 163, 184, 0.2)' : 'rgba(148, 163, 184, 0.12)';
    const borderCol = uiTheme === 'light' ? '#cbd5e1' : '#1e293b';

    const eqChart = createChart(eqHost, {
      width: Math.max(300, eqHost.clientWidth || 640),
      height: 250,
      layout: {
        background: { type: ColorType.Solid, color: bg },
        textColor: textCol,
      },
      grid: {
        vertLines: { color: gridCol },
        horzLines: { color: gridCol },
      },
      rightPriceScale: { borderColor: borderCol },
      timeScale: { borderColor: borderCol, timeVisible: true, secondsVisible: false },
      localization: {
        priceFormatter: (v: number) =>
          unitMode === 'percent' ? `${v.toFixed(2)}%` : `${v.toFixed(2)} ${currency}`,
        timeFormatter: (time: Time) => {
          const sec = typeof time === 'number' ? time : Number(time);
          if (!Number.isFinite(sec)) return '';
          try {
            return new Intl.DateTimeFormat('en-GB', {
              timeZone: displayTimezone,
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }).format(new Date(sec * 1000));
          } catch {
            return new Date(sec * 1000).toISOString();
          }
        },
      },
    });

    const ddChart = createChart(ddHost, {
      width: Math.max(300, ddHost.clientWidth || 640),
      height: 110,
      layout: {
        background: { type: ColorType.Solid, color: bg },
        textColor: textCol,
      },
      grid: {
        vertLines: { color: gridCol },
        horzLines: { color: gridCol },
      },
      rightPriceScale: { borderColor: borderCol },
      timeScale: { borderColor: borderCol, timeVisible: true, secondsVisible: false },
      localization: {
        priceFormatter: (v: number) =>
          unitMode === 'percent' ? `${v.toFixed(2)}%` : `${v.toFixed(2)} ${currency}`,
      },
    });

    const eqSeries = eqChart.addSeries(AreaSeries, {
      lineColor: '#3b82f6',
      topColor: 'rgba(59, 130, 246, 0.28)',
      bottomColor: 'rgba(59, 130, 246, 0.02)',
      lineWidth: 2,
      title: unitMode === 'percent' ? 'Return %' : 'Equity',
    });

    const balSeries = eqChart.addSeries(LineSeries, {
      color: '#10b981',
      lineWidth: 1,
      lineStyle: 2,
      title: 'Balance',
    });

    const ddSeries = ddChart.addSeries(HistogramSeries, {
      color: '#ef4444',
      title: unitMode === 'percent' ? 'Drawdown %' : 'Drawdown',
    });

    const firstPt = sortedPoints[0];
    const startingBalance = firstPt ? Number(firstPt.balance) || 10000 : 10000;

    eqSeries.setData(
      sortedPoints.map((pt) => ({
        time: pt.t,
        value: unitMode === 'percent' ? Number(pt.return_percent) : Number(pt.equity),
      })),
    );
    balSeries.setData(
      sortedPoints.map((pt) => {
        const balNum = Number(pt.balance);
        const balPct = startingBalance > 0 ? ((balNum - startingBalance) * 100) / startingBalance : 0;
        return {
          time: pt.t,
          value: unitMode === 'percent' ? balPct : balNum,
        };
      }),
    );
    ddSeries.setData(
      sortedPoints.map((pt) => ({
        time: pt.t,
        value:
          unitMode === 'percent'
            ? -Math.abs(Number(pt.drawdown_percent))
            : -Math.abs(Number(pt.drawdown_money)),
        color: 'rgba(239, 68, 68, 0.65)',
      })),
    );

    if (markers.length > 0 && sortedPoints.length > 0) {
      const timeSet = sortedPoints.map((p) => p.t as number);
      const nearestPointTime = (targetSec: number): UTCTimestamp => {
        let best = timeSet[0] ?? targetSec;
        let bestDiff = Math.abs(targetSec - best);
        for (const candidate of timeSet) {
          const d = Math.abs(targetSec - candidate);
          if (d < bestDiff) {
            bestDiff = d;
            best = candidate;
          }
        }
        return best as UTCTimestamp;
      };

      const mappedMarkers: SeriesMarker<Time>[] = markers
        .map((m) => {
          const netNum = Number(m.net_pnl);
          const isWin = netNum >= 0;
          return {
            time: nearestPointTime(m.time_sec),
            position: (isWin ? 'aboveBar' : 'belowBar') as 'aboveBar' | 'belowBar',
            color: isWin ? '#10b981' : '#ef4444',
            shape: (m.side === 'buy' ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
            text: `${m.side.toUpperCase()} ${netNum >= 0 ? '+' : ''}${m.net_pnl}`,
            id: m.position_id,
          };
        })
        .sort((a, b) => Number(a.time) - Number(b.time));

      createSeriesMarkers(eqSeries as ISeriesApi<'Area'>, mappedMarkers);
    }

    eqChart.timeScale().fitContent();
    ddChart.timeScale().fitContent();

    let syncingRange = false;
    eqChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      ddChart.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
    });
    ddChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      eqChart.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
    });

    const handleClick = (param: { time?: Time; hoveredObjectId?: unknown }) => {
      if (typeof param.hoveredObjectId === 'string' && param.hoveredObjectId) {
        onSelectTradeRef.current?.(param.hoveredObjectId);
        return;
      }
      if (typeof param.time === 'number' && markers.length > 0) {
        const clickedSec = param.time;
        let closest: AnalyticsTradeMarker | null = null;
        let minDiff = Infinity;
        for (const m of markers) {
          const diff = Math.abs(m.time_sec - clickedSec);
          if (diff < minDiff) {
            minDiff = diff;
            closest = m;
          }
        }
        if (closest && minDiff <= 86400 * 30) {
          onSelectTradeRef.current?.(closest.position_id);
        }
      }
    };
    eqChart.subscribeClick(handleClick);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            const w = Math.max(300, eqHost.clientWidth);
            eqChart.applyOptions({ width: w });
            ddChart.applyOptions({ width: w });
          })
        : null;
    observer?.observe(eqHost);

    eqChartRef.current = eqChart;
    ddChartRef.current = ddChart;

    return () => {
      observer?.disconnect();
      eqChart.unsubscribeClick(handleClick);
      eqChartRef.current = null;
      ddChartRef.current = null;
      eqChart.remove();
      ddChart.remove();
    };
  }, [sortedPoints, markers, unitMode, currency, uiTheme, displayTimezone]);

  if (sortedPoints.length === 0) {
    return (
      <div className="analytics-chart-empty muted-copy">
        No equity points recorded yet for this session.
      </div>
    );
  }

  return (
    <div className="analytics-lwc-stack">
      <div className="analytics-lwc-caption">
        <span>Equity &amp; Balance ({unitMode === 'percent' ? 'Return %' : currency})</span>
        {markers.length > 0 && (
          <span className="muted-copy">Click any marker on the curve to jump to the trade</span>
        )}
      </div>
      <div ref={eqHostRef} className="analytics-lwc-host" data-testid="analytics-equity-chart" />
      <div className="analytics-lwc-caption" style={{ marginTop: 6 }}>
        <span>Drawdown Underwater ({unitMode === 'percent' ? '%' : currency})</span>
      </div>
      <div ref={ddHostRef} className="analytics-lwc-host" data-testid="analytics-drawdown-chart" />
    </div>
  );
});

export interface AnalyticsCompareEquityChartProps {
  curves: readonly CompareSessionCurve[];
  uiTheme: 'dark' | 'light';
}

export function AnalyticsCompareEquityChart({
  curves,
  uiTheme,
}: AnalyticsCompareEquityChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || curves.length === 0) return;

    const bg = uiTheme === 'light' ? '#ffffff' : '#0f1722';
    const textCol = uiTheme === 'light' ? '#334155' : '#94a3b8';
    const gridCol = uiTheme === 'light' ? 'rgba(148, 163, 184, 0.2)' : 'rgba(148, 163, 184, 0.12)';
    const borderCol = uiTheme === 'light' ? '#cbd5e1' : '#1e293b';

    const chart = createChart(host, {
      width: Math.max(300, host.clientWidth || 640),
      height: 290,
      layout: {
        background: { type: ColorType.Solid, color: bg },
        textColor: textCol,
      },
      grid: {
        vertLines: { color: gridCol },
        horzLines: { color: gridCol },
      },
      rightPriceScale: { borderColor: borderCol },
      timeScale: { borderColor: borderCol, timeVisible: true },
      localization: {
        priceFormatter: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`,
      },
    });

    curves.forEach((curve, idx) => {
      const series = chart.addSeries(LineSeries, {
        color: COMPARE_PALETTE[idx % COMPARE_PALETTE.length],
        lineWidth: 2,
        title: curve.session_name,
      });
      const pts = dedupeByAscendingTime(curve.normalized_points ?? []);
      series.setData(
        pts.map((pt) => ({
          time: pt.t,
          value: Number(pt.return_percent),
        })),
      );
    });

    chart.timeScale().fitContent();

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            chart.applyOptions({ width: Math.max(300, host.clientWidth) });
          })
        : null;
    observer?.observe(host);

    return () => {
      observer?.disconnect();
      chart.remove();
    };
  }, [curves, uiTheme]);

  return (
    <div className="analytics-lwc-stack">
      <div className="compare-legend-row">
        {curves.map((c, idx) => (
          <span key={c.session_id} className="compare-legend-item">
            <span
              className="compare-legend-swatch"
              style={{ backgroundColor: COMPARE_PALETTE[idx % COMPARE_PALETTE.length] }}
            />
            <span>
              {c.session_name} ({c.strategy_name})
            </span>
          </span>
        ))}
      </div>
      <div ref={hostRef} className="analytics-lwc-host" data-testid="compare-equity-chart" />
    </div>
  );
}

export interface BarDatum {
  key: string;
  label: string;
  value: number;
  subLabel?: string;
}

export interface CanvasBarChartProps {
  title: string;
  data: readonly BarDatum[];
  height?: number;
  unitSuffix?: string;
  uiTheme?: 'dark' | 'light';
}

export const CanvasBarChart = forwardRef<ChartSnapshotHandle, CanvasBarChartProps>(
  function CanvasBarChart({ title, data, height = 210, unitSuffix = '', uiTheme = 'dark' }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const [hoverIdx, setHoverIdx] = useState<number | null>(null);

    useImperativeHandle(ref, () => ({
      captureDataUrl: () => {
        try {
          return canvasRef.current?.toDataURL('image/png') ?? null;
        } catch {
          return null;
        }
      },
    }));

    useEffect(() => {
      const canvas = canvasRef.current;
      const wrap = wrapRef.current;
      if (!canvas || !wrap) return;

      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(260, wrap.clientWidth || 520);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const textColor = readCssColor(
        '--text-muted',
        uiTheme === 'light' ? '#475569' : '#94a3b8',
      );
      const gridColor =
        uiTheme === 'light' ? 'rgba(100,116,139,0.22)' : 'rgba(148,163,184,0.16)';
      const posColor = readCssColor('--status-ok', '#10b981');
      const negColor = readCssColor('--danger', '#ef4444');

      if (data.length === 0) {
        ctx.fillStyle = textColor;
        ctx.font = '12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('No data available', width / 2, height / 2);
        ctx.restore();
        return;
      }

      const padL = 52;
      const padR = 14;
      const padT = 16;
      const padB = 34;
      const plotW = Math.max(40, width - padL - padR);
      const plotH = Math.max(40, height - padT - padB);

      const vals = data.map((d) => d.value);
      const minV = Math.min(0, ...vals);
      const maxV = Math.max(0, ...vals);
      const span = maxV - minV || 1;
      const zeroY = padT + (maxV / span) * plotH;

      // Grid lines + zero baseline
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(padL + plotW, zeroY);
      ctx.stroke();

      ctx.fillStyle = textColor;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${maxV.toFixed(1)}${unitSuffix}`, padL - 6, padT + 4);
      if (minV < 0) {
        ctx.fillText(`${minV.toFixed(1)}${unitSuffix}`, padL - 6, padT + plotH - 4);
      } else {
        ctx.fillText(`0${unitSuffix}`, padL - 6, zeroY);
      }

      const slotW = plotW / data.length;
      const barW = Math.max(4, Math.min(34, slotW * 0.66));
      const labelStep = Math.max(1, Math.ceil(data.length / 12));

      data.forEach((d, idx) => {
        const cx = padL + slotW * idx + slotW / 2;
        const bx = cx - barW / 2;
        const yVal = padT + ((maxV - d.value) / span) * plotH;
        const barH = Math.max(1.5, Math.abs(zeroY - yVal));
        const by = d.value >= 0 ? yVal : zeroY;

        ctx.fillStyle = d.value >= 0 ? posColor : negColor;
        ctx.globalAlpha = hoverIdx === idx ? 1 : 0.82;
        ctx.fillRect(bx, by, barW, barH);
        ctx.globalAlpha = 1;

        if (idx % labelStep === 0 || idx === data.length - 1) {
          ctx.fillStyle = textColor;
          ctx.font = '10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          const shortLbl = d.label.length > 9 ? `${d.label.slice(0, 8)}…` : d.label;
          ctx.fillText(shortLbl, cx, padT + plotH + 8);
        }
      });

      ctx.restore();
    }, [data, height, unitSuffix, uiTheme, hoverIdx]);

    const hoveredItem = hoverIdx !== null && data[hoverIdx] ? data[hoverIdx] : null;

    return (
      <div className="analytics-canvas-card">
        <div className="analytics-canvas-header">
          <strong>{title}</strong>
          {hoveredItem && (
            <span className="analytics-hover-pill tabular">
              {hoveredItem.label}: {hoveredItem.value >= 0 ? '+' : ''}
              {hoveredItem.value.toFixed(2)}
              {unitSuffix}
              {hoveredItem.subLabel ? ` · ${hoveredItem.subLabel}` : ''}
            </span>
          )}
        </div>
        <div ref={wrapRef} className="analytics-canvas-wrap">
          <canvas
            ref={canvasRef}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const x = e.clientX - rect.left;
              const padL = 52;
              const plotW = Math.max(40, rect.width - padL - 14);
              if (data.length === 0 || x < padL || x > padL + plotW) {
                setHoverIdx(null);
                return;
              }
              const idx = Math.min(
                data.length - 1,
                Math.max(0, Math.floor(((x - padL) / plotW) * data.length)),
              );
              setHoverIdx(idx);
            }}
            onMouseLeave={() => setHoverIdx(null)}
          />
        </div>
      </div>
    );
  },
);

export interface CanvasRollingLineChartProps {
  title: string;
  points: readonly { label: string; value: number }[];
  unitSuffix?: string;
  strokeColor?: string;
  height?: number;
  uiTheme?: 'dark' | 'light';
}

export function CanvasRollingLineChart({
  title,
  points,
  unitSuffix = '',
  strokeColor = '#3b82f6',
  height = 190,
  uiTheme = 'dark',
}: CanvasRollingLineChartProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(260, wrap.clientWidth || 500);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const textColor = readCssColor(
      '--text-muted',
      uiTheme === 'light' ? '#475569' : '#94a3b8',
    );
    const gridColor =
      uiTheme === 'light' ? 'rgba(100,116,139,0.22)' : 'rgba(148,163,184,0.16)';

    if (points.length === 0) {
      ctx.fillStyle = textColor;
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Not enough trades for rolling curve', width / 2, height / 2);
      ctx.restore();
      return;
    }

    const padL = 50;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const plotW = Math.max(40, width - padL - padR);
    const plotH = Math.max(40, height - padT - padB);

    const vals = points.map((p) => p.value);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || 1;

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${hi.toFixed(1)}${unitSuffix}`, padL - 6, padT + 4);
    ctx.fillText(`${lo.toFixed(1)}${unitSuffix}`, padL - 6, padT + plotH - 4);

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach((p, i) => {
      const px = padL + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
      const py = padT + ((hi - p.value) / span) * plotH;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.restore();
  }, [points, unitSuffix, strokeColor, height, uiTheme]);

  const latestPt = points[points.length - 1];

  return (
    <div className="analytics-canvas-card">
      <div className="analytics-canvas-header">
        <strong>{title}</strong>
        {latestPt && (
          <span className="muted-copy">
            Latest: {latestPt.value.toFixed(2)}
            {unitSuffix}
          </span>
        )}
      </div>
      <div ref={wrapRef} className="analytics-canvas-wrap">
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function MonthlyReturnsGrid({
  rows,
  unitMode,
  currency,
}: {
  rows: readonly MonthlyGridYearRow[];
  unitMode: 'money' | 'percent';
  currency: string;
}) {
  if (rows.length === 0) {
    return <div className="muted-copy">No monthly returns yet.</div>;
  }
  return (
    <div className="monthly-grid-wrap">
      <table className="monthly-grid-table tabular">
        <thead>
          <tr>
            <th>Year</th>
            {MONTH_NAMES.map((m) => (
              <th key={m}>{m}</th>
            ))}
            <th>YTD</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((yr) => {
            const ytdRaw = unitMode === 'percent' ? yr.ytd_return_percent : yr.ytd_pnl;
            const ytdNum = Number(ytdRaw);
            return (
              <tr key={yr.year}>
                <td className="monthly-year-col">{yr.year}</td>
                {(yr.months ?? []).map((cell) => {
                  const valStr =
                    unitMode === 'percent' ? cell.return_percent : cell.net_pnl;
                  if (valStr === null || valStr === undefined) {
                    return (
                      <td key={cell.month} className="monthly-cell-empty">
                        —
                      </td>
                    );
                  }
                  const num = Number(valStr);
                  const cls = num > 0 ? 'monthly-cell-pos' : num < 0 ? 'monthly-cell-neg' : '';
                  return (
                    <td key={cell.month} className={cls} title={`${cell.trades} trade(s)`}>
                      {num > 0 ? '+' : ''}
                      {valStr}
                      {unitMode === 'percent' ? '%' : ''}
                    </td>
                  );
                })}
                <td className={ytdNum >= 0 ? 'monthly-cell-pos' : 'monthly-cell-neg'}>
                  <strong>
                    {ytdNum > 0 ? '+' : ''}
                    {ytdRaw}
                    {unitMode === 'percent' ? '%' : ` ${currency}`}
                  </strong>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
