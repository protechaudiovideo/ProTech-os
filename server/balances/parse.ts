// Text parsing for the three readers, kept apart from the browser so it can be tested on saved page text.
// Money goes through the one shared parser (A-BAL-10/11); dates never go through JavaScript Date parsing, which
// shifted "Apr 24, 2026" to the 23rd in US time zones (BAL-025).
import { extractMoneyCents, moneyAmounts, parseMoneyToCents } from '@shared/balances/money';
import type { SiteInvoice, SitePaymentMethod } from '@shared/balances/types';

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12',
  january: '01', february: '02', march: '03', april: '04', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
};

/** "4/30/26", "04/30/2026", "Apr 24, 2026", "2026-04-24" → "2026-04-24"; null when it isn't a date. */
export function parseLooseDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const slash = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/.exec(raw);
  if (slash) {
    const yyyy = slash[3]!.length === 2 ? `20${slash[3]}` : slash[3]!;
    return `${yyyy}-${slash[1]!.padStart(2, '0')}-${slash[2]!.padStart(2, '0')}`;
  }
  const named = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(raw);
  if (named) {
    const mm = MONTHS[named[1]!.toLowerCase()];
    if (mm) return `${named[3]}-${mm}-${named[2]!.padStart(2, '0')}`;
  }
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(raw);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return null;
}

/** Calendar-date arithmetic in UTC, so daylight saving can never move a due date (BAL-022). */
export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- Snap AV

/**
 * BAL-016: the AjaxTermsBalance page shows the labels "Credit Limit, Balance Due, Past Due, Available Limit" in one
 * grid column and the four values after them, in the same order. Values are matched by position after the FIRST
 * "Available Limit" ("Past Due" appears again in the aging table further down).
 */
export function parseSnapAvBalance(text: string): { creditLimitCents: number | null; balanceDueCents: number | null; pastDueCents: number | null; availableCreditCents: number | null } {
  const empty = { creditLimitCents: null, balanceDueCents: null, pastDueCents: null, availableCreditCents: null };
  const at = text.indexOf('Available Limit');
  if (at < 0) return empty;
  const values = moneyAmounts(text.slice(at + 'Available Limit'.length));
  return {
    creditLimitCents: values[0] ?? null,
    balanceDueCents: values[1] ?? null,
    pastDueCents: values[2] ?? null,
    availableCreditCents: values[3] ?? null,
  };
}

// Type | Number | Purchase Order | Issue Date | Due Date | Original Amount | Remaining Balance, anchored at the
// start of the row so the hidden detail panel that repeats the data is ignored (BAL-017).
const SNAPAV_ROW = /^(Invoice|Credit Memo)\s+(\S+(?:\s+\d+)?)\s+(.*?)\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(-?\s*\$\s*\(?[\d,]+(?:\.\d{2})?\)?)\s+(-?\s*\$\s*\(?[\d,]+(?:\.\d{2})?\)?)/;

/** BAL-017: open invoice rows from the "Account Activity" table; credit memos net into the balance and are skipped. */
export function parseSnapAvRows(rowTexts: string[]): SiteInvoice[] {
  const out: SiteInvoice[] = [];
  for (const raw of rowTexts) {
    const line = raw.replace(/\s+/g, ' ').trim();
    const m = SNAPAV_ROW.exec(line);
    if (!m || m[1] !== 'Invoice') continue;
    out.push({
      invoiceNumber: m[2]!,
      reference: m[3]?.trim() || null,
      issueDate: parseLooseDate(m[4]!),
      dueDate: parseLooseDate(m[5]!),
      amountCents: parseMoneyToCents(m[6]!),
      balanceCents: parseMoneyToCents(m[7]!),
    });
  }
  return out;
}

/** BAL-018: saved cards from the card dropdown: option text like "VISA1234". */
export function parseSnapAvCards(options: Array<{ value: string; text: string }>): SitePaymentMethod[] {
  const out: SitePaymentMethod[] = [];
  for (const o of options) {
    const text = o.text.replace(/\s+/g, '');
    const m = /^([A-Za-z]+)(\d{4})$/.exec(text);
    if (!m) continue;
    out.push({ brand: m[1]!.toUpperCase(), last4: m[2]!, rawValue: o.value || text, label: text });
  }
  return out;
}

/** The Snap AV document id used by the invoice checkbox: the invoice number without its "IN " prefix. */
export function snapAvDocId(invoiceNumber: string): string {
  return invoiceNumber.replace(/^IN\s+/i, '').trim();
}

