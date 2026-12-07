import { BRAND_MONOGRAM, BRAND_NAME } from '@kandeladesk/shared-types';
import brandLogoUrl from '../assets/logo.png';

interface BrandMarkProps {
  size?: number;
  title?: string;
}

/** KandelaDesk glossy neon ribbon K app mark rendered cleanly at any UI size. */
export function KandelaLogoMark({ size = 28, title = BRAND_NAME }: BrandMarkProps) {
  return (
    <span
      className="brand-mark-svg-wrap"
      title={title}
      aria-label={BRAND_MONOGRAM}
      style={{
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <img
        src={brandLogoUrl}
        alt={`${BRAND_NAME} (${BRAND_MONOGRAM})`}
        width={size}
        height={size}
        draggable={false}
        style={{
          width: size,
          height: size,
          display: 'block',
          objectFit: 'contain',
          borderRadius: Math.max(4, Math.round(size * 0.2)),
        }}
      />
    </span>
  );
}
