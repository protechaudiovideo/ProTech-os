// Purchasing prepares a proposal for the 16th. Only the separate Account Balances workflow can submit a payment.
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { paymentRuns, type PaymentRun } from '@shared/schema';
import { PAYABLE_SITES, type SiteId } from '@shared/balances/types';
import { currentPaymentCycle } from '@shared/balances/approved';
import { buildRunLines } from '@shared/balances/plan';
import { CONFIRM_OVER_CENTS, payThroughDate } from '@shared/balances/sop';
import { buildView } from '../balances/store';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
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

export { buildRunLines };

/** Allow an explicit catch-up for the most recent 16th without extending the invoice cutoff by a month. */
export function currentRunDate(today = todayLocal()): string {
  return currentPaymentCycle(Date.parse(today + 'T12:00:00Z'));
}

export async function proposePaymentRun(
  db: Db,
  actor: Actor,
  today = todayLocal(),
  runDate = nextRunDate(today),
  skipSites: readonly SiteId[] = [],
): Promise<PaymentRun> {
  if (runDate !== nextRunDate(today) && runDate !== currentRunDate(today)) {
    throw badRequest('Choose the most recent or next 16th.');
  }
  if (skipSites.some((id) => !PAYABLE_SITES.includes(id)) || PAYABLE_SITES.every((id) => skipSites.includes(id))) {
    throw badRequest('Include at least one of Snap AV and Origin Acoustics.');
  }
  const throughDate = payThroughDate(new Date(`${runDate}T12:00:00`));
  const { row, created } = await db.transaction(async (tx) => {
    // Serialize proposal replacement with the matching inbox item, including manual requests during a cron retry.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('purchasing:payment-run'))`);
    if (actor.kind === 'system') {
      const [existing] = await tx.select().from(paymentRuns).where(and(
        eq(paymentRuns.runDate, runDate),
        or(eq(paymentRuns.createdByName, actor.name), sql`${paymentRuns.createdAt} >= (${runDate}::date::timestamp at time zone 'America/New_York')`),
      )).orderBy(desc(paymentRuns.createdAt)).limit(1);
      if (existing) return { row: existing, created: false };
    }
    const { sites } = await buildView(tx, { manage: false });
    const built = buildRunLines(sites, throughDate, CONFIRM_OVER_CENTS, skipSites);
    await tx.update(paymentRuns).set({ status: 'superseded' }).where(eq(paymentRuns.status, 'proposed'));
    const [proposal] = await tx.insert(paymentRuns).values({ runDate, throughDate, ...built, createdByName: actor.name }).returning();
    await postPaymentRunItem(tx, proposal!);
    return { row: proposal!, created: true };
  });

  if (created) {
    const caution = row.overStop ? 'The full run exceeds $25,000 and is on hold. ' : row.warnings.length ? 'Check the vendor warnings first. ' : '';
    await notify(db, {
      userIds: await purchasingRecipients(db), module: 'purchasing', kind: 'payment_run',
      title: `Review the vendor payment proposal for ${runDate}`,
      body: caution + 'Approval records your decision. Complete each payment separately in Account Balances.',
      url: '/purchasing/payment-run', dedupeKey: `purchasing:payment-run:${row.id}`,
    });
  }
  return row;
}

export async function decidePaymentRun(db: Db, id: string, decision: 'approve' | 'decline', actor: Actor): Promise<PaymentRun> {
  const [run] = await db.select().from(paymentRuns).where(eq(paymentRuns.id, id));
  if (!run) throw notFound('That payment run does not exist.');
  if (run.status !== 'proposed') throw conflict('This payment run was already decided or replaced.');
  if (decision === 'approve' && run.overStop) throw conflict('The entire run exceeds $25,000. Review it manually.');
  const [row] = await db.update(paymentRuns).set({ status: decision === 'approve' ? 'approved' : 'declined', decidedByName: actor.name, decidedAt: new Date() })
    .where(and(eq(paymentRuns.id, id), eq(paymentRuns.status, 'proposed'))).returning();
  if (!row) throw conflict('This payment run was already decided or replaced.');
  return row;
}

export async function latestRuns(db: Db) {
  return db.select().from(paymentRuns).where(inArray(paymentRuns.status, ['proposed', 'approved', 'declined'])).orderBy(desc(paymentRuns.createdAt), desc(paymentRuns.id)).limit(12);
}
