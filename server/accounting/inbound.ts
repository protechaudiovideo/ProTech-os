// From QuickBooks back into ProTech OS (ACC-050..ACC-053). Each sync run reads what changed in QuickBooks since the
// last run (change data capture, Invoice and Payment) and:
//  - a payment entered in QuickBooks (e.g. a check the bookkeeper typed in) against an invoice ProTech OS sent is
//    recorded in ProTech OS through the payments ledger with provider 'quickbooks';
//  - an invoice ProTech OS sent that was voided or deleted in QuickBooks is voided in ProTech OS through the ledger.
// No loops: payments ProTech OS wrote are linked (and carry the [ProTech OS] marker), payments recorded from here are
// linked with origin 'quickbooks' and the payment listener ignores provider 'quickbooks'; a void from QuickBooks marks
// the link voided first, so queueInvoiceVoid does nothing when the ledger voids the ProTech OS invoice.
import { sql } from 'drizzle-orm';
import type { AccountingRecord } from '@shared/schema';
import type { Db } from '../db';
import type { IssuedInvoice, PaymentMethod } from '../money/events';
import type { SyncCtx } from './customers';
import { accountingLedger, type InboundPayment } from './ledger';
import { saveAccountingSettings } from './settings';
import { addRecord, findLinkByQbo, MARKER, recordByKey, saveLink, updateLink, updateRecord, usd } from './store';

type Json = Record<string, unknown>;

export function methodFrom(name: string | null | undefined): PaymentMethod {
  const n = (name ?? '').toLowerCase();
  if (/check|cheque/.test(n)) return 'check';
  if (/cash/.test(n)) return 'cash';
  if (/wire/.test(n)) return 'wire';
  if (/ach|eft|bank|transfer/.test(n)) return 'ach';
  if (/card|visa|master|amex|american express|discover/.test(n)) return 'card';
  return 'other';
}

