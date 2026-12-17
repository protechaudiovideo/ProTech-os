// Shared pieces of the two payment drivers (A-BAL-12: the app had copies in each driver).
import type { SiteCreditMemo } from '@shared/balances/types';
import { parseMoneyToCents } from '@shared/balances/money';
import type { Portal } from '../browser';

export interface DriverInput {
  invoiceNumbers: string[];
  balances: ReadonlyMap<string, number>;
  creditMemos: SiteCreditMemo[];
  totalCents: number;
  expectedChargeCents?: number;
  walletRawValue: string;
  cardLabel: string;
  cvv: string;
  dryRun: boolean;
}

export interface DriverHooks {
  /** Called immediately before the final submit click. Throws if paying is not allowed (dry run, switches off);
   *  records that the submit happened, so an unclear outcome blocks re-paying (A-BAL-06). */
  beforeSubmit: () => Promise<void>;
}

export interface DriverResult {
  status: 'ok' | 'error' | 'already_paid';
  totalChargedCents: number | null;
  confirmationNumber: string | null;
  creditAppliedCents: number | null;
  cardCharged: boolean | null;
  error: string | null;
  /** The final submit was clicked. */
  submitted: boolean;
  /** Even a pre-submit warning may mean a prior payment is pending. */
  possibleDuplicate?: boolean;
}

/** Compare invoice identities as well as totals. Duplicate rows can hide an omitted invoice. */
export function sameInvoices(actual: string[], expected: string[]): boolean {
  return actual.length === expected.length && new Set(actual).size === expected.length && expected.every((n) => actual.includes(n));
}

/** A static zero can appear alongside Snap AV's live amount on the selection page only.
 *  Never guess between conflicting review totals or substitute an earlier page's value. */
export function paymentTotal(text: string, label: RegExp, allowStaticZero = false): number | null {
  const pattern = new RegExp(String.raw`\b(?:${label.source})\s*:?\s*(\$\s*(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?![\d.,])`, 'gi');
  const values = new Set<number>();
  for (const match of text.matchAll(pattern)) {
    const cents = parseMoneyToCents(match[1]);
    if (cents === null || !Number.isSafeInteger(cents)) return null;
    if (cents || !allowStaticZero) values.add(cents);
  }
  return values.size === 1 ? [...values][0]! : null;
}

export const SUCCESS_TEXT = /thank you|payment (was )?(received|complete|completed|successful|successfully|posted|processed)/i;
export const CONFIRMATION = /(?:confirmation|reference|order|receipt)\s*(?:number|#|:)\s*:?\s*([A-Z0-9-]{4,})/i;
export const ERROR_TEXT = /(invalid|declined|error|failed|unable|incorrect|denied)[^.]{0,200}\./i;

/** Never let the CVV reach a log or a stored message (BAL-042). */
export function redactCvv(text: string, cvv: string): string {
  if (!cvv) return text;
  const escaped = cvv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`\\b${escaped}\\b`, 'g'), '***');
}

/** CSS attribute-value escaping for ids that come from a request (A-BAL-24: Snap AV's driver didn't escape). */
export function cssEscape(s: string): string {
  return s.replace(/["\\]/g, (m) => `\\${m}`);
}

/** After the submit click: wait for a page change, success wording or an error, whichever comes first. */
export async function waitForOutcome(p: Portal, beforeUrl: string, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs * p.scale;
  while (Date.now() < deadline) {
    if (p.page.url() !== beforeUrl) break;
    const t = await p.text();
    if (SUCCESS_TEXT.test(t) || CONFIRMATION.test(t) || /(invalid|declined|error|failed|unable|incorrect|denied)/i.test(t)) break;
    await new Promise((r) => setTimeout(r, 400 * p.scale));
  }
  await p.settle(5_000);
}

/** What the page says after submit, as booleans only (A-BAL-17: no page text is logged). */
export async function readOutcome(p: Portal, beforeUrl: string) {
  const body = await p.text();
  return {
    urlChanged: p.page.url() !== beforeUrl,
    confirmation: CONFIRMATION.exec(body)?.[1] ?? null,
    successText: SUCCESS_TEXT.test(body),
    inlineError: ERROR_TEXT.exec(body)?.[0] ?? null,
    body,
  };
}
