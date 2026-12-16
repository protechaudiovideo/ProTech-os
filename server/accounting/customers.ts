// Customers and jobs in QuickBooks (ACC-020..ACC-024). Each ProTech OS customer is matched to a QuickBooks customer by
// display name, email and phone: one clear match links it, several possible ones go to the review list on the
// Accounting page (Ben picks, or says "create a new one"), none creates it. With "jobs as sub-customers" on (the
// default, like D-Tools) each job is a QuickBooks sub-customer ("job") under its customer, and its invoices and
// payments are made out to the job.
import { sql } from 'drizzle-orm';
import type { AccountingRecord } from '@shared/schema';
import type { Db } from '../db';
import { qstr, QboError, type QboClient } from './client';
import { addRecord, getLink, jobLabel, MARKER, names, saveLink, updateRecord } from './store';

type Json = Record<string, unknown>;
export interface QboCustomer {
  Id: string; DisplayName?: string; CompanyName?: string; GivenName?: string; FamilyName?: string; Job?: boolean; Active?: boolean;
  ParentRef?: { value: string }; PrimaryEmailAddr?: { Address?: string }; PrimaryPhone?: { FreeFormNumber?: string }; Mobile?: { FreeFormNumber?: string };
  SyncToken?: string;
}
export interface LocalCustomer { displayName: string; companyName?: string | null; email?: string | null; secondaryEmail?: string | null; phone?: string | null; mobile?: string | null }
export interface Candidate { qboId: string; name: string; email: string | null; phone: string | null; why: string }
export type MatchResult = { kind: 'match'; qboId: string; why: string } | { kind: 'review'; candidates: Candidate[] } | { kind: 'none' };

