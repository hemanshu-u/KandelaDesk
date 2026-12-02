import Decimal from 'decimal.js';

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
});

export interface LotLimits {
  lot_min: string;
  lot_max: string;
  lot_step: string;
}

export interface LotValidationResult {
  valid: boolean;
  normalized?: string;
  error?: string;
}

const DEFAULT_LOT_PRESETS: readonly string[] = ['0.01', '0.05', '0.1', '0.5', '1'];

/** Parse a numeric string safely into Decimal without JS float intermediates. */
export function parseDecimal(raw: string | number | Decimal | null | undefined): Decimal | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Decimal) {
    return raw.isFinite() ? raw : null;
  }
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!text) return null;
  try {
    const val = new Decimal(text);
    return val.isFinite() ? val : null;
  } catch {
    return null;
  }
}

/** Determine fixed decimal scale from a step string (e.g. `0.01` -> 2, `0.001` -> 3). */
export function stepDecimals(stepRaw: string | null | undefined, minDecimals = 2): number {
  const dec = parseDecimal(stepRaw);
  if (!dec || dec.lte(0)) return minDecimals;
  return Math.max(minDecimals, dec.decimalPlaces());
}

function groupThousands(fixedStr: string): string {
  const dotIdx = fixedStr.indexOf('.');
  const intPart = dotIdx >= 0 ? fixedStr.slice(0, dotIdx) : fixedStr;
  const fracPart = dotIdx >= 0 ? fixedStr.slice(dotIdx) : '';
  const sign = intPart.startsWith('-') ? '-' : '';
  const unsigned = sign ? intPart.slice(1) : intPart;
  const grouped = unsigned.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}${fracPart}`;
}

/** Format price strictly with instrument `digits` using ROUND_HALF_UP. */
export function formatPrice(
  raw: string | number | null | undefined,
  digits = 2,
): string {
  const dec = parseDecimal(raw);
  if (!dec) return '—';
  const safeDigits = Math.max(0, Math.min(10, Math.trunc(digits)));
  return dec.toFixed(safeDigits, Decimal.ROUND_HALF_UP);
}

/** Format spread price width or pips cleanly with instrument digits. */
export function formatSpread(raw: string | null | undefined, digits = 2): string {
  const dec = parseDecimal(raw);
  if (!dec || dec.lte(0)) return '';
  return dec.toFixed(Math.max(0, Math.min(10, Math.trunc(digits))), Decimal.ROUND_HALF_UP);
}

/** Format monetary amount in exact 2dp Decimal without JS float math. */
export function formatMoney(
  raw: string | number | null | undefined,
  currency?: string | null,
  options?: { signed?: boolean; grouping?: boolean },
): string {
  const dec = parseDecimal(raw);
  if (!dec) return currency ? `— ${currency}` : '—';
  const signed = options?.signed ?? false;
  const grouping = options?.grouping ?? true;
  const absFixed = dec.abs().toFixed(2, Decimal.ROUND_HALF_UP);
  const body = grouping ? groupThousands(absFixed) : absFixed;
  const prefix = dec.isZero()
    ? ''
    : dec.isNegative()
      ? '-'
      : signed
        ? '+'
        : '';
  const suffix = currency ? ` ${currency}` : '';
  return `${prefix}${body}${suffix}`;
}

/** Convert ratio margin level (`1.50` -> `150.00%`) using exact Decimal multiplication. */
export function formatMarginLevelPercent(ratioRaw: string | null | undefined): string {
  const dec = parseDecimal(ratioRaw);
  if (!dec) return '—';
  const pct = dec.times(100).toFixed(2, Decimal.ROUND_HALF_UP);
  return `${groupThousands(pct)}%`;
}

/** Format lot quantity cleanly matching instrument `lot_step` precision. */
export function formatLots(raw: string | null | undefined, lotStep?: string | null): string {
  const dec = parseDecimal(raw);
  if (!dec) return '—';
  const dp = stepDecimals(lotStep, 2);
  return dec.toFixed(dp, Decimal.ROUND_HALF_UP);
}

/** Format signed pips value (`+12.4`, `-5.0`, `0.0`). */
export function formatSignedPips(raw: string | null | undefined, decimals = 1): string {
  const dec = parseDecimal(raw);
  if (!dec) return '—';
  const fixed = dec.abs().toFixed(decimals, Decimal.ROUND_HALF_UP);
  if (dec.isZero()) return fixed;
  return `${dec.isNegative() ? '-' : '+'}${fixed}`;
}

/** Format R-multiple cleanly (`+2.10R`, `-1.00R`). */
export function formatRMultiple(raw: string | null | undefined): string {
  const dec = parseDecimal(raw);
  if (!dec) return '—';
  const fixed = dec.abs().toFixed(2, Decimal.ROUND_HALF_UP);
  if (dec.isZero()) return `${fixed}R`;
  return `${dec.isNegative() ? '-' : '+'}${fixed}R`;
}

/** Snap any price cleanly to the nearest instrument `tickSize` step and format with `digits`. */
export function snapPriceToTick(
  raw: string | number | Decimal | null | undefined,
  tickSizeRaw: string | null | undefined,
  digits = 2,
): string | null {
  const val = parseDecimal(raw);
  if (!val) return null;
  const safeDigits = Math.max(0, Math.min(10, Math.trunc(digits)));
  const tickParsed = parseDecimal(tickSizeRaw);
  const tick =
    tickParsed && tickParsed.gt(0) ? tickParsed : new Decimal(10).pow(-safeDigits);
  const steps = val.div(tick).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  let snapped = steps.times(tick);
  if (snapped.lt(0)) snapped = new Decimal(0);
  return snapped.toFixed(safeDigits, Decimal.ROUND_HALF_UP);
}

/** Step an order/SL/TP price cleanly up or down by one instrument `tickSize`. */
export function stepPrice(
  currentRaw: string | null | undefined,
  fallbackRaw: string | null | undefined,
  tickSizeRaw: string | null | undefined,
  digits: number,
  direction: 1 | -1,
): string {
  const base = parseDecimal(currentRaw) ?? parseDecimal(fallbackRaw) ?? new Decimal(0);
  const tick = parseDecimal(tickSizeRaw);
  const step = tick && tick.gt(0) ? tick : new Decimal(10).pow(-Math.max(0, digits));
  const next = base.plus(step.times(direction));
  const safe = next.lt(0) ? new Decimal(0) : next;
  return safe.toFixed(Math.max(0, Math.min(10, Math.trunc(digits))), Decimal.ROUND_HALF_UP);
}

/** Validate user-entered lot size against quote `lot_min`, `lot_max`, and `lot_step`. */
export function validateLotInput(raw: string, limits: LotLimits): LotValidationResult {
  const val = parseDecimal(raw);
  if (!val) {
    return { valid: false, error: 'Enter a valid numeric lot size.' };
  }
  const minLot = parseDecimal(limits.lot_min) ?? new Decimal('0.01');
  const maxLot = parseDecimal(limits.lot_max) ?? new Decimal('100');
  const step = parseDecimal(limits.lot_step) ?? new Decimal('0.01');
  const dp = stepDecimals(limits.lot_step, 2);

  if (val.lt(minLot)) {
    return {
      valid: false,
      error: `Lot below minimum (${minLot.toFixed(dp)}).`,
    };
  }
  if (val.gt(maxLot)) {
    return {
      valid: false,
      error: `Lot exceeds maximum (${maxLot.toFixed(dp)}).`,
    };
  }
  if (step.gt(0)) {
    const remainder = val.minus(minLot).mod(step);
    if (!remainder.isZero()) {
      return {
        valid: false,
        error: `Lot must step by ${step.toString()} from ${minLot.toString()}.`,
      };
    }
  }
  return {
    valid: true,
    normalized: val.toFixed(dp, Decimal.ROUND_HALF_UP),
  };
}

/** Step lot input up/down by `lot_step` and clamp cleanly to `[lot_min, lot_max]`. */
export function stepLotInput(
  currentRaw: string,
  limits: LotLimits,
  direction: 1 | -1,
): string {
  const minLot = parseDecimal(limits.lot_min) ?? new Decimal('0.01');
  const maxLot = parseDecimal(limits.lot_max) ?? new Decimal('100');
  const step = parseDecimal(limits.lot_step) ?? new Decimal('0.01');
  const dp = stepDecimals(limits.lot_step, 2);
  const current = parseDecimal(currentRaw) ?? minLot;

  const rawNext = current.plus(step.times(direction));
  const steps = rawNext.minus(minLot).div(step).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  let snapped = minLot.plus(steps.times(step));
  if (snapped.lt(minLot)) snapped = minLot;
  if (snapped.gt(maxLot)) snapped = maxLot;
  return snapped.toFixed(dp, Decimal.ROUND_HALF_UP);
}

/** Return lot quick presets allowed by instrument `lot_min`, `lot_max`, and `lot_step`. */
export function filterLotPresets(limits?: LotLimits | null): string[] {
  if (!limits) return [...DEFAULT_LOT_PRESETS];
  const minLot = parseDecimal(limits.lot_min) ?? new Decimal('0.01');
  const maxLot = parseDecimal(limits.lot_max) ?? new Decimal('100');
  const step = parseDecimal(limits.lot_step) ?? new Decimal('0.01');

  const valid = DEFAULT_LOT_PRESETS.filter((preset) => {
    const dec = new Decimal(preset);
    if (dec.lt(minLot) || dec.gt(maxLot)) return false;
    if (step.gt(0) && !dec.minus(minLot).mod(step).isZero()) return false;
    return true;
  });
  if (valid.length === 0) {
    return [minLot.toFixed(stepDecimals(limits.lot_step, 2))];
  }
  return valid;
}

/** Resolve initial session lot: max(`configuredDefault` or `0.01`, `lot_min`), snapped to step. */
export function resolveInitialDefaultLot(
  configuredDefault: string | null | undefined,
  limits?: LotLimits | null,
): string {
  const base = parseDecimal(configuredDefault) ?? new Decimal('0.01');
  if (!limits) {
    return base.gt(0) ? base.toFixed(Math.max(2, base.decimalPlaces())) : '0.01';
  }
  const minLot = parseDecimal(limits.lot_min) ?? new Decimal('0.01');
  const maxLot = parseDecimal(limits.lot_max) ?? new Decimal('100');
  const step = parseDecimal(limits.lot_step) ?? new Decimal('0.01');
  const dp = stepDecimals(limits.lot_step, 2);

  let chosen = base.lt(minLot) ? minLot : base;
  if (chosen.gt(maxLot)) chosen = maxLot;
  if (step.gt(0)) {
    const k = chosen.minus(minLot).div(step).floor();
    chosen = minLot.plus(k.times(step));
    if (chosen.lt(minLot)) chosen = minLot;
  }
  return chosen.toFixed(dp, Decimal.ROUND_HALF_UP);
}

/** Exact numeric comparison for sorting nullable Decimal strings without floats. */
export function compareDecimalStrings(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const da = parseDecimal(a);
  const db = parseDecimal(b);
  if (!da && !db) return 0;
  if (!da) return -1;
  if (!db) return 1;
  return da.cmp(db);
}

/** Exact Decimal summation across nullable numeric strings for table footers. */
export function sumDecimalStrings(
  values: ReadonlyArray<string | null | undefined>,
  decimals = 2,
): string {
  let acc = new Decimal(0);
  for (const raw of values) {
    const dec = parseDecimal(raw);
    if (dec) {
      acc = acc.plus(dec);
    }
  }
  return acc.toFixed(decimals, Decimal.ROUND_HALF_UP);
}