/** Returns how many things were recorded in ProTech OS. */
export async function pullInbound(ctx: SyncCtx, cursor: Date | null): Promise<number> {
  const { db, client, now } = ctx;
  const [any] = (await db.execute(sql`select 1 from core.accounting_links where local_type = 'invoice' limit 1`)).rows;
  if (!any) {
    await saveAccountingSettings(db, { inboundCursor: now });
    return 0;
  }
  // Change data capture looks back at most 30 days; a few minutes of overlap is harmless (everything is deduplicated).
  const floor = new Date(now.getTime() - 29 * 86_400_000);
  const since = cursor ? (cursor > floor ? new Date(cursor.getTime() - 5 * 60_000) : floor) : new Date(now.getTime() - 86_400_000);
  const changed = await client.cdc(['Invoice', 'Payment'], since);
  let n = 0;

  for (const p of changed.Payment ?? []) {
    const id = String(p.Id);
    const known = await findLinkByQbo(db, 'payment', 'Payment', id);
    if (p.status === 'Deleted') {
      if (known?.origin === 'quickbooks') {
        await addRecord(db, {
          dedupeKey: `inbound-payment-deleted:${id}`, kind: 'notice', direction: 'in', paymentId: known.localId, summary: `Payment ${id} was deleted in QuickBooks`,
          status: 'skipped', qboType: 'Payment', qboId: id, detail: 'It was recorded in ProTech OS from QuickBooks. Check the payment in ProTech OS and remove it there if it was a mistake.',
        });
      }
      continue;
    }
    if (known || String(p.PrivateNote ?? '').includes(MARKER)) continue; // ProTech OS wrote it, or it is already recorded
    const linked: Array<{ invoiceQboId: string; amount: number }> = [];
    for (const line of (p.Line as Json[] | undefined) ?? []) {
      for (const t of (line.LinkedTxn as Array<{ TxnId: string; TxnType: string }> | undefined) ?? []) {
        if (t.TxnType === 'Invoice') linked.push({ invoiceQboId: String(t.TxnId), amount: Number(line.Amount ?? 0) });
      }
    }
    let k = 0;
    for (const l of linked) {
      const inv = await findLinkByQbo(db, 'invoice', 'Invoice', l.invoiceQboId);
      if (!inv) continue; // not an invoice ProTech OS sent
      k++;
      const key = `inbound-payment:${id}:${inv.localId}`;
      if (await recordByKey(db, key)) continue;
      const invRec = await recordByKey(db, `invoice:${inv.localId}`);
      const number = (invRec?.payload as { number?: string } | undefined)?.number ?? inv.localId;
      const amountCents = Math.round(l.amount * 100);
      const method = methodFrom((p.PaymentMethodRef as { name?: string } | undefined)?.name ?? null);
      const input: Omit<InboundPayment, 'invoice'> = {
        invoiceId: inv.localId, amountCents, receivedAt: `${String(p.TxnDate ?? now.toISOString().slice(0, 10))}T17:00:00.000Z`, method,
        providerRef: k > 1 ? `qbo:${id}:${k}` : `qbo:${id}`, provider: 'quickbooks',
        note: `Entered in QuickBooks${p.PaymentRefNum ? `, ref ${String(p.PaymentRefNum)}` : ''}`,
      };
      const rec = await addRecord(db, {
        dedupeKey: key, kind: 'inbound_payment', direction: 'in', invoiceId: inv.localId, customerId: invRec?.customerId ?? null, jobId: invRec?.jobId ?? null,
        amountCents, qboType: 'Payment', qboId: id, status: 'waiting',
        summary: `Payment from QuickBooks${method !== 'other' ? ` (${method})` : ''} on invoice ${number} · ${usd(amountCents)}`,
        payload: { ...input, qboPaymentId: id },
      });
      if ((await applyInbound(db, rec)).status === 'sent') n++;
    }
  }

  for (const i of changed.Invoice ?? []) {
    const id = String(i.Id);
    const link = await findLinkByQbo(db, 'invoice', 'Invoice', id);
    if (!link || link.state === 'voided') continue;
    const voided = i.status === 'Deleted' || (/^voided/i.test(String(i.PrivateNote ?? '')) && Number(i.TotalAmt ?? 0) === 0);
    if (!voided) continue;
    await updateLink(db, link.id, { state: 'voided' }); // first, so the ProTech OS void does not come back here
    const invRec = await recordByKey(db, `invoice:${link.localId}`);
    const number = (invRec?.payload as { number?: string } | undefined)?.number ?? link.localId;
    const how = i.status === 'Deleted' ? 'deleted' : 'voided';
    const rec = await addRecord(db, {
      dedupeKey: `inbound-void:${link.localId}`, kind: 'inbound_void', direction: 'in', invoiceId: link.localId, customerId: invRec?.customerId ?? null, jobId: invRec?.jobId ?? null,
      amountCents: invRec?.amountCents ?? null, qboType: 'Invoice', qboId: id, status: 'waiting',
      summary: `Invoice ${number} ${how} in QuickBooks`, payload: { reason: `${how === 'deleted' ? 'Deleted' : 'Voided'} in QuickBooks` },
    });
    if ((await applyInbound(db, rec)).status === 'sent') n++;
  }
  await saveAccountingSettings(db, { inboundCursor: now });
  return n;
}

/** Records one inbound payment or void in ProTech OS through the ledger (also the Retry for a failed one). */
export async function applyInbound(db: Db, rec: AccountingRecord): Promise<AccountingRecord> {
  const invRec = rec.invoiceId ? await recordByKey(db, `invoice:${rec.invoiceId}`) : null;
  const invoice = (invRec?.payload ?? null) as Partial<IssuedInvoice> | null;
  try {
    if (rec.kind === 'inbound_payment') {
      const p = rec.payload as unknown as Omit<InboundPayment, 'invoice'> & { qboPaymentId: string };
      const res = await accountingLedger().recordPayment(db, { ...p, invoice });
      if (res.paymentId) await saveLink(db, { localType: 'payment', localId: res.paymentId, qboType: 'Payment', qboId: p.qboPaymentId, origin: 'quickbooks', data: { invoiceId: rec.invoiceId } });
      return updateRecord(db, rec.id, { status: 'sent', sentAt: new Date(), paymentId: res.paymentId ?? null, detail: res.detail ?? 'Recorded in ProTech OS.', lastError: null });
    }
    const res = await accountingLedger().voidInvoice(db, rec.invoiceId!, String((rec.payload as { reason?: string }).reason ?? 'Voided in QuickBooks'), invoice);
    return updateRecord(db, rec.id, { status: 'sent', sentAt: new Date(), detail: res.detail ?? 'Voided in ProTech OS.', lastError: null });
  } catch (err) {
    return updateRecord(db, rec.id, { status: 'failed', lastError: `ProTech OS could not record it: ${(err as Error).message}`.slice(0, 500), lastErrorAt: new Date(), attempts: rec.attempts + 1 });
  }
}
