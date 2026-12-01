import type { SessionEquityPoint } from '@trading-astra/shared-types';

interface EquitySparklineProps {
  points: readonly SessionEquityPoint[];
  startingBalance?: string;
  width?: number;
  height?: number;
}

/** Lightweight inline SVG sparkline rendering downsampled session equity trajectories. */
export function EquitySparkline({
  points,
  startingBalance = '10000',
  width = 128,
  height = 34,
}: EquitySparklineProps) {
  const numeric = points.map((p) => Number(p.equity)).filter((n) => Number.isFinite(n));
  if (numeric.length === 0) {
    const startVal = Number(startingBalance);
    const label = Number.isFinite(startVal) ? `Flat equity at ${startVal}` : 'Equity sparkline';
    return (
      <svg
        className="session-sparkline"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
      >
        <line
          x1="2"
          y1={height / 2}
          x2={width - 2}
          y2={height / 2}
          stroke="var(--text-muted)"
          strokeWidth="1.5"
          strokeDasharray="3 3"
        />
      </svg>
    );
  }

  const values = numeric.length === 1 ? [numeric[0] ?? 0, numeric[0] ?? 0] : numeric;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal;
  const firstVal = values[0] ?? 0;
  const lastVal = values[values.length - 1] ?? 0;
  const strokeColor =
    lastVal > firstVal
      ? 'var(--chart-up)'
      : lastVal < firstVal
        ? 'var(--chart-down)'
        : 'var(--text-secondary)';

  const coords = values.map((val, idx) => {
    const x = 2 + (idx / Math.max(1, values.length - 1)) * (width - 4);
    const normY = span > 0 ? (val - minVal) / span : 0.5;
    const y = height - 4 - normY * (height - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg
      className="session-sparkline"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Equity curve from ${firstVal.toFixed(2)} to ${lastVal.toFixed(2)}`}
    >
      <polyline
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
    </svg>
  );
}
