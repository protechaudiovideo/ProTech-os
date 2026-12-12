// The vendor payment run proposal for the 16th (plan 5.4 step 10, D-33 SOP; PUR-110..PUR-114). Built from Account
// Balances' last good numbers: every open invoice due through the 15th of the following month, credits applied
// first, and a stop above $25,000 (anything past the stop is held for Ben). The proposal waits for Ben's yes.
// NOTHING IS PAID: approving only records the decision; paying stays in Account Balances (behind its own switches)
// or on the vendor's site. Admins only (business finances, D-39).
import { desc, eq, inArray } from 'drizzle-orm';
import { balanceSites, paymentRuns, type PaymentRun, type PaymentRunLine } from '@shared/schema';
import { SITE_NAMES, isSiteId, type SiteData } from '@shared/balances/types';
import { CONFIRM_OVER_CENTS, payThroughDate } from '@shared/balances/sop';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { notify } from '../platform/notifications';
import { postPaymentRunItem } from '../inbox/purchasing';
import { todayLocal } from './context';
import { purchasingRecipients, type Actor } from './orders';

/** The next run date: the 16th of this month, or of next month once the 16th has passed. */
export function nextRunDate(today = todayLocal()): string {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const month = d <= 16 ? m : m + 1;
  const date = new Date(Date.UTC(y, month - 1, 16));
  return date.toISOString().slice(0, 10);
}

export function buildRunLines(sites: Array<{ id: string; data: SiteData | null }>, throughDate: string, stopCents = CONFIRM_OVER_CENTS) {
  const credits: PaymentRunLine[] = [];
  const invoices: PaymentRunLine[] = [];
  for (const s of sites) {
    if (!s.data) continue;
    const vendor = isSiteId(s.id) ? SITE_NAMES[s.id] : s.id;
    for (const c of s.data.creditMemos ?? []) {
      if ((c.remainingCents ?? 0) > 0) credits.push({ siteId: s.id, vendor, kind: 'credit', reference: c.memoNumber, dueDate: null, amountCents: c.remainingCents!, held: false });
    }
    for (const i of s.data.invoices ?? []) {
      if (!i.dueDate || i.dueDate > throughDate || (i.balanceCents ?? 0) <= 0) continue;
      invoices.push({ siteId: s.id, vendor, kind: 'invoice', reference: i.invoiceNumber, dueDate: i.dueDate, amountCents: i.balanceCents!, held: false });
    }
  }
  invoices.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.vendor.localeCompare(b.vendor));
  const creditsCents = credits.reduce((t, c) => t + c.amountCents, 0);
  const invoicesCents = invoices.reduce((t, i) => t + i.amountCents, 0);
  // Credits first, then invoices oldest due first; past the stop line the rest is held for Ben.
  let running = -creditsCents;
  for (const i of invoices) {
    running += i.amountCents;
    if (running > stopCents) i.held = true;
  }
  const totalCents = Math.max(0, invoicesCents - creditsCents);
  return { lines: [...credits, ...invoices], creditsCents, invoicesCents, totalCents, overStop: totalCents > stopCents };
}

export async function proposePaymentRun(db: Db, actor: Actor, today = todayLocal()): Promise<PaymentRun> {
  const runDate = nextRunDate(today);
  const throughDate = payThroughDate(new Date(`${runDate}T12:00:00`));
  const sites = await db.select().from(balanceSites);
  const warnings: string[] = [];
  for (const s of sites) {
    const name = isSiteId(s.id) ? SITE_NAMES[s.id] : s.id;
    if (!s.data) warnings.push(`${name}: no numbers yet (run Account Balances first).`);
    else if (s.fetchedAt && Date.now() - s.fetchedAt.getTime() > 3 * 86_400_000) warnings.push(`${name}: numbers are from ${s.fetchedAt.toISOString().slice(0, 10)}; refresh Account Balances.`);
  }
  if (!sites.length) warnings.push('Account Balances has not read any vendor yet.');
  const built = buildRunLines(sites.map((s) => ({ id: s.id, data: (s.data as SiteData | null) ?? null })), throughDate);
  await db.update(paymentRuns).set({ status: 'superseded' }).where(eq(paymentRuns.status, 'proposed'));
  const [row] = await db.insert(paymentRuns).values({ runDate, throughDate, ...built, warnings, createdByName: actor.name }).returning();
  await notify(db, {
    userIds: await purchasingRecipients(db), module: 'purchasing', kind: 'payment_run',
    title: `Vendor payment run for ${runDate} is ready for your review`, body: built.overStop ? 'It is over the $25,000 stop: some invoices are held for you.' : 'Nothing is paid until you pay it.',
    url: '/purchasing/payment-run', dedupeKey: `purchasing:payment-run:${row!.id}`,
  });
  // The approvals inbox (plan 5.2, TOD-027): Ben approves the run there or on the Payment run screen.
  await postPaymentRunItem(db, row!);
  return row!;
}

export async function decidePaymentRun(db: Db, id: string, decision: 'approve' | 'decline', actor: Actor): Promise<PaymentRun> {
  const [run] = await db.select().from(paymentRuns).where(eq(paymentRuns.id, id));
  if (!run) throw notFound('That payment run does not exist.');
  if (run.status !== 'proposed') throw conflict('This payment run was already decided or replaced.');
  const [row] = await db.update(paymentRuns).set({ status: decision === 'approve' ? 'approved' : 'declined', decidedByName: actor.name, decidedAt: new Date() }).where(eq(paymentRuns.id, id)).returning();
  return row!;
}

export async function latestRuns(db: Db) {
  return db.select().from(paymentRuns).where(inArray(paymentRuns.status, ['proposed', 'approved', 'declined'])).orderBy(desc(paymentRuns.createdAt)).limit(12);
}