/** "Total Payment Due:" appears more than once (a static $0.00 and the live one): the largest is the live total. */
export function largestTotal(text: string, label: RegExp): number | null {
  let max = 0;
  const re = new RegExp(`${label.source}[^$]{0,40}(\\$\\s*[\\d,]+\\.\\d{2})`, 'gi');
  for (const m of text.matchAll(re)) {
    const cents = parseMoneyToCents(m[m.length - 1]!);
    if (cents !== null && cents > max) max = cents;
  }
  return max > 0 ? max : null;
}

// ---------------------------------------------------------------- Snap One

export interface SnapOneRow {
  invoiceNumber: string;
  issueDate: string | null;
  reference: string | null;
  totalCents: number | null;
  outstandingCents: number;
}

/**
 * BAL-020/022: each invoice row reads like "INV-0001 Lutron SO-0002 1/1/2026 ProTech … $100.00 $100.00 $40.00 $40.00
 * View details": the table prints the total and the outstanding amount twice (formatted and plain), so the 1st
 * amount is the total and the 3rd is the outstanding balance.
 */
export function parseSnapOneRows(text: string): SnapOneRow[] {
  const rows = text.match(/INV-\d+[\s\S]*?(?=INV-\d+|Show next|$)/g) ?? [];
  const seen = new Set<string>();
  const out: SnapOneRow[] = [];
  for (const row of rows) {
    const invoiceNumber = /INV-\d+/.exec(row)![0];
    if (seen.has(invoiceNumber)) continue;
    const amounts = moneyAmounts(row);
    if (amounts.length < 3) continue;
    seen.add(invoiceNumber);
    const date = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(row);
    out.push({
      invoiceNumber,
      issueDate: date ? parseLooseDate(date[0]) : null,
      reference: /\b(SO-\d+|PO-\d+)\b/i.exec(row)?.[0] ?? null,
      totalCents: amounts[0] ?? null,
      outstandingCents: amounts[2] ?? 0,
    });
  }
  return out;
}

/**
 * Snap One's balance (the site shows none). The app stopped adding at the first $0.00 row ("everything older is
 * paid"), which missed an older unpaid invoice listed after a newer paid one (A-BAL-07). Now every row on every
 * page is read and every outstanding amount is added.
 */
export function snapOneBalance(rows: SnapOneRow[], netDays: number): { balanceDueCents: number; invoices: SiteInvoice[] } {
  let total = 0;
  const invoices: SiteInvoice[] = [];
  for (const r of rows) {
    if (r.outstandingCents === 0) continue;
    total += r.outstandingCents;
    if (r.outstandingCents > 0) {
      invoices.push({
        invoiceNumber: r.invoiceNumber,
        issueDate: r.issueDate,
        dueDate: r.issueDate ? addDaysIso(r.issueDate, netDays) : null,
        amountCents: r.totalCents,
        balanceCents: r.outstandingCents,
        reference: r.reference,
      });
    }
  }
  return { balanceDueCents: total, invoices };
}

// ---------------------------------------------------------------- Origin

/**
 * BAL-024: the first dollar amount within `windowSize` characters after any of the labels. "Available" on its own
 * needs the amount within 30 characters (it collides with words like "Available Items").
 */
export function extractAfterLabel(text: string, labels: string[], windowSize = 80): number | null {
  const lower = text.toLowerCase();
  for (const label of labels) {
    const idx = lower.indexOf(label.toLowerCase());
    if (idx === -1) continue;
    const cents = extractMoneyCents(text.slice(idx + label.length, idx + label.length + windowSize));
    if (cents !== null) return cents;
  }
  return null;
}

export function parseOriginBalance(text: string): { balanceDueCents: number | null; creditLimitCents: number | null; availableCreditCents: number | null } {
  return {
    balanceDueCents: extractAfterLabel(text, ['Outstanding Balance', 'Balance Due', 'Current Balance', 'Account Balance']),
    creditLimitCents: extractAfterLabel(text, ['Credit Limit']),
    availableCreditCents: extractAfterLabel(text, ['Available Credit', 'Credit Available']) ?? extractAfterLabel(text, ['Available'], 30),
  };
}

/** "Credit Memo#70325" → "70325". */
export function cleanMemoNumber(raw: string): string {
  const t = raw.trim();
  const hash = t.lastIndexOf('#');
  return (hash >= 0 ? t.slice(hash + 1) : t).replace(/[^A-Za-z0-9-]/g, '');
}
