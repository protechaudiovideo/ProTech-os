// One append-only row per source message in the existing balances.state table.
// No PDF, email body or sender is persisted. The summary is a replaceable read model.
import { and, eq, like, sql } from 'drizzle-orm';
import { balanceRuns, balanceSites, balanceState } from '@shared/schema';
import type { PartnerLedgerView } from '@shared/balances/types';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { localDay } from './config';
import { ReaderError } from './errors';
import { parsePartnerMail, reconcilePartnerLedger, type PartnerEntry, type PortalRecord } from './partner-ledger';
import { readPartnerMail, type PartnerMail } from './partner-mail';
import { matchOrders, parseOrders, type OrderEvidence } from './partner-orders';
import type { RunOptions, RunOutcome } from './runner';
import { runView } from './store';

const PREFIX = 'partner:mail:';
const META = 'partner:sync';
type Document = { id: string; entries: PartnerEntry[]; orders: OrderEvidence[] };
type Snapshot = PartnerLedgerView & { attemptedDay?: string; retryAt?: string; failures?: number };
const blank: Snapshot = {
  lastSyncAt: null, latestDocumentDate: null, statementDate: null, lastPaymentDate: null,
  syncError: null, warnings: [], invoiceCount: 0, paymentCount: 0, orders: [],
};

export async function partnerSnapshot(db: Db): Promise<Snapshot> {
  const [row] = await db.select().from(balanceState).where(eq(balanceState.key, META));
  return (row?.value as Snapshot | undefined) ?? blank;
}

function document(mail: PartnerMail): Document {
  const orders = parseOrders(mail);
  const entries = parsePartnerMail(mail);
  if (!orders.length && !entries.length) {
    const reason = mail.subject === 'Unverified sender'
      ? 'A message could not be authenticated and was excluded.'
      : 'A Partner Store email needs review. Check Gmail for missing orders or payments.';
    entries.push({ messageId: mail.id, kind: 'review', date: localDay(new Date(mail.date)), key: 'review:' + mail.id, cents: 0, reason });
  }
  return { id: mail.id, orders, entries };
}

// A missing receipt after the 16th is a reason to check the estimate, never a cash movement.
export function paymentWarning(today: string, view: PartnerLedgerView) {
  if (!view.statementDate) return;
  const cycle = today.slice(0, 7) + '-16';
  if (today >= cycle && (!view.portalCheck || view.portalCheck.date < cycle) && view.statementDate < cycle && (!view.lastPaymentDate || view.lastPaymentDate < cycle)) {
    view.warnings.push('No confirmed payment for the 16th. If autopay went through, this estimate may be too high.');
  }
}

export async function partnerDue(db: Db, now: Date) {
  const snapshot = await partnerSnapshot(db);
  if (snapshot.attemptedDay === localDay(now)) return retryDue(snapshot, now);
  return !snapshot.attemptedDay || now.getUTCHours() >= 12;
}

function retryDue(snapshot: Snapshot, now: Date) {
  return !!snapshot.retryAt && Date.parse(snapshot.retryAt) <= now.getTime();
}

