// The accounting sync run (ACC-010..ACC-014, ACC-030..ACC-036, ACC-060..ACC-062): sends what is queued to QuickBooks
// when writing is allowed (connected + "Send to QuickBooks" on + OUTBOUND_ENABLED=true), then reads back payments and
// voids entered in QuickBooks (inbound.ts).
//
// Failures: a network problem, a QuickBooks 5xx or a busy record is retried with the same Intuit requestid, so it is
// applied once; a refusal (QuickBooks said no) gets a new requestid for the next try. Retries back off (5 min, 10,
// 20 … up to 12 h) and stop after 8 tries until Ben presses Retry. A 429 ends the run (the rest goes next run). A
// token problem ends the run, keeps every record waiting and tells Ben once.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { accountingRecords, type AccountingRecord } from '@shared/schema';
import type { Db } from '../db';
import type { IssuedInvoice, RecordedPayment } from '../money/events';
import { QboAuthError, qboStatus } from '../money/qbo';
import { adminIds } from '../lifecycle/approvals';
import { localDate } from '../lifecycle/store';
import { notify } from '../platform/notifications';
import { qboClient, qstr, QboError } from './client';
import { customerRefFor, processCustomer, processJob, setStepRunner, type SyncCtx } from './customers';
import { pullInbound } from './inbound';
import { dollars, planLines } from './lines';
import { depositAccount, ensureItem, feesAccount, refundAccount } from './mapping';
import { queueFee } from './queue';
import { getAccountingSettings, saveAccountingSettings, sendBlocker } from './settings';
import { getLink, loadRecord, MARKER, recordByKey, saveLink, updateLink, updateRecord, usd } from './store';

type Json = Record<string, unknown>;
export const MAX_ATTEMPTS = 8;
export const backoffMs = (attempts: number) => Math.min(5 * 60_000 * 2 ** Math.max(0, attempts - 1), 12 * 3600_000);

const txnDate = (iso: string | null | undefined) => (iso ? (iso.length === 10 ? iso : localDate(new Date(iso))) : localDate());

// ---------- Steps ----------

type Step = (ctx: SyncCtx, rec: AccountingRecord) => Promise<AccountingRecord>;

const sent = (db: Db, rec: AccountingRecord, qboType: string, qboId: string, detail: string | null = null) =>
  updateRecord(db, rec.id, { status: 'sent', qboType, qboId, sentAt: new Date(), waitingFor: null, lastError: null, nextAttemptAt: null, detail });
const waiting = (db: Db, rec: AccountingRecord, why: string) => updateRecord(db, rec.id, { status: 'waiting', waitingFor: why });

async function settings(ctx: SyncCtx) {
  return (await getAccountingSettings(ctx.db)).config;
}

async function buildInvoiceBody(ctx: SyncCtx, rec: AccountingRecord, e: IssuedInvoice) {
  const cfg = await settings(ctx);
  const who = await customerRefFor(ctx, { customerId: e.customerId, jobId: e.jobId }, cfg.jobsAsSubCustomers);
  if ('wait' in who) return { wait: who.wait } as const;
  const plan = await planLines(ctx.db, e, cfg.lineMode);
  const lines: Json[] = [];
  const items: string[] = [];
  for (const l of plan.lines) {
    const item = await ensureItem(ctx, l.item, rec.requestId);
    items.push(item.value);
    lines.push({
      DetailType: 'SalesItemLineDetail', Amount: dollars(l.amountCents), Description: l.description,
      SalesItemLineDetail: { ItemRef: item, Qty: 1, UnitPrice: dollars(l.amountCents), TaxCodeRef: { value: 'NON' } },
    });
  }
  const body: Json = {
    DocNumber: e.number.slice(0, 21), TxnDate: txnDate(e.issuedAt), ...(e.dueDate ? { DueDate: e.dueDate } : {}),
    CustomerRef: who.ref, Line: lines, CustomerMemo: { value: plan.memo }, PrivateNote: `${MARKER} invoice ${e.invoiceId}`,
    EmailStatus: 'NotSet', PrintStatus: 'NotSet',
  };
  return { body, customerRef: who.ref, items } as const;
}