export const normName = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
export const normEmail = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
export const normPhone = (s: string | null | undefined) => {
  const d = (s ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

/**
 * Matches a ProTech OS customer against QuickBooks customers (jobs are left out). Email and name count 2, phone 1.
 * A single candidate with email or name is a match; with several, only one that has both email and name and beats
 * the rest is; anything else is for Ben to pick.
 */
export function matchCustomer(local: LocalCustomer, list: QboCustomer[]): MatchResult {
  const names = new Set([normName(local.displayName), normName(local.companyName)].filter(Boolean));
  const emails = new Set([normEmail(local.email), normEmail(local.secondaryEmail)].filter(Boolean));
  const phones = new Set([normPhone(local.phone), normPhone(local.mobile)].filter(Boolean));
  const scored: Array<{ c: QboCustomer; score: number; why: string[] }> = [];
  for (const c of list) {
    if (c.Job || c.ParentRef) continue;
    const why: string[] = [];
    let score = 0;
    if (names.has(normName(c.DisplayName)) || (c.CompanyName && names.has(normName(c.CompanyName)))) { score += 2; why.push('same name'); }
    if (c.PrimaryEmailAddr?.Address && emails.has(normEmail(c.PrimaryEmailAddr.Address))) { score += 2; why.push('same email'); }
    if ([c.PrimaryPhone?.FreeFormNumber, c.Mobile?.FreeFormNumber].some((p) => normPhone(p) && phones.has(normPhone(p)))) { score += 1; why.push('same phone'); }
    if (score) scored.push({ c, score, why });
  }
  if (!scored.length) return { kind: 'none' };
  scored.sort((a, b) => b.score - a.score);
  const [top, second] = scored;
  if (scored.length === 1 && top!.score >= 2) return { kind: 'match', qboId: top!.c.Id, why: top!.why.join(', ') };
  if (top!.score >= 4 && (!second || second.score < top!.score)) return { kind: 'match', qboId: top!.c.Id, why: top!.why.join(', ') };
  return {
    kind: 'review',
    candidates: scored.slice(0, 8).map(({ c, why }) => ({
      qboId: c.Id, name: c.DisplayName ?? c.Id, email: c.PrimaryEmailAddr?.Address ?? null, phone: c.PrimaryPhone?.FreeFormNumber ?? c.Mobile?.FreeFormNumber ?? null, why: why.join(', '),
    })),
  };
}

/** QuickBooks names cannot hold a colon (it separates customer and job) and are at most 100 characters. */
export const qboName = (s: string) => s.replace(/:/g, '-').replace(/[\t\r\n]+/g, ' ').trim().slice(0, 100);

type Row = Record<string, unknown>;

export interface SyncCtx {
  db: Db;
  client: QboClient;
  now: Date;
  cache: { customers?: QboCustomer[]; items?: Json[]; accounts?: Json[] };
}

export async function qboCustomers(ctx: SyncCtx): Promise<QboCustomer[]> {
  ctx.cache.customers ??= await ctx.client.query<QboCustomer>('Customer', 'Active = true');
  return ctx.cache.customers;
}

export type Ref = { value: string; name?: string };
export type Ensure = { ref: Ref } | { wait: string };

async function localCustomer(db: Db, customerId: string) {
  const [c] = (await db.execute(sql`select display_name, company_name, first_name, last_name, email, secondary_email, phone, mobile from core.customers where id = ${customerId}`)).rows as Row[];
  if (!c) return null;
  const [addr] = (await db.execute(sql`select address1, address2, city, state, postal_code from core.properties where customer_id = ${customerId} order by is_billing desc, created_at limit 1`)).rows as Row[];
  return { c, addr: addr ?? null };
}

const address = (a: Row | null) => (a ? {
  Line1: String(a.address1 ?? ''), ...(a.address2 ? { Line2: String(a.address2) } : {}), City: (a.city as string | null) ?? undefined,
  CountrySubDivisionCode: (a.state as string | null) ?? undefined, PostalCode: (a.postal_code as string | null) ?? undefined,
} : undefined);

/** Sends (or links) one customer record. */
export async function processCustomer(ctx: SyncCtx, rec: AccountingRecord): Promise<AccountingRecord> {
  const { db, client } = ctx;
  const customerId = rec.customerId!;
  const existing = await getLink(db, 'customer', customerId);
  if (existing) return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: existing.qboId, sentAt: rec.sentAt ?? new Date(), waitingFor: null, lastError: null });
  const local = await localCustomer(db, customerId);
  if (!local) return updateRecord(db, rec.id, { status: 'skipped', detail: 'The customer is no longer in ProTech OS.' });
  const p = rec.payload as { pickedQboId?: string; createNew?: boolean };
  const displayName = qboName(String(local.c.display_name));

  if (p.pickedQboId) {
    const c = await client.get<QboCustomer>('Customer', p.pickedQboId);
    await saveLink(db, { localType: 'customer', localId: customerId, qboType: 'Customer', qboId: c.Id, syncToken: c.SyncToken ?? null, origin: 'matched', data: { name: c.DisplayName ?? displayName } });
    return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: c.Id, sentAt: new Date(), waitingFor: null, lastError: null, candidates: null, detail: `Linked to the QuickBooks customer “${c.DisplayName}” (picked).` });
  }
  if (!p.createNew) {
    const m = matchCustomer({
      displayName: String(local.c.display_name), companyName: local.c.company_name as string | null, email: local.c.email as string | null,
      secondaryEmail: local.c.secondary_email as string | null, phone: local.c.phone as string | null, mobile: local.c.mobile as string | null,
    }, await qboCustomers(ctx));
    if (m.kind === 'match') {
      const c = (await qboCustomers(ctx)).find((x) => x.Id === m.qboId)!;
      await saveLink(db, { localType: 'customer', localId: customerId, qboType: 'Customer', qboId: c.Id, syncToken: c.SyncToken ?? null, origin: 'matched', data: { name: c.DisplayName ?? displayName } });
      return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: c.Id, sentAt: new Date(), waitingFor: null, lastError: null, detail: `Linked to the existing QuickBooks customer “${c.DisplayName}” (${m.why}).` });
    }
    if (m.kind === 'review') {
      return updateRecord(db, rec.id, { status: 'review', candidates: m.candidates, waitingFor: `Several QuickBooks customers could be ${displayName}. Pick one, or create a new one.`, lastError: null });
    }
  }
  const body: Json = {
    DisplayName: displayName,
    ...(local.c.company_name ? { CompanyName: qboName(String(local.c.company_name)) } : {}),
    ...(local.c.first_name ? { GivenName: String(local.c.first_name).slice(0, 100) } : {}),
    ...(local.c.last_name ? { FamilyName: String(local.c.last_name).slice(0, 100) } : {}),
    ...(local.c.email ? { PrimaryEmailAddr: { Address: String(local.c.email) } } : {}),
    ...(local.c.phone ? { PrimaryPhone: { FreeFormNumber: String(local.c.phone) } } : {}),
    ...(local.c.mobile ? { Mobile: { FreeFormNumber: String(local.c.mobile) } } : {}),
    ...(local.addr ? { BillAddr: address(local.addr) } : {}),
    Notes: `${MARKER} customer ${customerId}`,
  };
  try {
    const c = await client.write<QboCustomer>('Customer', body, rec.requestId);
    ctx.cache.customers?.push(c);
    await saveLink(db, { localType: 'customer', localId: customerId, qboType: 'Customer', qboId: c.Id, syncToken: c.SyncToken ?? null, origin: 'protech', data: { name: c.DisplayName ?? displayName } });
    return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: c.Id, sentAt: new Date(), waitingFor: null, lastError: null, candidates: null, detail: 'Created in QuickBooks.' });
  } catch (err) {
    // The name is taken (an inactive customer, a vendor, an employee): Ben decides.
    if (err instanceof QboError && err.code === '6240') {
      const all = await client.query<QboCustomer>('Customer', `DisplayName = ${qstr(displayName)}`).catch(() => []);
      return updateRecord(db, rec.id, {
        status: 'review', candidates: all.map((c) => ({ qboId: c.Id, name: c.DisplayName ?? c.Id, email: c.PrimaryEmailAddr?.Address ?? null, phone: c.PrimaryPhone?.FreeFormNumber ?? null, why: c.Active === false ? 'same name (inactive)' : 'same name' })),
        waitingFor: `QuickBooks already uses the name “${displayName}”${all.length ? '' : ' (for a vendor or employee)'}. Pick the customer, or rename one of them and press Retry.`, lastError: null,
      });
    }
    throw err;
  }
}