/** Called only under the same exclusive lease as Run now. A ledger refresh has no network path. */
export async function runPartnerLedger(db: Db, opts: RunOptions, owner: string): Promise<RunOutcome> {
  const start = new Date();
  const sync = opts.trigger === 'schedule' || opts.syncMail === true;
  const step = opts.portalCheck ? 'Partner Store portal reconciliation' : sync ? 'Partner Store Gmail scan' : 'Partner Store ledger refresh';
  const prior = await partnerSnapshot(db);
  if (opts.trigger === 'schedule' && prior.attemptedDay === localDay(start) && !retryDue(prior, start)) {
    return { status: 'skipped', detail: 'Gmail already scanned today.', run: null };
  }
  const rows = await db.select({ value: balanceState.value }).from(balanceState).where(like(balanceState.key, PREFIX + '%'));
  const docs = rows.map(r => r.value as Document);
  let fresh: Document[] = [];
  let syncError = prior.syncError;
  let reason: 'not_configured' | 'site_unavailable' | 'ok' = 'ok';
  if (sync) {
    try {
      const mail = await readPartnerMail(db, new Set(docs.map(d => d.id)), AbortSignal.timeout(225_000));
      fresh = mail.map(document);
      syncError = null;
    } catch (err) {
      reason = err instanceof ReaderError && err.reason === 'not_configured' ? 'not_configured' : 'site_unavailable';
      syncError = reason === 'not_configured' ? 'Connect the company Gmail account in Package Track.'
        : 'Gmail could not be scanned. Previously imported records were kept.';
    }
  }
  const records = docs.concat(fresh);
  const entries = records.flatMap(d => d.entries);
  const orders = matchOrders(records.flatMap(d => d.orders), entries);
  const anchor = entries.filter(e => e.kind === 'statement').sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  const key = 'partner:portal:' + anchor?.date;
  const [saved] = anchor ? await db.select().from(balanceState).where(eq(balanceState.key, key)) : [];
  let check = saved?.value as PortalRecord | undefined;
  if (opts.portalCheck) {
    const request = opts.portalCheck;
    const today = localDay(start);
    const cycle = today.slice(0, 7) + '-16';
    const before = reconcilePartnerLedger(entries);
    const due = before.data.invoices.filter(i => i.dueDate && i.dueDate <= cycle);
    const ids = new Set(request.invoiceNumbers);
    const total = due.reduce((n, row) => n + (row.balanceCents ?? 0), 0);
    if (check || !opts.userId || !anchor?.account || !prior.lastSyncAt || syncError ||
        request.statementDate !== before.statementDate || request.cycle !== cycle || cycle > today ||
        before.statementDate >= cycle || before.data.balanceDueCents === null ||
        ids.size !== request.invoiceNumbers.length || due.length !== ids.size ||
        due.some(i => !ids.has(i.invoiceNumber)) || total !== request.settledCents ||
        before.data.balanceDueCents - total !== request.netCents) {
      throw conflict('The ledger no longer matches this comparison. Refresh and verify the outstanding invoices.');
    }
    check = { ...request, account: anchor.account, date: today, userId: opts.userId,
      priorPayments: entries.filter(e => e.kind === 'payment').map(e => e.key) };
  }
  const { data, ...summary } = reconcilePartnerLedger(entries, check);
  if (opts.portalCheck && (!summary.portalCheck || data.balanceDueCents !== opts.portalCheck.netCents)) {
    throw conflict('Could not reconcile this set of invoices.');
  }
  const now = new Date();
  const lastSyncAt = sync && !syncError ? now.toISOString() : prior.lastSyncAt;
  const latestDocumentDate = entries.filter(e => e.kind !== 'review').map(e => e.date).sort().at(-1) ?? null;
  // Retry transient failures on at most two later cron ticks. Offline refreshes
  // must neither cancel a pending retry nor schedule another Gmail read.
  const failures = reason === 'site_unavailable' ?
    (prior.attemptedDay === localDay(start) ? prior.failures ?? 0 : 0) + 1 : 0;
  const retryAt = failures > 0 && failures <= 2 ? new Date(now.getTime() + 10 * 60_000).toISOString() : undefined;
  const snapshot: Snapshot = {
    failures: sync ? failures : prior.failures,
    retryAt: sync ? retryAt : prior.retryAt,
    ...summary, orders, latestDocumentDate, lastSyncAt, syncError,
    attemptedDay: sync ? localDay(start) : prior.attemptedDay,
  };
  paymentWarning(localDay(now), snapshot);
  if (!lastSyncAt && !sync) {
    reason = 'not_configured';
    snapshot.warnings = ['Run Sync Gmail to import Partner Store documents first.'];
  }
  const status = reason === 'ok' ? 'ok' : 'error';
  const detail = status === 'error' ? syncError ?? 'No Gmail scan has completed yet.' :
    opts.portalCheck ? 'Portal reconciliation saved. No payment was submitted.' :
    sync ? 'Gmail synced. ' + fresh.length + ' new emails, ' + orders.length + ' distinct orders.' : 'Balance refreshed from the saved ledger.';
  const done = await db.transaction(async tx => {
    const [owned] = await tx.update(balanceSites).set({
      data: lastSyncAt ? data : null, fetchedAt: lastSyncAt ? new Date(lastSyncAt) : null,
      lastStatus: syncError ? 'error' : status, lastReason: syncError && !sync ? 'site_unavailable' : reason,
      lastMessage: syncError ?? (status === 'error' ? detail : null), lastAttemptAt: start,
      ...(opts.trigger === 'schedule' ? { lastScheduledAt: start } : {}),
      hold: null, holdCredentials: null, holdUntil: null, queuedAt: null, nextDueAt: null, retriesInSlot: 0,
      sessionSealed: null, sessionSavedAt: null, updatedAt: now,
    }).where(and(eq(balanceSites.id, 'snapone'), eq(balanceSites.lockedBy, owner), sql`${balanceSites.lockedUntil} > now()`))
      .returning({ id: balanceSites.id });
    if (!owned) throw new Error('Partner Store ledger lease expired.');
    if (opts.portalCheck) await tx.insert(balanceState).values({ key, value: check });
    if (fresh.length) await tx.insert(balanceState).values(fresh.map(d => ({ key: PREFIX + d.id, value: d })));
    await tx.insert(balanceState).values({ key: META, value: snapshot })
      .onConflictDoUpdate({ target: balanceState.key, set: { value: snapshot, updatedAt: now } });
    const [run] = await tx.insert(balanceRuns).values({
      siteId: 'snapone', trigger: opts.trigger, startedBy: opts.userId ?? null, outcome: status, reason,
      step, startedAt: start, finishedAt: now, message: detail, durationMs: now.getTime() - start.getTime(),
    }).returning();
    await tx.update(balanceSites).set({ lastRunId: run!.id }).where(eq(balanceSites.id, 'snapone'));
    return run!;
  });
  console.log('[balances] Partner Store', step, status, { newMessages: fresh.length, orders: orders.length,
    invoices: summary.invoiceCount, payments: summary.paymentCount, statement: !!summary.statementDate, warnings: summary.warnings.length });
  return { status, detail, run: runView(done) };
}