const processInvoice: Step = async (ctx, rec) => {
  const e = rec.payload as unknown as IssuedInvoice;
  const link = await getLink(ctx.db, 'invoice', e.invoiceId);
  if (link) return sent(ctx.db, rec, 'Invoice', link.qboId);
  if (e.amountCents <= 0) return updateRecord(ctx.db, rec.id, { status: 'skipped', detail: 'Nothing to invoice (zero amount).' });
  const b = await buildInvoiceBody(ctx, rec, e);
  if ('wait' in b) return waiting(ctx.db, rec, b.wait!);
  // If an earlier try reached QuickBooks but its answer was lost, or the invoice was made there by hand, adopt it.
  const same = await ctx.client.query<Json>('Invoice', `DocNumber = ${qstr(String(b.body.DocNumber))}`);
  if (same.length) {
    const mine = same.find((i) => (i.CustomerRef as { value?: string } | undefined)?.value === b.customerRef.value && Math.round(Number(i.TotalAmt ?? 0) * 100) === e.amountCents);
    if (!mine) throw new QboError('fault', `QuickBooks already has invoice ${e.number} for another customer or amount. Check it in QuickBooks (rename or void one), then press Retry.`, '6140');
    const ours = String(mine.PrivateNote ?? '').includes(MARKER);
    await saveLink(ctx.db, { localType: 'invoice', localId: e.invoiceId, qboType: 'Invoice', qboId: String(mine.Id), syncToken: String(mine.SyncToken ?? ''), origin: ours ? 'protech' : 'matched', data: { customerRef: b.customerRef, items: b.items, amountCents: e.amountCents } });
    return sent(ctx.db, rec, 'Invoice', String(mine.Id), ours ? null : `Linked to invoice ${e.number} that was already in QuickBooks.`);
  }
  const inv = await ctx.client.write<Json>('Invoice', b.body, rec.requestId);
  await saveLink(ctx.db, { localType: 'invoice', localId: e.invoiceId, qboType: 'Invoice', qboId: String(inv.Id), syncToken: String(inv.SyncToken ?? ''), data: { customerRef: b.customerRef, items: b.items, amountCents: e.amountCents } });
  return sent(ctx.db, rec, 'Invoice', String(inv.Id), 'Created in QuickBooks.');
};

const processInvoiceUpdate: Step = async (ctx, rec) => {
  const e = rec.payload as unknown as IssuedInvoice;
  const link = await getLink(ctx.db, 'invoice', e.invoiceId);
  if (!link) return waiting(ctx.db, rec, `Waiting for invoice ${e.number} to reach QuickBooks.`);
  if (link.state === 'voided') return updateRecord(ctx.db, rec.id, { status: 'skipped', detail: 'The invoice is voided in QuickBooks.' });
  const b = await buildInvoiceBody(ctx, rec, e);
  if ('wait' in b) return waiting(ctx.db, rec, b.wait!);
  const cur = await ctx.client.get<Json>('Invoice', link.qboId);
  const { PrivateNote: _note, EmailStatus: _e, PrintStatus: _p, ...changes } = b.body;
  const inv = await ctx.client.write<Json>('Invoice', { ...changes, Id: link.qboId, SyncToken: String(cur.SyncToken ?? link.syncToken ?? '0'), sparse: true }, rec.requestId);
  await updateLink(ctx.db, link.id, { syncToken: String(inv.SyncToken ?? ''), data: { ...(link.data ?? {}), customerRef: b.customerRef, items: b.items, amountCents: e.amountCents } });
  return sent(ctx.db, rec, 'Invoice', link.qboId, `Updated in QuickBooks: ${usd(e.amountCents)}${e.dueDate ? `, due ${e.dueDate}` : ''}.`);
};