/** The QuickBooks customer for a ProTech OS customer: linked, or sent now; otherwise why it is waiting. */
export async function ensureCustomer(ctx: SyncCtx, customerId: string): Promise<Ensure> {
  const link = await getLink(ctx.db, 'customer', customerId);
  if (link) return { ref: { value: link.qboId, name: (link.data?.name as string | undefined) ?? undefined } };
  const n = await names(ctx.db, customerId, null);
  let rec = await addRecord(ctx.db, { dedupeKey: `customer:${customerId}`, kind: 'customer', customerId, summary: `Customer · ${n.customerName ?? customerId}` });
  if (rec.status === 'review') return { wait: `Waiting for you to pick the QuickBooks customer for ${n.customerName} (review list).` };
  if (rec.status === 'failed' && rec.nextAttemptAt && rec.nextAttemptAt > ctx.now) return { wait: `Waiting for the customer ${n.customerName}: ${rec.lastError}` };
  rec = await runStep(ctx, rec, processCustomer);
  const l = await getLink(ctx.db, 'customer', customerId);
  if (l) return { ref: { value: l.qboId, name: (l.data?.name as string | undefined) ?? undefined } };
  return { wait: rec.status === 'review' ? `Waiting for you to pick the QuickBooks customer for ${n.customerName} (review list).` : `Waiting for the customer ${n.customerName}: ${rec.lastError ?? 'not sent yet'}` };
}

