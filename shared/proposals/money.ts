/**
 * Exact integer money helpers. Money is always integer USD cents; percentages are
 * integer basis points (1 bp = 0.01%). Never use floating-point dollar arithmetic.
 */

function bigFloorDiv(a: bigint, b: bigint): bigint {
  // floor division for b > 0
  const q = a / b;
  return a % b !== 0n && a < 0n ? q - 1n : q;
}

/**
 * Returns round(a × b / d) using exact integer arithmetic. Rounding is half-up
 * (toward +∞), matching Math.round semantics, so 1248.5 → 1249 and -0.5 → 0.
 * a, b and d must be safe integers; d must be positive.
 */
export function mulDivRound(a: number, b: number, d: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || !Number.isSafeInteger(d) || d <= 0) {
    throw new RangeError('mulDivRound requires safe integers and a positive divisor');
  }
  const A = BigInt(a), B = BigInt(b), D = BigInt(d);
  const r = bigFloorDiv(2n * A * B + D, 2n * D);
  const n = Number(r);
  if (!Number.isSafeInteger(n)) throw new RangeError('mulDivRound result is not a safe integer');
  return n;
}

/** round(a / d) half-up with exact integer arithmetic. */
export function divRound(a: number, d: number): number {
  return mulDivRound(a, 1, d);
}

/** Scale a decimal number to an integer with `places` decimals; throws when more precision is supplied. */
export function toScaled(value: number, places: number): number {
  const factor = 10 ** places;
  const scaled = Math.round(value * factor);
  if (!Number.isFinite(value) || Math.abs(value * factor - scaled) > 1e-6) {
    throw new RangeError(`Value ${value} has more than ${places} decimal places`);
  }
  return scaled;
}

/** True when a number has at most `places` decimals. */
export function hasMaxDecimals(value: number, places: number): boolean {
  if (!Number.isFinite(value)) return false;
  const factor = 10 ** places;
  return Math.abs(value * factor - Math.round(value * factor)) <= 1e-6;
}

/** Quantity is stored with up to 4 decimals. */
export const QTY_PLACES = 4;
/** Labor hours per unit are stored with up to 3 decimals. */
export const HOURS_PLACES = 3;

/** round(quantity × unitCents) exactly. */
export function extendCents(quantity: number, unitCents: number): number {
  return mulDivRound(toScaled(quantity, QTY_PLACES), unitCents, 10 ** QTY_PLACES);
}

/** Rounded hundredths of an hour for quantity × hoursPerUnit. */
export function laborHundredths(quantity: number, hoursPerUnit: number): number {
  const q = toScaled(quantity, QTY_PLACES);
  const h = toScaled(hoursPerUnit, HOURS_PLACES);
  // q·h is in units of 10^-(4+3) hours; hundredths = round(q·h / 10^5)
  return mulDivRound(q, h, 10 ** (QTY_PLACES + HOURS_PLACES - 2));
}

/** Rounded hundredths of an hour for a standalone labor quantity expressed in hours. */
export function hoursToHundredths(hours: number): number {
  return mulDivRound(toScaled(hours, QTY_PLACES), 1, 10 ** (QTY_PLACES - 2));
}

/** round(amount × bps / 10,000). */
export function applyBps(amountCents: number, bps: number): number {
  return mulDivRound(amountCents, bps, 10_000);
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0, minimumFractionDigits: 0 });

/** Format integer cents as USD. Uses integer division to avoid floating artifacts. */
export function formatCents(cents: number, opts: { whole?: boolean } = {}): string {
  if (!Number.isFinite(cents)) return '—';
  if (opts.whole && cents % 100 === 0) return usdWhole.format(cents / 100);
  return usd.format(cents / 100);
}

export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = Math.abs(bps % 100);
  return frac === 0 ? `${whole}%` : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}%`;
}

export function formatHundredthsHours(hundredths: number): string {
  const h = hundredths / 100;
  return `${h.toLocaleString('en-US', { maximumFractionDigits: 2 })} hr`;
}

/**
 * Parse a user-entered USD amount ("$1,234.50", "1234.5", "(12.00)") into integer cents.
 * Returns null for blank input; throws RangeError for malformed input.
 */
export function parseUsdToCents(input: string, opts: { allowNegative?: boolean } = {}): number | null {
  let s = input.trim();
  if (s === '') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1).trim(); }
  s = s.replace(/^usd\s*/i, '').replace(/\s*usd$/i, '').replace(/^\$\s*/, '');
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1).trim(); }
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(s) || s === '' || s === '.') {
    throw new RangeError(`"${input}" is not a valid USD amount`);
  }
  const [whole = '0', frac = ''] = s.replace(/,/g, '').split('.');
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) {
    throw new RangeError(`"${input}" has fractions of a cent`);
  }
  const cents = Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) throw new RangeError(`"${input}" is out of range`);
  if (negative && !opts.allowNegative && cents !== 0) throw new RangeError(`"${input}" must not be negative`);
  return negative ? -cents : cents;
}

/** Convert a percentage string like "8.25" into basis points (825). */
export function percentToBps(input: string): number {
  const s = input.trim().replace(/%$/, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new RangeError(`"${input}" is not a valid percentage (max two decimals)`);
  const [w, f = ''] = s.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}

export function bpsToPercentString(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`.replace(/0$/, '');
}

export function centsToInput(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? '-' : ''}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