const processInvoiceVoid: Step = async (ctx, rec) => {
  const invoiceId = String((rec.payload as { invoiceId: string }).invoiceId);
  const link = await getLink(ctx.db, 'invoice', invoiceId);
  if (!link) return waiting(ctx.db, rec, 'Waiting for the invoice to reach QuickBooks.');
  if (link.state === 'voided') return sent(ctx.db, rec, 'Invoice', link.qboId, 'Already voided in QuickBooks.');
  const cur = await ctx.client.get<Json>('Invoice', link.qboId);
  const inv = await ctx.client.write<Json>('Invoice', { Id: link.qboId, SyncToken: String(cur.SyncToken ?? '0') }, rec.requestId, 'void');
  await updateLink(ctx.db, link.id, { state: 'voided', syncToken: String(inv.SyncToken ?? '') });
  return sent(ctx.db, rec, 'Invoice', link.qboId, 'Voided in QuickBooks.');
};

const processPayment: Step = async (ctx, rec) => {
  const e = rec.payload as unknown as RecordedPayment;
  const cfg = await settings(ctx);
  const existing = await getLink(ctx.db, 'payment', e.paymentId);
  if (existing) return sent(ctx.db, rec, 'Payment', existing.qboId);
  if (e.amountCents <= 0) return updateRecord(ctx.db, rec.id, { status: 'skipped', detail: 'Nothing to record (zero amount).' });
  let inv: Awaited<ReturnType<typeof getLink>> = null;
  if (e.invoiceId) {
    inv = await getLink(ctx.db, 'invoice', e.invoiceId);
    if (!inv) {
      const invRec = await recordByKey(ctx.db, `invoice:${e.invoiceId}`);
      const number = (invRec?.payload as { number?: string } | undefined)?.number;
      return waiting(ctx.db, rec, invRec ? `Waiting for invoice ${number ?? ''} to reach QuickBooks first.`.replace('  ', ' ') : 'Waiting for its invoice to reach QuickBooks first (if it was issued before the sync, send it with Backfill).');
    }
  }
  let customerRef = inv && inv.state !== 'voided' ? (inv.data?.customerRef as { value: string } | undefined) : undefined;
  if (!customerRef) {
    const who = await customerRefFor(ctx, { customerId: e.customerId, jobId: e.jobId }, cfg.jobsAsSubCustomers);
    if ('wait' in who) return waiting(ctx.db, rec, who.wait);
    customerRef = who.ref;
  }
  const deposit = await depositAccount(ctx);
  const body: Json = {
    CustomerRef: customerRef, TotalAmt: dollars(e.amountCents), TxnDate: txnDate(e.receivedAt), DepositToAccountRef: { value: deposit.Id },
    ...(e.providerRef ? { PaymentRefNum: e.providerRef.slice(-21) } : {}),
    PrivateNote: `${MARKER} payment ${e.paymentId} (${e.provider}${e.method ? `, ${e.method}` : ''})`,
    Line: inv && inv.state !== 'voided' ? [{ Amount: dollars(e.amountCents), LinkedTxn: [{ TxnId: inv.qboId, TxnType: 'Invoice' }] }] : [],
  };
  const pay = await ctx.client.write<Json>('Payment', body, rec.requestId);
  await saveLink(ctx.db, { localType: 'payment', localId: e.paymentId, qboType: 'Payment', qboId: String(pay.Id), syncToken: String(pay.SyncToken ?? ''), data: { customerRef, depositAccountId: deposit.Id, invoiceQboId: inv?.qboId ?? null, items: inv?.data?.items ?? [] } });
  const out = await sent(ctx.db, rec, 'Payment', String(pay.Id), inv && inv.state !== 'voided' ? 'Recorded in QuickBooks and applied to its invoice.' : 'Recorded in QuickBooks (not applied to an invoice).');
  if (cfg.feesEnabled && (e.feeCents ?? 0) > 0) {
    const fee = await queueFee(ctx.db, e, rec.summary);
    if (fee && fee.status === 'waiting') await runStep(ctx, fee, processFee);
  }
  return out;
};

