// One money parser and formatter for Account Balances (audit A-BAL-10/11). The Replit app parsed money nine
// different ways: the parseFloat ones read "(12.00)" as 12 (or 0), and the `\d{1,3}(?:,\d{3})*` regex read
// "$1234.56" (no thousands separator) as "$123". Everything here works in integer cents.

// A dollar amount with its sign: "-$1,234.56", "$1234.56", "($12.00)", "$ (5.00)", "$-5", "$12".
// The number part accepts digits with or without thousands separators (A-BAL-11).
const MONEY_WITH_SYMBOL = /\(\s*-?\s*\$\s*-?\s*\d[\d,]*(?:\.\d{1,2})?\s*\)|-?\s*\$\s*\(?\s*-?\s*\d[\d,]*(?:\.\d{1,2})?\s*\)?/g;

/**
 * Parses one money string to integer cents: "$1,234.56" → 123456, "-$50" → -5000, "($12.00)" → -1200,
 * "1234.5" → 123450, "USD 1,234.56" → 123456. Returns null when there is no number.
 */
export function parseMoneyToCents(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const compact = raw.replace(/\s+/g, '');
  const m = /\d[\d,]*(?:\.\d+)?/.exec(compact);
  if (!m) return null;
  // A minus sign before the number, or the number in parentheses, means negative.
  const before = compact.slice(0, m.index);
  const negative = before.includes('-') || (before.includes('(') && compact.slice(m.index + m[0].length).includes(')'));
  const digits = m[0].replace(/,/g, '');
  const [whole, frac = ''] = digits.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2)) + (frac.length > 2 && Number(frac[2]) >= 5 ? 1 : 0);
  if (!Number.isFinite(cents)) return null;
  return negative ? -cents : cents;
}

/** Every dollar amount in a piece of text, in order, as cents. Only amounts with a "$" count. */
export function moneyAmounts(text: string | null | undefined): number[] {
  if (!text) return [];
  const out: number[] = [];
  for (const m of text.matchAll(MONEY_WITH_SYMBOL)) {
    const cents = parseMoneyToCents(m[0]);
    if (cents !== null) out.push(cents);
  }
  return out;
}

/** The first dollar amount in a piece of text, as cents (null when none). */
export function extractMoneyCents(text: string | null | undefined): number | null {
  return moneyAmounts(text)[0] ?? null;
}

/** 123456 → "$1,234.56"; -5000 → "-$50.00". */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** "—" for "not provided by this site" (null), so it is never confused with a real $0.00 (BAL-002). */
export function formatCentsOrDash(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? '—' : formatCents(cents);
}