/** Sends (or links) one job as a sub-customer. */
export async function processJob(ctx: SyncCtx, rec: AccountingRecord): Promise<AccountingRecord> {
  const { db, client } = ctx;
  const jobId = rec.jobId!;
  const existing = await getLink(db, 'job', jobId);
  if (existing) return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: existing.qboId, sentAt: rec.sentAt ?? new Date(), waitingFor: null, lastError: null });
  const n = await names(db, rec.customerId, jobId);
  if (!n.customerId) return updateRecord(db, rec.id, { status: 'skipped', detail: 'The job has no customer in ProTech OS.' });
  const parent = await ensureCustomer(ctx, n.customerId);
  if ('wait' in parent) return updateRecord(db, rec.id, { status: 'waiting', waitingFor: parent.wait });
  const label = qboName(jobLabel(n) ?? 'Job');
  const subs = (await qboCustomers(ctx)).filter((c) => (c.Job || c.ParentRef) && c.ParentRef?.value === parent.ref.value);
  const found = subs.find((c) => normName(c.DisplayName) === normName(label) || normName(c.DisplayName) === normName(n.jobName));
  if (found) {
    await saveLink(db, { localType: 'job', localId: jobId, qboType: 'Customer', qboId: found.Id, origin: 'matched', data: { name: found.DisplayName } });
    return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: found.Id, sentAt: new Date(), waitingFor: null, lastError: null, detail: `Linked to the existing QuickBooks job “${found.DisplayName}”.` });
  }
  const body = (name: string): Json => ({ DisplayName: name, Job: true, BillWithParent: true, ParentRef: { value: parent.ref.value }, Notes: `${MARKER} job ${jobId}` });
  let c: QboCustomer;
  try {
    c = await client.write<QboCustomer>('Customer', body(label), rec.requestId);
  } catch (err) {
    // Job names repeat between customers ("Whole home"): add the customer's name.
    if (!(err instanceof QboError && err.code === '6240')) throw err;
    c = await client.write<QboCustomer>('Customer', body(qboName(`${n.customerName ?? 'Customer'} - ${label}`)), `${rec.requestId.slice(0, 35)}-name2`);
  }
  ctx.cache.customers?.push(c);
  await saveLink(db, { localType: 'job', localId: jobId, qboType: 'Customer', qboId: c.Id, syncToken: c.SyncToken ?? null, origin: 'protech', data: { name: c.DisplayName } });
  return updateRecord(db, rec.id, { status: 'sent', qboType: 'Customer', qboId: c.Id, sentAt: new Date(), waitingFor: null, lastError: null, detail: 'Created in QuickBooks as a sub-customer (job).' });
}

/** Who a transaction is made out to: the job (sub-customer) or the customer, per the setting. */
export async function customerRefFor(ctx: SyncCtx, input: { customerId: string | null; jobId: string | null }, jobsAsSubCustomers: boolean): Promise<Ensure> {
  const n = await names(ctx.db, input.customerId, input.jobId);
  if (!n.customerId) return { wait: 'It has no customer in ProTech OS: add the customer to the job, then press Retry.' };
  if (!jobsAsSubCustomers || !input.jobId) return ensureCustomer(ctx, n.customerId);
  const link = await getLink(ctx.db, 'job', input.jobId);
  if (link) return { ref: { value: link.qboId, name: (link.data?.name as string | undefined) ?? undefined } };
  let rec = await addRecord(ctx.db, { dedupeKey: `job:${input.jobId}`, kind: 'job', customerId: n.customerId, jobId: input.jobId, summary: `Job · ${jobLabel(n)} · ${n.customerName ?? ''}` });
  if (rec.status === 'failed' && rec.nextAttemptAt && rec.nextAttemptAt > ctx.now) return { wait: `Waiting for the job ${n.jobName}: ${rec.lastError}` };
  rec = await runStep(ctx, rec, processJob);
  const l = await getLink(ctx.db, 'job', input.jobId);
  if (l) return { ref: { value: l.qboId, name: (l.data?.name as string | undefined) ?? undefined } };
  return { wait: rec.waitingFor ?? `Waiting for the job ${n.jobName}: ${rec.lastError ?? 'not sent yet'}` };
}

// runStep lives in sync.ts (error handling and backoff); injected to avoid an import cycle.
type Step = (ctx: SyncCtx, rec: AccountingRecord) => Promise<AccountingRecord>;
let runStep: (ctx: SyncCtx, rec: AccountingRecord, step: Step) => Promise<AccountingRecord> = (ctx, rec, step) => step(ctx, rec);
export function setStepRunner(fn: typeof runStep) {
  runStep = fn;
}