const processPaymentVoid: Step = async (ctx, rec) => {
  const e = rec.payload as unknown as RecordedPayment;
  const link = await getLink(ctx.db, 'payment', e.paymentId);
  if (!link) return updateRecord(ctx.db, rec.id, { status: 'skipped', detail: 'The payment never reached QuickBooks.' });
  if (link.state === 'voided') return sent(ctx.db, rec, 'Payment', link.qboId, 'Already voided.');
  const cur = await ctx.client.get<Json>('Payment', link.qboId);
  const pay = await ctx.client.write<Json>('Payment', { Id: link.qboId, SyncToken: String(cur.SyncToken ?? '0'), sparse: true }, rec.requestId, 'update', 'void');
  await updateLink(ctx.db, link.id, { state: 'voided', syncToken: String(pay.SyncToken ?? '') });
  return sent(ctx.db, rec, 'Payment', link.qboId, 'Voided in QuickBooks (the payment failed).');
};

const processFee: Step = async (ctx, rec) => {
  const e = rec.payload as unknown as RecordedPayment;
  const cfg = await settings(ctx);
  if (!cfg.feesEnabled) return updateRecord(ctx.db, rec.id, { status: 'skipped', detail: 'Recording Stripe fees is off.' });
  const done = await getLink(ctx.db, 'fee', e.paymentId);
  if (done) return sent(ctx.db, rec, done.qboType, done.qboId);
  const pay = await getLink(ctx.db, 'payment', e.paymentId);
  if (!pay) return waiting(ctx.db, rec, 'Waiting for the payment to reach QuickBooks.');
  const fees = await feesAccount(ctx, rec.requestId);
  const deposit = await depositAccount(ctx);
  const amount = dollars(rec.amountCents ?? e.feeCents ?? 0);
  const note = `${MARKER} Stripe fee on payment ${e.paymentId}${e.providerRef ? ` (${e.providerRef})` : ''}`;
  const description = `Stripe processing fee · ${rec.summary.replace(/^Stripe fee \$[\d,.]+ · /, '')}`.slice(0, 4000);
  let qboType: 'Purchase' | 'JournalEntry';
  let made: Json;
  if (deposit.AccountType === 'Bank' || deposit.AccountType === 'Credit Card') {
    // A bank or clearing account: an Expense paid from it.
    qboType = 'Purchase';
    made = await ctx.client.write<Json>('Purchase', {
      PaymentType: deposit.AccountType === 'Credit Card' ? 'CreditCard' : 'Cash', AccountRef: { value: deposit.Id }, TxnDate: txnDate(e.receivedAt), PrivateNote: note,
      Line: [{ DetailType: 'AccountBasedExpenseLineDetail', Amount: amount, Description: description, AccountBasedExpenseLineDetail: { AccountRef: { value: fees.Id } } }],
    }, rec.requestId);
  } else {
    // Undeposited Funds (or another asset account) cannot pay an Expense: a journal entry moves the fee out of it,
    // so what is left there matches Stripe's payout.
    qboType = 'JournalEntry';
    made = await ctx.client.write<Json>('JournalEntry', {
      TxnDate: txnDate(e.receivedAt), PrivateNote: note,
      Line: [
        { DetailType: 'JournalEntryLineDetail', Amount: amount, Description: description, JournalEntryLineDetail: { PostingType: 'Debit', AccountRef: { value: fees.Id } } },
        { DetailType: 'JournalEntryLineDetail', Amount: amount, Description: description, JournalEntryLineDetail: { PostingType: 'Credit', AccountRef: { value: deposit.Id } } },
      ],
    }, rec.requestId);
  }
  await saveLink(ctx.db, { localType: 'fee', localId: e.paymentId, qboType, qboId: String(made.Id), syncToken: String(made.SyncToken ?? '') });
  return sent(ctx.db, rec, qboType, String(made.Id), `Recorded as an expense on ${fees.Name}.`);
};

