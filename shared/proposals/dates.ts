/** Date-only helpers. Date-only values are 'YYYY-MM-DD' strings and are never converted through local Date objects. */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDateOnly(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= dim;
}

/** Today's date in an IANA time zone as YYYY-MM-DD. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addDays(dateOnly: string, days: number): string {
  const m = DATE_RE.exec(dateOnly);
  if (!m) throw new RangeError(`Invalid date ${dateOnly}`);
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

export function compareDateOnly(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Days from `from` to `to` (date-only, exact). */
export function daysBetween(from: string, to: string): number {
  const f = DATE_RE.exec(from), t = DATE_RE.exec(to);
  if (!f || !t) return NaN;
  const a = Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]));
  const b = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((b - a) / 86_400_000);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Format a date-only value without timezone conversion. */
export function formatDateOnly(value: string | null | undefined, style: 'short' | 'long' = 'short'): string {
  if (!value) return '';
  const m = DATE_RE.exec(value);
  if (!m) return value;
  const mo = Number(m[2]) - 1;
  return style === 'long' ? `${MONTHS_LONG[mo]} ${Number(m[3])}, ${m[1]}` : `${MONTHS[mo]} ${Number(m[3])}, ${m[1]}`;
}

/** Format a UTC instant for display in the viewer's locale/time zone. */
export function formatInstant(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', opts).format(d);
}

export function nowIso(): string {
  return new Date().toISOString();
}
