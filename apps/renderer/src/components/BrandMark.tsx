import { BRAND_MONOGRAM, BRAND_NAME } from '@kandeladesk/shared-types';

interface BrandMarkProps {
  size?: number;
  title?: string;
}

/** Original geometric "KD" monogram icon with stylized candlestick motif. */
export function KandelaLogoMark({ size = 28, title = BRAND_NAME }: BrandMarkProps) {
  return (
    <span
      className="brand-mark-svg-wrap"
      title={title}
      aria-label={BRAND_MONOGRAM}
      style={{ width: size, height: size, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
    >
      <svg
        viewBox="0 0 256 256"
        width={size}
        height={size}
        role="img"
        aria-label={`${BRAND_NAME} (${BRAND_MONOGRAM})`}
        style={{ display: 'block', borderRadius: Math.max(4, Math.round(size * 0.2)) }}
      >
        <defs>
          <linearGradient id="kd-ui-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#131c2e" />
            <stop offset="100%" stopColor="#0b111c" />
          </linearGradient>
          <linearGradient id="kd-ui-candle" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fbbf24" />
            <stop offset="100%" stopColor="#d97706" />
          </linearGradient>
        </defs>
        <rect
          x="8"
          y="8"
          width="240"
          height="240"
          rx="52"
          fill="url(#kd-ui-bg)"
          stroke="#2c3b55"
          strokeWidth="6"
        />
        <rect x="42" y="52" width="8" height="152" rx="4" fill="#64748b" />
        <rect x="36" y="84" width="20" height="88" rx="5" fill="url(#kd-ui-candle)" />
        <path
          d="M74 68 H96 V119 L126 68 H151 L115 127 L153 188 H127 L96 135 V188 H74 Z"
          fill="#f8fafc"
        />
        <path
          d="M160 68 H190 C216 68 232 90 232 128 C232 166 216 188 190 188 H160 Z M182 88 V168 H189 C203 168 210 154 210 128 C210 102 203 88 189 88 Z"
          fill="#fbbf24"
        />
      </svg>
    </span>
  );
}