const processRefund: Step = async (ctx, rec) => {
  const e = rec.payload as unknown as RecordedPayment & { refundCents: number; refundedTotalCents: number };
  const localId = `${e.paymentId}:${e.refundedTotalCents}`;
  const done = await getLink(ctx.db, 'refund', localId);
  if (done) return sent(ctx.db, rec, done.qboType, done.qboId);
  const pay = await getLink(ctx.db, 'payment', e.paymentId);
  if (!pay) return waiting(ctx.db, rec, 'Waiting for the payment to reach QuickBooks.');
  const itemId = ((pay.data?.items as string[] | undefined) ?? [])[0];
  const item = itemId ? { value: itemId } : await ensureItem(ctx, 'project', rec.requestId);
  const from = await refundAccount(ctx);
  const amount = dollars(e.refundCents);
  const made = await ctx.client.write<Json>('RefundReceipt', {
    CustomerRef: pay.data?.customerRef, TxnDate: localDate(), DepositToAccountRef: { value: from.Id },
    ...(e.providerRef ? { PaymentRefNum: e.providerRef.slice(-21) } : {}),
    PrivateNote: `${MARKER} refund on payment ${e.paymentId}`,
    Line: [{ DetailType: 'SalesItemLineDetail', Amount: amount, Description: `Refund · ${rec.summary}`.slice(0, 4000), SalesItemLineDetail: { ItemRef: item, Qty: 1, UnitPrice: amount, TaxCodeRef: { value: 'NON' } } }],
  }, rec.requestId);
  await saveLink(ctx.db, { localType: 'refund', localId, qboType: 'RefundReceipt', qboId: String(made.Id), syncToken: String(made.SyncToken ?? '') });
  return sent(ctx.db, rec, 'RefundReceipt', String(made.Id), `Refund receipt for ${usd(e.refundCents)}, paid from ${from.Name}.`);
};

const STEPS: Partial<Record<string, Step>> = {
  customer: processCustomer, job: processJob, invoice: processInvoice, invoice_update: processInvoiceUpdate, invoice_void: processInvoiceVoid,
  payment: processPayment, payment_void: processPaymentVoid, fee: processFee, refund: processRefund,
};

/** Runs one step with the error handling and backoff above. Auth and rate-limit problems stop the run. */
export async function runStep(ctx: SyncCtx, rec: AccountingRecord, step: Step): Promise<AccountingRecord> {
  try {
    return await step(ctx, rec);
  } catch (err) {
    if (err instanceof QboAuthError) throw err;
    if (err instanceof QboError && err.kind === 'rate') throw err;
    const attempts = rec.attempts + 1;
    const transient = err instanceof QboError && (err.kind === 'transient' || err.kind === 'stale');
    const message = err instanceof QboError ? err.message : `Something went wrong in ProTech OS: ${(err as Error).message}`.slice(0, 500);
    const gaveUp = attempts >= MAX_ATTEMPTS;
    if (!(err instanceof QboError)) console.error('accounting step failed', rec.kind, err);
    return updateRecord(ctx.db, rec.id, {
      status: 'failed', attempts, lastError: gaveUp ? `${message} Stopped retrying after ${attempts} tries: press Retry.` : message, lastErrorAt: new Date(),
      nextAttemptAt: gaveUp ? null : new Date(ctx.now.getTime() + backoffMs(attempts)),
      // After a refusal the next try is a new request; after a network problem it is the same one (applied once).
      requestId: transient ? rec.requestId : randomUUID(),
    });
  }
}
setStepRunner(runStep);

// ---------- The run ----------

/** Records Ben should know about a token problem, once per problem. */
async function tokenProblem(db: Db, err: QboAuthError) {
  const s = await getAccountingSettings(db);
  const qbo = await qboStatus(db);
  const stillOpen = s.tokenAlertAt && !(qbo.connectedAt && qbo.connectedAt > s.tokenAlertAt);
  if (stillOpen) return;
  const at = new Date();
  await saveAccountingSettings(db, { tokenAlertAt: at, tokenAlertDetail: err.message });
  await notify(db, {
    userIds: await adminIds(db), module: 'crm', kind: 'accounting_token',
    title: 'QuickBooks needs to be connected again',
    body: `${err.message} Nothing is lost: invoices and payments wait in ProTech OS and are sent once QuickBooks is connected.`,
    url: '/accounting', dedupeKey: `accounting-token:${at.getTime()}`,
  });
}

export interface RunResult { status: 'off' | 'ok' | 'error'; sent: number; failed: number; waiting: number; inbound: number; detail: string }

export async function runAccountingSync(db: Db, opts: { now?: Date; recordIds?: string[]; inbound?: boolean } = {}): Promise<RunResult> {
  const now = opts.now ?? new Date();
  const result: RunResult = { status: 'ok', sent: 0, failed: 0, waiting: 0, inbound: 0, detail: '' };
  const qbo = await qboStatus(db);
  if (qbo.state !== 'connected') return { ...result, status: 'off', detail: qbo.label };
  const s = await getAccountingSettings(db);
  let client;
  try {
    client = await qboClient(db);
  } catch (err) {
    if (err instanceof QboAuthError) {
      await tokenProblem(db, err);
      await saveAccountingSettings(db, { lastRunAt: now, lastRunDetail: err.message });
      return { ...result, status: 'error', detail: err.message };
    }
    throw err;
  }
  if (!client) return { ...result, status: 'off', detail: 'QuickBooks is not connected.' };
  const ctx: SyncCtx = { db, client, now, cache: {} };
  const blocker = sendBlocker(s, true);
  try {
    if (!blocker) {
      const due = await db.select().from(accountingRecords).where(and(
        eq(accountingRecords.direction, 'out'), inArray(accountingRecords.status, ['waiting', 'failed']),
        opts.recordIds?.length ? inArray(accountingRecords.id, opts.recordIds) : or(isNull(accountingRecords.nextAttemptAt), lte(accountingRecords.nextAttemptAt, now)),
      )).orderBy(asc(accountingRecords.createdAt)).limit(200);
      // A second pass picks up what waited on something sent later in the same run (a payment queued before its invoice).
      let pass = due.filter((r) => STEPS[r.kind] && !(r.status === 'failed' && r.attempts >= MAX_ATTEMPTS && !opts.recordIds?.includes(r.id)));
      let stillWaiting = 0;
      for (let round = 0; round < 2 && pass.length; round++) {
        const again: AccountingRecord[] = [];
        let sentThisRound = 0;
        for (const r of pass) {
          const fresh = await loadRecord(db, r.id); // a dependency may have sent it already
          if (!fresh || !['waiting', 'failed'].includes(fresh.status)) continue;
          const out = await runStep(ctx, fresh, STEPS[r.kind]!);
          if (out.status === 'sent') { result.sent++; sentThisRound++; }
          else if (out.status === 'failed') result.failed++;
          else if (out.status === 'waiting') again.push(out);
        }
        stillWaiting = again.length;
        pass = sentThisRound ? again : [];
      }
      result.waiting += stillWaiting;
      result.waiting += (await db.select({ id: accountingRecords.id }).from(accountingRecords).where(eq(accountingRecords.status, 'review'))).length;
    }
    if (opts.inbound !== false) result.inbound = await pullInbound(ctx, s.inboundCursor);
    if (s.tokenAlertAt) await saveAccountingSettings(db, { tokenAlertAt: null, tokenAlertDetail: null });
  } catch (err) {
    if (err instanceof QboAuthError) {
      await tokenProblem(db, err);
      result.status = 'error';
      result.detail = err.message;
    } else if (err instanceof QboError && err.kind === 'rate') {
      result.detail = err.message;
    } else throw err;
  }
  result.detail ||= `${blocker ? `Not sending: ${blocker} ` : ''}${result.sent} sent, ${result.failed} failed, ${result.waiting} waiting; ${result.inbound} from QuickBooks.`;
  await saveAccountingSettings(db, { lastRunAt: now, lastRunDetail: result.detail });
  return result;
}
